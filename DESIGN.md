---
name: Cairn Hub
description: A calm night-departures cockpit for one person's AI work, local to the laptop.
colors:
  night-ground: "#000528"
  dark-sky: "#000835"
  night-surface-2: "#050f43"
  night-surface-3: "#0a1752"
  night-raised: "#102063"
  rail-night: "#00031a"
  porcelain-ink: "#eef2fd"
  light-sky: "#c5d5f9"
  sky-tertiary: "#8f9fcf"
  vivid-sky: "#3a8bff"
  vivid-sky-strong: "#5c9dff"
  vivid-sky-ink: "#8ab8ff"
  lagoon: "#1fb8b4"
  twilight: "#8b78ff"
  sunrise: "#ff8a3d"
  gate-orange: "#ff9152"
  ok-green: "#4fdc9e"
  warn-amber: "#f5c451"
  error-coral: "#ff7882"
  mist-ground: "#edf2fd"
  porcelain-surface: "#f6f8fe"
  white-surface: "#ffffff"
  light-text-2: "#2b386b"
  light-text-3: "#5463a0"
  light-accent: "#1f6fe5"
typography:
  display:
    fontFamily: "Segoe UI Variable Display, Segoe UI, system-ui, -apple-system, Helvetica Neue, Arial, sans-serif"
    fontSize: "2.25rem"
    fontWeight: 600
    lineHeight: 1.15
    letterSpacing: "-0.02em"
  title:
    fontFamily: "Segoe UI Variable Display, Segoe UI, system-ui, sans-serif"
    fontSize: "1.75rem"
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: "-0.015em"
  heading:
    fontFamily: "Segoe UI Variable Text, Segoe UI, system-ui, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 600
    lineHeight: 1.3
  body:
    fontFamily: "Segoe UI Variable Text, Segoe UI, system-ui, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 400
    lineHeight: 1.5
  small:
    fontFamily: "Segoe UI Variable Text, Segoe UI, system-ui, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 400
    lineHeight: 1.45
  data-xl:
    fontFamily: "Cascadia Mono, Cascadia Code, Consolas, SF Mono, ui-monospace, monospace"
    fontSize: "2.25rem"
    fontWeight: 500
    lineHeight: 1
    letterSpacing: "-0.02em"
  data:
    fontFamily: "Cascadia Mono, Cascadia Code, Consolas, SF Mono, ui-monospace, monospace"
    fontSize: "0.75rem"
    fontWeight: 500
    lineHeight: 1.4
  board-label:
    fontFamily: "Cascadia Mono, Cascadia Code, Consolas, ui-monospace, monospace"
    fontSize: "0.65625rem"
    fontWeight: 500
    lineHeight: 1.2
    letterSpacing: "0.12em"
rounded:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "18px"
  pill: "999px"
spacing:
  "1": "4px"
  "2": "8px"
  "3": "12px"
  "4": "16px"
  "5": "20px"
  "6": "24px"
  "8": "32px"
  "12": "48px"
  "16": "64px"
components:
  button-primary:
    backgroundColor: "{colors.vivid-sky}"
    textColor: "#00092e"
    rounded: "{rounded.md}"
    height: "36px"
    padding: "0 16px"
  button-primary-hover:
    backgroundColor: "{colors.vivid-sky-strong}"
  button-secondary:
    backgroundColor: "{colors.night-surface-2}"
    textColor: "{colors.porcelain-ink}"
    rounded: "{rounded.md}"
    height: "36px"
  button-ghost:
    textColor: "{colors.light-sky}"
    rounded: "{rounded.md}"
    height: "36px"
  card:
    backgroundColor: "{colors.dark-sky}"
    rounded: "{rounded.lg}"
    padding: "20px"
  chip-status:
    backgroundColor: "{colors.dark-sky}"
    textColor: "{colors.light-sky}"
    rounded: "{rounded.pill}"
    height: "30px"
  flap:
    backgroundColor: "#0b1650"
    textColor: "{colors.porcelain-ink}"
    typography: "{typography.data}"
    rounded: "{rounded.xs}"
    height: "26px"
  board:
    backgroundColor: "{colors.rail-night}"
    textColor: "{colors.porcelain-ink}"
  rail:
    backgroundColor: "{colors.rail-night}"
    textColor: "{colors.sky-tertiary}"
    width: "76px"
  rail-item-current:
    textColor: "{colors.porcelain-ink}"
    rounded: "{rounded.md}"
---

# Design System: Cairn Hub

The source of truth is `hub/ui/styles/tokens.css` (three layers: primitive, semantic, component). This file describes the world those tokens build and the rules for using them. Product facts live in `PRODUCT.md`; the UX study is `docs/hub/UX-STUDY.md`; the developer guide is `hub/ui/CONTRIBUTING-UI.md`.

## Overview

