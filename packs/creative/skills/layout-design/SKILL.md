---
name: layout-design
description: Create or change a slide layout in a deck theme - sheet first (purpose, capacity, motion, API), then the layout, then a gallery slide filled to capacity and the image test. Use when no existing layout fits a slide's job or a theme needs a new signature layout.
---

# Layout design

Input: the slide's job (what the audience must see or understand), the theme to extend (for
example `packs/cairn-deck/branding/theme`) and its `LAYOUTS.md`. Used by `designer`, and by
`presenter` for a small variant.

## Workflow

1. **Check the library and the brand.** Load `cairn brand show <pack>` (musts, knobs, freedom) and
   read `LAYOUTS.md`. If a sheet's purpose covers the job, reuse it, with a
   frontmatter option if needed. A new layout must do a job no other layout does.
2. **Write the sheet first**, in `LAYOUTS.md`, in the same shape as the others:
   - Purpose: the job, in one sentence.
   - Capacity: maximum items and words per element (headline, items, labels).
   - Motion: what each click reveals and which of the three jobs it serves (reveal in speaking
     order, link states, mark a section). "None" is a valid answer.
   - API: frontmatter keys and slots, with types.
   - Avoid: when not to use it.
3. **Build the layout** (`layouts/<name>.vue` for Slidev):
   - Data-driven: lists come from frontmatter, so capacity is visible and testable.
   - Clicks registered inside the layout (`v-click` on generated items) so the author writes no
     click markup.
   - Static renders (export, overview, print) show the final state; `prefers-reduced-motion` means
     no motion. Use the theme's motion variables (duration, easing), never literal timings.
   - Only brand tokens (`cairn brand tokens <pack> --css`): colors, type, radii. No new accent,
     gradient, glow or shadow; a new layout is an improvisation, so it stays inside `freedom`.
   - Keep the theme's progress trail and its bottom safe zone.
4. **Add a gallery slide** in the theme's gallery deck, filled to the sheet's stated capacity
   (longest realistic words, maximum items).
5. **Run the image test** (for the Cairn theme:
   `node packs/cairn-deck/tools/deck-check.mjs <theme>/gallery.md`). It walks every click, saves a
   PNG per step and fails on overflow, content in the trail zone or a runtime error. Look at the
   PNGs of the new layout at every click: alignment, hierarchy, the eye's path. Fix and rerun until
   it passes.
6. **Update** the theme README's layout list and, if the theme has one, its contract test.

## Rules

- No layout without a sheet, a capacity-filled gallery slide and a passing image test.
- A layout never contains content (no product claims, numbers or names); content comes from the
  deck.
- Prefer one strong idea per layout over many options.
