---
name: Cairn Hub
description: Waymark. A trail-and-survey-map control panel for one person's AI work, local to the laptop.
colors:
  slate-ground: "#151b1e"
  slate-surface-1: "#1c2428"
  slate-surface-2: "#232c31"
  slate-surface-3: "#2b363c"
  slate-raised: "#2f3b41"
  slate-sunk: "#11171a"
  rail-slate: "#0f1416"
  quartz-ink: "#e9e7e0"
  slate-text-2: "#bcc3c0"
  slate-text-3: "#9da8a4"
  lichen: "#c9d66b"
  lichen-strong: "#d5e08a"
  moss: "#4e6212"
  tarn: "#79b8cc"
  heather: "#c9a0c4"
  ochre: "#d9a066"
  blaze: "#ff8a4c"
  blaze-light: "#a63b0a"
  ok-jade: "#6ccb9e"
  warn-amber: "#e8b04a"
  error-rose: "#f68a86"
  paper-ground: "#e6eae6"
  paper-surface-1: "#f7f8f4"
  paper-surface-2: "#eef1ec"
  paper-raised: "#ffffff"
  paper-sunk: "#e3e8e2"
  slate-ink: "#172024"
  paper-text-2: "#3b484d"
  paper-text-3: "#59676b"
typography:
  display:
    fontFamily: "Geologica, Segoe UI Variable Display, Segoe UI, system-ui, sans-serif"
    fontSize: "2.5rem"
    fontWeight: 600
    lineHeight: 1.05
    letterSpacing: "-0.025em"
    fontVariationSettings: "SHRP 100"
  title:
    fontFamily: "Geologica, Segoe UI Variable Display, Segoe UI, system-ui, sans-serif"
    fontSize: "1.75rem"
    fontWeight: 600
    lineHeight: 1.1
    letterSpacing: "-0.02em"
    fontVariationSettings: "SHRP 100"
  heading:
    fontFamily: "Geologica, Segoe UI Variable Text, Segoe UI, system-ui, sans-serif"
    fontSize: "1.0625rem"
    fontWeight: 600
    lineHeight: 1.25
  body:
    fontFamily: "Geologica, Segoe UI Variable Text, Segoe UI, system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.55
    fontVariationSettings: "SHRP 0"
  small:
    fontFamily: "Geologica, Segoe UI Variable Text, Segoe UI, system-ui, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 400
    lineHeight: 1.45
  figure:
    fontFamily: "Geologica, Segoe UI Variable Display, Segoe UI, system-ui, sans-serif"
    fontSize: "2.25rem"
    fontWeight: 500
    lineHeight: 1.05
    letterSpacing: "-0.03em"
    fontFeature: "tnum, lnum"
  code:
    fontFamily: "IBM Plex Mono, Cascadia Mono, Consolas, ui-monospace, monospace"
    fontSize: "0.9em"
    fontWeight: 400
rounded:
  xs: "2px"
  sm: "4px"
  md: "6px"
  lg: "10px"
  tag: "3px"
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
    backgroundColor: "{colors.lichen}"
    textColor: "#1a2006"
    rounded: "{rounded.md}"
    height: "34px"
    padding: "0 14px"
  button-secondary:
    backgroundColor: "{colors.slate-surface-2}"
    textColor: "{colors.quartz-ink}"
    rounded: "{rounded.md}"
    height: "34px"
  button-ghost:
    textColor: "{colors.slate-text-2}"
    rounded: "{rounded.md}"
    height: "34px"
  card:
    backgroundColor: "{colors.slate-surface-1}"
    rounded: "{rounded.lg}"
    padding: "20px"
  badge:
    rounded: "{rounded.tag}"
    height: "20px"
  rail:
    backgroundColor: "{colors.rail-slate}"
    textColor: "#9aa5a2"
    width: "76px"
  switch:
    width: "34px"
    height: "20px"
    rounded: "{rounded.pill}"
---

# Design System: Cairn Hub ("Waymark")

The source of truth is `hub/ui/styles/tokens.css` (three layers: primitive, semantic, component). This file describes the world those tokens build and the rules for using them. Product facts live in `PRODUCT.md`; the UX study is `docs/hub/UX-STUDY.md`; the developer guide is `hub/ui/CONTRIBUTING-UI.md`.

## Overview

**Waymark.** A cairn is a pile of stones that walkers leave on a mountain trail. Each walker adds one, the pile grows, and the next person can see which way to go. That is what Cairn does: every session leaves a stone (notes, usage, evidence), the brain grows, and the agent team follows the marks. The hub borrows from **trail and survey maps**: paper, contour lines, painted trail blazes, lichen on the stones, slate under them.

