import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { time } from "../src/format.ts";

const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));

test("both version flags report the package version outside a Git repository", (t) => {
  const cwd = mkdtempSync(path.join(os.tmpdir(), "rigdiff-version-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

  for (const flag of ["--version", "-v"]) {
    const result = spawnSync(process.execPath, [cli, flag], { cwd, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), version, flag);
  }
});

/** A throwaway repository with its own HOME and git config, so the user's real setup is never read. */
function sandbox() {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "rigdiff-e2e-")));
  const repo = path.join(root, "repo");
  const home = path.join(root, "home");
  mkdirSync(repo, { recursive: true });
  mkdirSync(home, { recursive: true });
  const gitConfig = path.join(root, "gitconfig");
  writeFileSync(gitConfig, "[user]\n\tname = Test\n\temail = test@example.invalid\n[commit]\n\tgpgsign = false\n");
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: home,
    GIT_CONFIG_GLOBAL: gitConfig,
    GIT_CONFIG_NOSYSTEM: "1",
  };

  const run = (args: string[], options: { input?: string; extraEnv?: NodeJS.ProcessEnv } = {}) => {
    const result = spawnSync(process.execPath, [cli, ...args], {
      cwd: repo,
      env: { ...env, ...options.extraEnv },
      input: options.input ?? "",
      encoding: "utf8",
    });
    return { stdout: result.stdout, stderr: result.stderr, status: result.status };
  };
  const git = (args: string[], extraEnv: NodeJS.ProcessEnv = {}) => {
    const result = spawnSync("git", args, { cwd: repo, env: { ...env, ...extraEnv }, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const hook = (agent: "claude" | "codex", at: string, payload: Record<string, unknown>) => {
    const result = run(["hook", agent], { input: JSON.stringify({ cwd: repo, ...payload }), extraEnv: { RIGDIFF_NOW: at } });
    assert.equal(result.status, 0);
    assert.equal(result.stdout, "", "hooks must print nothing");
  };
  const commit = (message: string, at: string, files: Record<string, string>) => {
    for (const [file, content] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
      writeFileSync(path.join(repo, file), content);
    }
    git(["add", "-A"]);
    git(["commit", "-q", "-m", message], { GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at });
    return git(["rev-parse", "HEAD"]);
  };
  git(["init", "-q", "-b", "main"]);
  return { root, repo, home, run, git, hook, commit };
}

test("a two-day timeline: capture, link, revert and report", () => {
  const box = sandbox();
  const transcripts = path.join(box.home, ".claude", "projects");
  mkdirSync(transcripts, {recursive:true});
  mkdirSync(path.join(box.home, ".codex", "sessions"), {recursive:true});
  const claudeA = path.join(transcripts, "a.jsonl");
  const claudeB = path.join(transcripts, "b.jsonl");
  const codexC = path.join(box.home, ".codex", "sessions", "c.jsonl");
  writeFileSync(
    claudeA,
    [
      JSON.stringify({ version: "2.1.340", message: { role: "user", content: "secret prompt text" }, credential: "sk-should-not-leak" }),
      JSON.stringify({ version: "2.1.340", effort: "high", message: { model: "claude-opus-5-5", content: "secret answer" } }),
    ].join("\n"),
  );
  writeFileSync(claudeB, JSON.stringify({ version: "2.1.345", effort: "high", message: { model: "claude-opus-5-5" } }));
  writeFileSync(
    codexC,
    [
      JSON.stringify({ type: "session_meta", payload: { cli_version: "0.144.0" } }),
      JSON.stringify({ type: "turn_context", payload: { model: "gpt-6.2-sol", effort: "medium", approval_policy: "on-request" } }),
    ].join("\n"),
  );

  writeFileSync(path.join(box.repo, "AGENTS.md"), "Be careful.\n");
  box.commit("Initial", "2026-11-30T09:00:00Z", { "README.md": "hello\n" });

  // Day 1: Claude Code session A edits src/a.ts and commits it.
  box.hook("claude", "2026-12-01T10:00:00Z", {
    hook_event_name: "SessionStart",
    session_id: "session-a",
    model: "claude-opus-5-5",
    source: "startup",
    permission_mode: "acceptEdits",
    transcript_path: claudeA,
  });
  box.hook("claude", "2026-12-01T10:01:00Z", {
    hook_event_name: "UserPromptSubmit",
    session_id: "session-a",
    prompt: "secret prompt text",
    transcript_path: claudeA,
  });
  box.hook("claude", "2026-12-01T10:02:00Z", {
    hook_event_name: "PostToolUse",
    session_id: "session-a",
    tool_name: "Write",
    tool_input: { file_path: path.join(box.repo, "src/a.ts"), content: "secret code" },
  });
  const c1 = box.commit(
    "Add a\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>\nCo-authored-by: Jane Doe <jane@example.com>",
    "2026-12-01T10:05:00Z",
    { "src/a.ts": "export const a = 1;\n" },
  );
  assert.equal(box.run(["hook", "git"]).status, 0);

  // Day 2: AGENTS.md changed and Claude Code updated; session B's commit is later reverted.
  writeFileSync(path.join(box.repo, "AGENTS.md"), "Be careful. Run the tests.\n");
  box.hook("claude", "2026-12-02T10:00:00Z", {
    hook_event_name: "SessionStart",
    session_id: "session-b",
    model: "claude-opus-5-5",
    permission_mode: "acceptEdits",
    transcript_path: claudeB,
  });
  box.hook("claude", "2026-12-02T10:02:00Z", {
    hook_event_name: "PostToolUse",
    session_id: "session-b",
    tool_name: "Edit",
    tool_input: { file_path: path.join(box.repo, "src/b.ts") },
  });
  const c2 = box.commit("Add b", "2026-12-02T10:05:00Z", { "src/b.ts": "export const b = 2;\n", "AGENTS.md": "Be careful. Run the tests.\n" });
  assert.equal(box.run(["hook", "git"]).status, 0);

  // Day 2: a Codex session edits src/c.ts through apply_patch.
  box.hook("codex", "2026-12-02T11:00:00Z", {
    hook_event_name: "SessionStart",
    session_id: "session-c",
    model: "gpt-6.2-sol",
    source: "startup",
    transcript_path: codexC,
  });
  box.hook("codex", "2026-12-02T11:01:00Z", {
    hook_event_name: "PostToolUse",
    session_id: "session-c",
    turn_id: "t1",
    model: "gpt-6.2-sol",
    tool_name: "apply_patch",
    tool_input: { command: ["apply_patch", "*** Begin Patch\n*** Add File: src/c.ts\n+secret patch body\n*** End Patch"] },
  });
  const c3 = box.commit("Add c", "2026-12-02T11:05:00Z", { "src/c.ts": "export const c = 3;\n" });
  assert.equal(box.run(["hook", "git"]).status, 0);

  box.git(["revert", "--no-edit", c2], { GIT_AUTHOR_DATE: "2026-12-02T15:00:00Z", GIT_COMMITTER_DATE: "2026-12-02T15:00:00Z" });
  assert.equal(box.run(["hook", "git"]).status, 0);

  assert.equal(box.run(["sync"]).status, 0);
  const log = box.run(["log"]);
  assert.equal(log.status, 0, log.stderr);
  assert.match(log.stdout, /3 sessions, 4 commits recorded/);
  assert.match(log.stdout, /codex {2}session-/);
  assert.match(log.stdout, /v0\.144\.0 · gpt-6\.2-sol · effort medium · approval on-request/);
  assert.match(log.stdout, new RegExp(`${c2.slice(0, 7)} \\(strong, reverted by `));

  const changes = box.run(["changes"]);
  assert.equal(changes.status, 0, changes.stderr);
  assert.match(changes.stdout, /claude-code · .* · session session-/);
  assert.match(changes.stdout, /version +2\.1\.340 → 2\.1\.345/);
  assert.match(changes.stdout, /AGENTS\.md +changed/);
  assert.match(changes.stdout, /before +1 session · 1 linked commit · 0 reverted/);
  assert.match(changes.stdout, /after +1 session · 1 linked commit · 1 reverted/);
  assert.match(changes.stdout, /associations, not causes/);

  const show = box.run(["show", c1]);
  assert.match(show.stdout, /Linked sessions\n {2}claude-code session-/);
  assert.match(show.stdout, /strong: edited src\/a\.ts/);
  assert.match(show.stdout, /trailers Co-Authored-By: Claude Opus 5\.5/);
  assert.doesNotMatch(show.stdout, /Jane/);

  const showCodex = box.run(["show", c3]);
  assert.match(showCodex.stdout, /codex session-/);

  const ledger = readFileSync(path.join(box.repo, ".git", "rigdiff", "events.jsonl"), "utf8");
  assert.doesNotMatch(ledger, /secret|sk-should-not-leak|credential|jane@example|Jane|Be careful/);
  assert.equal(existsSync(path.join(box.repo, ".git", "rigdiff", "errors.log")), false);
});

test("init previews, installs, stays idempotent and uninstalls", () => {
  const box = sandbox();
  box.commit("Initial", "2026-11-30T09:00:00Z", { "README.md": "hello\n" });

  const preview = box.run(["init"]);
  assert.match(preview.stdout, /Nothing was changed/);
  assert.equal(existsSync(path.join(box.repo, ".claude", "settings.local.json")), false);

  const install = box.run(["init", "--write"]);
  assert.equal(install.status, 0, install.stderr);
  const claude = JSON.parse(readFileSync(path.join(box.repo, ".claude", "settings.local.json"), "utf8"));
  assert.match(claude.hooks.SessionStart[0].hooks[0].command, /cli\.ts" hook claude$/);
  const codex = JSON.parse(readFileSync(path.join(box.repo, ".codex", "hooks.json"), "utf8"));
  assert.equal(codex.hooks.PostToolUse[0].matcher, "apply_patch");
  assert.match(readFileSync(path.join(box.repo, ".git", "info", "exclude"), "utf8"), /\/\.claude\/settings\.local\.json/);
  assert.equal(box.git(["status", "--porcelain"]), "", "installed files are excluded locally, never committed");

  const again = box.run(["init", "--write"]);
  assert.doesNotMatch(again.stdout, /Applied/);

  box.commit("Second", "2026-12-01T09:00:00Z", { "src/x.ts": "x\n" });
  const status = box.run(["status"]);
  assert.match(status.stdout, /0 hook events, 0 transcript reads, 1 commit\n/);
  assert.match(status.stdout, /claude-code installed · codex installed · git post-commit installed/);

  const removed = box.run(["uninstall", "--write"]);
  assert.equal(removed.status, 0, removed.stderr);
  assert.match(box.run(["status"]).stdout, /claude-code not installed · codex not installed · git post-commit not installed/);
});

test("hooks stay silent and succeed outside a repository or on bad input", () => {
  const outside = realpathSync(mkdtempSync(path.join(os.tmpdir(), "rigdiff-outside-")));
  for (const input of ["not json", JSON.stringify({ hook_event_name: "Stop", session_id: "x", cwd: outside })]) {
    const result = spawnSync(process.execPath, [cli, "hook", "claude"], { cwd: outside, input, encoding: "utf8" });
    assert.equal(result.status, 0);
    assert.equal(result.stdout, "");
  }
});

test("status shows whether each installed hook has recorded anything", () => {
  const box = sandbox();
  assert.equal(box.run(["init", "--write"]).status, 0);
  const lines = (out: string) => out.trim().split(/\r?\n/);
  const index = (all: string[], prefix: string) => all.findIndex((line) => line.startsWith(prefix));
  // The CLI must format times in the same zone as time() here, so pass TZ through when it is set.
  const status = () => lines(box.run(["status"], { extraEnv: process.env.TZ !== undefined ? { TZ: process.env.TZ } : {} }).stdout);

  const before = status();
  assert.equal(before.filter((line) => line.startsWith("check   ")).length, 3);
  assert.match(before[index(before, "seen")] ?? "", /claude-code nothing yet · codex nothing yet · git post-commit nothing yet/);

  box.hook("claude", "2026-12-18T10:00:00Z", { hook_event_name: "UserPromptSubmit", session_id: "s1" });
  box.commit("first", "2026-12-18T10:05:00Z", { "a.txt": "a" });

  const after = status();
  const [hooksAt, seenAt, checkAt, errorsAt] = ["hooks", "seen", "check", "errors"].map((prefix) => index(after, prefix));
  for (const at of [hooksAt, seenAt, checkAt, errorsAt]) assert.ok(at !== undefined && at >= 0);
  assert.equal(
    after[seenAt as number],
    `seen    claude-code ${time("2026-12-18T10:00:00Z")} · codex nothing yet · git post-commit ${time("2026-12-18T10:05:00Z")}`,
  );
  const checks = after.filter((line) => line.startsWith("check   "));
  assert.equal(checks.length, 1);
  assert.match(checks[0] ?? "", /^check   codex: /);
  assert.ok((hooksAt as number) < (seenAt as number));
  assert.ok((seenAt as number) < (checkAt as number));
  assert.ok((checkAt as number) < (errorsAt as number));
});

test("pause, preview purge and resume with a retained named baseline", () => {
  const box = sandbox();
  assert.equal(box.run(["snapshot", "--name", "baseline"]).status, 0);
  const send = () => box.hook("codex", "2026-12-18T10:00:00Z", { hook_event_name: "Stop", session_id: "s" });
  send();
  assert.match(box.run(["disable"]).stdout, /paused/);
  send();
  assert.match(box.run(["purge"]).stdout, /Preview/);
  assert.match(box.run(["status"]).stdout, /1 hook event,/);
  assert.match(box.run(["purge", "--write"]).stdout, /removed/);
  assert.match(box.run(["status"]).stdout, /0 hook events/);
  assert.equal(box.run(["compare", "baseline", "current", "--json"]).status, 0);
  assert.match(box.run(["enable"]).stdout, /enabled/);
  send();
  assert.match(box.run(["privacy"]).stdout, /enabled/);
  assert.match(box.run(["status"]).stdout, /1 hook event,/);
});

test("a human commit in a second worktree cannot claim a first-tree edit", () => {
  const box = sandbox();
  box.commit("base", "2026-11-30T09:00:00Z", { "a.txt": "a" });
  const other = path.join(box.root, "other");
  box.git(["worktree", "add", "-b", "second", other]);
  assert.equal(box.run(["init", "--write"]).status, 0);
  box.hook("claude", "2026-12-01T10:00:00Z", {
    hook_event_name: "PostToolUse", tool_name: "Edit", tool_input: { file_path: "a.txt" }, session_id: "first-tree"
  });
  writeFileSync(path.join(other, "a.txt"), "human");
  box.git(["-C", other, "commit", "-am", "human"], { GIT_COMMITTER_DATE: "2026-12-01T10:01:00Z" });
  const result = box.run(["show", "second"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /human/);
  assert.doesNotMatch(result.stdout, /strong:|first-tr/);
  assert.match(box.run(["status"]).stdout, /1 commit\n/);
});

test("invalid write requests cannot alter hooks or recording state", (t) => {
  const box = sandbox();
  t.after(() => rmSync(box.root, { recursive: true, force: true }));
  const settings = path.join(box.repo, ".claude", "settings.local.json");
  const reject = (...args: string[]) => {
    const result = box.run(args);
    assert.equal(result.status, 1, args.join(" "));
    assert.match(result.stderr, /Usage:/);
    assert.equal(result.stdout, "");
  };
  reject("init", "--write", "--agent");
  reject("init", "--agent", "claude", "--agent", "codex", "--write");
  reject("init", "--write", "--write");
  reject("disable", "--help");
  reject("sync", "--help");
  assert.equal(existsSync(settings), false);
  assert.equal(box.run(["init", "--write", "--agent", "claude"]).status, 0);
  assert.equal(existsSync(path.join(box.repo, ".codex", "hooks.json")), false);
  const original = readFileSync(settings, "utf8");
  reject("uninstall", "--help", "--write");
  assert.equal(readFileSync(settings, "utf8"), original);
  assert.equal(box.run(["disable"]).status, 0);
  reject("enable", "--dry-run");
  reject("purge", "--write", "--unexpected");
  assert.match(box.run(["privacy"]).stdout, /Recording paused/);
});
