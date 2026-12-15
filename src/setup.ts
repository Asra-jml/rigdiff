import { readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { SetupHashes } from "./types.ts";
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

const MAX_BYTES = 2_000_000;

function hashFile(file: string): string | null {
  try {
    const stats = statSync(file);
    if (!stats.isFile() || stats.size > MAX_BYTES) return null;
    return shortHash(readFileSync(file));
  } catch {
    return null;
  }
}

/** Hashes of the setup files that shape agent behaviour. Contents are never kept. */
export function fingerprint(top: string, env: NodeJS.ProcessEnv = process.env): SetupHashes {
  const home = env.HOME ?? os.homedir();
  const claudeHome = env.CLAUDE_CONFIG_DIR ?? path.join(home, ".claude");
  const codexHome = env.CODEX_HOME ?? path.join(home, ".codex");
  const hashes: SetupHashes = {};
  for (const file of PROJECT_FILES) hashes[file] = hashFile(path.join(top, file));
  for (const file of CLAUDE_HOME_FILES) hashes[`~/.claude/${file}`] = hashFile(path.join(claudeHome, file));
  for (const file of CODEX_HOME_FILES) hashes[`~/.codex/${file}`] = hashFile(path.join(codexHome, file));
  return hashes;
}
