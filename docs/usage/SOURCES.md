# Usage sources: capability map

Status: **confirmed by test on the maintainer's machine, 2026-12-08** (method in [TEST-PROTOCOL.md](TEST-PROTOCOL.md): `cairn usage probe snapshot`, one short message in one interface, `cairn usage probe diff`, and each tool's own UI value noted). Read only field names, keys, dates and numeric usage or quota values: no message content, prompts, answers or credentials. Microsoft Copilot (`Microsoft.Copilot_*`, Microsoft 365) is a different product and is never read.

## Units

- Copilot: 1 credit = 1 AIU = `nano_aiu / 1e9` (about 0.01 USD, unofficial, R8). GitHub shows a monthly quota in credits (Copilot Business: 50,000, reset on the 1st at 00:00 UTC).
- Kiro: credits (Kiro's own unit). Over the limit Kiro charges `overageRate` (0.04 USD per credit).
- Claude Code: tokens (`token`), read from its transcripts: input + cache writes + output per reply; cache reads are kept apart (`cached`). Claude subscriptions have no per-call credit, so Cairn shows tokens and never converts them to money.
- Copilot credits, Kiro credits and Claude Code tokens are **never added together**.

## Evidence

The same message, `Reply with the single word: ok`, typed in each interface:

| Test | Surface (model) | UI shows | `session-store.db` `assistant_usage_events` | `events.jsonl` | Other | Quota written? |
|---|---|---|---|---|---|---|
| 1 | VS Code Chat panel (MAI Code 2) | 7.3 credits | 1 call, `initiator` user, 7.32345 | `usage_record` 7.32345, checkpoint 7.32345 | `client_name: vscode-agent-host`; nothing in the old `chatSessions` / transcripts | no |
| 2 | VS Code Agent view (MAI Code 2, Autopilot) | 1.25 + the autopilot completion | 2 calls: user 1.24905 + agent 0.08894 | same | `agentSessionData/*/session.db` quota snapshot did **not** move | no |
| 3 | GitHub Copilot app (MAI Code 2) | 2.42 | 1 call, user, 2.41521 | `usage_record` 2.41521 | `data.db` `sessions.total_nano_aiu` 2.41521; `client_name: github/autopilot` | no |
| 5 | Copilot CLI 1.0.119-3 (MAI Code 2) | 4.58 AIC | 1 call, user, 4.5785 | `usage_record`, checkpoint, `session.shutdown` 4.5785 | `last_client_name: github/cli` | no |
| 6 | Kiro IDE (Claude Haiku 4.5, Free) | Est. 0.02; quota 0.89 → 0.91 / 50 | n/a | n/a | `messages.jsonl` `usage_summary` 0.021549 at turn end; `state.vscdb` `usageState.currentUsage` 0.89, then 0.91 after the usage panel reload (= UI) | yes, in `state.vscdb` when Kiro refreshes its limits |
| 4 | Both open | not needed: every write carries its own session id and client | | | | |

GitHub billing page during the tests: 17,354 → 17,522 → 17,659 → 18,025 credits. It lags this laptop by minutes. At 12:10Z the local December total was 21,241, while GitHub showed 17,522 at 12:09Z. No usage from another machine was seen.

## Capability map

| Surface | Consumption | Quota and reset | Exact? | Fresh? | Verdict for Cairn |
|---|---|---|---|---|---|
| GitHub Copilot app | `~/.copilot/session-store.db` `assistant_usage_events` (per call: `model`, `initiator`, `total_nano_aiu`, `created_at`); surface from `session-state/<id>/workspace.yaml` `client_name` `github/autopilot` | none on disk | yes, matches the UI to its precision | live (each call) | good |
| VS Code Chat panel | same store; `client_name: vscode-agent-host` (the panel runs on the same agent host as the Agent view) | none | yes | live | good |
| VS Code Agent view | same store; `client_name: vscode-agent-host` | `turn_usage` quota snapshot exists but did not move with new turns | yes | live | good; do not use its quota |
| Copilot CLI | same store; `client_name` or `last_client_name: github/cli` | none | yes | live | good |
| Kiro IDE | `~/.kiro/sessions/<ws>/sess_<id>/messages.jsonl` `usage_summary` `promptTurnSummaries[].usage` | `%APPDATA%/Kiro/User/globalStorage/state.vscdb`, key `kiro.kiroAgent` → `kiro.resourceNotifications.usageState.usageBreakdowns[0]`: `currentUsage`, `usageLimit`, `resetDate`, `overageRate`, `overageCap`; `timestamp` | yes (quota rounded to 0.01) | per turn at turn end; quota when Kiro refreshes its limits | good |
| Claude Code (terminal and the Code tab of the Claude desktop app) | `~/.claude/projects/<project>/<session>.jsonl` and `<session>/subagents/*.jsonl`, `type: assistant` lines: `message.usage` (`input_tokens`, `cache_creation_input_tokens`, `cache_read_input_tokens`, `output_tokens`), `message.model`, `message.id` + `requestId` (one reply is written once per content block: counted once) | none on disk | tokens exactly as Claude Code reports them | live (each reply) | good (not yet confirmed by the test protocol). The same files feed `cairn eval replay` and `cairn eval baseline` (tool calls, dispatches, outcomes; [REPLAY.md](../REPLAY.md#claude-code)) |

**Recommendation.** All Copilot surfaces are equally good for Cairn now: one exact source, written live, labelled per surface. No surface needs to be avoided. Two things to know:

- In Autopilot mode, the Agent view adds an `initiator: agent` call after the answer (the "task completed" check, 0.089 credits in test 2). It is real spend, and the ledger keeps it with its initiator.
- The same message cost 7.3 credits in the Chat panel and 1.25 in the Agent view. A cold prompt cache on a fresh chat with an agent file attached is the likely cause; the token detail can confirm it.

Kiro is fine for Cairn: per-turn credits are exact and immediate, and the quota is exact whenever Kiro refreshes it.

**Copilot quota.** There is no fresh local source: the app writes none, and the Agent view snapshot does not move. Cairn offers two ways, chosen in the hub:

1. **Enter it yourself** (default): the monthly quota and the reset date, in the hub settings.
2. **From GitHub, opt-in**: `copilot_internal/user` with the token of the signed-in GitHub CLI, read at call time and never stored. Off by default, revocable. The hub shows when it last fetched and that the API is undocumented. Details and safeguards are in [docs/hub/API.md](../hub/API.md#copilot-quota-from-github-opt-in).

## What Cairn reads (implemented)

- **Copilot consumption**: `cairn usage collect` reads `session-store.db` first: one ledger row per call, with `source: session-store`, `call_id`, `initiator` and `surface` (`copilot-app`, `vscode`, `copilot-cli`).
  - `events.jsonl` is read only for sessions the store does not have (older than the store, or another runtime), and for calls that predate the store's first call of a session. The collect notes say so.
- **Fork copies**: a forked or resumed session replays its parent's events in its own `events.jsonl`, with the same timestamps. The earlier collector counted those copies again. Each replayed call is now kept once, on the session created first (the parent, by `workspace.yaml` `created_at`).
  - As of 2026-12-08 12:36 UTC, on this machine: the old ledger had 129,469 Copilot AIU, and 83,500 AIU after migration (36 % less). The difference is the store calls, plus 2,921 `events.jsonl` calls that no other source has.
  - As of 2026-12-08 13:37 UTC (dry run on a copy of the same ledger): 27,383 rows removed, reported by reason.
    - 25,251 rows (105,657.63 AIU) were copies of `session-store.db` calls, replaced by the store's own rows.
    - 1,859 rows (4,873.34 AIU) were fork copies of another session's calls.
    - 273 rows (5,345.20 AIU) came after the store's first call of their session but matched no single store call. They are mostly aggregate checkpoint deltas, and the store counts those calls itself.
    - The total after migration was 91,435.7 AIU, higher than at 12:36 because the store had recorded the calls made since. A QA dry run earlier that day saw 70 such rows (4,440.75 AIU). The figures move as sessions continue.
  - The migration runs inside `collect`. It removes the replaced rows, keeps a `ledger.jsonl.bak-<time>` backup (the oldest, from before the first migration, and the last 3 are kept) and lists the removals by reason, with AIU, in its notes. It is idempotent, and December equals the `session-store.db` sum exactly.
  - **If the store later goes missing, becomes unreadable or changes schema**, sessions already collected from it stay covered by their ledger rows: nothing comes back from `events.jsonl`, so the total does not move. Their newer calls wait until the store is readable again, and the notes say so.
  - One writer at a time: run collects one after the other. A collect running at the same moment as a migration could lose the rows it appends.
  - Store rows without a session id or with an invalid `created_at` are skipped and counted in the notes.
- **Quota**: `GET /api/usage` returns a `quota` block per tool: used, limit, reset, pace, projection to the reset, level (orange above 80 %, red above 100 %), source and freshness. Money appears only for a rate you entered. Without a known quota there is no percentage, only the pace and an invitation to enter it.
  - During the first 2 days of a cycle the level is `early` (`lowConfidence`): no orange or red from the projection alone, only when use is already over the limit.
  - **A snapshot whose reset has passed is stale and is dropped.** For Kiro, its state from the previous cycle gives way to this cycle's session credits on a calendar month, with no limit until Kiro refreshes. For Copilot, an old GitHub answer gives way to the values you entered. The note says "snapshot stale", and only rows from the cycle start count.
  - A reset keeps its time of day. Kiro state that is not valid JSON is reported as unreadable, not as missing.
- **Kiro Crew specialist runs** (`core/usage/kiro-crew.mjs`): Kiro Crew deletes a specialist's Kiro session folder when its run ends, so a run that starts and ends between two collects never reaches `messages.jsonl` as far as Cairn can read it. In the case measured (December 2026, 28 runs), Kiro Crew's own accounting held about 45 % more specialist credits than the ledger. Kiro Crew's log keeps them, and `cairn usage collect` reads it too: `<Kiro Crew home>/crew-log/sessions/<sess_id>-<8 hex>/log.jsonl`, `CAIRN_KIRO_CREW` for the Kiro Crew home, else the `crew` folder beside the Kiro sessions folder (`~/.kiro/crew`). Not a documented contract: the format is observed, every field is checked, and an event that does not have the fields is counted in a note, never thrown.
  - **What is read**: the `session` header (`id`, `agent`: the coordinator session), `subagent/spawned` (`agent_id`, `agent`), `subagent/completed` and `subagent/failed` (`agent_id`, `credits`, `child_sid`, `ms`), `background/completed` (`credits`, `model`) and, only when a spawn event is missing, `projections/subagents.json` `state.by_id[<agent_id>].agent`. Task text, prompts, failure reasons and messages are never read or kept.
  - **No credit twice.** `child_sid` is the id the ledger already uses for that specialist's session. A run adds only what the ledger lacks for that id: the crew's credits minus the credits the ledger (and the same collect's own rows) holds for it, when positive. A run whose session folder still exists is left to `messages.jsonl` and counted in `stillOnDisk`; once the folder is gone the run is settled from the log. The row is keyed by the run (`call_id: crew-run:<agent_id>`, `source: kiro-crew-log`), so reading the log again adds nothing. A run that failed counts too: its credits were spent. A subagent/failed event of a run that was interrupted has no credits and no child_sid: it is skipped and counted in the collect notes (its session folder, if Kiro still holds it, is read from messages.jsonl).
  - **Background credits** (a session title, memory work Kiro Crew asks for on the side) are in no session folder: one row per event (`call_id: crew-bg:<seq>`), under the coordinator session, model as reported. In the case measured the coordinator's `messages.jsonl` credits equalled the crew's own turn credits exactly, so these are not in the ledger already.
  - **Agent and parent.** The recovered row carries `agent` (`planner`) and `parent_session_id` (the coordinator), so Usage folds it under the coordinator. For rows an earlier collect already took, the hub's collect job also writes the specialist into the session summary (`hub/sessions.json`: agent, `subagent`, parent), so they stop showing as an unknown agent, and a hand-off whose result named the run id carries the cost of its run.
  - **What stays unexplained.** A collect run before the log exists (or with the log cut: only `log.jsonl` is read, not sealed segments) recovers nothing for those runs. Kiro's own counter for the cycle (943 of 1000 on that machine) is lower than the ledger since 1 December because the cycle starts later and the ledger also holds Kiro CLI and IDE sessions that Kiro Crew never ran; the log does not name the model of a recovered run, so its ledger row says `unknown`. When usage is read for the hub (`core/usage/model-gaps.mjs`), such a row is counted on the model of the nearest other run of the same agent, else on the `model` of that agent's file in `~/.kiro/agents/`; By model says how many credits were placed this way (`modelGaps.deduced`) and how many stay without a model (`modelGaps.unknown`). The ledger is not changed and the amounts stay exact. `~/.kiro/crew/usage/tokens/<date>.jsonl` (daily buckets, undocumented) is not read.

- **Claude Code consumption**: `cairn usage collect` reads `~/.claude/projects/<encoded-cwd>/<session-id>.jsonl` and `<session-id>/subagents/agent-<id>.jsonl` (`CAIRN_CLAUDE_PROJECTS` overrides the folder). One ledger row per reply, unit `token`, exact: input + cache writes + output in `cost_native`, cache reads apart in `cached`, cache writes in `cache_write_tokens`. Message text, prompts, tool input and agent descriptions are never kept.
  - **Deduplication**: Claude Code writes one line per content block of a reply, each with the same `message.id`, `requestId` and usage; a reply is counted once by `message.id` + `requestId`. `<synthetic>` replies (no model call) are skipped.
  - **Per session** (`cairn usage report`, `claudeCode` in `--json`): models used, tokens by kind (input, output, cache writes, cache reads, total), replies, sub-agents (distinct ids), the agents named and whether a Cairn agent (`cairn:<role>`) ran. Sub-agent replies count under the session that started them.
  - **Assumptions** (Claude Code 2.x on-disk format as described by public write-ups of its transcripts, December 2026; not an Anthropic-documented contract, and not yet confirmed by the test protocol): a sub-agent file lives in `<session-id>/subagents/`, so its parent session is that folder's name even when its lines carry their own `sessionId`; its `agent-<id>.meta.json` holds `agentType` (for Cairn: `cairn:<role>`); assistant lines may carry `isSidechain`, `agentId` and `attributionAgent` (the sub-agent type); a session started with `--agent` or the `agent` setting writes a line `{ "type": "agent-setting", "agentSetting": "cairn:coordinator", "sessionId": … }` (confirmed on a real Claude Code 2.1 install, December 2026; it can sit anywhere in the file, so it names the whole session). The same file can sit in two project folders when a project folder was renamed or copied: Cairn reads it once, and counts replies once by message id across files. When none of these names an agent, the reply has no `agent`: Cairn never infers one from text. Older transcripts that inline sub-agent lines (`isSidechain: true`) in the session file count under that session.
  - Ledger rows collected before sub-agent ids were recorded have no `agent_id`: the report counts them as `subagents_unattributed` replies, never as a guessed number of sub-agents.

## Session names (Hub only)

Hub > Usage > Sessions shows the name the tool itself gives a session, with the short id beneath it. A name is user-derived text, so it is handled apart from the numbers above:

- It is read from the tool's own files when the Sessions list opens (`GET /api/usage/session-titles`, token-gated), and shown only in the local Hub. It is never written to the usage ledger, `hub/sessions.json`, `cairn usage report` or `cairn usage agents` (also with `--explain`), exports, bug reports, audit or eval files, or logs. `test/usage-session-titles.test.mjs` proves this and fails when any module other than the Hub server imports the reader.
- Only title fields are read. No message, prompt or answer is opened for a name.
- A name is cut to 80 characters and secrets in it are masked. Placeholders ("New Session", "Untitled"), context a hook injected (a value that starts with `[` and has no text after the closing bracket), empty values, multi-line values and, for names the tool derives itself, anything over 80 characters are dropped. A session without a usable name keeps showing its id; the screen says how many were left out.

| Tool | Where the name is | Used when |
| --- | --- | --- |
| Kiro Crew chat | `<kiro>/crew/sessions/<chat>.jsonl`, first line (`title`); `crew/session_map.json` says which chat runs which Kiro session | Not marked `title_low_signal`. Wins over the IDE title |
| Kiro (IDE) | `<kiro>/sessions/<workspace>/<session>/session.json`, `title` | Next, when the chat has no name |
| Kiro CLI | `<kiro>/sessions/cli/<session>.json`, `title` | Often empty: such a session has no name |
| Copilot app, VS Code agent, Copilot CLI | `session-state/<session>/workspace.yaml`, `name` (`user_named: true` when the person renamed it); then `session-store.db`, table `sessions`, column `summary` | A chosen name always. A derived name or summary only when it is 80 characters or less |
| Claude Code | `<session>.jsonl` records `custom-title` (renamed), then `ai-title` (generated), then `summary` (older sessions); the last of each kind counts | Transcripts over 32 MB are not read for a name |

Kiro specialists that Kiro Crew starts and later deletes leave no session folder, so they cannot be named. The Claude Code record names are read from the transcript format as described in public write-ups (as for the assumptions above); a Claude Code version that stores names elsewhere shows ids until the reader learns the new place.

## Open points

1. The 0.028 Kiro credit gap seen before the tests (session credits 0.8623 against 0.89) is still unexplained. The UI shows Kiro's own figure.
2. `copilot_internal/user` has not been called on this machine yet. The first real call, after a user opts in, validates the parsing: `used = entitlement − quota_remaining + overage_count`.
3. The Chat panel versus Agent view cost difference for the same message (cache) needs a token-detail check.

## Which agent a session ran as (Copilot)

Copilot has no documented field for the session's agent. What Cairn reads, and the public reports behind each rule (checked December 2026):

- `subagent.selected` (`data.agentName`; VS Code: `vscode-agent-<hash>` plus `agentDisplayName`) before or between messages: the agent picked with `--agent` or in the app.
- `subagent.selected` then `subagent.deselected` before the first `user.message`: Copilot dropped the agent (start-up race, or a project folder that is not trusted, where the app falls back to the default agent without a prompt; github/copilot-cli#5124). The session is the default chat; the hub names the dropped agent apart.
- `subagent.selected` while a `task` call runs, or with a top-level `agentId`: the agent a hand-off called. VS Code's Chat panel logs only these; it does not apply the agent picked in its picker to Copilot agent-host sessions (microsoft/vscode#343405).
- `/agent <name>` during a session writes no event; the agent's instructions are put in front of the next message as an `<agent_instructions>` block in `user.message` `data.transformedContent` (github/copilot-cli#2838). Cairn reads the name from a name attribute, a Cairn agent file's heading, or a one-word heading, else records "(custom agent)"; the text is never kept.
- A session's agent is the one most typed messages ran under. `cairn usage agents` prints what was found, per tool, as counts.

