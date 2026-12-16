---
name: speech
description: Write the speaker's speech for a deck at three levels - full script, cue notes, keywords - fitted to the time slot, synchronized with the slides' clicks, with likely questions. Use when a deck needs speaker notes, a rehearsal script or a timing check.
---

# Speech

Input: the deck source, the time slot (minutes), the audience, the language, and the project's
sources (brain notes, docs, measured figures, the speaker's own stories). Used by `presenter`.

## Workflow

1. **Budget.** Spoken time = slot minus questions (keep about 15 %, at least 3 minutes). At about
   130 words per minute, give each slide a word budget by weight: section and statement slides
   20-30 seconds, content slides 1.5-2 minutes, the main story or proof up to 3 minutes. Write the
   budget table first; flag a deck that cannot fit before writing anything.
2. **Full script** (level 1): what the speaker would say word for word, in their voice, in short
   spoken sentences. Per slide: an opening line that bridges from the previous slide, one sentence
   per click placed at that click, and a closing line that hands over to the next slide. Never read
   the slide's text aloud; add what the slide does not say. Stories are told concretely: who, what
   happened, what changed, how long it took.
3. **Cue notes** (level 2), one block per slide, at most about 60 words:
   - header: the slot and the clock (`Slide 7 - slot 12:00-14:00 - clock 14:00`);
   - 3-5 triggers, one per click, a few words each, in click order (the number to say exactly goes here);
   - `Land it:` the one sentence the room must keep;
   - `Then:` the handover to the next slide;
   - `If asked:` the likely question and the short answer, with its source;
   - at the start of each section, a clock check (where the talk should be now, and what to cut if late).
4. **Keywords** (level 3): 1-3 words per slide, the trigger that brings back the whole passage;
   fits on one card for the whole talk. Optional: a one-page cheat sheet with the section clock
   marks and the keywords.
5. **Synchronize.** In Slidev, put the chosen level (cue notes by default) in each slide's notes
   comment and place `[click]` markers so the presenter view highlights the current cue. Keep the
   three levels in one file next to the deck (`speech.md`), grouped by slide title. Sources,
   caveats and the full answers to hard questions go in a backup file next to it (`backup-notes.md`),
   not in the notes.
6. **Time it.** Count words per slide and in total (`wc -w` per section), convert to minutes,
   and adjust until the total fits the spoken time with about 5 % slack. Report the table.
7. **Questions.** List the 5-8 questions this audience is most likely to ask, each with a short
   answer and the source or slide it relies on. Include the hard ones (cost, risk, security,
   maintenance, "why not the tool we already have").

## Rules

- Every figure said aloud is in the sources; otherwise mark it `to be validated`.
- Never define a private code or reference number and refer back to it; name things in words
  every time. Acronyms the audience already uses are fine.
- Same language as the deck unless the speaker asks otherwise.
- Do not change the slides; report slide problems separately.

## Output format

1. `speech.md`: timing table, then per slide the full script, cue notes and keywords.
2. The deck with cue notes and `[click]` markers.
3. Likely questions with answers.
4. Total spoken time against the slot.
5. Optional: the one-page cheat sheet, and `backup-notes.md` with sources and caveats.
