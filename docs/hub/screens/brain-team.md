# Hub screens: Brain and Team

Built on the night-departures system (`DESIGN.md`) with the shared components (`hub/ui/CONTRIBUTING-UI.md`). Each screen reads the API through its own view model, so a contract change touches one file.

| Screen | Module | View model | Components | Styles |
|---|---|---|---|---|
| Brain | `hub/ui/screens/brain.mjs` | `hub/ui/lib/model-brain.mjs` | `components/brain-reader.mjs`, `brain-health.mjs`, `brain-markdown.mjs` | `styles/screens/brain.css` |
| Team | `hub/ui/screens/team.mjs` | `hub/ui/lib/model-team.mjs` | `components/team-tier.mjs`, `team-agent.mjs`, `team-skills.mjs`, `team-model.mjs` (and `brain-markdown.mjs` for contracts) | `styles/screens/team.css` |

Tests: `test/hub-ui-brain-team.test.mjs` pins the view models, the Markdown parser (every pack contract must parse) and the sample data.

## Brain

Find and read what the team knows. Search comes first; Obsidian stays the editor.

- **Health strip** (`GET /api/brain/health`): the shared StatStrip: notes (the same count as Home and the list) and how many are not in the search index yet, note checks (lint) in words, working notes left out of search (raw layer, on purpose), private notes hidden (with a link to Settings), last index time and the re-index command `cairn brain index`. Every cell opens the health drawer with the lists behind it and a plain explanation. The drawer's **Rebuild the index…** button runs the `brain-index` action (preview, then a background job) and refreshes the brain data.
- **Search** (`GET /api/brain/search?q=&limit=50`, plus `&type=` when a type is picked): as you type from two letters, debounced 200 ms, the last answer wins. Type chips show counts over the results (over the vault in browse mode). Matches are highlighted. The first 20 results show, then "Show all". Types the API does not accept as a filter are filtered in the hub.
- **Reader** (`GET /api/brain/note`): opens a note in steps: summary, then "In this note" (the outline), then one section at a time (`mode=section`). Notes without sections offer "Read the whole note" (the title heading as a section). Wiki links inside a section open the linked note. The path is shown with a copy button; "Open in Obsidian" appears only when the API returns an `obsidianUri`. A `403 restricted` note says it is private and links to Settings.
- **Browse mode** (empty search, `GET /api/brain/context`): recently updated notes, counts by type as chips, topics with the most notes (a topic starts a search).
- **Width**: two panes from 1100 px; under it the reader opens in the drawer.
- **URL**: `#/brain?q=…&type=…&note=…` is rewritten in place, so a reload keeps the search and the open note. A note picked in the command palette opens here (`#/brain?note=<path>`).

States: loading skeletons; no vault (Setup link and the CLI commands); empty vault; no results (broaden hint, recent notes); search error with Retry; stale data kept with a refresh notice; private notes counted; envelope `notes` listed under the results.

Keyboard: `/` focuses the search; `↓` moves into the results, `↑` `↓` `Home` `End` move, `Enter` opens, `Esc` goes back to the search and then clears it.

## Team

What the team is, in one sentence, then who does what.

- **Coordinator first** (`GET /api/agents`): the entry point, with how to start it (`coordinator` in the Copilot and VS Code agent picker, `cairn-coordinator` in Kiro), its tier, and the work it handed out in the audit window as bars (dispatches per role).
- **Roster**: the core roles in team order, then the agents each pack adds, grouped by pack. Columns: role and what it does, tier (light, standard, deep: one to three filled bars plus the word), what it may use (tools in plain words), who starts it (you or the coordinator), sessions and dispatches in the audit window. Roles with no use are marked "Not used in 30 days".
- **Detail drawer**: description, tier meaning, who starts it (with the Kiro `#cairn-<role>` hint), tools, contract size in words, use per tool, and the contract rendered as headings, lists and code.
- **Skills deck**: each skill with its command, description, pack, how many sessions loaded it, and a Copy button (the hub cannot start a chat).
- **Tool filter**: All tools, Copilot, Kiro, when the audit measured more than one tool. Counts are added across tools (they are counts, not credits).
- **Models** (`components/team-model.mjs`, `core/config/models.mjs`): two sections. *Which model each tier uses*: a Lineup select (pack tier sets, `models.tierSet`) and a read-only Copilot/Kiro x tier table of the resolved model, fallbacks, skipped ids and source (*lineup* or *yours*); **Customize** reveals the per-cell inputs (`modelMappings`) and the offered-model lists (`available`). *Which tier each agent uses*: a Preset select grouped by `presetGroups` (built-in, per pack, saved; applying one is a confirmed `team-model` action), then every agent grouped by pack with a Light/Standard/Deep `Segmented`, the model each tool renders, a reset to `baseTier` (the `*` override or the pack default) and an *own model* toggle (`agentModels`). Tier, mapping and own-model edits accumulate and go through one Apply (action `team-model`). `packSourceNotes` turns `models.packSources` into one line per added pack that is off, cannot load or ships no `models.json`. A model id is free text Cairn never invents; `GET /api/agents` may add a `quotaSuggestion` note (never an automatic switch) when a tool's quota is running high.