**Night departures.** The hub is the departures hall of one person's AI work at dusk: the week is a flight route, routines are departures on a split-flap board, and the hall says "on time" until something needs you. It borrows the Example Org field (Dark Sky navy, Vivid Sky, Light Sky, the arc, travel wayfinding) without copying any Example Org asset or any of the reference dashboards.

- **Physical scene.** An engineer at a Windows laptop, often in an open office or at home in the evening, glancing at the hub between sessions or first thing in the morning. Long sessions and mixed light make a dark navy ground the default; a light theme serves daylight and screen sharing.
- **Mode.** Operate. The task, state and familiar affordances always win over expression. Brand lives in precise details: the route, the board, the arc, the mono figures.
- **Calm by default.** Six blocks on first open (hero, numbers, four cards). Motion happens once, on arrival. Only "needs you" is orange.
- **Signature moments.** The **week route** (hero): Monday departs, Sunday arrives, stations are days sized by credits, the travelled part is solid, an aircraft marks now. The **departures board**: routines as split-flap tiles (DEPARTED, BOARDING, ON TIME, DELAYED, FAILED, PAUSED). The **arc gauge**: goals G1 and G2 as 180° arcs with a target tick.

## Colors

Restrained strategy: neutrals of the night sky plus one accent. Status colours are fixed by the product and never user-chosen.

### Primary
- **Vivid Sky** `#3a8bff` (`--accent`): primary actions, current selection, the travelled route, focus ring (`--accent-strong` `#5c9dff`). Text in accent uses `--accent-ink` `#8ab8ff` for AA on navy. In light theme the accent darkens to `#1f6fe5` so white text on it passes AA.

### Secondary
- **Light Sky** `#c5d5f9` (`--text-2`): secondary text on navy (11.9:1 on Dark Sky). Never used as an accent.

### Tertiary
- **Gate orange** `#ff9152` (`--attention`): only for "needs you" (waiting proposals, the rail badge, the attention marker). It stands in for the Example Org brand orange; replace it with the exact brand value when confirmed. When the user picks the Sunrise accent, attention switches to coral so the two never collide.

### Neutral
- Ground `#000528`, card surface Dark Sky `#000835`, second surface `#050f43`, third `#0a1752`, raised (dialogs, toasts) `#102063`, rail and board night `#00031a`.
- Text: porcelain `#eef2fd`, Light Sky `#c5d5f9`, tertiary `#8f9fcf` (6.6:1).
- Lines: Light Sky at 12% (`--line`), 22% (`--line-strong`), 28% for routes (`--line-route`).
- Light theme: ground mist `#edf2fd`, cards white, text Dark Sky, secondary `#2b386b`, tertiary `#5463a0`. The rail and the departures board stay night in both themes: they are objects, not paper.

### User accents (brand envelope)
Sky (default), Lagoon `#1fb8b4`, Twilight `#8b78ff`, Sunrise `#ff8a3d`. Each has dark and light values and an on-board value for the flap (`--flap-accent`). Users cannot change status colours, the ground, type or radii.

### Named Rules
- **One accent, one alarm.** Accent marks what you can act on or where you are; orange marks what needs you. Nothing else is coloured.
- **Never colour alone.** Every status carries a word and a glyph shape: check (ok), triangle (check), cross (problem), filled dot (needs you), ring (info). Fail pips are hollow, pass pips are filled.
- **Status set.** ok `#4fdc9e` / light `#0b6e46`; warn `#f5c451` / light `#7a5200` (fills `#c98a00`); error `#ff7882` / light `#a52331`.

## Typography

Two system stacks, no web fonts (local only, strict CSP). a licensed brand font is private and never embedded.

- **Sans** (Segoe UI Variable on Windows): headings, body, buttons, labels.
- **Mono** (Cascadia Mono, then Consolas): every number, unit label, time, id, path, command and the departures board. Tabular figures always (`.num`).

### Hierarchy
- Display 36/1.15, 600, −0.02em: the Home greeting only.
- Title 28/1.2, 600: screen titles (`h1`) and the proposal title.
- Heading 15/1.3, 600: card titles; 18 for dialog and drawer titles.
- Body 15/1.5 (13 in compact density); small 12–13 for meta.
- Data XL 36 mono 500: KPI values. Data 12–17 mono: route labels, chips, freshness.
- Board labels 10.5 mono uppercase, 0.12em tracking: the board's own grammar, used nowhere else.

### Named Rules
- **No eyebrows.** No small label above a heading. The heading speaks.
- **Mono means measurement.** Mono is for data, time, code and the board, never decoration.
- **Prose measure 62–70ch.** Long text never runs the full card width.

## Layout

