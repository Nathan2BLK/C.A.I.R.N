## What changes

<!-- What this pull request changes, for the person using Cairn. One topic per pull request. -->

## Why

<!-- The problem or the need. Link the issue if there is one: Fixes #123 -->

## How it was checked

<!-- Tests added or changed, commands run, screens looked at (dark and light, keyboard only for hub changes). -->

## Checklist

See [CONTRIBUTING.md](https://github.com/Nathan2BLK/C.A.I.R.N/blob/main/CONTRIBUTING.md) for the details of each line.

- [ ] Tests pass (`npm test`), and `npm run lint`, `npm run docs:check` and `npm run security` are clean.
- [ ] A behaviour change has a test, and the feature has its guardrail (a check that fails or reports when it misbehaves).
- [ ] `CHANGELOG.md` has a line under `Unreleased` (or under `Upcoming <target>` for a feature behind a switch), or the pull request has the `no changelog` label because no one will notice the change.
- [ ] The change follows the [Security standards](https://github.com/Nathan2BLK/C.A.I.R.N/blob/main/docs/SECURITY-STANDARDS.md); any exception is in `test/fixtures/security-allowlist.json` and named above.
- [ ] A change to an MCP tool's name, description or schema updates `test/fixtures/mcp-tools.snapshot.json` and says why.
- [ ] A new network call, port, process or file outside the vault is listed in `SECURITY.md` and the Hub API.
- [ ] A hub or app change keeps the [accessibility commitments](https://github.com/Nathan2BLK/C.A.I.R.N/blob/main/ACCESSIBILITY.md): keyboard only, both themes, reduced motion.
- [ ] Commits are signed off (`git commit -s`) and contain no secrets, personal vault content or organisation-specific content.
