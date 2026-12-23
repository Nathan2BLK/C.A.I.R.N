---
title: Model tiers and mappings
description: Give each role a tier of reasoning, choose which model each tool uses for that tier, and switch between economic presets. Nothing is applied until you confirm.
---

The team already has a **tier** per role (light, standard, deep: how much reasoning it needs for its usual work). The **Models** tab of the Team screen in the [Cairn Hub](/docs/use/hub-tour/#team-who-is-in-it) lets you change that tier per role, and tell each tool which model to actually call for each tier. `cairn team model` is the command-line equivalent.

## The three tiers

| Tier | For |
|---|---|
| **Light** | Mechanical work: a fast model is enough (for example the committer). |
| **Standard** | Everyday work: a capable general model (for example the developer, qa). |
| **Deep** | Planning and judgement: the strongest reasoning model (for example the planner, the coach). |

Every role ships with a tier already (see the roster on the Team screen). Changing a role's tier there sets your own override on top of that default; clearing it (picking the tier already shown) goes back to the shipped default.

## Mapping a tier to a model

A tier is a *request*, not a model id. Model names change often. An enabled pack can ship a **lineup** (a ready-made model list per tier), and under **Customize** you type your own, one cell per tool and tier, first choice then fallbacks:

- **Copilot**: see the model names in the agent or chat model picker in the Copilot app or VS Code.
- **Kiro**: run `/model` in Kiro to see the model ids it currently offers.
- **Claude Code**: run `/model` in Claude Code.

Leave a cell empty to take the lineup's models, or the tool's default when there is no lineup. One agent can also have its own model in one tool (**own model**), for the rare exception. A model id you type that the tool does not actually offer will make that role's first reply fail — the hub only checks the shape of the id (plain text, no line breaks, under 200 characters), not whether the tool has it.

## Economic presets

A preset is a ready-made set of tier overrides for the whole team, so you can switch the team's weight in one step. Three are built in, packs can add some, and you can save your own:

- **Balanced** — the shipped defaults (no overrides).
- **Economy** — lighter tiers for routine roles, to spend fewer credits.
- **Max quality** — the deepest tier everywhere it is available, when a result matters more than its cost.

Pressing a preset applies its tier overrides at once (after the usual preview). You are not limited to the three built in: once you have tiers set the way you like, **Save as preset** keeps them under a name of your choice; a saved preset can be applied, or deleted, the same way. (Built-in presets cannot be deleted — only a preset you saved under the same name can be removed, which then leaves the built-in one as it was.)

The Usage screen's quota card may turn orange or red when a tool's pace is high; when that happens, the Team screen adds a plain note suggesting Economy. It is only a note: Cairn never switches your tiers for you.

## Preview, then apply

Every change (a tier, a mapping, a preset) shows a preview first: which files would be rewritten for your tools, with a backup kept, exactly like every other change the hub makes. Nothing is written until you confirm.

## From a terminal

```powershell
cairn team model list
cairn team model set-tier developer deep
cairn team model set-model copilot deep gpt-5-example
cairn team model set-agent-model developer kiro claude-example
cairn team model preset economy
cairn team model save-preset my-mix
cairn team model delete-preset my-mix
cairn team model apply
```

`set-tier`/`set-model`/`preset`/`save-preset`/`delete-preset` only stage the change in your Cairn configuration; `apply` (or the hub's **Apply** button) is what regenerates the files your tools read.