- Shell: a fixed night rail (76 px, 64 px under 1100 px with labels hidden) and a sticky top bar (60 px) with the palette trigger, status chips, sample-data flag, clock, theme and shortcuts.
- Page: max 1680 px, padding 32 px (24 compact). Target 1280–1920 px; degrades cleanly to 900 px.
- Home: hero (greeting left, route right, max 1040 px) → KPI strip (one connected instrument, 5 cells → 3 → 2) → 12-column card grid. Card sizes S 4, M 6, L 8 columns (hub-settings/1 allows S, M, L); under 1280 S becomes 6 and L 12; under 1100 everything is 12.
- Improvements: two panes, list 360 px (300 under 1280) and detail; stacked under 1100.
- Rhythm: 4 px base; grid gap 20 (12 compact); more space above a section head than below.
- Density: `data-density="compact"` tightens padding, rows and body size; never changes hierarchy.

## Elevation & Depth

Night surfaces separate by tone first, hairline second, shadow third.

### Shadow Vocabulary
- `--shadow-1` cards: 0 1px 2px and 0 2px 8px of deep navy.
- `--shadow-2` edit bars, raised controls.
- `--shadow-3` dialogs, drawer, palette, toasts.
- Scrim: Dark Sky at 72% (light: 40%). No backdrop blur, no glow, no coloured halos.

### Named Rules
- **Flat in the hall, lifted when held.** Only things you are holding (dialogs, drawers, toasts, a card being arranged) get the large shadow.

## Shapes

- The **arc** is the brand form: route, gauges, generous radii. Cards 18 px, controls 12 px (8 small), flaps 4 px, chips and badges pills.
- Icons: 24 px grid, 1.6 stroke, round caps and joins, drawn for the hub in one line style (`components/icons.mjs`). The Cairn mark is three stacked stones on an arc horizon, drawn for the hub; replace when an official mark exists.
- Dashed lines mean "not yet" (the route ahead, blocked checklist steps, estimated precision badges).

## Components

### Buttons
Primary (accent fill), secondary (surface with strong line), ghost (text), danger (soft coral). 36 px (28 small). Every action button names its action ("Accept and write", "Collect usage"), never "OK". Busy shows a spinner in place of the icon and keeps the label. Mutating actions end with "…" when a preview dialog follows.

### Chips
Top-bar status chips: glyph in a tinted circle, quiet label, strong value ("Setup · 1 to check"). They link to the screen that explains them.

### Cards / Containers
Fixed anatomy: header (title, optional count, freshness, actions), body, footer (link and the CLI command behind the card, copyable). Built-in loading (skeleton shaped like content) and error states. Cards are never nested; inner groups use `--surface-2` tiles without borders.

### Inputs / Fields
Sunk surface, strong hairline, accent focus with a soft accent halo. Segmented controls for small exclusive choices (theme, density, accent, preset, size, filter).

### Navigation
Rail with icon and label, grouped Work / Observe / System; current item tinted with the accent; badge in gate orange for waiting proposals. Command palette (Ctrl+K) for everything; `g` + letter jumps; `?` lists shortcuts.

### Week route (signature)
SVG quadratic arc; stations at days, radius from √credits; values above, day names below; travelled part solid accent and drawn once on arrival (1.1 s ease-out); remainder dashed; aircraft at now. Has a full text alternative.

### Departures board (signature)
A real table on a night panel in both themes. Columns Time, Routine, Runner, Status, Remark (Runner hides under 960, Remark under compact). Flaps: two-tone halves with a hinge line; status words in board colours; a three-step flip once when a value appears or changes.

### Arc gauge
180° arc with a target tick, value and caption in text below. Tone from the verdict (met ok, not met warn, not enough data neutral).

### Diff view
Per file: verb ("Adds to", "Creates", "Removes from"), path, +/− counts; lines with a mark column, tinted add and remove rows, and screen-reader prefixes.

### Overlays
Confirm-with-preview dialog (modal: protects a change), drawer (details on demand, from the right), palette (top), toasts (bottom right, with an optional follow-up such as "Apply now").

### Motion
150–320 ms, exponential ease-out. One authored arrival: the route draws, the aircraft fades in, the flaps flip. Everything else is state feedback (hover, press, dialog entrance). `prefers-reduced-motion` sets every duration to 0 and removes the arrival.

### Accessibility
WCAG 2.2 AA in both themes (body ≥ 4.5:1, large and graphics ≥ 3:1); visible focus ring (2 px ground gap + 2 px accent); skip link; focus moves to the page on navigation; every chart has a text alternative; tables are real tables; dialogs use native `<dialog>`; no information by colour alone.

## Do's and Don'ts

### Do:
- Read semantic tokens (`--text-2`, `--accent`, `--surface-2`) in screens; primitives only inside `tokens.css`.
- Label every number with its unit and `exact` or `estimated`, and every card with its freshness.
- Show the CLI command behind a view.
- Preview every change and say how to undo it.
- Keep the first screen to six blocks; put details in a drawer.

### Don't:
- Don't add a second accent, gradients on text, glass, glows or decorative motion.
- Don't use orange for anything but "needs you".
- Don't put a label above a heading, or numbers in sans.
- Don't nest cards or use same-size icon cards as page structure.
- Don't copy the Example Org wordmark, the a licensed brand font font or any reference dashboard.
