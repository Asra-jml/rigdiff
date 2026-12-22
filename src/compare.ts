import { closeSync, fstatSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { mixedFields, rigOf, sessionForLink, UNKNOWN, type Change, type Ledger } from "./ledger.ts";
import { investigationPlan } from "./plan.ts";
import { fingerprint, openRegular, SETUP_KEYS } from "./setup.ts";
import { locked, type Repo } from "./store.ts";
import type { SetupHashes } from "./types.ts";
import { nowIso, record, tryGit } from "./util.ts";

const NAME = /^[a-z][a-z0-9_-]{0,47}$/;
const LIMIT = 32;
const SESSION_KEYS = ["agent", "model", "version", "effort", "permission", "approval", "sandbox"];

interface Snapshot {
  v: 1;
  at: string;
  setup: SetupHashes;
}

interface Source {
  label: string;
  evidence: "snapshot" | "current" | "file-overlap";
  fields: Record<string, string>;
}

function snapshotFile(repo: Repo, name: string, create: boolean): string {
  if (!NAME.test(name) || name === "current") {
    throw new Error("Use 1–48 lowercase letters, digits, _ or - starting with a letter. 'current' is reserved.");
  }
  const folder = path.join(repo.dir, "snapshots");
  const stat = lstatSync(folder, { throwIfNoEntry: false });
  if (stat && !stat.isDirectory()) throw new Error("Unsafe snapshot directory.");
  if (!stat && create) mkdirSync(folder, { mode: 0o700 });
  if (create && readdirSync(folder).length >= LIMIT) throw new Error("Snapshot limit reached (32).");
  return path.join(folder, name + ".json");
}

function readSnapshot(file: string): SetupHashes | undefined {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return undefined;
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 16384) throw new Error("Unsafe snapshot file.");
  const fd = openRegular(file);
  if (fd === undefined) throw new Error("Unsafe snapshot file.");
  let data;
  try {
    if (fstatSync(fd).size > 16384) throw new Error();
    data = record(JSON.parse(readFileSync(fd, "utf8")));
  } catch {
    throw new Error("Cannot read snapshot.");
  } finally {
    closeSync(fd);
  }
  const setup = record(data?.setup);
  if (data?.v !== 1 || !setup) throw new Error("Unsupported snapshot.");
  const hashes: SetupHashes = {};
  for (const key of SETUP_KEYS) {
    if (!Object.hasOwn(setup, key)) continue;
    const value = setup[key];
    if (value !== null && (typeof value !== "string" || !/^(?:unknown|[a-f0-9]{16})$/.test(value))) {
      throw new Error("Invalid snapshot fingerprint.");
    }
    hashes[key] = value;
  }
  return hashes;
}

function snapshot(args: string[], repo: Repo, json: boolean): string {
  const name = args[1];
  if (args.length && (args.length !== 2 || args[0] !== "--name" || !name)) {
    throw new Error("Usage: rigdiff snapshot [--name known-good] [--json]");
  }
  const data: Snapshot = { v: 1, at: nowIso(), setup: fingerprint(repo.top) };
  if (name) {
    locked(repo, () => {
      const file = snapshotFile(repo, name, true);
      if (lstatSync(file, { throwIfNoEntry: false })) throw new Error("Snapshot already exists. Choose another name.");
      writeFileSync(file, JSON.stringify(data) + "\n", { mode: 0o600, flag: "wx" });
    });
  }
  const next = name ? `rigdiff compare ${name} current` : "rigdiff snapshot --name known-good";
  if (json) return JSON.stringify({ ...data, name: name ?? null, next });
  return [
    name ? `Saved setup snapshot · ${name}` : "Current setup · preview only",
    ...Object.entries(data.setup).map(([key, hash]) => `  ${key}  ${hash ?? "absent"}`),
    "Fingerprints only. Agent runtime settings are unknown.",
    `Next: ${next}`,
  ].join("\n");
}

