---
id: 01900000-0000-7000-8000-000000000412
type: topic
summary: Index of the Components zone, saying what belongs here, what does not, how to write it well, and listing its notes.
owner: "{{owner}}"
origin: cairn-product-template
visibility: personal
classification: internal
privacy: orange
---

# Components

One note per module, package, service, adapter or external dependency: what it does, its boundaries and its traps.

## What goes here

- One `system` note per component: purpose, entry points, inputs and outputs, what it must never do, where it lives (`repo_path`), `kind` (module, adapter, command, dependency, service).
- Reference notes about a component's internals when they are long (`reference`).
- Traps specific to one component (`gotcha`), linked from its note.

## What does not

- Cross-cutting design: [[Architecture]].
- A bug that crosses components: [[Gotchas]].

## Writing it well

- Keep the component note short and stable; put changing details in linked notes.
- Say what tells you when the component breaks: its tests, checks or logs.

## Notes

![[Maps/Zones.base#Components]]
