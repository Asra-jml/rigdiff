import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
const root = realpathSync(mkdtempSync(join(tmpdir(), "rigdiff-demo-")));

try {
  const cwd = join(root, "repo");
  const home = join(root, "home");
  mkdirSync(cwd);
  mkdirSync(home);
  // Never inherit a caller's Git index, hook path, identity or agent configuration.
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    GIT_CONFIG_GLOBAL: join(home, ".gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Demo",
    GIT_AUTHOR_EMAIL: "demo@example.invalid",
    GIT_COMMITTER_NAME: "Demo",
    GIT_COMMITTER_EMAIL: "demo@example.invalid",
    TZ: "UTC",
    LC_ALL: "C",
  };
  const git = (at, ...args) =>
    execFileSync("git", args, {
      cwd,
      env: { ...env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at, RIGDIFF_NOW: at },
      encoding: "utf8",
    });
  const rigdiff = (args, at, input = "") =>
    execFileSync(process.execPath, [cli, ...args], {
      cwd,
      env: { ...env, RIGDIFF_NOW: at },
      input,
      encoding: "utf8",
    }).trim();

  function session(day, id, effort, seconds) {
    const event = (minute, payload) =>
      rigdiff(["hook", "claude"], day + "T09:" + minute + ":00Z", JSON.stringify({ cwd, session_id: id, ...payload }));
    event("00", { hook_event_name: "SessionStart", effort, model: "demo-model" });
    writeFileSync(join(cwd, "cache.ts"), `export const ttlSeconds = ${seconds};\n`);
    event("02", { hook_event_name: "PostToolUse", tool_name: "Write", tool_input: { file_path: "cache.ts" } });
    const commitTime = day + "T09:05:00Z";
    git(commitTime, "add", "cache.ts");
    git(commitTime, "commit", "-q", "-m", `Set cache lifetime to ${seconds} seconds`);
  }

  console.log("Synthetic Claude Code events · real Git commits and revert · temporary repository");
  const start = "2026-12-01T08:55:00Z";
  git(start, "init", "-q", "--template=", "-b", "main");
  rigdiff(["init", "--agent", "claude", "--write"], start);
  const instructions = join(cwd, "AGENTS.md");
  writeFileSync(instructions, "Run cache tests before committing.\n");
  console.log("\n$ rigdiff snapshot --name baseline");
  rigdiff(["snapshot", "--name", "baseline"], start);
  session("2026-12-01", "day-one", "high", 60);

  writeFileSync(instructions, "Run all tests before committing.\n");
  const next = "2026-12-02T08:55:00Z";
  console.log("\n$ rigdiff compare baseline current");
  console.log(rigdiff(["compare", "baseline", "current"], next));
  session("2026-12-02", "day-two", "medium", 600);

  console.log("\n$ rigdiff compare git:HEAD~1 git:HEAD --plan");
  console.log(rigdiff(["compare", "git:HEAD~1", "git:HEAD", "--plan"], next));

  const end = "2026-12-02T11:00:00Z";
  git(end, "revert", "--no-edit", "HEAD");
  console.log("\n$ rigdiff changes");
  console.log(rigdiff(["changes"], end));
  console.log("\n$ rigdiff show HEAD~1");
  console.log(rigdiff(["show", "HEAD~1"], end));
} finally {
  rmSync(root, { recursive: true, force: true });
}
