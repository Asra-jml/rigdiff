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
import { runComparison } from "./compare.ts";
import { LIMIT, control, bytes, recording, append, eventsFile, findRepo, logError, readRecords, type Repo } from "./store.ts";
import { nowIso, record, scalar, tryGit } from "./util.ts";

const VERSION = "0.0.1";

const HELP = `rigdiff ${VERSION}: what changed in my AI coding setup, and what happened afterwards?

Usage
  rigdiff snapshot [--name NAME] [--json]             Fingerprint current setup files, optionally save a baseline
  rigdiff compare FROM TO [--plan] [--json]             Compare a name, current or git:REF and optionally suggest checks
  rigdiff privacy                                      Inspect local recording and size limits
  rigdiff disable | enable                             Pause or resume automatic recording across worktrees
  rigdiff purge [--write]                              Preview or delete events and errors, then leave paused
  rigdiff init [--agent claude|codex|all] [--write]   Preview, or with --write install, hooks for this repository
  rigdiff uninstall [--write]                          Preview, or with --write remove, rigdiff's hooks
  rigdiff log [-n 20]                                  Recent sessions, their rig and possible commit links
  rigdiff changes [--agent claude-code|codex]         Rig changes over time, with what followed each one
  rigdiff show <commit>                                Possible sessions for a commit, and whether it was reverted
  rigdiff sync                                         Read allowed local transcripts for metadata
  rigdiff status                                       Where the ledger is and which hooks are installed

Agents call these, not you
  rigdiff hook claude | hook codex | hook git

Data lives under the Git common directory. See docs/PRIVACY.md.`;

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
  return buildLedger(readRecords(repo));
}

function loadReverts(repo: Repo): Map<string, string> {
  return parseReverts(tryGit(["log", "--format=%H%x1f%B%x1e", "-n", "5000"], repo.top) ?? "");
}

/** Called by agents. Keep output silent and fail open on recording errors. */
function runHook(target: string | undefined): void {
  let repo: Repo | null = null;
  try {
    if (target === "git") {
      repo = findRepo(process.cwd());
      if (!repo || recording(repo) !== "enabled") return;
      const commit = headCommit(repo);
      if (commit) append(repo, commit);
      return;
    }
    if (target !== "claude" && target !== "codex") return;
    if (process.stdin.isTTY) return;
    const payload = record(JSON.parse(readFileSync(0, "utf8")));
    if (!payload) return;
    const reported = scalar(payload.cwd, 1000);
    const cwd = reported && existsSync(reported) ? reported : process.cwd();
    repo = findRepo(cwd);
    if (!repo || recording(repo) !== "enabled") return;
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

// Validate the full request before opening a repository or planning any writes.
function writeOptions(command: "init" | "uninstall" | "purge", args: string[]) {
  let write = false;
  let agent: "claude" | "codex" | "all" | undefined;
  const usage = command === "init" ? "init [--agent claude|codex|all]" : command;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--write" && !write) {
      write = true;
    } else if (command === "init" && args[i] === "--agent" && !agent) {
      const value = args[++i];
      if (value !== "claude" && value !== "codex" && value !== "all") fail("Usage: rigdiff " + usage + " [--write]");
      agent = value;
    } else {
      fail("Usage: rigdiff " + usage + " [--write]");
    }
  }
  return { write, agent: agent ?? "all" } as const;
}

function main(args: string[]): void {
  const [command, ...rest] = args;
  if ((command === "enable" || command === "disable" || command === "sync") && rest.length) {
    fail("Usage: rigdiff " + command);
  }
  switch (command) {
    case "hook":
      runHook(rest[0]);
      return;
    case "snapshot":
    case "compare": {
      const repo = openRepo();
      console.log(runComparison(command, rest, repo, () => loadLedger(repo)));
      return;
    }
    case "disable":
    case "enable": {
      const repo = openRepo();
      control(repo, command);
      console.log("Recording " + recording(repo) + " across all worktrees.");
      return;
    }
    case "purge": {
      const { write } = writeOptions(command, rest);
      const repo = openRepo();
      if (write) {
        control(repo, "purge");
        console.log("Events and errors removed. Recording paused. Named snapshots and hooks retained.");
      } else {
        console.log("Preview only. purge --write pauses all worktrees and deletes events.jsonl and errors.log in " + repo.dir + ". Named snapshots and hooks retained.");
      }
      return;
    }
    case "privacy": {
      const repo = openRepo();
      console.log("Local directory " + repo.dir);
      console.log("Recording " + recording(repo) + " across worktrees · " + bytes(eventsFile(repo)) + " / " + LIMIT + " event bytes");
      console.log("Stores IDs, paths, Git metadata, setup fingerprints and reported settings. Only sync reads transcripts. No model calls.");
      console.log("disable pauses recording. purge previews event and error deletion. Remove named snapshots separately from snapshots/.");
      return;
    }
    case "init": {
      const { write, agent } = writeOptions(command, rest);
      printSteps(planInstall(openRepo(), agent === "all" ? ["claude", "codex"] : [agent]), write);
      return;
    }
    case "uninstall": {
      const { write } = writeOptions(command, rest);
      const steps = planUninstall(openRepo());
      if (!steps.length) {
        process.stdout.write("No rigdiff hooks found.\n");
        return;
      }
      printSteps(steps, write);
      return;
    }
    case "sync": {
      const repo = openRepo();
      if (recording(repo) !== "enabled") fail("recording paused or full");
      const written = syncRepo(repo, readRecords(repo));
      if (recording(repo) !== "enabled") fail("recording paused or full during sync");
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
      const sha = tryGit(["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`], repo.top);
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
      const errorLines = bytes(errors) ? readFileSync(errors, "utf8").trim().split("\n").filter(Boolean) : [];
      const hooks = installState(repo);
      const state = Object.entries(hooks)
        .map(([name, installed]) => `${name} ${installed ? "installed" : "not installed"}`)
        .join(" · ");
      process.stdout.write(
        [
          `rigdiff ${VERSION}`,
          `ledger  ${eventsFile(repo)}`,
          `        ${count("event", "hook event")}, ${count("resolved", "transcript read")}, ${count("commit", "commit")}`,
          `storage ${bytes(eventsFile(repo))} / ${LIMIT} event bytes · recording ${recording(repo)}`,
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

try {
  main(process.argv.slice(2));
} catch (error) {
  fail(error instanceof Error ? error.message : "command failed");
}
