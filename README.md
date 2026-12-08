# Cairn

**C.A.I.R.N**: Cross-provider AI Infrastructure, Rules and Notes.

Cairn is a dependency-free Node CLI that installs a provider-neutral agent harness at user level and connects Copilot, VS Code agent mode, and Kiro to a local Markdown knowledge brain. It keeps work repositories free of Cairn files and makes installs reversible.

## Quick start

```powershell
node cli/bin/cairn.mjs doctor
node cli/bin/cairn.mjs install --dry-run
node cli/bin/cairn.mjs install --apply
```

Use `npm test` and `npm run lint` for the project checks.

## Cairn Hub

```powershell
cairn hub
```

(or `node cli/bin/cairn.mjs hub` without the launcher). Opens a local companion app in your browser: your week of AI work, the improvements waiting for you, your brain notes, the agent team, usage and the quality goals, and setup for Copilot, VS Code and Kiro. Every change shows a preview first. It runs on `127.0.0.1` only, makes no network call and needs no build. See [How to use the Cairn Hub](docs/howto/hub.md).

## Documentation

- [Getting started](docs/GETTING-STARTED.md)
- [User guide](docs/USER-GUIDE.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Troubleshooting](docs/TROUBLESHOOTING.md)
- [Provider notes](docs/PROVIDER-NOTES.md)
- How-to per tool: [Copilot desktop](docs/howto/copilot-desktop.md), [VS Code](docs/howto/vscode.md), [Kiro](docs/howto/kiro.md); [Cairn Hub](docs/howto/hub.md)
- [Kiro pilot onboarding](docs/ONBOARDING-PILOT.md)
- [Definition lint](docs/DEFINITION-LINT.md)
- [Checks and budgets](docs/CHECKS.md)
- [Transcript replay evaluation](docs/REPLAY.md)
- [Cairn Hub API](docs/hub/API.md) (`cairn hub`: local companion app on 127.0.0.1)
- [Contributing](CONTRIBUTING.md)
- [Changelog](CHANGELOG.md)

The detailed design lives in the author's vault. Licensed under the Apache License 2.0 (see LICENSE and NOTICE). See `SECURITY.md` and `docs/THREAT-MODEL.md`; the optional Example Org agents are in `docs/PACK-EXAMPLE-ORG.md`.
