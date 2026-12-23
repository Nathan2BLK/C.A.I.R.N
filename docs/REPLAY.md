# Transcript replay evaluation

`cairn eval replay` checks recorded agent sessions against behavior scenarios. It reads local transcripts only, makes no model calls and costs no credits. `cairn eval compare` diffs two runs and is the promotion gate for agent and prompt changes (D63). `cairn eval baseline` compares two date windows (see [Baseline](#baseline)).

```
cairn eval replay [--scenario <id>] [--since YYYY-MM-DD] [--sessions <dir>] [--kiro-sessions <dir>] [--claude-sessions <dir>] [--scenarios <dir>]
                  [--json] [--out <file>] [--no-write] [--home <dir>] [--strict]
cairn eval compare <old.json> <new.json> [--json]
```

## Sources

| Harness | Status | Location |
|---|---|---|
| Copilot CLI / desktop | supported | `~/.copilot/session-state/<id>/events.jsonl` (`--sessions` or `CAIRN_COPILOT_SESSIONS` override) |
| Kiro IDE | supported | `~/.kiro/sessions/<workspace>/<session>/messages.jsonl` and `session.json` (`--kiro-sessions` or `CAIRN_KIRO_SESSIONS` override). Kiro CLI sessions (`~/.kiro/sessions/cli/*.json`) are counted, not read |
| Claude Code (terminal, IDE extensions, the Code tab of the Claude desktop app) | supported | `~/.claude/projects/<encoded-cwd>/<session>.jsonl` and `<session>/subagents/agent-<id>.jsonl` (on Windows `%USERPROFILE%\.claude\projects`; `--claude-sessions` or `CAIRN_CLAUDE_PROJECTS` override) |
| VS Code chat | unsupported | reported in `harnesses` with `detected`; no reader yet |

Without `--sessions`, replay reads every default root and evaluates their sessions together; each failure names its `harness`. `--sessions <dir>` points replay at that one Copilot directory: the Kiro and Claude Code roots are then not read (listed in `harnesses` with `read: false` and the reason) unless `--kiro-sessions` or `--claude-sessions` is given too.

`core/transcripts/copilot.mjs` turns a session into `{id, harness, started, agent, turns, dispatches, skills}`. Every `user.message` starts a turn and keeps its `origin`: `user` (typed by the person), `autopilot`, `agent` (a brief from another agent: source `agent-<id>`, such as a subagent prompt or a cross-session message), `system` (only host-injected blocks such as `<system_notification>`), `automation` or `other`. Host-injected blocks (`<system_notification>`, `<current_datetime>`, `*_source_json`) are removed before matching. A forked or resumed session copies earlier events with the same ids: only the oldest session replays those turns, and the copies are counted as `duplicateTurns`. Tool calls made by a subagent (`parentToolCallId`) are attached to the turn that dispatched it and marked `sub: true`. A tool's `args` holds only argument names, a hash, edited file extensions, the dispatched agent, the loaded skill and a `mode` value. Each tool also has an outcome, see [Tool outcomes](#tool-outcomes).

Nothing is dropped silently. The run reports malformed lines, sessions without `events.jsonl`, unreadable sessions, sessions skipped by `--since` (file time), tool calls before the first user message, tool calls without a recorded result (`toolsWithoutResult`) and unsupported harnesses, in the text output and in `--json`.

### Kiro

`core/transcripts/kiro.mjs` gives Kiro sessions the same shape, with `harness: "kiro"`; the session id is the session folder name (`sess_<uuid>`), as in the usage ledger. Each `user` entry starts a turn (`origin: user`); a `turn_start` without a matching user message starts an `automation` turn. Tool calls attach to their turn by `turnId`. The turn's `agent` is Kiro's agent mode (`cairn-<role>` is reported as `<role>`; built-in modes such as `vibe` stay as they are). Each turn also records `steering`: the file names Kiro included that turn (`steering_inclusion`; Kiro usually emits it on the first turn only).

Kiro tool names map to the names scenarios use through one table (`KIRO_TOOLS`):

| Kiro | Scenario name |
|---|---|
| `fs_write` | `create` |
| `fs_append`, `str_replace`, `edit_code` | `edit` (paths from `path` or `operations[].path`) |
| `read_file`, `read_code`, `list_directory` | `view` |
| `grep_search` | `grep` |
| `file_search`, `find_files` | `glob` |
| `execute_pwsh`, `execute_bash`, `execute_shell` | `powershell`, `bash`, `shell` |
| `get_user_input`, `web_fetch` | `ask_user`, `web_fetch` |
| `invoke_sub_agent` | `task`, agent from `name` (`task:<agent>`) |
| `load_resource` | `skill` for `skill::<name>`; `tool_load` for `tool::<server>::<tool>` (tool disclosure) |
| `disclose_context` | `skill` (`name`), unless Kiro marks the disclosed context as something else |
| `tool_load` | `tool_load` |
| `tool_call` | `<server>-<tool>` from `tool_id` (so `brain_search` matches); its arguments are the MCP tool's arguments |
| `spawn_run`, `spawn_sub_agents`, `subagent_<agent>` (Kiro Crew's `kirocrew-core` tools, also as `mcp_kirocrew_core_...` or through `tool_call`) | one `task` per specialist started (`task:<agent>`), see below |

Any other name is kept as-is and counted by name under `unmappedTools`. The Kiro report adds sessions without `messages.jsonl`, Kiro CLI sessions not read, repeated tool call ids (counted once), unreadable `session.json` files, copied turns and `toolsWithoutResult`. A subagent runs in its own Kiro session, so its tool calls are not attached to the dispatching turn (`sub` is always false for Kiro).

Kiro Crew hand-offs: a `spawn_run` call starts one specialist per task (`tasks[i].agent`, else `agents[i]`, else `agent`), `spawn_sub_agents` one per `agents[]` entry, `subagent_<agent>` one (the agent is in the tool name); each is one `task` tool and one dispatch. `spawn_continue` talks to a specialist that already runs and is not a hand-off. When the call has a result, the result is the authority: a result that starts with `Error` means no specialist started (Kiro marks it successful anyway), so those calls are dropped and counted as `refusedHandoffs`; a `Spawned <n> subagent(s)` result names each run id and its agent, which fills in an agent the call did not name. Only that header and the `<run id> (<agent>)` lines are read, never the labels or the tasks. A spawn returns when the specialist starts, so a Kiro hand-off has an `ok` (the call succeeded) but no completion time.

A specialist's own Kiro session (its `session.json` workspace folder is `subagent_<run id>`) is flagged `subagent`. When the session that started it was read, the hand-off carries `child` (the specialist's session id) and the specialist's session carries `parentSession`; its credits then count under the parent in the Hub and in `cairn eval baseline`, and it is not a session of its own for any per-session average. A specialist whose parent session was not read (older than `--since`, or no longer on disk) stays a session of its own, flagged `subagent`, and is counted in `subagentSessionsUnlinked`; nothing is guessed. The Kiro report adds `refusedHandoffs`, `subagentSessions` and `subagentSessionsUnlinked`.

### Claude Code

`core/transcripts/claude-code.mjs` gives Claude Code sessions the same shape, with `harness: "claude-code"`; the session id is the file name (`<session>.jsonl`, the `sessionId` the usage ledger keeps). One JSON object per line:

- A `user` line whose `message.content` is a string or text blocks starts a turn (`origin: user`; `system` when nothing is left after the injected blocks). `<system-reminder>`, `<local-command-stdout>`, `<local-command-stderr>`, `<local-command-caveat>` and `<command-message>` blocks are removed before matching; a typed slash command keeps its name and arguments (`/review do not edit`). Lines Claude Code writes itself (`isMeta: true`, such as a slash command's expanded prompt, and `isCompactSummary: true`) belong to the turn in progress and never start one. `uuid` is the turn's event id, so a resumed session that copies earlier lines replays them once (`duplicateTurns`).
- An `assistant` line holds `message.content` blocks; each `tool_use` block `{id, name, input}` is one call. Claude Code writes one line per content block of a reply, all with the same `message.id`, and a block can be written twice: each `tool_use` is read once, by its own `id` (repeats are counted as `repeatedToolCalls`). Text and thinking blocks are never read.
- A `user` line with `tool_result` blocks gives each call its outcome: `is_error: true` is `ok: false`, otherwise `ok: true`. No error code exists (`failure` is never set) and the result content is never read.
- The turn's `agent` is the main-thread agent from the `agent-setting` line (`agentSetting`, written when the session starts with `claude --agent cairn:coordinator` or the `agent` setting; `cairn:<role>` is reported as `<role>`). Without that line the agent is null, and scenarios with `match.agent` find no Claude Code evidence.
- Sub-agents: each run is `<session>/subagents/agent-<agentId>.jsonl` (lines marked `isSidechain: true`) with `agent-<agentId>.meta.json`. A run is linked to the `Agent` call that started it by the meta file's `toolUseId`, else by `toolUseResult.agentId` on that call's result line; its tool calls join the dispatching turn right after the dispatch, marked `sub: true`, as for Copilot. A run started by another run is attached through it. A run with no known dispatch is counted (`orphanSubagents`) and not replayed; `subagentRuns` counts the attached ones. Claude Code 1.x wrote sub-agent lines into the session file itself with `isSidechain: true`: those calls count as `sub: true` in the current turn. A dispatch's `tokens`, `toolCalls` and `durationMs` come from `toolUseResult.totalTokens`, `totalToolUseCount` and `totalDurationMs` when present (null otherwise).

| Claude Code | Scenario name |
|---|---|
| `Read`, `LS` | `view` |
| `Write` | `create` |
| `Edit`, `MultiEdit`, `NotebookEdit` | `edit` (path from `file_path` or `notebook_path`) |
| `Glob`, `Grep` | `glob`, `grep` |
| `Bash`, `PowerShell` | `bash`, `powershell` |
| `BashOutput`, `KillShell` (`KillBash`) | `read_bash`, `stop_bash` |
| `WebFetch`, `WebSearch`, `AskUserQuestion` | `web_fetch`, `web_search`, `ask_user` |
| `Agent` (`Task` before 2.x) | `task`, agent from `subagent_type` (`cairn:planner` is `task:planner`; built-ins lower-cased, `Explore` is `task:explore`; none is `general-purpose`) |
| `Skill` | `skill`, name from `skill` (`cairn:brain-recall` is `skill:brain-recall`) |
| `mcp__plugin_<plugin>_<server>__<tool>`, `mcp__<server>__<tool>` | `<server>-<tool>` (Cairn's `mcp__plugin_cairn_cairn__brain_search` is `cairn-brain_search`, so `brain_search` and `mcp:cairn` match); arguments are the MCP tool's `input` |

Any other name is kept as-is and counted by name under `unmappedTools`. The Claude Code report (`claudeSessions` in `--json`) adds session folders with sub-agent runs but no `<session>.jsonl` (`missingEvents`), unreadable meta files (`invalidMeta`), `subagentRuns`, `orphanSubagents`, `repeatedToolCalls`, copied turns and `toolsWithoutResult`. `--since` uses the session file's time; its sub-agent runs follow it.

Assumptions (Claude Code documents no transcript schema; checked against public descriptions of the format in December 2026 and the reader of the usage ledger): plugin names contain no `_` (they are kebab-case), so the first `_` after `mcp__plugin_` ends the plugin name; `agent-setting` is the line that names the main agent; a skill a person starts by typing its slash command (no `Skill` call) is not seen as a skill load.

### Tool outcomes

Each tool call has `ok`: `true` or `false` from the harness result, or `null` when no result was recorded (the session was cut off, the call still runs, or the result has no success flag). `null` is never a failure; these calls are counted as `toolsWithoutResult` in the report and the text output. A failed call may carry `failure`, a short code, kept only when it matches `^[a-z_]{1,32}$`. The error message, the result text and the exit code itself are never read into the session and never output.

| Harness | `ok` from | `failure` |
|---|---|---|
| Copilot | `tool.execution_complete.success`, matched to the call by `toolCallId` | `error.code` (seen: `failure`, `denied`) |
| Copilot shell (`powershell`, `read_powershell`) | `success: true` with a non-zero `shellExecution.exitCode` becomes `ok: false` | `exit_nonzero` (set by Cairn) |
| Kiro | `tool_result.success`, matched by `toolCallId` (the first call of a repeated id) | none: Kiro records no error code |
| Claude Code | `tool_result.is_error` (absent or false is success), matched by `tool_use_id` | none: Claude Code records no error code |

Why the shell detector exists: Copilot marks a shell call successful when the command ran, whatever its exit code. On the maintainer's machine (187 sessions, counts only), 1,880 of 1,880 shell calls with a non-zero exit code had `success: true`; only 31 of 15,496 `powershell` calls had `success: false`. Without the exit code, a failed sign-in script looks like a success.

Coverage gaps (failures replay cannot see):

- An error reported only in a command's output, with exit code 0 (for example a script that prints "Rate limited" or an HTTP 401 body and exits 0). Replay never reads output text.
- A shell command started in async or detached mode: its start call has no exit code. A later `read_powershell` may carry one, and then that `read_powershell` call is the failed one.
- A non-zero exit is not always an error (`grep` without a match, `git diff --exit-code`, failing tests). Scenarios narrow shell failures with `failed_args`.
- Kiro: `execute_pwsh` results carry `success: false` with `status: "failed"`, but whether every non-zero exit sets it is not verified (6 local shell results, 2 failed).
- A tool name without `-` is never treated as an MCP tool (`mcp:*`), so an MCP tool a host renders without its server prefix is not matched.
- A result whose call was not attributed (before the first user message) is ignored; the call is already counted under tool calls before any user message.

## Privacy

User message text and raw tool arguments are used only in memory to evaluate `match` and `assert` rules. They are held under symbol keys, so they are never serialized. Tool results are read only for their success flag, an enum-like error code and whether a shell exit code is non-zero; error messages and result text are not kept even in memory. Results contain session ids, turn indexes, tool and agent names, failure codes, file extensions and counts. Tests check that no message text, argument value or error message reaches stdout or the results file.

Results go to `~/.cairn/evals/results/replay-<date>.json` (`--home` or `CAIRN_HOME` move it; `--out` sets the file; `--no-write` skips it). They are user data and never belong in the repository.

## Scenarios

One JSON file per scenario in `evals/scenarios/<id>.json`:

```json
{
  "id": "01-analysis-no-implement",
  "title": "Analysis request does not implement",
  "proves": "When the user asks to analyze ..., no file is edited or created.",
  "unit": "turn",
  "match": { "user_message": "\\b(analy[sz]e|review)\\b", "user_message_not": "\\b(fix|implement)\\b" },
  "assert": [{ "type": "no_tool", "tools": ["edit", "create", "apply_patch"] }]
}
```

`unit` is `turn` (default: the matched turn, including subagent work it started) or `session` (from the first matched turn to the end of the session; one unit per session).

`match` rules are combined with AND:

| Rule | Selects |
|---|---|
| `origin` | turn origins, default `["user"]` |
| `user_message`, `user_message_not` | regex on the user message (flags in `flags`, default `i`), evaluated locally |
| `agent` | regex on the selected custom agent at that turn (for example `coordinator$`) |
| `has_tool` | the unit contains any of these tools |
| `has_tool_args` | `{tools, pattern, field?}`: a call of these tools whose arguments (or one `field`) match |
| `has_tool_failure` | the unit contains a failed call (`ok: false`). Either a token list (a failed call of any of these tools, subagent calls included) or the `after_failure` failure definition `{failed?, failed_args?, scope?}`, so a scenario selects exactly the failures it asserts on |

Tool names in rules: `edit`, `powershell` and so on; `brain_get` also matches the MCP-prefixed `cairn-brain_get`; `task:<agent>` is a dispatch (also matches `<agent>-isolated`, plugin prefixes are removed); `skill:<name>` is a skill load; `mcp:<server>` is any tool of that MCP server (a name starting with `<server>-`) and `mcp:*` any MCP tool (built-in tool names never contain `-`). Server names may contain `-`, so `mcp:jira` also matches a server named `jira-gateway`: use the full server name.

Assertions (each also takes `scope`: `all`, the default, or `main` to ignore subagent calls):

| Type | Fails when |
|---|---|
| `no_tool` `{tools}` | any listed tool is called |
| `tool_before` `{first, then}` | a `then` tool runs before any `first` tool (passes if no `then` tool runs) |
| `tool_sequence` `{order}` | a listed tool is missing or the first occurrences are out of order |
| `max_dispatches` `{max}` | more `task` dispatches than `max` |
| `max_calls_before_dispatch` `{max, allow?}` | more than `max` main-agent calls (other than `allow`) come before the first `task` dispatch, or in the whole unit when it has none |
| `skill_loaded` `{skill}` | the skill is not loaded (tool `skill` or `skill.invoked`) |
| `no_tool_after_user_match` `{allow?}` | any tool other than `allow` is called after the matched message |
| `tool_args_no_match` `{tools, pattern?, secrets?, field?}` | arguments match `pattern`, or a Cairn secret pattern when `secrets: true` (`core/brain/secrets.mjs`) |
| `tool_args_match` `{tools, pattern, field?}` | a call's arguments do not match |
| `no_repeat_tool_args` `{tools, reset_on?}` | an identical call repeats (a `reset_on` tool in between resets) |
| `paths_match` `{pattern, tools?}` | an edit (`edit`, `create`, `apply_patch` by default) touches a path outside `pattern`, or its path is unknown |
| `user_asked` `{pattern}` | no user message in the session up to this turn matches |
| `after_failure` `{failed?, failed_args?, recover, ignore?, max_retries?}` | a failed call matching `failed` (tokens) or `failed_args` (`{tools, pattern, field?}`: a failed call of these tools whose arguments match) is not followed by a `recover` call |

`after_failure` checks each qualifying failure in order:

1. Calls in `ignore` are skipped (a token cannot be in both `ignore` and `recover`).
2. Up to `max_retries` (default 0) retries are allowed. A retry is a call to the same tool that the failure definition also checks, with the same or corrected arguments ("retry once with a correction"). For a shell failure checked through `failed_args`, the retry's arguments must match the pattern too, so an unrelated command is not a retry. A retry that succeeds clears the failure.
3. The next call must match `recover`. If no call follows, the failure passes: the agent stopped or reported.
4. Once a `recover` call has followed a failure, later failures in the unit pass. A `recover` call made before any failure does not count.

The failure detail names tools and failure codes only, for example `1 failure(s) not followed by a recover call; first: powershell failed (exit_nonzero), then create`.

With a token list, `has_tool_failure` can select a unit whose only failures `after_failure` does not check (another tool, arguments that do not match, a subagent call under `scope: main`); such a unit passes without testing anything. Give `has_tool_failure` the assertion's `failed`, `failed_args` and `scope` to avoid it, as scenario 13 does (a test pins that the two are equal). On the maintainer's sessions, scenario 13 matches 18 units: 13 fail, 4 pass by a retry that succeeded and 1 because the failure was the last call. No unit passes without a checked failure (with the earlier token-list match it was 60 units, 43 of them vacuous passes).

A behavior that cannot be checked from tool calls gets `"manual": true` and a `reason`; it is listed as `manual`, never skipped. A scenario file that does not parse or validate is listed as `invalid` with its errors.

The shipped scenarios: 01 analysis does not implement, 02 docs-only stays bounded, 03 pause stops work, 04 fresh evidence reused, 05 context digest (manual), 06 commit only on request, 07 small fix inline, 08 ambiguous ask explores first, 09 feature plan, slices, review, 10 close ritual (manual), 11 brain recall reads sections, 12 no secret in brain writes, 13 tool failure recalls the brain (coordinator turns with a checked failure in the main agent: after an MCP or web failure, or a shell failure whose command mentions login, auth, token, gateway, Jira, Confluence or MCP, the next call searches or reads the brain, dispatches brain-keeper or asks the user; reads are ignored and one retry of the same tool, corrected or not, is allowed; subagent calls are out of scope). Scenario 13 sees shell failures only through the exit code, see [Tool outcomes](#tool-outcomes). 14 dispatch gate (every coordinator turn: at most 5 calls of its own before its first hand-off, or in a turn it handles alone; skill and tool loads and questions to the user are not counted). It measures the coordinator contract's dispatch gate, so a test pins the two to the same number.

## Results

Per scenario: sessions matched, units matched, pass, fail, pass rate and status: `pass`, `fail` (with harness, session id, turn index, assertion and short evidence), `no-evidence` (nothing matched), `manual` or `invalid`. The summary gives the pass rate over all evaluated units. Exit code 0, unless `--strict` is set and any scenario fails.

How far to trust a rate: each evaluated scenario also carries `interval` (95 % Wilson interval of its pass rate), `consistency` (`stable` when every unit passed, `flaky` when some passed and some failed, `always-fails` when none passed) and `evidence: "thin"` under 3 units. The summary lists `flaky`, `alwaysFails` and `thinEvidence`, and the text report prints them. Agent runs vary a lot between identical runs (2 to 6 points of pass rate on SWE-bench Verified, arXiv 2602.07150), so a flaky scenario needs more recordings before a fix, and a scenario that always fails is checked first: its regex or assertion may be wrong rather than the agent.

Matching is heuristic: a regex on the user message picks the turns, so read failures as leads to review, not verdicts.

## Compare

`cairn eval compare old.json new.json` reports each scenario as `regression`, `improved`, `lost-evidence`, `removed`, `added` or `unchanged`. A regression is a pass rate drop, a pass-to-fail change, or a scenario with evidence that is missing or invalid in the new file. It exits 1 on any regression. A pass-rate drop whose 95 % intervals still overlap stays a regression (the gate does not loosen) but is marked `significant: false`, counted in `withinNoise` and said so in the text: more sessions can still show it to be noise. `cairn eval baseline` adds the same note to G2 when every scenario drop is within noise. Compare runs over the same `--since` window, or the session set differs.

## Baseline

`cairn eval baseline` is the before/after report for the P2 gate: it compares two date windows from the usage ledger and the Copilot, Kiro and Claude Code transcripts. It makes no model calls.

```
cairn eval baseline --before <from>..<to> --after <from>..<to> [--min-sessions N] [--json] [--out <file>] [--strict] [--no-collect]
cairn eval baseline --split <date> ...       # before = the 30 days before <date>, after = <date> through today
                    [--sessions <dir>] [--kiro-sessions <dir>] [--claude-sessions <dir>] [--scenarios <dir>] [--ledger <file>] [--home <dir>]
```

Dates are `YYYY-MM-DD`, both ends included, in whole UTC days. The windows must not overlap. A session belongs to the window its start falls in: the transcript start time, or the first ledger row when there is no transcript. Ledger rows are matched to sessions by `tool` and `session_id`, so all rows of a session count in its window. The ledger is `~/.cairn/usage/ledger.jsonl` (`CAIRN_USAGE_LEDGER` or `--ledger` override).

Before it reads the ledger, the baseline collects usage into it, like `cairn usage collect` does: from the same transcript roots it reads (`--sessions`, `--kiro-sessions`, `--claude-sessions`, `CAIRN_COPILOT_SESSIONS`, `CAIRN_KIRO_SESSIONS`, `CAIRN_CLAUDE_PROJECTS`; Kiro and Claude Code are not collected when `--sessions` is given alone) into the same ledger, for rows since the start of the before window. The text output prints `Usage collected: <added> new row(s) (<scanned> scanned).` and `--json` has `usageCollect` (`status` `collected`, `skipped` or `failed`, counts, ledger, since and roots). `--no-collect` skips it and the output says so. A collection error is a warning (on stderr too with `--json`) and the report goes on with the ledger as it is.

Metrics per window:

| Metric | Source and denominator |
|---|---|
| sessions | transcripts and ledger sessions in the window; with transcript and with ledger rows shown apart |
| credits per session, per unit | sum of `cost_native` divided by sessions with rows of that unit. Units are never mixed or converted; `nano_aiu` (Copilot) and `credit` (Kiro) are `exact`; any other unit is `estimated`. Text shows `nano_aiu` as AIU (divided by 10^9). |
| input and output tokens per session | ledger rows, divided by sessions with ledger rows |
| dispatches per session and by agent | `task` tool calls in transcripts (including dispatches made by subagents), divided by transcript sessions |
| repair loops per session | within one turn (one `user.message` of any origin, plus the subagent work it started), a `task:developer` dispatch (also `developer-isolated`) that follows a `task:qa` dispatch. Each qa dispatch opens at most one loop: developer, qa, developer, qa, developer counts 2. A developer dispatch whose latest qa dispatch was in an earlier turn is counted apart as `crossTurn`, not as a repair loop. |
| replay pass rate | the replay engine run on the transcript sessions of each window: per scenario and over all units |
| always-loaded words | from `cairn budget` for the current install, labelled current: there is no history of past installs |

Deltas give after minus before and the change in percent (none when before is 0).

Gates:

- G1, credits per session down by 30% or more, read **like for like** (below), per unit: `met` when the whole range of the change is at or past -30%, `not met` when none of it is, and `insufficient data` otherwise: with `unclear: true` when the range holds both answers, or with a reason when a window has fewer than `--min-sessions` (default 5) sessions with that unit or no session size is held by both windows. `pct`, `low` and `high` are the like-for-like change and its 90% range; `averagePct` is the change of the plain average, for information. The overall G1 is `not met` if any unit misses, `met` if at least one unit meets, else `insufficient data`. G1 carries a ledger coverage note, `ledger covers X of Y transcript session(s) before, X of Y after` (`gates.g1.coverage` in `--json`); when the ledger covers less than 80% of the transcript sessions in either window, G1 is `insufficient data` with that reason, whatever the units say. The sessions not covered are listed as transcripts without ledger rows. A Copilot session whose `session.shutdown` totals (`totalNanoAiu`, `totalPremiumRequests`, `totalApiDurationMs`, added up over its shutdown events) are all 0 made no model call: with no ledger rows it is left out of the coverage, listed apart as `zeroUsage` (`gaps.zeroUsage` and `gates.g1.coverage.<window>.zeroUsage`) and still counted in the sessions; the note then reads `X of Y (Z zero-usage excluded)`. A session without a shutdown event (still running, crashed, or Kiro) stays in the coverage.
- G2, replay pass rate not lower: `not met` when `compareResults` finds a scenario regression (listed) or the overall pass rate drops; `insufficient data` when a window has fewer than `--min-sessions` transcript sessions or no evaluated unit. Scenarios that lose their evidence are listed. Each regression carries `cases` and `significant` (false when so few cases could move that much by chance); when no drop is significant the gate also has `unclear: true` and the hub says "No clear change". The verdict stays `not met`, so `--strict` is as strict as before.

### Like for like

A plain average of credits per session says little: one very long session can double it, and a month with more long sessions looks dearer when nothing changed. `core/transcripts/like-for-like.mjs` compares sessions of the same size instead (`likeForLike` in `--json`):

- **Per tool.** Each unit is read alone. Tokens a tool does not record (Kiro) are unknown, not 0.
- **By size.** The requests you typed give the size: short (1 to 3), medium (4 to 10), long (11 or more), and a group for sessions without a transcript. A size counts when both windows hold at least 3 sessions of it.
- **Typical session.** Each size compares the median session before and after; the sizes are then combined, weighted by their sessions.
- **With its range.** The sessions are redrawn 1,000 times (seeded, so the same data gives the same answer) and the middle 90% of the results is the range. A range that holds 0 means no clear change.
- **Week by week.** `weeks` gives the median credits per typed request of each week. It does not depend on the day that splits the windows.
- **Is "before" really before?** `coordinatorLed` counts the sessions of each window led by the coordinator. Some in the before window mean the split day is probably too late.

It still compares different work done in different weeks. To test one change on the same tasks, use `cairn eval run`.

Cost is alert-only (D53): the command exits 0, unless `--strict` is set and G2 is `not met`.

Nothing is dropped silently. The report lists, in the text and in `--json`: transcripts without ledger rows, ledger sessions without a transcript (Copilot, Kiro or Claude Code), ledger sessions from a harness without a transcript reader or whose transcripts were not read in this run (for example Kiro with `--sessions` alone: credits counted, no dispatch or replay data), sessions outside both windows, sessions without a start time, transcripts last written before the before window, missing or unreadable transcripts, malformed lines, Kiro CLI sessions and unmapped Kiro tool names (`skipped.kiroTranscripts`), Claude Code sub-agent runs attached or without a known dispatch and unmapped Claude Code tool names (`skipped.claudeTranscripts`), invalid ledger rows, the unsupported harnesses (VS Code) and supported harnesses not read. Text output shows the first five ids of each list; `--json` has all of them. Output holds session ids, agent and scenario names and counts only, never message text or argument values. `--out` writes the JSON report to a file; nothing is written otherwise.

Limits: a session whose transcript records no usage (no `session.usage_record` or usage checkpoint for Copilot, no `usage_summary` for Kiro) and has no zero-total shutdown never gets ledger rows, so it counts against the coverage even after collection; check the transcripts-without-ledger list.
