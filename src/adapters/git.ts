import type { Repo } from "../store.ts";
import type { CommitRecord } from "../types.ts";
import { tryGit } from "../util.ts";

const TRAILER = /^(co-authored-by|assisted-by|generated-by|agent-logs-url)\s*:\s*(.*)$/i;
// Keep only known labels, never an arbitrary author name or trailer value.
const AI_NAME = /^(claude|codex|copilot|aider|gemini|cursor|grok|devin|jules|llm)\b/i;
const DISPLAY_MODEL = /^(?: (?:Opus|Sonnet|Haiku) \d+(?:\.\d+)*| \(gpt-\d+(?:\.\d+)*(?:-sol|-mini)?\))$/i;

export function aiTrailers(trailerBlock: string): string[] {
  const found: string[] = [];
  for (const line of trailerBlock.split("\n")) {
    const match = TRAILER.exec(line.trim());
    if (!match) continue;
    const key = match[1] ?? "";
    const value = match[2] ?? "";
    const canonicalKey = key.toLowerCase() === "agent-logs-url" ? "Agent-Logs-Url" : key;
    if (canonicalKey === "Agent-Logs-Url") {
      found.push("Agent-Logs-Url");
      continue;
    }
    const name = value.replace(/<[^>]*>/g, "").trim();
    const label = AI_NAME.exec(name)?.[0];
    if (!label) continue;
    const suffix = name.slice(label.length);
    found.push(`${canonicalKey}: ${name.length <= 80 && DISPLAY_MODEL.test(suffix) ? name : label}`);
  }
  return [...new Set(found)];
}

/** The commit HEAD points at, as a record. */
export function headCommit(repo: Repo): CommitRecord | null {
  const sha = tryGit(["rev-parse", "HEAD"], repo.top);
  if (!sha) return null;
  const at = tryGit(["log", "-1", "--format=%cI", sha], repo.top);
  const parents = (tryGit(["log", "-1", "--format=%P", sha], repo.top) ?? "").split(" ").filter(Boolean);
  const branch = tryGit(["rev-parse", "--abbrev-ref", "HEAD"], repo.top) ?? undefined;
  const files = (tryGit(["diff-tree", "--no-commit-id", "--name-only", "-z", "-r", "--root", sha], repo.top) ?? "")
    .split("\0")
    .filter(Boolean);
  const trailers = tryGit(["log", "-1", "--format=%(trailers:only,unfold)", sha], repo.top) ?? "";
  const entry: CommitRecord = {
    v: 1,
    kind: "commit",
    at: at ? new Date(at).toISOString() : new Date().toISOString(),
    sha,
    parents,
    files,
    aiTrailers: aiTrailers(trailers),
  };
  if (branch && branch !== "HEAD") entry.branch = branch;
  return entry;
}
