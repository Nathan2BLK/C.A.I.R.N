### Why update
- **A team brain keeps itself in step.** Set a brain to *Shared with a team* and Cairn saves your notes, brings in those of the others and shares yours every hour, with a journal of your own per day. See Added.

### Compatibility
- Nothing to do: a brain that does not say it is shared works exactly as before, with one journal per day and no push you did not ask for. An earlier version of Cairn ignores the setting: it keeps writing the common journal of the day, which still merges.

### Added
- **Shared mode for a brain.** Settings › **Who writes in it**, or `cairn brain sync --mode shared`. The journal becomes one note per day and per person (`Journal/2026-12-23 Ana.md`), and the new job **Share team brains** (Scheduled, off until you choose it) commits, merges and pushes every hour. Each computer chooses which brains it shares: a brain you receive never starts it. Every file in the folder is sent, except privacy-red notes and ignored files; a file that a teammate's `.gitignore` change uncovers is held back and named. The checks of a push you start apply, nothing is force-pushed, and Home tells you when it needs you.

### Changed
- **A pull never replaces a file your computer ignores** with one of the same name that comes in: it stops and names it.
