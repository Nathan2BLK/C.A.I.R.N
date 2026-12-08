# Building hub screens

How to add or finish a screen in the Cairn Hub UI. Read `DESIGN.md` (visual rules), `docs/hub/UX-STUDY.md` (what each screen must do) and `docs/hub/API.md` (the data) first.

## Ground rules

- **No build step.** Plain ES modules served from `hub/ui/`. Preact and htm come from `vendor/preact-htm.mjs` (see `vendor/LICENSES.md`). No npm imports, no CDN, no web fonts.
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
| `lib/router.mjs` | `ROUTES`, `href`, `navigate`, `useRoute` |
| `lib/settings.mjs` | Settings store, `hub-settings/1` mapping, presets, `HOME_CARDS` |
| `lib/ui.mjs` | `confirmAction`, `runAction`, `trackJob`, `handleApplied`, `openDrawer` |
| `lib/format.mjs` | Numbers, units, dates (`fmtDate`, `fmtDateTime`, `fmtTime`, one `LOCALE`), plain-language helpers (`plural`, `plainNote`, `explainFinding`, `plainFinding`, `scenarioTitle`, `SCENARIO_CATALOG`, `unitMeta`) |
| `components/*.mjs` | Shared components (below) |
| `screens/*.mjs` | One module per screen |
| `styles/tokens.css` · `base.css` · `components.css` | Tokens (primitive, semantic, component), base and shell, components |
| `mock/` | Sample data in API.md shapes, `mock/actions/<name>.json` (preview, result or job), `mock/firstrun/` |

## Add a screen

1. The route already exists in `lib/router.mjs` (`ROUTES`): name, path, label, icon, rail group and `g` key. Add one there only for a new top-level screen.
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

## Screen rules (pilot polish)

- **PageHeader on every screen** (`test/hub-polish.test.mjs` checks it). The sample-data notice comes with it, in one style.
- **One primary action per screen.** Other actions are secondary or ghost; do not repeat the same action in the header, a card footer and an alert.
- **No layout shift.** Placeholders at the final height (or keyed differently so they are replaced, not resized), nothing inserted above content that is already shown. Target CLS < 0.1.
- **Plain words.** Wrap Cairn jargon in `<${Term} id="…">` (glossary in `lib/glossary.mjs`). Use `plural()`, never "(s)"; show server notes through `plainNote()`.
- **One name per thing.** Agents through `roleLabel()` (`lib/model-team.mjs`), behaviour checks through `scenarioTitle()` (`lib/scenarios.mjs`, shared with the server). Never a title made up from an id.
- **Filters in the address** (`#/usage?days=30`): read `route.query`, write with `history.replaceState` and a `hashchange` event.
- **Dates and numbers** only through `lib/format.mjs` (one `en-GB` locale).
- **Onboarding** is one list, `ONBOARDING_STEPS` in `lib/model.mjs`: Home shows `short`, Setup shows `body`.


## Component APIs

