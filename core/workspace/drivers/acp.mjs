// Agent Client Protocol driver (https://agentclientprotocol.com), protocol version 1, JSON-RPC 2.0 as
// newline JSON over the agent's stdin and stdout. Used for GitHub Copilot CLI (`copilot --acp --stdio`),
// Kiro CLI (`kiro-cli acp`) and other ACP agents (Codex through `codex-acp`).
//
// Cairn is a client without file system or terminal capabilities: the agent uses its own tools and asks for
// approval with `session/request_permission`. Shapes from protocol version 2 (preview) that an agent might
// already send are accepted too (`agent_message`, `plan_update`, a `tool_call_update` that opens a call).
import { displayCommand, readLines, spawnLaunch, stopTree } from '../launch.mjs';
import { currentVersion } from '../../version.mjs';
import { editsAllowed } from '../../security/edit-scope.mjs';
import { assertArgv } from '../argv-values.mjs';
import { parseJson } from '../../fs/json.mjs';

const OUTPUT_CAP = 4000;
const KNOWN_KINDS = new Set(['read', 'edit', 'delete', 'move', 'search', 'execute', 'think', 'fetch', 'other']);
const STATUS = { pending: 'pending', in_progress: 'in_progress', completed: 'completed', failed: 'failed' };

function textOf(content) {
  if (content == null) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(textOf).filter(Boolean).join('\n');
  if (content.type === 'text') return content.text ?? '';
  if (content.type === 'content') return textOf(content.content);
  if (content.type === 'diff') return `Changed ${content.path ?? 'a file'}`;
  if (content.type === 'terminal') return '[terminal output]';
  if (content.type === 'resource_link') return content.uri ?? '';
  if (content.type === 'resource') return content.resource?.text ?? content.resource?.uri ?? '';
  return '';
}

function inputSummary(raw) {
  if (raw == null) return null;
  if (typeof raw === 'string') return raw.slice(0, 200);
  if (typeof raw.command === 'string') return raw.command.slice(0, 200);
  if (Array.isArray(raw.command)) return raw.command.join(' ').slice(0, 200);
  try { return JSON.stringify(raw).slice(0, 200); } catch { return null; }
}

/** The whole command or input of a permission request: an approval card shows all of it, never a cut. */
export function fullInput(raw) {
  if (raw == null) return null;
  if (typeof raw === 'string') return raw;
  if (typeof raw.command === 'string') return raw.command;
  if (Array.isArray(raw.command)) return raw.command.join(' ');
  try { return JSON.stringify(raw, null, 2); } catch { return null; }
}

const PERMISSION_TITLE = { read: 'Read files', edit: 'Edit files', delete: 'Delete files', move: 'Move files', search: 'Search', execute: 'Run a command', fetch: 'Go online' };

const pathsOf = (locations) => (Array.isArray(locations) ? locations.map((loc) => loc?.path).filter((p) => typeof p === 'string') : []);

/** True when every path may be edited without asking: absolute, really inside `cwd`, not a protected file. */
export function insideFolder(cwd, paths, seams) {
  return editsAllowed(cwd, paths, seams);
}

/**
 * What Cairn answers on its own for a permission level, or null to ask the person.
 * plan: edits, deletes, moves and commands are refused. edits: file edits inside the session folder are accepted,
 * except files that run code or configure a tool (core/security/edit-scope.mjs).
 */
export function autoAnswer(level, toolCall, options, cwd, seams) {
  const kind = toolCall?.kind ?? 'other';
  const pick = (...kinds) => options.find((option) => kinds.includes(option.kind)) ?? null;
  if (level === 'plan' && ['edit', 'delete', 'move', 'execute'].includes(kind)) {
    const reject = pick('reject_once', 'reject_always');
    return reject ? { option: reject, outcome: 'denied', why: 'Plan only: Cairn refused this change.' } : null;
  }
  if (level === 'edits' && kind === 'edit' && insideFolder(cwd, pathsOf(toolCall.locations), seams)) {
    const allow = pick('allow_once');
    return allow ? { option: allow, outcome: 'allowed', why: 'Accept edits: Cairn allowed this edit inside the session folder.' } : null;
  }
  return null;
}

/**
 * @param {{ launch, tool: { id, name, args }, cwd, options: { level, agent, model, resume }, emit, spawnImpl?, env?, requestTimeoutMs? }} input
 */
