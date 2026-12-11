# Cairn deck brand sources

All Cairn deck assets in this folder are first-party, repository-sourced material. Apply this
priority when visual facts disagree:

1. `hub/ui/styles/tokens.css` for implemented colors, type stacks, spacing, radii and theme roles.
2. `hub/ui/components/icons.mjs` for the exact Cairn mark geometry and icon drawing rules.
3. `DESIGN.md` for the visual-system intent, named usage rules and product voice.
4. `README.md`, `PRODUCT.md` and `docs/ARCHITECTURE.md` for product and architecture claims.

The values in `brand.json` are transcribed from the first three sources. In particular:

- The night, porcelain, sky, gate-orange and status colors come from `hub/ui/styles/tokens.css`.
- The sans, display and mono font stacks are the local/system stacks in `tokens.css`; no web fonts,
  licensed fonts or third-party font files are included.
- The `CairnMark.vue` geometry is copied from the `CairnMark` function in
  `hub/ui/components/icons.mjs`. `DESIGN.md` calls this mark provisional until an official mark
  exists.
- The voice statement follows `DESIGN.md` ("Calm by default", "task, state and familiar
  affordances always win") and the presenter's source-backed presentation rules.

## Tokens, musts and defaults (`cairn.branding/2`)

- `cairn.tokens.json` holds the same colours and font stacks as design tokens (Design Tokens Format
  Module 2025.10). Each colour is the structured sRGB value with its `hex` fallback; the hex is the
  value from `tokens.css`, and the components are that hex divided by 255. Nothing is added: no
  spacing, radius, motion or typography-scale token is defined for decks yet.
- `musts` come from `docs/PACK-CAIRN-DECK.md` ("Presentation rules"), from `DESIGN.md` ("One accent,
  one alarm", the Do's and Don'ts, and WCAG AA for body text) and from the facts above (system fonts
  only, no wordmark). Each must names its source. The `no-back-references` rule was given by the
  Cairn owner for every deck.
- `defaults` are the theme's own: its five layouts and the 16:9, 960-wide, dark canvas declared in
  `theme/package.json`.
- `engines.slidev` points at `theme/`. The pack requires the Slidev version the theme README pins.

Source priority is intentionally local and implementation-first because this pack is a first-party
Cairn deck system. No organisation-specific assets, licensed fonts, wordmarks, waves or restricted
imagery are included or referenced. Do not add them to this pack.

- The `identity` block of `brand.json` (night trail, signatures, motion, avoid) is a deck-specific
  extension of `DESIGN.md`'s "night departures" metaphor and motion rules (150-320 ms ease-out,
  reduced motion = none). Decks use 420 ms because a room watches from further away than a screen
  user; it is a design decision of this pack, not a fact from another source.

## Unresolved brand facts

- `TBD - no official Cairn wordmark is defined in the repository.`
- `TBD - no product-specific presentation photography or illustration library is defined.`
- `TBD - the exact Cairn mark remains provisional until the repository defines an official mark.`
- `TBD - no deck knobs (density, motion, accent choice), moods or freedom rules are defined; brand.json leaves "knobs", "freedom" and "variety" out rather than inventing them.`

Last verified against this repository: 2026-12-10.
