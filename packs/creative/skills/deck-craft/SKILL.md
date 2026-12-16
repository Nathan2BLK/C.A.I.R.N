---
name: deck-craft
description: Presentation craft for human audiences - story arc, one message per slide, readable headlines, purposeful motion, no private codes - as rules to write a deck and as a review checklist. Use when writing, restructuring or reviewing any slide deck.
---

# Deck craft

Input: a deck (source or file) or a brief to write one, its audience and its time slot.
Used by `presenter` (content) and `designer` (visual). In review mode, do not edit: return findings.

## The story

1. Name the one idea the room must keep, and the one ask (decision, next step). Everything else
   serves those two.
2. Pick an arc: situation, problem, turn, proof, ask. For a results talk: the win first, then how,
   then proof, then the ask.
3. Budget the time: about 1.5-2 minutes per content slide, 130 spoken words per minute; section and
   statement slides count 20-30 seconds. A 30-minute slot holds about 12-16 slides plus 5 minutes
   of questions.
4. Put the strongest proof (a measured number, a real story) in the first third.

## Each slide

- One message. The headline is that message as a full sentence ("Answers come back in five
  seconds"), not a topic label ("Performance").
- At most about 30 words on screen outside the headline; the speaker says the rest.
- The eye's path follows the speaking order: headline, then the first thing said, then the next.
  Reveal with clicks only in that order.
- One accent per slide: the one thing to remember.
- Every number says what it is compared with and where it comes from, in plain words.
- A diagram shows structure or flow; it never repeats the bullets next to it.

## Visual first

- Before writing text, name the picture that explains this slide in 5 seconds. A bullet slide needs
  a reason: if a picture, a diagram or a number can carry it, use that.
- For an audience new to the subject: one drawing per concept; a one-line everyday analogy for each
  new word, on its first use; no unexplained jargon.
- A section slide says what the section answers. It is never empty.
- Counters such as "Part 1 of 2" only when the theme computes them; never typed by hand.
- Proof goes in a source chip or the notes. A source card is for a technical audience only.

## Names and codes

- **No back-references to private codes.** Never define a label such as "R1", "D12" or "P4" early
  and refer back to it later: an audience cannot scroll back, so it loses the thread. Say the thing
  again in words every time ("the cost rule", "the documentation specialist").
- Acronyms and abbreviations the audience already uses at work stay as they are.
- File and section names in a deck project are meaningful words too (`cost-story.md`, not
  `R3.md`). Internal codes remain fine in internal technical documents.

## The brand

Load the brand with `cairn brand show <pack>` (a card of at most 300 words) instead of reading
`brand.json`; open the tokens file or `sources.md` only for a detail the card leaves out. Respect
every must, start from the defaults, turn only the knobs, improvise only inside `freedom`, and
follow `variety` so two decks of one brand do not look identical. With no brand, use a neutral
theme.

## Motion

Motion has three jobs: reveal in speaking order, link two states (before and after, step to step),
mark a section. Anything else is noise: no bounce, spin, zoom, typing effect or loop.

## Review checklist

Return each failed item with the slide and a one-line fix, most severe first:

1. Missing or unclear single idea, or no ask.
2. Slide count or word count over the time budget.
3. Topic headlines instead of sentence headlines.
4. Private codes defined early and referred back to later, or unexplained references to earlier
   slides.
5. Numbers without comparison or source.
6. More than one message or more than one accent on a slide.
7. Reveals out of speaking order, or decorative motion.
8. Overflow, overlap, contrast below WCAG AA or text smaller than about 14 px at 960x540.
9. A slide with no picture, diagram or number that explains it in 5 seconds, and no reason for its
   bullets.
10. A new word, for an audience new to the subject, with no one-line everyday analogy on its first
    use.
