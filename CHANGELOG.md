# Changelog

Format: [Keep a Changelog](https://keepachangelog.com). Versioning: [SemVer](https://semver.org).

## [Unreleased]

## [0.5.0] - 2026-12-07

### Removed
- The duplicate `cairn` skill in the team pack (it described the old CLI); the `brain-skill` pack provides the `cairn` skill.

### Added
- Drift detection: `cairn doctor` (and `doctor --json`) reports installed files that were modified or removed since install as a warning; `install --dry-run` notes files modified since install.
- `cairn lint definitions` (also `cairn lint`): deterministic checks of shipped agents, skills, instructions and pack manifests, with `--strict`, `--json` and `--rendered`. See `docs/DEFINITION-LINT.md`.
- `cairn lint --strict` now runs in the pre-push hook and CI, so definitions that warn block the push.
- `coach` agent in the team pack: proposes evidence-based improvements to agent, skill and instruction definitions and waits for confirmation before editing.
- Team pack workflow skills `session-start`, `session-close`, `feature` and `review`, rendered for Copilot and Kiro like the `cairn` skill.

### Changed
- Team contracts for planner, developer, qa, committer, docs-keeper and brain-keeper are rewritten as compact, provider-neutral contracts (When to use, Workflow, Rules, Output format). Merged roles became modes: developer gains isolated worktree, cleanup and diagram modes; planner gains discovery mode; qa gains evaluation mode. brain-keeper now uses the Cairn brain tools instead of a CLI.
- Skills with the same name from several enabled packs install once: precedence is `brain-skill`, then `team`, then `example-org`. With `example-org` enabled, its `session-start`, `session-close`, `feature` and `review` copies are skipped in favor of the team versions.
- Skill files are rendered with LF line endings, so the managed marker is also inserted on Windows checkouts.

## [0.4.2] - 2026-12-07

### Added
- How-to pages per tool in `docs/howto` (Copilot desktop, VS Code, Kiro).

### Fixed
- MCP tools that return a list (`brain_search`) now send `structuredContent` as `{ results: [...] }`; strict clients such as Kiro rejected a bare array ("expected record, received array").

### Added
- Kiro: an installed `cairn-coordinator` custom agent (`~/.kiro/agents`) so the team lead can be picked in the Kiro chat; before, only steering files were written and the picker showed built-in agents only.

## [0.4.1] - 2026-12-04

### Changed
- The `coordinator` contract now carries the essential rules of the former team lead: team roster, mode routing, dispatch rules, guardrails and report format.

### Fixed
- `restricted` notes now get `privacy: orange` (was `red`) on migrate and write, so the owner's agent can read them through MCP. Only `confidential` maps to `red`. Before, every migrated note was hidden from MCP and `brain_search` returned almost nothing.
- Agents that use the brain (`coordinator`, `brain-keeper`) now list `cairn/*` in `tools:`; VS Code treats the list as an allowlist, so the MCP tools were unavailable in chat.
- The brain skill is named `cairn`, matching its folder (it failed to open as `brain`).
- The VS Code adapter no longer writes agents, instructions or `mcp.json` (VS Code reads `~/.copilot`); install removes the entries older versions wrote.

### Documentation
- `docs/PROVIDER-NOTES.md`: observed behaviour per tool.

## [0.4.0] - 2026-12-04

### Added
- `cairn brain ingest` list, plan, show, done and status workflows for configuration-driven Confluence and Jira connectors, with v1-compatible caches and v2 source pointers.
- `cairn brain eval` for repeatable retrieval query sets with recall@k, MRR, misses, latency percentiles, and an optional minimum recall gate.
- Git-clone `cairn update` checks and fast-forward apply flow, including ahead/behind status and changelog entries between releases.
- `scripts/release.mjs` and `npm run release -- <patch|minor>` for gated local versioning, changelog movement, commit, and tag creation.
- User guide, architecture, troubleshooting, and Kiro pilot onboarding documentation.

- `cairn security scan`, Node patched-version floor, `SECURITY.md`, `docs/THREAT-MODEL.md`, and `docs/PACK-EXAMPLE-ORG.md`.
- Opt-in Example Org pack (14 agents, 15 skills).

### Fixed
- Skill files with CRLF line endings (Windows checkouts) lost their managed marker, so disabling a pack left them behind.

### Changed
- `cairn --version` now reads its version directly from `package.json`.

## [0.3.0] - 2026-12-03

### Added
- Pod bridge v0: `cairn brain share propose|apply`, `cairn brain brains list|add|remove`, `cairn brain search --brain <id>`. Nothing is shared without explicit approval, every write is logged in `_brain/share-log.jsonl`.
- VS Code adapter (agent mode): user-level agents, instructions and MCP server.
- `cairn hook` accepts agent session hooks.
- `docs/GETTING-STARTED.md`.

### Security
- Sharing writes need a registered brain with write access; symlink/junction escapes are refused; a failing git check blocks apply.
- `visibility: personal` is the migration default on every note, so it is not a gate; classification and privacy are.

## [0.2.0] - 2026-12-03

### Security
- MCP hides `privacy: red` and `visibility: personal` notes. Restricted notes stay readable over MCP (local owner's agent; accepted decision).
- Export gate also checks privacy and shares the secret detector.
- Install never overwrites unowned files without `--force`.

### Added
- Deterministic Copilot and Kiro adapters rendered from the neutral team agent pack.
- Local Copilot and Kiro usage collection with deduplicated JSONL ledger and day, model, or tool reports.
- Brain core: front-matter parser, UUIDv7 ids, vault config, v2 note schema, `cairn brain info` and `cairn brain lint`.
- OKF and Cairn brain adapters with gated export, read-only-first import, and per-brain `llms.txt` catalogs.
- Git conventions (`CONTRIBUTING.md`).
- User-level install previews, marked-block rendering, byte-exact rollback, private git backup, offline update checks, and extended `doctor` health checks.

### Fixed
- Brain migration now uses vault identity and real source URLs for `origin`, correctly classifies explicit Confluence and Jira sources, and reports raw-layer files separately from untyped wiki notes.
- Brain lint now skips raw-layer files by default (use `--include-raw` to inspect them), while migration summaries report raw-layer skip counts.

### Compatibility
- The legacy vault-local v1 `brain` CLI is incompatible with v2 vaults; use the Cairn CLI (`cairn brain ...`) after migration.

## [0.1.0] - 2026-12-02

### Added
- Repository scaffold, `cairn doctor`, CI.
