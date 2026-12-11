---
name: pptx-edit
description: Edit a PowerPoint file someone sent (change text, a slide, a chart's data, add a slide from its own layouts) without breaking its template, then prove what changed with a before and after diff. Use when asked to modify an existing .pptx rather than create a deck.
---

# PPTX edit

Input: the received `.pptx`, the requested change (which slide, what to change) and who owns the
file. Used by `designer` and `presenter`. Requires Python with `python-pptx`: run
`cairn doctor --engines` first and, if it is missing, give the install steps it prints and stop.
LibreOffice is optional, for the rendered check.

## Principles

- **Edit in place, never rebuild.** The file's master, layouts, theme, fonts and placeholders are
  the owner's design system. Regenerating the deck, even "identically", loses them.
- **Work on a copy** (`<name>.edited.pptx`); the original stays untouched.
- **Smallest change** that satisfies the request; leave every other shape, note and animation as it
  is.

## Workflow

1. **Inventory.** List slides with their layout name, every shape's name, type and placeholder
   index, and its text (python-pptx: `Presentation`, `slide.slide_layout.name`, `shape.shape_id`,
   `shape.is_placeholder`, `shape.text_frame`). Save this as the "before" dump.
2. **Locate** the target slide and shapes by their content and layout, and confirm with the user if
   two candidates match.
3. **Edit text through runs**, not by replacing a whole text frame, so fonts, sizes, colors and
   bullets survive: change `run.text` in the existing paragraphs; add a paragraph by copying the
   formatting of its neighbor. Keep text within the shape: if the new text is longer, shorten it
   rather than shrink the font below the template's size.
4. **New slide:** add it from one of the file's own layouts (`prs.slide_layouts`) and fill its
   placeholders; never draw free-floating shapes to imitate the template.
5. **Charts:** replace the data with `chart.replace_data(...)`; keep the chart type and style.
6. **Images:** replace in the same placeholder or at the same position and size.
7. **Diff.** Dump the edited copy the same way and compare it with the "before" dump: only the
   requested slides and shapes may differ. If LibreOffice is available, render both files to PNG
   (`soffice --headless --convert-to pdf`, then one image per page) and look at every changed slide
   for overflow, overlap and font substitution.
8. **Apply `deck-craft`** to the changed slides only, and report other issues without fixing them.

## Rules

- Never remove or reorder slides, masters or layouts unless asked.
- Never introduce a new font, color or logo that is not in the file's theme.
- Animations and transitions of existing shapes stay as they are; a new shape gets none unless
  asked.
- Keep speaker notes; update them only when the request concerns them.

## Output format

1. The edited copy's path.
2. The text diff (slides and shapes changed, before and after).
3. Rendered checks done, or why they could not run.
4. Anything requested that could not be done safely, and why.
