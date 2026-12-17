// Hand-offs in Kiro sessions. Kiro Crew (the dashboard that runs the coordinator) starts specialists
// through the tools of its `kirocrew-core` MCP server; each specialist then runs as a Kiro session of its
// own, in a workspace folder named `subagent_<run id>`. Nothing here reads message text: only tool names,
// the agent names of a call's arguments, and the run ids a call's result lists.
//
//   spawn_run          { agent?, agents?[], tasks?[ {task, ...} ] | task }   one hand-off per task
//   spawn_sub_agents   { agents: [ { agent_or_mode, prompt } ] }             one hand-off per entry
//   subagent_<agent>   the agent is in the tool name                         one hand-off per call
//
// The tool name is seen bare (`spawn_run`), MCP-prefixed (`mcp_kirocrew_core_spawn_run`) or through the
// deferred-tool executor (`kirocrew-core-spawn_run`). `spawn_continue` talks to a specialist that already
// runs, so it is not a new hand-off.
const PREFIX = '(?:mcp_kirocrew_core_|kirocrew-core-)?';
const SPAWN_TOOL = new RegExp(`^${PREFIX}(spawn_run|spawn_sub_agents)$`);
const SUBAGENT_TOOL = new RegExp(`^${PREFIX}subagent_(.+)$`);

const objectOf = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
const nameOf = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);

/**
 * The agents a Kiro tool call hands work to, one entry per hand-off, or null when the call is not a
 * hand-off tool. An agent the call does not name is null (the result of the call may still say it).
 */
export function handoffTargets(toolName, args) {
  const name = String(toolName ?? '');
  const object = objectOf(args);
  const direct = SUBAGENT_TOOL.exec(name);
  if (direct) return [{ agent: nameOf(direct[1]) }];
  const spawn = SPAWN_TOOL.exec(name);
  if (!spawn) return null;
  if (spawn[1] === 'spawn_sub_agents') {
    const entries = Array.isArray(object.agents) ? object.agents : [];
    return entries.map((entry) => ({ agent: nameOf(typeof entry === 'string' ? entry : objectOf(entry).agent_or_mode ?? objectOf(entry).agent) }));
  }
  // spawn_run: `agents[i]` names the agent of `tasks[i]`, `agent` is the default for the rest.
  const agents = Array.isArray(object.agents) ? object.agents : [];
  const tasks = Array.isArray(object.tasks) ? object.tasks : typeof object.task === 'string' ? [object.task] : [];
  return tasks.map((task, index) => ({ agent: nameOf(objectOf(task).agent) ?? nameOf(agents[index]) ?? nameOf(object.agent) }));
}

const RUN_LINE = /^\s*([0-9a-f]{16}) \(([^)\r\n]+)\)/;

/**
 * What a hand-off tool's result says: `refused` when no subagent started (the result is an error; Kiro
 * still marks such a result successful), else the runs it started, in order: [{ runId, agent }].
 * Only the "Spawned <n> subagent(s):" header and its "<run id> (<agent>): <label>" lines are read; the
 * label is never kept.
 */
export function parseHandoffResult(content) {
  const text = typeof content === 'string' ? content : '';
  if (/^\s*Error\b/.test(text)) return { refused: true, runs: [] };
  if (!/^\s*Spawned \d+ subagent/i.test(text)) return { refused: false, runs: [] };
  const runs = [];
  for (const line of text.split(/\r?\n/)) {
    const match = RUN_LINE.exec(line);
    if (match) runs.push({ runId: match[1], agent: match[2].trim() });
  }
  return { refused: false, runs };
}

/** The run id of a Kiro session started for a specialist: its workspace folder is `subagent_<run id>`. */
export function subagentRunId(workspacePaths) {
  const paths = Array.isArray(workspacePaths) ? workspacePaths : [workspacePaths];
  for (const path of paths) {
    if (typeof path !== 'string') continue;
    const match = /(?:^|[\\/])subagent_([0-9a-f]{16})[\\/]*$/.exec(path);
    if (match) return match[1];
  }
  return null;
}
