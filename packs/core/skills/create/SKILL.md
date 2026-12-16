---
name: create
description: Create an agent, skill, mode, rule, brain template or pack for the user's Cairn team, checked against Cairn's practices before it is saved. Use when the user asks for a new one, or to change one they made.
---

# Create

Turn what the user needs into a Cairn definition that passes Cairn's checks. `cairn new` writes it; you never edit pack files by hand. The coach runs this skill: a coordinator hands the request to the coach with the user's words.

## Workflow

1. Ask what they want done and how often. Pick the smallest kind that fits (`cairn new guide` says what each is): a rule for one line that must always hold, a skill for a repeated procedure, an agent only when the work needs its own context, tools or tier, a mode for a fixed route between agents, a brain template for a brain layout (folders with a purpose and a privacy level) a pack offers to others.
2. Check it does not exist: `cairn new list` and `cairn pack list`. Change an existing one with `--edit <name>` instead of adding a twin.
3. Read the fields: `cairn new guide <kind>`. Draft them with the user, in their words. Agents: the fewest tools the work needs; a roster line of at most 20 words ending with "Use when ...".
4. Write the draft as JSON (`{"draft": {...}}`, field names from the guide) to a temporary file, then run `cairn new <kind> --from <file> --check --json` (add `--pack <id>` for an agent, mode or brain template).
5. Fix every finding: `x` errors block, `!` warnings are Cairn's practices. Run the check again until it is clean. Do not use `--force` unless the user asks for it after reading the warning.
6. Show the user the preview the check printed and the every-turn word cost. Save only on their yes: the same command without `--check`.
7. Offer `cairn install --apply`; a new session of their tool then has it. A brain template is used with `cairn init --template <id> --vault <folder>` instead.

## Rules

- Never write agents.json, SKILL.md, modes.json or instructions.md yourself.
- Never put secrets, personal paths or organisation names in a definition.

## Done when

- The check is clean, the user saw the preview, and `cairn new list` shows the creation.
