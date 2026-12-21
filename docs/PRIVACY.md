# What stays on disk

rigdiff has no telemetry client, model API, account or upload command. It runs locally and calls Git. Local files can still be read by tools with filesystem access, copied by backups or shared in reports. Treat the ledger as private.

## Choose a recording level

| Action | Reads | Writes |
| --- | --- | --- |
| `snapshot` | Selected setup files | Nothing unless you add `--name` |
| `compare baseline current` | Named fingerprints and current files | Nothing |
| `init` | Local settings, hook paths and Git state | Only with `--write`, see below |
| Installed hooks | Hook payloads, selected setup files on SessionStart, Git metadata on commit | Events and generic recording errors |
| `log`, `show`, `changes`, Git comparisons | Ledger and local Git data as needed | Nothing |
| `sync` | Eligible local transcript files | Selected metadata for new or changed transcripts |

Hooks do not send output to the model. They do run a Node process and perform local I/O. rigdiff does not add the ledger to instruction files, model context or a tracked project folder. Another agent may still inspect files explicitly. Running commands through a model may incur costs for tool calls and returned text. Prefer a single [JSON comparison](AGENTS.md) over dumping logs.

## Inspect and control storage

Run `rigdiff privacy` or `rigdiff status` with the same CLI you installed. The Git common directory is shared by all worktrees. To locate it, run `git rev-parse --git-common-dir`.

| Under `<git common dir>/rigdiff/` | Lifecycle |
| --- | --- |
| `events.jsonl` | One line per receipt. New writes stop before exceeding 32 MiB. No automatic deletion or rotation. |
| `errors.log` | New entries record time and failed hook category, capped at 64 KiB. Older versions could include error details. |
| `snapshots/<name>.json` | Up to 32 named baselines, separate from the event limit. Shared between worktrees. |
| `full`, `paused`, `writer.lock/` | Recording state and short-lived write lock. |

A synthetic test with 20 session starts and 980 single-file Claude edits used 223,340 bytes. This example used short paths, no transcripts and no commits. Real sizes depend on paths, metadata and commit size. Existing oversized ledgers are left alone. Busy or interrupted writers can lose individual events. If a crash leaves an empty writer.lock directory, stop writers first and remove only that empty directory.

1. `disable` pauses automatic recording and sync across worktrees. Explicit snapshot saves are still available. `enable` resumes unless full.
2. `uninstall` previews changes. `uninstall --write` removes recognized agent handlers in the current worktree and an unchanged managed Git hook shared by all worktrees. Repeat for other worktrees with agent handlers. Inspect refused or hand-edited hooks manually.
3. `purge` previews deletion. `purge --write` removes the shared event and error logs and full marker, leaving recording paused. This is irreversible. It leaves snapshots and hooks alone.
4. To remove saved baselines, delete the intended named JSON files from the snapshots directory. For complete cleanup after uninstalling all hooks, inspect the reported rigdiff directory and remove any remaining rigdiff state. Remove only exclusion entries you recognize as rigdiff additions.

## Data retained

- Event time, agent, event name, session and turn or prompt IDs, supported tool names, source, subagent type, model labels and switches, permission and effort fields, eligible transcript paths and repository-relative edited paths. A truncated hash of the worktree root separates edit evidence.
- Session-start setup fingerprints and named baselines. These use the first 16 hexadecimal characters of SHA-256. Identical values can be recognized and predictable inputs guessed. No file contents are included in fingerprints.
- Commit SHA, parents, committer time, branch, paths and recognized AI trailer labels. Git subjects and bodies can be read for display and revert lookup. They are outside the ledger.
- After explicit sync, version, reported and requested models, effort, approval and sandbox labels, transcript modification time and identifiers.

Hook input may contain prompts, source, patches and responses. The process parses these transiently. New receipts omit prompt hashes, prompt bodies, source text and raw responses. Existing receipts may still include prompt hashes. Metadata such as paths, branch names and agent-provided strings can themselves contain personal information or secrets. No blanket redaction is possible. Never publish raw files.

## Files read

Project root: `AGENTS.md`, `CLAUDE.md`, `CLAUDE.local.md`, `.mcp.json`, `.claude/settings.json`, `.claude/settings.local.json`, `.codex/config.toml`, `.codex/hooks.json`.

Claude configuration home: `settings.json`, `CLAUDE.md`. Codex home: `config.toml`, `AGENTS.md`, `hooks.json`. Defaults are `~/.claude` and `~/.codex`. The process uses HOME, CLAUDE_CONFIG_DIR and CODEX_HOME for discovery. It does not dump the environment. Selected settings files can contain credentials. Fingerprinting reads their bytes locally. Files above 2,000,000 bytes, linked or unreadable inputs are unavailable. Missing files are distinct.

Only explicit sync processes reported absolute JSONL paths under Claude's projects or Codex's sessions and archived_sessions. It checks for links and regular files. It parses complete supported lines in memory, including unrelated fields, and retains selected metadata. Files over 300 MiB, lines over 2 MiB and excessive distinct label sets can be skipped. Formats are internal and may change. Missing metadata stays unknown.

## Installation artifacts

Installation may rewrite untracked `.claude/settings.local.json` and `.codex/hooks.json`, add local entries to Git's info/exclude and create hooks/post-commit. Agent commands contain absolute local paths. Settings are serialized as JSON using a temporary private file in the common Git directory. A crash can leave a temporary file. No new persistent backup is created. Existing `.rigdiff-backup` files from earlier versions can contain complete settings. Review those separately. Uninstall leaves JSON files, formatting changes, exclusion entries and old backups. Git ignore rules do not prevent force-adding files.
