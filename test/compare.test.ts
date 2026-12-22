import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { runComparison } from "../src/compare.ts";
import { buildLedger } from "../src/ledger.ts";
import { findRepo } from "../src/store.ts";
import { git } from "../src/util.ts";
import type { CommitRecord, EventRecord } from "../src/types.ts";

function sandbox(t: TestContext) {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "compare-")));
  const env = process.env;
  process.env = { PATH: env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: "1" };
  t.after(() => {
    process.env = env;
    rmSync(root, { recursive: true, force: true });
  });
  git(["init", "-q"], root);
  const repo = findRepo(root)!;
  const noLedger = (): never => assert.fail("Snapshot commands must not load transcripts or the ledger");
  const save = (...args: string[]) => runComparison("snapshot", args, repo, noLedger);
  const compare = (...args: string[]) => runComparison("compare", args, repo, noLedger);
  return { root, repo, save, compare };
}

test("snapshot preview and named comparison work before installation", (t) => {
  const { root, repo, save, compare } = sandbox(t);
  const file = path.join(root, "AGENTS.md");
  writeFileSync(file, "private instructions");
  assert.doesNotMatch(save(), /private instructions/);
  assert.equal(existsSync(repo.dir), false);
  const baseline = JSON.parse(save("--name", "known-good", "--json"));
  assert.match(baseline.setup["AGENTS.md"], /^[a-f0-9]{16}$/);
  assert.doesNotMatch(readFileSync(path.join(repo.dir, "snapshots/known-good.json"), "utf8"), /private instructions/);
  assert.match(compare("known-good", "current"), /No observed differences/);
  writeFileSync(file, "new instructions");
  const diff = JSON.parse(compare("known-good", "current", "--json"));
  assert.deepEqual(diff.changes.map((c: { field: string }) => c.field), ["file:AGENTS.md"]);
  assert.ok(diff.unknown.includes("model"));
  save("--name", "second");
  assert.match(compare("known-good", "second"), /AGENTS.md/);
  writeFileSync(file, Buffer.alloc(2_000_001));
  const unknown = JSON.parse(compare("known-good", "current", "--json"));
  assert.ok(unknown.unknown.includes("file:AGENTS.md"));
  assert.deepEqual(unknown.changes, []);
});

test("snapshot names are bounded and cannot overwrite, escape or follow links", (t) => {
  const { root, repo, save, compare } = sandbox(t);
  for (const name of ["../secret", "a/b", "current", "x".repeat(49)]) assert.throws(() => save("--name", name));
  save("--name", "saved");
  assert.throws(() => save("--name", "saved"), /already exists/);
  if (process.platform !== "win32") {
    const link = path.join(repo.dir, "snapshots/link.json");
    symlinkSync(path.join(root, "private"), link);
    assert.throws(() => compare("link", "current"), /Unsafe/);
    assert.throws(() => save("--name", "link"));
    rmSync(link);
  }
  for (let i = 1; i < 32; i++) save("--name", "n" + i);
  assert.throws(() => save("--name", "full"), /limit/);
});

test("compare requires a unique supported session, loads once and hides mixed observations", (t) => {
  const { root, repo } = sandbox(t);
  const create = () => {
    git(["-c", "user.name=Test", "-c", "user.email=t@example.invalid", "commit", "--allow-empty", "-qm", "test"], root);
    return git(["rev-parse", "HEAD"], root);
  };
  const at = "2026-01-01T10:00:00Z";
  const event: EventRecord = {
    v: 1, kind: "event", at, agent: "codex", event: "SessionStart", session: "one", worktree: "a",
    model: "m1", effort: "high", files: ["x"], setup: { "AGENTS.md": null },
  };
  const a: CommitRecord = { v: 1, kind: "commit", at, sha: create(), worktree: "a", files: ["x"], parents: [], aiTrailers: [] };
  const b = { ...a, sha: create() };
  const event2 = { ...event, model: "m2", session: "two", effort: "low" };
  let ledger = buildLedger([event, a, event2, b]);
  let loads = 0;
  const compare = () => JSON.parse(runComparison("compare", ["HEAD~1", "git:HEAD", "--json"], repo, () => {
    loads++;
    return ledger;
  }));
  assert.deepEqual(compare().changes.map((c: { field: string }) => c.field), ["model", "effort"]);
  assert.equal(loads, 1);
  ledger = buildLedger([event, a, event2, { ...event2, effort: "high", setup: { "AGENTS.md": "1234567890abcdef" } }, b]);
  assert.ok(compare().unknown.includes("effort"));
  assert.ok(compare().unknown.includes("file:AGENTS.md"));
  ledger = buildLedger([event, a, b]);
  assert.throws(compare, /single file-supported/);
  ledger = buildLedger([event, event2, a, b]);
  assert.throws(compare, /single file-supported/);
});