- **Dark = slate.** Wet blue-green schist with quartz-white ink. **Light = survey paper.** Cool grey-green map paper (not cream) with slate ink. Two materials, not an inversion.
- **The rail is slate in both themes**, like a stone the paper is pinned to.
- **One accent: lichen** (map lichen grows on cairn stones and dates how long a stone has stood). **One alarm: blaze**, the orange of trail paint, only for "needs you".
- **A control panel, not a dashboard of cards.** Dense, calm, many precise inputs; one instrument strip instead of five cards; details on demand.
- **Signature moments.** The Home **trail** (each day a cairn, each stone a session, the ground rising as the brain grows); the **waylog** for routines (a vertical trail: solid behind you, dashed ahead); **waymark** glyphs for status; meters per tool in each tool's own unit.
- **Avoid:** neon, glass, glow, gradients, purple, navy with electric blue, identical icon cards, cream with terracotta, black with an acid accent.

## Colors

| Role | Slate (dark) | Paper (light) |
|---|---|---|
| ground `--bg` | `#151b1e` | `#e6eae6` |
| surface-1 (panels) | `#1c2428` | `#f7f8f4` |
| surface-2 / -3 | `#232c31` / `#2b363c` | `#eef1ec` / `#e1e6e0` |
| raised (dialogs, drawers, toasts) | `#2f3b41` | `#ffffff` |
| sunk (inputs, logs, routines) | `#11171a` | `#e3e8e2` |
| text / -2 / -3 | `#e9e7e0` / `#bcc3c0` / `#9da8a4` | `#172024` / `#3b484d` / `#59676b` |
| accent (lichen) | `#c9d66b`, ink on it `#1a2006` | moss `#4e6212`, white on it |
| ok (jade) / check (amber) / problem (rose) | `#6ccb9e` / `#e8b04a` / `#f68a86` | `#1d6b48` / `#7d5300` / `#a8292f` |
| needs you (blaze) | `#ff8a4c` | `#a63b0a` |
| rail | `#0f1416` | `#1c2428` |

Every text and status colour passes WCAG AA on every surface of both themes (lowest: text-3 on raised, 4.7:1).

### User accents
The stored values stay `sky`, `lagoon`, `twilight`, `sunrise` (so saved settings keep working); they now mean **Lichen** (default), **Tarn** `#79b8cc`, **Heather** `#c9a0c4`, **Ochre** `#d9a066` (light: `#4e6212`, `#1f6479`, `#7d4a77`, `#8a5414`). With Ochre, "needs you" switches to rose. `--rail-accent` keeps the accent readable on the slate rail in both themes. Users never change status colours, grounds, type or radii.

### Data series
`--series-1..4` = accent, tarn, heather, ochre: one per tool or source. Never the status colours, never added across tools.

`--series-5..8` are the same four hues lighter (a mix with the text colour in the dark theme, with the sunk surface in the light one; both keep 3:1 against the panels). They colour the bands of a strata bar past the fourth, in turn (band 9 takes series 1 again), so a brain with many zones is no longer grey past its fourth. The neutral `--series-muted` is the "Other" band only. The meaning never rests on colour: the bar's accessible name lists every band with its notes, and each band has a tooltip.

### Named Rules
- **One accent, one alarm.** The accent marks where you are and what you can do; blaze marks what needs you. Nothing else is coloured.
- **Never colour alone.** Every status carries a word and a waymark shape.
- **Separation order:** tone first, then hairline (`--line` 9 %, `--line-strong` 17 %, `--line-route` 26 %), then shadow.

## Typography

- **Geologica** (self-hosted, SIL OFL 1.1, `hub/ui/fonts/`): every word and every number. Tabular lining figures everywhere (`--font-numeric` on body), so numbers no longer need a mono font. Variable axes: weight, and **SHRP** (sharpness): 0 for body text, 100 for display sizes and big figures (the split-stone character).
- **IBM Plex Mono** 400/500 (self-hosted, OFL): only code, paths, commands and ids (`--font-code`, `code`, `.code`). **Mono no longer means "number".**
- Fallbacks: Segoe UI Variable then system-ui; Cascadia Mono then Consolas.
- Scale (`--p-text-*`): 11, 12, 13, **14 body**, 17, 22, 28, 40 (greeting, hero figures), 56 (at most once per screen).
- Weights: 400 body, 500 figures, 550 labels and buttons, 600 headings.

