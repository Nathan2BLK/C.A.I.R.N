## [Upcoming 1.2.0]

### Why update
- **See what a conversation costs before you send, not after.** A gauge says how full it is, Cairn warns before the waste, and one click starts fresh with a summary.

### Added
- **What fills a conversation, live.** A gauge under the message box; the *Usage* tab splits the context into the tool itself, instruction files, the team, skills, connected services and the conversation, with the largest entries, the messages that still fit and the cost of each one. Counted and estimated numbers are told apart, and what a tool does not give is said. Claude Code gives the whole picture; Copilot CLI and Codex the total; Kiro CLI a percentage.
- **Advice when there is something to do.** The conversation is nearly full, the provider's low-price copy has expired, steps keep failing on a lighter model, a lighter model is enough, or skills and agents take a lot of room. Fixed rules: no model is asked and nothing changes by itself.
- **Start fresh with a summary.** A new session in the same tool, folder, agent and model (or another model), told what was said by a text you can read first. It is made by rules and costs nothing. API: `fresh` and `option` on `POST /api/workspace/sessions/<id>/switch`, `context` on a session.
- **A line in the conversation when the tool summarised it**, with the size before and after.
- **Conversations and cost, in Control.** Every open conversation with how full it is and what it costs, what is sent with every message before you write a word, and a line under *Needs you* when a conversation is about to be cut short.
- **The Claude Code status line says more** (`cairn statusline`): how full the context is, what the session cost, and, only when it matters, an expired cache or a plan limit from 80%.
- **What Cairn adds is measured** (`scripts/context-cost.mjs`, for maintainers): 972 tokens per message in Claude Code 2.1.357, and a session in the coordinator starts 5,468 tokens lighter than Claude Code alone.
