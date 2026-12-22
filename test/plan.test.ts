import assert from "node:assert/strict";
import { test } from "node:test";
import { investigationPlan } from "../src/plan.ts";
import { SETUP_KEYS } from "../src/setup.ts";

test("plan checks cover every supported setting and file without copying observed values", () => {
  const fields = ["agent", "model", "effort", "version", "permission", "approval", "sandbox", ...SETUP_KEYS.map(k => "file:" + k)];
  const plan = investigationPlan(fields.map(field => ({ field, from: "private-marker", to: "other-marker" })), []);
  assert.deepEqual(plan.steps.map(s => s.field), fields);
  assert.ok(plan.steps.every(s => s.check.length > 10));
  assert.doesNotMatch(JSON.stringify(plan), /marker/);
  assert.match(plan.steps.find(s => s.field === "sandbox")!.check, /Do not relax/);
  assert.match(plan.steps.find(s => s.field === "file:~\/.codex\/hooks.json")!.check, /config home.*without running/);
  assert.match(plan.guidance.join(" "), /one input at a time/);
});
