import {
  appendFileSync,
  lstatSync,
  renameSync,
  existsSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import type { Repo } from "./store.ts";
import { git, realpath, tryGit } from "./util.ts";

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

const MARKER = "RIGDIFF_HOOK=1 ";
const GIT_HOOK_HEADER = "# Installed by rigdiff.";

/** The command an agent runs. Paths are quoted; paths that would need escaping are refused. */
export function hookCommand(target: HookTarget, script: string = process.argv[1] ?? ""): string {
  const node = process.execPath;
  const cli = realpath(script);
  for (const part of [node, cli]) {
    if (/["$`\\\n]/.test(part)) throw new Error(`rigdiff will not put this path in a shell command: ${part}`);
  }
  return `${MARKER}"${node}" "${cli}" hook ${target}`;
}

// Legacy installations have no marker. Recognize only the exact current command.
function owned(handler: HookHandler, command: string): boolean {
  return handler.type === "command" &&
    (handler.command === command || handler.command === command.replace(/^RIGDIFF_HOOK=1 /, ""));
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
    if (groups.some((group) => group.hooks?.some((h) => owned(h, command)))) continue;
    const timeout = target === "codex" && event === "SessionEnd" ? 3 : 10;
    const group: HookGroup = { hooks: [{ type: "command", command, timeout }] };
    if (matcher) group.matcher = matcher;
    groups.push(group);
    added.push(event);
  }
  return { config: next, added };
}

export function withoutHooks(config: HookFile, target: HookTarget, command = hookCommand(target)): { config: HookFile; removed: string[] } {
  const next = structuredClone(config);
  const removed: string[] = [];
  for (const [event, groups] of Object.entries(next.hooks ?? {})) {
    if (!Array.isArray(groups)) continue;
    let changed = false;
    const kept = groups.filter((group) => {
      if (!group.hooks?.some((handler) => owned(handler, command))) return true;
      changed = true;
      group.hooks = group.hooks.filter((handler) => !owned(handler, command));
      return group.hooks.length > 0;
    });
    if (!changed) continue;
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

// All managed files are one directory below a canonical worktree or Git root.
// lstat also catches dangling symlinks. Do not follow links or touch shared files.
function safePath(file: string): boolean {
  const parent = lstatSync(path.dirname(file), { throwIfNoEntry: false });
  if (parent && !parent.isDirectory()) return false;
  const entry = lstatSync(file, { throwIfNoEntry: false });
  return !entry || (entry.isFile() && entry.nlink === 1);
}

function isTracked(repo: Repo, file: string): boolean {
  return git(["ls-files", "-z", "--", path.relative(repo.top, file)], repo.top) !== "";
}

function isIgnored(repo: Repo, file: string): boolean {
  return tryGit(["check-ignore", "-q", path.relative(repo.top, file)], repo.top) !== null;
}

/** Adds the file to .git/info/exclude, which is local to this clone and never committed. */
function excludeLocally(repo: Repo, file: string): void {
  if (isIgnored(repo, file)) return;
  const exclude = path.join(repo.common, "info", "exclude");
  if (!safePath(exclude)) throw new Error("Unsafe Git exclude path");
  mkdirSync(path.dirname(exclude), { recursive: true });
  const relative = `/${path.relative(repo.top, file).split(path.sep).join("/")}`;
  appendFileSync(exclude, `\n# rigdiff: personal hook settings\n${relative}\n`);
}

interface Settings {
  raw?: string;
  config: HookFile;
}

function readHookFile(file: string): Settings | Error {
  if (!safePath(file)) return new Error("Refusing linked or non-regular settings.");
  if (!existsSync(file)) return { config: {} };
  try {
    const raw = readFileSync(file, "utf8");
    const config = JSON.parse(raw) as HookFile;
    if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error();
    if (config.hooks !== undefined) {
      if (!config.hooks || typeof config.hooks !== "object" || Array.isArray(config.hooks)) throw new Error();
      for (const groups of Object.values(config.hooks)) {
        if (!Array.isArray(groups)) throw new Error();
        for (const group of groups) {
          if (!Array.isArray(group?.hooks) || group.hooks.some((h) => !h || typeof h !== "object")) throw new Error();
        }
      }
    }
    return { raw, config };
  } catch {
    // JSON parser diagnostics can include private settings.
    return new Error("Could not read settings as a supported JSON hook configuration.");
  }
}

function writeSettings(repo: Repo, file: string, previous: Settings, config: HookFile): void {
  if (!safePath(file) || isTracked(repo, file) ||
      (existsSync(file) ? readFileSync(file, "utf8") : undefined) !== previous.raw) {
    throw new Error("Hook settings changed during planning. Review the new preview.");
  }
  mkdirSync(path.dirname(file), { recursive: true });
  const text = JSON.stringify(config, null, 2) + "\n";
  if (previous.raw === undefined) {
    writeFileSync(file, text, { flag: "wx", mode: 0o600 });
    return;
  }
  // Replace atomically, without leaving a second copy of private settings.
  const temp = path.join(repo.common, "rigdiff-settings-" + randomUUID() + ".tmp");
  try {
    writeFileSync(temp, text, { flag: "wx", mode: 0o600 });
    renameSync(temp, file);
  } finally {
    if (existsSync(temp)) unlinkSync(temp);
  }
}

function staleMarker(config: HookFile, command: string): boolean {
  return Object.values(config.hooks ?? {}).some((groups) => groups.some((group) =>
    group.hooks?.some((h) => typeof h.command === "string" && h.command.startsWith(MARKER) && !owned(h, command)),
  ));
}

function staleStep(label: string, file: string): Step {
  return {
    label, file, action: "refuse",
    detail: "A marked hook points to another installation or has been edited. Review it manually.",
  };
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
    return { label, file, action: "refuse", detail: current.message };
  }
  if (staleMarker(current.config, command)) return staleStep(label, file);
  const { config, added } = withHooks(current.config, target, events, command);
  if (!added.length) return { label, file, action: "skip", detail: "Already installed." };
  const exists = existsSync(file);
  return {
    label,
    file,
    action: exists ? "update" : "create",
    detail: `Add a command hook for ${added.join(", ")}. Add a local Git exclusion if needed. ${afterNote}`.trim(),
    apply: () => {
      excludeLocally(repo, file);
      if (!isIgnored(repo, file)) throw new Error("Git does not ignore the hook settings. Refusing to write.");
      writeSettings(repo, file, current, config);
    },
  };
}

function gitHookScript(command: string): string {
  return `#!/bin/sh\n${GIT_HOOK_HEADER} Records each new commit for rigdiff and never blocks a commit.\n${command} >/dev/null 2>&1 || true\n`;
}

function defaultHooks(repo: Repo): boolean {
  if (tryGit(["config", "--get", "core.hooksPath"], repo.top) !== null) return false;
  const hooks = tryGit(["rev-parse", "--git-path", "hooks"], repo.top);
  return !!hooks && path.resolve(repo.top, hooks) === path.join(repo.common, "hooks");
}

function gitStep(repo: Repo, command: string, remove = false): Step {
  const file = path.join(repo.common, "hooks", "post-commit");
  const label = "git post-commit";
  if (!defaultHooks(repo) || !safePath(file)) {
    return {
      label, file, action: "refuse",
      detail: "Custom or linked Git hook paths may be shared. Manage these hooks manually.",
    };
  }
  const script = gitHookScript(command);
  if (existsSync(file)) {
    const content = readFileSync(file, "utf8");
    if (content !== script && content !== gitHookScript(command.slice(MARKER.length))) {
      return {
        label, file, action: "refuse",
        detail: "Existing or modified post-commit hook. Preserve your changes and manage it manually.",
      };
    }
    if (!remove) return { label, file, action: "skip", detail: "Already installed." };
    return {
      label, file, action: "delete", detail: "Remove the unchanged Git hook.",
      apply: () => {
        if (!defaultHooks(repo) || !safePath(file) || readFileSync(file, "utf8") !== content) {
          throw new Error("Git hook changed since preview. Refusing to delete.");
        }
        unlinkSync(file);
      },
    };
  }
  if (remove) return { label, file, action: "skip", detail: "No Git hook installed." };
  return {
    label, file, action: "create", detail: "Record commits in this clone, including linked worktrees.",
    apply: () => {
      if (!defaultHooks(repo) || !safePath(file)) throw new Error("Git hook path changed since preview.");
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, script, { flag: "wx", mode: 0o755 });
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

export function planUninstall(repo: Repo, script?: string): Step[] {
  const steps: Step[] = [];
  const files: [string, string, HookTarget][] = [
    ["Claude Code", path.join(repo.top, ".claude", "settings.local.json"), "claude"],
    ["Codex", path.join(repo.top, ".codex", "hooks.json"), "codex"],
  ];
  for (const [label, file, target] of files) {
    if (isTracked(repo, file)) {
      steps.push({ label, file, action: "refuse", detail: "Refusing to edit tracked settings." });
      continue;
    }
    const current = readHookFile(file);
    if (current instanceof Error) {
      steps.push({ label, file, action: "refuse", detail: current.message });
      continue;
    }
    const command = hookCommand(target, script);
    if (staleMarker(current.config, command)) {
      steps.push(staleStep(label, file));
      continue;
    }
    const { config, removed } = withoutHooks(current.config, target, command);
    if (!removed.length) continue;
    steps.push({
      label,
      file,
      action: "update",
      detail: `Remove rigdiff's hooks for ${removed.join(", ")}.`,
      apply: () => writeSettings(repo, file, current, config),
    });
  }
  const step = gitStep(repo, hookCommand("git", script), true);
  if (step.action !== "skip") steps.push(step);
  return steps;
}

/** Which hooks are installed, for `rigdiff status`. */
export function installState(repo: Repo, script?: string): Record<string, boolean> {
  const has = (file: string, target: HookTarget): boolean => {
    const config = readHookFile(file);
    if (config instanceof Error) return false;
    const command = hookCommand(target, script);
    return Object.values(config.config.hooks ?? {}).some(
      (groups) => Array.isArray(groups) && groups.some((group) => group.hooks?.some((h) => owned(h, command))),
    );
  };
  const gitHook = path.join(repo.common, "hooks", "post-commit");
  return {
    "claude-code": has(path.join(repo.top, ".claude", "settings.local.json"), "claude"),
    codex: has(path.join(repo.top, ".codex", "hooks.json"), "codex"),
    "git post-commit": defaultHooks(repo) && safePath(gitHook) && existsSync(gitHook) &&
      readFileSync(gitHook, "utf8").includes(hookCommand("git", script).slice(MARKER.length)),
  };
}