### Named Rules
- **Sentence case everywhere.** No all-caps labels, no tracked eyebrows, no label above a heading.
- **Numbers carry their unit in words.** "61 % of this week's limit", "212 of 300 premium requests".
- **Prose up to 62ch.** Body line-height 1.55.

## Layout

- Shell: the slate rail (76 px; 64 px under 1100 px), a sticky top bar (56 px): wordmark and "Hub", search, status signals, the dashed "Sample data" tag, clock, theme, shortcuts.
- Page: max 1680 px, padding 32 px (24 compact). Target 1280–1920 px; degrades cleanly to 900 px.
- Grid gap 16 (12 compact). Rows 40 (32 compact). Controls 34 (30 compact).
- Each screen owns `hub/ui/styles/screens/<screen>.css`; shared pieces live in `components.css`.

## Elevation & Depth

- Stone sits on stone: shadows are short and dark (a 1 px contact line plus one soft drop), never coloured, never a glow.
- `--shadow-1` panels, `--shadow-2` lifted controls, `--shadow-3` only what you hold (dialog, drawer, toast, palette).
- **One bordered level.** A card never contains another framed card (nested `.card` loses its frame). Group inside a card with hairlines, the sunk surface (`.sunk`) or space.

## Shapes

Split stone: small, firm radii (2, 4, 6, and 10 for panels). Counts, badges and tags are 3 px rectangles, not pills. Only switches are fully round. **Dashed means "not yet"**: projections, scheduled routines, tools not found, estimated values, sample data.

## Iconography and waymarks

- Line icons (`Icon`): 24 grid, 1.6 stroke, round caps. No tool brand logos.
- **Mark** (`CairnMark`): four worn slabs (flat, rounded edges, the same stones as the Home trail and the Brains range, from `lib/stones.mjs`), each set a little off the one below; the capstone (`.mark-cap`) takes the accent. **Wordmark** (`Wordmark`): lowercase "cairn" outlined from Geologica 600/SHRP 100, the tittle of the i is the capstone.
- **Waymarks** (`Waymark`, 16 px, always followed by a word):

| Glyph | Meaning | Kind | Tone |
|---|---|---|---|
| two stacked bars | carry on | `ok` | ok |
| bent bar | turn, have a look | `check` | warn |
| cross | wrong way | `problem` | error |
| filled square blaze | needs you | `needs` | attention |
| ring | information | `info` | info |
| hollow bar | scheduled, not found, not yet | `pending` | neutral |

- **Stones** (`Stones`): the stacked-stone motif for empty and loading states; placed stones solid, the top one in the accent, the rest dashed.

## Components

- **Buttons:** primary = lichen slab (one per screen); secondary = raised stone with a hairline; ghost = text until hovered; danger = outlined in rose, filled on hover. Press moves 1 px down. Labels are verbs; the result uses the same verb ("Apply" → "Applied").
- **Status signals (top bar):** waymark, quiet label, strong value. No pill, no box.
- **Badges and tags:** 3 px tags with a waymark and a word; `.tag.is-dashed` for "not yet"; `Precision` = exact (solid) or estimated (dashed).
- **Card:** surface-1, hairline, 10 px radius, display-font title with an optional count and freshness. The terminal command behind a card (`source`) shows in a dashed footer only when Settings › "Show commands" is on.
- **StatStrip:** one instrument with hairline dividers between cells, a route-weight rule on top; figures in Geologica 500 at 36 px with SHRP 100.
- **Meter** (`.meter-bar`): solid fill = use so far; dashed outline = projection; ticks at 25/50/75 % cut in the ground colour; one meter per tool in its own unit, coloured `--series-n`. Never a combined bar.
- **Inputs:** `.input`, `.field-input`, `.field-select`, `textarea.input`: a sunk well with a hairline, accent ring on focus. **Switch:** sunk track, the knob a small split stone that settles. **Segmented:** sunk track, raised selection. **Checkbox:** 3 px square. **Slider:** accent fill, slab thumb.
- **Overlays:** dialog, drawer, palette, toast lift in 8 px and fade (`lift`), on `--surface-raised` with `--shadow-3`. The palette's active row and the rail's current page carry a 3 px accent (lichen) bar: blaze stays the one alarm, for "needs you" only.
- **States:** skeletons in stone tones that breathe slowly; empty states with the stones motif and one action; errors say what happened and how to fix it, with the "wrong way" waymark.
- **Term:** a dotted underline; the definition in the shared tooltip (`.term-tip`, `.has-tip > .tip`).

## Motion

