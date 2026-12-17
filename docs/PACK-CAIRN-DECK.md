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
[the extension model](SPEC.md#branding)). It carries the **Waymark** identity of the Cairn Hub:

- **Colours**: slate (dark ground) and survey paper (light ground), quartz and ink text, lichen as
  the one accent (moss on paper), blaze orange for the one thing to remember, jade, amber and rose
  for status, tarn, heather and ochre for data series, and the stone tones.
- **Fonts**: Geologica for all text and every number (tabular figures, sharpness 100 on headlines)
  and IBM Plex Mono for code only, both shipped in `branding/theme/fonts/` under the SIL OFL 1.1
  with their licence texts, system stacks as fallback.
- **Logos** in `branding/logos/`: the four-stone mark (and a duotone version), the lowercase
  wordmark with its capstone tittle, and the app icon. The theme's `CairnMark` and `Wordmark` are
  the same geometry as the hub's.
- **Identity**: a talk is a trail of cairns, each section a cairn and each idea a stone; contour
  lines are the texture, trail blazes the status glyphs; named motion and what to avoid.
- **Design tokens** in `branding/cairn.tokens.json`, in the Design Tokens Community Group format:
  the colours, the three font stacks, the radius scale and the named motion (durations and curves).
  `cairn brand tokens cairn-deck --css` prints them as CSS variables (`--brand-color-lichen`,
  `--brand-easing-settle`, ...); that output opens the theme's stylesheet, so the theme and the
  tokens cannot drift.
- **Musts**, each with its source: source-backed claims, one message per slide, no back-references
  (below), diagrams that carry meaning, sentence case and left alignment, one accent and one alarm,
  the shipped fonts only, AA contrast for text on slate and on paper (checked on the brand's own
  colour pairs), the logos as shipped, the mark on the cover and closing, and purposeful motion.
- **Defaults**: the layouts a deck starts from and the dark 16:9 canvas of the theme.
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

Cairn's registry now also holds *install recipes* for these tools, as data: Slidev `53.2.1` (npm, the
version the theme is pinned to) and Playwright `1.57.0` with its Chromium (npm, then the browser). They
are what a later release will propose, one confirmed step at a time. In this release they install
nothing and doctor does not read them: the install commands above are still the way. See
[Install recipes](SPEC.md#install-recipes-data-nothing-runs).

## Included theme

The redistributable theme is in `packs/cairn-deck/branding/theme/`. Its identity is **Waymark**: a
talk is a trail of cairns. The cover is a contour landscape with a cairn of lit stones on the summit, each
section slide paints a trail blaze and shows the trail walked so far (one cairn per section, its
stones the slides of that section), the stack layout builds a cairn of worn stones that settle one
by one, and a thin progress trail of small cairns at the bottom of each slide shows where the room
is. Lichen marks where you are; blaze orange marks the one thing to remember, at most once per
slide. It provides:

- 17 layouts: `cover`, `trail-map`, `section`, `statement`, `quote`, `big-number`,
  `trail-number`, `before-after`, `cost-compare`, `stack`, `journey`, `waterfall`, `spotlight`,
  `architecture`, `evidence`, `default` and `closing`, each with a sheet (purpose, capacity,
  motion, API) in `LAYOUTS.md`. Four are made for a managers' talk: `trail-map` (the agenda,
  computed from the sections), `trail-number` (a figure and the trail that led to it),
  `cost-compare` (the same work at two costs, the difference computed) and `quote` (an anecdote,
  told big);
- components `CairnMark` and `Wordmark` (the hub's geometry), `CairnPile`, `Contours`, `Waymark`
  (status glyphs from trail blazes), `Trail`, `CountUp` and `Source`;
- motion only to reveal in speaking order, link two states or mark a section, with four named
  curves (shift, lift, settle for stones, trail for lines), reduced motion meaning none, and
  exports showing the final state;
- slate (dark, default) and survey paper (`colorSchema: light`) themes from the brand tokens;
- `example.md` (a 30-minute managers' deck about Cairn that uses every layout) and `gallery.md`
  (every layout filled to capacity).

## Image test

`packs/cairn-deck/tools/deck-check.mjs <deck.md>` builds a deck with the pinned Slidev CLI, walks
every click of every slide in Chromium at 960x540, lets the arrival animations finish, saves one PNG
per step and fails on overflow, content running into the progress trail, or a runtime error.
It needs Playwright with Chromium: it looks in the current folder, then in `~/.cairn-playwright`
(`CAIRN_PLAYWRIGHT_DIR` picks another folder), and when it finds none it prints the one-time install
command for that folder.

The only third-party files shipped are the two OFL font families, with their licences. No
photography, illustration library or other licensed asset is included.

### Known traps

- **Windows path.** Slidev reads an absolute theme path (`C:\...`) as a package name and fails. The
  image test passes the theme relative to the deck's folder (`./../theme`); a deck on another drive
  than the theme gets a clear error. In your own `slides.md`, write `theme: ./relative/path` too.
- **Comma in a zone note.** In `spotlight` frontmatter, an unquoted note with a comma is cut into an
  extra key and the rest is lost. Quote it: `note: "Inputs, then outputs"`. The layout logs a
  console error for any unknown key, so the image test fails on it.
- **Playwright folder.** Install it once, not in every deck folder:
  `npm install --prefix ~/.cairn-playwright playwright-chromium@1.57.0` then
  `npm exec --prefix ~/.cairn-playwright -- playwright install chromium`.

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
