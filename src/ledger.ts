import type { AgentName, CommitRecord, LedgerRecord, ResolvedRecord, SetupHashes } from "./types.ts";
import { last, unique } from "./util.ts";

export const UNKNOWN = "unknown";
const WINDOW_MS = 30 * 60_000;

export interface Session {
  agent: AgentName;
  id: string;
  worktree?: string;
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
  setupChanged?: boolean;
  files: Set<string>;
}

export interface Link {
  sha: string;
  session: string;
  agent: AgentName;
  worktree?: string;
  strength: "strong" | "weak" | "ambiguous";
  /** Only paths with prior edit evidence, never the full session's file set. */
  files: string[];
}

export interface Ledger {
  sessions: Session[];
  commits: CommitRecord[];
  links: Link[];
}

function identity(agent: AgentName, worktree: string | undefined, id: string): string {
  return JSON.stringify([agent, worktree, id]);
}

export function matchesSession(link: Link, session: Session): boolean {
  return link.session === session.id && link.worktree === session.worktree && link.agent === session.agent;
}

export function sessionForLink(ledger: Ledger, link: Link): Session | undefined {
  return ledger.sessions.find((session) => matchesSession(link, session));
}

/** Distinct values ordered by last occurrence, so A → B → A ends in A. */
function latest(values: string[]): string[] {
  return unique([...values].reverse()).reverse();
}

/** A session summary is not a per-commit rig when values varied within it. */
export function mixedFields(session: Session): string[] {
  const values = {
    version: session.versions,
    model: session.models,
    effort: session.efforts,
    permission: session.permissions,
    approval: session.approvals,
    sandbox: session.sandboxes,
  };
  const mixed = Object.entries(values).filter(([, observations]) => new Set(observations).size > 1).map(([field]) => field);
  if (session.setupChanged) mixed.push("setup");
  return mixed;
}

interface Activity {
  session: Session;
  lastEvent: number;
  pending: Map<string, number>;
}

/**
 * Consume evidence once per path. Use append order as well as timestamps:
 * a late event cannot retroactively claim a previously recorded commit.
 */
function linkCommit(activity: Iterable<Activity>, commit: CommitRecord): Link[] {
  const at = Date.parse(commit.at);
  const recent = (when: number) => when <= at && at - when <= WINDOW_MS;
  const nearby: Link[] = [];
  const supported: Link[] = [];
  for (const { session, lastEvent, pending } of activity) {
    if (session.worktree !== commit.worktree) continue;
    const files: string[] = [];
    for (const file of pending.size ? commit.files : []) {
      const edited = pending.get(file);
      if (edited === undefined) continue;
      pending.delete(file);
      if (commit.worktree && recent(edited) && commit.parents.length < 2) files.push(file);
    }
    if (!files.length && !recent(lastEvent)) continue;
    const link: Link = {
      sha: commit.sha, session: session.id, agent: session.agent, worktree: session.worktree,
      strength: files.length ? "strong" : "weak", files,
    };
    if (files.length) supported.push(link);
    else nearby.push(link);
  }
  if (supported.length > 1) for (const link of supported) link.strength = "ambiguous";
  return supported.length ? supported : nearby;
}

