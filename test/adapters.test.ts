import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync, rmSync, mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fromClaude } from "../src/adapters/claude.ts";
import { fromCodex, patchFiles } from "../src/adapters/codex.ts";
import { findRepo } from "../src/store.ts";
import { aiTrailers, headCommit } from "../src/adapters/git.ts";

const top = realpathSync(mkdtempSync(path.join(os.tmpdir(), "rigdiff-adapters-")));
after(() => rmSync(top, { recursive: true, force: true }));
mkdirSync(path.join(top, "src"), { recursive: true });
const context = { cwd: top, top, now: "2026-12-01T10:00:00.000Z" };

test("Claude Code: keeps named fields and drops everything else", () => {
  const entry = fromClaude(
    {
      hook_event_name: "SessionStart",
      session_id: "session-a",
      model: "claude-opus-5-5",
      source: "startup",
      permission_mode: "acceptEdits",
      effort: "high",
      transcript_path: "/tmp/a.jsonl",
      credential: "sk-should-not-leak",
      account: { email: "someone@example.com" },
    },
    context,
  );
  assert.ok(entry);
  assert.equal(entry.model, "claude-opus-5-5");
  assert.equal(entry.permission, "acceptEdits");
  assert.equal(entry.effort, "high");
  const serialized = JSON.stringify(entry);
  assert.doesNotMatch(serialized, /sk-should-not-leak|someone@example\.com|credential|account/);
});

test("both agents count prompt submissions without retaining text or a digest", () => {
  for (const adapt of [fromClaude, fromCodex]) {
    const event = { hook_event_name: "UserPromptSubmit", session_id: "s", prompt_id: "p1", turn_id: "p1" };
    const entry = adapt({ ...event, prompt: "fix the login bug" }, context);
    assert.ok(entry);
    assert.equal(entry.turn, "p1");
    assert.deepEqual(entry, adapt(event, context));
    assert.equal("promptSha" in entry, false);
  }
});

test("Claude Code: records edited files relative to the repository only", () => {
  const entry = fromClaude(
    {
      hook_event_name: "PostToolUse",
      session_id: "s",
      tool_name: "Write",
      tool_input: { file_path: path.join(top, "src", "a.ts"), content: "secret code" },
      tool_response: { filePath: "/etc/hosts" },
    },
    context,
  );
  assert.deepEqual(entry?.files, ["src/a.ts"]);
  assert.doesNotMatch(JSON.stringify(entry), /secret code|etc\/hosts/);
});

test("Claude Code: a model switch records both models", () => {
  const entry = fromClaude(
    { hook_event_name: "PostModelSwitch", session_id: "s", from_model: "claude-opus-5-5", to_model: "claude-sonnet-5-5" },
    context,
  );
  assert.equal(entry?.model, "claude-sonnet-5-5");
  assert.equal(entry?.fromModel, "claude-opus-5-5");
});

test("rejects messages without an event or session", () => {
  assert.equal(fromClaude({ session_id: "s" }, context), null);
  assert.equal(fromCodex({ hook_event_name: "Stop" }, context), null);
});

test("Codex: takes the model from every event and file paths from patch headers", () => {
  const patch = "*** Begin Patch\n*** Update File: src/c.ts\n@@\n-old secret\n+new secret\n*** Add File: docs/x.md\n+hello\n*** End Patch";
  const entry = fromCodex(
    {
      hook_event_name: "PostToolUse",
      session_id: "c",
      turn_id: "t1",
      model: "gpt-6.2-sol",
      permission_mode: "default",
      tool_name: "apply_patch",
      tool_input: { command: ["apply_patch", patch] },
    },
    context,
  );
  assert.equal(entry?.model, "gpt-6.2-sol");
  assert.equal(entry?.turn, "t1");
  assert.deepEqual(entry?.files, ["src/c.ts", "docs/x.md"]);
  assert.doesNotMatch(JSON.stringify(entry), /secret|hello/);
});

test("patchFiles finds headers wherever the patch text sits", () => {
  assert.deepEqual(patchFiles("*** Begin Patch\n*** Delete File: old.ts\n*** End Patch"), ["old.ts"]);
  assert.deepEqual(patchFiles({ input: "*** Update File: a.ts\n*** Move to: b.ts" }), ["a.ts", "b.ts"]);
  assert.deepEqual(patchFiles({ command: "ls -la" }), []);
});

test("aiTrailers keeps AI authors by name and skips humans and emails", () => {
  const block = [
    "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>",
    "Co-authored-by: Jane Doe <jane@example.com>",
    "Co-authored-by: aider (gpt-6.2-sol) <aider@aider.chat>",
    "Assisted-by: LLM",
    "Agent-Logs-Url: https://github.com/example/repo/actions/runs/1",
    "Signed-off-by: Jane Doe <jane@example.com>",
  ].join("\n");
  const trailers = aiTrailers(block);
  assert.deepEqual(trailers, [
    "Co-Authored-By: Claude Opus 5.5",
    "Co-authored-by: aider (gpt-6.2-sol)",
    "Assisted-by: LLM",
    "Agent-Logs-Url",
  ]);
  assert.doesNotMatch(trailers.join(" "), /Jane|example\.com|noreply|https/);
});

test("AI trailers discard bare emails, multiple addresses and free text", () => {
  assert.deepEqual(aiTrailers("Assisted-by: Claude jane@example.invalid"), ["Assisted-by: Claude"]);
  assert.deepEqual(aiTrailers("Generated-by: Codex <a@b> <c@d> token=secret"), ["Generated-by: Codex"]);
  assert.deepEqual(aiTrailers("Co-authored-by: Jane <noreply@openai.com>"), []);
});

test("Git paths preserve Unicode, spaces and embedded delimiters", () => {
  const git = (...args: string[]) => execFileSync("git", args, {
    cwd: top, env: { ...process.env, HOME: top, GIT_CONFIG_GLOBAL: path.join(top, "empty"), GIT_CONFIG_NOSYSTEM: "1" },
  });
  git("init", "-q");
  const files = ["café.ts", "src/a b.ts"];
  if (process.platform !== "win32") files.push("src/tab\tline\nbreak.ts");
  for (const file of files) writeFileSync(path.join(top, file), "x");
  git("add", "--", ...files);
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "test");
  const repo = findRepo(top);
  assert.ok(repo);
  assert.deepEqual(headCommit(repo)?.files.sort(), files.sort());
});
