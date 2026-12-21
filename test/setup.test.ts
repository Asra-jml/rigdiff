import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fingerprint, SETUP_KEYS } from "../src/setup.ts";

function fixture(t: TestContext) {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "rig-setup-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const top = path.join(root, "repo");
  const env = { HOME: root, CODEX_HOME: path.join(root, "x"), CLAUDE_CONFIG_DIR: path.join(root, "c") };
  for (const dir of [top, env.CODEX_HOME, env.CLAUDE_CONFIG_DIR]) mkdirSync(dir);
  return { top, env };
}

test("fingerprints use custom homes, expose stable keys and omit raw contents", (t) => {
  const { top, env } = fixture(t);
  const claude = path.join(env.CLAUDE_CONFIG_DIR, "settings.json");
  writeFileSync(claude, "secret");
  writeFileSync(path.join(env.CODEX_HOME, "AGENTS.md"), "secret");
  const setup = fingerprint(top, env);
  assert.deepEqual(Object.keys(setup), SETUP_KEYS);
  assert.match(setup["~/.claude/settings.json"] ?? "", /^[a-f0-9]{16}$/);
  assert.equal(setup["~/.claude/settings.json"], setup["~/.codex/AGENTS.md"]);
  assert.equal(setup["AGENTS.md"], null);
  assert.doesNotMatch(JSON.stringify(setup), /secret/);
  assert.deepEqual(fingerprint(top, env), setup);
  writeFileSync(claude, "changed");
  assert.notEqual(fingerprint(top, env)["~/.claude/settings.json"], setup["~/.claude/settings.json"]);
});

test("a setup file over the size limit is unavailable, not missing", (t) => {
  const { top, env } = fixture(t);
  const file = path.join(top, "AGENTS.md");
  writeFileSync(file, Buffer.alloc(2_000_000));
  assert.match(fingerprint(top, env)["AGENTS.md"] ?? "", /^[a-f0-9]{16}$/);
  writeFileSync(file, Buffer.alloc(2_000_001));
  assert.equal(fingerprint(top, env)["AGENTS.md"], "unknown");
});

test("setup skips linked files and directories", { skip: process.platform === "win32" }, (t) => {
  const { top, env } = fixture(t);
  const file = path.join(env.CLAUDE_CONFIG_DIR, "settings.json");
  writeFileSync(file, "private");
  symlinkSync(file, path.join(top, "AGENTS.md"));
  symlinkSync(env.CLAUDE_CONFIG_DIR, path.join(top, ".claude"));
  const setup = fingerprint(top, env);
  assert.equal(setup["AGENTS.md"], "unknown");
  assert.equal(setup[".claude/settings.json"], "unknown");
});
