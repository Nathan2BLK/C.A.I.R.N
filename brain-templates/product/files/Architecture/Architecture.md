---
id: 01900000-0000-7000-8000-000000000411
type: topic
summary: Index of the Architecture zone, saying what belongs here, what does not, how to write it well, and listing its notes.
owner: "{{owner}}"
origin: cairn-product-template
visibility: personal
classification: internal
privacy: orange
---

# Architecture

How the product is built as a whole: layers, data flows, contracts and schemas, security and threat model.

## What goes here

- The overview: layers and how they depend on each other (`concept`).
- Data flows and runtime sequences, with a diagram when it helps (`concept`).
- Contracts and schemas that others rely on, with their version (`reference`).
- The threat model and security controls (`reference`).
- Extension points and how third parties plug in (`concept`).

## What does not

- One module in detail: [[Components]].
- Why the architecture is this way: a decision in [[Decisions]], linked from here.
- Generated API reference: link to it in the repository instead of copying it.

## Writing it well

- Describe what is true now and link the decisions that made it so.
- Name the files or folders of the repository each part lives in (`repo_path`).

## Notes

![[Maps/Zones.base#Architecture]]
