// Claude Code driver: one `claude -p` process per session, newline JSON both ways.
//   claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages
//          --permission-prompt-tool stdio --permission-mode <mode> --session-id <uuid> | --resume <id>
// Messages the person sends are `user` lines on stdin. Claude Code asks for approvals with
// `control_request` (subtype can_use_tool) and the driver answers with a `control_response`; an interrupt
// is a `control_request` with subtype `interrupt`. Shapes: the ones the official Agent SDKs use
// (docs/workspace/RESEARCH.md §3.1). Unknown lines are ignored.
import { randomUUID } from 'node:crypto';
import { displayCommand, readLines, spawnLaunch, stopTree } from '../launch.mjs';
import { assertArgv } from '../argv-values.mjs';
import { parseJson } from '../../fs/json.mjs';
import { hasStrictRule } from '../../../hub/ui/lib/autonomy-rules.mjs';
import { isSignedOutError } from '../signed-out.mjs';
import { isPageInput } from '../pages.mjs';
import { contextFromClaude } from '../../../hub/ui/lib/context-model.mjs';
import { clipOutput } from '../clip-output.mjs';

// auto and full keep Claude Code asking: Cairn answers, so its rules see every request (autonomy.mjs).
const MODE_FOR_LEVEL = { ask: 'default', edits: 'acceptEdits', plan: 'plan', auto: 'default', full: 'default' };

/** The person's "ask me" and "never" as Claude Code's own rules, which win over what its settings allow. */
export function claudeRules(rules) {
  const tools = { edit: ['Edit', 'Write', 'NotebookEdit'], run: ['Bash', 'PowerShell'], online: ['WebFetch', 'WebSearch'] };
  const out = { ask: [], deny: [] };
  for (const [action, names] of Object.entries(tools)) {
    if (rules?.all?.[action] === 'never') out.deny.push(...names);
    else if (rules && hasStrictRule(rules, [action])) out.ask.push(...names);
  }
  // What a command deletes, installs, fetches or sends is read by Cairn: every command must come to it.
  if (rules && !out.deny.includes('Bash') && !out.ask.includes('Bash') && hasStrictRule(rules, ['delete', 'install', 'online', 'send'])) out.ask.push(...tools.run);
  // A connected service can do any of it, and a read can leave the folder: those come to Cairn too.
  if (rules && hasStrictRule(rules)) out.ask.push('mcp__*');
  if (rules && hasStrictRule(rules, ['outside'])) out.ask.push('Read', 'Grep', 'Glob');
  return out.ask.length || out.deny.length ? out : null;
}

/** Model aliases and effort levels of Claude Code (code.claude.com/docs/en/model-config, read 2026-12-16). */
export const CLAUDE_MODELS = Object.freeze([
  { value: 'default', name: 'Claude Code’s default', description: 'What your plan and settings choose.' },
  { value: 'fable', name: 'Fable', description: 'The most capable model.' },
  { value: 'opus', name: 'Opus', description: 'For hard reasoning and large changes.' },
  { value: 'sonnet', name: 'Sonnet', description: 'Balanced: everyday coding.' },
  { value: 'haiku', name: 'Haiku', description: 'Fast and cheap: small, clear tasks.' },
  { value: 'opusplan', name: 'Opus plans, Sonnet builds', description: 'Opus in plan mode, Sonnet for the work.' },
]);
export const CLAUDE_EFFORTS = Object.freeze([
  { value: 'default', name: 'Default', description: 'The level the model uses on its own.' },
  { value: 'low', name: 'Low', description: 'Quick answers, least thinking.' },
  { value: 'medium', name: 'Medium', description: null },
  { value: 'high', name: 'High', description: null },
  { value: 'xhigh', name: 'Extra high', description: null },
  { value: 'max', name: 'Max', description: 'Thinks the longest; uses the most.' },
]);
const EFFORT_VALUES = CLAUDE_EFFORTS.map((effort) => effort.value).filter((value) => value !== 'default');

