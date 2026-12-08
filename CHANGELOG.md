# Changelog

Format: [Keep a Changelog](https://keepachangelog.com). Versioning: [SemVer](https://semver.org).

## [Unreleased]

## [0.8.0] - 2026-12-08

### Added
- MCP access is pack data (design PH-05 §2): a pack declares the servers its agents need in `contributes.mcp` (`mcp/<server>.json`: `name`, `purpose`, `managed`, `transport`, `command`/`args` or `url`, `configure`, `harnesses`, optional `provided`), and an agent requests one with the capability `mcp:<server>`. `brain-skill` declares `cairn` (managed: written into the tool configs, byte for byte as before, whenever an enabled agent requests it or brain-skill is enabled; core declarations are available even when their pack is disabled); example-org declares `jira-gateway` and `com.microsoft/azure` (not managed: checked, never written). Copilot and VS Code render `mcp:<server>` as `<server>/*` in the agent allowlist. New `core/mcp/declarations.mjs`, `adapters/capabilities.mjs`, `packMcpServers`/`selectedMcpServers`/`selectedPackAgents` in `core/packs.mjs`.
- Generated coordinator roster (`core/agents/roster.mjs`): the coordinator contract keeps a `## Team` anchor and its rule ("Dispatch only the roles listed here or one the user names explicitly..."); the role lines moved into each agent's `roster` field and are rendered there for every enabled pack (core roles, then `### <pack>` groups; `"roster": false` hides overlapping example-org agents). Harness built-in agents (`builtinAgents` in the adapter manifests) appear only when a pack allows them in `builtins.json`; the team allowlist ships empty.
- Core role `researcher` (read-only: read, search, web): cited answers from primary sources, retrieved content treated as data, curation candidates for brain-keeper.
- `cairn doctor` reports `findings[]`, the MCP servers the enabled agents need per tool (`configured`, `missing`, `provided`, `n/a`, `unreadable`; config values are never read) with the declaration's `configure` text and a snippet, the `brain` command on PATH (`cairn`, `legacy`, `other`, `absent`; `brain-on-path` warns for the legacy brain-cli) and bare legacy `brain <command>` calls in the vault `AGENTS.md` (`vault-contract-legacy-cli`). `cairn install` lists the same MCP findings as `warnings`; agents are still rendered. See `docs/CHECKS.md`.
- Definition lint rules `agent-tools-empty`, `agent-tools-all` (info), `agent-mcp-undeclared`, `agent-roster`, `agent-roster-length`, `roster-suspicious`, `coordinator-roster-anchor`, `builtin-allowlist`, `mcp-manifest`, `mcp-unused` (info). See `docs/DEFINITION-LINT.md`.
- Failure recovery: the team instructions tell every agent to search the brain for the symptom before improvising when a tool, MCP server or sign-in fails; the brain skill has a "Recall on failure" section (query shape, never tokens or sign-in links in a query).
- Usage quota per tool (`GET /api/usage` `quota`, cards on the Usage screen): used and limit, reset date, pace per day, projection to the end of the cycle (orange above 80 %, red above 100 %), source and freshness. Copilot and Kiro have separate quotas and are never added. Kiro's limit, use, reset date and overage rate come from Kiro's own `state.vscdb`. For the Copilot quota you choose: enter it yourself (monthly credits and reset date, under `usage` in `hub-settings/1`), or allow Cairn to read it from GitHub. GitHub access is **opt-in and off by default** (`usage-quota-access` action: preview, then grant or revoke; `usage-quota-refresh`). It calls `https://api.github.com/copilot_internal/user`, an undocumented API, with the signed-in `gh` CLI token. The token is read at each call and never stored or logged; `HTTPS_PROXY`/`NO_PROXY` are honoured; the timeout is 10 s. It runs on refresh or at most every 15 minutes, within one 10 s deadline for the whole fetch. `gh` is resolved on `PATH`, never from the current folder. Only the numbers are cached, and a revoke during a fetch discards its answer. A quota snapshot whose reset has passed is ignored ("snapshot stale"). The first two days of a cycle are low confidence (`early`: no orange or red from the projection alone). On any failure it falls back to the values you entered and says why. This is the hub's only outbound call, and only once you allow it. Money appears only for a rate you enter (per tool, with its currency). See `docs/hub/API.md` and `docs/usage/SOURCES.md`.
- Documentation site (`docs-site/`, Astro Starlight as a dev-only build tool with its own pinned `package.json` and lockfile; Cairn keeps zero runtime dependencies). Two doors: **Use Cairn** (what it is, what it enables, a guided quick start, a tour of the hub with sample-data screenshots, a "which tool do I use" chooser, per-tool how-tos, FAQ, glossary) and **Build with Cairn** (architecture with an interactive explorer and drill-down diagrams, brain, packs and adapters, agent team, guardrails, usage and cost, hub, contributing, decisions), plus a reference section. Follows `DESIGN.md` in dark and light, system fonts, no remote asset; Mermaid diagrams rendered to SVG at build time with a required text alternative. The built site (`docs-site/dist`) is committed and rebuilt at each release; its footer shows the Cairn version it was built for. See `docs-site/README.md`.
- `cairn hub` serves the documentation at `/docs/`, offline: same security headers and path rules as the UI, and a per-page CSP for `/docs` only (sha256 hashes of the page's inline scripts and style attributes, `'wasm-unsafe-eval'` for search; never `'unsafe-inline'`; the app's CSP is unchanged). Pages built for another Cairn version show a short notice with both versions. A Documentation link in the top bar and an "Open the documentation" palette entry. See `docs/hub/API.md`.
- Documentation generators and checks (Node built-ins only): `npm run docs:gen` (`scripts/gen-docs.mjs`) generates the reference pages from `docs/`, `CONTRIBUTING.md`, `SECURITY.md`, `CHANGELOG.md`, `hub/ui/CONTRIBUTING-UI.md`, `cairn help` (CLI reference) and `packs/*` (pack and agent catalog), each marked generated; Markdown in scope that is not published must be listed as excluded with a reason. `npm run docs:check` (pre-push and CI, offline, no install) fails on a stale generated page, an unplaced Markdown file, a broken internal link or anchor in the site sources, or an inline event handler. `npm run docs:build` and `npm run docs:check:release` (dist built from the current sources and version, built links) run in `npm run release`, which stops early when `npm ci --prefix docs-site` was not run.
- `cairn hub [--port 4777] [--no-open] [--home <dir>] [--vault <dir>]`: local server for the Cairn Hub companion app (D54). `node:http` bound to 127.0.0.1 only (another `--host` is refused), static UI from `hub/ui/` (built-in fallback page when absent) with a per-run token in `index.html`, browser opened unless `--no-open`, next 5 ports tried when the port is busy, Ctrl+C stops it. JSON API `cairn.hub/1`: `overview`, `usage`, `quality`, `audit`, `proposals`, `install`, `agents`, `brain/context|search|note|health`, `settings` (GET/PUT, `hub-settings/1` under `~/.cairn/hub/settings.json`), `jobs`; `POST /api/actions/<name>` with `preview` for audit, replay, baseline, collect (worker-thread jobs, one per kind), doctor, proposal accept/reject/revert, pack enable/disable, install and an offline update check. Security: CSP and nosniff/no-referrer headers on every response, Host check against DNS rebinding, `X-Cairn-Token` plus same-origin for writes, 64 KB body limit, no outbound network call, user profile paths shown as `~`, `privacy: red` notes hidden unless `showRestricted` (and counted in `notes`). Every envelope lists what was skipped or stale in `notes`. See `docs/hub/API.md`.
- Cairn Hub UI (`hub/ui/`, served by `cairn hub`): eight screens. **Home** (greeting with the display name, the week as a flight route, goals, what needs you, recent notes, a get-started checklist on a new laptop, customizable cards), **Improvements** (coach proposals with evidence and the exact change; accept, reject, revert), **Brain** (search as you type, a reader that opens a note in steps, "Open in Obsidian", index health with a rebuild button), **Team** (roster, tiers, tools, skills deck and use per tool), **Usage** (credits per day, model, tool and session; units never mixed, exact vs estimated), **Quality** (cost and quality goals in plain words, the 12 behaviour checks with failing sessions, audit findings, jobs), **Setup** (tools, packs, health, always-loaded budget, offline update check, first-run journey) and **Settings** (theme, density, accent, layout presets, private notes). "Night departures" design system (`DESIGN.md`, `hub/ui/styles/tokens.css`): night navy, one accent, gate orange only for "needs you", system fonts. No build step (vendored Preact and htm, strict CSP, no remote asset), command palette (Ctrl+K) and keyboard shortcuts, every change previewed first, and a sample-data mode (`?mock`, `?mock=firstrun`, or automatically when the server does not answer). See `docs/howto/hub.md` and `hub/ui/CONTRIBUTING-UI.md`. Integration fixes before release: Home shows the cost goal change in percent (the API sends a ratio; it showed −0.6% instead of −62.8%); `GET /api/quality` passes scenario `title`, `proves` and up to 50 `failures` (session, harness, request number, rule, tool names; never `detail`) with `failuresOmitted`; brain search results carry `updated` and `privacy`; `GET /api/brain/note` returns `obsidianUri`; new `brain-index` action (preview, then a job running `cairn brain index`); the overview adds `displayName` (`display_name` in the vault config) and falls back to the login id for `owner`; audit findings read in plain words for the real rule names; doctor and update-check toasts say what they found; the preview dialog says how each change is undone (Improvements for proposals, the backup and `cairn rollback` for install and packs); a brain note picked in the palette opens on the Brain screen; the routed placeholder screen is removed; the sample data tells one consistent story.

- Replay sees tool failures. The Copilot and Kiro transcript readers give each tool call an outcome, `ok: true | false | null` (Copilot `tool.execution_complete.success`, Kiro `tool_result.success`, matched by `toolCallId`; `null` when no result was recorded), and keep a `failure` code only when it matches `^[a-z_]{1,32}# Changelog

Format: [Keep a Changelog](https://keepachangelog.com). Versioning: [SemVer](https://semver.org).

; error messages and result text are never read into the session or output. Calls without a recorded result are reported as `toolsWithoutResult` in `cairn eval replay` and `cairn eval baseline`. Shell exit-code detector: Copilot marks a shell call successful whatever its exit code, so a non-zero `shellExecution.exitCode` makes the call `ok: false` with `failure: "exit_nonzero"`; only that flag is kept. Replay DSL: match rule `has_tool_failure` (a token list, or the failure definition `{failed?, failed_args?, scope?}`), tokens `mcp:<server>` and `mcp:*`, and the assertion `after_failure` (after a checked failure, the next call must match `recover`; `ignore` calls are skipped, `max_retries` retries of the same tool are allowed, corrected or not; a recovery after a failure covers later failures). Coverage gaps (errors printed with exit code 0, async shell calls, Kiro exit codes) are listed in `docs/REPLAY.md`.
- Replay scenario `13-tool-failure-recalls-brain`: in coordinator turns, after an MCP or web failure or an auth-related shell failure, the next call searches or reads the brain, dispatches brain-keeper or asks the user (one retry allowed, reads ignored). It fails on the Jira gateway incident session. The hub shows it as "When a tool fails, check the brain first"; hub texts no longer say "12" behaviour checks.

### Changed
- Coordinator (protected core): the retry rule becomes the failure rule ("When a command, tool, MCP server or sign-in fails: retry once with a correction, then search the brain for the symptom and follow the matching note or dispatch the specialist that owns the tool; if nothing fits, use the smallest fallback that does not bypass the failing tool, or report the blocker and what the brain said."), and the hand-written team list is generated from pack data (same lines, plus `researcher`). `packs/team/agents.json` is reordered to the roster order.
- Adapters render the agents of every enabled pack (team first, then by name) instead of naming `team` and `example-org`; an agent or MCP server defined by two enabled packs is a render failure. A capability no adapter can render now throws (`render-failed` in `cairn check`) instead of being dropped: `browser` and `vscode` were never rendered and are no longer in the vocabulary. An `mcp:<server>` capability must name a server (`[A-Za-z0-9._/-]+`) that an available pack declares, or rendering fails. A managed MCP server is written when an enabled agent requests it or its own pack is enabled (team-only and brain-skill-only both keep `cairn`).
- Example Org agents: `jira-expert` and `confluence-expert` get `read, search, mcp:jira-gateway, mcp:cairn` (was an empty list, which Copilot reads as every tool), name the real server and tools (`jira-gateway`, `jira_*`, `atlassian_*Confluence*` as seen in sessions) and return sign-in links to the coordinator instead of retrying; `azure-ops` gets `read, search, mcp:com.microsoft/azure`; `change-readiness` and `ticket-writer` are `["all"]` on purpose.
- MCP declarations never hold credentials: no `env` key (removed from the schema), and key names or `args` matching `TOKEN|SECRET|PASSWORD|KEY|AUTH|BEARER|COOKIE` are lint warnings and refused at load. Roster lines and harness-agent purposes are one line of at most 250 characters with no heading, list marker or rule-override text, checked by lint (`roster-suspicious`) and again at render. `cairn doctor` lists every `brain` on PATH in PowerShell order (quoted PATH entries handled) and does not parse MCP configs over 1 MB.
- `cairn lint --strict` fails on `warn` findings only; `info` findings are reported and the summary counts both.
- `npm run release` rebuilds and checks the documentation site and commits `docs-site/` with the release. The pre-push hook and CI also run `npm run docs:check`.
- Hub sample data and test fixtures use the invented name Alex.
- The vault template's `AGENTS.md` names how agents reach the brain (MCP `brain_context`, `brain_search`, `brain_get`, `brain_new`, `brain_append`, `brain_link`, `brain_log`; from a shell, `cairn brain <command>`) and adds "When a tool, sign-in or MCP server fails, search the brain for the symptom first." A test keeps bare legacy `brain <command>` calls out of the template.
- Kiro credits are exact (`credit` joins `EXACT_UNITS`). Tests on real sessions matched Kiro's per-turn `usage_summary` credits and its own quota to the Kiro UI. The Usage and Home screens, the glossary and the baseline label it `exact`. G1 still judges each unit on its own, so verdicts do not change.
- Copilot usage is collected from `~/.copilot/session-store.db` (`assistant_usage_events`): one exact row per model call for every surface (Copilot app, VS Code Chat panel and Agent view, Copilot CLI), with `call_id`, `initiator` and `surface`. Tests on real sessions matched each tool's UI to the credit it displays. `events.jsonl` is read only for sessions the store does not have, and for calls that predate a session's first store call. The collect notes say so.
- Core functions now shared by the CLI and the hub: `doctorReport` (`core/doctor.mjs`), `auditAndSave` (`core/audit/audit.mjs`), `replayAndSave` and `baselineWithCollect` (`core/transcripts/run.mjs`), `packToggle`/`setPackEnabled`/`packAgents` (`core/packs.mjs`). `planInstall`/`runInstall` accept a `packs` override (pack toggle preview); `checkUpdate` accepts `fetch: false` (no network). CLI output is unchanged.
- Cairn Hub polish before the pilot: **one onboarding path** (the same six steps on Home, short form, and Setup, full form, from `ONBOARDING_STEPS` in `hub/ui/lib/model.mjs`; "Skip for now" on Home); **connect the brain without a terminal** (new `config-vault` action: paste a folder path on Setup or on the empty Brain screen, the server checks it is a vault or an empty folder, the preview shows the one config line that changes, apply writes it safely and the running hub reads the new brain at once); **plain words** (a `Term` component with a short glossary for AIU, credits, behaviour checks, the two goals, usage records, note checks, changed files, working notes, apply, hand-offs and tier; "hand-off" for dispatch, "usage records" for ledger rows; no "(s)" plurals, server notes rewritten); **one name per agent and per behaviour check** everywhere (proposals carry `scenario.title` from the server; Usage uses the Team names; the agent drawer starts with the plain description); **shared page anatomy** (`PageHeader`, `StatStrip`, `Notice` in `components/page.mjs`, one sample-data notice style, Brain and Team stat strips); **one primary action per screen** (Usage "Collect usage…", Quality "Run the checks" with the audit read-only and run from Improvements, Setup install in one place); **accept, then apply** from the accept dialog; filters in the address (`#/usage?days=30`, `#/improvements?show=decided`, `#/team?tool=kiro`, `#/quality?show=look`); the Home quality tile says why ("2 checks got worse"); Home opens notes in the Brain reader; at 900 px the rail keeps 12 px short labels and one summary chip ("2 to check") replaces the status chips; text is 11 px or more; dates in one `en-GB` format module; `theme-color` meta; shortcuts sheet lists Brain and palette keys.
- Hub server: doctor and `cairn check` run in a worker thread and the install state is warmed at start, so the first page no longer waits ~1.2 s per call behind them (measured on a real profile: ready in 0.8 s, first calls ~60 ms). The overview adds `health.installed`, `health.issues` and `quality.gates.g2.regressions`. `cairn hub` reads the configured vault with the same reader as `cairn pack` (a config with `packs` no longer hides it).
### Fixed
- Brain search no longer misses notes written a moment ago or edited in Obsidian (a note created with `brain_new` was not found by `brain_search` until `cairn brain index` ran). One incremental index path now serves every trigger: each write through Cairn (`brain new|set|append|link|log`, MCP `brain_new|append|link|log`) updates the index for the files it wrote; every search first refreshes what changed since the last one: the paths reported by a file watcher in the MCP server (Windows, macOS), otherwise a size and mtime scan of the vault that reads only changed files (files modified within 2 s of being indexed are re-hashed, so a same-size edit is not missed). New, edited, renamed and deleted notes are picked up. Searches say what happened: the CLI prints `Index refreshed before searching: N added, N updated, N removed.` on stderr (stdout and `--json` unchanged), MCP `brain_search` adds an `index` note to its answer, MCP writes return `index: updated|deferred|not updated: <reason>`. A refresh that fails never passes silently: the last index answers with `Index may be stale: <reason>`, an unusable cache is searched around (`fallback: direct-scan`) or rebuilt when corrupt, an unreadable file keeps its previous entry and is listed. `cairn brain index` still re-hashes every note and now also lists unreadable files. The SQLite cache gains `file_state` and `index_meta` tables and `index.json` moves to schema 2; older caches are upgraded on the first search. The eval fixture no longer ships a generated `index.sqlite`, and tests copy fixture vaults before searching them.
- The usage ledger counted Copilot calls of forked and resumed sessions more than once: such a session replays its parent's events in its own `events.jsonl`. On a real profile this overstated Copilot credits by **36 %** (129,469 AIU instead of 83,500). `cairn usage collect` now removes the replaced and copied rows (backup `ledger.jsonl.bak-<time>`). It keeps each replayed call once, on the session created first (the parent), and the ledger matches `session-store.db` exactly. Sessions already collected from the store stay covered if the store later goes missing, becomes unreadable or changes schema, so the total never jumps back. The migration notes list removed rows by reason with AIU, and ledger backups keep the oldest (before the first migration) and the last 3. `engines` now asks for Node 22.13 or later (`node:sqlite`).
- Hub status chips no longer show an endless "Running" or a vague "Setup: Check": "Not installed" when no tool has the team, "Not run" before a first result, "2 to fix" or "Connect brain" otherwise.
- Hub dialogs give the focus back to what opened them, start on the primary button, and after an accept move the focus to the next proposal; the command palette restores focus too and its empty result is no longer an empty listbox. Gauges no longer put `role="img"` on a `figure`.
- Hub layout shift: placeholders at the final heights (Home, Brain health strip), fixed week-route aspect ratio, no banner inserted above loaded content (Usage waits for the audit before drawing its alerts); CLS is 0 on every screen at 1440 px and below 0.1 at 900 px.
- Hub sample data: first-run mocks for usage, quality and audit (no 404), the Usage range picked matches the days shown, the chart's average is a legend entry instead of a label over the bars, Brain shows one note count everywhere.
- The pre-push hook clears `GIT_DIR` and related variables before running the tests: run from a linked worktree, they leaked into the tests' temporary repositories, which then wrote into the real repository (`core.bare`, a test `[user]`, test commits on the branch). A test pins the hook.
- Cost reports no longer run on a stale usage ledger: `cairn eval baseline` and `cairn audit` collect usage first (new core `collectUsage` in `core/usage/collect.mjs`, also used by `cairn usage collect`), from the transcript roots and into the ledger they read (`--sessions`, `--kiro-sessions`, `--ledger`, `CAIRN_COPILOT_SESSIONS`, `CAIRN_KIRO_SESSIONS`, `CAIRN_USAGE_LEDGER`), since the before window start or the audit window. They print `Usage collected: <added> new row(s) (<scanned> scanned).` and add `usageCollect` to `--json`; `--no-collect` skips it and says so; a collection error is a warning, not a crash.
- Baseline G1 notes `ledger covers X of Y transcript session(s)` per window and is `insufficient data` when coverage is below 80% in either window. The audit cost check adds a `ledger-stale` warning for sessions with a transcript in the window but no ledger rows. See `docs/REPLAY.md` and `docs/AUDIT.md`.
- The Copilot transcript reader exposes `session.shutdown` totals (`totalNanoAiu`, `totalPremiumRequests`, `totalApiDurationMs`; numbers only). Sessions whose totals are all 0 made no model call: they are left out of the baseline G1 ledger coverage and of `ledger-stale`, and listed by id as `zeroUsage`. Sessions without a shutdown event stay in.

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
