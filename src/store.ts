import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { LedgerRecord } from "./types.ts";
import { realpath, tryGit } from "./util.ts";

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
  return { top: realpath(top), common: commonDir, dir: path.join(commonDir, "rigdiff") };
}

export function eventsFile(repo: Repo): string {
  return path.join(repo.dir, "events.jsonl");
}

export function append(repo: Repo, entry: LedgerRecord): void {
  mkdirSync(repo.dir, { recursive: true });
  appendFileSync(eventsFile(repo), `${JSON.stringify(entry)}\n`);
}

export function readRecords(repo: Repo): LedgerRecord[] {
  const file = eventsFile(repo);
  if (!existsSync(file)) return [];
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

export function logError(repo: Repo | null, context: string, error: unknown): void {
  if (!repo) return;
  try {
    mkdirSync(repo.dir, { recursive: true });
    const message = error instanceof Error ? error.message : String(error);
    appendFileSync(
      path.join(repo.dir, "errors.log"),
      `${new Date().toISOString()} ${context}: ${message.slice(0, 500)}\n`,
    );
  } catch {
    // Logging must never break the agent.
  }
}
