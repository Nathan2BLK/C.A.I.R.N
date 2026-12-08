# Cairn Hub: UX and UI study

Status: design study for the first hub release (pilot), 2026-12-08. Companion to `PRODUCT.md` (product truth), `DESIGN.md` (visual system) and `hub/ui/CONTRIBUTING-UI.md` (how to build screens). Requirements come from PH-13 §6, PH-16 and R21 in the author's vault; this study turns them into screens, flows and rules.

> **Method and limits.** No user interviews were possible for this study. Personas, scenes and priorities are inferred from the requirement pages and the CLI's real JSON output (captured 2026-12-08). Every inferred point is marked **Assumption** and collected in §12 for Nathan to confirm with pilot users. All sample data in `hub/ui/mock/` is invented.

## 1. Personas and scenes of use

| Persona | Who | Scene | What they need from the hub |
|---|---|---|---|
| **Nathan, the owner** | Built Cairn, uses the CLI daily, Copilot CLI and VS Code | 08:30 at the laptop with coffee; again between two sessions; Friday afternoon for the week | One glance at the whole system: health, cost, goals, what the coach suggests; then fast keyboard action |
| **Sam, the pilot** | Engineer using Kiro with the Cairn team installed; does not use the CLI | First day: installing; then a quick look before a session; reviews a proposal once a week | Plain words, a checklist, safe buttons with previews, "is it working?" |
| **A curious teammate** (Assumption) | Hears about Cairn, sees the hub on a colleague's screen or in a demo | Screen share in a team meeting | Understand in 30 seconds what Cairn does and that it is local and free to open |

Scene facts: Windows laptop, 1280 to 1920 px browser windows, sometimes half-screen beside the IDE (900 to 1000 px), mixed light, keyboard and mouse. The hub is opened from `cairn hub` or a bookmark to `127.0.0.1`.

## 2. Jobs to be done

1. **When I start my day, I want to know whether my AI setup is healthy and what needs me, so that I can start work without surprises.** (Home)
2. **When the coach suggests a change, I want to see why and exactly what it changes, so that I can accept it with confidence or reject it.** (Improvements)
3. **When I remember we solved something before, I want to find the note quickly and open it in Obsidian.** (Palette, Brain)
4. **When someone asks "is Cairn worth it?", I want to show cost and quality in plain words with honest numbers.** (Home numbers, Quality, Usage)
5. **When I install Cairn or a pack, I want to see every file it will write and know I can roll back.** (First-run checklist, Setup)
6. **When something is off (doctor warning, stale data, expired sign-in), I want one obvious next step.** (Needs you, Setup)
7. **When I look at the hub every day, I want it to fit how I work (focus or ops), in my colours.** (Customize, Settings)

## 3. Information architecture and navigation

```mermaid
flowchart LR
  subgraph Work
    H[Home] --- I[Improvements]
    I --- B[Brain]
    B --- T[Team]
  end
  subgraph Observe
    U[Usage] --- Q[Quality]
  end
  subgraph System
    S[Setup] --- G[Settings]
  end
  P((Ctrl+K palette)) -.-> H & I & B & T & U & Q & S & G
  H -->|card links| I & B & U & Q & S
```

| Screen | Question it answers | Primary data | Primary actions |
|---|---|---|---|
| Home | Am I fine, and what needs me? | `/api/overview` | Review, Collect, Preview install, Customize |
| Improvements | What does the coach suggest, and should I accept? | `/api/proposals`, `/api/proposals/:id` | Accept, Reject, Revert, Run audit |
| Brain | What do we know about X? | `/api/brain/*` | Search, read, open in Obsidian |
| Team | Which agents and skills do I have, and are they used? | `/api/agents`, `/api/install` | Copy a slash command |
| Usage | What did my AI work cost? | `/api/usage?days=` | Collect usage |
| Quality | Is the team behaving; are the cost and quality goals met? | `/api/quality`, `/api/audit` | Run checks, run audit, update baseline |
| Setup | Is Cairn installed right and up to date? | `/api/install` | Doctor, install, packs, update |
| Settings | How do I make the hub mine? | `/api/settings` | Theme, density, accent, preset |

