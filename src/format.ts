import { type ChangePoint, type Ledger, type Session, type Stretch, matchesSession, mixedFields, sessionForLink, revertedBy, rigOf, UNKNOWN } from "./ledger.ts";
import type { CommitRecord } from "./types.ts";

const pad = (value: number): string => String(value).padStart(2, "0");

export function time(iso: string): string {
  const date = new Date(iso);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export const short = (sha: string): string => sha.slice(0, 7);
const shortId = (id: string): string => id.slice(0, 8);
const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`;

/** "2.1.345 · claude-opus-5-5 · effort high · acceptEdits", leaving out unknowns. */
export function rigLine(session: Session): string {
  const rig = rigOf(session);
  const parts = [
    rig.version !== UNKNOWN ? `v${rig.version}` : "version unknown",
    rig.model !== UNKNOWN ? rig.model : "model unknown",
  ];
  if (rig.effort !== UNKNOWN) parts.push(`effort ${rig.effort}`);
  if (rig.permission !== UNKNOWN) parts.push(rig.permission ?? "");
  if (rig.approval !== UNKNOWN) parts.push(`approval ${rig.approval}`);
  if (rig.sandbox !== UNKNOWN) parts.push(`sandbox ${rig.sandbox}`);
  const mixed = mixedFields(session);
  if (mixed.length) parts.push(`mixed session (${mixed.join(", ")}), excluded from outcome counts`);
  return parts.join(" · ");
}

export function renderLog(ledger: Ledger, reverts: Map<string, string>, limit: number): string {
  if (!ledger.sessions.length) {
    return "No sessions recorded yet. Run `rigdiff init --write`, then start a new agent session in this repository.";
  }
  const lines = [
    `${plural(ledger.sessions.length, "session")}, ${plural(ledger.commits.length, "commit")} recorded (newest first)`,
    "Strong = unique prior file match. Ambiguous = multiple file matches. Weak = activity only.",
    "Reverts are message references. Links cannot establish authorship.",
    "",
  ];
  for (const session of [...ledger.sessions].reverse().slice(0, limit)) {
    lines.push(`${time(session.start)}  ${session.agent}  ${shortId(session.id)}`);
    lines.push(`  rig      ${rigLine(session)}`);
    lines.push(`  work     ${plural(session.prompts, "prompt")} · ${plural(session.files.size, "file")} edited`);
    const links = ledger.links.filter((link) => matchesSession(link, session));
    if (links.length) {
      const described = links.map((link) => {
        const by = revertedBy(link.sha, reverts);
        return `${short(link.sha)} (${link.strength}${by ? `, reverted by ${short(by)}` : ""})`;
      });
      lines.push(`  commits  ${described.join(" · ")}`);
    }
    lines.push("");
  }
  return lines.join("\n").trimEnd();
}

function fieldLabel(field: string): string {
  if (field.startsWith("file:")) return field.slice(5);
  return (
    { version: "version", model: "model", effort: "effort", permission: "permission mode", approval: "approval policy", sandbox: "sandbox" }[
      field
    ] ?? field
  );
}

function changeText(field: string, from: string, to: string): string {
  if (!field.startsWith("file:")) return `${from} → ${to}`;
  if (from === "absent") return "added";
  if (to === "absent") return "removed";
  return `changed (${from.slice(0, 8)} → ${to.slice(0, 8)})`;
}

const stretchText = (part: Stretch): string =>
  `${plural(part.sessions, "session")} · ${plural(part.commits, "linked commit")} · ${part.reverted} reverted`;

export function renderChanges(points: ChangePoint[], totalSessions: number): string {
  const lines = [
    "What changed in your rig, and what followed",
    "These are associations, not causes. Counts include only unique prior file matches in unmixed sessions.",
    "Reverted counts explicit Git message references in the last 5,000 reachable commits. Patches are not verified.",
    "",
  ];
  if (!points.length) {
    lines.push("No changes yet. A change shows up once two sessions of the same agent differ in version, model, settings or setup files.");
    return lines.join("\n");
  }
  for (const point of points) {
    lines.push(`${point.agent} · ${time(point.at)} · session ${shortId(point.session)}${point.worktree ? ` · tree ${shortId(point.worktree)}` : ""}`);
    const width = Math.max(...point.changes.map((change) => fieldLabel(change.field).length), 6);
    for (const change of point.changes) {
      lines.push(`  ${fieldLabel(change.field).padEnd(width)}  ${changeText(change.field, change.from, change.to)}`);
    }
    if (point.changes.length >= 2) {
      lines.push(`  ${"note".padEnd(width)}  ${point.changes.length} changes at once: these counts cannot tell which one mattered.`);
    }
    lines.push(`  ${"before".padEnd(width)}  ${stretchText(point.before)}`);
    lines.push(`  ${"after".padEnd(width)}  ${stretchText(point.after)}${point.open ? " · so far" : ""}`);
    lines.push("");
  }
  if (totalSessions < 30) {
    lines.push(`Only ${plural(totalSessions, "session")} so far: counts this small cannot show a trend on their own.`);
  }
  return lines.join("\n").trimEnd();
}

export function renderShow(
  sha: string,
  subject: string,
  commit: CommitRecord | undefined,
  ledger: Ledger,
  reverts: Map<string, string>,
): string {
  const lines = [`commit ${short(sha)}  ${subject}`];
  const by = revertedBy(sha, reverts);
  if (!commit) {
    lines.push("  rigdiff has no record of this commit.");
    if (by) lines.push(`  reverted by ${short(by)} (Git message reference only, patch unverified)`);
    return lines.join("\n");
  }
  lines.push(`  ${time(commit.at)}${commit.branch ? ` · ${commit.branch}` : ""} · ${plural(commit.files.length, "file")}`);
  if (by) lines.push(`  reverted by ${short(by)} (Git message reference only, patch unverified)`);
  if (commit.aiTrailers.length) lines.push(`  trailers ${commit.aiTrailers.join(" · ")}`);
  const links = ledger.links.filter((link) => link.sha === sha);
  lines.push("");
  if (!links.length) {
    lines.push("No matching prior session evidence was recorded for this commit.");
    return lines.join("\n");
  }
  lines.push("Linked sessions");
  for (const link of links) {
    const session = sessionForLink(ledger, link);
    if (!session) continue;
    const shared = link.files;
    const why = link.strength !== "weak" ? `${link.strength}: edited ${shared.slice(0, 3).join(", ")}${shared.length > 3 ? ` … and ${shared.length - 3} more` : ""}` : "weak: nearby activity only";
    lines.push(`  ${session.agent} ${shortId(session.id)} (${why})`);
    lines.push(`    rig ${rigLine(session)}`);
  }
  lines.push("File matches show prior edits within 30 minutes. Human edits may also be present.");
  lines.push("Rig values summarize entire sessions. Weak, ambiguous and mixed sessions do not count toward outcomes.");
  return lines.join("\n");
}
