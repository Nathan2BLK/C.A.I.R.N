### Security
- **Hardening of Codex sessions in the Workspace.** Cairn holds the adapter in the mode that asks before each change, whatever approvals you chose, and does not run a session it cannot hold there. Codex answers are given once, never "always".
- **Hardening of Accept edits and Assisted.** The settings folders of more AI tools are always asked, like those of Claude Code and Kiro.
- **A Codex session says what Codex already allows on its own**: commands allowed in your Codex rules, hooks that answer for you, connected tools approved in advance, and settings a project brings. Codex runs those without asking Cairn.

### Fixed
- **The brain tools are there as soon as a brain is connected.** When Cairn was installed before the brain, Claude Code remembered the brain server as broken and left it out for about 15 minutes.
- **"Still true" works on a note without a source.** It was refused with a message only a developer could read.
- **Proof of done reads the commands of Codex**, which runs each one through a shell.
- **A change Copilot asks to make reads as a diff**, not as raw data.
- The install hint of the Codex adapter names its new package.
