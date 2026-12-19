#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fromClaude } from "./adapters/claude.ts";
import { fromCodex } from "./adapters/codex.ts";
import { headCommit } from "./adapters/git.ts";
import { renderChanges, renderLog, renderShow } from "./format.ts";
import { installState, planInstall, planUninstall, type Step } from "./install.ts";
import { buildLedger, changePoints, parseReverts, type Ledger } from "./ledger.ts";
import { syncRepo } from "./resolve.ts";
import { fingerprint } from "./setup.ts";
import { seenLines } from "./status.ts";
import { append, eventsFile, findRepo, logError, readRecords, type Repo } from "./store.ts";
import { nowIso, record, scalar, tryGit } from "./util.ts";

const VERSION = "0.0.1";

const HELP = `rigdiff ${VERSION}: what changed in my AI coding setup, and what happened afterwards?

Usage
  rigdiff init [--agent claude|codex|all] [--write]   Preview, or with --write install, hooks for this repository
  rigdiff uninstall [--write]                          Preview, or with --write remove, rigdiff's hooks
  rigdiff log [-n 20]                                  Recent sessions, their rig and the commits they produced
  rigdiff changes [--agent claude-code|codex]         Rig changes over time, with what followed each one
  rigdiff show <commit>                                The sessions behind a commit, and whether it was reverted
  rigdiff sync                                         Read new transcript data (runs automatically)
  rigdiff status                                       Where the ledger is and which hooks are installed

Agents call these, not you
  rigdiff hook claude | hook codex | hook git

Everything stays in .git/rigdiff/ on this machine. See docs/PRIVACY.md.`;

function fail(message: string): never {
  process.stderr.write(`rigdiff: ${message}\n`);
  process.exit(1);
}

