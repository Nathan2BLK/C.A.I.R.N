# Building hub screens

How to add or finish a screen in the Cairn Hub UI. Read `DESIGN.md` (visual rules), `docs/hub/UX-STUDY.md` (what each screen must do) and `docs/hub/API.md` (the data) first.

## Ground rules

- **No build step.** Plain ES modules served from `hub/ui/`. Preact and htm come from `vendor/preact-htm.mjs` (see `vendor/LICENSES.md`). No npm imports, no CDN. Fonts are self-hosted only: Geologica and IBM Plex Mono (SIL OFL) in `fonts/`, declared in `tokens.css`; a new font needs an OFL (or equivalent) licence, its `.woff2` in `fonts/`, the licence text next to it and a row in `vendor/LICENSES.md`.
- **Strict CSP.** No inline `<script>`, no `style="…"` attributes, no `on…=""` attributes in HTML. Style through classes; if a value must be dynamic, use an SVG attribute (charts) or a `data-*` attribute matched in CSS.
- **Data through view models.** Screens call `useResource('/api/…')` and pass `data` through a function in `lib/model.mjs`. Never read raw API fields in a screen; add or extend a view model instead.
- **Every change previews.** Mutating actions go through `confirmAction()` or `runAction()`; never call `action()` without `preview:true` first.
- **Run it:** `node cli\bin\cairn.mjs hub --no-open --port 4778` for real data, or any static server on `hub/ui/` with `?mock` (and `?mock=firstrun`) for sample data.

## Files