Navigation rules: the rail is always visible (icons and labels; icons only under 1100 px). The top bar carries the palette trigger, three status chips (Setup, Install, Tools), the sample-data flag when relevant, the clock, the theme toggle and shortcuts. Routes are hash routes (`#/improvements/<id>`) so every view is linkable and the back button works.

## 4. Key flows

### 4.1 First run (onboarding checklist)

Trigger: `overview.firstRun` is true or `overview.onboarding.complete` is false. Home shows "Welcome to Cairn, Sam", a progress arc ("1 of 6 steps done") and a **pre-flight checklist**. The next step to do is the only primary button.

```mermaid
flowchart TD
  A[Open hub] --> B{First run?}
  B -- yes --> C[Pre-flight checklist]
  C --> D[1 Check this laptop: doctor, runs directly]
  D --> E[2 Install the team: preview files, Install]
  E --> F[3 Connect your brain: Setup, choose folder]
  F --> G[4 Collect usage: preview, Collect]
  G --> H[5 Run behaviour checks: runs directly, free]
  H --> I[6 First improvement: appears after an audit]
  I --> J[Home switches to the cockpit]
  B -- no --> K[Cockpit Home]
```

Rules: each step says what it does and why it is safe ("Message text is never read or stored", "Free: no model is called"); blocked steps say when they become available; the checklist never hides the rail, so a user can leave and come back.

### 4.2 Daily check (30 seconds)

1. Greeting and **one status sentence**: "3 things need you. The rest is on time."
2. Week route: credits used so far (exact AIU) and where we are in the week.
3. Number strip: credits, sessions, cost goal (G1), quality goal (G2), improvements waiting.
4. **Needs you**: up to four items ordered by level (needs you, problem, check, note), each with one action.
5. **Departures**: today's routines; DELAYED, FAILED or PAUSED reads at a glance.

### 4.3 Review and accept a proposal

```mermaid
sequenceDiagram
  actor U as User
  participant H as Hub
  participant S as Server
  U->>H: Improvements (or Review on Home)
  H->>S: GET /api/proposals and /api/proposals/:id
  H-->>U: Why (plain evidence, pass pips or budget meter), What would change (diff), History
  U->>H: Accept… (or key a)
  H->>S: POST /api/actions/proposal-accept {id, preview:true}
  S-->>H: summary, changes, reversible, followUp
  H-->>U: Confirm dialog with diff and CLI command
  U->>H: Accept and write
  H->>S: POST /api/actions/proposal-accept {id}
  S-->>H: status accepted
  H-->>U: Toast Accepted with Apply now; next waiting proposal selected
```

Reject asks for an optional reason ("helps the coach"). Revert is offered on accepted proposals and says it refuses if the file was edited since.

### 4.4 Find knowledge in the brain

Ctrl+K, type two or more letters: the palette shows matching screens and actions first, then **Brain** results (title, summary, type). Enter opens a drawer with the summary, facts (type, confidence, last verified, topics), the outline and "Open in Obsidian". The Brain screen (to build) adds filters, maps and health.

### 4.5 Understand cost and the goals G1 and G2

Plain words everywhere; the codes appear only as secondary labels.

| Code | Plain name | Plain sentence | Verdict words |
|---|---|---|---|
| G1 | **Cost goal** | "Sessions should use at least 30% fewer credits than before Cairn." | Met, Not met, Not enough data |
| G2 | **Quality goal** | "The team should behave at least as well as before." | Met, Not met, Not enough data |

