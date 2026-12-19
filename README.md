# rigdiff

**What changed in my AI coding setup, and what happened afterwards?**

rigdiff is a small, local command-line tool for people who write code with AI agents such as Claude Code and Codex. It keeps a private record of every agent session in your repository and shows you, over time, which parts of your setup changed and what happened to the code produced after each change.

> Status: early prototype (v0.0.1). Works with Claude Code and Codex. Not yet published to npm. Everything stays on your machine.

## The idea in plain words

Your **rig** is everything that shapes how your coding agent behaves:

- the agent app and its version (Claude Code 2.1.345, Codex 0.144…)
- the model (`claude-opus-5-5`, `gpt-6.2-sol`…)
- settings such as effort, permission mode and sandbox
- instruction files (`AGENTS.md`, `CLAUDE.md`), settings files and MCP configuration

Any of these can change without you noticing. The vendor ships an update overnight, a default setting changes, a teammate edits `AGENTS.md`. Then the agent "feels worse" and nobody can say why. Was it the model? The new version? The instructions?

This really happens. In April 2026 Anthropic [traced a run of "Claude Code got worse" reports](https://www.anthropic.com/research/april-23-postmortem) to three changes inside Claude Code itself: a lower default effort, a caching change and a system-prompt edit. The model and the API had not changed.

rigdiff works like a flight recorder for your agent setup:

1. **It records.** Each time an agent session starts, rigdiff notes the rig: version, model, settings, and a fingerprint of your setup files. It also notes which files the agent edited.
2. **It connects.** Each commit is linked to the agent session that produced it.
3. **It follows up.** When a commit is later reverted, rigdiff counts it against the rig that produced it.
4. **It shows the timeline.** `rigdiff changes` lists every point where your rig changed, with what came before and after.

## What it looks like

This output comes from a **simulated two-day timeline** (made-up sessions, real rigdiff output):

```
$ rigdiff changes
What changed in your rig, and what followed
These are associations, not causes. "Reverted" counts grade A evidence only: a later commit that says "This reverts commit …".

claude-code · 2026-12-02 09:00 · session c93e5a10
  version    2.1.340 → 2.1.345
  effort     high → medium
  AGENTS.md  changed (1f28c803 → 08e4e162)
  note       3 changes at once: these counts cannot tell which one mattered.
  before     2 sessions · 2 linked commits · 0 reverted
  after      2 sessions · 2 linked commits · 2 reverted · so far

Only 4 sessions so far: counts this small cannot show a trend on their own.
```

```
$ rigdiff show 3c83165
commit 3c83165  Work from c93e5a10
  2026-12-02 09:30 · main · 1 file
  reverted by b2d5d52 (grade A: explicit revert)

Linked sessions
  claude-code c93e5a10 (strong: edited src/cache.ts)
    rig v2.1.345 · claude-opus-5-5 · effort medium · acceptEdits
```

In this example three things changed at once, and both commits made afterwards were reverted. rigdiff does not claim which change caused it. It tells you exactly what to check: roll back the effort setting, pin the older version, or undo the `AGENTS.md` edit, and see which one helps.

## Who it is for

- **Developers who use AI agents every day** and want evidence instead of a hunch when the agent seems to get worse.
- **Small teams using more than one agent**, for example Claude Code and Codex, who want to know which setup works for which kind of work.
- **Writers, maintainers and creators** who publish comparisons and want data from real work rather than benchmarks.

## What it is not

- **Not proof that a model was "nerfed".** It shows what changed and what followed. Working out the cause still needs you.
- **Not line-by-line AI blame.** Tools such as git-ai already do that.
- **Not a cloud service.** No account, no server, no telemetry, no network requests.

## Privacy in one paragraph

rigdiff keeps names, versions, settings, hashes and file paths. It never keeps prompt text, code, diffs, AI answers or the contents of your setup files, and it never opens credential files. Receipts live in `.git/rigdiff/`, which git never commits or pushes. The full list is in [docs/PRIVACY.md](docs/PRIVACY.md).

## Try it from source

Requires Node.js 22.18 or newer and git.

```bash
git clone https://github.com/Sabdikay/rigdiff.git
cd rigdiff && npm install && npm run build
```

Then, inside the repository you want to record:

```bash
node /path/to/rigdiff/dist/cli.js init            # shows what it would change
node /path/to/rigdiff/dist/cli.js init --write    # installs hooks for Claude Code, Codex and git
```

`init --write` changes three local files and nothing else:

- `.claude/settings.local.json`, which takes effect in new Claude Code sessions
- `.codex/hooks.json`; open `/hooks` in Codex to review and trust it
- `.git/hooks/post-commit`

It also adds the two settings files to `.git/info/exclude`, so they are never committed. `rigdiff uninstall --write` removes everything it added.

| Command | What it does |
| --- | --- |
| `rigdiff log` | Recent sessions, their rig and the commits they produced |
| `rigdiff changes` | Every rig change, with what came before and after |
| `rigdiff show <commit>` | The session behind a commit, and whether it was reverted |
| `rigdiff status` | Where the ledger is and which hooks are installed |

## How it works

Agent hooks call `rigdiff hook claude` or `rigdiff hook codex` with a JSON message. rigdiff copies a short list of named fields, appends one line to `.git/rigdiff/events.jsonl`, prints nothing and exits. Neither agent's hooks report its own version, so rigdiff reads the version and the model used for each turn from the session transcript after each commit, field by field. Commits are linked to sessions that were active within 30 minutes and edited the same files. The details are in [docs/DESIGN.md](docs/DESIGN.md).

## Roadmap

- [x] Claude Code and Codex capture, commit linking, revert evidence, `changes` timeline
- [ ] Gemini CLI and Grok Build adapters
- [ ] Follow-up fixes, code survival and CI results as further evidence
- [ ] MCP check-in so agents can attach work to a named task
- [ ] Agent Trace export, and reading git-ai notes
- [ ] Opt-in, prompt-free sharing for teams

## Contributing and feedback

This is an early experiment. The most useful contribution right now is a story: when did your agent get worse, what had changed, and how did you find out? [Open an issue](https://github.com/Sabdikay/rigdiff/issues) and tell it.

## Licence

[Apache-2.0](LICENSE)
