# Design

## The question rigdiff answers

> When my coding agent started doing worse work, what had changed in my setup?

A "rig" is everything that shapes how an agent behaves: the agent app and its version, the model, the effort setting, the permission mode, instruction files such as `AGENTS.md`, settings files and MCP configuration. Any of these can change without the developer noticing. Anthropic's [23 April 2026 postmortem](https://www.anthropic.com/research/april-23-postmortem) traced a run of "Claude Code got worse" reports to three changes inside Claude Code (a lower default effort, a caching change and a system prompt edit) while "the API was not impacted". The model label never changed.

rigdiff records the rig for every session, links sessions to the commits they produced, and shows a timeline of rig changes next to what happened to that code afterwards.

## Principles

1. **Hooks only append.** A hook handler reads one JSON message, copies allow-listed fields, appends one line and exits 0. It prints nothing (some agents treat hook output as context), makes no network calls and never fails the agent. Errors go to `errors.log`.
2. **Resolve later.** Anything slow or fragile, such as reading transcripts, linking commits or scanning reverts, happens in `rigdiff sync` or when you run a read command.
3. **Association, not cause.** rigdiff shows that a change and an outcome happened close together. It never claims the change caused the outcome. Small samples are shown as raw counts, not rates.
4. **Unknown is a value.** When an agent does not report something, the field is `unknown`. Unknown values never create a change point.
5. **Local and allow-listed.** See [PRIVACY.md](PRIVACY.md).

## Storage

`<git common dir>/rigdiff/events.jsonl` is an append-only log of three record kinds:

| Kind | Written by | Holds |
| --- | --- | --- |
| `event` | `rigdiff hook claude` / `rigdiff hook codex` | One hook message after the allow-list: agent, event, session, turn, model, effort, permission mode, files, prompt hash, setup hashes on session start |
| `resolved` | `rigdiff sync` | What the transcript adds: harness versions, per-turn models, requested model, effort, approval and sandbox policy, and the transcript's modification time so it is re-read only when it changes |
| `commit` | `rigdiff hook git` (post-commit) | SHA, parents, branch, changed files, AI attribution trailer names |

The ledger is rebuilt in memory from this log on every read. A SQLite index can come later if logs grow large; the log stays the source of truth.

## Adapters (v0)

| Agent | Hook events used | Model | Version | Files |
| --- | --- | --- | --- | --- |
| Claude Code | `SessionStart`, `UserPromptSubmit`, `PostToolUse` (Write, Edit, MultiEdit, NotebookEdit), `PostModelSwitch`, `PreCompact`, `Stop`, `SessionEnd` | `SessionStart.model`, `PostModelSwitch.to_model`, then `message.model` per turn from the transcript | transcript `version` | `tool_input.file_path`, `tool_response.filePath` |
| Codex | `SessionStart`, `UserPromptSubmit`, `PostToolUse` (`apply_patch`), `PreCompact`, `Stop`, `SessionEnd` | `model` on every hook, `turn_context.model` from the rollout | rollout `session_meta.cli_version` | `*** Add/Update/Delete File:` headers in the patch |

Codex asks you to review and trust new hooks with `/hooks` before they run. Copilot CLI also reads hooks from `.claude/settings.json`, so a Copilot session could arrive labelled `claude-code`. v0 installs Claude Code hooks into `.claude/settings.local.json` to reduce this, and records the `agent` it was told; sniffing the payload shape is on the roadmap.

## Linking sessions to commits

A commit links to a session when the commit time falls inside the session's active window (first event minus 1 minute to last event plus 30 minutes). The link is **strong** when the session edited at least one file the commit changed, and **weak** when only the times match. Weak links are shown only when no strong link exists.

## Outcome evidence, from strongest to weakest

| Grade | Evidence | Status |
| --- | --- | --- |
| A | An explicit revert: a later commit says `This reverts commit <sha>` | v0 |
| B | A later commit that names the earlier one as fixed | roadmap |
| C | Lines from the commit rewritten within 21 days by someone else | roadmap |
| D | A CI failure on the commit (GitHub check runs via your own `gh`) | roadmap |

Reports always say which grade each outcome comes from.

## Change points

For each agent, sessions are sorted by start time and compared with the previous session on: harness version, model, effort, permission mode, approval policy, sandbox policy and each setup file hash. A difference where both sides are known is a change point. For each change point rigdiff counts sessions, linked commits and grade-A outcomes in the stretch before it and the stretch after it, up to the neighbouring change points.

## Not in v0

- Agents other than Claude Code and Codex. Gemini CLI and Grok Build expose models in hooks and are next.
- Follow-up fix, line survival and CI outcomes.
- An MCP check-in server for binding work to a named task.
- Agent Trace export and reading git-ai notes.
- Any sharing, syncing or hosted view.
- Rates, scores or "model X is worse" verdicts. Those need many more sessions than one repository produces, and controlled reruns to separate cause from coincidence.
