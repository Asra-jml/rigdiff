import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync,
  rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { installState, planInstall, planUninstall, type Step } from "../src/install.ts";
import { findRepo } from "../src/store.ts";

function fixture(t: TestContext) {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "project-")));
  const home = path.join(root, "home");
  mkdirSync(home);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const restore = { ...process.env };
  const env = { GIT_CONFIG_GLOBAL: path.join(home, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1" };
  Object.assign(process.env, env);
  t.after(() => {
    for (const key of Object.keys(env)) {
      if (restore[key] === undefined) delete process.env[key];
      else process.env[key] = restore[key];
    }
  });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root });
  git("init", "-q");
  const repo = findRepo(root);
  assert.ok(repo);
  const cli = path.join(home, "rd", "dist", "cli.js");
  const install = () => planInstall(repo, ["claude", "codex"], cli);
  const uninstall = () => planUninstall(repo, cli);
  const settings = path.join(root, ".claude", "settings.local.json");
  const hook = path.join(root, ".git", "hooks", "post-commit");
  return { root, git, repo, cli, install, uninstall, settings, hook };
}

function apply(steps: Step[]) {
  for (const step of steps) step.apply?.();
}

test("global core.hooksPath never receives a shared post-commit hook", (t) => {
  const { root, git, install, uninstall } = fixture(t);
  const shared = path.join(root, "home", "shared");
  git("config", "--global", "core.hooksPath", shared);
  git("init", "-q", "second");
  const plan = install();
  assert.equal(plan.at(-1)?.action, "refuse");
  apply(plan);
  assert.equal(existsSync(shared), false);
  git("-C", "second", "-c", "user.name=Test", "-c", "user.email=t@example.invalid",
    "commit", "-q", "--allow-empty", "-m", "unrelated");
  assert.equal(existsSync(path.join(root, "second", ".git", "rigdiff")), false);
  mkdirSync(shared);
  const file = path.join(shared, "post-commit");
  writeFileSync(file, "# Installed by rigdiff.\n");
  apply(uninstall());
  assert.equal(readFileSync(file, "utf8"), "# Installed by rigdiff.\n");

});

test("arbitrary install directory, mixed handlers, private settings and modified Git script", (t) => {
  const { root, repo, cli, install, uninstall, settings, hook } = fixture(t);
  mkdirSync(path.dirname(settings));
  writeFileSync(settings, '{"env":{"EXAMPLE":"dummy"}}');
  apply(install());
  assert.deepEqual(Object.values(installState(repo, cli)), [true, true, true]);
  assert.deepEqual(install().map((s) => s.action), ["skip", "skip", "skip"]);
  assert.equal(existsSync(settings + ".rigdiff-backup"), false);
  const config = JSON.parse(readFileSync(settings, "utf8"));
  const mine = { type: "command", command: "echo rigdiff hook claude" };
  config.hooks.Stop[0].hooks.push(mine);
  writeFileSync(settings, JSON.stringify(config));
  const codex = JSON.parse(readFileSync(path.join(root, ".codex", "hooks.json"), "utf8"));
  assert.equal(codex.hooks.SessionEnd[0].hooks[0].timeout, 3);
  appendFileSync(hook, "echo keep\n");
  const plan = uninstall();
  assert.equal(plan.at(-1)?.action, "refuse");
  apply(plan);
  assert.match(readFileSync(hook, "utf8"), /echo keep/);
  assert.deepEqual(JSON.parse(readFileSync(settings, "utf8")), {
    env: { EXAMPLE: "dummy" }, hooks: { Stop: [{ hooks: [mine] }] },
  });
});

test("concurrent changes after planning are preserved", (t) => {
  const { install, uninstall, settings, hook } = fixture(t);
  apply(install());
  const plan = uninstall();
  writeFileSync(settings, '{"new":"value"}');
  appendFileSync(hook, "echo changed\n");
  assert.throws(() => plan[0]?.apply?.(), /changed/);
  assert.throws(() => plan.at(-1)?.apply?.(), /changed/);
  assert.match(readFileSync(settings, "utf8"), /new/);
  assert.match(readFileSync(hook, "utf8"), /changed/);
});

test("symlinked directories and files are never written", { skip: process.platform === "win32" }, (t) => {
  const { root, settings, hook, install, uninstall } = fixture(t);
  symlinkSync(path.join(root, "home"), path.dirname(settings));
  symlinkSync(path.join(root, "missing"), hook);
  const plan = install();
  assert.equal(plan[0]?.action, "refuse");
  assert.equal(plan.at(-1)?.action, "refuse");
  apply(plan);
  apply(uninstall());
  assert.equal(existsSync(settings), false);
  assert.equal(existsSync(path.join(root, "missing")), false);
});

test("a moved CLI cannot add duplicate hooks or remove the previous installation", (t) => {
  const { install, repo, cli, hook, settings } = fixture(t);
  apply(install());
  const before = readFileSync(settings, "utf8");
  const other = cli + ".moved";
  const plan = planInstall(repo, ["claude"], other);
  assert.deepEqual(plan.map((s) => s.action), ["refuse", "refuse"]);
  apply(planUninstall(repo, other));
  assert.equal(readFileSync(settings, "utf8"), before);
  assert.equal(existsSync(hook), true);
});

test("malformed settings are preserved and parser errors do not reveal content", (t) => {
  const { install, settings } = fixture(t);
  mkdirSync(path.dirname(settings));
  writeFileSync(settings, "private-example}");
  const plan = install();
  assert.equal(plan[0]?.action, "refuse");
  assert.doesNotMatch(JSON.stringify(plan), /private-example/);
  apply(plan);
  assert.equal(readFileSync(settings, "utf8"), "private-example}");
});
