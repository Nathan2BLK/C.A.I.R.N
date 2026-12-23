---
title: Glossary
description: Every Cairn word in one sentence, from agent to vault.
---

Words are grouped by where you meet them. Each one has its own link, so other pages can point here.

## Everyday words

### Cairn

Cross-provider AI Infrastructure, Rules and Notes: the program that installs one AI team into your tools and connects it to your notes. A cairn is a pile of stones that marks a path.

### Agent

An AI assistant with a defined role and rules, such as the coordinator or the developer.

### Coordinator

The agent you talk to. It understands the request, hands parts of the work to specialists and reports back. In Kiro it is called `cairn-coordinator`.

### Specialist

An agent the coordinator calls for one kind of work, such as planner, developer, qa (review and tests), researcher, committer, docs-keeper, brain-keeper or coach. You do not pick them yourself.

### Hand-off (dispatch)

One task the coordinator gives a specialist.

### Skill

A short, reusable procedure an agent loads only when a task needs it, for example `session-start` or `review`.

### Brain (vault)

Your folder of notes: plain Markdown files on your laptop. "Vault" is the word Obsidian uses for such a folder.

### Note

One Markdown file in the brain, with a few labels at the top (its type, a one-line summary, who may see it).

### Shared brain

A brain several people write in. Set to *Shared with a team*, it keeps a journal per person and day, and notes are merged one by one, so nothing anyone wrote is lost.

### Project

In the Workspace: a folder and everything your sessions did in it.

### Creations

The documents, pages, tables, pictures and code your Workspace sessions made.

### Separate copy

A second copy of a project (a git worktree) where a Workspace session works, so your files stay as they are until you bring the changes back. It is not a locked room.

### Autonomy level

How much the agents of a Workspace session do without asking: Controlled, Accept edits, Assisted, Full trust (one hour at most) or Plan only.

### Obsidian

A free note-taking app that opens a folder of Markdown files. Optional: Cairn works without it.

### Cairn Hub

Cairn's screens: the desktop app on Windows, or a local page in your browser (`cairn hub`). It runs on your laptop only.

### Sample data

Invented numbers the hub shows when its server is not running, or on purpose with `?mock`. Clearly flagged in the top bar.

## Setup words

### Tool (host, harness)

The AI product you use: Claude Code, GitHub Copilot app or CLI, VS Code, or Kiro.

### Pack

A bundle of agents, rules and skills that you turn on or off, on the Packs screen or with `cairn pack enable`. The `core` pack is the base and is always on; `dev` adds the development team.

### Pack card

What a pack holds, needs and can do, shown before you turn it on (`cairn pack card`).

### Mode

A fixed route between agents for one kind of request.

### Workshop pack

The pack of your own where Cairn saves the agents and modes you create.

### Workspace

The screen that starts and follows sessions of your AI tools, labelled **Sessions** in the left bar.

### Scheduled task

An AI task or a script of yours that Cairn runs at set times, while Cairn runs.

### Adapter

The part of Cairn that writes a pack into the files one tool reads.

### Install (apply)

Writing the enabled packs into your tools' user folders, with a preview first and a backup.

### Rollback

Restoring the files from the backup of an install (`cairn rollback`).

### Drift (changed files)

Installed files that were edited or deleted by hand since Cairn wrote them. Installing again puts Cairn's copy back and keeps yours in a backup.

### MCP

Model Context Protocol: the standard way an AI tool calls outside tools. Cairn uses it to give your tools a few brain tools (search, read, write a note).

### Personal pack

Your own additions (rules, skills, notes), written when you accept an improvement or create a skill or a rule. It lives in `~/.cairn/packs/personal`.

## Quality and cost words

### Credits (AIU)

What AI work costs, in each tool's own unit: AI units (AIU) for Copilot, Kiro credits for Kiro, tokens for Claude Code. They are never added together.

### Usage records (ledger)

One line per model call (tool, model, tokens, credits), collected from your session files. Never the text of your messages.

### Cost goal (G1)

A session of the same size should use at least 30% less than before Cairn. "No clear change" means the sessions recorded so far cannot tell yet. Alert only: missing it never blocks anything.

### Quality goal (G2)

The behaviour checks must pass at least as often as before Cairn.

### Behaviour checks (replay)

Rules of good teamwork, such as "stop means stop", checked by reading your recorded sessions again on your laptop. No model is called; it costs nothing.

### Audit

A local scan for heavy, unused or duplicated parts of your install and for sessions missing from the usage records.

### Proposal (improvement)

A small change suggested by the coach from an audit finding, with its evidence. Nothing changes until you accept it, and it can be reverted.

### Lint

Automatic checks of definitions (agents, skills, packs) or of brain notes, for missing or invalid fields.

### Budget (always-loaded words)

How many words your tool sends with every message before you type anything. Cairn keeps them under fixed limits so each turn stays cheap.

### Tier

How much reasoning a role asks for: light, standard or deep. A lineup or your own mapping says which model each tool calls.

### Lineup

A ready-made list of models per tier, shipped by a pack.

### Privacy (green, orange, red)

A label on each note. Red notes are never given to the AI tools or shared.
