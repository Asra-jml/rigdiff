import type { Change } from "./ledger.ts";

const checks = {
  agent: "Compare the same task in the same agent first. Different agents can interpret identical settings differently.",
  version: "Check the client release notes between the two reported versions. Keep the model and task fixed.",
  model: "Confirm the selected model in each session. Repeat the same task with only the model changed.",
  effort: "Hold the model and prompt fixed. Compare the same task at each reported effort level.",
  permission: "Check whether the same tool required permission in both sessions. Keep existing access restrictions.",
  approval: "Compare approval decisions for the same operation. Keep approval requirements in place.",
  sandbox: "Check whether the operation was blocked by the sandbox. Do not relax isolation to reproduce it.",
};

function fileCheck(key: string): string {
  const scope = key.startsWith("~/") ? "Check the active agent config home." : "Check the project copy and its local history.";
  if (key.endsWith("hooks.json")) return scope + " Compare hook matchers and commands without running them.";
  if (key === ".mcp.json") return "Compare enabled MCP servers locally. Keep credentials private and do not start servers.";
  if (key.endsWith(".md")) return scope + " Confirm which instructions apply in the task directory.";
  return scope + " Compare configured values against the agent’s reported settings. Keep secrets local.";
}

// Only compare's fixed field inventory supplies keys. Never turn observed values into commands.
export function investigationPlan(changes: Change[], unknown: string[]) {
  const steps = changes.map(({ field, from, to }) => {
    if (field.startsWith("file:")) {
      const kind = from === "absent" ? "added" : to === "absent" ? "removed" : "modified";
      return { field, kind, check: fileCheck(field.slice(5)) };
    }
    return { field, kind: "changed", check: checks[field as keyof typeof checks] };
  });
  const guidance: string[] = [];
  if (changes.length > 1) guidance.push("Use one small task and the same code revision. Vary one input at a time.");
  if (unknown.some(key => key.startsWith("file:"))) {
    guidance.push("Some file evidence is unavailable or mixed. Verify scope, readability and file size before inferring absence.");
  }
  if (unknown.some(key => !key.startsWith("file:"))) {
    guidance.push("Check unobserved runtime settings in the agent. File fingerprints cannot confirm effective settings.");
  }
  if (!changes.length) guidance.push("No observed change explains the behavior. Compare task inputs and check vendor incident reports.");
  return { steps, guidance };
}
