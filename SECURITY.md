# Security

rigdiff is an early prototype. Fixes target the current `main` branch. Older commits have no separate maintenance schedule.

## Report privately

Check [GitHub private vulnerability reporting](https://github.com/Sabdikay/rigdiff/security/advisories/new). If GitHub offers **Report a vulnerability**, submit there. If unavailable, open an issue titled **Request a private security contact** with only a request for a private channel. Wait for the maintainer to establish one before sharing details.

Include the affected commit, OS, Node and Git versions, impact, and a minimal reproduction in a disposable repository using invented data. Never attach credentials, real transcripts, ledgers, configuration files or private paths. Keep exploit details out of public issues, comments and pull requests.

## What to report

- Unexpected recording outside the selected repository.
- Reading unintended files, leaking sensitive data or modifying unrelated hooks.
- Executing untrusted data from a repository, configuration or transcript.

For ordinary compatibility issues, use the [bug form](https://github.com/Sabdikay/rigdiff/issues/new?template=bug_report.yml). See [Privacy](docs/PRIVACY.md) for what the CLI reads and stores.
