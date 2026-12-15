import { readFileSync, statSync } from "node:fs";
import { append, type Repo } from "./store.ts";
import type { AgentName, LedgerRecord, ResolvedRecord } from "./types.ts";
import { effortOf, nowIso, record, scalar, unique } from "./util.ts";

const MAX_TRANSCRIPT_BYTES = 300 * 1024 * 1024;

export type Resolution = Pick<
  ResolvedRecord,
  "versions" | "models" | "requestedModels" | "efforts" | "approvals" | "sandboxes"
>;

class Tally {
  private counts = new Map<string, number>();
  add(value: string | undefined): void {
    if (value) this.counts.set(value, (this.counts.get(value) ?? 0) + 1);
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
  const versions: string[] = [];
  const models = new Tally();
  const requested: string[] = [];
  const efforts: string[] = [];
  const approvals: string[] = [];
  const sandboxes: string[] = [];

  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let parsed: Record<string, unknown> | undefined;
    try {
      parsed = record(JSON.parse(line));
    } catch {
      continue;
    }
    if (!parsed) continue;

    if (agent === "claude-code") {
      versions.push(scalar(parsed.version, 40) ?? "");
      const model = scalar(record(parsed.message)?.model, 120);
      if (isModelId(model)) models.add(model);
      requested.push(scalar(parsed.requestedModel, 120) ?? "");
      efforts.push(effortOf(parsed.effort) ?? "");
    } else {
      const payload = record(parsed.payload);
      if (parsed.type === "session_meta") versions.push(scalar(payload?.cli_version, 40) ?? "");
      if (parsed.type === "turn_context") {
        const model = scalar(payload?.model, 120);
        if (isModelId(model)) models.add(model);
        efforts.push(effortOf(payload?.effort) ?? "");
        approvals.push(policy(payload?.approval_policy) ?? "");
        sandboxes.push(policy(payload?.sandbox_policy) ?? "");
      }
    }
  }

  return {
    versions: unique(versions),
    models: models.ranked(),
    requestedModels: unique(requested),
    efforts: unique(efforts),
    approvals: unique(approvals),
    sandboxes: unique(sandboxes),
  };
}

/**
 * Resolves every session whose transcript is new or has changed since it was
 * last read, and appends the result. Returns the records it wrote.
 */
export function syncRepo(repo: Repo, records: LedgerRecord[]): ResolvedRecord[] {
  const transcripts = new Map<string, { agent: AgentName; path: string }>();
  const lastResolved = new Map<string, number>();
  for (const entry of records) {
    if (entry.kind === "event" && entry.transcript) {
      transcripts.set(entry.session, { agent: entry.agent, path: entry.transcript });
    }
    if (entry.kind === "resolved") {
      lastResolved.set(entry.session, Math.max(lastResolved.get(entry.session) ?? 0, entry.transcriptMtimeMs));
    }
  }

  const written: ResolvedRecord[] = [];
  for (const [session, { agent, path }] of transcripts) {
    let mtimeMs: number;
    let size: number;
    try {
      const stats = statSync(path);
      mtimeMs = Math.floor(stats.mtimeMs);
      size = stats.size;
    } catch {
      continue;
    }
    if (size > MAX_TRANSCRIPT_BYTES) continue;
    if ((lastResolved.get(session) ?? -1) >= mtimeMs) continue;
    const resolution = resolveTranscript(agent, readFileSync(path, "utf8"));
    const entry: ResolvedRecord = {
      v: 1,
      kind: "resolved",
      at: nowIso(),
      agent,
      session,
      transcriptMtimeMs: mtimeMs,
      ...resolution,
    };
    append(repo, entry);
    written.push(entry);
  }
  return written;
}
