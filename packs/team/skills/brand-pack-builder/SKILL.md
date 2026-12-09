---
name: brand-pack-builder
description: Build a branding pack (brand.json, sources.md and optional theme or assets) from brand input or for a project, for presenter to load. Use when a deck needs a non-default brand or a pack should ship one.
disable-model-invocation: true
---

# Brand pack builder

Input: the brand input (colors, fonts, logos, voice, a style guide link or file) and either an
existing pack to add branding to, or a target project that needs its own one-off branding
(for example a Cairn deck for an internal audience).

## Workflow

1. Gather the brand facts from the input: name, color palette (with hex values), fonts (primary,
   fallback, unsupported-script fallback), logo handling rules, and voice/tone guidance. Ask only
   for a fact that is both missing and required.
2. Create `branding/brand.json` with `{ name, colors, fonts, logos, voice }`; keep every value
   traceable to the input (quote the source instead of inventing a hex code or font name).
3. Create `branding/sources.md`: where each fact came from, its priority when sources disagree,
   and the date confirmed.
4. Add `branding/theme/` only for a redistributable Slidev theme or layout override, and
   `branding/assets/` only for logos or imagery the brand owner cleared for redistribution in this
   location. Never place licensed fonts, wordmarks or restricted imagery in a pack; keep those in
   the target project's own `presentation/public/brand-private/` and reference them from
   `sources.md` instead.
5. Declare the folder in the pack manifest: `"contributes": { "branding": "branding/" }`.
6. Validate with `cairn lint definitions`.

## Rules

- Every color, font and voice claim must trace to the brand input; mark an unconfirmed value
  `TBD - needs brand owner confirmation` instead of guessing.
- Keep the pack's branding folder free of anything not cleared for redistribution.
- `presenter` loads a branding pack only when the pack is enabled; a neutral default theme is used
  otherwise.

## Output

- Files created (`brand.json`, `sources.md`, optional `theme/`, `assets/`) and the pack manifest
  edit.
- Facts marked `TBD` and what would resolve them.
- Validation run.
