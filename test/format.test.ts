import assert from "node:assert/strict";
import { test } from "node:test";
import { renderChanges, renderShow } from "../src/format.ts";
import type { ChangePoint, Ledger } from "../src/ledger.ts"; import type { CommitRecord } from "../src/types.ts";

test("changes notes several changes at once and an open after-stretch", () => {
  const threeChangesOpen: ChangePoint = {
    agent: "claude-code",
    at: "2026-12-02T09:00:00.000Z",
    session: "c93e5a10aaaa",
    changes: [
      { field: "version", from: "2.1.340", to: "2.1.345" },
      { field: "effort", from: "high", to: "medium" },
      { field: "file:AGENTS.md", from: "1f28c803", to: "08e4e162" },
    ],
    before: { sessions: 2, commits: 2, reverted: 0 },
    after: { sessions: 2, commits: 2, reverted: 2 },
    open: true,
  };
  const twoChangesClosed: ChangePoint = {
    agent: "codex",
    at: "2026-12-01T08:00:00.000Z",
    session: "a1b2c3d4eeee",
    changes: [
      { field: "version", from: "0.143.0", to: "0.144.0" },
      { field: "effort", from: "low", to: "medium" },
    ],
    before: { sessions: 1, commits: 1, reverted: 0 },
    after: { sessions: 1, commits: 1, reverted: 0 },
    open: false,
  };
  const oneChangeClosed: ChangePoint = {
    agent: "claude-code",
    at: "2026-12-01T12:00:00.000Z",
    session: "d4e5f6a7bbbb",
    changes: [{ field: "model", from: "claude-sonnet-4", to: "claude-opus-5-5" }],
    before: { sessions: 1, commits: 0, reverted: 0 },
    after: { sessions: 1, commits: 1, reverted: 0 },
    open: false,
  };

  const threeLines = renderChanges([threeChangesOpen], 4).split("\n");
  const idxThreeLastChange = threeLines.indexOf("  AGENTS.md  changed (1f28c803 → 08e4e162)");
  assert.notEqual(idxThreeLastChange, -1);
  assert.equal(
    threeLines[idxThreeLastChange + 1],
    "  note       3 changes at once: these counts cannot tell which one mattered.",
  );
  assert.equal(
    threeLines[idxThreeLastChange + 2],
    "  before     2 sessions · 2 linked commits · 0 reverted",
  );
  assert.equal(
    threeLines[idxThreeLastChange + 3],
    "  after      2 sessions · 2 linked commits · 2 reverted · so far",
  );

  const twoLines = renderChanges([twoChangesClosed], 4).split("\n");
  const idxTwoLastChange = twoLines.indexOf("  effort   low → medium");
  assert.notEqual(idxTwoLastChange, -1);
  assert.equal(
    twoLines[idxTwoLastChange + 1],
    "  note     2 changes at once: these counts cannot tell which one mattered.",
  );
  assert.equal(
    twoLines[idxTwoLastChange + 2],
    "  before   1 session · 1 linked commit · 0 reverted",
  );
  assert.equal(
    twoLines[idxTwoLastChange + 3],
    "  after    1 session · 1 linked commit · 0 reverted",
  );

  const oneLines = renderChanges([oneChangeClosed], 4).split("\n");
  const idxOneLastChange = oneLines.indexOf("  model   claude-sonnet-4 → claude-opus-5-5");
  assert.notEqual(idxOneLastChange, -1);
  assert.equal(
    oneLines[idxOneLastChange + 1],
    "  before  1 session · 0 linked commits · 0 reverted",
  );
  assert.equal(
    oneLines[idxOneLastChange + 2],
    "  after   1 session · 1 linked commit · 0 reverted",
  );
  assert.equal(oneLines.some((line) => line.trimStart().startsWith("note")), false);
});


test("show says how many matched paths it omitted", () => {
  const sha = "a".repeat(40);
  const commit: CommitRecord = { v: 1, kind: "commit", at: "2026-12-02T09:00:00.000Z", sha, parents: [], files: [], aiTrailers: [] };
  const show = (files: string[], strength: "strong" | "weak") => {
    const ledger: Ledger = {
      sessions: [{ agent: "codex", id: "session-1", start: "2026-12-02T08:00:00.000Z", end: "2026-12-02T08:30:00.000Z", events: 1, prompts: 1, models: ["model-a"], versions: [], efforts: [], permissions: [], approvals: [], sandboxes: [], files: new Set(files) }],
      commits: [commit],
      links: [{ sha, session: "session-1", agent: "codex", strength, files }],
    };
    return renderShow(sha, "subject", commit, ledger, new Map());
  };
  assert.ok(show(["a.ts", "b.ts", "c.ts"], "strong").includes("strong: edited a.ts, b.ts, c.ts)"));
  const four = show(["a.ts", "b.ts", "c.ts", "d.ts"], "strong");
  assert.ok(four.includes("strong: edited a.ts, b.ts, c.ts … and 1 more)"));
  assert.equal(four.includes("d.ts"), false);
  const six = show(["a.ts", "b.ts", "c.ts", "d.ts", "e.ts", "f.ts"], "strong");
  assert.ok(six.includes("… and 3 more)"));
  assert.equal(six.includes("d.ts"), false);
  assert.ok(show(["a.ts", "b.ts", "c.ts", "d.ts"], "weak").includes("weak: nearby activity only"));
});
