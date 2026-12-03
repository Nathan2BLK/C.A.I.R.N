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

## Local gate (until CI runners are available)

GitHub-hosted runners are disabled for this repository, so CI cannot run yet. Enable the local pre-push gate once per clone:

```
git config core.hooksPath .githooks
```

It runs `npm run lint` and `npm test` before every push. The workflow in `.github/workflows/ci.yml` stays in place and will run once runners are allowed (for example after moving the repo to the company space). Until then, state the local test result in each PR description.

## Versioning and releases

[Semantic Versioning](https://semver.org). While below 1.0, a minor bump may include breaking changes.
Release: move `Unreleased` to a dated version in `CHANGELOG.md`, bump `package.json`, merge, then tag `vX.Y.Z` on `main`.
Schema and manifest formats carry their own version fields; changing them is a minor bump at least and needs a migration note.