export function createAcpDriver({ launch, tool, cwd, options = {}, emit, spawnImpl, env = process.env, requestTimeoutMs = 120_000 }) {
  // Agent, model and resume id go in session requests, not argv; they follow the same rules anyway.
  assertArgv({ agent: options.agent ?? null, model: options.model ?? null, resume: options.resume ?? null });
  const args = [...(tool.args ?? [])];
  const command = displayCommand(tool.commandName ?? tool.id, args);
  let child = null;
  let ended = false;
  let stopping = false;
  let nextId = 1;
  const waiting = new Map(); // request id -> { resolve, reject, timer, method }
  const permissions = new Map(); // our request id -> { rpcId, options }
  let permissionSeq = 0;
  let sessionId = options.resume ?? null;
  let agentCaps = {};
  let ready = null;
  let busy = false;
  let turn = options.turn ?? 0;
  const queue = [];
  const stderr = [];
  let loading = false;
  let stream = null; // { kind: 'message'|'thought', id, text }
  let streamSeq = 0;
  const seenCalls = new Set();

  const write = (value) => {
    if (!child || child.stdin.destroyed) return false;
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...value })}\n`);
    return true;
  };

  function request(method, params, { timeoutMs = requestTimeoutMs } = {}) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = timeoutMs ? setTimeout(() => { waiting.delete(id); reject(Object.assign(new Error(`${tool.name} did not answer ${method} in ${Math.round(timeoutMs / 1000)} s.`), { code: 'timeout' })); }, timeoutMs) : null;
      timer?.unref?.();
      waiting.set(id, { resolve, reject, timer, method });
      if (!write({ id, method, params })) { clearTimeout(timer); waiting.delete(id); reject(new Error(`${tool.name} is not running.`)); }
    });
  }
  const notify = (method, params) => write({ method, params });

  function closeStream() {
    if (!stream) return;
    emit({ type: stream.kind, id: stream.id, text: stream.text });
    stream = null;
  }

  function chunk(kind, content, messageId) {
    const text = textOf(content);
    if (!text) return;
    if (!stream || stream.kind !== kind || (messageId && stream.messageId !== messageId)) {
      closeStream();
      streamSeq += 1;
      stream = { kind, id: messageId ? `${kind}-${messageId}` : `${kind}-${turn}-${streamSeq}`, messageId: messageId ?? null, text: '' };
    }
    stream.text += text;
    emit({ type: kind === 'message' ? 'message.delta' : 'thought.delta', id: stream.id, text });
  }

  function toolCall(update, opening) {
    const id = update.toolCallId;
    if (!id) return;
    const kind = KNOWN_KINDS.has(update.kind) ? update.kind : (update.kind ? 'other' : undefined);
    if (opening || !seenCalls.has(id)) {
      seenCalls.add(id);
      closeStream();
      emit({ type: 'tool.call', id, name: update.title ?? null, kind: kind ?? 'other', title: update.title || 'Tool call', detail: inputSummary(update.rawInput),
        locations: pathsOf(update.locations), status: STATUS[update.status] ?? 'pending' });
      if (opening) return;
    }
    const output = textOf(update.content) || (update.rawOutput != null ? inputSummary(update.rawOutput) : '');
    emit({ type: 'tool.update', id, status: STATUS[update.status] ?? undefined, title: update.title ?? undefined,
      output: output ? output.slice(0, OUTPUT_CAP) : undefined, locations: pathsOf(update.locations) });
  }

  function onUpdate(update) {
    if (!update || loading) return;
    switch (update.sessionUpdate) {
      case 'agent_message_chunk': case 'agent_message': chunk('message', update.content, update.messageId); break;
      case 'agent_thought_chunk': case 'agent_thought': chunk('thought', update.content, update.messageId); break;
      case 'tool_call': toolCall(update, true); break;
      case 'tool_call_update': toolCall(update, false); break;
      case 'plan': case 'plan_update':
        emit({ type: 'plan', entries: (update.entries || []).map((entry) => ({ text: entry.content ?? entry.text ?? '', status: entry.status })) });
        break;
      case 'usage_update':
        emit({ type: 'usage', contextUsed: update.used, contextSize: update.size, ...(update.cost && update.cost.currency === 'USD' ? { costUsd: update.cost.amount } : {}) });
        break;
      case 'current_mode_update':
        emit({ type: 'notice', level: 'info', text: `Mode: ${update.currentModeId}` });
        break;
      case 'session_info_update':
        if (typeof update.title === 'string' && update.title.trim()) emit({ type: 'session.info', toolTitle: update.title.trim().slice(0, 200) });
        break;
      default: break; // available_commands_update, config_option_update, user_message_chunk
    }
  }

  function onRequest(msg) {
    if (msg.method === 'session/request_permission') {
      const params = msg.params || {};
      const offered = (params.options || []).map((option) => ({ id: option.optionId, label: option.name ?? option.optionId, kind: option.kind ?? 'allow_once' }));
      const call = params.toolCall || {};
      if (call.toolCallId && !seenCalls.has(call.toolCallId)) toolCall({ ...call, status: call.status ?? 'pending' }, true);
      permissionSeq += 1;
      const id = `p${permissionSeq}`;
      const kind = KNOWN_KINDS.has(call.kind) ? call.kind : 'other';
      // The title is Cairn's words; the agent's own title is `agentNote`, and `command` is its whole input.
      const title = PERMISSION_TITLE[kind] ?? 'Use a tool';
      const where = pathsOf(call.locations);
      const auto = autoAnswer(options.level ?? 'ask', call, offered, cwd);
      emit({ type: 'permission.request', id, callId: call.toolCallId ?? null, kind, title, detail: where.length ? where.join('\n') : null,
        command: fullInput(call.rawInput), agentNote: call.title ?? null, options: offered });
      if (auto) {
        write({ id: msg.id, result: { outcome: { outcome: 'selected', optionId: auto.option.id } } });
        emit({ type: 'permission.resolved', id, optionId: auto.option.id, outcome: auto.outcome, by: 'cairn' });
        emit({ type: 'notice', level: 'info', text: `${auto.why} (${title})` });
        return;
      }
      permissions.set(id, { rpcId: msg.id, options: offered });
      return;
    }
    // Not offered by Cairn (no fs or terminal capability): say so, so the agent uses its own tools.
    write({ id: msg.id, error: { code: -32601, message: `Method not supported by Cairn: ${msg.method}` } });
  }

  function onLine(line) {
    let msg;
    try { msg = parseJson(line); } catch { return; }
    if (msg.method && msg.id !== undefined && msg.id !== null) return onRequest(msg);
    if (msg.method) {
      if (msg.method === 'session/update') onUpdate(msg.params?.update);
      return;
    }
    const pending = waiting.get(msg.id);
    if (!pending) return;
    waiting.delete(msg.id);
    clearTimeout(pending.timer);
    if (msg.error) pending.reject(Object.assign(new Error(msg.error.message || `${pending.method} failed`), { code: msg.error.code, data: msg.error.data }));
    else pending.resolve(msg.result ?? {});
  }

  function cancelPermissions(by = 'tool') {
    for (const [id, pending] of permissions) {
      write({ id: pending.rpcId, result: { outcome: { outcome: 'cancelled' } } });
      emit({ type: 'permission.resolved', id, outcome: 'cancelled', by });
    }
    permissions.clear();
  }

  function explain(error) {
    const message = String(error?.message ?? error);
    if (error?.code === -32000 || /auth/i.test(message)) return `${tool.name} is not signed in: ${message}. Sign in with the tool itself, then start again.`;
    return message;
  }

  async function handshake() {
    const init = await request('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'cairn', title: 'Cairn', version: currentVersion() },
    }, { timeoutMs: 30_000 });
    agentCaps = init.agentCapabilities ?? {};
    const meta = tool.id === 'kiro' && (options.agent || options.model) ? { _meta: { kiro: { ...(options.agent ? { modeId: options.agent } : {}), ...(options.model ? { modelId: options.model } : {}) } } } : {};
    let opened;
    if (options.resume && agentCaps.loadSession) {
      loading = true;
      try { opened = await request('session/load', { sessionId: options.resume, cwd, mcpServers: [] }); } finally { loading = false; }
      sessionId = options.resume;
    } else {
      if (options.resume) emit({ type: 'notice', level: 'warn', text: `${tool.name} cannot reopen a session; a new one starts in the same folder.` });
      opened = await request('session/new', { cwd, mcpServers: [], ...meta });
      sessionId = opened.sessionId;
    }
    const modes = opened?.modes?.availableModes?.map((mode) => ({ id: mode.id, name: mode.name })) ?? null;
    emit({ type: 'session.info', toolSessionId: sessionId, version: init.agentInfo?.version ?? null, model: options.model ?? null, modes,
      capabilities: Object.keys(agentCaps).filter((key) => agentCaps[key] && key !== '_meta') });
    if (tool.id !== 'kiro' && options.agent && modes?.some((mode) => mode.id === options.agent)) {
      await request('session/set_mode', { sessionId, modeId: options.agent }).catch(() => emit({ type: 'notice', level: 'warn', text: `Could not switch to ${options.agent}.` }));
    }
  }

  async function send(text) {
    busy = true;
    turn += 1;
    emit({ type: 'turn.started', turn, text });
    try {
      await ready;
      const result = await request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] }, { timeoutMs: 0 });
      closeStream();
      const usage = result.usage || {};
      if (Object.keys(usage).length) emit({ type: 'usage', inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, cacheReadTokens: usage.cachedReadTokens, cacheWriteTokens: usage.cachedWriteTokens });
      emit({ type: 'turn.ended', turn, stop: result.stopReason ?? 'end_turn' });
    } catch (error) {
      closeStream();
      cancelPermissions();
      if (!ended) emit({ type: 'turn.ended', turn, stop: 'error', error: explain(error) });
    } finally {
      busy = false;
      if (queue.length && !ended) send(queue.shift());
    }
  }

  return {
    args,
    command,
    get sessionId() { return sessionId; },
    get alive() { return Boolean(child) && !ended; },
    get busy() { return busy; },
    get queued() { return queue.length; },
    start() {
      child = spawnLaunch(launch, args, { cwd, env, spawnImpl });
      emit({ type: 'session.started', tool: tool.id, cwd, command, agentName: options.agent ?? null, mode: options.level ?? 'ask', model: options.model ?? null, resumed: Boolean(options.resume) });
      readLines(child.stdout, onLine);
      readLines(child.stderr, (line) => { stderr.push(line); if (stderr.length > 30) stderr.shift(); });
      child.stdin.on('error', () => {});
      const finish = (code, signal, detail) => {
        if (ended) return;
        ended = true;
        for (const pending of waiting.values()) { clearTimeout(pending.timer); pending.reject(new Error(`${tool.name} stopped.`)); }
        waiting.clear();
        closeStream();
        cancelPermissions();
        const reason = stopping ? 'stopped' : code === 0 ? 'done' : 'failed';
        emit({ type: 'session.ended', code, signal, reason, detail: reason === 'failed' ? detail || stderr.slice(-8).join('\n') || `${tool.name} exited with code ${code}.` : null });
      };
      child.on('error', (error) => finish(null, null, `${tool.name} could not start: ${error.code ?? error.message}`));
      child.on('close', (code, signal) => finish(code, signal));
      ready = handshake();
      ready.catch((error) => {
        emit({ type: 'notice', level: 'error', text: explain(error) });
        stopping = false;
        finish(1, null, explain(error));
        stopTree(child);
      });
    },
    prompt(text) {
      if (ended) throw new Error('This session has ended.');
      if (busy) { queue.push(text); return { queued: queue.length }; }
      send(text);
      return { queued: 0 };
    },
    answer(requestId, optionId) {
      const pending = permissions.get(requestId);
      if (!pending) throw new Error('That question is no longer open.');
      const option = pending.options.find((o) => o.id === optionId);
      if (!option) throw new Error('That answer is not one the tool offered.');
      permissions.delete(requestId);
      write({ id: pending.rpcId, result: { outcome: { outcome: 'selected', optionId } } });
      emit({ type: 'permission.resolved', id: requestId, optionId, outcome: option.kind.startsWith('allow') ? 'allowed' : 'denied', by: 'you' });
    },
    /** Approvals change at once: Cairn answers by the new level from the next request on. The model is fixed at start. */
    configure({ level } = {}) {
      if (!level) return;
      options.level = level;
      emit({ type: 'session.settings', mode: level });
    },
    interrupt() {
      queue.length = 0;
      cancelPermissions('you');
      if (sessionId) notify('session/cancel', { sessionId });
    },
    stop() {
      if (!child || ended) return;
      stopping = true;
      cancelPermissions('you');
      try { child.stdin.end(); } catch { /* closed */ }
      const timer = setTimeout(() => stopTree(child), 2000);
      timer.unref?.();
      child.once('close', () => clearTimeout(timer));
    },
  };
}