/** Rebuild sessions and links in receipt order, then sort reports by time. */
export function buildLedger(records: LedgerRecord[]): Ledger {
  const activity = new Map<string, Activity>();
  const resolved = new Map<string, ResolvedRecord>();
  const commits = new Map<string, CommitRecord>();
  const links: Link[] = [];

  for (const entry of records) {
    if (entry.kind === "commit") {
      if (!commits.has(entry.sha)) {
        commits.set(entry.sha, entry);
        links.push(...linkCommit(activity.values(), entry));
      }
      continue;
    }
    const key = identity(entry.agent, entry.worktree, entry.session);
    if (entry.kind === "resolved") {
      const previous = resolved.get(key);
      if (!previous || previous.transcriptMtimeMs <= entry.transcriptMtimeMs) resolved.set(key, entry);
      continue;
    }
    const at = Date.parse(entry.at);
    let state = activity.get(key);
    if (!state) {
      state = {
        session: {
          agent: entry.agent, id: entry.session, worktree: entry.worktree, start: entry.at, end: entry.at,
          events: 0, prompts: 0, models: [], versions: [], efforts: [], permissions: [],
          approvals: [], sandboxes: [], files: new Set(),
        },
        lastEvent: at,
        pending: new Map(),
      };
      activity.set(key, state);
    }
    const session = state.session;
    state.lastEvent = Math.max(at, state.lastEvent);
    session.events += 1;
    if (entry.at < session.start) session.start = entry.at;
    if (entry.at > session.end) session.end = entry.at;
    if (entry.event === "UserPromptSubmit") session.prompts += 1;
    if (entry.fromModel) session.models.push(entry.fromModel);
    if (entry.model) session.models.push(entry.model);
    if (entry.effort) session.efforts.push(entry.effort);
    if (entry.permission) session.permissions.push(entry.permission);
    if (entry.setup && entry.event === "SessionStart") {
      if (session.setup && JSON.stringify(session.setup) !== JSON.stringify(entry.setup)) session.setupChanged = true;
      session.setup = entry.setup;
    }
    for (const file of entry.files ?? []) {
      session.files.add(file);
      state.pending.set(file, at);
    }
  }

  const sessions: Session[] = [];
  for (const [key, { session }] of activity) {
    const transcript = resolved.get(key);
    // Transcript models are frequency-ranked. Show the most recent hook model as fallback.
    session.models = unique([...(transcript?.models ?? []), ...session.models.reverse()]);
    session.versions = transcript?.versions ?? [];
    session.efforts = latest([...session.efforts, ...(transcript?.efforts ?? [])]);
    session.permissions = latest(session.permissions);
    session.approvals = transcript?.approvals ?? [];
    session.sandboxes = transcript?.sandboxes ?? [];
    sessions.push(session);
  }
  sessions.sort((a, b) => a.start.localeCompare(b.start));
  const sortedCommits = [...commits.values()].sort((a, b) => a.at.localeCompare(b.at));
  return { sessions, commits: sortedCommits, links };
}

/** Reverted commit SHA (or prefix) mapped to the SHA of the commit that reverted it. */
export function parseReverts(log: string): Map<string, string> {
  const reverts = new Map<string, string>();
  for (const entry of log.split("\u001e")) {
    const [sha, body] = entry.split("\u001f");
    if (!sha?.trim() || !body) continue;
    for (const match of body.matchAll(/^This reverts commit ([0-9a-f]{7,64})(?:\.|,)?[ \t]*$/gm)) {
      if (match[1] && !reverts.has(match[1])) reverts.set(match[1], sha.trim());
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
  worktree?: string;
  agent: AgentName;
  at: string;
  session: string;
  changes: Change[];
  before: Stretch;
  after: Stretch;
  open: boolean;
}

function stretch(slice: Session[], supported: Map<string, string[]>, reverts: Map<string, string>): Stretch {
  const shas = new Set<string>();
  for (const session of slice) {
    if (mixedFields(session).length) continue;
    const id = identity(session.agent, session.worktree, session.id);
    for (const sha of supported.get(id) ?? []) shas.add(sha);
  }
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
  // Index once. Scanning every link for every change becomes quadratic on long histories.
  const supported = new Map<string, string[]>();
  for (const link of ledger.links) {
    if (link.strength !== "strong") continue;
    const id = identity(link.agent, link.worktree, link.session);
    const matches = supported.get(id) ?? [];
    matches.push(link.sha);
    supported.set(id, matches);
  }
  const groups = new Map<string, Session[]>();
  for (const session of ledger.sessions) {
    const key = JSON.stringify([session.agent, session.worktree]);
    const group = groups.get(key) ?? [];
    group.push(session);
    groups.set(key, group);
  }
  for (const sessions of groups.values()) {
    const known = new Map<string, string>();
    const marks: { index: number; changes: Change[] }[] = [];
    sessions.forEach((session, index) => {
      const changes: Change[] = [];
      const mixed = mixedFields(session);
      for (const [field, value] of Object.entries(rigOf(session))) {
        if (value === UNKNOWN || mixed.includes(field) || (field.startsWith("file:") && session.setupChanged)) continue;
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
        agent: session.agent,
        worktree: session.worktree,
        at: session.start,
        session: session.id,
        changes: mark.changes,
        before: stretch(sessions.slice(previousIndex, mark.index), supported, reverts),
        after: stretch(sessions.slice(mark.index, nextIndex), supported, reverts),
        open: position === marks.length - 1,
      });
    });
  }
  return points.sort((a, b) => a.at.localeCompare(b.at));
}
