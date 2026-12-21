import assert from "node:assert/strict";
import { test } from "node:test";
import { buildLedger, changePoints, parseReverts, revertedBy, rigOf, mixedFields, sessionForLink } from "../src/ledger.ts";
import { resolveTranscript } from "../src/resolve.ts";
import type { CommitRecord, EventRecord, LedgerRecord, ResolvedRecord } from "../src/types.ts";

function event(session: string, at: string, extra: Partial<EventRecord> = {}): EventRecord {
  return { v: 1, kind: "event", worktree: "main", at, agent: "claude-code", event: "PostToolUse", session, ...extra };
}

function resolved(session: string, versions: string[], models: string[]): ResolvedRecord {
  return {
    v: 1,
    kind: "resolved", worktree: "main",
    at: "2026-12-05T00:00:00.000Z",
    agent: "claude-code",
    session,
    transcriptMtimeMs: 1,
    versions,
    models,
    requestedModels: [],
    efforts: [],
    approvals: [],
    sandboxes: [],
  };
}

function commit(sha: string, at: string, files: string[]): CommitRecord {
  return { v: 1, kind: "commit", worktree: "main", at, sha, parents: [], files, aiTrailers: [] };
}

test("resolveTranscript reads Claude Code versions and ranks real model IDs", () => {
  const text = [
    JSON.stringify({ version: "2.1.340", message: { model: "claude-opus-5-5" }, effort: "high", credential: "x" }),
    JSON.stringify({ version: "2.1.340", message: { model: "claude-opus-5-5" } }),
    JSON.stringify({ version: "2.1.341", message: { model: "claude-haiku-5-5" }, requestedModel: "opus" }),
    JSON.stringify({ message: { model: "<synthetic>" } }),
    JSON.stringify({ message: { model: "sonnet" } }),
    "not json",
  ].join("\n");
  const result = resolveTranscript("claude-code", text);
  assert.deepEqual(result.versions, ["2.1.340", "2.1.341"]);
  assert.deepEqual(result.models, ["claude-opus-5-5", "claude-haiku-5-5"]);
  assert.deepEqual(result.requestedModels, ["opus"]);
  assert.deepEqual(result.efforts, ["high"]);
});

test("resolveTranscript reads Codex rollout metadata", () => {
  const text = [
    JSON.stringify({ type: "session_meta", payload: { cli_version: "0.144.0", git: { repository_url: "x" } } }),
    JSON.stringify({
      type: "turn_context",
      payload: { model: "gpt-6.2-sol", effort: "medium", approval_policy: "on-request", sandbox_policy: { type: "workspace-write" } },
    }),
    JSON.stringify({ type: "response_item", payload: { content: "secret" } }),
  ].join("\n");
  const result = resolveTranscript("codex", text);
  assert.deepEqual(result.versions, ["0.144.0"]);
  assert.deepEqual(result.models, ["gpt-6.2-sol"]);
  assert.deepEqual(result.efforts, ["medium"]);
  assert.deepEqual(result.approvals, ["on-request"]);
  assert.deepEqual(result.sandboxes, ["workspace-write"]);
});

test("commits link strongly by shared files and weakly by time only when nothing shares files", () => {
  const records: LedgerRecord[] = [
    event("a", "2026-12-01T10:00:00.000Z", { files: ["src/a.ts"] }),
    event("b", "2026-12-01T10:01:00.000Z", { files: ["src/b.ts"] }),
    commit("1111111111", "2026-12-01T10:05:00.000Z", ["src/a.ts"]),
    commit("2222222222", "2026-12-01T10:06:00.000Z", ["README.md"]),
    commit("3333333333", "2026-12-01T13:00:00.000Z", ["src/a.ts"]),
  ];
  const ledger = buildLedger(records);
  const linksFor = (sha: string) => ledger.links.filter((link) => link.sha === sha);
  assert.deepEqual(linksFor("1111111111"), [{ sha: "1111111111", session: "a", agent: "claude-code", worktree: "main", files: ["src/a.ts"], strength: "strong" }]);
  assert.deepEqual(
    linksFor("2222222222").map((link) => [link.session, link.strength]),
    [
      ["a", "weak"],
      ["b", "weak"],
    ],
  );
  assert.deepEqual(linksFor("3333333333"), []);
});

