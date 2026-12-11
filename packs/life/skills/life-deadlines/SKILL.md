---
name: life-deadlines
description: List the upcoming due dates of a life brain (renewals, expiries, inspections, appointments, payments, notice periods) in date order, overdue first. Use when the user asks what is due, before a holiday or a busy period, or as the first step of a life review.
---

# Life deadlines

Input: a window (default: the next 60 days) and, optionally, zones. Works on a brain made from the
`life` template, where dated obligations carry a `due` property.

## Find

1. Search the brain for notes with a `due` date (`brain_search` with words such as due, renewal,
   expiry, inspection, appointment, and the zone names), then `brain_get` the matches to read the
   `due` property. The brain's `Maps/` folder may have a deadlines view; use it when present.
2. Also scan the bodies of `reference` and `procedure` notes for dates written in text ("expires
   12/2027", "cancel before 1 June") that have no `due` property yet. List them separately and
   offer to set `due` (`cairn brain set "<note>" due=YYYY-MM-DD`).
3. Work out the last useful day: for a renewal with a notice period, the day to cancel or change
   is earlier than the due date. Show both.

## List

```markdown
# Due <from> to <to>

## Overdue
- <date> <what> (<zone>) - <next step>

## Next 7 days
- ...

## Later in the window
- ...

## Dates found in text, no due property yet
- <note>: "<the phrase>" -> suggested due <date>
```

Rules:

- Date order, overdue first. Use the user's date format when known, else YYYY-MM-DD.
- One line per item: date, what, zone, next step.
- For `Health/`, `Finances/` and `Family/` notes, show the date and a neutral label ("medical
  appointment", "tax payment"); show details only when the user asks, and only in the reply.
- Never invent a date. A date that cannot be read with confidence is listed with a question mark.

## Return

The list, and the number of notes checked, so the user knows how complete it is.
