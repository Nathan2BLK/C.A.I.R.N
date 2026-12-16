# Cairn layout library

The theme's identity is **Waymark**: a talk is a trail of cairns. Each section is a cairn the room
walks past, and each idea is a stone set on it, so the deck literally builds up. Slate (dark) or
survey paper (light) is the ground, contour lines of a survey map are the only texture, and painted
trail blazes are the status glyphs. Lichen marks where you are; blaze orange marks the one thing to
remember, at most once per slide.

Every layout has a sheet: what it is for, how much it holds, and how it moves. Capacities are
tested: `gallery.md` fills every layout to its stated capacity and `tools/deck-check.mjs` fails when
anything overflows or runs into the trail.

## Type, colour and texture (all layouts)

- **Geologica** for everything, numbers included (tabular figures). Headlines and big figures use
  sharpness 100, the split-stone cut; body text stays at 0. **IBM Plex Mono** only for code, paths
  and commands. Both are in `fonts/` under the SIL OFL 1.1.
- Sentence case everywhere: no all-caps labels, no tracked-out eyebrows, no middle-dot strings.
- One accent (lichen, moss on paper) for where you are and what is new; one alarm (blaze) for the
  one thing to remember. Status colours (jade, amber, rose) only with a waymark and a word.
- Contour lines only on the cover, sections, quotes and the closing. Stones only where they mean
  something: an idea, a section, a step, a period.
- `colorSchema: dark` (slate, the default) or `light` (survey paper, for bright rooms).

## Motion rules (all layouts)

Motion exists for three jobs only:

1. **Reveal in speaking order.** One click = one idea the speaker is about to say. Never reveal
   something the speaker will not talk about.
2. **Link states.** Show that B comes from A: the trail line advances, the before side steps back,
   a stone lands on the one below.
3. **Mark sections.** The section slide paints its blaze and the trail shows how far the room is.

Four named curves, from the hub's identity:

| Name | Curve | Duration | Used for |
|---|---|---|---|
| shift | `cubic-bezier(0.22, 1, 0.36, 1)` | 180 ms | a past step stepping back, a tint |
| lift | `cubic-bezier(0.2, 0.8, 0.2, 1)` | 280 ms | a click reveal: rise 8 px and fade in |
| settle | `cubic-bezier(0.3, 1.25, 0.5, 1)` | 420 ms | a stone set down: 7 px drop, 4 % overshoot, no bounce back |
| trail | `cubic-bezier(0.65, 0, 0.35, 1)` | 900 ms | a line drawing itself, once |

Stones land 60 ms apart. Nothing loops, spins, zooms or types itself. `prefers-reduced-motion` sets
every duration to 0 and removes the keyframes. Static renders (export, overview, print) always show
the final state.

## Sheets

### cover

