# Contributing to rigdiff

Help a developer answer one question more accurately. A short reproduction of a misleading result can be as useful as a patch.

[Find a first issue](https://github.com/Sabdikay/rigdiff/contribute) · [Report a bug](https://github.com/Sabdikay/rigdiff/issues/new?template=bug_report.yml) · [Describe an agent behavior change](https://github.com/Sabdikay/rigdiff/issues/new?template=agent-got-worse.yml) · [Report privately](SECURITY.md)

## Run the project

Use Git and Node.js 22.18 or newer. From your checkout, run these commands. The tests and demo use synthetic events and disposable repositories. You need no agent account, API key or hook installation.

```sh
npm ci --ignore-scripts
npm run demo
npm run check
```

`npm run check` typechecks, runs the test suite and builds the CLI. For a quick iteration, run a single test file with `node --test test/adapters.test.ts`.

## Choose a starting point

[Browse structured tasks](.github/TASKS.md) or use the optional GitHub API and jq recipe to choose an issue by area and test requirements.

| Interest | Implementation | Start by testing |
| --- | --- | --- |
| Claude Code or Codex events | [Adapters](src/adapters) | [Synthetic hook payloads](test/adapters.test.ts) |
| Agent setup files | [Fingerprints](src/setup.ts) | Temporary project and home directories |
| Session links and reverts | [Ledger](src/ledger.ts) | [Attribution examples](test/ledger.test.ts) |
| Git hooks and removal | [Installer](src/install.ts) | [Existing user configuration](test/install.test.ts) |
| CLI behavior | [Commands](src/cli.ts) | [Disposable repositories](test/e2e.test.ts) |

Read the [design](docs/DESIGN.md) and [privacy policy](docs/PRIVACY.md) before changing capture, attribution or storage. Discuss changes to the ledger schema, new agent integrations and new dependencies in an issue before a substantial implementation.

## From reproduction to review

1. Search [open issues](https://github.com/Sabdikay/rigdiff/issues) and [pull requests](https://github.com/Sabdikay/rigdiff/pulls) for overlapping work. If someone is working on it, offer a missing test case.
2. Reproduce the behavior in isolation. Use invented data. Never upload real transcripts, setup files, credentials, ledgers, private paths or unredacted command output.
3. Keep the patch focused. For behavior changes, add a regression test. For new recorded fields, explain why each is needed, document its lifetime and test what gets discarded.
4. Run `npm run check`. Describe the result, relevant versions and what remains unverified. Distinguish simulated events from tests with a live agent.
5. After review, a useful follow-up is to verify the fix on another platform or help reproduce a related issue.

## Working with coding agents

AI-assisted patches are welcome. The submitter must review the diff, explain it and verify behavior. Give an agent a specific issue, the relevant source and a focused test command. Keep unrelated workspace data and real session logs out of the context. Review any proposed public action before authorizing it. Avoid bulk submissions, automated engagement and duplicate PRs.

Contributions are licensed under [Apache-2.0](LICENSE).
