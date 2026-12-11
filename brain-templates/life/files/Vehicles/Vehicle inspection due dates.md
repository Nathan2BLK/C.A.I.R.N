---
id: 01900000-0000-7000-8000-000000000309
type: procedure
summary: Example procedure for tracking when each vehicle is due for its periodic inspection and servicing.
owner: "{{owner}}"
origin: cairn-life-template
visibility: personal
classification: internal
privacy: orange
status: active
confidence: low
tags:
  - example
sources:
  - Cairn life template example
---

# Vehicle inspection due dates

> [!info] Example
> Placeholder content. Replace it with your own, or delete this note.

## When to use

Once a year, and whenever a vehicle is bought or sold.

## Steps

1. For each vehicle note in this zone, find the date of the last inspection and the interval that applies where you live.
2. Set `due` on the vehicle note to the next inspection date: `cairn brain set "<vehicle>" due=YYYY-MM-DD`.
3. Do the same for the next servicing, in a note of its own if the dates differ.

## Validation

The vehicle shows in [[Maps/Deadlines.base|Deadlines]] with the right date.

## Rollback

Remove the `due` property from the note.

## Sources

Your inspection certificate and the service booklet.
