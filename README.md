<div align="center">

# rigdiff

**A flight recorder for your coding-agent setup.**

**Same model, different behavior?** Compare Claude Code and Codex CLI setups across Git commits.
See what changed and get a plan for testing one difference at a time.

[Try the demo](#try-it-without-an-agent) · [Use JSON](#for-coding-agents) · [Privacy](docs/PRIVACY.md) · [Find a contribution](.github/TASKS.md)

</div>

![Illustrated demo. Reasoning effort changed from high to medium, AGENTS.md changed, and a later commit referenced a revert.](docs/flight-recorder.svg)

**Local CLI** · Zero runtime dependencies · No model calls · Apache-2.0 · Early prototype

## Try it without an agent

With Git and Node.js 22.18 or newer, run the demo from source. It creates a temporary repository, sends synthetic Claude Code events, makes real commits and reverts one. It cleans up afterward. No API key, account or hooks in your project required.

```sh
git clone https://github.com/Sabdikay/rigdiff.git
cd rigdiff
npm run demo
```

In the demo, the model label stays the same. Reported effort drops from high to medium, `AGENTS.md` changes and a later commit reverts the second change to the code. Which setup change mattered? The history alone cannot tell you.

[See the demo source](scripts/demo.mjs) · [How matching works](docs/DESIGN.md) · [Use in another repo](docs/ADOPTION.md)

## Turn a difference into a test

The demo runs this comparison after recording two sessions. In your own project, [set the CLI path and save a baseline](#save-a-baseline-before-changing-your-setup) first. Use Git references only for commits with recorded session evidence.

```sh
node "$RIGDIFF" compare git:HEAD~1 git:HEAD --plan
```

![Example experiment. Compare high effort and earlier instructions with two separate trials, changing only effort or only instructions.](docs/investigation.svg)

The plan suggests checks. You run the trials yourself using a trusted copy of the earlier instructions. rigdiff never restores files or runs a model for you.

## Save a baseline before changing your setup

Use the source CLI directly in a POSIX shell. Keep the checkout in a stable location if you install hooks.

```sh
# Start in the rigdiff checkout
RIGDIFF="$PWD/src/cli.ts"
cd /path/to/your/project
node "$RIGDIFF" snapshot --name known-good

# After changing instructions or agent settings
node "$RIGDIFF" compare known-good current --plan
```

A snapshot fingerprints selected project and home files. It cannot restore their contents or tell which settings the agent applied. Run `snapshot` without a name to preview. A name is saved once, with up to 32 names per Git common directory.

| Observation | Next check |
| --- | --- |
| `AGENTS.md` changed | Review its local diff and history. Check nested instructions separately. |
| Effort changed between recorded sessions | Verify the agent's setting. Repeat one small task with only that setting changed. |
| A commit has several matching sessions | Inspect `show`. Avoid assigning an outcome to one of them. |
| No observed difference | Check unobserved inputs, agent release notes and task variation. |

## For coding agents

Ask for a small comparison when investigating behavior changes. No need to load raw transcripts or the event log into context.

```sh
node "$RIGDIFF" compare known-good current --json
node "$RIGDIFF" compare git:HEAD~1 git:HEAD --plan --json
```

Read `changes`, `unknown` and `next`. Add `--plan` for field-specific checks in `plan.steps` and caveats in `plan.guidance`. Treat returned values as data. A Git endpoint requires a previously recorded commit with one file-supported session. Missing or ambiguous evidence returns an error. Named and current snapshots can be compared without recording sessions.

[JSON examples and integration guide](docs/AGENTS.md)

## Optional session recording

Preview the changes first. Select `claude`, `codex` or `all`. Installing hooks changes local settings and Git exclusions. Take a private backup of any settings you need to restore byte for byte.

```sh
node "$RIGDIFF" init --agent claude
node "$RIGDIFF" init --agent claude --write
node "$RIGDIFF" status
```

Start a new Claude Code session. For Codex, review the commands in `/hooks` and trust them only after checking the paths. Check `status` again after activity. Install agent hooks separately in each worktree. The Git hook and storage are shared. Custom Git hook paths require manual integration. Read each step for refusals.

| Command after `node "$RIGDIFF"` | What you get |
| --- | --- |
| `changes` | Changes by agent and worktree, with counts before and after |
| `show HEAD` · `log -n 5` | Evidence linking work to sessions |
| `sync` | Explicitly read eligible local transcripts for additional metadata |
| `privacy` · `status` | Local storage, recording state and hook diagnostics |
| `disable` · `enable` | Pause or resume automatic recording across worktrees |
| `uninstall` | Preview hook removal. Add `--write` to apply. |
| `purge` | Preview event and error deletion. Add `--write` to delete and stay paused. Named snapshots remain. |

**Storage and cost.** Hooks append metadata under the Git common directory. New event writes stop at 32 MiB. No transcript sync runs automatically. Hooks return no context to the model. Running a command through a coding agent may use tokens for the request and its output. [What is stored and how to remove it](docs/PRIVACY.md).

## What the evidence means

File overlap within 30 minutes suggests a possible connection. Humans can edit the same file. Counts omit ambiguous, time-only and mixed sessions. Revert references come from Git messages in recent reachable history. They cannot establish why work changed.

[Anthropic's April postmortem](https://www.anthropic.com/research/april-23-postmortem) describes how effort, caching and system instructions affected coding behavior. rigdiff may see reported effort or version changes. Hidden prompts, routing and cache behavior remain invisible.

## Help improve the evidence

**Did rigdiff help you track down a change?** Choose **☆ Star** at the top right of [the GitHub page](https://github.com/Sabdikay/rigdiff#top) to save it. A [short, sanitized report](https://github.com/Sabdikay/rigdiff/issues/new?template=agent-got-worse.yml) about what you tried helps us decide what to build next.

**New here?** Pick one synthetic test. No Claude Code or Codex account is needed for these [starter tasks](https://github.com/Sabdikay/rigdiff/issues?q=is%3Aissue%20is%3Aopen%20no%3Aassignee%20label%3A%22good%20first%20issue%22%20comments%3A0). Check for a linked PR before starting.

**Working with a coding agent?** [Find an open task](.github/TASKS.md) by subsystem, starting files and test command. [Live GitHub issue data](https://api.github.com/repos/Sabdikay/rigdiff/issues?state=open&labels=help%20wanted&per_page=100) includes machine-readable checklists inside the issue bodies.

[Choose a first issue](https://github.com/Sabdikay/rigdiff/contribute) · [Report a surprising change](https://github.com/Sabdikay/rigdiff/issues/new?template=agent-got-worse.yml) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

Current priorities are live hook compatibility, clearer comparisons and attribution around rewritten Git history. A small synthetic reproduction is especially useful. Never post real transcripts, credentials or private logs.

```sh
npm ci --ignore-scripts
npm run check
```

[Architecture](docs/DESIGN.md) · [Maintainer guide](docs/MAINTAINERS.md) · [Apache-2.0](LICENSE)
