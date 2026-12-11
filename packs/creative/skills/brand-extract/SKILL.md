---
name: brand-extract
description: Extract a brand from its sources (a website, a brand kit or style guide, an existing deck or template) into a draft cairn.branding/2 folder with design tokens, musts and a source for every fact. Use when a branding pack must be built from material that already exists.
---

# Brand extract

Input: one or more brand sources (a URL, a brand-kit or style-guide file, a `.pptx`/`.potx`, a
theme folder) and the pack that will hold the brand. Used by `designer`, then `brand-pack-builder`
finishes the pack. Extraction is deterministic first: read values from files, never from memory.

## Source priority

Official brand guide, then the official template (`.potx`, master slides), then the live website,
then existing decks. When two sources disagree, keep the higher one and record the conflict in
`sources.md`. A value seen once on one page is a candidate, not a brand fact.

## Workflow

1. **Inventory the sources** with their owner, date and redistribution status. Anything not
   cleared for redistribution (licensed fonts, wordmarks, photos) stays outside the pack: reference
   it from `sources.md` only.
2. **Read the values**, by source type:
   - Style guide: colours with their stated hex or RGB, font families and weights, logo rules,
     voice, do and don't lists. Quote the page.
   - Template or deck (`python-pptx`, or unzip `ppt/theme/theme1.xml`): theme colours
     (`a:clrScheme`), major and minor fonts (`a:fontScheme`), slide sizes, layout names and their
     placeholders. Layout names become candidate `defaults.layouts`.
   - Website: computed colours and fonts of the main elements (a headless browser with Playwright,
     or a dedicated extractor that outputs design tokens, run locally). Keep only values used on
     several pages; drop one-off campaign colours.
   - Existing decks: recurring moves (cover composition, section openers, chart style) become
     candidate `identity.signatures`, not musts.
3. **Write tokens** in `<name>.tokens.json` (DTCG 2025.10): a `color` group with semantic aliases
   (`ink`, `paper`, `accent`) pointing to the raw palette, a `font` group, and `type` tokens for
   title and body when the source states sizes.
4. **Write `brand.json`** with `"schema": "cairn.branding/2"`: `name`, `voice`, `logos`, `tokens`,
   `identity` (idea, signatures, motion, avoid), `musts` only for what a source states as a rule
   (add `check` data where it fits: fonts, contrast, logo, forbidden colours, word limits), and
   always the `no-back-references` must. Add `knobs`, `freedom` and `variety` as proposals marked
   for the brand owner, so decks of this brand can differ.
5. **Write `sources.md`**: each fact, its source and date, conflicts and their resolution, and
   every value marked `TBD - needs brand owner confirmation`.
6. **Check**: `cairn brand check <folder>` until it passes, then `cairn brand show <folder>` and
   read the card as an author would: is it enough to make a recognisable deck?

## Rules

- Never invent a colour, font or rule. Unknown stays `TBD`.
- Never copy a licensed font or a restricted asset into the pack.
- An org brand lives in the org's own pack repository, never in a public pack.

## Output format

1. The branding folder created (brand.json, tokens file, sources.md) and the check result.
2. Facts per source, with conflicts and how they were resolved.
3. `TBD` items and the proposals (knobs, freedom, variety) the brand owner must confirm.
