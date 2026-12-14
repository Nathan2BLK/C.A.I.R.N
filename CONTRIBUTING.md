# Contributing to Cairn

## Branches

- `main` is always releasable. No direct commits: every change goes through a pull request.
- Branch names: `feat/<topic>`, `fix/<topic>`, `chore/<topic>`, `docs/<topic>`. One topic per branch.
- Keep branches short-lived. Rebase on `main` before opening the PR.

## Commits

[Conventional Commits](https://www.conventionalcommits.org): `type(scope): summary`.
Types: `feat`, `fix`, `docs`, `test`, `refactor`, `chore`, `ci`. Mark breaking changes with `!` or a `BREAKING CHANGE:` footer.
Small commits, each one passing tests. Never commit secrets, generated files or personal vault content.

## Pull requests

- Squash-merge, so `main` stays one commit per change.
- CI (`npm test`, `npm run lint`) must be green.
- Behavior changes need a test. Update `CHANGELOG.md` under `Unreleased`.
- Changes to the protected core need a CODEOWNERS review (see `.github/CODEOWNERS`).

## Every feature ships its guardrail

Cairn must never drift from what we expect without someone noticing. So every feature comes with a deterministic check that fails, or reports, when the feature misbehaves:

- A test that pins the contract, not only the happy path (for example: every documented note type stays indexable at its documented place).
- No silent exclusion, fallback or skip: whatever the code leaves out (notes not indexed, files not rendered, checks not run) is listed in its output and in `--json`.
- Where a rule can be checked by a script, it is a script (`cairn lint`, `cairn check`, `cairn doctor`), not only a sentence in a prompt.
- A review (qa) asks "what tells us when this breaks?" and treats a missing answer as a finding.

## CI and local gate

CI (`.github/workflows/ci.yml`) runs on GitHub-hosted runners of a free personal account, so minutes are limited and Windows minutes count double:

- **Ubuntu, Node 22 and 24**, on every push to `main` and every pull request: the secret scan (`cairn security scan`), `cairn check --strict` (definition lint, budgets, render determinism), `npm run lint`, `npm test` and `npm run docs:check`.
- **Windows, Node 24, tests only**, on pull requests into `main` that are not drafts, after Ubuntu is green. Keep a pull request in draft while iterating, and mark it ready for review when it is about to merge: Windows then runs once per push.

`docs:check` is offline and needs no install: it fails when a generated documentation page is stale (fix: `npm run docs:gen`), when a Markdown file under `docs/` is neither published nor excluded in `scripts/gen-docs.mjs`, or when an internal link or anchor of the site sources is broken. It does not check the built site: `docs-site/dist` is rebuilt at release.

The same gate runs locally before every push once the hook is enabled for a clone:

```
git config core.hooksPath .githooks
```

## Versioning and releases

[Semantic Versioning](https://semver.org). While below 1.0, a minor bump may include breaking changes.
Release (direct commits on `main` are not allowed, so the release commit goes through a PR):

1. Once per clone, install the documentation build tool: `npm ci --prefix docs-site` (needs the npm registry; it stays in `docs-site/node_modules` and is never a Cairn runtime dependency). Without it the release stops before changing anything.
2. On a clean, up-to-date `main`: `npm run release -- patch|minor`. It runs tests and lint, moves `Unreleased` to a dated version, bumps `package.json`, rebuilds the documentation site for that version (`npm run docs:build`, then `npm run docs:check:release`: dist built from the current sources and version, every built link and anchor resolves), commits `chore: release vX.Y.Z` with `docs-site/` and creates a local tag.
3. Delete the local tag (`git tag -d vX.Y.Z`), move the commit to a `release/X.Y.Z` branch, reset `main` to `origin/main`, push the branch and open a PR.
4. After the squash-merge, tag the merged commit on `main` with `vX.Y.Z` and push the tag. The **Desktop app** workflow then publishes the Windows installer on the GitHub release.

Release notes: updates are proposed, never imposed. The desktop app shows each version's notes and people decide from them, and they can stay on or go back to any older version. So the `Unreleased` section must have, besides `Added`/`Changed`/`Fixed`:
- `### Why update`: what this version brings to the person using it, in a few plain lines.
- `### Compatibility`: what it means for their brains, packs and settings (kept as they are, migrated, or what to check), and whether going back to the previous version is safe.

`npm run release` refuses without them; `node scripts/release-notes.mjs X.Y.Z` prints the notes as the app and the release page show them.
Schema and manifest formats carry their own version fields; changing them is a minor bump at least and needs a migration note.

## Licence and sign-off

Cairn is licensed under the [Apache License 2.0](LICENSE). By contributing you agree that your contribution is licensed under the same terms, and you certify the [Developer Certificate of Origin 1.1](https://developercertificate.org): you wrote the change, or have the right to submit it under this licence. Sign off every commit:

```
git commit -s
```

which adds `Signed-off-by: Your Name <you@example.com>` to the message. Pull requests with unsigned commits are not merged. Do not contribute code or text that belongs to an employer or a client unless you have their permission, and never organisation-specific content: it belongs in that organisation's own pack repository.
