# Contributing

## Stories are the most useful contribution

The most useful contribution right now is a story: when your agent got worse, what had changed, and how you found out. [Open the story form](https://github.com/Sabdikay/rigdiff/issues/new?template=agent-got-worse.yml). Remove prompts, code, secrets, and anything private before submitting.

## Working from source

You need Node.js 22.18 or newer and git. From the repository:

```bash
npm install
npm run check
```

`npm run check` runs the typecheck, the tests (`node --test`), and the build. Tests live in `test/`.

## Privacy

rigdiff never stores prompt text, code, diffs, AI answers, or the contents of setup files, and never opens credential files. A code change that records a new field must add it to [docs/PRIVACY.md](docs/PRIVACY.md) and come with a test. Read [docs/PRIVACY.md](docs/PRIVACY.md) and [docs/DESIGN.md](docs/DESIGN.md) before changing data handling.

## Pull requests

Keep pull requests small and focused, with one change per PR. Add tests for behaviour changes, run `npm run check` before opening the PR, and say in the PR what you tested.

## Licence

Contributions are under Apache-2.0 (see [LICENSE](LICENSE)).
