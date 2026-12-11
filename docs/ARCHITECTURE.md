# Cairn architecture

Cairn keeps the vault and its rules provider-neutral, then projects a thin integration into each agent host.

## Layers

- **`core/`** implements brain parsing, validation, retrieval, writes, packs, config, installation, updates, usage, and security gates. It does not generate provider configuration.
- **`adapters/`** renders the neutral packs into Copilot, VS Code, and Kiro user-level files.
- **`packs/`** contains the team agent definitions, shared instructions, and brain skill.
  - The team is shipped as three packs. `core` (always on) holds the coordinator, `brain-keeper`, `researcher` and `coach`, the base instructions and the skills `session-start`, `session-close` and `audit`. `dev` (on by default) adds `planner`, `developer`, `qa`, `committer` and `docs-keeper` with the skills `feature`, `review`, `hygiene` and `infer-check`; merged roles live in modes: developer (isolated worktree, report-first cleanup, diagrams), planner (discovery) and qa (evaluation). `creative` (opt-in) adds `presenter` and `brand-pack-builder`.
  - The coordinator's modes are pack data too (`contributes.modes`): `core` ships ANSWER and ANALYSIS, `dev` ships DOCS_ONLY, IMPLEMENT, VALIDATE and RELEASE, `creative` ships PRESENT. A profile without `dev` carries no development agent, mode or rule ([SPEC.md](SPEC.md)).
  - Skill names are unique per install. When enabled packs ship the same skill name, the first pack in layer order (core, then organisation, then community packs, then by pack id) wins and later copies are skipped with a warning (`core/packs.mjs`, `adapters/skills.mjs`). A pack that cannot load is skipped with a finding and the others render.
- **`brain-adapters/`** translates Cairn notes to or from supported brain formats such as Cairn and OKF. The permissive end of the same axis is a **foreign brain** (`core/brain/foreign.mjs`): a registered brain in a format Cairn does not know, read as it is (no translation, read-only, best-effort parsing, no index, privacy failing closed) and flagged as not Cairn-native wherever it shows. An adapter is the full-support path for a known format; the foreign mode keeps an unknown one usable until one exists.
- **`cli/`** owns argument parsing and human or JSON output. `brain` and `cairn` are the two entry points.
- **MCP (`core/mcp/`)** exposes a deliberately small set of read and guarded-write brain tools over stdio JSON-RPC.

## Data flow

```mermaid
flowchart LR
  P[packs/] --> A[adapters/]
  C[core install + config] --> A
  A --> U[User tool configuration]
  U --> H[Copilot / VS Code / Kiro]
  H --> M[MCP server]
  CLI[CLI commands] --> C
  M --> B[core brain]
  CLI --> B
  B --> V[Markdown vault]
  V --> BA[brain-adapters]
  BA --> X[Other brain formats]
```

Agent hosts start `cairn mcp serve` (the VS Code adapter points directly at the clone's `cli/bin/cairn.mjs`). The MCP server resolves the vault, applies eligibility and privacy filters, and calls the same brain core used by the CLI. CLI `brain ingest` and `brain share` add controlled external or cross-vault flows; neither is exposed as an MCP tool.

## Files and state

| Area | Written files |
|---|---|
| Brain vault | Markdown notes plus `_brain/config.json`, indexes/cache, ingest state, proposals, and `share-log.jsonl` as commands require. |
| Cairn user home | `~/.cairn/config.json`, rendered adapter files, install manifest, backups, and optional local usage ledger. |
| Copilot | `~/.copilot/agents`, skills, instructions, and MCP configuration. |
| VS Code | Nothing of its own. Classic chat and the Agents window both read `~/.copilot` (agents, skills, `mcp-config.json`). Older versions also wrote `Code/User/mcp.json`; install now removes that entry. |
| Kiro | `~/.kiro/steering`, skills, MCP settings, and session-hook configuration. |
| Install rollback | Timestamped backup directories under `~/.cairn/backups`; rollback restores exact prior bytes and removes newly created files. |

`cairn install --dry-run` computes changes without writing them. `--apply` plans, backs up every change, then replaces files. Marked blocks and MCP entries preserve unrelated user content. Cairn-marked files are updated idempotently; unowned file conflicts require `--force`.
