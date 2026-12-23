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

## Concurrent writes

The CLI, the MCP server and the hub are separate processes that write the same files. Every write of shared state goes through `core/fs/atomic.mjs`:

| What | How it is written |
|---|---|
| `~/.cairn/config.json` (`cairn config set`, `brain use`, `pack enable`, `team model`, presets, the hub's Setup and actions, proposals, `backup init`) | Under `config.json.lock`, read then rewritten through a temporary file renamed over the old one. |
| Brains registry `_brain/brains.json` (`brain add`/`remove`, `brain card sync`, hub Brains) | Under `brains.json.lock`, same atomic rewrite. |
| Notes, `log.md` and the journal of a brain (`brain new`/`set`/`append`/`link`/`log`, MCP writes, hub) | Under `_brain/cache/writes.lock` (git-ignored), one brain at a time; each file staged and renamed. |
| Hub settings, usage ledger rewrite and dedupe-append | Under their own lock file, atomic rewrite. |
| `_brain/card.json`, other JSON state (service state, audit, quota, proposals, pack updates) | Temporary file and rename (one writer each). |
| JSONL logs (`retrieval-usage.jsonl`, `share-log.jsonl`) | One `appendFileSync` of one line under 4 KB: a single append-mode write, not interleaved on local disks (NTFS included). |

Two computers cannot share a lock: they meet in git. When a pull or a push finds new commits on both sides, `core/brain/merge-brain.mjs` compares the last common version with both, merges each file both changed (`merge-note.mjs`, `merge-json.mjs`, `merge-text.mjs`), writes the merge commit in git's object store, then fast-forwards the brain folder to it under the brain's write lock. No git merge driver is registered (`core/security/git.mjs` refuses a repository that names one), no conflict marker is ever written, and a failure before the last step leaves the folder untouched. `test/collab-*.test.mjs` replays teams on real repositories, including five people pushing at the same moment, and random edits.

A lock file holds its owner's pid, host and a token. A lock whose process is gone (same machine), or older than 5 minutes, is stale and taken over; a writer that waits more than 30 s stops with the lock's path and owner. On Windows, a rename over a file another process has open (a reader, the antivirus, the search indexer) fails for a moment with `EPERM`/`EBUSY`: it is retried for up to 2 s. `test/concurrency.test.mjs` runs CLI processes in parallel on the same config, registry and brain and checks that no change is lost and no file is torn.
