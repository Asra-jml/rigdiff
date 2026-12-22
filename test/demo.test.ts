import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const demo = fileURLToPath(new URL("../scripts/demo.mjs", import.meta.url));

test("demo compares setup files, reports an explicit revert and cleans up", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "demo-test-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const config = join(cwd, "gitconfig");
  writeFileSync(config, "[core]\n\thooksPath = /unused\n");
  const output = execFileSync(process.execPath, [demo], {
    cwd,
    env: { PATH: process.env.PATH, TMPDIR: cwd, TEMP: cwd, TMP: cwd, GIT_CONFIG_GLOBAL: config, GIT_DIR: cwd },
    encoding: "utf8",
  });
  assert.match(output, /Synthetic Claude Code events/);
  assert.match(output, /rigdiff compare git:HEAD~1 git:HEAD --plan[\s\S]*Investigation plan[\s\S]*effort \(changed\)[\s\S]*AGENTS\.md \(modified\)/);
  const comparison = output.split("$ rigdiff compare baseline current")[1]?.split("$ rigdiff changes")[0];
  assert.match(comparison ?? "", /AGENTS\.md/);
  assert.match(output, /effort +high → medium/);
  assert.match(output, /before +1 session · 1 linked commit · 0 reverted/);
  assert.match(output, /after +1 session · 1 linked commit · 1 reverted/);
  assert.match(output, /reverted by [a-f0-9]{7}/);
  assert.match(output, /edited cache\.ts/);
  assert.deepEqual(readdirSync(cwd), ["gitconfig"]);
});

test("demo removes its temporary files if Git cannot start", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "demo-test-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  assert.throws(() => execFileSync(process.execPath, [demo], {
    cwd,
    env: { PATH: cwd, TMPDIR: cwd, TEMP: cwd, TMP: cwd },
    stdio: "pipe",
  }));
  assert.deepEqual(readdirSync(cwd), []);
});
