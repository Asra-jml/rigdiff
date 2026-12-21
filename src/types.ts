export type AgentName = "claude-code" | "codex";

/** Hashes of known setup files, keyed by a display path. `null` means the file is absent. */
export type SetupHashes = Record<string, string | null>;

/** One hook message after the allow-list. */
export interface EventRecord {
  v: 1;
  worktree?: string;
  kind: "event";
  at: string;
  agent: AgentName;
  event: string;
  session: string;
  turn?: string;
  model?: string;
  fromModel?: string;
  effort?: string;
  permission?: string;
  source?: string;
  tool?: string;
  files?: string[];
  promptSha?: string;
  transcript?: string;
  subagent?: string;
  setup?: SetupHashes;
}

/** What a transcript adds to a session, read field by field. */
export interface ResolvedRecord {
  v: 1;
  worktree?: string;
  kind: "resolved";
  at: string;
  agent: AgentName;
  session: string;
  transcriptMtimeMs: number;
  versions: string[];
  /** Models seen in the transcript, most frequent first. */
  models: string[];
  requestedModels: string[];
  efforts: string[];
  approvals: string[];
  sandboxes: string[];
}

/** One commit, written by the post-commit hook. */
export interface CommitRecord {
  v: 1;
  worktree?: string;
  kind: "commit";
  at: string;
  sha: string;
  parents: string[];
  branch?: string;
  files: string[];
  aiTrailers: string[];
}

export type LedgerRecord = EventRecord | ResolvedRecord | CommitRecord;
