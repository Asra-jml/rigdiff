import { time } from "./format.ts";
import type { LedgerRecord } from "./types.ts";

const CHECKS: Record<string, string> = {
  "claude-code": "installed but nothing recorded yet. Hooks load when a new Claude Code session starts in this repository.",
  codex: "installed but nothing recorded yet. Codex runs new hooks only after you review and trust them with /hooks.",
  "git post-commit": "installed but no commit recorded yet. Make a commit to test it.",
};

/** Latest recorded time for one hook, or undefined if it has recorded nothing. */
function lastSeen(name: string, records: LedgerRecord[]): string | undefined {
  let best: string | undefined;
  let latest = -Infinity;
  for (const entry of records) {
    const matches = name === "git post-commit" ? entry.kind === "commit" : entry.kind === "event" && entry.agent === name;
    const parsed = Date.parse(entry.at);
    if (matches && parsed > latest) {
      latest = parsed;
      best = entry.at;
    }
  }
  return best;
}

/** The `seen` line and one `check` line per installed hook that has recorded nothing. */
export function seenLines(installed: Record<string, boolean>, records: LedgerRecord[]): string[] {
  const names = Object.keys(installed).filter((name) => installed[name]);
  if (!names.length) return [];
  const seen = names.map((name) => ({ name, at: lastSeen(name, records) }));
  return [
    `seen    ${seen.map(({ name, at }) => `${name} ${at ? time(at) : "nothing yet"}`).join(" · ")}`,
    ...seen.filter(({ at }) => !at).map(({ name }) => `check   ${name}: ${CHECKS[name]}`),
  ];
}
