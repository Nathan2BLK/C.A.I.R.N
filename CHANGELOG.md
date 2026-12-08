# Changelog

Format: [Keep a Changelog](https://keepachangelog.com). Versioning: [SemVer](https://semver.org).

## [Unreleased]

## [0.7.0] - 2026-12-08

### Added
- Kiro transcript reader (`core/transcripts/kiro.mjs`): `cairn eval replay`, `cairn eval baseline` and `cairn audit` now read Kiro IDE sessions (`~/.kiro/sessions/<workspace>/<session>/messages.jsonl`, `CAIRN_KIRO_SESSIONS` or `--kiro-sessions` override) alongside Copilot. Kiro tool names map to the scenario names through one table (`fs_write` -> `create`, `str_replace` -> `edit`, `execute_pwsh` -> `powershell`, `invoke_sub_agent` -> `task:<agent>`, `load_resource skill::<name>` -> skill load, `tool_call` -> `<server>-<tool>`, ...); unmapped names are kept and counted by name. The report lists sessions without `messages.jsonl`, Kiro CLI sessions not read, malformed lines, repeated tool call ids and copied turns. Replay failures carry their `harness`; `--sessions` alone reads only that Copilot directory and reports Kiro as not read. Baseline matches Kiro ledger rows to Kiro transcripts; the cost check shows Kiro dispatch counts. Message text and argument values are never output. See `docs/REPLAY.md`.
- Audit: `unused` runs for Kiro (subjects end in `@kiro`), and a new `steering` (kiro) check warns `kiro-role-steering-always-loaded` when a `cairn-<role>.md` role file is included in a Kiro turn that started after the installed copy was written with `inclusion: manual`. See `docs/AUDIT.md`.

### Fixed
- `cairn brain migrate --apply` can run again when notes in the v1 format appear later: a completed rollback manifest is archived as `_brain/migration-2-<date>.json` (and reported) instead of blocking; an incomplete one still blocks.
- Replay no longer treats agent briefs (source `agent-<id>`) or host notifications as user turns, strips host-injected blocks before matching, and replays turns copied by forked or resumed sessions once (`duplicateTurns` reported). Baseline dispatches and repair loops skip copied turns too.
- Scenarios 01, 02, 06 and 09 match explicit intents only (French and English); patterns are ASCII with `\u` escapes (accented letters had been corrupted). A contract test pins both.

## [0.6.0] - 2026-12-07

### Added
- `cairn audit [--days N] [--json]`: deterministic, model-free audit of the install. Checks: budgets over or within 10% of a limit; installed agents never dispatched or selected and skills never loaded in Copilot transcripts; duplicate names, near-identical descriptions and repeated paragraphs across agents and skills (Jaccard >= 0.6); install drift; failing scenarios in the latest replay result (or a finding that replay was not run); top sessions by cost from the usage ledger with dispatch counts. Checks that cannot run (no transcripts, Kiro, no ledger, no install manifest) are reported as `not-run` with a reason. Findings carry stable ids and evidence (counts, names, file names, session ids; never message text); the last audit is saved to `~/.cairn/audit/latest.json`. See `docs/AUDIT.md`.
- `cairn propose new|list|show|accept|reject|revert`: evidence-backed proposals (`instruction-add`, `skill-add`, `note`) stored in `~/.cairn/proposals/`. Intake requires a finding id from the saved audit and runs the secret scan; a skill whose name a shipped pack uses is refused. Accept writes only to the personal pack `~/.cairn/packs/personal/` and records what it wrote; revert removes exactly that.
- Personal pack rendering: Copilot and Kiro append personal instructions after the core instructions under "Personal rules" and render personal skills after core skills (core wins; `cairn check` reports a `personal-skill-collision`). `cairn budget` and `cairn check` count the personal pack as an advisory pack addition.
- The coach contract drafts proposal files from `cairn audit --json` output for `cairn propose new`.
- `cairn eval replay`: zero-credit behavior evaluation over recorded Copilot sessions (`~/.copilot/session-state`). Scenarios in `evals/scenarios/*.json` select turns (user-message regex evaluated locally, selected agent, tools used) and assert with a small DSL (`no_tool`, `tool_before`, `tool_sequence`, `max_dispatches`, `skill_loaded`, `no_tool_after_user_match`, `tool_args_no_match` with Cairn secret patterns, `tool_args_match`, `no_repeat_tool_args`, `paths_match`, `user_asked`). Ships the 12 design scenarios (two manual). Reports pass, fail with session id and tool-name evidence, `no-evidence`, `manual` and `invalid` per scenario, plus malformed lines, skipped sessions and unsupported harnesses (Kiro, VS Code). Results go to `~/.cairn/evals/results/`; message text and argument values are never output or stored. `--strict` fails on any failing scenario. See `docs/REPLAY.md`.
- `cairn eval compare <old> <new>`: exits 1 when a scenario's pass rate drops, goes from pass to fail, or loses its results (promotion gate D63).
- `cairn eval baseline --before <from>..<to> --after <from>..<to>` (or `--split <date>`): deterministic before/after report for the P2 gate from the usage ledger and Copilot transcripts: sessions, credits per session per unit (never mixed; `nano_aiu` exact, others estimated), tokens, dispatches by agent, repair loops (developer after qa within one turn; cross-turn pairs counted apart), replay pass rate per scenario run on each window, and current always-loaded words. Gate verdicts: G1 credits per session -30% (`met`, `not met`, `insufficient data` below `--min-sessions`, default 5) and G2 replay pass rate not lower (regressions from `compareResults`). Cost is alert-only: exit 0 unless `--strict` and G2 is not met. Sessions without ledger rows, ledger rows without transcripts, sessions outside the windows and unsupported harnesses are counted and listed. See `docs/REPLAY.md`.
- `cairn budget`: always-loaded word totals per harness (Copilot, Kiro) for the enabled packs, with the instructions, coordinator and per-pack breakdown against the PH-10 budgets, measured on the rendered output. See `docs/CHECKS.md`.
- `cairn check`: one gate for definition lint, budgets and render determinism (the install is rendered twice and differing files are reported). Warnings by default, `--strict` fails; `--json` lists every measured artifact and compared file, and a harness that cannot render is a finding. The pre-push hook and CI run `cairn check --strict` instead of `cairn lint --strict`.

### Fixed
- Workstream hub notes (`Workstreams/<name>/<name>.md`, `type: workstream`) are indexed and searchable like ticket hubs; their working documents stay in the raw layer.
- `cairn brain index` lists every typed note it leaves out (raw layer), also as `skipped` in `--json`, so an exclusion rule can no longer hide knowledge silently. A contract test keeps every documented note type indexable at its documented location.

### Changed
- Kiro: role contracts `steering/cairn-<role>.md` are rendered with `inclusion: manual` (they were loaded every turn, about 3,250 extra words); the `cairn-coordinator` agent reads a role file when it dispatches. `cairn check` warns if a role file would load every turn again.
- `cairn check` in the pre-push hook and CI uses the default pack selection (temporary home), so a developer's own packs cannot block a push.
- The brain retrieval query set moved from `eval/queries.json` to `evals/brain/queries.json` (new default of `cairn brain eval --set`), so all evaluations live under `evals/`.
- Guardrail principle: CONTRIBUTING requires every feature to ship a deterministic check and to report what it skips; developer ships the guardrail, qa flags a missing one as blocking and reports unrun checks as blocked.
- CONTRIBUTING describes the real release flow (release commit through a `release/X.Y.Z` PR, tag after merge).
- The coordinator passes `cairn lint definitions` output to the coach, which cannot run commands.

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
