import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import path from "node:path";

export function shortHash(input: string | Buffer): string {
  return createHash("sha256").update(input).digest("hex").slice(0, 16);
}

export function git(args: string[], cwd: string): string {
  return execFileSync("git", args, {
    cwd,
    env: { ...process.env, GIT_NO_LAZY_FETCH: "1" },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    maxBuffer: 64 * 1024 * 1024,
  }).trimEnd();
}

export function tryGit(args: string[], cwd: string): string | null {
  try {
    return git(args, cwd);
  } catch {
    return null;
  }
}

/** A short scalar as a string, or undefined. Never copies objects. */
export function scalar(value: unknown, max = 200): string | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? trimmed.slice(0, max) : undefined;
  }
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return String(value);
  return undefined;
}

export function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Effort may arrive as "high", 3 or { level: "high" }. */
export function effortOf(value: unknown): string | undefined {
  const direct = scalar(value, 40);
  if (direct) return direct;
  const object = record(value);
  if (!object) return undefined;
  return scalar(object.level, 40) ?? scalar(object.value, 40) ?? scalar(object.effort, 40);
}

export function realpath(target: string): string {
  try {
    return realpathSync(target);
  } catch {
    return path.resolve(target);
  }
}

/**
 * A repository-relative path with forward slashes, or undefined when the
 * file is outside the repository. Absolute paths never leave this function.
 */
export function relativeToRepo(file: string, cwd: string, top: string): string | undefined {
  const absolute = path.resolve(realpath(cwd), file);
  const directory = realpath(path.dirname(absolute));
  const resolved = path.join(directory, path.basename(absolute));
  const relative = path.relative(top, resolved);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return undefined;
  return relative.split(path.sep).join("/");
}

export function unique(values: Iterable<string | undefined>): string[] {
  const seen = new Set<string>();
  for (const value of values) if (value) seen.add(value);
  return [...seen];
}

export function last<T>(values: readonly T[]): T | undefined {
  return values[values.length - 1];
}

export function nowIso(): string {
  const override = process.env.RIGDIFF_NOW;
  if (override && !Number.isNaN(Date.parse(override))) return new Date(override).toISOString();
  return new Date().toISOString();
}
