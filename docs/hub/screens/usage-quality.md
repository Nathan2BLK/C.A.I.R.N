# Usage and Quality screens

How the two Observe screens of the Cairn Hub work: what they show, where each number comes from, every state, and the gaps that remain. Visual rules are in `DESIGN.md`; the API is `docs/hub/API.md`; the screen briefs are `docs/hub/UX-STUDY.md` §4.5, §5.5 and §5.6.

## Files

| Path | What |
|---|---|
| `hub/ui/screens/usage.mjs`, `hub/ui/screens/quality.mjs` | The screens |
| `hub/ui/lib/model-usage.mjs`, `hub/ui/lib/model-quality.mjs` | View models (pure functions, pinned by `test/hub-usage-quality.test.mjs`) |
| `hub/ui/components/usage-trend.mjs` | Credits per day chart with a day cursor and a table |
| `hub/ui/components/usage-sessions.mjs` | Sortable sessions table and session drawer |
| `hub/ui/components/quality-goals.mjs` | Goal gauges, before/after table, split-date form |
| `hub/ui/components/quality-compare.mjs`, `hub/ui/lib/model-compare.mjs` | Before and after, per tool: range bar, sizes, weeks |
| `hub/ui/components/quality-scenarios.mjs` | The 12 behaviour checks |
| `hub/ui/components/quality-audit.mjs` | Audit findings by check |
| `hub/ui/components/quality-job.mjs` | Job start, progress on the page, result toast (shared by both screens) |
| `hub/ui/styles/screens/usage.css`, `quality.css` | Styles; shared pieces (grid, alerts, jobs, tables) live in `usage.css` |
| `hub/ui/mock/usage.json`, `quality.json`, `audit.json`, `mock/actions/{replay,baseline,audit,collect}.json` | Sample data |

## Units and plain words

