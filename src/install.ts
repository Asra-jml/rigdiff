import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import type { Repo } from "./store.ts";
import { realpath, tryGit } from "./util.ts";

export type HookTarget = "claude" | "codex" | "git";

interface HookHandler {
  type?: string;
  command?: string;
  timeout?: number;
}
interface HookGroup {
  matcher?: string;
  hooks?: HookHandler[];
}
export interface HookFile {
  hooks?: Record<string, HookGroup[]>;
  [key: string]: unknown;
}

/** Events each agent sends to rigdiff, with the tool matcher where one applies. */
export const CLAUDE_EVENTS: readonly [string, string?][] = [
  ["SessionStart"],
  ["UserPromptSubmit"],
  ["PostToolUse", "Write|Edit|MultiEdit|NotebookEdit"],
  ["PostModelSwitch"],
  ["PreCompact"],
  ["Stop"],
  ["SessionEnd"],
];
export const CODEX_EVENTS: readonly [string, string?][] = [
  ["SessionStart"],
  ["UserPromptSubmit"],
  ["PostToolUse", "apply_patch"],
  ["PreCompact"],
  ["Stop"],
  ["SessionEnd"],
];

const GIT_HOOK_HEADER = "# Installed by rigdiff.";

/** The command an agent runs. Paths are quoted; paths that would need escaping are refused. */
export function hookCommand(target: HookTarget, script: string = process.argv[1] ?? ""): string {
  const node = process.execPath;
  const cli = realpath(script);
  for (const part of [node, cli]) {
    if (/["$`\\\n]/.test(part)) throw new Error(`rigdiff will not put this path in a shell command: ${part}`);
  }
  return `"${node}" "${cli}" hook ${target}`;
}

function isOurs(group: HookGroup, target: HookTarget): boolean {
  return (group.hooks ?? []).some(
    (handler) =>
      typeof handler.command === "string" &&
      handler.command.includes("rigdiff") &&
      handler.command.trimEnd().endsWith(`hook ${target}`),
  );
}

export function withHooks(
  config: HookFile,
  target: HookTarget,
  events: readonly [string, string?][],
  command: string,
): { config: HookFile; added: string[] } {
  const next = structuredClone(config);
  const hooks: Record<string, HookGroup[]> = (next.hooks ??= {});
  const added: string[] = [];
  for (const [event, matcher] of events) {
    const groups = (hooks[event] ??= []);
    if (!Array.isArray(groups)) throw new Error(`hooks.${event} is not a list`);
    if (groups.some((group) => isOurs(group, target))) continue;
    const group: HookGroup = { hooks: [{ type: "command", command, timeout: 10 }] };
    if (matcher) group.matcher = matcher;
    groups.push(group);
    added.push(event);
  }
  return { config: next, added };
}

export function withoutHooks(config: HookFile, target: HookTarget): { config: HookFile; removed: string[] } {
  const next = structuredClone(config);
  const removed: string[] = [];
  for (const [event, groups] of Object.entries(next.hooks ?? {})) {
    if (!Array.isArray(groups)) continue;
    const kept = groups.filter((group) => !isOurs(group, target));
    if (kept.length === groups.length) continue;
    removed.push(event);
    if (kept.length) next.hooks![event] = kept;
    else delete next.hooks![event];
  }
  return { config: next, removed };
}

export interface Step {
  label: string;
  file: string;
  action: "create" | "update" | "delete" | "skip" | "refuse";
  detail: string;
  apply?: () => void;
}

function gitPath(repo: Repo, name: string): string {
  const raw = tryGit(["rev-parse", "--git-path", name], repo.top) ?? path.join(".git", name);
  const absolute = path.resolve(repo.top, raw);
  return path.join(realpath(path.dirname(absolute)), path.basename(absolute));
}

function isTracked(repo: Repo, file: string): boolean {
  return tryGit(["ls-files", "--error-unmatch", path.relative(repo.top, file)], repo.top) !== null;
}

function isIgnored(repo: Repo, file: string): boolean {
  return tryGit(["check-ignore", "-q", path.relative(repo.top, file)], repo.top) !== null;
}

/** Adds the file to .git/info/exclude, which is local to this clone and never committed. */
function excludeLocally(repo: Repo, file: string): void {
  if (isIgnored(repo, file)) return;
  const exclude = gitPath(repo, "info/exclude");
  mkdirSync(path.dirname(exclude), { recursive: true });
  const relative = `/${path.relative(repo.top, file).split(path.sep).join("/")}`;
  appendFileSync(exclude, `\n# rigdiff: personal hook settings\n${relative}\n`);
}

function readHookFile(file: string): HookFile | Error {
  if (!existsSync(file)) return {};
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return new Error("is not a JSON object");
    return parsed as HookFile;
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}

function settingsStep(
  repo: Repo,
  label: string,
  file: string,
  target: HookTarget,
  events: readonly [string, string?][],
  command: string,
  afterNote: string,
): Step {
  if (isTracked(repo, file)) {
    return {
      label,
      file,
      action: "refuse",
      detail: "This file is committed to the repository; rigdiff will not add personal hook paths to it.",
    };
  }
  const current = readHookFile(file);
  if (current instanceof Error) {
    return { label, file, action: "refuse", detail: `Could not read it as JSON (${current.message}).` };
  }
  const { config, added } = withHooks(current, target, events, command);
  if (!added.length) return { label, file, action: "skip", detail: "Already installed." };
  const exists = existsSync(file);
  return {
    label,
    file,
    action: exists ? "update" : "create",
    detail: `Add a command hook for ${added.join(", ")}. ${afterNote}`.trim(),
    apply: () => {
      mkdirSync(path.dirname(file), { recursive: true });
      const backup = `${file}.rigdiff-backup`;
      if (exists && !existsSync(backup)) copyFileSync(file, backup);
      writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
      excludeLocally(repo, file);
      if (exists) excludeLocally(repo, backup);
    },
  };
}

function gitHookScript(command: string): string {
  return `#!/bin/sh\n${GIT_HOOK_HEADER} Records each new commit for rigdiff and never blocks a commit.\n${command} >/dev/null 2>&1 || true\n`;
}

function gitStep(repo: Repo, command: string): Step {
  const hooksDir = gitPath(repo, "hooks");
  const file = path.join(hooksDir, "post-commit");
  const label = "git post-commit";
  const insideWorkingTree = !path.relative(repo.top, hooksDir).startsWith("..") && !hooksDir.startsWith(repo.common);
  if (insideWorkingTree) {
    return {
      label,
      file,
      action: "refuse",
      detail: `Hooks live in the working tree (core.hooksPath). Add this line to your post-commit hook yourself:\n  ${command} >/dev/null 2>&1 || true`,
    };
  }
  if (existsSync(file)) {
    const content = readFileSync(file, "utf8");
    if (content.includes(GIT_HOOK_HEADER) || content.includes(`hook git`)) {
      return { label, file, action: "skip", detail: "Already installed." };
    }
    return {
      label,
      file,
      action: "refuse",
      detail: `A post-commit hook already exists. Add this line to it yourself:\n  ${command} >/dev/null 2>&1 || true`,
    };
  }
  return {
    label,
    file,
    action: "create",
    detail: "Record each commit so sessions can be linked to it.",
    apply: () => {
      mkdirSync(hooksDir, { recursive: true });
      writeFileSync(file, gitHookScript(command));
      chmodSync(file, 0o755);
    },
  };
}

export function planInstall(repo: Repo, agents: ("claude" | "codex")[], script?: string): Step[] {
  const steps: Step[] = [];
  if (agents.includes("claude")) {
    steps.push(
      settingsStep(
        repo,
        "Claude Code",
        path.join(repo.top, ".claude", "settings.local.json"),
        "claude",
        CLAUDE_EVENTS,
        hookCommand("claude", script),
        "Takes effect in new Claude Code sessions.",
      ),
    );
  }
  if (agents.includes("codex")) {
    steps.push(
      settingsStep(
        repo,
        "Codex",
        path.join(repo.top, ".codex", "hooks.json"),
        "codex",
        CODEX_EVENTS,
        hookCommand("codex", script),
        "Then open /hooks in Codex to review and trust them; Codex skips untrusted hooks.",
      ),
    );
  }
  steps.push(gitStep(repo, hookCommand("git", script)));
  return steps;
}

export function planUninstall(repo: Repo): Step[] {
  const steps: Step[] = [];
  const files: [string, string, HookTarget][] = [
    ["Claude Code", path.join(repo.top, ".claude", "settings.local.json"), "claude"],
    ["Codex", path.join(repo.top, ".codex", "hooks.json"), "codex"],
  ];
  for (const [label, file, target] of files) {
    if (!existsSync(file)) continue;
    const current = readHookFile(file);
    if (current instanceof Error) {
      steps.push({ label, file, action: "refuse", detail: `Could not read it as JSON (${current.message}).` });
      continue;
    }
    const { config, removed } = withoutHooks(current, target);
    if (!removed.length) continue;
    steps.push({
      label,
      file,
      action: "update",
      detail: `Remove rigdiff's hooks for ${removed.join(", ")}.`,
      apply: () => writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`),
    });
  }
  const gitHook = path.join(gitPath(repo, "hooks"), "post-commit");
  if (existsSync(gitHook)) {
    const content = readFileSync(gitHook, "utf8");
    if (content.includes(GIT_HOOK_HEADER)) {
      steps.push({
        label: "git post-commit",
        file: gitHook,
        action: "delete",
        detail: "Remove the hook rigdiff created.",
        apply: () => unlinkSync(gitHook),
      });
    } else if (content.includes("hook git")) {
      steps.push({
        label: "git post-commit",
        file: gitHook,
        action: "refuse",
        detail: "Your own hook calls rigdiff; remove that line yourself.",
      });
    }
  }
  return steps;
}

/** Which hooks are installed, for `rigdiff status`. */
export function installState(repo: Repo): Record<string, boolean> {
  const has = (file: string, target: HookTarget): boolean => {
    const config = readHookFile(file);
    if (config instanceof Error) return false;
    return Object.values(config.hooks ?? {}).some(
      (groups) => Array.isArray(groups) && groups.some((group) => isOurs(group, target)),
    );
  };
  const gitHook = path.join(gitPath(repo, "hooks"), "post-commit");
  return {
    "claude-code": has(path.join(repo.top, ".claude", "settings.local.json"), "claude"),
    codex: has(path.join(repo.top, ".codex", "hooks.json"), "codex"),
    "git post-commit": existsSync(gitHook) && readFileSync(gitHook, "utf8").includes("hook git"),
  };
}
