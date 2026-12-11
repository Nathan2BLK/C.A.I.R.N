# Cairn layout library

The theme's identity is a **night trail**: a talk is a trail walked at night. Sections are cairns
(stops) on the path, the trail line at the bottom of each slide shows where the audience is, numbers
are set in mono, and orange marks the one thing to remember (at most once per slide).

Every layout has a sheet: what it is for, how much it holds, and how it moves. Capacities are
tested: `gallery.md` fills every layout to its stated capacity and `tools/deck-check.mjs` fails when
anything overflows or runs into the trail.

## Motion rules (all layouts)

Motion exists for three jobs only:

1. **Reveal in speaking order.** One click = one idea the speaker is about to say. Never reveal
   something the speaker will not talk about.
2. **Link states.** Show that B comes from A: the trail line advances, the before side steps back,
   a stone lands on the one below.
3. **Mark sections.** The section slide and the trail stop say "new part of the talk".

Everything rises and fades in 420 ms with an exponential ease-out. No bounce, spin, zoom, typing
effect or looping animation. `prefers-reduced-motion` sets every duration to 0. Static renders
(export, overview, print) always show the final state.

## Sheets

### cover

- **Purpose:** title, promise and speaker. The Cairn mark builds stone by stone on arrival.
- **Capacity:** title up to 8 words (2 lines), one subtitle line, `byline` (name, date, audience).
- **Motion:** the mark's three stones land bottom-up, once.
- **API:** frontmatter `byline`.

### section

- **Purpose:** a stop on the trail; tells the room a new part starts and how many are left.
- **Capacity:** title up to 7 words. No body text.
- **Motion:** none on the slide; the trail stop fills.
- **API:** frontmatter `chapter` (short name shown on the trail of the following slides). The stop
  number (`02 / 04`) is computed, never typed.

### statement

- **Purpose:** one sentence that carries a whole idea. Use for the thesis and for turning points.
- **Capacity:** headline up to 12 words, optional one-line support (max ~25 words).
- **Motion:** none. Its impact is the empty space.
- **API:** wrap the one decisive word or phrase in `<mark>`.
- **Avoid:** two statements in a row; bullet lists.

### big-number

- **Purpose:** one figure the room should repeat after the meeting.
- **Capacity:** a number up to 4 characters plus a short suffix; headline up to 8 words; two
  sentences of context; a source.
- **Motion:** the number counts up once when the slide opens (final value in exports).
- **API:** frontmatter `value`, `decimals`, `prefix`, `suffix`, `unit` (what is measured, in plain
  words), `source` (where it comes from, in plain words).
- **Avoid:** a number without what it is compared with.

### before-after

- **Purpose:** contrast two worlds: the usual way and the new way.
- **Capacity:** headline up to 10 words; 3-4 items per side, each one line.
- **Motion:** click 1 reveals "after"; "before" steps back (dimmed, struck through). Say the
  before side first.
- **API:** frontmatter `beforeLabel`, `afterLabel`; slots `::before::`, `::after::`.

### stack

- **Purpose:** a model built from foundations up (principles, layers, a method). The signature
  Cairn layout: the deck literally builds a cairn.
- **Capacity:** 3-5 stones; each title up to 3 words and detail up to 8 words; headline up to 8
  words and one sentence.
- **Motion:** one stone per click, landing on the one below; the newest stone is outlined.
- **API:** frontmatter `stones: [{ title, detail }]`, listed from the bottom.

### journey

- **Purpose:** a real story told as steps on a line: an anecdote, a request's path, a timeline.
- **Capacity:** 3-6 steps; time up to 6 characters, title up to 5 words, detail up to 8 words;
  optional outcome sentence.
- **Motion:** one step per click; the line advances, the current step is orange, past steps are
  blue, later steps wait at 35 %. The outcome appears last.
- **API:** frontmatter `steps: [{ time, title, detail }]`, `outcome`.

### waterfall

- **Purpose:** where something goes: credits, time, cost. Start total, the cuts, the result.
- **Capacity:** 3-6 bars; labels up to 6 words.
- **Motion:** the start bar shows first; each click adds one cut, then the result in orange.
- **API:** frontmatter `unit`, `bars: [{ label, value, kind: total | cut | result }]`, `source`.
  Cuts are positive amounts removed from the running total. Check the arithmetic: the result must
  equal the total minus the cuts.

### spotlight

- **Purpose:** walk one diagram zone by zone without redrawing it.
- **Capacity:** one diagram (image, Mermaid or HTML) in the `::canvas::` slot; 2-5 zones; notes up
  to 8 words.
- **Motion:** click 0 shows the whole picture; click n dims everything except zone n and shows its
  note.
- **API:** frontmatter `zones: [{ x, y, w, h, note }]` in percent of the stage.

### architecture

- **Purpose:** three boxes in a row: inputs, system, outputs.
- **Capacity:** each box a heading and up to 2 lines.
- **Motion:** boxes appear left to right, one per click.
- **API:** slots `::left::`, `::center::`, `::right::`; frontmatter `kicker`.

### evidence

- **Purpose:** a claim next to its proof.
- **Capacity:** headline, up to 4 bullets, a source card of up to 3 lines.
- **Motion:** none, unless the bullets use `v-click`.
- **API:** slot `::source::`; frontmatter `kicker`.

### default

- **Purpose:** everything else.
- **Capacity:** headline and up to 5 one-line bullets, or a short code block.
- **API:** frontmatter `kicker` (small label above the headline, default `Cairn`).

### closing

- **Purpose:** what to remember and the one ask.
- **Capacity:** headline, 3 numbered takeaways of one line each, one ask.
- **Motion:** none; the ask is orange.
- **API:** frontmatter `ask`.

## Every slide

- Frontmatter `trail: false` hides the progress trail (for a full-bleed image, for example).
- `<mark>` or `.cairn-key`: the one thing to remember, at most once per slide.
- `<Source text="..." />`: a small source chip under a claim.
- `<CountUp :to="42" suffix="%" />`: a counting number inside any slide.

## Adding a layout

Write the sheet first (same shape as above), then the Vue file, add a slide filled to capacity to
`gallery.md`, and run the image test:

```console
node packs/cairn-deck/tools/deck-check.mjs packs/cairn-deck/branding/theme/gallery.md
```
