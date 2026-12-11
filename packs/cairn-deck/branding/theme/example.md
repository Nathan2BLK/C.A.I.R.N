---
theme: ./
title: Cairn deck theme
aspectRatio: 16/9
canvasWidth: 960
colorSchema: dark
layout: cover
---

# Cairn architecture presentation

Reusable visual system for a source-backed technical deck.

<!-- A theme smoke deck, not the full Cairn architecture presentation. -->
<!-- Source: this pack's theme package and example contract. -->

---
layout: section
---

# Explain the system through one clear arc

Context, insight, decision, action.

<!-- Source: presenter story guidance; this is a deck-structure principle, not a product fact. -->

---
layout: architecture
---

# Show the boundaries before the implementation detail

::left::

## Inputs

Provider-neutral prompts and local knowledge.

::center::

## Cairn

Packs, rules, checks and adapters.

::right::

## Tools

Copilot, VS Code and Kiro.

<!-- Sources: README.md and docs/ARCHITECTURE.md. -->

---
layout: evidence
---

# Tie every technical claim to repository evidence

- Record the source beside the claim.
- Mark missing facts as `TBD - requires validation`.
- Keep diagrams structural, not decorative.

::source::

## Source

`docs/ARCHITECTURE.md`

<!-- Source: developer's presentation requirements and packs/cairn-deck/branding/sources.md. -->

---
layout: default
---

# Use flat surfaces and one accent

No web fonts, gradients, glow, decorative shadows or clip art.

<span class="cairn-status--ok">OK</span> ·
<span class="cairn-status--warn">CHECK</span> ·
<span class="cairn-status--error">PROBLEM</span>

<!-- Sources: DESIGN.md and hub/ui/styles/tokens.css. -->