/** Claude Code's choices in Cairn's shape. The model changes while a session runs; the effort is set at start. */
export function claudeOptions({ model = null, effort = null, live = true } = {}) {
  const models = CLAUDE_MODELS.some((m) => m.value === model) || !model ? CLAUDE_MODELS : [...CLAUDE_MODELS, { value: model, name: model, description: null }];
  return [
    { id: 'model', name: 'Model', category: 'model', type: 'select', value: model || 'default', live, description: null, choices: models.map((m) => ({ ...m, group: null })) },
    { id: 'effort', name: 'Effort', category: 'effort', type: 'select', value: effort || 'default', live: false, description: 'How long the model thinks. Set when the session starts.', choices: CLAUDE_EFFORTS.map((e) => ({ ...e, group: null })) },
  ];
}
const COMMAND_CAP = 4000;

/** Where Grep and Glob look: the session folder unless they say another; a pattern can lead out too. */
function searchedIn(name, input, cwd) {
  if (name !== 'Grep' && name !== 'Glob') return null;
  if (name === 'Glob' && /^(?:[~\\/]|[A-Za-z]:)|\.\./.test(String(input?.pattern ?? ''))) return [];
  return [typeof input?.path === 'string' && input.path ? input.path : cwd];
}

/** What a Claude Code tool call is, in plain words. */
export function describeClaudeTool(name, input = {}) {
  const value = input && typeof input === 'object' ? input : {};
  const path = value.file_path || value.notebook_path || value.path || null;
  const short = (text, max = 90) => { const s = String(text ?? '').replace(/\s+/g, ' ').trim(); return s.length > max ? `${s.slice(0, max - 1)}…` : s; };
  switch (name) {
    case 'Read': return { kind: 'read', title: `Read ${path ?? 'a file'}`, locations: path ? [path] : [] };
    case 'Write': return { kind: 'edit', title: `Write ${path ?? 'a file'}`, locations: path ? [path] : [] };
    case 'Edit': case 'MultiEdit': case 'NotebookEdit': return { kind: 'edit', title: `Edit ${path ?? 'a file'}`, locations: path ? [path] : [] };
    // The title is cut; `command` is the whole command (approval cards show it), `agentNote` the agent's own words.
    case 'Bash': return { kind: 'execute', title: `Run ${short(value.command, 80) || 'a command'}`, command: typeof value.command === 'string' ? value.command : null, agentNote: value.description ? short(value.description, 160) : null, locations: [] };
    case 'BashOutput': case 'KillShell': case 'KillBash': return { kind: 'execute', title: name === 'BashOutput' ? 'Read command output' : 'Stop a command', locations: [] };
    case 'Grep': return { kind: 'search', title: `Search for ${short(value.pattern, 60)}`, detail: value.path ? `in ${value.path}` : null, locations: [] };
    case 'Glob': return { kind: 'search', title: `Find files ${short(value.pattern, 60)}`, locations: [] };
    case 'WebFetch': return { kind: 'fetch', title: `Fetch ${short(value.url, 80)}`, locations: [] };
    case 'WebSearch': return { kind: 'fetch', title: `Search the web for ${short(value.query, 60)}`, locations: [] };
    case 'Agent': case 'Task': return { kind: 'agent', title: `Hand off to ${value.subagent_type || 'a sub-agent'}`, agentNote: value.description ? short(value.description, 160) : null, locations: [] };
    case 'TodoWrite': return { kind: 'plan', title: 'Update the plan', locations: [] };
    case 'Skill': return { kind: 'other', title: `Use skill ${short(value.skill || value.command || '', 60)}`.trim(), locations: [] };
    default:
      if (/^mcp__/.test(name)) {
        const [, server, tool] = /^mcp__(.+?)__(.+)$/.exec(name) || [];
        return { kind: 'mcp', title: tool ? `${tool.replace(/_/g, ' ')} (${server.replace(/^plugin_/, '').replace(/_/g, ' ')})` : name, locations: [] };
      }
      return { kind: 'other', title: name || 'Tool call', locations: [] };
  }
}