Cost numbers: AIU (Copilot credits) and Kiro credits are **exact** (Kiro confirmed by test on 2026-12-08, see `docs/usage/SOURCES.md`); other estimated numbers are marked **estimated**; units are never added together. Each number carries an `exact` or `estimated` badge (dashed border for estimated). A goal arc shows the value and a tick for the target. "Not met" on G2 is explained ("Overall it improved, but 2 checks slipped") so it does not read as failure.

### 4.6 Enable a pack with preview (Setup, to build)

Toggle "Turn on" on the pack, then the confirm dialog: summary ("adds 3 agents; always-loaded words 790 to 842 of 1,850"), diff of `config.json`, follow-up ("takes effect after Apply to my tools"), command `cairn pack enable example-org`; then Turn on, then a toast with "Apply now".

### 4.7 Fix a doctor warning

Top-bar chip "Setup · 1 to check" or a Needs-you item ("VS Code is detected but not set up"), action "Preview install", confirm dialog listing the files for VS Code only, Install, toast; the chip turns "Healthy" on the next overview refresh. Warnings without an action link to Setup with the CLI command to copy.

## 5. Screen-by-screen specifications

Width notes: designed at 1440, checked at 1280, 1920 and 900. Under 1100 px the grid becomes one column and the rail shows icons only.

### 5.1 Home (built)

```
┌rail┐┌ top bar: [Search or jump to… Ctrl K] (Setup · 1 to check)(Install · Unchanged)(Tools · 2 of 3)  Sample data 10:51 ☼ ⌨ ┐
│ ⌂  ││                                                                                                                     │
│ ↗3 ││  Good morning, Nathan                    This week 204 AIU so far [exact] · 8 sessions                              │
│ ◎  ││  Tuesday 8 December. 3 things need you.       61.3 ●───✈ · · Wed · · Thu · · Fri · · Sat · ·                        │
│ ⚇  ││  The rest is on time.                    143 ●                                           · Sun                      │
│────││  [Customize]                             Mon      Today                                                              │
│ ▥  ││ ┌Credits this week ┬Sessions ┬Cost goal ─────┬Quality goal ───┬Improvements waiting┐                               │
│ ◠  ││ │ 204 AIU [exact]  │ 8       │ −62.8% /sess. │ 97.9% passed    │ 3                  │                               │
│    ││ └ Last week 512    ┴ Cop 6·K2┴ ✓Met goal −30%┴ △Not met 2 slip ┴ from today's audit ┘                               │
│    ││ ┌ Needs you 4 ─────────────── 2 min ago ┐┌ Routines ──────────────────────────── 2 min ago ┐                         │
│    ││ │ ● 3 improvements wait…     [Review →] ││ DEPARTURES  2 of 6 departed today         10:51 │                         │
│    ││ │ △ Two behaviour checks…[See checks →] ││ 07:30 Morning check    LAPTOP [DEPARTED] …      │                         │
│    ││ │ △ 1 session has no usage   [Collect]  ││ 08:05 Behaviour checks LAPTOP [DELAYED]  …      │                         │
│ ⚙  ││ └─────────────── cairn doctor · audit ──┘└─────────────────────────────────────────────────┘                         │
│ ⚌  ││ ┌ From your brain (L) ────────────────────────────┐┌ Improvements waiting (S) ┐                                     │
└────┘└─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┘
```