function option(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

function openRepo(): Repo {
  const repo = findRepo(process.cwd());
  if (!repo) fail("not inside a git repository.");
  return repo;
}

function loadLedger(repo: Repo): Ledger {
  syncRepo(repo, readRecords(repo));
  return buildLedger(readRecords(repo));
}

function loadReverts(repo: Repo): Map<string, string> {
  return parseReverts(tryGit(["log", "--format=%H%x1f%B%x1e", "-n", "5000"], repo.top) ?? "");
}

/** Called by agents. Prints nothing, never fails, never blocks. */
function runHook(target: string | undefined): void {
  let repo: Repo | null = null;
  try {
    if (target === "git") {
      repo = findRepo(process.cwd());
      if (!repo) return;
      const commit = headCommit(repo);
      if (commit) append(repo, commit);
      syncRepo(repo, readRecords(repo));
      return;
    }
    if (target !== "claude" && target !== "codex") return;
    if (process.stdin.isTTY) return;
    const payload = record(JSON.parse(readFileSync(0, "utf8")));
    if (!payload) return;
    const reported = scalar(payload.cwd, 1000);
    const cwd = reported && existsSync(reported) ? reported : process.cwd();
    repo = findRepo(cwd);
    if (!repo) return;
    const context = { cwd, top: repo.top, now: nowIso() };
    const entry = target === "claude" ? fromClaude(payload, context) : fromCodex(payload, context);
    if (!entry) return;
    if (entry.event === "SessionStart") entry.setup = fingerprint(repo.top);
    append(repo, entry);
  } catch (error) {
    logError(repo, `hook ${target}`, error);
  } finally {
    process.exitCode = 0;
  }
}

function printSteps(steps: Step[], write: boolean): void {
  const symbol: Record<Step["action"], string> = {
    create: "+",
    update: "~",
    delete: "-",
    skip: "=",
    refuse: "!",
  };
  for (const step of steps) {
    process.stdout.write(`${symbol[step.action]} ${step.label}: ${step.action} ${step.file}\n    ${step.detail}\n`);
  }
  const pending = steps.filter((step) => step.apply);
  if (!pending.length) return;
  if (!write) {
    process.stdout.write("\nNothing was changed. Run again with --write to apply.\n");
    return;
  }
  for (const step of pending) step.apply?.();
  process.stdout.write(`\nApplied ${pending.length} change${pending.length === 1 ? "" : "s"}.\n`);
}

function main(args: string[]): void {
  const [command, ...rest] = args;
  switch (command) {
    case "hook":
      runHook(rest[0]);
      return;
    case "init": {
      const repo = openRepo();
      const agent = option(rest, "--agent") ?? "all";
      if (!["claude", "codex", "all"].includes(agent)) fail("--agent must be claude, codex or all.");
      const agents = agent === "all" ? (["claude", "codex"] as const) : ([agent] as ("claude" | "codex")[]);
      printSteps(planInstall(repo, [...agents]), rest.includes("--write"));
      return;
    }
    case "uninstall": {
      const steps = planUninstall(openRepo());
      if (!steps.length) {
        process.stdout.write("No rigdiff hooks found.\n");
        return;
      }
      printSteps(steps, rest.includes("--write"));
      return;
    }
    case "sync": {
      const repo = openRepo();
      const written = syncRepo(repo, readRecords(repo));
      process.stdout.write(`Read ${written.length} new or changed transcript${written.length === 1 ? "" : "s"}.\n`);
      return;
    }
    case "log": {
      const repo = openRepo();
      const limit = Number(option(rest, "-n") ?? 20);
      process.stdout.write(`${renderLog(loadLedger(repo), loadReverts(repo), Number.isFinite(limit) ? limit : 20)}\n`);
      return;
    }
    case "changes": {
      const repo = openRepo();
      const ledger = loadLedger(repo);
      const agent = option(rest, "--agent");
      const points = changePoints(ledger, loadReverts(repo)).filter((point) => !agent || point.agent === agent);
      const sessions = ledger.sessions.filter((session) => !agent || session.agent === agent).length;
      process.stdout.write(`${renderChanges(points, sessions)}\n`);
      return;
    }
    case "show": {
      const repo = openRepo();
      const ref = rest[0];
      if (!ref) fail("usage: rigdiff show <commit>");
      const sha = tryGit(["rev-parse", "--verify", `${ref}^{commit}`], repo.top);
      if (!sha) fail(`unknown commit ${ref}`);
      const subject = tryGit(["log", "-1", "--format=%s", sha], repo.top) ?? "";
      const ledger = loadLedger(repo);
      const commit = ledger.commits.find((candidate) => candidate.sha === sha);
      process.stdout.write(`${renderShow(sha, subject, commit, ledger, loadReverts(repo))}\n`);
      return;
    }
    case "status": {
      const repo = openRepo();
      const records = readRecords(repo);
      const count = (kind: string, word: string): string => {
        const total = records.filter((entry) => entry.kind === kind).length;
        return `${total} ${word}${total === 1 ? "" : "s"}`;
      };
      const errors = path.join(repo.dir, "errors.log");
      const errorLines = existsSync(errors) ? readFileSync(errors, "utf8").trim().split("\n").filter(Boolean) : [];
      const hooks = installState(repo);
      const state = Object.entries(hooks)
        .map(([name, installed]) => `${name} ${installed ? "installed" : "not installed"}`)
        .join(" · ");
      process.stdout.write(
        [
          `rigdiff ${VERSION}`,
          `ledger  ${eventsFile(repo)}`,
          `        ${count("event", "hook event")}, ${count("resolved", "transcript read")}, ${count("commit", "commit")}`,
          `hooks   ${state}`,
          ...seenLines(hooks, records),
          `errors  ${errorLines.length ? `${errorLines.length} (latest: ${errorLines.at(-1)})` : "none"}`,
        ].join("\n") + "\n",
      );
      return;
    }
    case "--version":
    case "-v":
      process.stdout.write(`${VERSION}\n`);
      return;
    case undefined:
    case "help":
    case "--help":
    case "-h":
      process.stdout.write(`${HELP}\n`);
      return;
    default:
      fail(`unknown command "${command}". Run rigdiff help.`);
  }
}

main(process.argv.slice(2));
