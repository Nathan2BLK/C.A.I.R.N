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

## Documentation

- [Getting started](docs/GETTING-STARTED.md)
- [User guide](docs/USER-GUIDE.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Troubleshooting](docs/TROUBLESHOOTING.md)
- [Provider notes](docs/PROVIDER-NOTES.md)
- How-to per tool: [Copilot desktop](docs/howto/copilot-desktop.md), [VS Code](docs/howto/vscode.md), [Kiro](docs/howto/kiro.md)
- [Kiro pilot onboarding](docs/ONBOARDING-PILOT.md)
- [Definition lint](docs/DEFINITION-LINT.md)
- [Checks and budgets](docs/CHECKS.md)
- [Transcript replay evaluation](docs/REPLAY.md)
- [Contributing](CONTRIBUTING.md)
- [Changelog](CHANGELOG.md)

The detailed design lives in the author's vault. Licensed under the Apache License 2.0 (see LICENSE and NOTICE). See `SECURITY.md` and `docs/THREAT-MODEL.md`; the optional Example Org agents are in `docs/PACK-EXAMPLE-ORG.md`.
