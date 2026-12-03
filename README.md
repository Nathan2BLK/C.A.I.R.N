# Cairn

**C.A.I.R.N**: Cross-provider AI Infrastructure, Rules and Notes.

Cairn is a portable, provider- and IDE-neutral agent harness.
It keeps work-repository footprints at zero.
It pairs the harness with a local Markdown knowledge brain.
Thin adapters project the neutral core into Copilot, Kiro, and future tools.
One dependency-free Node CLI installs and operates the system at user level.

## Run

```powershell
node cli/bin/cairn.mjs help
node cli/bin/cairn.mjs doctor
node cli/bin/cairn.mjs doctor --json
node --test
```

The detailed [design lives in the author's vault](../brain/Workstreams/Portable%20harness%20and%20team%20brain/).
License: undecided; no license file is included yet.

## Start here
See [docs/GETTING-STARTED.md](docs/GETTING-STARTED.md) for install, per-tool checks (Copilot, VS Code, Kiro, Obsidian) and sharing. Sharing is gated: `cairn brain share propose` then `apply --approve`; `visibility: personal` is a migration default, not a gate.