function resultText(content) {
  if (typeof content === 'string') return clipOutput(content);
  if (Array.isArray(content)) return clipOutput(content.map((part) => (part?.type === 'text' ? part.text : part?.type === 'image' ? '[image]' : '')).join('\n'));
  return content == null ? '' : clipOutput(JSON.stringify(content));
}

/**
 * How a Bash call ended, for the proof of what the agent says (hub/ui/lib/proof.mjs). Claude Code marks the result
 * as an error when the command ends with another status than 0 and opens it with "Exit code N". A command left in
 * the background has no end yet: nothing is said.
 */
export function bashExit(block, background) {
  if (background) return null;
  if (!block.is_error) return 0;
  const said = /^\s*Exit code (\d{1,3})\b/.exec(typeof block.content === 'string' ? block.content : resultText(block.content));
  return said ? Number(said[1]) : null;
}

const STOP_FOR = { success: 'end_turn', error_max_turns: 'max_turns', error_max_budget_usd: 'max_budget', error_during_execution: 'error' };

/** The argv of a Claude Code session (without the program). */
export function claudeArgs({ level = 'ask', agent = null, model = null, effort = null, resume = null, sessionId = null, maxBudgetUsd = null, rules = null } = {}) {
  const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    '--permission-prompt-tool', 'stdio', '--permission-mode', MODE_FOR_LEVEL[level] ?? 'default'];
  assertArgv({ agent, model, resume, sessionId });
  if (resume) args.push('--resume', resume); else if (sessionId) args.push('--session-id', sessionId);
  if (agent) args.push('--agent', agent);
  if (model && model !== 'default') args.push('--model', model);
  if (effort && EFFORT_VALUES.includes(effort)) args.push('--effort', effort);
  const held = claudeRules(rules);
  if (held) args.push('--settings', JSON.stringify({ permissions: held }));
  if (Number.isFinite(maxBudgetUsd) && maxBudgetUsd > 0) args.push('--max-budget-usd', String(maxBudgetUsd));
  return args;
}

/**
 * @param {{ launch, cwd, options: { level, agent, model, resume, maxBudgetUsd }, emit: (event) => void, spawnImpl?, env? }} input
 */