test("change points ignore unknowns and count what followed", () => {
  const setupOne = { "AGENTS.md": "aaaa" };
  const setupTwo = { "AGENTS.md": "bbbb" };
  const records: LedgerRecord[] = [
    event("s1", "2026-12-01T10:00:00.000Z", { event: "SessionStart", setup: setupOne, files: ["a.ts"] }),
    resolved("s1", ["2.1.340"], ["claude-opus-5-5"]),
    event("s2", "2026-12-02T10:00:00.000Z", { event: "SessionStart", setup: setupOne, files: ["b.ts"] }),
    event("s3", "2026-12-03T10:00:00.000Z", { event: "SessionStart", setup: setupTwo, files: ["c.ts"] }),
    resolved("s3", ["2.1.345"], ["claude-opus-5-5"]),
    commit("aaaaaaa1", "2026-12-01T10:05:00.000Z", ["a.ts"]),
    commit("ccccccc3", "2026-12-03T10:05:00.000Z", ["c.ts"]),
  ];
  const ledger = buildLedger(records);
  const reverts = parseReverts(`ddddddd4\u001fRevert\n\nThis reverts commit ccccccc3.\u001e`);
  const points = changePoints(ledger, reverts);
  assert.equal(points.length, 1, "s2 has an unknown version, which is not a change");
  const [point] = points;
  assert.equal(point?.session, "s3");
  assert.deepEqual(point?.changes, [
    { field: "version", from: "2.1.340", to: "2.1.345" },
    { field: "file:AGENTS.md", from: "aaaa", to: "bbbb" },
  ]);
  assert.deepEqual(point?.before, { sessions: 2, commits: 1, reverted: 0 });
  assert.deepEqual(point?.after, { sessions: 1, commits: 1, reverted: 1 });
});

test("revertedBy matches full and abbreviated SHAs", () => {
  const reverts = parseReverts(`beef\u001fRevert x\n\nThis reverts commit 1234567.\u001e`);
  assert.equal(revertedBy("1234567890abcdef", reverts), "beef");
  assert.equal(revertedBy("7654321", reverts), undefined);
});

test("change points mark only the newest one per agent as open", () => {
  const records: LedgerRecord[] = [
    event("c1", "2026-12-01T10:00:00.000Z", { event: "SessionStart", setup: { "AGENTS.md": "aaaa" } }),
    event("x1", "2026-12-01T11:00:00.000Z", { agent: "codex", event: "SessionStart", setup: { "AGENTS.md": "1111" } }),
    event("c2", "2026-12-02T10:00:00.000Z", { event: "SessionStart", setup: { "AGENTS.md": "bbbb" } }),
    event("x2", "2026-12-03T11:00:00.000Z", { agent: "codex", event: "SessionStart", setup: { "AGENTS.md": "2222" } }),
    event("c3", "2026-12-04T10:00:00.000Z", { event: "SessionStart", setup: { "AGENTS.md": "cccc" } }),
    event("c4", "2026-12-05T10:00:00.000Z", { event: "SessionStart", setup: { "AGENTS.md": "cccc" } }),
  ];
  const points = changePoints(buildLedger(records), new Map());
  assert.deepEqual(
    points.map((point) => [point.agent, point.session, point.open]),
    [
      ["claude-code", "c2", false],
      ["codex", "x2", true],
      ["claude-code", "c3", true],
    ],
  );
});

const t = (minute: number) => new Date(Date.UTC(2026, 11, 1, 10, minute)).toISOString();

