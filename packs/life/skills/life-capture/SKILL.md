---
name: life-capture
description: File a personal document or fact (a contract, a bill, an appointment, a renewal date, a car service) as a note in the right zone of a life brain, with its due date and without secrets. Use when the user hands over something from their private life to keep.
---

# Life capture

Input: the thing to keep (pasted text, a photo or scan the user describes, a sentence such as
"the car insurance renews on 3 March") and, when the user knows it, where it belongs. Works on a
brain made from the `life` template (`cairn init --template life`); read the brain's `AGENTS.md`
first when it is not already in context: its zone rules win over this skill.

## Zones

| Zone | Holds | Leaves the brain |
|---|---|---|
| `Admin/` | identity papers, contracts, insurance, subscriptions, public offices | as the zone's labels allow |
| `Health/` | medical history, practitioners, treatments, appointments | never |
| `Finances/` | budget, accounts, savings, loans, taxes | never |
| `Housing/` | lease or ownership, utilities, appliances, works | as the zone's labels allow |
| `Vehicles/` | papers, inspections, servicing, repairs | as the zone's labels allow |
| `Family/` | household, relatives, their dates, what you handle for them | never |
| `Projects/` | personal projects with an objective and next steps | as the zone's labels allow |
| `Career/` | your own contracts, training, certifications | as the zone's labels allow |
| `Leisure/` | travel, hobbies, sport, places | as the zone's labels allow |

When a thing fits two zones, file it where the user will look for it first and link it from the
other zone's note. Read the zone's index note when unsure what goes there.

## File it

1. **Search first** (`brain_search` with the provider, the object or the person): update an
   existing note rather than creating a duplicate (`brain_append`, or `cairn brain set` for a
   property).
2. **Create in the zone**: `cairn brain new --zone <Zone> --type <type> --title "<title>"
   --summary "<one line>" --source "<where it came from>"`. A note created in a zone takes that
   zone's default labels. Never pass a lower `--privacy` or `--classification` than the zone's
   default; never move a note out of `Health/`, `Finances/` or `Family/` without explicit approval.
3. **Dates**: every dated obligation (renewal, expiry, inspection, appointment, payment, notice
   period) gets a `due` property: `cairn brain set "<note>" due=YYYY-MM-DD`. One note per
   obligation when the dates differ. Put the notice period in the body ("cancel 2 months before").
4. **Type**: `reference` for a document or a fact, `procedure` for how to do a recurring task,
   `decision` for a choice made and why, `person` for a person, `work-item` for a one-off task.
5. **Body**: what it is, the key facts (provider, reference or contract number when the user wants
   it kept, amounts, dates), where the original is stored (a folder, a drawer, a cloud folder) and
   what to do next.

## Never

- Never write a password, a PIN, a full card or account number, an access code or a recovery
  phrase in any note. Write where it is stored instead ("in the password manager, entry Bank").
  The brain refuses content that looks like a secret; do not work around it.
- Never copy content of `Health/`, `Finances/` or `Family/` into another zone, another brain, a
  web search, a message or a file outside the vault, not even as a summary.
- Never invent a date or an amount. Ask, or leave a `TODO` line and tell the user.

## Return

What was filed (zone, note title, `due` dates set), what was updated instead of created, and
anything the user still has to provide.
