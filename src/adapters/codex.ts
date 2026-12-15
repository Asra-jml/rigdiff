import type { EventRecord } from "../types.ts";
import { relativeToRepo, scalar, shortHash, unique } from "../util.ts";
import type { AdapterContext } from "./claude.ts";

const PATCH_HEADER = /^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm;

/** Strings anywhere in a small value, to find the patch text however Codex wraps it. */
function strings(value: unknown, depth = 0, found: string[] = []): string[] {
  if (found.length >= 50 || depth > 3) return found;
  if (typeof value === "string") found.push(value);
  else if (Array.isArray(value)) for (const item of value) strings(item, depth + 1, found);
  else if (value !== null && typeof value === "object")
    for (const item of Object.values(value)) strings(item, depth + 1, found);
  return found;
}

/** File paths named in apply_patch headers. The patch body is never kept. */
export function patchFiles(toolInput: unknown): string[] {
  const paths: string[] = [];
  for (const text of strings(toolInput)) {
    if (!text.includes("*** ")) continue;
    for (const match of text.matchAll(PATCH_HEADER)) {
      const file = match[1]?.trim();
      if (file) paths.push(file);
    }
  }
  return paths;
}

/** Copies only named fields from a Codex hook message. Nothing else survives. */
export function fromCodex(payload: Record<string, unknown>, context: AdapterContext): EventRecord | null {
  const event = scalar(payload.hook_event_name, 60);
  const session = scalar(payload.session_id, 120);
  if (!event || !session) return null;

  const entry: EventRecord = { v: 1, kind: "event", at: context.now, agent: "codex", event, session };
  const turn = scalar(payload.turn_id, 120);
  const model = scalar(payload.model, 120);
  const permission = scalar(payload.permission_mode, 40);
  const transcript = scalar(payload.transcript_path, 1000);
  if (turn) entry.turn = turn;
  if (model) entry.model = model;
  if (permission) entry.permission = permission;
  if (transcript) entry.transcript = transcript;

  switch (event) {
    case "SessionStart": {
      const source = scalar(payload.source, 40);
      if (source) entry.source = source;
      break;
    }
    case "UserPromptSubmit": {
      if (typeof payload.prompt === "string") entry.promptSha = shortHash(payload.prompt);
      break;
    }
    case "PostToolUse": {
      const tool = scalar(payload.tool_name, 80);
      if (tool) entry.tool = tool;
      if (tool === "apply_patch") {
        const files = unique(
          patchFiles(payload.tool_input).map((file) => relativeToRepo(file, context.cwd, context.top)),
        );
        if (files.length) entry.files = files;
      }
      break;
    }
    default:
      break;
  }
  return entry;
}