| Component | Import | Props |
|---|---|---|
| `Card` | `components/card.mjs` | `id, title, count?, generatedAt?, staleAfter? (min), source? (CLI command), actions?, status: 'loading'\|'ready'\|'error', error?, onRetry?, footer?, flush?, className?, headingLevel?` |
| `PageHeader` | `components/page.mjs` | `title, lede?, actions?, sample? (screen-specific sample-data text, or false), id?, className?`, children under the lede |
| `StatStrip` / `Stat` | `components/page.mjs` (also exported as `KpiStrip` / `Kpi` from `card.mjs`) | `items: [{id, label, value, unit?, precision?: true\|false, tone?: ok\|warn\|error\|neutral, status?, delta?, hint?, href? \| onClick?}]`, `label`, `className?` |
| `Notice`, `SampleNotice` | `components/page.mjs` | `tone: info\|sample\|warn\|ok\|error, icon?, action?: {label, onClick, busy?}`; `text?` |
| `Term` | `components/term.mjs` | `id` (key of `lib/glossary.mjs`), children: the visible word. Not inside links or buttons |
| `VaultConnect` | `components/vault-connect.mjs` | `id?, compact?, primary?`: path field, Paste, preview of the `config-vault` action |
| `Badge` | `components/badge.mjs` | `tone: ok\|warn\|error\|attention\|info\|neutral\|accent, icon?, title?` |
| `StatusBadge` | `components/badge.mjs` | `status` (ok, warn, met, not met, insufficient data, proposed, accepted, …), `label?` |
| `Precision` | `components/badge.mjs` | `exact: boolean, compact?` → `exact` / `estimated` |
| `Freshness` | `components/badge.mjs` | `at (ISO), staleAfter (min), prefix?` |
| `Button` | `components/controls.mjs` | `variant: primary\|secondary\|ghost\|danger, size: md\|sm, icon?, iconRight?, busy?, disabled?` |
| `IconButton` | `components/controls.mjs` | `icon, label (required), size?, pressed?` |
| `Segmented` | `components/controls.mjs` | `label, value, options: [{value, label, icon?, swatch?, title?}], onChange, size?` |
| `Kbd`, `CommandHint` | `components/controls.mjs` | `children`; `cmd` (copy on click) |
| `Sparkline` | `components/charts.mjs` | `values[], width?, height?, label?` |
| `Bars` | `components/charts.mjs` | `items: [{label, value, display?, tone?, title?}], max?, label` |
| `ArcGauge` | `components/charts.mjs` | `value, min?, max?, target?, tone?, display?, caption?, label, size?` |
| `WeekRoute` | `components/charts.mjs` | `days: [{day, value}] (Mon..Sun), now?, unitLabel?, exact?, format?` |
| `DeparturesBoard` / `Flap` | `components/board.mjs` | `rows: [{id, time, name, runner, status, remark?, command?}], summary?, onSelect?, compact?`; `BOARD_STATUS` maps status → word and tone |
| `DiffView` | `components/diff.mjs` | `changes: [{path, op, lines: [{type: add\|del\|ctx, text}]}], empty?` |
| `Skeleton`, `EmptyState`, `ErrorState`, `StaleNotice` | `components/states.mjs` | `lines?/block?`; `icon, title, body, action?: {label, onClick\|href}, compact?`; `error, onRetry?, what?`; `text, onRefresh?, busy?` |
| `Dialog`, `Drawer`, `ConfirmDialog` | `components/overlay.mjs` | Use the services in `lib/ui.mjs` rather than mounting these yourself |
| `CommandPalette`, `Toaster`/`toast()` | `components/palette.mjs`, `components/toast.mjs` | `toast({tone, title, body?, action?, timeout?})` |
| `Icon`, `CairnMark` | `components/icons.mjs` | `name, size?, label?` (decorative unless labelled) |

Services (`lib/ui.mjs`):

- `runAction(name, {label?, params?, invalidates?})`: read-only actions (`doctor`, `audit`, `replay`, `update-check`) start at once; others open the preview dialog. Jobs are tracked automatically.
- `confirmAction({action, params, context?, title, verb, tone, reason?, invalidates, done?})`: preview dialog; `context.content` adds the text lines to a proposal diff.
- `openDrawer({title, subtitle, render, actions?})` for details on demand.

## Token rules

- Screens and components use **semantic** tokens (`--surface-1`, `--text-2`, `--accent`, `--ok`, `--attention`) and **component** tokens (`--card-pad`, `--row-h`). Primitives (`--p-*`) appear only in `tokens.css`.
- Spacing from `--p-space-*` (4 px base) or component tokens; radii from `--p-radius-*` or `--card-radius`.
- Numbers, units, times, ids and commands use `.num` / `--font-data`; text uses the sans.
- Colour: `--accent` only for actions, selection and the live route; `--attention` only for "needs you"; status colours only with a word and a glyph.
- Motion: `--p-dur-*` and `--p-ease-out`; they drop to 0 under reduced motion. No new entrance animations.

## Do and don't

Do: label every number with unit and exact/estimated; show freshness and the CLI command on cards; keep the first screen calm; put details in a drawer; write button labels as verbs; test with `?mock` and with the real server.

Don't: add inline styles or scripts; call an action without a preview; add a second accent, gradients on text, glass or glow; put a label above a heading; nest cards; read raw API fields in a screen; add npm dependencies or remote assets.
