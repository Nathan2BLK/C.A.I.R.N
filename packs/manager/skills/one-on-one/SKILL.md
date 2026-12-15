---
name: one-on-one
description: Prepare a one-to-one meeting and turn its notes into follow-ups in the brain. Use before a one-to-one with a report, a peer or your own manager, and right after it to record agreements and actions. For any other meeting, use meeting-notes.
---

# One-on-one

Input: who the meeting is with, their role relative to the user (report, peer, own manager) and
the date. Ask one short question only when the person is unclear.

One-to-one notes are personal and confidential. They stay in the user's brain, are written with
`classification: restricted` and `privacy: red` when they touch performance, pay, health, family
or conflict, and are never quoted in a report, a deck, a shared note or a message.

## Before: prepare

1. Read the person note and the last two or three one-to-one notes (`brain_search` the name, then
   `brain_get`). List the open actions from last time, on both sides.
2. Look at what changed since: their workstreams, wins, blockers, decisions that affect them.
3. Draft an agenda of at most five items, their items first:

```markdown
# 1:1 <name>, <date>

## Their topics
- (ask: what is on your mind?)

## Follow-ups from last time
- [ ] <action> (<owner>)

## My topics
- <topic>: what I want to learn or agree

## Growth
- one question about goals, skills or feedback

## Recognition
- one specific thing they did well, with its impact
```

4. Suggest two or three open questions; avoid yes or no questions.

## After: record

From the user's notes or summary:

1. Separate what was decided, what each person will do and what was only discussed.
2. Write actions as `- [ ] <action>, owner <name>, due <date>`. An action without an owner or a
   date is asked about, not invented.
3. Append to the person's one-to-one note (`brain_append`), or create it once
   (`brain_new` type `person`, labelled as above). Keep one running note per person, newest first.
4. Log a decision that affects others with `brain_log`, without the private context.
5. Feedback is written as observed behaviour and impact, never as a judgement of character.

## Never

- Never record medical details, family matters or other sensitive personal data beyond what the
  user explicitly asks to keep, and then only in a restricted note.
- Never compare people by name in a note.
- Never put a one-to-one note in a shared or team brain.

## Return

Before: the agenda. After: the actions with owners and dates, what was filed where, and open
questions.
