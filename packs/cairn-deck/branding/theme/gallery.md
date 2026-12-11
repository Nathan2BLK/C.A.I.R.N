---
theme: ./
title: Cairn layout gallery
aspectRatio: 16/9
canvasWidth: 960
colorSchema: dark
routerMode: hash
layout: cover
byline: Layout gallery · every layout, filled to its stated capacity
---

# Every layout, filled to capacity

The image test for the layout sheets in LAYOUTS.md. Figures here are placeholders, not claims.

---
layout: section
chapter: Openers
---

# Openers set the stakes

---
layout: statement
---

# Knowledge that survives the session <mark>pays for itself</mark>.

One sentence, full stage, one marked word.

---
layout: big-number
value: -63
suffix: "%"
unit: credits per session, example figure
source: placeholder for the gallery
---

# Same work, a third of the credits

One sentence that says why the number moved, and one that says what it is compared with.

---
layout: before-after
beforeLabel: Without a harness
afterLabel: With Cairn
---

# Every session starts from zero, or from the brain

::before::

- Re-explain the context each time
- Re-read the same pages
- Answers lost when the chat closes

::after::

- Context loaded once, from the brain
- Specialists fetch only what is missing
- Answers saved and reused next time

---
layout: section
chapter: How it works
---

# How the work gets done

---
layout: stack
stones:
  - { title: Rules, detail: Written once, loaded by every agent }
  - { title: Brain, detail: Notes that persist between sessions }
  - { title: Specialists, detail: Small agents with one job each }
  - { title: Coordinator, detail: Routes the question to the right one }
  - { title: The answer, detail: In seconds, with its sources }
---

# A cairn is built from the ground up

Each layer only works because the one below it holds.

---
layout: journey
steps:
  - { time: "0 s", title: A question arrives, detail: Asked in plain words }
  - { time: "1 s", title: Coordinator reads the brain, detail: Finds what is already known }
  - { time: "2 s", title: A specialist fetches the gap, detail: From the wiki, only what is missing }
  - { time: "4 s", title: Knowledge is saved, detail: The next asker gets it for free }
  - { time: "5 s", title: Detailed answer, detail: With links to the sources }
outcome: Next time the same question costs almost nothing.
---

# One question, five seconds

---
layout: waterfall
unit: " %"
bars:
  - { label: A session without a harness, value: 100, kind: total }
  - { label: Context loaded once, value: 30, kind: cut }
  - { label: Search the brain instead of re-reading, value: 20, kind: cut }
  - { label: Small model for small jobs, value: 13, kind: cut }
  - { label: With Cairn, value: 37, kind: result }
source: placeholder split for the gallery
---

# Where the credits go

---
layout: spotlight
zones:
  - { x: 2, y: 8, w: 30, h: 84, note: Questions come in from any tool }
  - { x: 35, y: 8, w: 30, h: 84, note: The coordinator routes them }
  - { x: 68, y: 8, w: 30, h: 84, note: The brain remembers the answers }
---

# Walk the picture, one zone at a time

::canvas::

<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:4%;height:100%;padding:3% 2%;box-sizing:border-box">
  <div class="cairn-card"><h3>Tools</h3><p>Chat, IDE, terminal</p></div>
  <div class="cairn-card"><h3>Coordinator</h3><p>Routes and checks</p></div>
  <div class="cairn-card"><h3>Brain</h3><p>Notes, links, sources</p></div>
</div>

---
layout: architecture
---

# Three boxes, revealed in speaking order

::left::

## Inputs

Prompts and local knowledge.

::center::

## Cairn

Packs, rules, checks and adapters.

::right::

## Tools

The assistants people already use.

---
layout: evidence
---

# A claim next to its proof

- Record the source beside the claim.
- Mark missing facts as to be validated.
- Keep diagrams structural, not decorative.

::source::

## Source

The usage ledger, week of measurement.

---
layout: default
kicker: Default
---

# A plain slide for the rest

- Up to five short bullets, each one line.
- <span class="cairn-status--ok">OK</span>, <span class="cairn-status--warn">CHECK</span> and <span class="cairn-status--error">PROBLEM</span> states.
- Code and numbers in mono: `cairn doctor`, 1 250 tokens.

---
layout: closing
ask: "The ask: two teams pilot it for one sprint."
---

# What to remember

1. Knowledge kept once is reused by everyone.
2. Small agents with one job are cheaper and clearer.
3. The numbers are measured, not promised.