test("future, stale, and already-committed edits cannot claim commits", () => {
  const ledger = buildLedger([
    event("a", t(0), { files: ["x", "old"] }),
    commit("first", t(1), ["x", "future"]),
    event("a", t(2), { files: ["future"] }),
    commit("reused", t(3), ["x"]),
    event("a", t(31)),
    commit("stale", t(32), ["old"]),
    event("b", t(40), { files: ["late"] }),
    commit("backdated", t(33), ["late"]),
    event("b", t(33), { files: ["late"] }),
    commit("backdated", t(33), ["late"]),
  ]);
  assert.deepEqual(ledger.links.map((link) => [link.sha, link.strength, link.files]), [
    ["first", "strong", ["x"]],
    ["reused", "weak", []],
    ["stale", "weak", []],
    ["backdated", "weak", []],
  ]);
});

test("identical session IDs cannot cross worktree or agent boundaries", () => {
  const ledger = buildLedger([
    event("same", t(0), { files: ["x"], model: "m1" }),
    { ...commit("other", t(1), ["x"]), worktree: "other" },
    event("same", t(2), { worktree: "other", files: ["x"], model: "m2" }),
    event("same", t(3), { agent: "codex", files: ["z"], model: "m3" }),
    commit("z", t(4), ["z"]),
    { ...commit("x", t(5), ["x"]), worktree: "other" },
    commit("main", t(6), ["x"]),
  ]);
  assert.equal(ledger.sessions.length, 3);
  assert.deepEqual(ledger.links.map((link) => [link.sha, sessionForLink(ledger, link)?.models]), [
    ["z", ["m3"]], ["x", ["m2"]], ["main", ["m1"]],
  ]);
  assert.deepEqual(changePoints(ledger, new Map()), []);
});

test("ambiguous and time-only links do not inflate either side of a rig change", () => {
  const ledger = buildLedger([
    event("a", t(0), { files: ["shared"], model: "m1" }),
    event("b", t(2), { files: ["shared"], model: "m2" }),
    commit("abc1234", t(4), ["shared"]),
    commit("bbc1234", t(5), ["unrelated"]),
  ]);
  assert.deepEqual(ledger.links.map((l) => l.strength), ["ambiguous", "ambiguous", "weak", "weak"]);
  const [point] = changePoints(ledger, new Map([["abc1234", "revert"], ["bbc1234", "revert"]]));
  assert.deepEqual(point?.before, { sessions: 1, commits: 0, reverted: 0 });
  assert.deepEqual(point?.after, { sessions: 1, commits: 0, reverted: 0 });
});

test("A → B → A preserves the last observation and identifies a mixed session", () => {
  const ledger = buildLedger([
    event("a", t(0), { effort: "high", permission: "default", model: "m1" }),
    event("a", t(1), { effort: "low", permission: "plan" }),
    event("a", t(2), { effort: "high", permission: "default", files: ["x"] }),
    commit("aaaaaaa", t(3), ["x"]),
    event("b", t(4), { model: "m2" }),
  ]);
  const [session] = ledger.sessions;
  assert.ok(session);
  assert.equal(rigOf(session).effort, "high");
  assert.equal(rigOf(session).permission, "default");
  assert.deepEqual(mixedFields(session), ["effort", "permission"]);
  assert.equal(changePoints(ledger, new Map())[0]?.before.commits, 0);
});

test("merge and legacy records without worktree evidence do not claim file matches", () => {
  const ledger = buildLedger([
    event("a", t(0), { files: ["x"], worktree: undefined }),
    { ...commit("old", t(1), ["x"]), worktree: undefined },
    event("b", t(2), { files: ["x"] }),
    { ...commit("merge", t(3), ["x"]), parents: ["left", "right"] },
  ]);
  assert.deepEqual(ledger.links.map((l) => l.strength), ["weak", "weak"]);
});

test("revert text in prose does not count as an explicit reference", () => {
  const refs = parseReverts("a\u001fExample: This reverts commit 1234567.\u001eb\u001fThis reverts commit 7654321.\u001e");
  assert.deepEqual([...refs], [["7654321", "b"]]);
});
