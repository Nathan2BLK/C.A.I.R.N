# Contributing to Cairn

Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md). Bugs, ideas and accessibility barriers start as an issue (the forms ask for what is needed); a security problem goes through the private form described in [SECURITY.md](SECURITY.md). What Cairn commits to for accessibility is in [ACCESSIBILITY.md](ACCESSIBILITY.md).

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
- CI must be green before merging (see [CI and local gate](#ci-and-local-gate)).
- Behavior changes need a test. Add a file in `changelog.d/` (see its [README](changelog.d/README.md)), so pull requests never conflict on `CHANGELOG.md`: one line per change someone will notice, written for them (a bold lead sentence, then the details). These lines become the app's *What's new* page, its update window and the GitHub release, so the notes stay current as pull requests merge. The `changelog` CI job fails a pull request that changes what Cairn ships (`cli/`, `core/`, `hub/`, `packs/`, `desktop/`…) without a new line; label it `no changelog` when no one will notice the change.
- Changes to the protected core (the paths in `.github/CODEOWNERS`) should be reviewed by a code owner. GitHub does not enforce that review today.

Before you ask for a review, check:

- [ ] Tests pass (`npm test`), and `npm run lint`, `npm run docs:check` and `npm run security` are clean.
- [ ] The change follows the [Security standards](docs/SECURITY-STANDARDS.md). An exception is an entry with a reason in `test/fixtures/security-allowlist.json`, named in the PR description; a rule that is review only is answered in the description too.
- [ ] A change to an MCP tool's name, description or schema updates `test/fixtures/mcp-tools.snapshot.json` (`UPDATE_SNAPSHOTS=1 node --test test/security-standards.test.mjs`) and says why.
- [ ] A new network call, port, process or file outside the vault is listed in [SECURITY.md](SECURITY.md) and the [Hub API](docs/hub/API.md).
- [ ] `changelog.d/` has a file with the lines of this change.

The pull request form (`.github/PULL_REQUEST_TEMPLATE.md`) repeats this list.

## Every feature ships its guardrail

Cairn must never drift from what we expect without someone noticing. So every feature comes with a deterministic check that fails, or reports, when the feature misbehaves:

- A test that pins the contract, not only the happy path (for example: every documented note type stays indexable at its documented place).
- No silent exclusion, fallback or skip: whatever the code leaves out (notes not indexed, files not rendered, checks not run) is listed in its output and in `--json`.
- Where a rule can be checked by a script, it is a script (`cairn lint`, `cairn check`, `cairn doctor`), not only a sentence in a prompt.
- A review (qa) asks "what tells us when this breaks?" and treats a missing answer as a finding.

## CI and local gate

The workflows run on GitHub-hosted runners of a free personal account, so minutes are limited and Windows minutes count double.

**CI** (`.github/workflows/ci.yml`):

- **`ubuntu / node 22`** and **`ubuntu / node 24`**, on every push to `main` and every pull request: the **Security gate** (`npm run security`: the secret scan, the [Security standards](docs/SECURITY-STANDARDS.md) checks, the workflow guards and the hub request guard), `cairn check --strict` (definition lint, budgets, render determinism), `npm run lint`, `npm test`, the hub stress test (`scripts/hub-stress.mjs --preset ci`, a gate here) and `npm run docs:check`.
- **`windows / node 24 (light)`**, on pull requests into `main` that are not drafts (and manual runs), after Ubuntu is green: `npm test`, then the stress test with `--report-only` (numbers in the job summary, not a gate). Keep a pull request in draft while iterating, and mark it ready for review when it is about to merge: Windows then runs once per push. A pull request opened directly as ready runs Windows at once; one that stays in draft never does, so run the workflow by hand if needed.

**Desktop app** (`.github/workflows/desktop.yml`), for changes to `desktop/`, the hub or the release scripts:

- **`desktop / rust checks`** on Ubuntu: `cargo fmt --check`, `clippy` with and without the updater, `cargo test`.
- **`desktop / windows installer`** on pull requests into `main` that are not drafts, manual runs and version tags: builds the installer, installs it silently, starts the app and checks its window. A same-repository pull request gets a test build (a pre-release `test-pr-N` that installed apps never propose).
- On a version tag, **`desktop / node tests (version tags)`** runs the Node gate first (ci.yml does not run on tags), and the release is published only once all its assets are up (see Versioning and releases).

**Claude Code plugin** (`.github/workflows/claude-code-plugin.yml`) validates the generated plugin with a pinned Claude Code version (`CLAUDE_CODE_VERSION`), on related pull requests, on `main` and once a week; the weekly run notes in its summary when a newer Claude Code is out. To bump, run it by hand with `version: latest`, then change the pin.

**Required checks.** The `main` ruleset requires a pull request and squash merges. It does not mark any of these jobs as required, so GitHub does not block a merge when they fail: check them before you merge. Recommended required checks for the maintainers: `ubuntu / node 22`, `ubuntu / node 24`, `windows / node 24 (light)` and `desktop / rust checks`.

`docs:check` is offline and needs no install: it fails when a generated documentation page is stale (fix: `npm run docs:gen`), when a Markdown file under `docs/` is neither published nor excluded in `scripts/gen-docs.mjs`, or when an internal link or anchor of the site sources is broken. It does not check the built site: `docs-site/dist` is rebuilt at release.

The same gate as Ubuntu (without the stress test) runs locally before every push once the hook is enabled for a clone:

```
git config core.hooksPath .githooks
```

### Organisation terms (leak guard)

The leak guard keeps organisation-specific words out of the public files (see [Leak guard](docs/SPEC.md#leak-guard)). Besides the terms of the organisation packs, it reads a list that is never stored in the repository:

- `CAIRN_LEAK_TERMS`: terms separated by commas or new lines (case is ignored; at least 3 characters each).
- `CAIRN_LEAK_TERMS_FILE`: the path of a file with one term per line (`#` starts a comment).

`cairn lint --leak-guard`, `cairn security scan`, `npm test` (the blocking leak guard test) and `node scripts/public-cut.mjs --check` use them when they are set. Findings name a term only by its number (`CAIRN_LEAK_TERMS #2`) and mask it in excerpts, so a CI log never shows it.

For the maintainer, once per repository: **Settings > Secrets and variables > Actions > New repository secret**, name `CAIRN_LEAK_TERMS`, value the comma-separated list. `ci.yml` passes it to the secret scan and to `npm test`. Forks and pull requests from forks get an empty value, so their runs check the organisation packs' terms only. Locally, export the variable in your shell or point `CAIRN_LEAK_TERMS_FILE` at a file outside the clone. Never write a term in a file of the repository, a test or a commit message: tests build their fake terms at run time.

## One release, one theme: feature switches

`main` stays releasable, and a release presents one theme. A finished feature that belongs to a later release merges switched off:

- Add it to `core/features.mjs` with its `target` version (a minor or major: a patch never adds a feature). Guard every way in with `featureOn('<name>')` (CLI), `requireFeature('<name>')` (hub routes and actions) and `useFeature('<name>')` (hub screens, tabs, palette). Its docs sections open with the *Early feature* note.
- Its `changelog.d/` file starts with `## [Upcoming <target>]`: they join the notes of the release that turns it on.
- Tests of the feature set `process.env.CAIRN_FEATURES = 'all'` (or pass `env`), and CI runs the fast suite a second time with every switch on.
- The release that reaches the target **deletes the entry and its guards**: from that version the feature is part of Cairn for good, with no switch to turn it off. It also moves the `Upcoming` lines into `Unreleased`, removes the *Early feature* notes from the docs and writes the story. `test/features.test.mjs` refuses an entry whose target is at or below the version in `package.json`.

Fixes for a released version: merge the fix on `main` first, then carry it to `release/<major>.<minor>` (created at that version's tag); the patch is tagged from that branch.

## Versioning and releases

[Semantic Versioning](https://semver.org). From 1.0, what is public (the configuration file, `--json` outputs, the hub API `cairn.hub/1`, the MCP tools, the pack manifest, the brain layout and the state files) follows [What Cairn 1.0 keeps stable](docs/STABILITY.md): a minor or patch release only adds, a breaking change needs a major, and something is deprecated for at least one minor release before a major removes it. Before 1.0, a minor bump could include breaking changes.

Release (direct commits on `main` are not allowed, so the release commit goes through a PR):

1. Once per clone, install the documentation build tool: `npm ci --prefix docs-site` (needs the npm registry; it stays in `docs-site/node_modules` and is never a Cairn runtime dependency). Without it the release stops before changing anything.
2. On a clean, up-to-date `main`: `npm run release -- <patch|minor|major|X.Y.Z|X.Y.Z-rc.N>`. It checks the release notes and that every shipped pack accepts the new version, runs tests, lint and the stress test, moves `Unreleased` to a dated version, bumps `package.json` and the desktop app, rebuilds the documentation site for that version (`npm run docs:build`, then `npm run docs:check:release`: dist built from the current sources and version, every built link and anchor resolves), commits `chore: release vX.Y.Z` with `docs-site/` and creates a local tag. `patch`, `minor` and `major` finish a pre-release (`1.0.0-rc.2` then `major` gives `1.0.0`).
3. Delete the local tag (`git tag -d vX.Y.Z`), move the commit to a `release/X.Y.Z` branch, reset `main` to `origin/main`, push the branch and open a PR.
4. After the squash-merge, tag the merged commit on `main` with `vX.Y.Z` and push the tag. The **Desktop app** workflow runs the Node tests, builds and checks the installer, creates the GitHub release as a draft, uploads the installer, its `.sha256` and `.sig`, `latest.json` and `Cairn-setup-x64.exe`, checks they are all there, and only then publishes the release and marks it latest. A failure leaves at most a draft: re-run the job.

**Pre-releases** (`npm run release -- 1.0.0-rc.1`): the changelog gets `## [1.0.0-rc.1] - <date> (pre-release)` and keeps the notes in `Unreleased` for the final release. The tag `v1.0.0-rc.1` is published as a GitHub pre-release, never marked latest and without `latest.json`, so installed apps are never offered it; testers install it by hand.

Release notes: updates are proposed, never imposed. The desktop app shows each version's notes and people decide from them, and they can stay on or go back to any older version. So the `Unreleased` section must have, besides `Added`/`Changed`/`Fixed`:
- `### Why update`: what this version brings to the person using it, in a few plain lines.
- `### Compatibility`: what it means for their brains, packs and settings (kept as they are, migrated, or what to check), and whether going back to the previous version is safe.

`npm run release` refuses without them; `node scripts/release-notes.mjs X.Y.Z` prints the notes as the app and the release page show them.

**Release story** (the showcase): the app's *What's new* page and the GitHub release open with the few features worth trying, not with the list of lines. Each version's story is `hub/ui/releases/<version>.json`; the next one is `hub/ui/releases/next.json`, which `npm run release` turns into the version's own (a pre-release copies it, the final release takes it). A story has a `headline`, a one-sentence `summary` and 1 to 6 `highlights`, each with a `title` and a `pitch` written for the person using Cairn, and what makes it tangible: a picture (`image.name`, `image.alt`, and `image.shot.route`, the hub screen it shows), up to three `figures` (`{value, label}`), a `chart` (`{label, items: [{label, value}]}`), a `try` button (`{label, href}`, a hub address that opens the feature) and a `docs` link. Draw the pictures from sample data with `node scripts/release-art.mjs next` (both themes, `hub/ui/releases/img/next/`). Bug fixes and small changes stay in the changelog, folded under the story. **A final minor or major release refuses to start without a story**, and `test/whats-new.test.mjs` checks every story (fields, pictures, addresses). `node scripts/release-notes.mjs X.Y.Z --github` prints the GitHub release body as the workflow publishes it.
Schema and manifest formats carry their own version fields. Adding to a format is a minor bump with a note under Compatibility; a new schema number that older Cairn versions cannot read follows [What Cairn 1.0 keeps stable](docs/STABILITY.md) (read the previous number, migrate it, and a major release for a breaking change).

## Licence and sign-off

Cairn is licensed under the [Apache License 2.0](LICENSE). By contributing you agree that your contribution is licensed under the same terms, and you certify the [Developer Certificate of Origin 1.1](https://developercertificate.org): you wrote the change, or have the right to submit it under this licence. Sign off every commit:

```
git commit -s
```

which adds `Signed-off-by: Your Name <you@example.com>` to the message. Pull requests with unsigned commits are not merged. Do not contribute code or text that belongs to an employer or a client unless you have their permission, and never organisation-specific content: it belongs in that organisation's own pack repository.
