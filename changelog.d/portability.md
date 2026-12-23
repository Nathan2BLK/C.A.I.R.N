## [Upcoming 1.2.0]

### Why update
- **The same team in Codex too.** Cairn now installs in Codex: the coordinator, every agent, your rules, the skills and the brain. Start it with `codex --profile cairn`.
- **Know what each tool really applies.** `cairn portability` says, tool by tool, what the tool applies by itself, what is only asked of the model and what is missing.

### Compatibility
- Packs and brains need no change. Codex gets files only if its folder `~/.codex` exists. Run `cairn install --apply` once to get the new files.

### Added
- **Codex.** A `cairn` profile with the coordinator, the brain server and the start summary, one agent per role, your rules in `~/.codex/AGENTS.md`, and the skills in the shared folder `~/.agents/skills`. Cairn never writes in your `config.toml`. How to use it, and what Codex cannot apply by itself: [Codex](docs/howto/codex.md). Tried with Codex CLI 0.180.0 on Linux, not yet with the Codex app or on Windows.
- **`cairn portability`.** A table of what holds in each AI tool of this computer, with the reason for each gap, and a warning when a setting hides your team from a tool.
- **`cairn portability check`.** Starts your real Claude Code, Codex or Copilot CLI once in a temporary folder, on a stand-in model: no account, no credits, a few seconds. Run it after a tool update: it names what no longer holds. Kiro and VS Code cannot be checked this way, and it says so.
- **Control › Portability in the app.** The same table on screen, with what needs you when a tool changed since its check. It starts nothing: the check stays a command you type.
- **A badly written brain note is caught at once in Codex and Copilot too.** When an agent edits a note and breaks its header, Cairn tells it what to fix in the same turn, as in Claude Code and Kiro.
- **Copilot sessions start with the summary of your brain**, as in Kiro and Claude Code.

### Fixed
- **Copilot specialists follow your rules.** An agent started by the coordinator in Copilot CLI did not receive your Cairn rules, and nothing said so. Each specialist now asks for them.