function source(ref: string, repo: Repo, load: () => Ledger): Source {
  const current = ref === "current";
  const setup = current ? fingerprint(repo.top) : NAME.test(ref) ? readSnapshot(snapshotFile(repo, ref, false)) : undefined;
  if (setup) {
    const fields = Object.fromEntries(Object.entries(setup).map(([k, v]) => ["file:" + k, v ?? "absent"]));
    return { label: ref, evidence: current ? "current" : "snapshot", fields };
  }
  const revision = ref.replace(/^git:/, "");
  const sha = tryGit(["rev-parse", "--verify", "--end-of-options", revision + "^{commit}"], repo.top);
  if (!sha) throw new Error("Unknown snapshot or Git commit. Try rigdiff snapshot --name known-good.");
  const ledger = load();
  const links = ledger.links.filter((link) => link.sha === sha);
  const link = links[0];
  if (!link || links.length !== 1 || link.strength !== "strong") {
    throw new Error(`${sha.slice(0, 10)} requires a single file-supported session. Inspect with rigdiff show ${sha.slice(0, 10)}.`);
  }
  const session = sessionForLink(ledger, link);
  if (!session) throw new Error("Linked session unavailable.");
  const fields: Record<string, string> = { agent: session.agent, ...rigOf(session) };
  for (const field of mixedFields(session)) {
    if (field === "setup") {
      for (const key of SETUP_KEYS) fields["file:" + key] = UNKNOWN;
    } else fields[field] = UNKNOWN;
  }
  return { label: sha, evidence: "file-overlap", fields };
}

/** Named/current comparisons run entirely without transcript access or a ledger scan. */
export function runComparison(command: "snapshot" | "compare", args: string[], repo: Repo, load: () => Ledger): string {
  const json = args.includes("--json");
  const inputs = args.filter((arg) => arg !== "--json");
  if (command === "snapshot") return snapshot(inputs, repo, json);
  const explain = inputs.includes("--plan");
  const refs = inputs.filter(arg => arg !== "--plan");
  if (inputs.length - refs.length > 1) throw new Error("Specify --plan only once.");
  if (refs.length !== 2 || !refs[0] || !refs[1]) throw new Error("Usage: rigdiff compare <from> <to> [--plan] [--json]");
  let ledger: Ledger | undefined;
  const once = () => (ledger ??= load());
  const { fields: before, ...from } = source(refs[0], repo, once);
  const { fields: after, ...to } = source(refs[1], repo, once);
  const changes: Change[] = [];
  const unknown: string[] = [];
  for (const field of [...SESSION_KEYS, ...SETUP_KEYS.map((key) => "file:" + key)]) {
    const a = before[field];
    const b = after[field];
    if (!a || !b || a === UNKNOWN || b === UNKNOWN) unknown.push(field);
    else if (a !== b) changes.push({ field, from: a, to: b });
  }
  const next: string[] = [];
  if (changes.some((c) => c.field.startsWith("file:"))) next.push("Review changed files locally. Check Git history for tracked files.");
  if (changes.some((c) => !c.field.startsWith("file:"))) next.push("Verify reported settings in the agent and vary one setting at a time.");
  if (!changes.length) next.push("Check unobserved settings and vendor release notes.");
  const note = "Local observations only. Session overlap cannot prove authorship or causation.";
  const plan = explain ? investigationPlan(changes, unknown) : undefined;
  if (json) return JSON.stringify({ v: 1, from, to, changes, unknown, next, note, plan });
  const title = (s: Omit<Source, "fields">) => s.evidence === "file-overlap" ? s.label.slice(0, 10) + " (file overlap)" : s.label;
  const key = (s: string) => s.replace(/^file:/, "");
  const visible = (s: string) => s.replace(/[\x00-\x1f\x7f-\x9f]/g, "?");
  return [
    `${title(from)} → ${title(to)}`,
    ...changes.map((c) => `  ${key(c.field)}  ${visible(c.from)} → ${visible(c.to)}`),
    ...(!changes.length ? ["No observed differences."] : []),
    ...(unknown.length ? ["Unknown or mixed: " + unknown.map(key).join(", ")] : []),
    ...(plan ? [
      "Investigation plan",
      ...plan.steps.map(({ field, kind, check }, i) => `${i + 1}. ${key(field)} (${kind})  ${check}`),
      ...plan.guidance,
    ] : next),
    note,
  ].join("\n");
}
