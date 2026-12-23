### Why update
- **Choose how much the agents do alone.** Assisted lets low-risk work go ahead and asks you for the rest, with the risk and the reason. Full trust asks nothing for one hour, after a warning. Your own rules (alone, ask me, never), for every agent or one of them, hold at every level. See Added.

### Compatibility
- Approvals: your sessions keep asking you unless you choose otherwise; *Ask me* is now called *Controlled* and is the same level. Your rules for agents are saved as `autonomy` in the hub settings, only once you set one; an older Cairn ignores them, so its sessions do not apply them.

### Added
- **Autonomy levels in the Workspace.** Under *Approvals*: **Controlled** (was *Ask me*), **Accept edits**, **Assisted**, **Full trust** and **Plan only**. Each request now shows its risk and why, worked out by fixed rules (no AI judges it), for mail and document agents as well as code. **Your rules** set *Alone*, *Ask me* or *Never* for reading elsewhere, changing, running commands, going online, installing, deleting and sending, for every agent or one; the strictest wins, and running sessions follow at once. Once an agent has read content from outside, sending out is high risk again. Full trust needs your confirmation, lasts one hour at most, shows the time left with a button to end it, and is never remembered. It is not a sandbox: an allowed command runs with your rights. `cairn workspace run --level auto` works too; Full trust stays in the Workspace. New route `/api/workspace/rules`.

### Fixed
- **Scheduled tasks follow your rules for agents.** *Ask me* and *Never* hold there too, and *Alone* never gives a task more than you set it up with. *Web pages* opens pages only: a command that goes online is judged as a command, in every tool.
- **Accept edits asks before an agent changes the instructions agents follow** (`CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, `copilot-instructions.md`, `.cursorrules`): a line slipped in there would outlive the session.