| Path | What |
|---|---|
| `index.html` | Shell document, CSP, styles, the module entry. The server injects `<meta name="cairn-token">` |
| `app.mjs` | Router outlet (`SCREENS`), top bar chips, palette commands, global keys, overlays |
| `lib/api.mjs` | `get(path)`, `action(name, body)`, `putSettings()`, `waitJob(id)`; mock fallback and mock jobs |
| `lib/model.mjs` | View models: `overviewModel`, `previewModel` (with `undo`), `proposalTitle`, `resultToast`/`resultMessage`, `greetingName`, `noteModel`, `weekDays`, `healthChips` (top bar), `ONBOARDING_STEPS`/`onboarding`/`onboardingFacts` (one first-run list) |
| `lib/scenarios.mjs` | The behaviour checks in plain words (`SCENARIO_CATALOG`, `checkTitle`); pure data, also imported by the hub server |
| `lib/glossary.mjs` | One-line definitions shown by `Term` |
| `lib/hooks.mjs` | `useResource`, `invalidate`, `createStore`/`useStore`, `useNow`, `useMediaQuery` |
| `lib/router.mjs` | `ROUTES` (a `feature` keeps a screen off the rail, palette and `g` keys until it is on: `routeShown`), `href`, `navigate`, `useRoute` |
| `lib/shortcuts.mjs` | `SHORTCUTS`: the one shortcut registry (shortcuts sheet and the palette's help mode); add a key here |
| `lib/model-palette.mjs` | Palette logic: `parseQuery`, `fuzzyMatch`, `rankItems`, recent items (`recentRows` for the shortcuts sheet), `searchTermFromPath` (the not-found search), `searchAllModel` |
| `lib/things.mjs`, `components/thing-layer.mjs`, `components/thing-kinds.mjs` | "Things": spread `...${thing(kind, id, () => info)}` on the element of an agent, a pack, a brain… and it gets the preview card (resting pointer, Space) and the right-click menu. What each kind says and offers is in `thing-kinds.mjs`. Hover only shows, it never opens or changes; every menu action also has a visible control. `lib/morph.mjs`: the same `data-morph` name on a card's drawing and on its page's, each inside a `data-morph-group`, makes it travel between the two. An info may name its `kin` (what lights up with it), and a fact made with a `list` compares entry by entry. `components/shelf.mjs`, `lib/shelf.mjs`, `lib/shelf-model.mjs`: the cards kept aside and their comparison; only reading actions travel with a kept card (`group: 'do'` or `'here'` stay on the screen) |
| `lib/tour.mjs`, `components/tour.mjs` | The 60-second tour: `TOUR_STEPS` (five coach marks on the shell), `startTour`/`endTour`, `shouldOfferTour`; `CoachMarks` (mounted once in `app.mjs`) and `TourOffer` (Home only). Offered and done are the `tour` key of the hub settings |
| `lib/model-guide.mjs`, `lib/guide-steps.mjs`, `screens/welcome.mjs` | The guided setup (`#/welcome/<step>`): `GUIDE_STEPS` (seven steps, one per screen), `guideModel` (their state from the same facts as `onboarding()`), `shouldOpenGuide` (a real first run opens it once, from `app.mjs`), `guideResume` (the line that brings somebody back), `guideSummary` (the last step). Where the person is: the `guide` key of the hub settings. `guide-steps.mjs` imports nothing, so the server validates with the same lists |
| `lib/cron.mjs`, `lib/model-scheduled.mjs`, `components/schedule-picker.mjs` | Schedules: parsing, next times and plain words of a cron expression (also imported by the hub server), the Scheduled view models, and the one picker for anything that repeats (`choice` in, `choice` out; `cronOf(choice)` is what you save) |
| `lib/model-learning.mjs`, `panels/learning.mjs` | Control › Learning: `learningModel` (proposals, reminders and doubts in the person's words) and `learningSignal` (the one line shown elsewhere) |
| `lib/model-repair.mjs` | "Repair…" for an unreadable config, hub settings, maintenance or scheduled tasks file: `repairPreview`, `repairToast`, `repairableFinding`; open it with `repairFile(file)` from `lib/ui.mjs` |
| `lib/feedback.mjs`, `screens/feedback.mjs` | Feedback: `scrubText` (own words, keys, emails, links, internal addresses, paths), `prepareIssue`/`issueText`/`issueUrl` (the pre-filled GitHub issue form; Cairn sends nothing itself), `normalizeTerms`/`termProblem` (the saved word list `feedbackTerms`, also validated by the server). The screen makes no request: a test fails if it does |
| `lib/settings.mjs` | Settings store, `hub-settings/1` mapping, presets, `HOME_CARDS` |
| `lib/ui.mjs` | `confirmAction`, `runAction`, `trackJob`, `handleApplied`, `openDrawer` |
| `lib/activity.mjs`, `lib/model-activity.mjs` | Live activity: follows `GET /api/jobs` for the jobs dock, the notifications read state (this browser), the drawers; view models `dockRows`, `notifications`, `activityFeed` |
| `lib/model-work.mjs` | Team › Work: `workModel`, `traceLayout` (lanes, runs, folds of quiet time), `messagesModel`, `workHref(tool, id)` (the address of one session's trace); live mode: `doingText`, `liveUsageModel`, `workLogModel`; zoom: `zoomFor`, `passageOf`; `requestModel` (a picked request), `shownMessages` |
| `lib/model-whats-new.mjs` | What's new: `whatsNewModel` (entries, recent and earlier versions, the side trail, Coming next), `whatsNewButton` (the top-bar dot), `whatsNewOffer` (Home's line after an update), `versionId` |
| `lib/model-packs.mjs`, `screens/packs.mjs`, `components/pack-art.mjs`, `components/pack-part.mjs` | Packs screen: `packsView` (cards: counts, stones, layer tint, stats, filters), `packFilter`; one pack at `#/packs/<name>` with a switch per agent (`pack-agent`, `lockView` in `lib/model-setup.mjs` says why one cannot be turned off); `PackArt` draws a pack's own cairn; `openPackPart` (`components/pack-part.mjs`) opens any part of a pack in the side panel (`GET /api/packs/item`) |
| `components/brain-reading.mjs` | A brain's *How it is read* tab (only for a brain in another format): `adaptationModel` and `adaptationChanges` in `lib/model-brain.mjs`, saved with the `brain-adaptation` action |
| `screens/create.mjs` | Create screen: the coach and forms of `components/team-create.mjs` plus a Brain card |
| `lib/lively.mjs`, `styles/lively.css` | Livelier controls: delegated pointer listeners set `--mag-x/--mag-y`, `--spot-x/--spot-y` and a slider's `--fill`; every rule hangs on `html.lively` |
| `lib/look.mjs` | The look of Settings › Appearance (motion, text, corners, rail): `normalizeLook`, `lookProblems` (the server's check), `lookAttributes` for `<html>` data attributes |
| `components/ticker.mjs`, `lib/ticker.mjs` | `<Ticker value>`: numbers count to their value (Stat, Home readouts); `tickerParts`/`tickerText` keep the shown shape |
| `components/controls.mjs` `useGlide`, `HoldButton` | A marker that glides to the chosen item (Segmented, SubNav); hold to confirm for what cannot be undone |
| `screens/control.mjs`, `lib/model-control.mjs`, `components/control-panel.mjs`, `panels/` | Control (`#/control`): *Needs you* on top (`useControlSignals`, also for Home), then tiles. Its own tiles (Now, Rights, Models, Spend) read the data of the other screens through `nowModel`, `rightsModel`, `modelsModel`, `ownSignals`. **A new part of Cairn shows here instead of adding a rail entry**: it fills its slot `panels/<id>.mjs` (the contract is at the top of `panels/index.mjs`: `id, title, lede, Tile, Page?, useSignal?, feature?`) and its stylesheet `styles/panels/<id>.css` (classes `cp-<id>-`), and touches no shared file. `Page` opens at `#/control/<id>`; Control gives it the title, the sentence and the line of parts (`Glance`, from `glanceModel`: back to Control or across to another panel's page, with what each one raised). Signals come sorted by `bySeverity`. Blocks: `ControlTile` (`foot`: what can be done from the tile), `Readout`, `ReadoutRow`, `SignalList`. `components/control-live.mjs`: `useControlSignals(ws)`, `useSessionsGlance()` (Home: the sessions every 15 s, not followed like the Workspace), `haltAll`. What Control changes goes through the preview dialog (`confirmAction`); besides that it only answers a question (`Questions` of the Workspace) and ends turns behind a press and hold. `signalAlerts()` turns the lines Home does not know into Home alerts. `components/go-hint.mjs`: the keys shown after `g` (`goKeys`) |
| `lib/platform.mjs` | `PLATFORM` (`windows`, `mac`, `linux`), `osName`, `examplePath`, `copyPathHint`, `gitInstallHint`: OS-aware wording and example paths (never a `C:\` path on macOS or Linux) |
| `lib/diagnostics.mjs` | `diagnosticsText({ error, kind })` for "Copy diagnostics": version, OS, screen, failing request; paths folded to `~`, quoted text left out |
| `lib/format.mjs` | Numbers, units, dates (`fmtDate`, `fmtDateTime`, `fmtTime`, one `LOCALE`), plain-language helpers (`plural`, `plainNote`, `explainFinding`, `plainFinding`, `scenarioTitle`, `SCENARIO_CATALOG`, `unitMeta`) |
| `components/*.mjs` | Shared components (below) |
| `screens/*.mjs` | One module per screen |
| `styles/tokens.css`, `base.css`, `components.css` | Tokens (primitive, semantic, component, fonts), base (type, motion utilities), shared components and the shell |
| `styles/screens/<screen>.css` | One stylesheet per screen (`home`, `improvements`, `brain`, `team`, `usage` + `usage-quota`, `quality`, `setup`, `settings`) plus `palette` (the command palette), linked from `index.html` after `components.css` |
| `fonts/` | Self-hosted `.woff2` files and their OFL texts |
| `mock/` | Sample data in API.md shapes, `mock/actions/<name>.json` (preview, result or job), `mock/firstrun/` |

## Add a screen

First ask whether it is a screen at all: something a person watches or sets about their agents belongs on Control, as a panel (`panels/`, see the table above), not on the rail.

1. The route already exists in `lib/router.mjs` (`ROUTES`): name, path, label, icon, rail group and `g` key. Add one there only for a new top-level screen; `group: 'none'` keeps it off the rail (What's new opens from the top bar).
2. Create `screens/<name>.mjs` exporting `<Name>Screen({ route })`:

```js
import { html, useEffect } from '../vendor/preact-htm.mjs';
import { useResource } from '../lib/hooks.mjs';
import { Card } from '../components/card.mjs';
import { PageHeader } from '../components/page.mjs';
import { ErrorState } from '../components/states.mjs';

export function UsageScreen() {
  const res = useResource('/api/usage?days=30');
  useEffect(() => { document.title = 'Usage · Cairn Hub'; }, []);
  return html`<div class="page">
    <${PageHeader} title="Usage" lede="What your AI work costs…" actions=${html`<${Button} variant="primary">Collect usage…</${Button}>`} />
    ${res.status === 'error' ? html`<${ErrorState} error=${res.error} onRetry=${res.reload} what="usage" />` : null}
    <${Card} id="trend" title="Credits per day" status=${res.status === 'loading' ? 'loading' : 'ready'}
      generatedAt=${res.env && res.env.generatedAt} source="cairn usage report --by day --json">…</${Card}>
  </div>`;
}
```

3. In `app.mjs`, add your screen to `SCREENS` (`test/hub-ui.test.mjs` checks that every route has one).
4. Put any API reshaping in `lib/model.mjs` (with a short JSDoc), and keep the mock in `mock/` in the API.md shape (and in `mock/firstrun/` when the first run differs: a missing mock is a 404 in sample mode).
5. Cover the states from UX-STUDY §6: loading, empty (teaching), error (with recovery), stale, not enough data.
6. Check 1280, 1440, 1920 and 900 px, dark and light, keyboard only, and `prefers-reduced-motion`.

## Screen rules

- **PageHeader on every screen** (`test/hub-polish.test.mjs` checks it). The sample-data notice comes with it, in one style.
- **One primary action per screen.** Other actions are secondary or ghost; do not repeat the same action in the header, a card footer and an alert.
- **No layout shift.** Placeholders at the final height (or keyed differently so they are replaced, not resized), nothing inserted above content that is already shown. Target CLS < 0.1.
- **Plain words.** Wrap Cairn jargon in `<${Term} id="…">` (glossary in `lib/glossary.mjs`). Use `plural()`, never "(s)"; show server notes through `plainNote()`.
- **One name per thing.** Agents through `roleLabel()` (`lib/model-team.mjs`), behaviour checks through `scenarioTitle()` (`lib/scenarios.mjs`, shared with the server). Never a title made up from an id.
- **Filters in the address** (`#/usage?days=30`): read `route.query`, write with `history.replaceState` and a `hashchange` event.
- **Dates and numbers** only through `lib/format.mjs` (one `en-GB` locale).
- **Onboarding** is one list, `ONBOARDING_STEPS` in `lib/model.mjs`: Home shows `short`, Setup shows `body`. The guided setup (`screens/welcome.mjs`) reads the same statuses through `guideModel()`: a step is done from what Cairn sees on the laptop, never from having been looked at. A new first-run step goes in `ONBOARDING_STEPS` first, then in `GUIDE_STEPS`.
- A side panel pinned (`position: sticky`) next to a long page: add the screen to `PANE_SCREENS` in `app.mjs`, so `<main>` scrolls instead of the document, and set `top` without `--topbar-h`. Otherwise the Linux app redraws the whole window at each frame. A screen without a pinned panel stays out of the list: it scrolls faster on the document. In a grid with `align-items: start`, give the panel's column `align-self: stretch`, or the panel has no room to stay in view.


## Component APIs

| Component | Import | Props |
|---|---|---|
| `Card` | `components/card.mjs` | `id, title, count?, generatedAt?, staleAfter? (min), source? (CLI command, shown only with Settings › Show commands), actions?, status: 'loading'\|'ready'\|'error', error?, onRetry?, footer?, flush?, className?, headingLevel?` |
| `PageHeader` | `components/page.mjs` | `title, lede?, actions?, sample? (screen-specific sample-data text, or false), id?, className?`, children under the lede |
| `StatStrip` / `Stat` | `components/page.mjs` (also exported as `KpiStrip` / `Kpi` from `card.mjs`) | `items: [{id, label, value, unit?, precision?: true\|false, tone?: ok\|warn\|error\|neutral, status?, delta?, hint?, href? \| onClick?}]`, `label`, `className?` |
| `Notice`, `SampleNotice` | `components/page.mjs` | `tone: info\|sample\|warn\|ok\|error, icon?, action?: {label, onClick, busy?}`; `text?` |
| `Term` | `components/term.mjs` | `id` (key of `lib/glossary.mjs`), children: the visible word. Not inside links or buttons |
| `VaultConnect` | `components/vault-connect.mjs` | `id?, compact?, primary?`: path field, Paste, preview of the `config-vault` action |
| `Badge` | `components/badge.mjs` | `tone: ok\|warn\|error\|attention\|info\|neutral\|accent, icon? (line icon instead of the waymark, null for none), title?`: a 3 px tag |
| `StatusBadge` | `components/badge.mjs` | `status` (ok, warn, met, not met, insufficient data, proposed, accepted, …), `label?` |
| `Precision` | `components/badge.mjs` | `exact: boolean, compact?` → `exact` / `estimated` |
| `Freshness` | `components/badge.mjs` | `at (ISO), staleAfter (min), prefix?` |
| `Button` | `components/controls.mjs` | `variant: primary\|secondary\|ghost\|danger, size: md\|sm, icon?, iconRight?, busy?, disabled?` |
| `IconButton` | `components/controls.mjs` | `icon, label (required), size?, pressed?` |
| `Segmented` | `components/controls.mjs` | `label, value, options: [{value, label, icon?, swatch?, title?}], onChange, size?` |
| `Switch` | `components/controls.mjs` | `checked, onChange(bool), label (accessible name), word? (true = On/Off, or ['Shown','Hidden'], false = none), disabled?, size?` |
| `Checkbox` | `components/controls.mjs` | `checked, onChange(bool), label, hint?, disabled?, locked?` |
| `Slider` | `components/controls.mjs` | `value, min, max, step, onChange(number), label, display?` (fill drawn from `data-fill`, no inline style) |
| `Field` | `components/controls.mjs` | `label, hint?, error?, id`, children: the control with class `input` (or `field-input` / `field-select`) |
| `Kbd`, `CommandHint` | `components/controls.mjs` | `children`; `cmd` (copy on click, reads "Copied" for 1.5 s) |
| `CopyButton`, `copyText()` | `components/controls.mjs` | `text` (or a function), `label`, `variant?`; `copyText(text)` resolves true when copied, else shows the text to copy by hand. Never call `navigator.clipboard` directly |
| `Boundary` | `components/boundary.mjs` | `what, resetKey?, compact?, fallback? (null or (error, retry) => vnode), refetch?`: a view that throws while drawing shows `CrashState` in its place; `app.mjs` wraps every screen, the chips, the palette and the drawer |
| `Sparkline` | `components/charts.mjs` | `values[], width?, height?, label?` |
| `Bars` | `components/charts.mjs` | `items: [{label, value, display?, tone?, title?}], max?, label` |
| `ArcGauge` | `components/charts.mjs` | `value, min?, max?, target?, tone?, display?, caption?, label, size?` |
| `WeekRoute` | `components/charts.mjs` | `days: [{day, value}] (Mon..Sun), now?, unitLabel?, exact?, format?` |
| `Waylog` | `components/board.mjs` | `rows` from `lib/model-home.mjs` `waylog()` (`{id, time, name, runner, state, word, kind, remark, ahead}`), `label`, `onSelect?`: routines as a vertical trail, solid behind, dashed ahead |
| `Trail` | `components/trail.mjs` | `days, ground, summary` from `lib/model-home.mjs`, `toolNames?, loading?, crop?`: the Home fortnight trail |
| `DiffView` | `components/diff.mjs` | `changes: [{path, op, lines: [{type: add\|del\|ctx, text}]}], empty?` |
| `Skeleton`, `EmptyState`, `ErrorState`, `CrashState`, `StaleNotice` | `components/states.mjs` | `lines?/block?`; `icon, title, body, action?: {label, onClick\|href}, compact?`; `error, onRetry?, what?` (full size adds "Copy diagnostics"); `error, what, onRetry, compact?`; `text, onRefresh?, busy?` |
| `Dialog`, `Drawer`, `ConfirmDialog` | `components/overlay.mjs` | Use the services in `lib/ui.mjs` rather than mounting these yourself |
| `JobsDock`, `LiveButtons`, `LivePanels`, `ActivityCard` | `components/activity.mjs` | Mounted once in `app.mjs` (the card is an optional Home card, off in every preset). `trackJob` hands a job to the dock; a job started elsewhere shows up from `GET /api/jobs`. Sample mode: `mock/jobs.json` history, mock action jobs run for their `durationMs` |
| `CommandPalette`, `Toaster`/`toast()` | `components/palette.mjs`, `components/toast.mjs` | `<CommandPalette open onClose proposals query? />` (`query` fills the input: open it pre-filled with `ui.set({ palette: true, paletteQuery })`): modes (plain = jump, `>` = actions, `?` = help, `in:<brain>` = notes of one brain), items from `components/palette-commands.mjs` `buildCommands()`, logic in `lib/model-palette.mjs`, notes from `GET /api/brain/search/all`; `toast({tone, title, body?, action?, timeout?})` |
| `Icon`, `CairnMark`, `Wordmark` | `components/icons.mjs` | `name, size?, label?` (decorative unless labelled); `size?`; `height?, label?` |
| `Waymark` | `components/icons.mjs` | `kind: ok\|check\|problem\|needs\|info\|pending` or `tone: ok\|warn\|error\|attention\|info\|neutral`, `size? (16), label?`. Status glyph: always followed by a word |
| `Stones` | `components/icons.mjs` | `placed (0..4), size?, settle?`: the stacked-stone motif (empty states use it) |

Services (`lib/ui.mjs`):

- `runAction(name, {label?, params?, invalidates?})`: read-only actions (`doctor`, `audit`, `replay`, `update-check`) start at once; others open the preview dialog. Jobs are tracked automatically.
- `confirmAction({action, params, context?, title, verb, tone, reason?, invalidates, done?})`: preview dialog; `context.content` adds the text lines to a proposal diff.
- `openDrawer({title, subtitle, render, actions?})` for details on demand.

### Workspace pieces (also used by Team › Create)

- `components/ws-live.mjs`: `useWorkspace()`, `useSession(id)`, `useSessionActions(id)`: live data of sessions.
- `components/ws-draft.mjs`: `useDraft({ tools, seed, prefs, onStarted, fixed, wrap })` and `<DraftChips>` for a chat
  before its first message; `<SessionChips>` for one that runs.
- `components/ws-controls.mjs`: `<Chip label value>` (a setting that opens a small panel), `<Choices>`, `<ModelChip>`.
- `components/ws-conversation.mjs`: `<Conversation state live prefs onAnswer>`, `<MessageBox>`, `<PlanLine>`.
- `components/ws-overview.mjs`: `Questions` (open approvals of many sessions, safe to answer in a row),
  `SessionGroup`, `ProjectMark`; `components/ws-creations.mjs`: `Creations` for a project, a session or everything.
  Their models are in `lib/model-ws-projects.mjs`.
- `lib/workspace-prefs.mjs`: the person's layout and choices (`normalizeWorkspacePrefs`), read with
  `useStore(settings, workspacePrefs)` and changed with `updateWorkspacePrefs(patch | fn)`.
- Panel widths are CSS variables set through `element.style.setProperty` (the page allows no style attribute).

## CSS files: who edits what

- **Screen work edits only its own file**, `styles/screens/<screen>.css`, and its own modules. Prefix screen classes with the screen (`.home-…`, `.bn-…`, `.tm-…`, `.uq-…`) so two screens never fight over a name.
- `tokens.css`, `base.css` and `components.css` are the shared layer: change them only for something every screen uses, and say so in the commit.
- A new screen adds `styles/screens/<name>.css` and its `<link>` in `index.html` after `components.css` (`test/hub-identity.test.mjs` checks every route has one).

## Token rules

- Screens and components use **semantic** tokens (`--surface-1`, `--text-2`, `--accent`, `--ok`, `--attention`) and **component** tokens (`--card-pad`, `--row-h`). Primitives (`--p-*`) appear only in `tokens.css`.
- Spacing from `--p-space-*` (4 px base) or component tokens; radii from `--p-radius-*` or `--card-radius`.
- Numbers use `.num` (Geologica, tabular figures: `--font-data` is the sans now); big figures `.figure` / `.figure-lg` (SHRP 100) with `.figure-unit`. Code, paths, commands and ids use `code` or `.code` (`--font-code`, IBM Plex Mono). Never mono for numbers or labels.
- Colour: `--accent` only for actions, selection and where you are; `--attention` (blaze) only for "needs you"; status colours only with a word and a waymark. Per-tool data uses `--series-1..4` (`.swatch.series-n`, `.meter-bar.series-n`). Charts with more bands than tools (the strata bar of a brain) go up to `--series-8` (`.strata-band.series-n`) and keep the neutral `--series-muted` for "Other".
- Shared classes: `.tag` (`.is-dashed` = not yet), `.sunk` (inset logbook panel), `.meter-bar` (fill, dashed projection, ticks), `.contour` (`.is-index`), `.has-tip > .tip` (tooltip), `.wm-*` (waymark colours).
- Motion: named curves and durations (`--ease-shift|lift|settle|trail`, `--dur-tap|shift|lift|settle|trail`, `--stagger`), and the utilities `.settle-in`, `.lift-in`, `.fade-in`, `.trail-draw`, `.grow-x` with `data-k` stagger (`base.css`). All drop to 0 under reduced motion. One authored arrival; nothing loops or runs on a timer.

## Do and don't

Do: label every number with unit and exact/estimated; show freshness on cards and pass the CLI command as `source` (shown when the person turns on "Show commands"); keep the first screen calm; put details in a drawer; write button labels as verbs; test with `?mock` and with the real server.

Don't: add inline styles or scripts; call an action without a preview; add a second accent, gradients, glass or glow; put a label above a heading; use all caps or mono labels; nest framed cards; read raw API fields in a screen; add npm dependencies or remote assets (fonts included).