States: loading skeletons; error with Retry; not installed (Setup link); no audit yet ("Use is not counted yet" with Run an audit; numbers show as not measured); stale audit (card freshness turns amber after 7 days); shadowed skills and other envelope notes listed under "Also worth knowing".

### Work (`#/team?view=work`)

How the agents shared the work, from `GET /api/agents/work`. Filters in the address: `days` (7, 30, 90), `src` (tool), `session` (`<tool>:<id>`; `workHref(tool, id)` in `lib/model-work.mjs` builds it).

- **At a glance**: sessions with hand-offs, hand-offs (and how many an agent handed on), the typical run (median hand-off to answer), failed answers and review loops.
- **Routes the work takes**: the most frequent orders of agents per request, drawn as stones on a trail.
- **Agents at work**: runs, how they came back, typical run and tokens, and a bar of what each did (read, edit, run, brain, web, other tools, skills) in the data series colours; agents that handed work on (developer → explore).
- **Sessions**: a list (arrow keys move) and the selected session's **trace** (`components/work-trace.mjs`): a lane for you, the main agent and each agent that got work; each run a slab from hand-off to answer, a trail from whoever handed it out and back (rose and crossed when it failed, dashed when no answer was recorded); quiet stretches longer than 2 minutes and 12 % of the session are folded. Runs of one agent at the same time are stacked in rows (up to 4); with more than 12 hand-offs the trails stay faint until a run or a request is picked. **Zoom**: drag across a passage, Ctrl + wheel (or pinch), the **−**, **+** and **Whole session** buttons, or `-`, `+`, `0` from the keyboard; the agents' names stay put while time scrolls. Requests drawn too close to tell apart are one marker with a count, and a click zooms on them. Clicking one of your requests (or the main agent's bar) lights its runs and shows when you asked, who got work and how long it took. Hover or focus lights a run's trails; Enter or click selects it and shows who handed it out, time, tokens, model and its work.
- **What they said** (Claude Code and Copilot): off by default, a switch remembered in this browser; turning it off hides the messages at once (`shownMessages`). When on, `GET /api/agents/work/messages` reads the session file at that moment: your requests, each brief, each answer and the main agent's reply, numbered by run; selecting a run scrolls to its messages. Never stored; secrets masked.

- **Live mode** (for the Workspace screen, which feeds it): `<WorkTrace detail=...>` with `live: true` and `now` (ISO) grows runs without an answer up to a dashed **now** line and writes what each running agent is doing above its slab (`calls[].current {kind, title}`, `leadCurrent` for the main agent). With `usage {tokens, costUsd, contextUsed, contextSize}` a meter above the trace shows agents at work, tokens, cost so far and the share of the context window. `<WorkLog entries>` (same file) lists the steps (`{ts, agent, kind, text}`, kinds you, handoff, answer, read, edit, run, web, mcp, ask, notice, other), the last 300, and follows the newest unless you scrolled up.

States: no summary yet (teaching empty state with **Read my sessions…**, the `collect` action), no hand-offs in the period, loading skeletons, errors with retry, older summaries without a trace (note).

## Known gaps (server side)

- Search needs a query: browse mode cannot list every note of one type.
- `/api/agents` gives no last-used date and no audit window; the window comes from `/api/audit` (`days`).
