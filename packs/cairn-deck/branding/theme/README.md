# Cairn Slidev theme

First-party Slidev theme for Cairn presentations, identity "night trail". It uses only
repository-verified system fonts, colors and the exact internal Cairn mark geometry from
`hub/ui/components/icons.mjs`.

Layouts: `cover`, `section`, `statement`, `big-number`, `before-after`, `stack`, `journey`,
`waterfall`, `spotlight`, `architecture`, `evidence`, `default` and `closing`. Each one has a sheet
(purpose, capacity, motion, API) in `LAYOUTS.md`. Components: `CairnMark`, `Trail`, `CountUp` and
`Source`.

`example.md` is a short contract smoke deck; `gallery.md` shows every layout filled to its stated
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
