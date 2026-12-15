import type { EventRecord } from "../types.ts";
import { effortOf, record, relativeToRepo, scalar, shortHash, unique } from "../util.ts";

export interface AdapterContext {
  /** Working directory the agent reported, or the hook's own. */
  cwd: string;
  /** Repository root. */
  top: string;
  now: string;
}

/** Copies only named fields from a Claude Code hook message. Nothing else survives. */
export function fromClaude(payload: Record<string, unknown>, context: AdapterContext): EventRecord | null {
  const event = scalar(payload.hook_event_name, 60);
  const session = scalar(payload.session_id, 120);
  if (!event || !session) return null;

  const entry: EventRecord = { v: 1, kind: "event", at: context.now, agent: "claude-code", event, session };
  const turn = scalar(payload.prompt_id, 120);
  const effort = effortOf(payload.effort);
  const permission = scalar(payload.permission_mode, 40);
  const transcript = scalar(payload.transcript_path, 1000);
  const subagent = scalar(payload.agent_type, 80);
  if (turn) entry.turn = turn;
  if (effort) entry.effort = effort;
  if (permission) entry.permission = permission;
  if (transcript) entry.transcript = transcript;
  if (subagent) entry.subagent = subagent;

  switch (event) {
    case "SessionStart": {
      const model = scalar(payload.model, 120);
      const source = scalar(payload.source, 40);
      if (model) entry.model = model;
      if (source) entry.source = source;
      break;
    }
    case "PostModelSwitch": {
      const to = scalar(payload.to_model, 120);
      const from = scalar(payload.from_model, 120);
      if (to) entry.model = to;
      if (from) entry.fromModel = from;
      break;
    }
    case "UserPromptSubmit": {
      if (typeof payload.prompt === "string") entry.promptSha = shortHash(payload.prompt);
      break;
    }
    case "PostToolUse": {
      const tool = scalar(payload.tool_name, 80);
      if (tool) entry.tool = tool;
      const input = record(payload.tool_input);
      const response = record(payload.tool_response);
      const candidates = [
        scalar(input?.file_path, 1000),
        scalar(input?.notebook_path, 1000),
        scalar(response?.filePath, 1000),
      ];
      const files = unique(
        candidates.map((file) => (file ? relativeToRepo(file, context.cwd, context.top) : undefined)),
      );
      if (files.length) entry.files = files;
      break;
    }
    default:
      break;
  }
  return entry;
}
