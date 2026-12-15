---
theme: ./
title: Cairn layout gallery
aspectRatio: 16/9
canvasWidth: 960
colorSchema: dark
routerMode: hash
layout: cover
label: Layout gallery
byline: Every layout, Filled to its stated capacity, Figures are placeholders
---

# Every layout, filled to capacity

The image test for the layout sheets in LAYOUTS.md. Figures here are placeholders, not claims.

---
layout: trail-map
minutes: [4, 8, 6]
---

# Three stops on today's trail

---
layout: section
chapter: Openers
---

# Openers set the stakes

---
layout: statement
---

# Knowledge that survives the session <mark>pays for itself</mark>.

One sentence, full stage, one marked phrase.

---
layout: quote
context: A Tuesday morning, a question asked for the third time
who: A team lead
where: after the first month
after: The answer had been written down twice already. Nobody could find it.
---

We keep paying the assistant to rediscover what we already knew last week.

---
layout: big-number
value: -63
suffix: "%"
unit: credits per session, against the month before
source: placeholder for the gallery
---

# Same work, a third of the credits

One sentence that says why the number moved, and one that says what it is compared with.

---
layout: trail-number
value: 456
unit: notes in the brain today
series: [412, 415, 420, 422, 428, 430, 434, 441, 446, 450, 452, 456]
labels: [Week 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, This week]
seriesUnit: notes
source: placeholder for the gallery
---

# The brain grows every week

Each stone is one week of work. The ground rises with what the team has written down.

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
layout: spotlight
zones:
  - { x: 2, y: 8, w: 30, h: 84, note: Questions come in from any tool }
  - { x: 35, y: 8, w: 30, h: 84, note: The coordinator routes them }
  - { x: 68, y: 8, w: 30, h: 84, note: The brain remembers the answers }
---

# Walk the picture, one zone at a time

::canvas::

<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:4%;height:100%;padding:3% 2%;box-sizing:border-box">
  <div class="cairn-card"><h3>Tools</h3><p>Chat, editor, terminal</p></div>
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
layout: section
chapter: Proof
---

# What it costs, and what it saves

---
layout: cost-compare
unit: credits per task
before: { label: Usual way, value: 100, parts: [{ label: re-reading context, value: 45 }, { label: searching again, value: 25 }, { label: the work itself, value: 30 }] }
after: { label: With Cairn, value: 37, parts: [{ label: loading the brain, value: 7 }, { label: the work itself, value: 30 }] }
source: placeholder for the gallery
---

# The work stays, the re-reading goes

Same task, same answer, measured on both sides.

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
- <span class="cairn-status"><Waymark kind="ok" /> On track</span>, <span class="cairn-status"><Waymark kind="check" /> To check</span>, <span class="cairn-status"><Waymark kind="problem" /> Problem</span>, <span class="cairn-status"><Waymark kind="needs" /> Needs you</span>
- Numbers in Geologica, 1 250 tokens; code in mono: `cairn doctor`.

---
layout: closing
ask: "The ask: two teams pilot it for one sprint."
---

# What to remember

1. Knowledge kept once is reused by everyone.
2. Small agents with one job are cheaper and clearer.
3. The numbers are measured, not promised.
