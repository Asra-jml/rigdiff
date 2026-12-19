import type { AgentName, CommitRecord, LedgerRecord, ResolvedRecord, SetupHashes } from "./types.ts";
import { last, unique } from "./util.ts";

export const UNKNOWN = "unknown";
const WINDOW_BEFORE_MS = 60_000;
const WINDOW_AFTER_MS = 30 * 60_000;

export interface Session {
  agent: AgentName;
  id: string;
  start: string;
  end: string;
  events: number;
  prompts: number;
  models: string[];
  versions: string[];
  efforts: string[];
  permissions: string[];
  approvals: string[];
  sandboxes: string[];
  setup?: SetupHashes;
  files: Set<string>;
}

export interface Link {
  sha: string;
  session: string;
  strength: "strong" | "weak";
}

export interface Ledger {
  sessions: Session[];
  commits: CommitRecord[];
  links: Link[];
}

/** Rebuilds sessions and commit links from the append-only log. */
export function buildLedger(records: LedgerRecord[]): Ledger {
  const sessions = new Map<string, Session>();
  const hookModels = new Map<string, string[]>();
  const resolved = new Map<string, ResolvedRecord>();
  const commits = new Map<string, CommitRecord>();

  for (const entry of records) {
    if (entry.kind === "commit") {
      commits.set(entry.sha, entry);
      continue;
    }
    if (entry.kind === "resolved") {
      const previous = resolved.get(entry.session);
      if (!previous || previous.transcriptMtimeMs <= entry.transcriptMtimeMs) resolved.set(entry.session, entry);
      continue;
    }
    let session = sessions.get(entry.session);
    if (!session) {
      session = {
        agent: entry.agent,
        id: entry.session,
        start: entry.at,
        end: entry.at,
        events: 0,
        prompts: 0,
        models: [],
        versions: [],
        efforts: [],
        permissions: [],
        approvals: [],
        sandboxes: [],
        files: new Set(),
      };
      sessions.set(entry.session, session);
    }
    session.events += 1;
    if (entry.at < session.start) session.start = entry.at;
    if (entry.at > session.end) session.end = entry.at;
    if (entry.event === "UserPromptSubmit") session.prompts += 1;
    if (entry.model) hookModels.set(entry.session, [...(hookModels.get(entry.session) ?? []), entry.model]);
    if (entry.effort) session.efforts = unique([...session.efforts, entry.effort]);
    if (entry.permission) session.permissions = unique([...session.permissions, entry.permission]);
    if (entry.setup && entry.event === "SessionStart") session.setup = entry.setup;
    for (const file of entry.files ?? []) session.files.add(file);
  }

  for (const session of sessions.values()) {
    const fromTranscript = resolved.get(session.id);
    const fromHooks = hookModels.get(session.id) ?? [];
    // The transcript ranks models by how often they answered; hooks only see starts and switches.
    session.models = unique([...(fromTranscript?.models ?? []), ...rankByFrequency(fromHooks)]);
    session.versions = fromTranscript?.versions ?? [];
    session.efforts = unique([...session.efforts, ...(fromTranscript?.efforts ?? [])]);
    session.approvals = fromTranscript?.approvals ?? [];
    session.sandboxes = fromTranscript?.sandboxes ?? [];
  }

  const sortedSessions = [...sessions.values()].sort((a, b) => a.start.localeCompare(b.start));
  const sortedCommits = [...commits.values()].sort((a, b) => a.at.localeCompare(b.at));
  return { sessions: sortedSessions, commits: sortedCommits, links: linkCommits(sortedSessions, sortedCommits) };
}

function rankByFrequency(values: string[]): string[] {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([value]) => value);
}

/**
 * A commit links to a session active around the commit time. The link is
 * strong when the session edited a file the commit changed. Weak links are
 * kept only when no strong link exists.
 */
