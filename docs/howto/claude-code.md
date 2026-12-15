# How to use Cairn in Claude Code

Prerequisite: finish [Getting started](../GETTING-STARTED.md) (`cairn install --apply`, then `cairn doctor` shows Claude Code as installed).

Cairn turns the enabled packs into one Claude Code plugin in `~/.claude/skills/cairn`. Claude Code loads it in place as `cairn@skills-dir`: there is nothing to install from a marketplace, and every `cairn install --apply` regenerates it when your packs or tiers change. It works in the terminal (`claude`) and in local sessions of the **Code** tab of the Claude desktop app, which read the same `~/.claude` folder.

1. Start a **new** Claude Code session. A session that is already open does not load the new plugin.
2. Run `/plugin`: `cairn@skills-dir` is listed and enabled. Run `/mcp`: the server `plugin:cairn:cairn` is connected.
3. Start a session led by the coordinator: `claude --agent cairn:coordinator`. To make every session start as the coordinator, including the desktop app's Code tab, add `"agent": "cairn:coordinator"` to `~/.claude/settings.json` (or to one project's `.claude/settings.local.json`). Cairn never edits those files for you.
4. Test: ask "search my brain for <a topic you know>". You should see a `brain_search` call from the cairn server with your notes. Claude Code asks before the first call of each brain tool; in a non-interactive run (`claude -p`) allow them up front, for example `--allowedTools "mcp__plugin_cairn_cairn__*"`.

What Cairn installs for Claude Code, all inside `~/.claude/skills/cairn`: one agent per enabled role (`cairn:<role>`, with the model of its tier: light is Haiku, standard Sonnet, deep Opus unless you map other models), the skills of the enabled packs, two session hooks and an after-edit hook that call `cairn hook` (the after-edit hook checks a brain note Claude edited by hand and tells Claude what to fix; it stays silent for every other file), and the `cairn` MCP server (`cairn mcp serve`). Hooks and the server start Cairn with the absolute paths of the Node and the Cairn copy that ran the install, because Claude Code on Windows cannot start the `cairn.cmd` shim by name; run `cairn install --apply` again after moving Cairn. The server reads the brain configured in Cairn (`cairn config set vault <folder>`). Only `cairn:coordinator` can start other agents, and only the Cairn roles. Your own settings, `CLAUDE.md` files and other plugins are never touched; `cairn rollback` removes the plugin folder, and so does `cairn uninstall --apply --tool claude-code`.

Not available: a Claude Code session started with an API key or token (`ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`), `--bare` or `--safe-mode` still loads `~/.claude/skills`; cloud sessions and the claude.ai chat do not, because the plugin lives on this computer.

Problems: see [Troubleshooting](../TROUBLESHOOTING.md) and [Provider notes](../PROVIDER-NOTES.md).
