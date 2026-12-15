# Privacy

rigdiff reads hook messages that your own coding agents send it, on your own machine. Its whole value depends on you trusting it, so this page lists exactly what it keeps and what it refuses to touch.

## Where data lives

Everything goes into one folder inside your repository's git directory:

```
<git common dir>/rigdiff/events.jsonl   receipts, one JSON line each
<git common dir>/rigdiff/errors.log     hook errors, never shown to the agent
```

Git never commits or pushes anything inside its own directory, so receipts cannot leave your machine by accident. Every worktree of the same repository shares one ledger. Deleting the folder deletes everything.

There is no server, no account and no telemetry. rigdiff makes no network requests.

## What a receipt keeps

| Kept | Example | Why |
| --- | --- | --- |
| Agent name and event | `claude-code`, `SessionStart` | Which tool did the work |
| Session, prompt and turn IDs | `5f0c…` | Group events into sessions |
| Model labels the agent reports | `claude-opus-5-5`, `gpt-6.2-sol` | What ran |
| Harness version | `2.1.345` | Tool updates are a common cause of "it got worse" |
| Effort, permission mode, approval and sandbox policy | `high`, `acceptEdits` | Settings change behaviour |
| SHA-256 of each prompt | `9a1b…` | Count and match prompts without storing them |
| Paths of files the agent edited, relative to the repository | `src/app.ts` | Link sessions to commits |
| SHA-256 of known setup files | `AGENTS.md`, `.claude/settings.json` | Notice when instructions or settings change |
| Commit SHAs, parents, changed file paths | `3f1c0a2` | Link sessions to commits and later reverts |
| AI attribution trailers, name only | `Co-Authored-By: Claude Opus 5.5` | Weak extra evidence of who wrote a commit |
| Transcript path on disk | `~/.claude/projects/…/x.jsonl` | Read the model and version later; see below |

## What rigdiff never keeps or reads

- **Prompt text, code, diffs, tool output or assistant messages.** Prompts are hashed and the text is dropped immediately.
- **Contents of setup files.** Only a hash, so it can say "AGENTS.md changed" but not how.
- **Credentials of any kind.** It never opens `~/.codex/auth.json`, keychains, `.env` files, or any file not on its short allow-list.
- **Email addresses.** For attribution trailers it keeps only the name, and only for known AI authors. Human co-authors are skipped.
- **Unknown fields.** Every adapter copies named fields into a new object. Whole hook messages or transcript lines are never stored, because some agents put account details in them.

## Reading transcripts

Claude Code sends the model in its hooks only when a session starts, and neither Claude Code nor Codex sends its own version number. So `rigdiff sync` (which also runs after each commit) opens the session's transcript and reads a few named fields from each line:

- Claude Code: `version`, `message.model`, `requestedModel`, `effort`
- Codex: `session_meta.payload.cli_version`, `turn_context.payload.model`, `effort`, `approval_policy`, `sandbox_policy`

Nothing else in the transcript is read into memory as a value, and nothing is copied. Both vendors say these formats are internal and can change. When a field is missing, rigdiff records "unknown" rather than guessing.

## Setup files that are hashed

| Scope | Files |
| --- | --- |
| Repository | `AGENTS.md`, `CLAUDE.md`, `CLAUDE.local.md`, `.mcp.json`, `.claude/settings.json`, `.claude/settings.local.json`, `.codex/config.toml`, `.codex/hooks.json` |
| Your home folder | `~/.claude/settings.json`, `~/.claude/CLAUDE.md`, `~/.codex/config.toml`, `~/.codex/AGENTS.md`, `~/.codex/hooks.json` |

Installing rigdiff's own hooks changes one of these files, so the first change point after `rigdiff init` is rigdiff itself. That is expected.

## Sharing

rigdiff has no sharing feature yet. If one is added, it will be opt-in, will never include prompt text or transcripts, and will be documented here before it ships.
