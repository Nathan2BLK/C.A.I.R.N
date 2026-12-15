# Cairn Slidev theme

First-party Slidev theme for Cairn presentations, identity **Waymark**: a talk is a trail of
cairns, each section a cairn and each idea a stone set on it. Slate (dark, default) or survey paper
(light, `colorSchema: light`), lichen for where you are, blaze orange for the one thing to
remember, contour lines as the only texture and trail blazes as status glyphs. Colours, fonts and
motion curves come from `../cairn.tokens.json` (the `--brand-*` block at the top of
`styles/index.css`); the mark geometry is the hub's (`hub/ui/components/icons.mjs`).

Layouts: `cover`, `trail-map`, `section`, `statement`, `quote`, `big-number`, `trail-number`,
`before-after`, `cost-compare`, `stack`, `journey`, `waterfall`, `spotlight`, `architecture`,
`evidence`, `default` and `closing`. Each one has a sheet (purpose, capacity, motion, API) in
`LAYOUTS.md`. Components: `CairnMark`, `Wordmark`, `CairnPile`, `Contours`, `Waymark`, `Trail`,
`CountUp` and `Source`; shared shapes (seeded stones, contour rings, ground lines, the section
trail) are in `utils/shapes.ts`.

Fonts: `fonts/` ships Geologica (variable, Latin and Latin Extended) and IBM Plex Mono 400/500 as
`.woff2`, both under the SIL Open Font License 1.1; the licence texts (`fonts/OFL-*.txt`) must
travel with them. They are the same files as `hub/ui/fonts/` (versions and hashes in
`vendor/LICENSES.md`). No CDN, no other web font.

`example.md` is a 30-minute managers' deck about Cairn itself that uses every layout (its figures
are examples, marked to be validated); `gallery.md` shows every layout filled to its stated
capacity and is the deck used by the image test.

## Build

From the Cairn repository root, with a pinned Slidev invocation (no global Slidev or repository
dependency):

```console
npm exec --yes --package=@slidev/cli@53.2.1 -- slidev build packs/cairn-deck/branding/theme/gallery.md --theme packs/cairn-deck/branding/theme
```

## Image test

`packs/cairn-deck/tools/deck-check.mjs` builds a deck, walks it like a presenter (every click of
every slide) in Chromium at 960x540, saves one PNG per step and fails on overflow, content running
into the progress trail, or a runtime error. It needs Playwright with Chromium once:

```console
npm exec --yes --package=playwright-chromium@1.57.0 -- playwright install chromium
node packs/cairn-deck/tools/deck-check.mjs packs/cairn-deck/branding/theme/gallery.md --out ./check
```

## PNG or PDF export

```console
npm exec --yes --package=@slidev/cli@53.2.1 --package=playwright-chromium@1.57.0 -- slidev export packs/cairn-deck/branding/theme/gallery.md --format png --output packs/cairn-deck/branding/theme/export
```

Keep every metric, date, status and technical claim source-backed. Mark missing evidence as
`TBD - requires validation`.
