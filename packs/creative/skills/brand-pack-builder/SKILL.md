---
name: brand-pack-builder
description: Build or finish a branding pack (cairn.branding/2 brand.json, design tokens, sources.md, a theme per engine) from brand facts or an extracted draft, so presenter and designer can load it. Use when a deck needs a non-default brand or a pack should ship one.
disable-model-invocation: true
---

# Brand pack builder

Input: brand facts (or the draft folder `brand-extract` produced) and either an existing pack to
add branding to, or a new pack to create (`cairn pack new <id> --kinds branding`). An org's brand
goes in the org's own pack repository, never in a public pack.

## Workflow

1. Gather the facts: name, palette with values, fonts (primary, fallback, unsupported-script
   fallback), logo rules, voice, and the brand's idea. Ask only for a fact that is both missing and
   required. From existing material, run `brand-extract` first.
2. Write `branding/<name>.tokens.json` (DTCG 2025.10): raw palette, semantic aliases (`ink`,
   `paper`, `accent`), font families, and title and body typography when known.
3. Write `branding/brand.json` with `"schema": "cairn.branding/2"`:
   - `name`, `voice`, `logos`, `tokens` (the file name), `identity` (idea, signatures, motion,
     avoid).
   - `musts`: the brand's hard rules in words, with `check` data where it fits; always include
     `no-back-references` (never define a private code early and refer back to it later; shared
     acronyms are fine) and a contrast must for body text.
   - `defaults`, `knobs` (bounded choices such as accent, density, motion), `freedom` (what may be
     invented, and the limits) and `variety` (knobs to rotate, named moods), so two decks of the
     brand do not look identical.
   - `engines`: the `theme` folder or `template` file per engine that implements the brand.
4. Write `branding/sources.md`: each fact's source, its date, the priority when sources disagree,
   and every value marked `TBD - needs brand owner confirmation`.
5. Add `branding/theme/` (Slidev) only when it is redistributable; it reads the tokens through
   `cairn brand tokens <pack> --css`. Add a `.potx` under `branding/assets/` only when the owner
   cleared it for this location. Licensed fonts, wordmarks and restricted imagery stay in the
   target project and are referenced from `sources.md`.
6. Declare the folder (`"contributes": { "branding": "branding/" }`) and the engines the theme
   needs in `requires.engines`.
7. Validate: `cairn brand check <pack>`, `cairn pack validate <folder>`, then read
   `cairn brand show <pack>` as an author would.

## Rules

- Every colour, font and rule traces to a source; unknown values are `TBD`, never guessed.
- Nothing in the pack that is not cleared for redistribution.
- `presenter` and `designer` load a brand only when its pack is enabled; otherwise a neutral theme.

## Output

- Files created and the manifest edit.
- `TBD` facts and what would resolve them.
- Validation commands and results.
