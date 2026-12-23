# How to use Cairn in Claude Code

Prerequisite: finish [Getting started](../GETTING-STARTED.md) (`cairn install --apply`, then `cairn doctor` shows Claude Code as installed).

Cairn turns the enabled packs into one Claude Code plugin in `~/.claude/skills/cairn`. Claude Code loads it in place as `cairn@skills-dir`: there is nothing to install from a marketplace, and every `cairn install --apply` regenerates it when your packs or tiers change. It works in the terminal (`claude`) and in local sessions of the **Code** tab of the Claude desktop app, which read the same `~/.claude` folder.

1. Start a **new** Claude Code session. A session that is already open does not load the new plugin.
2. Run `/plugin`: `cairn@skills-dir` is listed and enabled. Run `/mcp`: the server `plugin:cairn:cairn` is connected.
3. Start a session led by the coordinator: `claude --agent cairn:coordinator`. To make every session start as the coordinator, including the desktop app's Code tab, add `"agent": "cairn:coordinator"` to `~/.claude/settings.json` (or to one project's `.claude/settings.local.json`). Cairn never edits those files for you.
4. Test: ask "search my brain for <a topic you know>". You should see a `brain_search` call from the cairn server with your notes. Claude Code asks before the first call of each brain tool; in a non-interactive run (`claude -p`) allow them up front, for example `--allowedTools "mcp__plugin_cairn_cairn__*"`.

Live check (optional, spends credits): `cairn verify` reads files only. To prove that Claude Code itself loads the plugin and reaches the brain, `cairn verify --live claude-code` starts one non-interactive run:

```powershell
cairn verify --live claude-code        # prints the command, model and cost, runs nothing (exit 2)
cairn verify --live claude-code --yes  # runs it
```

Without `--yes` it prints the exact command (`claude -p "<fixed prompt: call the cairn brain_search tool once with the query cairn-live-check>" --allowedTools "mcp__plugin_cairn_cairn__*" --output-format stream-json --verbose --model haiku --max-turns 4 --max-budget-usd 0.5 --no-session-persistence`), the model of the light tier (Haiku unless you mapped another one) and the estimated cost, about $0.02 to $0.10 on Haiku at API prices (on a Claude plan it counts against your plan usage instead); the run is capped at $0.50 by `--max-budget-usd`. With `--yes` it runs in an empty temporary folder (so no project's `.mcp.json`, hooks or `CLAUDE.md` take part), stops after `--timeout` seconds (180 by default), and passes only when the transcript holds a real `mcp__plugin_cairn_cairn__brain_search` call; a reply that only names the tool does not count. It reports the cost and tokens Claude Code gives in its result. A failure is named with its fix: `not-installed`, `not-found` (`claude` not on PATH), `not-signed-in`, `permission-denied` (a deny rule covers the cairn tools), `tool-not-called` (with the cairn MCP server status from the session), `timeout` or `error`. It never runs in CI (`CI` set), even with `--yes`. `--json` gives every field. The output format is `stream-json` rather than `json` because only the stream carries the tool calls.

What Cairn installs for Claude Code, all inside `~/.claude/skills/cairn`: one agent per enabled role (`cairn:<role>`, with the model of its tier: light is Haiku, standard Sonnet, deep Opus unless you map other models), the skills of the enabled packs, two session hooks and an after-edit hook that call `cairn hook` (the after-edit hook checks a brain note Claude edited by hand and tells Claude what to fix; it stays silent for every other file), and the `cairn` MCP server (`cairn mcp serve`). Hooks and the server start Cairn with the absolute paths of the Node and the Cairn copy that ran the install, because Claude Code on Windows cannot start the `cairn.cmd` shim by name; run `cairn install --apply` again after moving Cairn. The server reads the brain configured in Cairn (`cairn config set vault <folder>`). Only `cairn:coordinator` can start other agents, and only the Cairn roles. Your own settings, `CLAUDE.md` files and other plugins are never touched; `cairn rollback` removes the plugin folder, and so does `cairn uninstall --apply --tool claude-code`.

Status line (optional): Claude Code can show one line under the prompt from a command of yours ([its `statusLine` setting](https://code.claude.com/docs/en/statusline)). `cairn statusline` prints `cairn | brain work | coordinator | Opus | context 62% | $1.24 | 12.3k tok today | 2 proposals`: the active brain, the Cairn agent the session runs as (when `agent.name` is `cairn:<role>`), the model (`model.display_name`), how full the context window is, what the session cost (Claude Code's own estimate; your plan may cover it), the Claude Code tokens of today and the proposals waiting for `cairn propose`. Two more parts appear only when they matter: *cache expired, next message rereads 124k* when the low-price copy of a long conversation is gone, and a plan limit from 80% on. Cairn never edits `~/.claude/settings.json`: print the block and paste it there yourself:

```powershell
cairn statusline --print-config
```

It prints `{"statusLine": {"type": "command", "command": "\"<node>\" \"<cairn>/cli/bin/statusline.mjs\"", "padding": 0}}` with the absolute paths of this Node and Cairn (forward slashes, so Git Bash on Windows runs it; run it again after moving Cairn). That entry loads only the status line code, so the line comes back in a few tens of milliseconds; it reads only small local files and never builds an index, collects usage or uses the network. Segments it cannot show are left out of the line: no Cairn agent (a plain `claude` session), no model in the input, and no tokens when there is no usage ledger yet (`~/.cairn/usage/ledger.jsonl`, written by `cairn usage collect`; the count is as of the last collect, and only the last MiB of the ledger is read: a `+` after the count says it may be higher). Any error prints just `cairn`, never a message. `cairn statusline --json` (with the session JSON on stdin) shows every segment and why each missing one is missing.

Not available: a Claude Code session started with an API key or token (`ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`), `--bare` or `--safe-mode` still loads `~/.claude/skills`; cloud sessions and the claude.ai chat do not, because the plugin lives on this computer.

Problems: see [Troubleshooting](../TROUBLESHOOTING.md) and [Provider notes](../PROVIDER-NOTES.md).
