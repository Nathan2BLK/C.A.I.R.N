# Product

<!-- impeccable:product-schema 1 -->

> Written without a live interview (no answer channel in the design session of 2026-12-08). Facts come from the repository docs and the hub requirements (PH-13 §6, PH-16, R18, R21). Every point the documents do not state outright is marked **Assumption** and is listed for Nathan to confirm.

## Platform

web

A localhost web app served by `cairn hub` on `127.0.0.1`, opened in a desktop browser (Edge or Chrome on a Windows laptop). **Assumption:** no phone or tablet use; the narrowest supported window is 900 px.

## Users

- **Nathan (owner, power user).** Engineer who built Cairn. Uses the CLI daily and wants one calm place to see the whole system: brain, agent team, usage, quality gates, proposals. Opens the hub in the morning and between tasks.
- **Pilot colleagues (for example a Kiro user).** Engineers who use Copilot or Kiro with the Cairn team installed but will mostly **not** use the CLI. For them the hub is the front door: they install, check health, read what changed, accept or reject improvements and find knowledge without typing commands.
- **Assumption:** pilot users read English comfortably; Nathan sometimes writes in French. UI copy is English for now.
- **Assumption:** pilot users know Copilot or Kiro, not Cairn's vocabulary (packs, drift, replay, nano AIU). The hub explains these words where they appear.

## Product Purpose

Cairn (Cross-provider AI Infrastructure, Rules and Notes) is a dependency-free Node CLI that installs a provider-neutral agent team (coordinator, planner, developer, qa, committer, docs-keeper, brain-keeper, coach) at user level for Copilot, VS Code agent mode and Kiro, connects them to a local Markdown knowledge brain (an Obsidian vault), and guards the whole with deterministic checks: definition lint, context budgets, transcript replay evaluations, audit and reviewed proposals, a usage ledger.

The hub is the visual companion: it shows the state of all of this and lets a person act on it (with a preview first) without the CLI. Success: a pilot user can open the hub, understand in under a minute whether their setup is healthy, what it cost this week, whether quality held, and what needs them, then act on it safely.

## Positioning

Cairn measures and improves itself without spending credits: replay evaluations read recorded transcripts locally, the audit finds heavy or unused parts, the coach drafts proposals with evidence, and nothing changes until a person accepts it, with an exact revert. The hub is the place where that loop becomes visible and decidable. Generic AI dashboards show usage; Cairn's hub shows usage, quality gates, evidence and reversible improvements of one's own agent team, all local.

## Operating Context

- Local only: bound to `127.0.0.1`, no outbound calls, no telemetry, no remote fonts or CDN. A per-run token protects actions.
- Data comes from the CLI's versioned `--json` outputs, wrapped in `{schema:"cairn.hub/1", resource, generatedAt, data, notes}`. The hub never calls a model on page load; LLM-written content (a future morning brief) comes from automations and carries its date.
- Obsidian stays the note editor; the hub links into notes (`obsidian://`) but does not edit them.
- Rituals: morning check, start and close of a work session (`session-start`, `session-close` skills), weekly look at cost and gates, reviewing coach proposals after an audit.
- Units: Copilot usage is exact in `nano_aiu` (shown as AIU credits); other sources are estimated. Units are never mixed or converted. Cost is alert-only (D53).
- Quality gates: **G1** "save credits" = credits per session down 30 % or more versus the baseline window; **G2** "better delivery" = replay pass rate not lower than before. Verdicts: met, not met, insufficient data.

## Capabilities and Constraints

- Read: overview, usage by day, quality (replay, baseline gates), audit findings, proposals, install and doctor state, agents and skills, brain context, search, note summary/outline/section, brain health, settings.
- Act (POST, token, preview first): run audit, replay, baseline, collect usage, doctor; accept, reject, revert a proposal; enable or disable a pack; install; check for updates.
- Static files, no build step: vanilla ES modules, Preact + htm vendored, hand-written SVG charts, strict CSP (no inline script or style).
- Personalization inside a fixed brand envelope: theme (dark, light, system), density (comfortable, compact), one accent hue from an approved set, layout presets (Focus, Overview, Ops), card order and size, saved through `/api/settings`.
- Not in the pilot: desktop shell, cloud hosting, sharing usage, editing notes, chat inside the hub.
- **Assumption:** the hub cannot start a Copilot or Kiro session; a skill card copies its slash command.
- **Undecided:** how Home shows the Today brief (the deterministic source exists: `cairn brief --json`, `GET /api/brief`), Jira or calendar data, PI strip, connector probes.

## Brand Commitments

- Name: **Cairn**, and "Cairn Hub" for the app, in sentence case in copy (C.A.I.R.N only in the docs). Identity **Waymark** (`DESIGN.md`): the mark is four flat split stones with a lichen capstone; the wordmark is lowercase "cairn" lettered from Geologica, its i dotted with the capstone.
- Own trail-and-survey-map world: slate (dark) and survey paper (light), lichen `#C9D66B` as the one accent (moss `#4E6212` on paper), blaze orange only for "needs you", painted waymarks as status glyphs, stones as sessions, contour lines and strata as texture. The rail is slate in both themes.
- Type: Geologica and IBM Plex Mono, both SIL OFL 1.1, self-hosted in `hub/ui/fonts/` with their licences (never a CDN). No third-party wordmark or tool logo is redrawn or embedded.
- Calm by default: six to eight cards on first open, effects off, details on demand.
- Fixed by the product: name, mark, type family, status colours, card anatomy, spacing scale, navigation. Chosen by the user: theme, density, accent, card visibility, order and size.

## Evidence on Hand

- Real CLI output shapes (doctor, budget, brain context, propose list, usage report, audit `latest.json`, replay results) captured on 2026-12-08; mocks reuse the shapes with invented values.
- Baseline result reported in the roadmap: G1 met (credits per session about -63 %), G2 formally not met (two scenarios dropped on one or two cases). Mocks use invented numbers in the same spirit, labelled sample data.
- No testimonials, screenshots of a previous hub, logo, or user research exist. Do not fabricate them.

## Product Principles

1. **Preview before every change.** Nothing mutates without showing exactly what will be written, and every accepted change can be reverted.
2. **Plain words, honest numbers.** Every number says its unit, whether it is exact or estimated, and how fresh it is. Jargon gets a one-line explanation where it appears.
3. **Calm until it matters.** The first screen answers "am I fine?" in seconds; only what needs the person is raised.
4. **Local and free to open.** Opening the hub costs no credits and sends nothing anywhere.
5. **Same truth as the CLI.** The hub shows the CLI's own JSON and names the command behind every view, so power users and pilot users agree on facts.

## Accessibility & Inclusion

WCAG 2.2 AA contrast in both themes; status never conveyed by colour alone (icon, word and shape); full keyboard use (Ctrl+K palette, `?` for shortcuts, visible focus); `prefers-reduced-motion` honoured; text resizable to 200 % without loss at 1280 px.
