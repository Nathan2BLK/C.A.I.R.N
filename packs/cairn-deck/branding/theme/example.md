---
theme: ./
title: Cairn, an AI team that remembers
aspectRatio: 16/9
canvasWidth: 960
colorSchema: dark
routerMode: hash
layout: cover
label: Managers' briefing
byline: A 30-minute walk-through, For team managers, Example deck
---

# Our assistants forget. Cairn makes them remember.

What changes for a team when every AI session builds on the last one.

<!--
An example of a managers' deck built with this theme: one idea (knowledge kept once is reused by
everyone), one ask (a one-sprint pilot). Every figure below is an example: replace it with your own
measurement and its source, or mark it "TBD - requires validation".
-->

---
layout: trail-map
minutes: [6, 9, 9, 4]
---

# Four stops, thirty minutes

<!-- Say the ask now, so the room listens for it: at the end I will ask for a one-sprint pilot. -->

---
layout: section
chapter: The problem
---

# Every session starts from zero

---
layout: quote
context: A Tuesday morning, the same question for the third time
who: A team lead
where: after the first month with AI assistants
after: The answer had been written down twice already. Nobody could find it.
---

We keep paying the assistant to rediscover what we already knew last week.

<!-- Told by role, never by name. -->

---
layout: statement
---

# The cost is not the model. It is <mark>explaining the context again</mark>.

Each new chat re-reads the same pages before it can help.

---
layout: section
chapter: How it works
---

# A team of small agents with one memory

---
layout: stack
stones:
  - { title: Rules, detail: Written once, loaded by every agent }
  - { title: Brain, detail: Notes that persist between sessions }
  - { title: Specialists, detail: Small agents with one job each }
  - { title: Coordinator, detail: Sends each question to the right one }
  - { title: The answer, detail: With the sources it used }
---

# Built from the ground up

Each layer only works because the one below it holds.

---
layout: journey
steps:
  - { time: "0 s", title: A question arrives, detail: Asked in plain words }
  - { time: "1 s", title: The brain is read first, detail: What the team already knows }
  - { time: "2 s", title: A specialist fills the gap, detail: Only what is missing }
  - { time: "4 s", title: The new fact is saved, detail: The next person gets it free }
  - { time: "5 s", title: The answer, detail: With links to its sources }
outcome: The second time, the same question costs almost nothing.
---

# One question, five seconds

<!-- Timings are an example: TBD - requires validation on your own setup. -->

---
layout: architecture
kicker: Where it sits
---

# Cairn sits between your tools and your knowledge

::left::

## Your knowledge

Notes, decisions and how-tos the team writes anyway.

::center::

## Cairn

Rules, agents, checks and the brain, on each laptop.

::right::

## Your tools

The AI assistants people already use.

---
layout: spotlight
zones:
  - { x: 2, y: 6, w: 30, h: 88, note: What needs you today, nothing else }
  - { x: 35, y: 6, w: 30, h: 88, note: Credits per tool, in its own unit }
  - { x: 68, y: 6, w: 30, h: 88, note: What the brain knows, by area }
---

# The hub shows the whole trail on one screen

::canvas::

<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:4%;height:100%;padding:3% 2%;box-sizing:border-box">
  <div class="cairn-card"><h3>Needs you</h3><p><span class="cairn-status"><Waymark kind="needs" /> 3 improvements to review</span></p><p><span class="cairn-status"><Waymark kind="ok" /> Everything else on track</span></p></div>
  <div class="cairn-card"><h3>Credits</h3><p>Each tool with its own meter, never added together.</p></div>
  <div class="cairn-card"><h3>Brain</h3><p>Notes by area, growing session after session.</p></div>
</div>

---
layout: section
chapter: What it changes
---

# Less re-reading, more work done

---
layout: before-after
beforeLabel: Today
afterLabel: With Cairn
---

# The same week, two ways

::before::

- Each chat starts by re-explaining the project
- Answers stay in closed chat windows
- Every person pays for the same search

::after::

- Context comes from the brain, once
- Answers are saved where the team finds them
- One search, reused by everyone

---
layout: cost-compare
unit: credits per task
before: { label: Usual way, value: 100, parts: [{ label: re-reading context, value: 45 }, { label: searching again, value: 25 }, { label: the work itself, value: 30 }] }
after: { label: With Cairn, value: 37, parts: [{ label: reading the brain, value: 7 }, { label: the work itself, value: 30 }] }
source: example figures, TBD - requires validation
---

# The work stays, the re-reading goes

Same task, same answer, counted on both sides.

---
layout: big-number
value: -63
suffix: "%"
unit: credits per task, against the usual way
source: example figure, TBD - requires validation
---

# A third of the credits for the same work

The saving comes from not paying twice for what the team already knows.

---
layout: trail-number
value: 456
unit: notes the team can reuse today
series: [412, 415, 420, 422, 428, 430, 434, 441, 446, 450, 452, 456]
labels: [Week 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, This week]
seriesUnit: notes
source: example figures, TBD - requires validation
---

# The brain grows every week

Each stone is one week. The ground rises with what the team has written down.

---
layout: waterfall
unit: " %"
bars:
  - { label: A task the usual way, value: 100, kind: total }
  - { label: Context loaded once, value: 30, kind: cut }
  - { label: Brain searched, not pages re-read, value: 20, kind: cut }
  - { label: Small model for small jobs, value: 13, kind: cut }
  - { label: With Cairn, value: 37, kind: result }
source: example split, TBD - requires validation
---

# Where the saving comes from

---
layout: evidence
kicker: Trust
---

# Everything stays on the laptop

- The hub is bound to the laptop: no outbound calls, no telemetry.
- The brain is plain Markdown the team can read and correct.
- Nothing changes until a person accepts it, with an exact revert.

::source::

## Source

PRODUCT.md ("Local only") and docs/hub/API.md in the Cairn repository.

---
layout: section
chapter: The ask
---

# One sprint, two teams

---
layout: default
kicker: The pilot
---

# What a one-sprint pilot looks like

- <span class="cairn-status"><Waymark kind="ok" /> Week 1:</span> install on two teams, write the first rules
- <span class="cairn-status"><Waymark kind="check" /> Week 2:</span> measure credits and time per task, both ways
- <span class="cairn-status"><Waymark kind="needs" /> Then:</span> keep, widen or stop, on the measured numbers

---
layout: closing
ask: "The ask: two teams pilot Cairn for one sprint."
---

# What to remember

1. Knowledge written once is reused by everyone.
2. Small agents with one job are cheaper and clearer.
3. We decide on measured numbers, not promises.
