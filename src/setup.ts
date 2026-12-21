import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AgentName, SetupHashes } from "./types.ts";
import { shortHash } from "./util.ts";

/** Setup files inside the repository. Only these are ever opened. */
export const PROJECT_FILES = [
  "AGENTS.md",
  "CLAUDE.md",
  "CLAUDE.local.md",
  ".mcp.json",
  ".claude/settings.json",
  ".claude/settings.local.json",
  ".codex/config.toml",
  ".codex/hooks.json",
] as const;

/** Setup files in the user's home folder, relative to each agent's config home. */
const CLAUDE_HOME_FILES = ["settings.json", "CLAUDE.md"] as const;
const CODEX_HOME_FILES = ["config.toml", "AGENTS.md", "hooks.json"] as const;

export const SETUP_KEYS = [
  ...PROJECT_FILES,
  ...CLAUDE_HOME_FILES.map((file) => `~/.claude/${file}`),
  ...CODEX_HOME_FILES.map((file) => `~/.codex/${file}`),
];

const MAX_BYTES = 2_000_000;

function configHome(agent: AgentName, env: NodeJS.ProcessEnv): string {
  const home = env.HOME || os.homedir();
  return agent === "claude-code"
    ? env.CLAUDE_CONFIG_DIR || path.join(home, ".claude")
    : env.CODEX_HOME || path.join(home, ".codex");
}

/** Normalize reported paths without opening arbitrary files. Recheck before synchronization. */
export function transcriptPath(agent: AgentName, value: unknown, env = process.env): string | undefined {
  if (typeof value !== "string" || !path.isAbsolute(value) || !value.endsWith(".jsonl")) return;
  if (value.length > 4096 || /[\x00-\x1f]/.test(value)) return;
  const home = configHome(agent, env);
  if (!path.isAbsolute(home)) return;
  const relative = path.relative(home, value);
  const folders = agent === "claude-code" ? ["projects"] : ["sessions", "archived_sessions"];
  if (folders.some((dir) => relative.startsWith(dir + path.sep))) return path.resolve(value);
}

/** Refuse links, including symlinked directories and dangling links. */
export function openRegular(file: string): number | undefined {
  const absolute = path.resolve(file);
  let current = path.parse(absolute).root;
  for (const component of absolute.slice(current.length).split(path.sep)) {
    current = path.join(current, component);
    if (lstatSync(current).isSymbolicLink()) return;
  }
  const stat = lstatSync(absolute);
  if (!stat.isFile() || stat.nlink !== 1) return;
  const fd = openSync(absolute, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = fstatSync(fd);
    if (opened.isFile() && opened.dev === stat.dev && opened.ino === stat.ino && opened.nlink === 1) return fd;
  } catch (error) {
    closeSync(fd);
    throw error;
  }
  closeSync(fd);
}

function hashFile(file: string): string | null {
  let fd: number | undefined;
  try {
    if (!path.isAbsolute(file)) return "unknown";
    fd = openRegular(file);
    if (fd === undefined || fstatSync(fd).size > MAX_BYTES) return "unknown";
    return shortHash(readFileSync(fd));
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : "unknown";
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** Only confirmed absence uses null. Unavailable inputs cannot imply a deletion. */
export function fingerprint(top: string, env: NodeJS.ProcessEnv = process.env): SetupHashes {
  const claudeHome = configHome("claude-code", env);
  const codexHome = configHome("codex", env);
  const hashes: SetupHashes = {};
  for (const file of PROJECT_FILES) hashes[file] = hashFile(path.join(top, file));
  for (const file of CLAUDE_HOME_FILES) hashes[`~/.claude/${file}`] = hashFile(path.join(claudeHome, file));
  for (const file of CODEX_HOME_FILES) hashes[`~/.codex/${file}`] = hashFile(path.join(codexHome, file));
  return hashes;
}