- **Hero**: greeting from `owner` and the local time; one status sentence counted from the normalized alerts (needs you, problem, check). The route places the API's last-7-days `trend` on the current week (Monday to today) in `trendUnit`; other units are listed beside it, never added.
- **Number strip**: five cells, each a link to its screen; values in mono; precision and verdict badges; one plain hint line.
- **Cards** (user-arranged): Needs you, Routines, From your brain, Improvements waiting (Overview preset); Goals, Heaviest sessions, Setup health available.
- **Card anatomy**: title, count, freshness ("2 min ago", turns into amber "Stale · 3 h ago" after the card's threshold), body, footer with a link and the CLI command.
- **Customize** (button or `e`): preset switch (Focus, Overview, Ops), a bar per card (drag handle, move earlier or later, size S/M/L, hide), hidden-card tray, Reset layout. Saved automatically through `PUT /api/settings` (600 ms debounce); errors show a toast.
- **States**: loading = skeleton hero and strip; error = page error with Retry; first run = checklist (§4.1); each card handles its own empty state (§6).

### 5.2 Improvements (built)

```
Improvements                                                                     [↻ Run audit]
The coach reads your audit and drafts small changes…
┌ [Waiting · 3][Decided][All] ┐ ┌ (● Waiting for you) [Add a rule] Drafted 50 min ago            ┐
│ [Add a rule]            ●   │ │ Stop after reporting when you only asked for an analysis       │
│ Stop after reporting…       │ │ [✓ Accept…] [✕ Reject…]  You will see a preview first. a / x   │
│ Behaviour check · 50 min    │ │ ── Why the coach suggests this ─────────────────────────────── │
│ [Keep a note]           ●   │ │ In your recent sessions, the team followed this rule 13 of 19… │
│ Watch the committer…        │ │ ■■■■■■■■■■■■■□□□□□□  Found by · About · Sessions · Followed    │
│ [Add a skill]           ●   │ │ ── What would change ───────────────────────────────────────── │
│ Move diagram guidance…      │ │ + Adds to ~/.cairn/packs/personal/instructions.md        +3     │
│ j k to move                 │ │ + - When the request is to analyse…                            │
└─────────────────────────────┘ │ ⓘ Loaded by every agent… · +48 words on every turn (825/1,850) │
                                │ ── History ──  Drafted by the coach            8 Dec, 10:05    │
                                └──────────────────────────────── cairn propose show <id> ───────┘
```

- List: waiting first, warnings before notes, newest first; orange dot = waiting; filter control with the waiting count.
- Title: `proposal.title` when the coach provides one, otherwise derived from the finding (`explainFinding` in `lib/format.mjs`).
- Evidence by check: replay shows pass pips (filled pass, hollow fail); budgets show a word meter; unused and cost get a plain sentence.
- What would change: the proposal content as a diff into its target (instruction block, SKILL.md, note), the effect in words, the always-loaded word cost for rules (from the `/api/install` budget), and the guarantee that only the personal pack changes.
- Decision: Accept… (primary) and Reject… (ghost) while waiting; Revert… once accepted; rejected and reverted show the reason, no buttons.
- States: loading skeleton; error with Retry; never any proposals ("No improvements yet" with Run an audit); filter empty ("You are all caught up"); per-proposal error.

### 5.3 Brain (to build; placeholder routed)

```
Brain                                            (● Confluence sign-in expired)
[ Search the brain…                                   ] [Gotcha 97][Procedure 41][Decision 27]…
┌ Results (knowledge cards) ────────────────────┐┌ Maps ───────────────┐
│ [Gotcha] Retry budget for flaky steps    today ││ Build pipelines 84  │
│ summary…            confidence high · verified ││ Data platform 61    │
└───────────────────────────────────────────────┘│ Health: lint ✓ · 3 to review · 5 in inbox │
```

Drawer reader: summary, then outline, then one section on demand (`mode=section`), Open in Obsidian. Empty vault links to Setup. No results gives a broaden hint and recent notes.

### 5.4 Team (to build)

Roster table (role, tier badge light/standard/deep, uses in 30 days, last used, words loaded per tool), skills deck (one card per skill with uses and "Copy /feature"), unused section linked to audit findings, Copilot and Kiro toggle.

### 5.5 Usage (to build)

Range 7, 30, 90 days; daily bars (weekends quieter); totals per unit side by side, never summed; breakdown bars by model, agent and tool; sessions table sortable by credits; coverage note and Collect button when sessions lack ledger rows.

### 5.6 Quality (to build)

Goals G1 and G2 as arcs with the plain sentences of §4.5 and the coverage note; the 12 behaviour checks as rows (title, what it proves, pass pips, status, last run); audit findings grouped by check with "the coach can draft a change" hints; strict check status. Buttons: Run behaviour checks, Run audit, Update baseline.

### 5.7 Setup (to build)

Doctor checks with status and one-line fix; tools (Copilot, VS Code, Kiro: detected, configured, installed) with Apply; packs with toggle-with-preview and budget impact; version with update check, update and rollback (previews); brain connection (vault path, schema, git, backup).

### 5.8 Settings (appearance built)

Theme (Dark, Light, System), Density (Comfortable, Compact), Accent (Sky, Lagoon, Twilight, Sunrise with swatches), Home preset; Reset to defaults. Later: extra time zones, pack cards, optional effects.

### 5.9 Overlays

- **Command palette** (Ctrl+K): Go to, Improvements waiting, Actions, Brain results; arrows, Enter, Esc; shortcut hints.
- **Confirm with preview** (modal `<dialog>`): title, "Preview first: nothing changes until you confirm", summary, diff, facts (reversible, follow-up), optional reason, CLI command, Cancel and the named verb.
- **Drawer**: details for routines and notes; Esc or a click outside closes it.
- **Toasts**: result of an action with one optional follow-up (Apply now).

## 6. States

| State | Rule | Copy example |
|---|---|---|
| Loading | Skeleton shaped like the content; never a centred spinner | (no text; `aria-busy`) |
| Empty | Teach what will appear and how to get it; one action | "No routines yet. Routines are the checks Cairn runs on a schedule…" |
| Error | Name the problem and the recovery; Retry | "The hub server stopped answering. Start it again with "cairn hub" in a terminal, then retry." |
| Stale | Freshness chip turns amber "Stale · 3 h ago"; card stays usable | Thresholds: overview 60 min, routines 60 min, proposals 4 h, brain 24 h, goals 48 h |
| First run | Checklist replaces the cockpit (§4.1) | "Let's get your team ready. Six short steps…" |
| Sample data | Dashed "Sample data" flag in the top bar, reason in its tooltip | "The hub server did not answer, so the hub shows sample data." |
| Not enough data | Neutral verdict, never red | "Not enough data: needs 5 sessions in each window." |

## 7. Copy guidelines

- **Plain words first, code second.** "Cost goal" (G1), "Behaviour checks" (replay), "Improvements" (proposals), "Apply to my tools" (install), "Check my setup" (doctor), "Changed install" (drift).
- **Every number has a unit and a precision.** `204 AIU [exact]`, `4.2 credits [estimated]`. Never convert or add units. Percentages say of what ("checks passed", "per session").
- **Every card says how fresh it is** and which command produced it.
- **Buttons name the action** ("Accept and write", "Collect usage", "Turn on"); "…" when a preview follows.
- **Errors**: what happened, then what to do. No codes without words.
- **Tone**: calm, factual, short sentences, second person, no exclamation marks, no hype, no blame ("2 checks slipped", not "FAILED").
- **Privacy reminders where they reassure**: "The audit reads counts and names only, never message text."
- **Sentence case** everywhere except the departures board, which keeps its uppercase grammar.
- Language: English (Assumption; a French locale is an open question).

## 8. Keyboard map

| Keys | Where | Does |
|---|---|---|
| Ctrl+K (⌘K) | anywhere | Command palette |
| ? | anywhere | Shortcuts sheet |
| g then h, i, b, t, u, q, s or , | anywhere | Go to Home, Improvements, Brain, Team, Usage, Quality, Setup, Settings |
| Esc | overlays | Close |
| e | Home | Customize on or off |
| r | Home | Refresh all cards |
| j / k | Improvements | Next or previous proposal |
| a / x / v | Improvements | Accept, Reject, Revert (always through the preview dialog) |
| ↑ ↓ Enter | palette | Move and open |

Single-key shortcuts are ignored while typing or when a dialog is open.

## 9. Accessibility

- WCAG 2.2 AA in dark and light: body text ≥ 4.5:1 (Light Sky on Dark Sky 11.9:1, tertiary 6.6:1), graphics ≥ 3:1.
- Status = word + glyph shape + colour; pips filled or hollow; precision badge solid or dashed.
- Landmarks: skip link, rail `nav`, top-bar `header`, `main`; one `h1` per screen; cards are labelled sections.
- Keyboard: everything reachable; visible focus ring; focus moves to `main` on navigation; native `<dialog>` for modal focus and Esc; the palette is a combobox with a listbox and `aria-activedescendant`.
- Charts: the week route has a full sentence as its label; gauges are labelled; bars print values as text; the board is a real table with a caption.
- Motion: one arrival moment; `prefers-reduced-motion` removes it and every transition.
- Text zoom to 200% at 1280 px keeps everything reachable (the layout steps down to one column).

## 10. Personalization

| Fixed (brand envelope) | User choice | Mechanism |
|---|---|---|
| Name, mark, type, status colours, ground, radii, card anatomy, navigation | Theme (dark, light, system) | `data-theme` on `<html>` |
| | Density (comfortable, compact) | `data-density` |
| | Accent (Sky, Lagoon, Twilight, Sunrise) | `data-accent`; "needs you" switches to coral under Sunrise |
| | Home preset (Focus, Overview, Ops) and arrangement | `layoutPreset` and `layout` |
| | Card size S/M/L, order, visibility | Customize mode: drag or arrow buttons, size control, hide; tray to add back |
| | Private notes (hide or show `privacy: red`) | `showRestricted` |

Stored by the server as `hub-settings/1` (`~/.cairn/hub/settings.json`, see `docs/hub/API.md`): `{schema, theme, density, accent: null | "#rrggbb", layoutPreset, layout: [{card, size: "S"|"M"|"L", hidden?}], showRestricted}`. `lib/settings.mjs` maps it both ways: accent `null` is Sky and the other approved accents are stored as their hex (`#1fb8b4`, `#8b78ff`, `#ff8a3d`); a hex set outside the hub snaps to the nearest approved accent by hue. The preset becomes `custom` after a manual change; hidden cards stay in `layout` with `hidden: true`; Reset layout returns to Overview. Saves are debounced (600 ms) `PUT /api/settings`. In sample-data mode settings stay in `localStorage`.

Sizes: S = 4 of 12 columns, M = 6, L = 8 (under 1280 px S = 6 and L = 12; under 1100 px all 12).

Presets: **Focus** = Needs you (L), Improvements (S), Routines (L), Setup health (S). **Overview** (default) = Needs you (M), Routines (M), From your brain (L), Improvements (S). **Ops** = Goals (M), Heaviest sessions (M), Routines (L), Setup health (S), Needs you (M), Improvements (M).

## 11. Data: the API and the view models

The contract is `docs/hub/API.md` (`cairn.hub/1`, merged in PR #48). Screens never read raw API fields: `hub/ui/lib/model.mjs` turns API data into view models, so a contract change touches one file.

| View model | From | What it adds |
|---|---|---|
| `overviewModel(data, {install})` | `/api/overview` (+ `/api/install` for first-run detection) | The current week Monday to Sunday from the API's last-7-UTC-days `trend`; main unit (`trendUnit`) and other units listed apart (never added); `exact` per unit; gates defaulting to "insufficient data" when `quality.gates` is null; G1 target fixed at −30% (product goal); alerts normalized (`action` name → button label) with waiting proposals raised as "needs you"; health from the string form (`doctor`, `drift`, `check` or null while running); first-run steps derived from doctor, install counts, brain notes, `sources.ledger`, replay and audit |
| `proposalTitle(p, scenarioTitles)` | `/api/proposals`, `/api/quality` | A readable title from the finding (scenario titles come from the latest replay) since proposals carry no title |
| `previewModel(action, data, context)` | `POST /api/actions/<name>` with `preview:true` | One preview shape for the dialog from the four API forms: proposal `plan` (files, `blocked`, `followUp`), pack `plan` (packs, install changes), install dry run (`result.changed`), job preview (`command`, `writes`) |
| `resultMessage(action, data)` | action result or finished job | Toast text; for jobs the last log line |
| `noteModel(note)` | `/api/brain/note` | Outline objects to section names |

Jobs: `audit`, `replay`, `baseline` and `collect` return `202 {jobId, poll}`. `lib/ui.mjs` `trackJob` shows a running toast, polls `GET /api/jobs/:id` every second (`lib/api.mjs` `waitJob`), refreshes data and toasts the result; a `409 job_running` attaches to the running job. `baseline` needs a split date, so it lives on the Quality screen, not in the palette.

Freshness: card freshness uses `data.sources.<input>` (doctor, check, ledger, replay, audit, brain, baseline) when present, else the envelope `generatedAt`. Envelope `notes` (skipped, missing, stale, hidden) are available to every screen and should be shown where relevant (the Brain screen must show the hidden-note count).

Privacy: a `403 restricted` note shows "This note is private" with the way to show private notes in Settings.

Mocks: `hub/ui/mock/<resource>.json` follow API.md exactly (with invented values). Two additions are marked in the mock notes: `automations` rows (shape proposed below; the server returns `[]` until `cairn runs` exists) and replay `scenarios[].title` (present in replay files). `?mock=firstrun` loads `mock/firstrun/` (nothing installed, no ledger, no replay). Date tokens such as `@now(-5m)` keep samples current. Mock actions return the same shapes as the server, including jobs that finish after 1.5 s.

Proposed `automations[]` row for the server: `{id, time (ISO or HH:MM), name, runner: "laptop"|"CI", status: done|running|next|scheduled|late|failed|skipped|paused, remark, command, streak}`.

## 12. Assumptions and open questions

Assumptions made (to confirm):
1. Pilot users mostly do not use the CLI and read English.
2. Desktop browser only, 900 px minimum; no phone use.
3. The hub cannot start a Copilot or Kiro session; it copies commands.
4. Routines (automations) and a morning brief do not exist yet; the departures board is designed for them and shows an empty state until they do.
5. Read-only or own-result actions (doctor, audit, replay, update check) start at once with a toast; anything that changes the install, the ledger or the personal pack (install, collect, packs, proposals) goes through the preview dialog.
6. AIU = nano AIU / 1e9, shown with no conversion to money.
7. Gate orange `#ff9152` stands in for the Example Org brand orange.
8. The Cairn mark (three stones on an arc) is a placeholder drawn for the hub.
9. The week route shows Monday to today from the API's last 7 days; the number strip shows the full 7-day window, labelled "last 7 days".

Open questions for Nathan:
1. Confirm the P0 card list for the pilot (Needs you, Routines, Brain, Improvements, Goals, Heaviest sessions, Setup health) and the Overview default.
2. Should the coach write a short `title` into each proposal? The hub derives one today.
3. `automations` row shape (§11) and the source (`cairn runs --json`?); which runners exist (laptop, CI).
4. Should G2 "not met" with a higher overall pass rate show as a warning (current) or neutral?
5. Brand check: use of the arc, the travel metaphors and the exact orange; is an official Cairn mark planned?
6. "Open in Obsidian": the note API returns no `obsidianUri` and paths are shown with `~`; can the server add one (vault name + relative path)?
7. `owner` comes from the vault or OS user name (for example a login id); should the greeting use a display name from the config?
8. A French UI for pilot users?
9. `htm` is Apache-2.0 (not MIT); fine for an internal pilot, but confirm the licence notice plan before wider distribution.
