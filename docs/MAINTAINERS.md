# Maintaining rigdiff

## Protect the default branch

These are repository settings. Committing a workflow alone cannot enforce them.

1. Run [CI](../.github/workflows/ci.yml) and confirm all four jobs pass. In **Settings → Rules → Rulesets**, create an active branch ruleset targeting the default branch.
2. Restrict deletions, block force pushes, require a pull request, require conversation resolution and require up-to-date branches. Keep bypass access empty. A solo maintainer can require PRs with zero approvals. Set one required approval and dismiss stale reviews once a second trusted reviewer is available.
3. Require the following check names. Match the names against the completed GitHub Actions run and select GitHub Actions as the source. Update the ruleset when changing the matrix.

   - `verify (ubuntu-latest, Node 22.18.0)`
   - `verify (ubuntu-latest, Node 24)`
   - `verify (macos-latest, Node 22.18.0)`
   - `verify (macos-latest, Node 24)`

4. Verify the rule applies to `main` and that a pending check blocks merging on a test PR. Keep the default Actions token read-only and review workflow changes before approving a fork run. Do not expose secrets or a privileged runner to PR code.
5. Enable private vulnerability reporting in the repository security settings and verify the link in [SECURITY.md](../SECURITY.md) as a contributor. Check that weekly [Dependabot](../.github/dependabot.yml) updates are active after the file reaches the default branch.

[GitHub ruleset reference](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets)

## Triage and review

| Signal | Recommended response |
| --- | --- |
| Sensitive information or unintended file access | Avoid quoting the report. Move discussion to a private channel, limit public exposure and follow [SECURITY.md](../SECURITY.md). |
| Incorrect attribution or destructive installation | Reproduce in a disposable repository. Prioritize a failing regression test and hold affected releases. |
| New compatibility report | Record OS, agent version and synthetic versus live evidence. Ask for the smallest invented fixture that reproduces it. |
| Contributor looking for work | Offer one unclaimed issue with a starting file, a clear boundary and a verification command. |
| Duplicate submission | Link the earlier work, explain the overlap and invite a missing test if one is needed. |

Use `good first issue` for small, independently testable changes and `help wanted` for tasks that need design discussion. Publish only as many mentored issues as you can review. Keep decisions, blockers and next steps on the related issue or PR.

Before merging, review the latest diff, verify all expected checks ran on the current revision, and inspect any changes to workflow permissions, hook ownership, stored fields or deletion behavior. Ask for evidence when a patch claims agent compatibility. A passing fixture establishes behavior for that input. Require a separate live check for a version-specific compatibility claim. Leave the merge decision to a maintainer.

For each release, try the demo from a clean checkout and test install, capture and uninstall in a disposable repo with existing hooks. Check for unexpected files and review the privacy documentation against the actual changes.
