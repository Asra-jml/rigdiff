# Try rigdiff in a second repository

Start with a question you can answer in one session. Did the instruction files change since the last good run? You need Git, Node.js 22.18+ and a trusted checkout. Examples use a POSIX shell.

## One project, no installation

From the rigdiff checkout, set the path once. Switch to the Git project you want to inspect.

```sh
RIGDIFF="$PWD/src/cli.ts"
cd /path/to/your/project
node "$RIGDIFF" snapshot --name before-edit
# Make the planned setup change, then run
node "$RIGDIFF" compare before-edit current --plan
```

Try it with a harmless instruction change in a throwaway project first. This writes a named baseline under the Git common directory. It does not install hooks or record events. Names are unique and shared across worktrees. A baseline cannot restore a file. See [storage and cleanup](PRIVACY.md).

## Optional local development dependency

Use this route if the project benefits from a repeatable local command. This is a private npm package in the source tree. Build your own archive from a reviewed revision. No registry release is required.

```sh
# Start in a clean rigdiff checkout
npm ci --ignore-scripts
npm run check
OUT=$(mktemp -d)
ARCHIVE=$(npm pack --silent --ignore-scripts --pack-destination "$OUT")

# Use a disposable npm project under Git for this trial
cd /path/to/disposable-project
npm install --save-dev --offline --ignore-scripts --no-audit --no-fund "$OUT/$ARCHIVE"
./node_modules/.bin/rigdiff snapshot --name trial
./node_modules/.bin/rigdiff compare trial current --plan --json
```

The trial changes the consumer's npm manifest and lockfile. A temporary archive path will break other checkouts. **Do not commit that path.** For a team pilot, keep a reviewed archive at a stable project-relative path accessible to every checkout, or keep using the direct CLI. Pin the source revision and verify the archive before installation. Keep local baselines out of Git.

## Two useful pilots

- **Instruction review.** Save a baseline, edit a project instruction file and compare. Check which directory the agent worked in. A fingerprint change alone cannot show whether it loaded the file.
- **Unexpected tool denial.** With recording already enabled and two eligible commits, compare their `git:` references. If sandbox or approval differed, inspect policy for the attempted operation. Leave the restrictions in place.

For a useful [field report](https://github.com/Sabdikay/rigdiff/issues/new?template=agent-got-worse.yml), describe the symptom, whether a suggested check helped and one thing you still could not determine. Omit private paths, real prompts, setup contents, and raw output.
