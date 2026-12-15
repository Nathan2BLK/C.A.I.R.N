# Cairn

**C.A.I.R.N**: Cross-provider AI Infrastructure, Rules and Notes.

Cairn is a dependency-free Node CLI that installs a provider-neutral agent harness at user level and connects Copilot, VS Code agent mode, and Kiro to a local Markdown knowledge brain. It keeps work repositories free of Cairn files and makes installs reversible.

## Download

**Windows**: [download Cairn](https://github.com/Nathan2BLK/C.A.I.R.N/releases/latest/download/Cairn-setup-x64.exe) and run the installer. It installs for your user only (no admin rights), brings everything it needs (Cairn and its Node.js runtime) and tells you when a new version is out, with its release notes: you choose whether and when to install it, and every older version stays available. See [the desktop app](docs/howto/desktop.md) and the [code signing policy](docs/CODE-SIGNING.md) (free code signing provided by SignPath.io, certificate by SignPath Foundation; application in progress).

## Quick start (from a clone, any platform)

```powershell
node cli/bin/cairn.mjs setup
```

`setup` walks you through the first run in the terminal: it checks Node and which AI tools are on this computer, uses your configured brain or attaches an existing folder or creates one from a template, offers a preset, shows what the install would write for each tool found and applies it once you say yes, then runs `cairn verify` and tells you what to open next. `--dry-run` shows all of it and writes nothing; `--yes` takes the defaults without asking (a new brain goes in `Documents\cairn-brain`, or pass `--brain <folder>`). Run again, it says *already set up* for each step that is.

The same steps by hand:

```powershell
node cli/bin/cairn.mjs doctor
node cli/bin/cairn.mjs init --vault C:\path\brain --owner "Your Name" --git
node cli/bin/cairn.mjs config set vault C:\path\brain
node cli/bin/cairn.mjs install --dry-run
node cli/bin/cairn.mjs install --apply
```

Without a brain (`init`, then `config set vault` or `CAIRN_BRAIN`), the brain tools have nothing to read. See [Getting started](docs/GETTING-STARTED.md).

Use `npm test` and `npm run lint` for the project checks.

## The Cairn app

On Windows, [install the Cairn app](#download): Cairn in its own window, with a `cairn` command for your terminal. On macOS and Linux, or as a fallback, the same screens open in your browser from a clone:

```powershell
cairn hub
```

(or `node cli/bin/cairn.mjs hub` without the launcher). It shows your week of AI work, the improvements waiting for you, your brain notes, the agent team, usage and the quality goals, and setup for Copilot, VS Code, Kiro and Claude Code. Every change shows a preview first. It runs on `127.0.0.1` only, makes no network call and needs no build. See [How to use Cairn](docs/howto/hub.md).

## Documentation

- [Getting started](docs/GETTING-STARTED.md)
- [User guide](docs/USER-GUIDE.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Troubleshooting](docs/TROUBLESHOOTING.md)
- [Provider notes](docs/PROVIDER-NOTES.md)
- How-to per tool: [Copilot desktop](docs/howto/copilot-desktop.md), [VS Code](docs/howto/vscode.md), [Kiro](docs/howto/kiro.md), [Claude Code](docs/howto/claude-code.md); [Cairn (the app and `cairn hub`)](docs/howto/hub.md), [desktop app](docs/howto/desktop.md)
- [Kiro pilot onboarding](docs/ONBOARDING-PILOT.md)
- [Definition lint](docs/DEFINITION-LINT.md)
- [Checks and budgets](docs/CHECKS.md)
- [Transcript replay evaluation](docs/REPLAY.md)
- [Cairn API](docs/hub/API.md) (the local API behind the app and `cairn hub`, on 127.0.0.1)
- [Contributing](CONTRIBUTING.md)
- [Cairn deck branding and Slidev theme](docs/PACK-CAIRN-DECK.md)
- [Changelog](CHANGELOG.md)

## License

Copyright 2026 Nathan Deblecker. Licensed under the [Apache License 2.0](LICENSE); see [NOTICE](NOTICE). Contributions are accepted under the same licence with a Developer Certificate of Origin sign-off (see [Contributing](CONTRIBUTING.md#licence-and-sign-off)). Security reports: [SECURITY.md](SECURITY.md); threat model: [docs/THREAT-MODEL.md](docs/THREAT-MODEL.md).

## History of this repository

Cairn was first developed in a private repository, since deleted; this repository is now the only one. Its history up to the first public release was rebuilt from that repository: one commit per released version (tagged `v0.1.0` to `v0.9.0`), made from a cleaned snapshot of that version and dated with the release date of the changelog. Organisation-specific packs were removed from every snapshot and live in their own repositories. Everything after the first public release is ordinary history.
