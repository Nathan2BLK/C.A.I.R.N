# How to use Cairn in Codex

Prerequisite: Codex has run at least once on this computer (its folder `~/.codex` exists), then finish [Getting started](../GETTING-STARTED.md) (`cairn install --apply`). If you install Codex later, run `cairn install --apply` again.

1. Start a session led by the coordinator: `codex --profile cairn`.
2. The first time, type `/hooks` and trust the two Cairn hooks: the summary of your brain at the start, and the check of a brain note after an edit. Codex runs no hook before you did, and says little about it.
3. Test: ask "search my brain for <a topic you know>". You should see a `brain_search` call from the `cairn` server, with no question asked: reading your brain is approved in advance, writing to it is not.
4. Optional: `cairn portability check codex` starts the real Codex once on a stand-in model, free and without your account, and says what it really applies.

A plain `codex` session keeps your own settings. It still has your Cairn rules, the skills and the agents (ask for `cairn-planner` by name), but not the coordinator, the brain tools or the summary at the start.

What Cairn installs for Codex:

| File | What it is |
|---|---|
| `~/.codex/cairn.config.toml` | The `cairn` profile: the coordinator, the `cairn` brain server, the hooks that run `cairn hook session-start` and `cairn hook post-edit` |
| `~/.codex/agents/cairn-<role>.toml` | One agent per role, with its model if you mapped one (`cairn team model set-model codex <tier> <model>`) |
| `~/.codex/AGENTS.md` | One marked block with your Cairn rules; the rest of the file is yours |
| `~/.agents/skills/<name>/` | The skills, in the folder several tools share |

Cairn never writes in `~/.codex/config.toml`. Codex rewrites that file itself and would put your new settings inside a Cairn block at its end, where the next install would delete them.

What Codex does not apply by itself, so Cairn can only ask the model:

- **The tools of a role.** A Codex agent file cannot limit tools. The planner is told not to edit, but it has the shell. The sandbox and the approvals of your session still apply to it.
- **The team only.** Codex also offers its own agents (`default`, `worker`, `explorer`), and has no list to limit them.

To use the brain tools in every Codex session, add the server to Codex yourself with `codex mcp add`: `cairn doctor` prints the command and arguments when an agent needs it.

Problems: an `AGENTS.override.md` in `~/.codex` replaces `AGENTS.md`, so your Cairn rules are not read. `CODEX_HOME` set to another folder hides everything Cairn installed. `cairn portability` warns about both. `cairn verify codex` checks the installed files.

Not tried yet: the Codex app, the IDE extension, a signed-in account, Windows and macOS. The files were tried with Codex CLI 0.180.0 on Linux.