export function linkCommits(sessions: Session[], commits: CommitRecord[]): Link[] {
  const links: Link[] = [];
  for (const commit of commits) {
    const at = Date.parse(commit.at);
    const nearby = sessions.filter(
      (session) => at >= Date.parse(session.start) - WINDOW_BEFORE_MS && at <= Date.parse(session.end) + WINDOW_AFTER_MS,
    );
    const strong = nearby.filter((session) => commit.files.some((file) => session.files.has(file)));
    const chosen = strong.length ? strong : nearby;
    for (const session of chosen) {
      links.push({ sha: commit.sha, session: session.id, strength: strong.length ? "strong" : "weak" });
    }
  }
  return links;
}

/** Reverted commit SHA (or prefix) mapped to the SHA of the commit that reverted it. */
export function parseReverts(log: string): Map<string, string> {
  const reverts = new Map<string, string>();
  for (const entry of log.split("\u001e")) {
    const [sha, body] = entry.split("\u001f");
    if (!sha?.trim() || !body) continue;
    for (const match of body.matchAll(/This reverts commit ([0-9a-f]{7,40})/g)) {
      if (match[1]) reverts.set(match[1], sha.trim());
    }
  }
  return reverts;
}

export function revertedBy(sha: string, reverts: Map<string, string>): string | undefined {
  for (const [reverted, by] of reverts) if (sha.startsWith(reverted)) return by;
  return undefined;
}

/** The fields that make up a rig. Setup files appear as `file:<path>`. */
export function rigOf(session: Session): Record<string, string> {
  const rig: Record<string, string> = {
    version: last(session.versions) ?? UNKNOWN,
    model: session.models[0] ?? UNKNOWN,
    effort: last(session.efforts) ?? UNKNOWN,
    permission: last(session.permissions) ?? UNKNOWN,
    approval: last(session.approvals) ?? UNKNOWN,
    sandbox: last(session.sandboxes) ?? UNKNOWN,
  };
  for (const [file, hash] of Object.entries(session.setup ?? {})) rig[`file:${file}`] = hash ?? "absent";
  return rig;
}

export interface Change {
  field: string;
  from: string;
  to: string;
}

export interface Stretch {
  sessions: number;
  commits: number;
  reverted: number;
}

export interface ChangePoint {
  agent: AgentName;
  at: string;
  session: string;
  changes: Change[];
  before: Stretch;
  after: Stretch;
  open: boolean;
}

function stretch(slice: Session[], ledger: Ledger, reverts: Map<string, string>): Stretch {
  const ids = new Set(slice.map((session) => session.id));
  const shas = new Set(ledger.links.filter((link) => ids.has(link.session)).map((link) => link.sha));
  let reverted = 0;
  for (const sha of shas) if (revertedBy(sha, reverts)) reverted += 1;
  return { sessions: slice.length, commits: shas.size, reverted };
}

/**
 * Points where a known rig field differs from its last known value, per
 * agent, with counts for the stretch before and after. Unknown values never
 * create a change point.
 */
export function changePoints(ledger: Ledger, reverts: Map<string, string>): ChangePoint[] {
  const points: ChangePoint[] = [];
  const agents = unique(ledger.sessions.map((session) => session.agent)) as AgentName[];
  for (const agent of agents) {
    const sessions = ledger.sessions.filter((session) => session.agent === agent);
    const known = new Map<string, string>();
    const marks: { index: number; changes: Change[] }[] = [];
    sessions.forEach((session, index) => {
      const changes: Change[] = [];
      for (const [field, value] of Object.entries(rigOf(session))) {
        if (value === UNKNOWN) continue;
        const previous = known.get(field);
        if (previous !== undefined && previous !== value) changes.push({ field, from: previous, to: value });
        known.set(field, value);
      }
      if (changes.length) marks.push({ index, changes });
    });
    marks.forEach((mark, position) => {
      const previousIndex = marks[position - 1]?.index ?? 0;
      const nextIndex = marks[position + 1]?.index ?? sessions.length;
      const session = sessions[mark.index];
      if (!session) return;
      points.push({
        agent,
        at: session.start,
        session: session.id,
        changes: mark.changes,
        before: stretch(sessions.slice(previousIndex, mark.index), ledger, reverts),
        after: stretch(sessions.slice(mark.index, nextIndex), ledger, reverts),
        open: position === marks.length - 1,
      });
    });
  }
  return points.sort((a, b) => a.at.localeCompare(b.at));
}