export function createClaudeDriver({ launch, cwd, options = {}, emit, spawnImpl, env = process.env }) {
  const sessionId = options.resume ? options.resume : randomUUID();
  // Choices made before the start (the draft's chips): the model and the effort.
  if (options.choices?.model && !options.model) options.model = options.choices.model === 'default' ? null : options.choices.model;
  if (options.choices?.effort && !options.effort) options.effort = options.choices.effort === 'default' ? null : options.choices.effort;
  const args = claudeArgs({ ...options, sessionId: options.resume ? null : sessionId });
  let child = null;
  let stopping = false;
  let sleeping = false;
  let ended = false;
  let turn = options.turn ?? 0;
  let busy = false;
  const queue = [];
  const stderr = [];
  const currentMessage = new Map(); // parent_tool_use_id|'main' -> message id being streamed
  const seenSteps = new Map(); // message id -> last numbers sent, so repeats send nothing
  // Usage of one model call while it streams (message_start, message_delta, then the full assistant message).
  const stepUsage = (id, agent, usage, model) => {
    if (!id || !usage) return;
    const numbers = { inputTokens: usage.input_tokens, outputTokens: usage.output_tokens, cacheReadTokens: usage.cache_read_input_tokens, cacheWriteTokens: usage.cache_creation_input_tokens };
    const kept = usage.cache_creation;
    if (kept?.ephemeral_1h_input_tokens > 0) numbers.cacheTtl = 3600; else if (kept?.ephemeral_5m_input_tokens > 0) numbers.cacheTtl = 300;
    const key = JSON.stringify(numbers);
    if (seenSteps.get(id) === key) return;
    if (seenSteps.size > 2000) seenSteps.clear();
    seenSteps.set(id, key);
    emit({ type: 'usage', step: id, agent: agent || null, model: model || null, ...numbers });
  };
  const agentCalls = new Set();
  const bashCalls = new Map(); // Bash call id -> left in the background
  const pendingPermissions = new Map(); // request_id -> { input }
  let controlSeq = 0;
  let interrupted = false;

  const write = (value) => {
    if (!child || child.stdin.destroyed) return false;
    child.stdin.write(`${JSON.stringify(value)}\n`);
    return true;
  };

  // What fills the context, asked after each turn. `summary`: Claude Code answers from its last reply and its own
  // estimates, so no call is made and nothing is spent. A version that does not know the question is not asked again.
  let contextAsks = 0;
  let tellsContext = true;
  const askContext = () => {
    if (!tellsContext) return;
    contextAsks += 1;
    write({ type: 'control_request', request_id: `cairn-context-${contextAsks}`, request: { subtype: 'get_context_usage', detail: 'summary' } });
  };

  // `brief`: what an earlier conversation said, sent with the message and kept apart from the person's words.
  function send({ text, brief = null }) {
    busy = true;
    turn += 1;
    emit({ type: 'turn.started', turn, text });
    write({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: brief ? `${brief}\n\n${text}` : text }] }, parent_tool_use_id: null, session_id: sessionId });
  }

  function onLine(line) {
    let msg;
    try { msg = parseJson(line); } catch { return; }
    const parent = msg.parent_tool_use_id || null;
    switch (msg.type) {
      case 'system':
        if (msg.subtype === 'init') {
          emit({ type: 'session.info', model: msg.model ?? null, version: msg.claude_code_version ?? null, toolSessionId: msg.session_id ?? sessionId,
            ...(options.agent && Array.isArray(msg.agents) && msg.agents.some((agent) => (agent?.name ?? agent) === options.agent) ? { agentActive: true } : {}),
            mcpServers: Array.isArray(msg.mcp_servers) ? msg.mcp_servers.map((s) => ({ name: s.name, status: s.status })) : [], capabilities: msg.capabilities ?? [] });
          for (const failed of (msg.mcp_servers || []).filter((s) => s.status === 'failed')) emit({ type: 'notice', level: 'warn', text: `MCP server ${failed.name} did not connect.` });
          for (const error of msg.plugin_errors || []) emit({ type: 'notice', level: 'warn', text: `Plugin ${error.plugin}: ${error.message}` });
        } else if (msg.subtype === 'compact_boundary') {
          const { pre_tokens: before, post_tokens: after, trigger } = msg.compact_metadata ?? {};
          emit({ type: 'context.summary', before: before ?? null, after: after ?? null, trigger: trigger === 'manual' ? 'manual' : 'auto' });
        } else if (msg.subtype === 'api_retry') {
          emit({ type: 'notice', level: 'warn', text: `Claude's API answered ${msg.error_status ?? 'nothing'} (${msg.error ?? 'error'}); retry ${msg.attempt} of ${msg.max_retries} in ${Math.round((msg.retry_delay_ms ?? 0) / 1000)} s.` });
        } else if (msg.subtype === 'permission_denied') {
          emit({ type: 'notice', level: 'warn', text: `Refused without asking: ${msg.tool_name ?? 'a tool call'}${msg.message ? ` (${msg.message})` : ''}.` });
        }
        break;
      case 'stream_event': {
        const event = msg.event || {};
        const key = parent || 'main';
        if (event.type === 'message_start' && event.message?.id) {
          currentMessage.set(key, event.message.id);
          stepUsage(event.message.id, parent, event.message.usage, event.message.model);
        }
        if (event.type === 'message_delta' && event.usage && currentMessage.get(key)) stepUsage(currentMessage.get(key), parent, event.usage, null);
        if (event.type === 'content_block_delta') {
          const id = `${currentMessage.get(key) ?? `m${turn}`}:${event.index ?? 0}`;
          if (event.delta?.type === 'text_delta') emit({ type: 'message.delta', id, agent: parent, text: event.delta.text });
          else if (event.delta?.type === 'thinking_delta') emit({ type: 'thought.delta', id, agent: parent, text: event.delta.thinking });
        }
        break;
      }
      case 'assistant': {
        const message = msg.message || {};
        const blocks = Array.isArray(message.content) ? message.content : [];
        if (message.id && message.usage) stepUsage(message.id, parent, message.usage, message.model);
        blocks.forEach((block, index) => {
          const id = `${message.id ?? `m${turn}`}:${index}`;
          if (block.type === 'text' && block.text) emit({ type: 'message', id, agent: parent, text: block.text });
          else if (block.type === 'thinking' && block.thinking) emit({ type: 'thought', id, agent: parent, text: block.thinking });
          else if (block.type === 'tool_use') {
            const { command: _command, agentNote, ...described } = describeClaudeTool(block.name, block.input);
            // The whole command and whether it was left in the background: read by the proof, never by an approval.
            const ran = block.name === 'Bash' && typeof _command === 'string' ? { command: _command.slice(0, COMMAND_CAP), background: block.input?.run_in_background === true } : null;
            if (ran) { if (bashCalls.size > 500) bashCalls.clear(); bashCalls.set(block.id, ran.background); }
            emit({ type: 'tool.call', id: block.id, agent: parent, name: block.name, ...described, ...(ran ?? {}), detail: described.detail ?? agentNote ?? null, status: 'in_progress' });
            if (described.kind === 'agent') {
              agentCalls.add(block.id);
              emit({ type: 'agent.started', id: block.id, parent: parent || 'main', name: block.input?.subagent_type || 'general-purpose', description: block.input?.description ?? null });
            }
            if (block.name === 'TodoWrite' && Array.isArray(block.input?.todos)) {
              emit({ type: 'plan', entries: block.input.todos.map((todo) => ({ text: todo.content ?? todo.activeForm ?? '', status: todo.status })) });
            }
          }
        });
        break;
      }
      case 'user': {
        const blocks = Array.isArray(msg.message?.content) ? msg.message.content : [];
        for (const block of blocks) {
          if (block.type !== 'tool_result') continue;
          const exit = bashCalls.has(block.tool_use_id) ? bashExit(block, bashCalls.get(block.tool_use_id)) : null;
          emit({ type: 'tool.update', id: block.tool_use_id, status: block.is_error ? 'failed' : 'completed', output: resultText(block.content), ...(exit === null ? {} : { exit }) });
          if (agentCalls.has(block.tool_use_id)) emit({ type: 'agent.ended', id: block.tool_use_id, ok: !block.is_error });
        }
        break;
      }
      case 'result': {
        const usage = msg.usage || {};
        emit({ type: 'usage', costUsd: msg.total_cost_usd, inputTokens: usage.input_tokens, outputTokens: usage.output_tokens,
          cacheReadTokens: usage.cache_read_input_tokens, cacheWriteTokens: usage.cache_creation_input_tokens });
        const stop = interrupted ? 'cancelled' : STOP_FOR[msg.subtype] ?? (msg.subtype ? 'error' : 'end_turn');
        const error = msg.is_error && !interrupted ? (typeof msg.result === 'string' && msg.result ? msg.result : (msg.errors || []).join('\n') || 'The run failed.') : null;
        for (const id of pendingPermissions.keys()) emit({ type: 'permission.resolved', id, outcome: 'cancelled', by: 'tool' });
        pendingPermissions.clear();
        emit({ type: 'turn.ended', turn, stop, durationMs: msg.duration_ms, error, ...(error && isSignedOutError(error) ? { signedOut: true } : {}) });
        busy = false;
        interrupted = false;
        askContext();
        if (queue.length) send(queue.shift());
        break;
      }
      case 'control_request': {
        const request = msg.request || {};
        if (request.subtype === 'can_use_tool') {
          const described = describeClaudeTool(request.tool_name, request.input);
          const { answer, risk, why, once } = options.judge
            ? options.judge({ agent: parent, kind: described.kind, name: request.tool_name ?? null, paths: searchedIn(request.tool_name, request.input, cwd) ?? described.locations ?? [], command: described.command ?? null, input: JSON.stringify(request.input ?? {}) })
            : { answer: 'ask', risk: null, why: null };
          if (answer === 'ask') pendingPermissions.set(msg.request_id, { input: request.input ?? {}, suggestions: request.permission_suggestions ?? [] });
          const choices = [{ id: 'allow', label: 'Allow', kind: 'allow_once' }];
          if (Array.isArray(request.permission_suggestions) && request.permission_suggestions.length && !why && !once && !['auto', 'full'].includes(options.level)) choices.push({ id: 'allow-session', label: 'Allow for this session', kind: 'allow_always' });
          choices.push({ id: 'deny', label: 'Deny', kind: 'reject_once' });
          emit({ type: 'permission.request', id: msg.request_id, callId: request.tool_use_id ?? null, agent: parent, kind: described.kind, pagesOnly: ['WebFetch', 'WebSearch'].includes(request.tool_name) && isPageInput(request.input) === true,
            title: described.title, detail: request.decision_reason || request.blocked_path || described.detail || null,
            command: described.command ?? null, agentNote: described.agentNote ?? null, options: choices, risk, why });
          if (answer !== 'ask') {
            const allow = answer === 'allow';
            write({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: allow ? { behavior: 'allow', updatedInput: request.input ?? {} } : { behavior: 'deny', message: 'The rules the person set in Cairn never allow this. Do not look for another way to do it: say what you could not do.' } } });
            emit({ type: 'permission.resolved', id: msg.request_id, optionId: allow ? 'allow' : 'deny', outcome: allow ? 'allowed' : 'denied', by: 'cairn', why });
          }
        } else {
          // A control request this driver does not know: answer with an error so Claude Code does not wait.
          write({ type: 'control_response', response: { subtype: 'error', request_id: msg.request_id, error: `Unsupported by Cairn: ${request.subtype}` } });
        }
        break;
      }
      case 'control_response':
        if (/^cairn-context-/.test(msg.response?.request_id ?? '')) {
          if (msg.response.subtype === 'error') { tellsContext = false; break; }
          const context = contextFromClaude(msg.response.response);
          if (context) emit(context);
          break;
        }
        // An older Claude Code may not take new rules while it runs: say it, rather than let the person rely on them.
        if (msg.response?.subtype === 'error' && /^cairn-rules-/.test(msg.response.request_id ?? '')) emit({ type: 'notice', level: 'warn', text: 'This version of Claude Code did not take your new rules while it runs. Cairn applies them to every request it gets; what Claude Code allows by its own settings follows them from the next session.' });
        break;
      case 'control_cancel_request':
        if (pendingPermissions.delete(msg.request_id)) emit({ type: 'permission.resolved', id: msg.request_id, outcome: 'cancelled', by: 'tool' });
        break;
      default:
        break;
    }
  }

  return {
    sessionId,
    args,
    command: displayCommand('claude', args),
    get pid() { return child?.pid ?? null; },
    get alive() { return Boolean(child) && !ended; },
    get busy() { return busy; },
    get queued() { return queue.length; },
    start() {
      child = spawnLaunch(launch, args, { cwd, env: { ...env, CLAUDE_CODE_FORWARD_SUBAGENT_TEXT: '1' }, spawnImpl });
      emit({ type: 'session.started', tool: 'claude-code', cwd, command: displayCommand('claude', args), toolSessionId: sessionId, agentName: options.agent ?? null, mode: options.level ?? 'ask', until: options.until ?? null, model: options.model ?? null, resumed: Boolean(options.resume) });
      emit({ type: 'session.options', options: claudeOptions({ model: options.model, effort: options.effort }) });
      readLines(child.stdout, onLine);
      // The handshake the official SDKs send first; it turns on the stdio permission and control channel.
      write({ type: 'control_request', request_id: 'cairn-init', request: { subtype: 'initialize' } });
      readLines(child.stderr, (line) => { stderr.push(line); if (stderr.length > 30) stderr.shift(); });
      child.stdin.on('error', () => {});
      child.on('error', (error) => {
        if (ended) return;
        ended = true;
        emit({ type: 'session.ended', code: null, signal: null, reason: 'failed', detail: `Claude Code could not start: ${error.code ?? error.message}` });
      });
      child.on('close', (code, signal) => {
        if (ended) return;
        ended = true;
        const reason = stopping ? 'stopped' : code === 0 ? 'done' : 'failed';
        emit({ type: 'session.ended', code, signal, reason, detail: reason === 'failed' ? stderr.slice(-8).join('\n') || `Claude Code exited with code ${code}.` : null, ...(stopping && sleeping ? { asleep: true } : {}) });
      });
    },
    prompt(text, { brief = null } = {}) {
      if (ended) throw new Error('This session has ended.');
      if (busy) { queue.push({ text, brief }); return { queued: queue.length }; }
      send({ text, brief });
      return { queued: 0 };
    },
    /** `by` and `message`: a scheduled task answers for a person who is not there (core/schedule/run.mjs). */
    answer(requestId, optionId, { by = 'you', message = 'The person denied this in Cairn.' } = {}) {
      const pending = pendingPermissions.get(requestId);
      if (!pending) throw new Error('That question is no longer open.');
      pendingPermissions.delete(requestId);
      const allow = optionId === 'allow' || optionId === 'allow-session';
      const response = allow
        ? { behavior: 'allow', updatedInput: pending.input, ...(optionId === 'allow-session' && pending.suggestions.length ? { updatedPermissions: pending.suggestions } : {}) }
        : { behavior: 'deny', message };
      write({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } });
      emit({ type: 'permission.resolved', id: requestId, optionId, outcome: allow ? 'allowed' : 'denied', by });
    },
    /** Change approvals or model while the session runs (the SDK's set_permission_mode and set_model). */
    configure({ level, model, option, rules, until = null, by = 'you' } = {}) {
      if (rules) {
        const next = claudeRules(rules) ?? { ask: [], deny: [] };
        if (JSON.stringify(next) !== JSON.stringify(claudeRules(options.rules) ?? { ask: [], deny: [] })) {
          controlSeq += 1;
          write({ type: 'control_request', request_id: `cairn-rules-${controlSeq}`, request: { subtype: 'apply_flag_settings', settings: { permissions: next } } });
        }
        options.rules = rules;
      }
      if (option) {
        if (option.id !== 'model') throw new Error('Claude Code sets the effort when the session starts. Start a new session to change it.');
        model = option.value;
      }
      if (level) {
        options.level = level;
        controlSeq += 1;
        write({ type: 'control_request', request_id: `cairn-mode-${controlSeq}`, request: { subtype: 'set_permission_mode', mode: MODE_FOR_LEVEL[level] ?? 'default' } });
      }
      if (model) {
        options.model = model === 'default' ? null : model;
        controlSeq += 1;
        write({ type: 'control_request', request_id: `cairn-model-${controlSeq}`, request: { subtype: 'set_model', ...(model === 'default' ? {} : { model }) } });
      }
      if (level) emit({ type: 'session.settings', mode: level, until, by });
      if (model) emit({ type: 'session.options', options: claudeOptions({ model: options.model, effort: options.effort }), by: 'you' });
    },
    interrupt() {
      if (!busy) return;
      queue.length = 0;
      interrupted = true;
      controlSeq += 1;
      write({ type: 'control_request', request_id: `cairn-interrupt-${controlSeq}`, request: { subtype: 'interrupt' } });
    },
    /** `asleep`: stopped to free memory; the next message opens it again. */
    stop({ asleep = false } = {}) {
      if (!child || ended) return;
      stopping = true;
      sleeping = asleep;
      try { child.stdin.end(); } catch { /* closed */ }
      const timer = setTimeout(() => stopTree(child), 3000);
      timer.unref?.();
      child.once('close', () => clearTimeout(timer));
    },
  };
}
