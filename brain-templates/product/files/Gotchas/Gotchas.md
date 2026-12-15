---
id: 01900000-0000-7000-8000-000000000417
type: topic
summary: Index of the Gotchas zone, saying what belongs here, what does not, how to write it well, and listing its notes.
owner: "{{owner}}"
origin: cairn-product-template
visibility: personal
classification: internal
privacy: orange
---

# Gotchas

Traps, bugs and incidents worth remembering: symptom, cause and verified fix.

## What goes here

- One `gotcha` per trap: symptom as a user or a test sees it, cause, verified fix, and how to detect it next time.
- Incidents and regressions, with the version they appeared in and were fixed in.

## What does not

- A trap of a single component can live in [[Components]]; link it from here when it bites elsewhere too.
- A runbook: [[Procedures]].

## Writing it well

- Write the symptom with the exact error text: that is what someone will search for.
- Keep `confidence: low` until the fix is verified, then set `verified`.

## Notes

![[Maps/Zones.base#Gotchas]]
