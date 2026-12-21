import { closeSync, fstatSync, readSync } from "node:fs";
import { openRegular, transcriptPath } from "./setup.ts";
import { append, recording, type Repo } from "./store.ts";
import type { AgentName, EventRecord, LedgerRecord, ResolvedRecord } from "./types.ts";
import { effortOf, nowIso, record, scalar } from "./util.ts";

const MAX_TRANSCRIPT_BYTES = 300 * 1024 * 1024;
const MAX_LINE_BYTES = 2 * 1024 * 1024;

/** Read at most the initial file length. Skip oversized lines, including embedded images. */
function* lines(fd: number, size: number): Generator<string> {
  const block = Buffer.alloc(64 * 1024);
  let pieces: Buffer[] = [];
  let length = 0;
  let left = size;
  while (left > 0) {
    const bytes = readSync(fd, block, 0, Math.min(block.length, left), null);
    if (!bytes) break;
    left -= bytes;
    const chunk = block.subarray(0, bytes);
    let start = 0;
    while (start < bytes) {
      const newline = chunk.indexOf(10, start);
      const end = newline < 0 ? bytes : newline;
      length += end - start;
      if (length <= MAX_LINE_BYTES) pieces.push(Buffer.from(chunk.subarray(start, end)));
      if (newline < 0) break;
      if (length <= MAX_LINE_BYTES) yield Buffer.concat(pieces).toString("utf8");
      pieces = [];
      length = 0;
      start = end + 1;
    }
  }
  if (length && length <= MAX_LINE_BYTES) yield Buffer.concat(pieces).toString("utf8");
}

// Keep metadata memory proportional to distinct settings, even for long transcripts.
// An implausibly large set of labels invalidates this transcript rather than filling the ledger.
const MAX_LABELS = 256;

class Recent {
  private values = new Set<string>();
  add(value: string | undefined): void {
    if (!value) return;
    this.values.delete(value);
    this.values.add(value);
    if (this.values.size > MAX_LABELS) throw new Error("Too many distinct settings");
  }
  ordered(): string[] {
    return [...this.values];
  }
}

export type Resolution = Pick<
  ResolvedRecord,
  "versions" | "models" | "requestedModels" | "efforts" | "approvals" | "sandboxes"
>;

class Tally {
  private counts = new Map<string, number>();
  add(value: string | undefined): void {
    if (value) this.counts.set(value, (this.counts.get(value) ?? 0) + 1);
    if (this.counts.size > MAX_LABELS) throw new Error("Too many distinct models");
  }
  /** Most frequent first; ties keep first-seen order. */
  ranked(): string[] {
    return [...this.counts.entries()].sort((a, b) => b[1] - a[1]).map(([value]) => value);
  }
}

/** A model ID has a digit; bare aliases such as "opus" and placeholders such as "<synthetic>" do not count. */
function isModelId(value: string | undefined): value is string {
  return Boolean(value && /\d/.test(value) && !value.startsWith("<"));
}

function policy(value: unknown): string | undefined {
  return scalar(value, 60) ?? scalar(record(value)?.type, 60) ?? scalar(record(value)?.mode, 60);
}

/**
 * Reads named fields from each transcript line. Lines are parsed one at a
 * time and only the fields below are read; nothing else is kept.
 */
export function resolveTranscript(agent: AgentName, text: string): Resolution {
  return resolveLines(agent, text.split("\n"));
}

function resolveLines(agent: AgentName, input: Iterable<string>): Resolution {
  const versions = new Recent();
  const models = new Tally();
  const requested = new Recent();
  const efforts = new Recent();
  const approvals = new Recent();
  const sandboxes = new Recent();

  for (const line of input) {
    if (!line.trim()) continue;
    let parsed: Record<string, unknown> | undefined;
    try {
      parsed = record(JSON.parse(line));
    } catch {
      continue;
    }
    if (!parsed) continue;

    if (agent === "claude-code") {
      versions.add(scalar(parsed.version, 40));
      const model = scalar(record(parsed.message)?.model, 120);
      if (isModelId(model)) models.add(model);
      requested.add(scalar(parsed.requestedModel, 120));
      efforts.add(effortOf(parsed.effort));
    } else {
      const payload = record(parsed.payload);
      if (parsed.type === "session_meta") versions.add(scalar(payload?.cli_version, 40));
      if (parsed.type === "turn_context") {
        const model = scalar(payload?.model, 120);
        if (isModelId(model)) models.add(model);
        efforts.add(effortOf(payload?.effort));
        approvals.add(policy(payload?.approval_policy));
        sandboxes.add(policy(payload?.sandbox_policy));
      }
    }
  }

  return {
    versions: versions.ordered(),
    models: models.ranked(),
    requestedModels: requested.ordered(),
    efforts: efforts.ordered(),
    approvals: approvals.ordered(),
    sandboxes: sandboxes.ordered(),
  };
}

/**
 * Resolves every session whose transcript is new or has changed since it was
 * last read, and appends the result. Returns the records it wrote.
 */
export function syncRepo(repo: Repo, records: LedgerRecord[], env = process.env): ResolvedRecord[] {
  const transcripts = new Map<string, EventRecord>();
  const lastResolved = new Map<string, number>();
  for (const entry of records) {
    if (entry.kind === "commit") continue;
    const key = JSON.stringify([entry.agent, entry.worktree, entry.session]);
    if (entry.kind === "event" && entry.transcript) transcripts.set(key, entry);
    if (entry.kind === "resolved") {
      lastResolved.set(key, Math.max(lastResolved.get(key) ?? 0, entry.transcriptMtimeMs));
    }
  }

  const written: ResolvedRecord[] = [];
  for (const [key, event] of transcripts) {
    if (recording(repo) !== "enabled") break;
    const { session, agent, worktree } = event;
    const file = transcriptPath(agent, event.transcript, env);
    if (!file) continue;
    let fd: number | undefined;
    let entry: ResolvedRecord;
    try {
      fd = openRegular(file);
      if (fd === undefined) continue;
      const { size, mtimeMs } = fstatSync(fd);
      if (size > MAX_TRANSCRIPT_BYTES || (lastResolved.get(key) ?? -1) >= mtimeMs) continue;
      entry = {
        v: 1,
        kind: "resolved",
        at: nowIso(),
        agent,
        session,
        worktree,
        transcriptMtimeMs: mtimeMs,
        ...resolveLines(agent, lines(fd, size)),
      };
    } catch {
      // A missing or unreadable transcript must not block other sessions.
      continue;
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
    append(repo, entry);
    written.push(entry);
  }
  return written;
}
