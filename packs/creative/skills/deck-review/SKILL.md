---
name: deck-review
description: Review a finished or draft deck before it is shown - story and craft, the brand's musts, the image test of every click, and the timing - and return ranked findings without editing. Use before a rehearsal, an export or a handover of any deck.
---

# Deck review

Input: the deck (Slidev source, or a `.pptx` for a received file), its audience, its time slot
and the brand it uses. Used by `presenter` and `designer`. Review only: never edit the deck; return
findings the author fixes.

## Workflow

1. **Brief.** Restate the one idea, the ask, the audience and the slot. If the deck does not make
   them clear, that is the first finding.
2. **Craft.** Run the `deck-craft` review checklist slide by slide, including two checks: a slide
   with no picture that explains it (and no reason for its bullets), and a new word with no
   everyday analogy on its first use.
3. **Brand.** Load `cairn brand show <pack>` and check every must. Machine-checkable ones by data:
   fonts used against `fonts`, colours against `forbidden-colors`, the logo on the layouts it
   requires, words per slide against `max-words`, text and background pairs against `contrast`.
   Rule-only musts by reading. Note any knob value outside its allowed values and any improvisation
   outside `freedom`.
4. **Image test.** Render every click step at 16:9 and look at each image:
   - Slidev with the Cairn theme: `node packs/cairn-deck/tools/deck-check.mjs <deck.md>` (fails on
     overflow, content in the trail zone, runtime errors).
   - Another Slidev theme: `slidev export --with-clicks --format png`.
   - PPTX: LibreOffice headless to PDF, then one image per page.
   If the engine is missing, `cairn doctor --engines` prints how to install it; report the step as
   not run rather than guess.
5. **Timing.** Count spoken words in the notes (or the speech file) per slide, at about 130 words a
   minute, against the slot minus questions.
6. **Sensitivity.** Flag internal names, figures or screenshots that should not leave the audience
   the deck is for.

## Rules

- Each finding: slide, what is wrong, why it matters to this audience, a one-line fix.
- Rank by severity: blocks the message, breaks the brand, looks broken, polish.
- A deck with a failed image test or a broken must is not ready, whatever else passes.

## Output format

1. Verdict: ready, ready after fixes, or not ready.
2. Findings, most severe first.
3. Checks run, with commands, and the ones that could not run.
4. Timing table against the slot.