- **Purpose:** title, promise and speaker. A contour landscape with a cairn of lit stones (drawn like the hub's) on the summit.
- **Capacity:** title up to 8 words (3 lines), one subtitle line, a byline of up to 3 short parts.
- **Motion:** the ridge draws itself, then the mark's four stones settle bottom-up, once.
- **API:** frontmatter `label` (what this is, next to the wordmark: "Managers' briefing"), `byline`
  (parts separated by commas, each shown on its own: "A 30-minute walk-through, For team
  managers, December").

### trail-map

- **Purpose:** the agenda, as a trail. Every section is a cairn on a rising ground line, its stones
  the slides of that section, labelled with its chapter and title. The next section has the lichen
  capstone.
- **Capacity:** 2-5 sections (computed from the `section` slides); headline up to 6 words.
- **Motion:** the ground line draws itself, then each cairn's stones settle, left to right.
- **API:** frontmatter `minutes` (optional, one number per section, shown above each cairn),
  `kicker` (default "The trail today"). Never typed: titles and stone counts come from the deck.

### section

- **Purpose:** a stop on the trail; tells the room a new part starts and how far it has walked.
- **Capacity:** title up to 7 words. No body text.
- **Motion:** the blaze is painted (grows upward), the walked line draws, the current cairn's
  stones settle.
- **API:** frontmatter `chapter` (short name shown on the trail). "Part 2 of 4" is computed, never
  typed. Walked sections are stones, the current one has the lichen capstone, the rest are dashed.

### statement

- **Purpose:** one sentence that carries a whole idea. Use for the thesis and for turning points.
- **Capacity:** headline up to 12 words, optional one-line support (max ~25 words).
- **Motion:** none. Its impact is the empty space.
- **API:** wrap the one decisive word or phrase in `<mark>` (blaze).
- **Avoid:** two statements in a row; bullet lists.

### quote

- **Purpose:** an anecdote or a quote, told big: the human moment that makes the problem real.
- **Capacity:** quote up to about 30 words; one context line; who (a role); one line after.
- **Motion:** none.
- **API:** slot = the quote; frontmatter `context` (when and where), `who` (a role, never a name
  without consent), `where` (team or moment), `after` (what it shows, one line).

### big-number

- **Purpose:** one figure the room should repeat after the meeting.
- **Capacity:** a number up to 4 characters plus a short suffix; headline up to 8 words; two
  sentences of context; a source.
- **Motion:** the number counts up once when the slide opens (final value in exports).
- **API:** frontmatter `value`, `decimals`, `prefix`, `suffix`, `unit` (what is measured and
  against what, in plain words), `source` (where it comes from, in plain words).
- **Avoid:** a number without what it is compared with.

### trail-number

- **Purpose:** one figure and the trail that led to it: growth, a trend, a steady saving.
- **Capacity:** a number up to 4 characters; headline up to 8 words and one sentence; a series of
  3-12 points with a short label each.
- **Motion:** the number counts up, the ground line draws through the series, then one stone
  settles on each point; the latest stone is lichen. Values are labelled only at the first, the
  last and the extremes.
- **API:** frontmatter `value`, `decimals`, `prefix`, `suffix`, `unit`, `series` (numbers, oldest
  first), `labels` (one per point), `seriesUnit` (word after the labelled values), `source`.

### before-after

- **Purpose:** contrast two worlds: the usual way and the new way.
- **Capacity:** headline up to 10 words; 3-4 items per side, each up to 2 lines.
- **Motion:** click 1 reveals "after"; "before" steps back (dimmed, struck through). Say the
  before side first.
- **API:** frontmatter `beforeLabel`, `afterLabel`; slots `::before::`, `::after::`.

### cost-compare

- **Purpose:** the same work at two costs: the usual way in stone, the new way in lichen, each bar
  split into its parts like rock strata; the difference is the blaze figure.
- **Capacity:** headline up to 8 words and one sentence; 1-4 parts per side, labels up to 4 words.
- **Motion:** click 1 sets the new bar down; click 2 shows the difference, counted up. Say the
  usual way first.
- **API:** frontmatter `unit` (what is counted), `before` and `after`:
  `{ label, value, parts: [{ label, value }] }` with parts listed from the bottom and adding up to
  the value, `source`. The percentage is computed, never typed.

### stack

- **Purpose:** a model built from foundations up (principles, layers, a method). The signature
  Cairn layout: the deck literally builds a cairn.
- **Capacity:** 3-5 stones; each title up to 2 words and detail up to 8 words; headline up to 6
  words and one sentence.
- **Motion:** one stone per click, settling onto the one below; the newest stone is lichen.
- **API:** frontmatter `stones: [{ title, detail }]`, listed from the bottom.

### journey

- **Purpose:** a real story told as steps on a line: an anecdote, a request's path, a timeline.
- **Capacity:** 3-6 steps; time up to 6 characters, title up to 5 words, detail up to 8 words;
  optional outcome sentence.
- **Motion:** one step per click; the walked line advances, past steps are stones, the current
  step is lichen, later steps wait dashed at 35 %. The outcome (blaze) appears last.
- **API:** frontmatter `steps: [{ time, title, detail }]`, `outcome`.

### waterfall

- **Purpose:** where something goes: credits, time, cost. Start total, the cuts, the result.
- **Capacity:** 3-6 bars; labels up to 6 words.
- **Motion:** the start bar shows first; each click adds one cut (dashed: no longer spent), then
  the result in lichen with its value in blaze.
- **API:** frontmatter `unit`, `bars: [{ label, value, kind: total | cut | result }]`, `source`.
  Cuts are positive amounts removed from the running total. Check the arithmetic: the result must
  equal the total minus the cuts.

### spotlight

- **Purpose:** walk one diagram zone by zone without redrawing it.
- **Capacity:** one diagram (image, Mermaid or HTML) in the `::canvas::` slot; 2-5 zones; notes up
  to 8 words.
- **Motion:** click 0 shows the whole picture; click n veils everything except zone n and shows
  its note.
- **API:** frontmatter `zones: [{ x, y, w, h, note }]` in percent of the stage. Quote a note that
  contains a comma (`note: "Inputs, then outputs"`): unquoted, YAML cuts it into an extra key, and
  the layout logs a console error for any key other than `x`, `y`, `w`, `h`, `note` (the image test
  fails on it).

### architecture

- **Purpose:** three boxes in a row, linked: inputs, system, outputs. The middle one has the
  lichen edge.
- **Capacity:** each box a heading and up to 3 lines.
- **Motion:** boxes appear left to right, one per click.
- **API:** slots `::left::`, `::center::`, `::right::`; frontmatter `kicker`.

### evidence

- **Purpose:** a claim next to its proof.
- **Capacity:** headline, up to 4 bullets of up to 2 lines, a source card of up to 4 lines.
- **Motion:** none, unless the bullets use `v-click`.
- **API:** slot `::source::`; frontmatter `kicker`.

### default

- **Purpose:** everything else.
- **Capacity:** headline and up to 5 one-line bullets, or a short code block.
- **API:** frontmatter `kicker` (small label above the headline, default `Cairn`). A bullet that
  starts with a status (`<span class="cairn-status"><Waymark kind="ok" /> Week 1:</span> ...`)
  loses its stone marker.

### closing

- **Purpose:** what to remember and the one ask. The mark stands on the summit: the trail is done.
- **Capacity:** headline, 3 numbered takeaways of one line each (shown as stones, the last one
  lichen), one ask.
- **Motion:** the mark's stones settle once; the ask is blaze, with the "needs you" waymark.
- **API:** frontmatter `ask`.

## Every slide

- Frontmatter `trail: false` hides the progress trail (for a full-bleed image, for example). The
  trail is a path of small cairns, one per section: walked in lichen, the rest dashed.
- `<mark>` or `.cairn-key`: the one thing to remember, at most once per slide.
- `<Source text="..." />`: where a number or fact comes from, in plain words.
- `<CountUp :to="42" suffix="%" />`: a counting number inside any slide.
- `<Waymark kind="ok | check | problem | needs | info | pending" />`: a status glyph from trail
  blazes (two bars, bent bar, X, filled square, ring, hollow bar); always followed by a word.
- `<CairnPile :count="3" state="current" />`: a small cairn (past, current, ahead or plan).
- `<CairnMark />`, `<Wordmark />`: the logos, exactly as in `../logos/`. Never redraw them.
- `<Contours />`: contour lines around an off-canvas summit (cover, sections, quotes, closing only).

## Adding a layout

Write the sheet first (same shape as above), then the Vue file, add a slide filled to capacity to
`gallery.md`, and run the image test:

```console
node packs/cairn-deck/tools/deck-check.mjs packs/cairn-deck/branding/theme/gallery.md
```
