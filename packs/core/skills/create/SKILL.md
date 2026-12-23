---
name: create
description: Create an agent, skill, mode, rule, brain template or pack for the user's Cairn team, or start a new brain, checked against Cairn's practices before it is saved. Use when the user asks for a new one, or to change one they made.
---

# Create

Turn what the user needs into a Cairn definition that passes Cairn's checks. `cairn new` writes it; you never edit pack files by hand. The coach runs this skill: a coordinator hands the request to the coach with the user's words.

## Workflow

1. Ask what they want done and how often. Pick the smallest kind that fits (`cairn new guide` says what each is):
   - rule: one line that must always hold.
   - skill: a repeated procedure.
   - agent: only when the work needs its own context, tools or tier.
   - mode: a fixed route between agents.
   - brain template: the shape of brains several people or projects will start.
   - pack: creations to keep together and share.
   - one brain, for them: not a kind; see "A new brain".
2. Check it does not exist: `cairn new list` and `cairn pack list`. Change an existing one with `--edit <name>` instead of adding a twin.
3. Read the fields: `cairn new guide <kind>`. Draft them with the user, in their words. Agents: the fewest tools the work needs; a roster line of at most 20 words ending with "Use when ...".
4. Write the draft as JSON (`{"draft": {...}}`, field names from the guide) to a temporary file, then run `cairn new <kind> --from <file> --check --json` (add `--pack <id>` for an agent, mode or brain template).
5. Fix every finding: `x` errors block, `!` warnings are Cairn's practices. Run the check again until it is clean. Do not use `--force` unless the user asks for it after reading the warning.
6. Show the user the preview, the `card` when there is one, and the every-turn word cost. Save only on their yes: the same command without `--check`.
7. Offer `cairn install --apply`; a new session of their tool then has it. A brain template and an empty pack need no install.

## A pack and its card

People read a pack's card before they turn it on. Cairn measures what the pack holds; the author says the rest. Ask for `audience`, `data` (the most private thing it works with), `network` (hosts, or `none`) and `technologies` (each program, service, app or account it needs, and why). Leave out what the user does not know; never guess it.

- After adding to a pack, look at its card again: `cairn new pack --edit <id> --check`. Propose the change when a new agent or skill needs something the card does not say.
- `cairn pack card <id>` shows the card, `cairn pack review <id>` its risks. Run both before the user shares a pack.
- They want fewer agents, not a new pack: `cairn pack agent <pack> <agent> off`.

## A brain template

- Start from the closest shipped template (`cairn brain template list`); add 3 to 9 zones, none that the base already has.
- Each zone line gives its purpose, how private it is, the note types it holds and the words people use, in every language they ask in. These lines become the brain's card, which Cairn reads to choose a brain.
- One `[sensitive]` zone makes the whole brain red: tools open it only when named. Say so, and offer a separate brain for that zone.

## A new brain

1. Pick a template with the user: shipped, or from one of their packs. None fits: make a brain template first.
2. Agree on an empty folder outside any repository, then run `cairn init --template <id> --vault <folder>` on their yes.
3. Their first brain: `cairn config set vault <folder>`. Another one: `cairn brain add <id> --kind own --path <folder> --access write`.
4. Show its card and offer to correct it: `cairn brain card`, with `--brain <id>` for another brain.
5. They already have notes in another tool: `cairn brain adaptation <folder>` shows how Cairn reads them. Add the folder with step 3, then correct a field with `cairn brain adaptation <id> --map title=<field> --write`.

## Rules

- Never write agents.json, SKILL.md, modes.json, instructions.md, card.json or template.json yourself.
- Never put secrets, personal paths or organisation names in a definition.

## Done when

- The check is clean, the user saw the preview and the card, and `cairn new list` (or `cairn brain list`) shows the creation.
