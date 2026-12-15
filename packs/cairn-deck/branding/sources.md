# Cairn deck brand sources

All Cairn deck assets in this folder are first-party, repository-sourced material, identity
**Waymark** (the same identity as the Cairn Hub). Apply this priority when visual facts disagree:

1. `hub/ui/styles/tokens.css` for implemented colours, type stacks, motion curves and theme roles.
2. `hub/ui/components/icons.mjs` for the exact Cairn mark and wordmark geometry and the waymark
   glyphs.
3. `DESIGN.md` for the visual-system intent, named usage rules and product voice.
4. `README.md`, `PRODUCT.md` and `docs/ARCHITECTURE.md` for product and architecture claims.

The values in `brand.json` are transcribed from the first three sources. In particular:

- Slate, survey paper, quartz and ink, lichen (moss on paper), blaze, the status colours (jade,
  amber, rose and their deep variants for paper), the data series (tarn, heather, ochre) and the
  stone tones come from `hub/ui/styles/tokens.css`.
- The fonts are Geologica (variable, `@fontsource-variable/geologica` 5.3.1) and IBM Plex Mono
  400/500 (`@fontsource/ibm-plex-mono` 5.3.2), both under the SIL Open Font License 1.1. The
  `.woff2` files in `theme/fonts/` are the same files as `hub/ui/fonts/` (versions and SHA-256 in
  `vendor/LICENSES.md`); the OFL texts sit next to them and must ship with them. The system stacks
  follow as fallbacks. No CDN and no other web font.
- `logos/mark.svg`, `logos/mark-duotone.svg`, `logos/wordmark.svg` and `logos/app-icon.svg` are the
  identity's own files. The `CairnMark.vue` and `Wordmark.vue` geometry equals `CairnMark` and
  `Wordmark` in `hub/ui/components/icons.mjs`. The wordmark is lettering outlined from Geologica
  (artwork, not a font file).
- The voice follows `DESIGN.md` (plain, calm, specific; metaphor in visuals, not in copy) and the
  presenter's source-backed presentation rules.

## Tokens, musts and defaults (`cairn.branding/2`)

- `cairn.tokens.json` holds the colours, the three font stacks, the radius scale and the named
  motion (durations and cubic-Bézier curves: shift, lift, settle, trail) as design tokens (Design
  Tokens Format Module 2025.10). Each colour is the structured sRGB value with its `hex` fallback;
  the hex is the value from `tokens.css`, and the components are that hex divided by 255.
  `cairn brand tokens cairn-deck --css` prints them as the `--brand-*` block that opens
  `theme/styles/index.css`; the theme reads its roles from that block.
- `musts` come from `docs/PACK-CAIRN-DECK.md` ("Presentation rules"), from `DESIGN.md` ("One accent,
  one alarm", the Do's and Don'ts, and WCAG AA for body text) and from the facts above (shipped OFL
  fonts only, the logos as shipped, the mark on the cover and closing). Each must names its source.
  The `no-back-references` rule was given by the Cairn owner for every deck. The contrast pairs are
  checked on both grounds (slate and survey paper).
- `defaults` are the theme's own: the layouts a deck usually starts from and the 16:9, 960-wide,
  dark canvas declared in `theme/package.json` (light is supported with `colorSchema: light`).
- `engines.slidev` points at `theme/`. The pack requires the Slidev version the theme README pins.

Source priority is intentionally local and implementation-first because this pack is a first-party
Cairn deck system. No organisation-specific assets, licensed fonts other than the two OFL families
above, photography or restricted imagery are included or referenced. Do not add them to this pack.

- The `identity` block of `brand.json` (Waymark, signatures, motion, avoid) is the deck reading of
  the hub identity: each section is a cairn and each idea a stone, contour lines are the texture,
  trail blazes are the status glyphs. The motion curves and durations are the hub's; decks use the
  same names, with settle reserved for stones and trail for lines that draw themselves.

## Unresolved brand facts

- `TBD - no product-specific presentation photography or illustration library is defined.`
- `TBD - no deck knobs (density, motion, accent choice), moods or freedom rules are defined; brand.json leaves "knobs", "freedom" and "variety" out rather than inventing them.`

Last verified against this repository: 2026-12-15.
