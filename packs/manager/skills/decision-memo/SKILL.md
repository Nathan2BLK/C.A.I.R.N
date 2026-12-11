---
name: decision-memo
description: Write a one-page decision memo with the context, the options, a recommendation and its consequences. Use when a manager must decide or ask someone else to decide, and the choice needs to be clear, reversible or not, and on record.
---

# Decision memo

Input: the decision to make, who decides, by when, and what is known. Ask one short question only
when the decider or the question itself is unclear.

## Shape the question

State the decision as one question with a clear answer: "Do we move the launch to <date>?", not
"Launch planning". Name the decider (one person or one group) and the date the decision is needed.
Say whether it is reversible: a reversible decision needs less evidence and a faster answer.

## Gather

1. Search the brain for earlier decisions, constraints and people involved (`brain_search`).
2. Keep only facts with a source. Mark estimates as estimates, with their range.
3. Find at least two real options. "Do nothing" counts when it is possible; say what it costs.

## Write (one page)

```markdown
# Decision: <question>

Decider: <name or group> · Needed by: <date> · Reversible: yes | no | partly

## Context
Three to five lines: why now, what changed, the constraint that matters.

## Options
| Option | Benefits | Costs and risks | Effort | Reversible |
|---|---|---|---|---|
| A ... |
| B ... |
| Do nothing |

## Recommendation
<option>, because <the two or three reasons that decide it>.

## Consequences
- What changes for whom, from when.
- What we stop doing.
- The risk we accept, and the signal that would make us revisit.

## Asks
- Who must do what once decided.
```

Rules:

- The recommendation follows from the table; if it does not, fix the table or the recommendation.
- Write each option at its strongest; a memo that sets up a straw man is not trusted.
- Name the trade-off plainly. Every option has a cost.
- No names in costs and risks unless the person agreed; no personal data, no secrets.
- Keep it to one page. Detail goes in an appendix or a linked note.

## Keep

Once the decision is made, log it with `brain_log` (the question, the choice, the date, the
decider, the reason in one line) and save the memo with `brain_new` type `decision`. Record a
later reversal as a new decision that links to the first.

## Return

The memo, then the facts that are still missing and who could provide them.
