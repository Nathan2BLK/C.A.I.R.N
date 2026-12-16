# Code signing policy

Cairn's Windows installer (`Cairn-setup-x64.exe` on the [releases page](https://github.com/Nathan2BLK/C.A.I.R.N/releases)) is built from this repository by GitHub Actions (workflow **Desktop app**, `.github/workflows/desktop.yml`) on GitHub-hosted runners, from a version tag on `main`.

Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org).

**Status**: the application to the SignPath Foundation programme is in progress. Releases up to v0.11.1 are not Authenticode-signed, so Windows SmartScreen may warn before the first run (*More info*, then *Run anyway*). Their updates are still signed with the app's own updater key (see below).

## What is signed

- The Windows installer, `Cairn_<version>_x64-setup.exe` (also published as `Cairn-setup-x64.exe`), built from this repository's source only.
- Nothing else is signed with this certificate: no third-party program, and no build from another repository. The installer contains the official Node.js runtime (pinned and hash-checked in `desktop/node-runtime.json`), which its maintainers sign themselves.

Each release is signed only after a person approves the signing request in SignPath. The workflow refuses to publish a release whose installer lost a signature it is expected to carry: signed self-updates always, and the Authenticode signature once signing is set up.

## Team and roles

| Role | Who |
|---|---|
| Authors (committers) | [Nathan2BLK](https://github.com/Nathan2BLK) |
| Reviewers | [Nathan2BLK](https://github.com/Nathan2BLK): every change reaches `main` through a pull request with green CI (repository ruleset: no direct push, no force push) |
| Approvers (each signing request) | [Nathan2BLK](https://github.com/Nathan2BLK) |

All team members use multi-factor authentication on GitHub and SignPath.

## Privacy

Cairn runs on your computer and keeps your data there. This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it.

The things Cairn does on the network are the ones you set up or ask for:

- **Update check** (desktop app): it reads `latest.json` from this repository's GitHub releases two minutes after start and every six hours. Turn it off with *Tell me about new versions* in the tray menu. GitHub's [privacy statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement) applies to those requests.
- **Git operations** you configure: fetching brains or packs you added, pushing a brain to the remote you chose.
- **The AI tools you use** (GitHub Copilot, Kiro, Claude Code...) talk to their own services under their own privacy policies; Cairn only writes their local configuration.

Cairn has no telemetry and no analytics.

## Updater signature

Independently of Authenticode, every installer the app downloads as an update carries a signature (`.sig`) made with the project's updater key; the app refuses an update whose signature does not match the public key built into it. The private key is held by the maintainer and the repository's GitHub secrets, never in the repository.

## Setting up signing (maintainers)

1. Apply at [signpath.org/apply](https://signpath.org/apply) (Build system: GitHub Actions).
2. Once accepted, in SignPath: link the predefined *GitHub.com* trusted build system to the project, install the SignPath GitHub App on this repository, create an artifact configuration that signs the `*-setup.exe` inside the uploaded artifact, a release signing policy with manual approval, and an API token for a submitter.
3. In the repository settings: variables `SIGNPATH_ORGANIZATION_ID`, `SIGNPATH_PROJECT_SLUG`, `SIGNPATH_SIGNING_POLICY_SLUG`, secret `SIGNPATH_API_TOKEN` in the environment **release** (only the SignPath step of the tag-only `sign` job reads it). Version tags then send the installer to SignPath and wait for the approval before publishing.
4. After the first signed release, set the variable `CAIRN_REQUIRE_AUTHENTICODE` to `true`: a release whose installer is not validly signed then fails instead of shipping unsigned.