| Name | Curve | Duration | Use |
|---|---|---|---|
| shift | `cubic-bezier(.22,1,.36,1)` | 180 ms | tabs, segmented, row expand, hover tints |
| tap | | 90 ms | press, switch tint |
| lift | `cubic-bezier(.2,.8,.2,1)` | 280 ms | dialog, drawer, toast, palette |
| settle | `cubic-bezier(.3,1.25,.5,1)` | 420 ms | a stone set down: 7 px drop, small overshoot, no bounce back |
| trail | `cubic-bezier(.65,0,.35,1)` | 900 ms | a line drawing itself |

- Utilities in `base.css`: `.settle-in`, `.lift-in`, `.fade-in`, `.trail-draw` (SVG path with `pathLength="1"`), `.grow-x`; stagger with `data-k="0..7"` (60 ms).
- A screen arrives with a short settle (`.route-enter`, keyed by route). The rail's current-page bar settles in.
- One authored arrival per session; nothing loops, nothing animates on a timer (spinners and skeletons excepted).
- `prefers-reduced-motion`: every duration is 0 and charts render in their final state.
- **Lively** (`lib/lively.mjs`, `styles/lively.css`): pointer responses on top of the table above, all under `html.lively`. Primary buttons and `.magnetic` lean up to 4 px towards the pointer (settle back); cards (`.lively-card`, `.card`, `.kpi`) catch a soft accent light at the pointer; switches squash under a press; sliders fill exactly and the thumb grows while dragging. Only on a hovering, fine pointer and without reduced motion; nothing moves without the pointer.
- **Glide** (`useGlide` in `components/controls.mjs`): the marker of a segmented control or a tab bar slides to the chosen item (`--glide-x/-y/-w/-h`, settle curve) instead of jumping; the first placement does not slide.
- **Ticker** (`components/ticker.mjs`, `lib/ticker.mjs`): key numbers count to a new value in 650 ms (ease-out), keeping their shape (decimals, commas, sign, unit); screen readers get the final value at once; still when motion is Still.
- **Tilt and ripple** (lively only): `.lively-card` leans up to 3 degrees towards the pointer; a pressed `.btn` leaves a ring of its own ink from the press point.
- **Hold to confirm** (`HoldButton`): for what cannot be undone, a 900 ms hold (pointer, Enter or Space) fills the button; letting go earlier does nothing.
- **Things** (`lib/things.mjs`, `components/thing-layer.mjs`, `styles/things.css`): one delegated layer for every pack, agent, brain, improvement, session and rail item. A card after 380 ms of rest (90 ms once one was open), Space holds it, arrows walk; the pointer can cross to the card. Right-click or Shift F10 opens one level of actions. Hover shows, click acts; a menu is never the only way to an action. No card or menu animates when a key opened it.
- **Shelf** (`components/shelf.mjs`): a card pulled more than 90 px (or P, or its pin) is kept, four at most, in memory only; a shorter pull springs back. Two of a kind compare; differences carry a filled stone, not colour alone.
- **Span** (`lib/chart-range.mjs`): dragging or Shift and arrows on a per-day chart adds days up, on every chart of the group together.
- **Magnetic stops** (`Slider stops`): a dragged thumb snaps near a mark that means something; arrow keys never snap.
- **Morph** (`lib/morph.mjs`, lively only): a pack's cairn travels from its card to its page on a mouse click.
- **Look** (`lib/look.mjs`, Settings › Appearance): `data-motion` (full, calm = no pointer effects, still = zero durations; the system's reduce-motion is still), `data-text` (root size 93.75 / 100 / 112.5 %), `data-corners` (radius primitives), `data-rail` (icons only: 60 px rail, labels hidden). Components read tokens, never the settings.

## Accessibility

- AA contrast on every surface in both themes; focus ring 2 px accent off a ground-coloured gap.
- Status never by colour alone (waymark shape and word). Every chart has a `<title>` and `<desc>`.
- Keyboard first: skip link, `g` + key navigation, `Ctrl K`, `?` for the shortcuts sheet, focus moves to the page on navigation.

## Do's and Don'ts

### Do:
- Use semantic tokens (`--surface-1`, `--text-2`, `--accent`, `--attention`) and component tokens; primitives only in `tokens.css`.
- Name the tools the person has ("Claude Code", "VS Code with Copilot"), each with its own unit.
- Use dashed for "not yet" and waymarks for status, always with a word.
- Keep one primary action per screen and one bordered level per card.

### Don't:
- Add a second accent, gradients, glass, glow, noise or coloured shadows.
- Use mono for numbers or labels, all caps, tracked eyebrows, middle-dot meta strings, or `→` appended to links.
- Nest framed cards, sum units across tools, or animate on a timer.
- Load anything remote: fonts and icons ship with the hub.
