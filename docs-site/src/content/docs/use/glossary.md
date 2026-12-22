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

An agent the coordinator calls for one kind of work: planner, developer, qa (review and tests), committer, docs-keeper, brain-keeper and coach. You do not pick them yourself.

### Hand-off (dispatch)

One task the coordinator gives a specialist.

### Skill

A short, reusable procedure an agent loads only when a task needs it, for example `session-start` or `review`.

### Brain (vault)

Your folder of notes: plain Markdown files on your laptop. "Vault" is the word Obsidian uses for such a folder.

### Note

One Markdown file in the brain, with a few labels at the top (its type, a one-line summary, who may see it).

### Obsidian

A free note-taking app that opens a folder of Markdown files. Optional: Cairn works without it.

### Cairn Hub

The local website (`cairn hub`) that shows Cairn's state and lets you act on it with buttons. It runs on your laptop only.

### Sample data

Invented numbers the hub shows when its server is not running, or on purpose with `?mock`. Clearly flagged in the top bar.

## Setup words

### Tool (host, harness)

The AI product you use: GitHub Copilot app or CLI, VS Code, or Kiro.

### Pack

A bundle of agents, rules and skills that you turn on or off (`cairn pack enable`). The `core` pack is the base and is always on; `dev` adds the development team.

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

Your own additions (rules, skills, notes), written only when you accept an improvement. It lives in `~/.cairn/packs/personal`.

## Quality and cost words

### Credits (AIU)

What AI work costs, in each tool's own unit. Copilot counts AI units (AIU), exactly; Kiro credits are estimated. They are never added together.

### Usage records (ledger)

One line per model call (tool, model, tokens, credits), collected from your session files. Never the text of your messages.

### Cost goal (G1)

A session of the same size should cost at least 30% less than before Cairn. "No clear change" means the sessions recorded so far cannot tell yet. Alert only: missing it never blocks anything.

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

How much reasoning a role asks for: light, standard or deep. Your tool picks the actual model.

### Privacy (green, orange, red)

A label on each note. Red notes are never given to the AI tools or shared.
