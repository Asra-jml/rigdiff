import assert from "node:assert/strict";
import { test } from "node:test";
import { time } from "../src/format.ts";
import { seenLines } from "../src/status.ts";
import type { CommitRecord, EventRecord, LedgerRecord, ResolvedRecord } from "../src/types.ts";

const all = { "claude-code": true, codex: true, "git post-commit": true };
const event = (agent: "claude-code" | "codex", at: string): EventRecord => ({ v: 1, kind: "event", at, agent, event: "Stop", session: "s" });
const commit = (at: string): CommitRecord => ({ v: 1, kind: "commit", at, sha: "a".repeat(40), parents: [], files: [], aiTrailers: [] });
const checkClaude = "check   claude-code: installed but nothing recorded yet. Hooks load when a new Claude Code session starts in this repository.";
const checkCodex = "check   codex: installed but nothing recorded yet. Codex runs new hooks only after you review and trust them with /hooks.";
const checkGit = "check   git post-commit: installed but no commit recorded yet. Make a commit to test it.";

test("nothing installed gives no lines", () => {
  assert.deepEqual(seenLines({ "claude-code": false, codex: false, "git post-commit": false }, [event("codex", "2026-12-18T10:00:00Z")]), []);
});

test("all installed with no records", () => {
  assert.deepEqual(seenLines(all, []), [
    "seen    claude-code nothing yet · codex nothing yet · git post-commit nothing yet",
    checkClaude,
    checkCodex,
    checkGit,
  ]);
});

test("uses the latest event per agent, comparing parsed times", () => {
  const lines = seenLines(all, [
    event("claude-code", "2026-12-18T09:00:00.000Z"),
    event("claude-code", "2026-12-18T10:05:00Z"),
    event("claude-code", "2026-12-18T11:30:00+02:00"),
    event("codex", "2026-12-19T10:00:00Z"),
  ]);
  assert.equal(
    lines[0],
    `seen    claude-code ${time("2026-12-18T10:05:00Z")} · codex ${time("2026-12-19T10:00:00Z")} · git post-commit nothing yet`,
  );
  assert.deepEqual(lines.slice(1), [checkGit]);
  assert.equal(seenLines(all, [event("codex", "2026-12-19T10:00:00Z")])[0]?.includes("claude-code nothing yet"), true);
});

test("a commit marks git post-commit as seen", () => {
  const lines = seenLines(all, [commit("2026-12-18T10:05:00Z")]);
  assert.equal(lines[0], `seen    claude-code nothing yet · codex nothing yet · git post-commit ${time("2026-12-18T10:05:00Z")}`);
  assert.deepEqual(lines.slice(1), [checkClaude, checkCodex]);
});

test("a partial install leaves the missing hook out", () => {
  const lines = seenLines({ ...all, codex: false }, []);
  assert.deepEqual(lines, ["seen    claude-code nothing yet · git post-commit nothing yet", checkClaude, checkGit]);
});

test("an unparseable time never wins or blocks a later record", () => {
  const lines = seenLines({ ...all, codex: false, "git post-commit": false }, [event("claude-code", "bad"), event("claude-code", "2026-12-18T10:05:00Z")]);
  assert.deepEqual(lines, [`seen    claude-code ${time("2026-12-18T10:05:00Z")}`]);
});

test("a resolved record does not count as seen", () => {
  const resolved: ResolvedRecord = {
    v: 1,
    kind: "resolved",
    at: "2026-12-18T10:00:00Z",
    agent: "claude-code",
    session: "s",
    transcriptMtimeMs: 1,
    versions: [],
    models: [],
    requestedModels: [],
    efforts: [],
    approvals: [],
    sandboxes: [],
  };
  const records: LedgerRecord[] = [resolved];
  assert.deepEqual(seenLines({ ...all, codex: false, "git post-commit": false }, records), ["seen    claude-code nothing yet", checkClaude]);
});
