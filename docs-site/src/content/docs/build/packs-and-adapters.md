---
title: Packs and adapters
description: How one neutral definition of agents and skills becomes the files Claude Code, Copilot, VS Code and Kiro read, and how to add to it safely.
---

A **pack** says *what* the team is. An **adapter** says *how* one tool wants it written. Core plans, backs up and writes; it never knows tool formats itself.

```mermaid
%% alt: A pack contributes agents, instructions and skills; four adapters render them into Copilot files, nothing for VS Code since it reads the Copilot files, Kiro steering, agents, skills and hooks, and a Claude Code plugin.
flowchart TB
  subgraph Pack[A pack]
    Agents[agents.json]
    Instr[instructions.md]
    Skills[skills/*/SKILL.md]
  end
  Pack --> Copilot[adapters/copilot]
  Pack --> Kiro[adapters/kiro]
  Pack --> VSCode[adapters/vscode]
  Pack --> Claude[adapters/claude-code]
  Claude --> CCF[~/.claude]
  Copilot --> CF[~/.copilot]
  Kiro --> KF[~/.kiro]
  VSCode --> VF[reads ~/.copilot]
  click Agents "/docs/reference/packs/"
```

## Packs

| Pack | What it adds |
|---|---|
| `core` | The base, always on: the coordinator, brain-keeper, researcher and coach, shared instructions, session skills |
| `life`, `manager` | Opt-in skills only, for a personal brain or for managing people |
| `dev` | The development team (planner, developer, qa, committer, docs-keeper), its coordinator modes and workflow skills |
| `creative` | Opt-in: the presenter, for slides and decks, and the branding skill |
| `brain-skill` | The `cairn` skill that teaches agents to use the brain tools |
| `cairn-deck` | Opt-in Cairn branding and Slidev theme for presentations |
| Organisation packs | Opt-in agents and skills of one organisation, kept in their own folder or repository and documented there |
| `personal` | Your accepted proposals, rendered after the core (never in the repository) |

The live list, with every agent, tier and skill, is generated from `packs/`: [pack and agent catalog](/docs/reference/packs/).

A pack folder holds `pack.json` (name, version, layer, `contributes`), and optionally `agents.json`, `instructions.md` and `skills/<name>/SKILL.md`. Agents use a **neutral tool vocabulary** (read, search, edit, run, execute, dispatch, cairn, edit-brain, edit-docs, web, browser, vscode, todo) that each adapter maps to its tool.

Skill names are unique per install: when enabled packs ship the same name, the first pack in layer order (core, then organisation, then community packs, then by pack id) wins and later copies are skipped with a warning (`core/packs.mjs`, `adapters/skills.mjs`). A pack that cannot load is skipped with a finding and the others still render. The catalog lists any such collision.

## Adapters

| Adapter | Writes |
|---|---|
| `adapters/copilot` | `~/.copilot/agents/*.agent.md`, `skills/`, `copilot-instructions.md`, `mcp-config.json` entry |
| `adapters/vscode` | Nothing of its own: VS Code reads `~/.copilot`. Removes the old `Code/User/mcp.json` entry |
| `adapters/kiro` | `~/.kiro/steering/cairn.md` (always loaded), `agents/cairn-<role>.json`, `skills/`, `settings/mcp.json`, session hooks |
| `adapters/claude-code` | A plugin in `~/.claude/skills/cairn`: agents, skills, session hooks, MCP servers |

Cairn marks what it renders and records it in the install manifest; it only edits or deletes its own files.

## Choose, look and check

- One agent of a pack can be turned off (Packs screen, or `cairn pack agent <pack> <agent> off`); the pack itself is never edited.
- `cairn pack card <name | folder>` shows what a pack holds, needs and can do; `cairn pack review` reads its files for blatant risks. The review informs, it never blocks, and `low` does not mean safe.
- `cairn new` (and the Create screen) makes agents, skills, modes, rules, brain templates and packs with the same checks as below. See [Create your own](/docs/reference/user-guide/#create-your-own-agents-skills-modes-rules-and-brain-templates).
- External packs: `cairn pack add <git https URL | folder>`; `cairn compat` says what an update does to your packs and brains.

## Change a definition safely

1. Edit the pack (an agent in `agents.json`, a skill folder, `instructions.md`).
2. `cairn lint --strict`: names, descriptions with a "when to use" cue, known tools, read-only roles, no secrets, no absolute user paths. [Rules](/docs/reference/definition-lint/).
3. `cairn budget`: always-loaded words per tool stay under their limits. [Budgets](/docs/reference/checks/#budgets).
4. `cairn check --strict`: lint, budgets and render determinism together (what the pre-push hook runs).
5. `npm run docs:gen` refreshes the [catalog](/docs/reference/packs/) on this site.
