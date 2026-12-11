---
id: 01900000-0000-7000-8000-000000000418
type: topic
summary: Index of the Procedures zone, saying what belongs here, what does not, how to write it well, and listing its notes.
owner: "{{owner}}"
origin: cairn-product-template
visibility: personal
classification: internal
privacy: orange
---

# Procedures

Repeatable runbooks for working on the product: setup, tests, CI, release, review and support.

## What goes here

- One `procedure` per repeatable task: when to use it, steps, validation, rollback.
- Setup of a development machine, running the tests, cutting a release, reviewing and merging, answering a security report.

## What does not

- A one-off fix: [[Gotchas]].
- Policy (who may do what): [[Governance]].

## Writing it well

- Write commands exactly as they are typed, and say on which operating system.
- Re-run the procedure after a change and update `verified`.

## Notes

![[Maps/Zones.base#Procedures]]
