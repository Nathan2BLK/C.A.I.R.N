---
name: life-review
description: Run a monthly review of a life brain, zone by zone: deadlines and renewals coming up, budget against plan, open admin tasks, stale notes. Use once a month, or when the user asks what needs attention in their personal life.
---

# Life review

Input: the month to review (default: the coming month) and, optionally, the zones to cover.
Works on a brain made from the `life` template. The review is for the user only: it is shown in
the reply or written to a note in the brain, never sent anywhere.

## Gather

1. **Due soon**: notes with a `due` date in the review window plus the next 30 days (see
   `life-deadlines`; the brain's `Maps/` folder may already have a deadlines view). Overdue items
   first.
2. **Open tasks**: unchecked `- [ ]` items and `work-item` notes still open, per zone.
3. **Renewals**: contracts, insurance, subscriptions and documents that expire or renew; note the
   notice period and the last day to cancel or change.
4. **Budget** (`Finances/`): when the user keeps a budget note, compare the month's figures with
   the plan from what the notes say. Read it in the brain; never copy figures out of the brain.
5. **Stale notes**: notes not reviewed for a long time in zones that change often (`Admin/`,
   `Housing/`, `Vehicles/`).

Use `brain_search` and `brain_get`; work zone by zone so the context stays small.

## Write

```markdown
# Life review, <month>

## Act now (overdue or due within 7 days)
- [ ] <what>, <zone>, due <date>, <next step>

## This month
| Zone | Due | Renewals | Open tasks | Notes |
|---|---|---|---|---|
| Admin | | | | |
| Health | (count only) | | | |
| Finances | (count only) | | | |
| Housing | | | | |
| Vehicles | | | | |
| Family | (count only) | | | |
| Projects | | | | |
| Career | | | | |
| Leisure | | | | |

## Decisions to make
- <renew, cancel or change>, by <date>, options

## Housekeeping
- notes to update, merge or archive
```

For the restricted zones (`Health/`, `Finances/`, `Family/`), show counts and dates in the table
and the details only in the reply to the user, never in a note outside that zone. When the review
is saved, save it in `Admin/` with counts only, and link to the restricted notes instead of
quoting them.

## Rules

- Empty zones get one word ("nothing"), not padding.
- Every item has a date and a next step, or a question for the user.
- Suggest, never decide: cancelling, renewing or paying is the user's call.
- No secrets, no full account numbers, no medical details in the review itself.

## Return

The review, then up to three questions for the user.