- Copilot credits come from `nano_aiu` and are shown as **AIU** (divided by 10^9), always marked `exact`. Kiro `credit` is shown as **Kiro credits**, also `exact` (Kiro's own per-turn records, matched to the Kiro UI by test; `docs/usage/SOURCES.md`). Another unit would show `estimated` (dashed badge). Units are never added, converted or compared: totals, bars and sorts stay within one unit, and the exact unit comes first.
- **Cost goal (G1)**: credits per session should drop by at least 30% versus before Cairn.
- **Quality goal (G2)**: the 12 behaviour checks replayed on your real sessions must not get worse.
- Verdicts: Met, Not met, No clear change (the data holds both answers), Not enough data. Not enough data is neutral (grey, info glyph) and always says why in words, for example "Needs at least 5 sessions with Copilot credits in each window; there are 2 before and 9 after. This is normal in the first weeks."
- "No evidence" means no session made the kind of request a check looks for; the row says it is not a failure. "Manual" checks cannot be judged from tool calls; the row shows the scenario's reason.

## Usage

Reads `GET /api/usage?days=7|30|90` and `GET /api/audit` (ledger coverage only).

| Block | Content |
|---|---|
| Head | Range switch (7, 30, 90 days, kept in the address: `#/usage?days=30`) and **Collect usage…**, the one primary action of the screen |
| Alerts | Ledger older than a day, sessions with a transcript but no usage rows (audit `cost:ledger-stale`), unreadable ledger rows, missing session summary. Each says when collecting helps; the action stays in the header |
| Numbers | One cell per unit (total, exact or estimated), sessions, credits per session (main unit; other units as a hint), hand-offs to specialists (`–` without a session summary) |
| Credits per day | Column chart in one unit at a time (a switch appears when Kiro has days too), average line, weekend bars quieter. Pointer or Left, Right, Home, End move the day cursor; the readout says day, value, unit, precision and ledger rows (polite live region). "Show every day as a table" opens a real table with all units side by side |
| Usage records | Coverage bar from the audit (tick at the 80% the cost goal needs), zero-usage sessions left out, last collection, rows, agent counts, ledger path, privacy line, server notes |
| By tool | One tile per tool in its own unit |
| By model, By agent | Bars per unit with value and share. By agent comes from the listed sessions (the API has no by-agent rows) and stays empty, with the reason, until a session summary exists |
| Sessions | Start, tool, agent, dispatches, credits with unit and precision. Sort buttons in the headers (`aria-sort`); credits sort within a unit. Tool filter, 12 rows then "Show all". Zero-usage sessions carry a "Zero usage" badge. The chevron opens a drawer with models, rows, turns and last activity. A session the tool named leads with that name (at most 80 characters, full text on hover) and the time and short id stay beneath it; one without a name shows today's display. Names load when this tab opens from `GET /api/usage/session-titles` (token-gated, read from the tool's own files, never stored or exported; [Usage sources](../../usage/SOURCES.md#session-names-hub-only)), and a line under the table says how many sessions have none |

States: loading skeleton; error with Retry; no ledger ("No usage collected yet" with **Collect usage…**); no rows in the range (offers 90 days, then Collect); stale (amber freshness chip and an alert); sample data (top-bar flag and the sample notice under the title; the sample follows the range picked).

## Quality

Reads `GET /api/quality`, `GET /api/audit` and `GET /api/proposals` (to link checks and findings to drafted improvements).

| Block | Content |
|---|---|
| Head | **Run the checks** (replay job, the primary action) and **Compare before and after…** (opens the split form). The audit runs from Improvements; its findings are read-only here, with a link |
| Goals | Two arc gauges, each with a question in words. G1: the like-for-like change of the main unit, its range on a bar with the goal marked, per-unit lines, ledger coverage. G2: pass rate after Cairn (or of the latest run when there is no comparison), tick at the rate before, slips as buttons that open the check, marked "can be chance" when too few cases decide |
| Behaviour checks | The run-by-run line (a cross only for a drop of more than a point), "7 of 9 rules always followed", filter (All, Needs a look, Followed, Not measured; kept in the address: `#/quality?show=look`), then the 12 checks: Followed, Mostly followed (75% or more), Often missed, Not seen yet or By hand, plain title, what it proves, pass bar, sessions. A row expands to the failing sessions (session id, tool, request numbers, the broken rule in words, tool names; never message text), **Draft an improvement** or **Review the drafted improvement**, and the CLI command |
| Before and after Cairn | Per tool: the answer in words (Lower, Higher, No clear change, Too few sessions to compare), its range on a bar, why the plain average says something else, sessions of the same size side by side, the cost of a typical request week by week, other measures folded. A warning when the before window already holds coordinator-led sessions. A report of an older Cairn asks to compare again |
| Split form | Date input ("The day you started using Cairn"), starting on the first day the coordinator led a session, the windows it implies, sessions per tool on each side and whether they are enough, **Preview and compare…** opens the shared preview dialog, then the baseline job |
| Audit findings | Groups by check (Cost, Size budgets, Unused parts, Kiro loading, Duplicate text, Changed install), one line per agent or skill whatever the number of tools, only the tools Cairn is set up in, groups with warnings open, severity as words, four findings then "Show all", checks not run with their reason, a link to the drafted improvement or the hint that the coach can draft one |

States: loading skeleton; error with Retry (page) or inside the audit card; no replay ("No behaviour checks yet", pointing to the header action); no baseline (goals show Not enough data, the card shows an empty state); no audit (a link to Improvements); stale replay (over 2 days), baseline (30 days) and audit (7 days) show a notice with the action.

## Jobs

`components/quality-job.mjs` starts and follows the four jobs. Replay and audit start at once (they read your sessions and write result files, like `DIRECT_ACTIONS` in `lib/ui.mjs`). Collect and baseline go through the shared `ConfirmDialog` first (preview: command and files written). While a job runs, a progress row on the screen shows the elapsed time and the latest log line (`GET /api/jobs/:id` every second) and the button shows a spinner. At the end the data refreshes and a toast gives the result or the error. A job already running (409 `job_running`) is followed instead of started twice. Jobs keep running when you leave the screen.

## Keyboard and accessibility

Everything is reachable with Tab. The chart is one focus stop with arrow keys. Sort headers, check rows and audit groups are buttons or `summary` elements with their expanded state. Status is never colour alone (word plus glyph; estimated badges dashed). Every chart has a text alternative (gauge labels, chart summary, the day table, the history line label). Motion is limited to the job spinner and bar and the chevrons; `prefers-reduced-motion` stops them.

## Known gaps

- The plain titles of the 12 shipped scenarios come from the catalog in `lib/format.mjs` (the API `title` is the fallback for new scenarios). Failing sessions come from the replay `failures` (at most 50 per scenario); an older API without them falls back to the session ids and rules of the audit finding.
- The sample `usage.json` holds one 30-day range; the screen says so when another range is picked.
- By agent uses the first agent of each listed session (at most 50).
