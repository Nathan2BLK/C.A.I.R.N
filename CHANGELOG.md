# Changelog

Format: [Keep a Changelog](https://keepachangelog.com). Versioning: [SemVer](https://semver.org).

## [Unreleased]

## [0.2.0] - 2026-12-03

### Security
- MCP hides `privacy: red` and `visibility: personal` notes. Restricted notes stay readable over MCP (local owner's agent; accepted decision).
- Export gate also checks privacy and visibility and shares the secret detector.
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
