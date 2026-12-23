# How to use Cairn in VS Code (chat, agent mode and Agents window)

Prerequisite: finish [Getting started](../GETTING-STARTED.md). VS Code reads the same `~/.copilot` files as the Copilot desktop app, so Cairn writes nothing VS Code-specific.

1. Run `cairn install --apply`, then restart VS Code.
2. Open **Customizations** (from the chat or the Agents window) and check:
   - **Tools / MCP Servers**: `cairn` is listed from `~/.copilot/mcp-config.json`. If it shows "Disabled (Globally)", switch it on once.
   - **Agents**: `coordinator` is present.
3. Start a **new** chat, choose agent **coordinator**.
4. Test: ask "search my brain for <a topic you know>". The model should call `brain_search`.

Notes:
- The Migrations page should not list Cairn items. If it does, update Cairn and run `cairn install --apply` again (it removes old copies).
- If the model says the brain tools are unavailable, update Cairn, run `cairn install --apply` again and open a new chat.

Problems: see [Troubleshooting](../TROUBLESHOOTING.md) and [Provider notes](../PROVIDER-NOTES.md).
