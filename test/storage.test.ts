import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, truncateSync, readFileSync, symlinkSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { append, bytes, control, eventsFile, LIMIT, logError, readRecords, recording } from "../src/store.ts";

const event = { v: 1, kind: "event", agent: "codex", event: "Stop", session: "test", at: "2026-12-01T10:00:00Z" } as const;

test("ledger stops before the limit and purge preserves unrelated files while paused", (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ledger-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repo = { top: dir, common: dir, dir };
  const file = eventsFile(repo);
  append(repo, event);
  assert.match(readRecords(repo)[0]!.worktree!, /^[a-f0-9]{16}$/);
  truncateSync(file, LIMIT - 1);
  append(repo, event);
  assert.equal(bytes(file), LIMIT - 1);
  assert.equal(recording(repo), "full");
  writeFileSync(path.join(dir, "keep"), "mine");
  control(repo, "purge");
  append(repo, event);
  assert.equal(bytes(file), 0);
  assert.equal(recording(repo), "paused");
  assert.equal(readFileSync(path.join(dir, "keep"), "utf8"), "mine");
  control(repo, "enable");
  append(repo, event);
  assert.equal(readRecords(repo).length, 1);
  logError(repo, "hook git", new Error("sensitive path"));
  assert.doesNotMatch(readFileSync(path.join(dir, "errors.log"), "utf8"), /sensitive/);
});

test("ledger refuses linked files and skips torn lines", (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ledger-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repo = { top: dir, common: dir, dir };
  const file = eventsFile(repo);
  const target = path.join(dir, "keep");
  writeFileSync(target, "mine");
  symlinkSync(target, file);
  assert.throws(() => append(repo, event));
  assert.equal(readFileSync(target, "utf8"), "mine");
  rmSync(file);
  writeFileSync(file, "{broken\n");
  append(repo, event);
  assert.equal(readRecords(repo).length, 1);
});