test("git prefix selects a branch even when a snapshot has the same name", (t) => {
  const { root, repo, save, compare } = sandbox(t);
  writeFileSync(path.join(root, "example.txt"), "synthetic");
  git(["add", "example.txt"], root);
  git(["-c", "user.name=Test", "-c", "user.email=t@example.invalid", "commit", "-qm", "fixture"], root);
  git(["branch", "stable"], root);
  const sha = git(["rev-parse", "HEAD"], root);
  save("--name", "stable");

  const snapshot = JSON.parse(compare("stable", "current", "--json"));
  assert.deepEqual(snapshot.from, { label: "stable", evidence: "snapshot" });

  const at = "2026-01-01T10:00:00Z";
  const event: EventRecord = {
    v: 1, kind: "event", at, agent: "codex", event: "SessionStart", session: "fixture", worktree: "fixture",
    files: ["example.txt"], setup: {},
  };
  const commit: CommitRecord = {
    v: 1, kind: "commit", at, sha, worktree: "fixture", files: ["example.txt"], parents: [], aiTrailers: [],
  };
  const compareBranch = (records: (EventRecord | CommitRecord)[]) => JSON.parse(
    runComparison("compare", ["git:stable", "current", "--json"], repo, () => buildLedger(records)),
  );
  assert.deepEqual(compareBranch([event, commit]).from, { label: sha, evidence: "file-overlap" });
  assert.throws(() => compareBranch([commit]), /single file-supported session/);
});

test("plans distinguish added, modified, removed and unavailable files without extra reads of history", (t) => {
  const { root, save, compare } = sandbox(t);
  const write = (name: string, value: string | Buffer) => writeFileSync(path.join(root, name), value);
  write("CLAUDE.md", "old");
  write(".mcp.json", "old");
  save("--name", "baseline");
  write("AGENTS.md", "private-marker");
  write("CLAUDE.md", "new");
  rmSync(path.join(root, ".mcp.json"));
  write("CLAUDE.local.md", Buffer.alloc(2_000_001));
  const plain = JSON.parse(compare("baseline", "current", "--json"));
  const { plan, ...same } = JSON.parse(compare("baseline", "current", "--plan", "--json"));
  assert.deepEqual(same, plain);
  assert.deepEqual(plan.steps.map((s: { field: string, kind: string }) => [s.field, s.kind]), [
    ["file:AGENTS.md", "added"], ["file:CLAUDE.md", "modified"], ["file:.mcp.json", "removed"],
  ]);
  assert.match(plan.guidance.join(" "), /unavailable/);
  assert.match(plan.steps[2].check, /do not start servers/);
  assert.doesNotMatch(JSON.stringify(plan), /private-marker|[a-f0-9]{16}/);
  assert.match(compare("baseline", "current", "--plan"), /AGENTS.md \(added\)/);
  assert.throws(() => compare("baseline", "current", "--plan", "--plan"), /only once/);
});

test("plan with no observed differences keeps runtime unknowns and never saves a snapshot", (t) => {
  const { repo, compare, save } = sandbox(t);
  const result = JSON.parse(compare("--json", "current", "current", "--plan"));
  assert.deepEqual(result.plan.steps, []);
  assert.match(result.plan.guidance.join(" "), /runtime settings.*vendor incident/);
  assert.throws(() => save("--name", "oops", "--plan"), /Usage/);
  assert.equal(existsSync(repo.dir), false);
});
