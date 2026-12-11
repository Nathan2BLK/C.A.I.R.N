# Cairn deck pack

`cairn-deck` is an opt-in core branding pack for Cairn architecture presentations. It gives the
existing `presenter` agent a first-party visual system and a reusable Slidev theme. It is off by
default and requires the `creative` pack, which supplies `presenter`.

```sh
cairn pack enable cairn-deck
cairn install --apply
```

Enabling the pack also enables its `creative` dependency. The pack contributes no agents or skills and
does not alter the tool rendering. When `cairn-deck` is disabled, `presenter` keeps the neutral
default. An organisation pack's branding behaves as before when it is the only branding pack
enabled; if both branding packs are selected, the core `cairn-deck` contribution has precedence.

## Brand model

`branding/brand.json` is a `cairn.branding/2` brand and the reference example of that format (see
[the extension model](SPEC.md#branding)). It keeps every colour, font, logo note and the voice of
the earlier file and adds only what the repository states:

- **Design tokens** in `branding/cairn.tokens.json`: the thirteen colours and three font stacks, in
  the Design Tokens Community Group format. `cairn brand tokens cairn-deck --css` prints them as
  CSS variables (`--brand-color-vivid-sky`, `--brand-font-primary`, ...); their values equal the
  theme's own `--cairn-*` variables.
- **Musts**, each with its source: source-backed claims, one message per slide, no back-references
  (below), diagrams that carry meaning, sentence case and left alignment, one accent and one alarm
  colour, system fonts only, AA contrast for text on the night surfaces (checked on the brand's
  own colour pairs), and no invented wordmark.
- **Defaults**: the five layouts and the dark 16:9 canvas of the theme.
- **Engines**: `slidev` points at `theme/`.

No knobs, moods or freedom rules are defined yet: the repository states none, so the brand leaves
those sections out instead of inventing them (`branding/sources.md` lists them as unresolved).

```sh
cairn brand show cairn-deck    # the card presenter loads, under 300 words
cairn brand check cairn-deck
```

## Required tools

The pack declares what its theme needs in `pack.json` (`requires.engines`): Slidev `>=53.2.1 <54`
(the version the theme README pins), Node.js `>=22.22.0` (what that Slidev asks for) and,
optionally, Playwright's Chromium for export and for looking at the rendered slides. Cairn installs
none of them. With the pack enabled, `cairn doctor` shows which are ready and prints the install
commands for your system. The pinned `npm exec` commands of the theme README need no installed
Slidev; doctor only sees an installed one, so it can report Slidev as missing while those commands
work.

## Included theme

The redistributable theme is in `packs/cairn-deck/branding/theme/`. Its identity is a **night
trail**: sections are cairns (stops) on a path, a thin progress trail at the bottom of each slide
shows where the audience is, numbers are set in mono, and orange marks the one thing to remember.
It provides:

- 13 layouts: `cover`, `section`, `statement`, `big-number`, `before-after`, `stack`, `journey`,
  `waterfall`, `spotlight`, `architecture`, `evidence`, `default` and `closing`, each with a sheet
  (purpose, capacity, motion, API) in `LAYOUTS.md`;
- components `CairnMark` (exact internal geometry from `hub/ui/components/icons.mjs`), `Trail`,
  `CountUp` and `Source`;
- motion only to reveal in speaking order, link two states or mark a section, with reduced-motion
  and static-export fallbacks;
- a dark, 16:9 visual system based on `hub/ui/styles/tokens.css`, local/system font stacks only;
- `example.md` (smoke deck) and `gallery.md` (every layout filled to capacity).

## Image test

`packs/cairn-deck/tools/deck-check.mjs <deck.md>` builds a deck with the pinned Slidev CLI, walks
every click of every slide in Chromium at 960x540, saves one PNG per step and fails on overflow,
content running into the progress trail, or a runtime error. It needs Playwright with Chromium.

No official Cairn wordmark, web font, licensed font, image library or third-party visual asset is
shipped. The current mark and wordmark are explicitly documented as provisional or TBD in
`branding/sources.md`.

## Presentation rules

No private codes or reference numbers on slides: name things in words; acronyms the audience
already uses are fine. Every metric, date, status and technical claim must point to a repository or supplied source.
Missing evidence is marked `TBD - requires validation`, not filled with an estimate. Keep one
message per slide, use diagrams for structure or data rather than decoration, and retain sentence
case and left-aligned content.

A deck never defines private codes or reference numbers early and then refers back to them later:
an audience cannot scroll back and loses the thread. Say the thing again in words. Acronyms and
abbreviations the audience already shares are fine.

These rules are the `musts` of `branding/brand.json`.

See `branding/sources.md` for source priority and `branding/theme/README.md` for pinned, clean
checkout build and PNG export commands. Export requires Playwright's Chromium browser.
