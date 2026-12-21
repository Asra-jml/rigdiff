import assert from "node:assert/strict";
import { test } from "node:test";
import { CLAUDE_EVENTS, type HookFile, withHooks, withoutHooks } from "../src/install.ts";

const command = '"/usr/local/bin/node" "/opt/rigdiff/dist/cli.js" hook claude';

test("withHooks adds one group per event and keeps existing hooks", () => {
  const existing: HookFile = {
    permissions: { allow: ["Bash(npm test)"] },
    hooks: { Stop: [{ hooks: [{ type: "command", command: "say done" }] }] },
  };
  const { config, added } = withHooks(existing, "claude", CLAUDE_EVENTS, command);
  assert.equal(added.length, CLAUDE_EVENTS.length);
  assert.deepEqual(config.permissions, existing.permissions);
  assert.equal(config.hooks?.Stop?.length, 2);
  assert.equal(config.hooks?.PostToolUse?.[0]?.matcher, "Write|Edit|MultiEdit|NotebookEdit");
  assert.equal(existing.hooks?.Stop?.length, 1, "the input is not mutated");
});

test("withHooks is idempotent and withoutHooks removes only rigdiff", () => {
  const once = withHooks({ hooks: { Stop: [{ hooks: [{ type: "command", command: "say done" }] }] } }, "claude", CLAUDE_EVENTS, command);
  const twice = withHooks(once.config, "claude", CLAUDE_EVENTS, command);
  assert.deepEqual(twice.added, []);
  const { config, removed } = withoutHooks(twice.config, "claude", command);
  assert.equal(removed.length, CLAUDE_EVENTS.length);
  assert.deepEqual(config.hooks, { Stop: [{ hooks: [{ type: "command", command: "say done" }] }] });
});
