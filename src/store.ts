import { appendFileSync, lstatSync, writeFileSync, unlinkSync, rmdirSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { LedgerRecord } from "./types.ts";
import { shortHash, realpath, tryGit } from "./util.ts";

export interface Repo {
  /** Working tree root. */
  top: string;
  /** Git common directory, shared by every worktree. */
  common: string;
  /** rigdiff's folder inside the common directory. */
  dir: string;
}

export function findRepo(cwd: string): Repo | null {
  const top = tryGit(["rev-parse", "--show-toplevel"], cwd);
  const common = tryGit(["rev-parse", "--git-common-dir"], cwd);
  if (!top || !common) return null;
  const commonDir = realpath(path.resolve(cwd, common));
  const dir = path.join(commonDir, "rigdiff");
  if (lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error("Refusing linked ledger directory");
  return { top: realpath(top), common: commonDir, dir };
}

export function eventsFile(repo: Repo): string {
  return path.join(repo.dir, "events.jsonl");
}

export const LIMIT = 32 * 1024 * 1024;

export function bytes(file: string): number {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return 0;
  if (!stat.isFile() || stat.nlink !== 1) throw new Error("Expected a private regular file");
  return stat.size;
}

export function recording(repo: Repo): string {
  if (existsSync(path.join(repo.dir, "paused"))) return "paused";
  if (existsSync(path.join(repo.dir, "full")) || bytes(eventsFile(repo)) >= LIMIT) return "full";
  return "enabled";
}

// Serialize the size check and append across parallel hooks. Never wait indefinitely.
export function locked(repo: Repo, run: () => void): void {
  mkdirSync(repo.dir, { recursive: true, mode: 0o700 });
  const lock = path.join(repo.dir, "writer.lock");
  for (let attempt = 0; ; attempt++) {
    try {
      mkdirSync(lock);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || attempt >= 40) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
  }
  try { run(); } finally { rmdirSync(lock); }
}

function mark(repo: Repo, name: string): void {
  const file = path.join(repo.dir, name);
  if (!existsSync(file)) writeFileSync(file, "", { flag: "wx", mode: 0o600 });
}

function remove(repo: Repo, name: string): void {
  const file = path.join(repo.dir, name);
  if (existsSync(file)) {
    bytes(file);
    unlinkSync(file);
  }
}

export function control(repo: Repo, action: "disable" | "enable" | "purge"): void {
  locked(repo, () => {
    if (action === "enable") return remove(repo, "paused");
    mark(repo, "paused");
    if (action === "purge") {
      for (const name of ["events.jsonl", "errors.log", "full"]) remove(repo, name);
    }
  });
}

export function append(repo: Repo, entry: LedgerRecord): void {
  const row = entry.kind === "resolved" ? entry : { ...entry, worktree: shortHash(repo.top) };
  const line = JSON.stringify(row) + "\n";
  locked(repo, () => {
    if (recording(repo) !== "enabled") return;
    if (bytes(eventsFile(repo)) + Buffer.byteLength(line) > LIMIT) return mark(repo, "full");
    appendFileSync(eventsFile(repo), line, { mode: 0o600 });
  });
}

export function readRecords(repo: Repo): LedgerRecord[] {
  const file = eventsFile(repo);
  if (!bytes(file)) return [];
  const records: LedgerRecord[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line) as LedgerRecord;
      if (parsed && parsed.v === 1) records.push(parsed);
    } catch {
      // A torn line from a crash is skipped, never fatal.
    }
  }
  return records;
}

export function logError(repo: Repo | null, context: string, _error: unknown): void {
  if (!repo) return;
  try {
    locked(repo, () => {
      if (recording(repo) !== "enabled") return;
      const file = path.join(repo.dir, "errors.log");
      const line = new Date().toISOString() + " " + context + " failed\n";
      if (bytes(file) + Buffer.byteLength(line) <= 65536) appendFileSync(file, line, { mode: 0o600 });
    });
  } catch {
    // Logging must never break the agent.
  }
}
