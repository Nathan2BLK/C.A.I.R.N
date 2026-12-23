## [Upcoming 1.2.0]

### Why update
- **See for yourself that Cairn keeps its promises.** `cairn guarantees`, and Guarantees on the Control screen, list what Cairn promises (it runs on your computer, goes online only when you say, calls no model behind your back, leaves no trace in your work folders, keeps private notes private…) and check each promise on your own installation. It only reads, stays offline and calls no model.

### Added
- **`cairn guarantees`.** Sixteen promises, each with how it is held: checked on this computer, held by named tests, or words only (Cairn says so). Twelve are checked live: a note you marked red is asked for through the door agents use and must be refused, a made-up key must come out masked, the files Cairn wrote for your tools are compared with what you approved, your work folders are searched for Cairn files, and the settings of your AI tools are searched for keys another program left there (place and kind are shown, never the value). `cairn guarantees <id>` says why the promise exists, what it does not cover, what you may adjust and which tests hold it. Exit 1 when a promise is broken; `--json` is `cairn.guarantees/1`. The hub serves the same as `GET /api/guarantees`. See [What Cairn guarantees](docs/GUARANTEES.md).
- **A list of every time Cairn went online.** Each git fetch, pull, push or clone Cairn makes, each call to GitHub, adds one line on your computer with the time, the verb and the host; never a path, a whole address or a login. `cairn guarantees journal` shows it; `off` stops it, `clear` empties it. It does not see what the AI tools themselves send.

### Security
- **A new way out or a new program is a written decision.** Tests now fail when a source file that can reach the network, or that starts another program, is not on a closed list with its reason; only three files may start an AI tool. Each background job says whether it goes online.
- **The security page said the GitHub CLI's token was never read.** It is read for one thing, the Copilot quota you allow on the Usage screen, sent to api.github.com only and never stored; the page now says so.

### Compatibility
- Nothing to do. Packs, brains and settings are untouched. Two new files appear in the Cairn home: `state/egress.jsonl` and, if you turn the list off, `state/egress-config.json`. An older Cairn ignores both; going back is safe.
