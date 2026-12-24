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
import { isSignedOutError } from '../signed-out.mjs';
import { codexSettingsWarnings } from '../codex-settings.mjs';
import { createCallNotes, onlyOpensPages } from '../pages.mjs';
import { kiroContextPercent } from '../../../hub/ui/lib/context-model.mjs';
import { clipOutput, exitOf, stepReport, OUTPUT_CAP } from '../clip-output.mjs';

const COMMAND_CAP = 4000;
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

/**
 * The kind a request is judged by. The input comes from the model, so nothing in it lowers the risk: a hand-off, a
 * thought or a plan that asks for an approval is an action Cairn does not know, and a command is read as one.
 */
function judgedKind(kind, input) {
  if (kind !== 'execute' && kind !== 'fetch' && typeof input?.command === 'string') return 'execute';
  return ['think', 'plan', 'agent', 'mcp'].includes(kind) ? 'other' : kind;
}

/** The whole command or input of a permission request: an approval card shows all of it, never a cut. */
export function fullInput(raw) {
  if (raw == null) return null;
  if (typeof raw === 'string') return raw;
  if (typeof raw.command === 'string') return raw.command;
  if (Array.isArray(raw.command)) return raw.command.join(' ');
  try { return JSON.stringify(raw, null, 2); } catch { return null; }
}

// Session config options (ACP, stable since 2026-02): what the agent lets the client choose in a session.
// Cairn shows the model, its effort, speed and context choices, and the agent's modes. It never shows an option
// or a choice that widens what the agent may do without asking (requirements R24: no bypass mode is offered).
const CATEGORY = { model: 'model', thought_level: 'effort', speed: 'speed', mode: 'mode', model_config: 'other' };
const UNSAFE_OPTION = /approv|sandbox|permission|allow|trust|bypass/i;
const UNSAFE_CHOICE = /full[-_ ]?access|bypass|allow[-_ ]?all|trust[-_ ]?all|yolo|autopilot|danger|unrestricted/i;

function flatChoices(options) {
  const out = [];
  for (const entry of Array.isArray(options) ? options : []) {
    if (entry && Array.isArray(entry.options)) {
      for (const inner of entry.options) if (inner && typeof inner.value === 'string') out.push({ value: inner.value, name: inner.name ?? inner.value, description: inner.description ?? null, group: entry.name ?? entry.group ?? null });
    } else if (entry && typeof entry.value === 'string') out.push({ value: entry.value, name: entry.name ?? entry.value, description: entry.description ?? null, group: null });
  }
  return out;
}

/** The agent's config options in Cairn's shape (workspace-events.mjs, session.options), unsafe ones left out. */
export function mapConfigOptions(configOptions) {
  const out = [];
  for (const option of Array.isArray(configOptions) ? configOptions : []) {
    if (!option || typeof option.id !== 'string' || (option.type ?? 'select') !== 'select') continue;
    const byId = /effort|thought|reasoning/i.test(option.id) ? 'effort' : null;
    const category = CATEGORY[option.category] ?? byId;
    if (!category || UNSAFE_OPTION.test(option.id) || UNSAFE_OPTION.test(String(option.category ?? ''))) continue;
    const choices = flatChoices(option.options).filter((choice) => !(category === 'mode' && (UNSAFE_CHOICE.test(choice.value) || UNSAFE_CHOICE.test(String(choice.name)))));
    if (!choices.length) continue;
    out.push({ id: option.id, name: option.name ?? option.id, category, type: 'select', value: typeof option.currentValue === 'string' ? option.currentValue : null, live: true, description: option.description ?? null, choices });
  }
  return out;
}

/** The mode the agent is in: `{ id, at }`, `at` being its config option when it has one, else null (session/set_mode). */
export function currentMode(opened) {
  const option = (Array.isArray(opened?.configOptions) ? opened.configOptions : []).find((one) => one?.category === 'mode' || one?.id === 'mode');
  if (option) return { id: option.currentValue ?? null, at: option.id };
  return { id: opened?.modes?.currentModeId ?? null, at: null };
}

/** Agents from before config options (Kiro's v2 engine) list models as `models.availableModels`. */
export function legacyModelOption(models) {
  const list = Array.isArray(models?.availableModels) ? models.availableModels : [];
  const choices = list.filter((model) => model && typeof model.modelId === 'string').map((model) => ({ value: model.modelId, name: model.name ?? model.modelId, description: model.description ?? null, group: null }));
  return choices.length ? { id: 'model', name: 'Model', category: 'model', type: 'select', value: typeof models.currentModelId === 'string' ? models.currentModelId : null, live: true, description: null, choices } : null;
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

/** The offered answers without "always", when each request must still come to Cairn. */
export const once = (offered, level, why) => (why || level === 'auto' || level === 'full' ? offered.filter((option) => option.kind !== 'allow_always') : offered);

// Where a command starts, and the name of the tool a connected service was asked for, when the agent sends them.
const startOf = (raw) => ['cwd', 'workdir', 'working_directory', 'workingDirectory'].map((key) => raw?.[key]).find((value) => typeof value === 'string' && value) ?? null;
const inputName = (raw) => ['tool', 'toolName', 'tool_name', 'name'].map((key) => raw?.[key]).find((value) => typeof value === 'string') ?? null;

/** The option of an agent's list that chooses its custom agent (Copilot CLI: id "agent", category "_agent"). */
const agentOption = (configOptions) => (Array.isArray(configOptions) ? configOptions : []).find((option) => option?.id === 'agent' || /^_?agent$/.test(String(option?.category ?? ''))) ?? null;

/**
 * @param {{ launch, tool: { id, name, args }, cwd, options: { level, agent, model, resume }, emit, spawnImpl?, env?, home?, requestTimeoutMs? }} input
 */
export function createAcpDriver({ launch, tool, cwd, options = {}, emit, spawnImpl, env = process.env, home, requestTimeoutMs = 120_000 }) {
  // Agent, model and resume id go in session requests, not argv; they follow the same rules anyway.
  assertArgv({ agent: options.agent ?? null, model: options.model ?? null, resume: options.resume ?? null });
  const args = [...(tool.args ?? [])];
  const command = displayCommand(tool.commandName ?? tool.id, args);
  let child = null;
  let ended = false;
  let stopping = false;
  let sleeping = false;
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
  const said = createCallNotes();
  let sessionOptions = []; // Cairn's shape
  let legacyModels = false; // the agent only knows session/set_model
  let opening = true; // until the agent is in its asking mode, when the tool has one
  let modeListed = false; // that mode is one of its config options, so each list it sends must say so again
  // Sub-agents. Copilot starts one with a tool call that names an agent type, then marks that agent's own calls
  // and messages with an id of its own (`_meta["github.com/copilot"].agentId`).
  const openAgents = new Map(); // tool call id -> { name, key: its own id once seen }
  const agentKeys = new Map(); // its own id -> tool call id
  const callCommands = new Map(); // tool call id -> the whole command it runs
  const callTerminals = new Map(); // terminal id -> the tool call that shows it
  const terminalExits = new Map(); // terminal id -> how it ended, when that came before its tool call
  const callAgents = new Map(); // tool call id -> the sub-agent that made it
  const agentFor = (update) => {
    const key = update?._meta?.['github.com/copilot']?.agentId;
    if (typeof key !== 'string') return null;
    if (agentKeys.has(key)) return agentKeys.get(key);
    const free = [...openAgents].filter(([, agent]) => !agent.key);
    // Two different agents starting together cannot be told apart yet: the work stays under the main agent.
    if (!free.length || new Set(free.map(([, agent]) => agent.name)).size > 1) return null;
    free[0][1].key = key;
    agentKeys.set(key, free[0][0]);
    return free[0][0];
  };

  // A tool with an `askingMode` (tools.mjs) never leaves it, so its modes are not a choice to show.
  const setOptions = (list, by = null) => {
    sessionOptions = tool.askingMode ? list.filter((option) => option.category !== 'mode') : list;
    emit({ type: 'session.options', options: sessionOptions, ...(by ? { by } : {}) });
  };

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
    emit({ type: stream.kind, id: stream.id, agent: stream.agent, text: stream.text });
    stream = null;
  }

  function chunk(kind, content, messageId, agent = null) {
    const text = textOf(content);
    if (!text) return;
    if (!stream || stream.kind !== kind || stream.agent !== agent || (messageId && stream.messageId !== messageId)) {
      closeStream();
      streamSeq += 1;
      stream = { kind, id: messageId ? `${kind}-${messageId}` : `${kind}-${turn}-${streamSeq}`, messageId: messageId ?? null, agent, text: '' };
    }
    stream.text += text;
    emit({ type: kind === 'message' ? 'message.delta' : 'thought.delta', id: stream.id, agent, text });
  }

  function toolCall(update, opening) {
    const id = update.toolCallId;
    if (!id) return;
    said.add(update);
    const kind = KNOWN_KINDS.has(update.kind) ? update.kind : (update.kind ? 'other' : undefined);
    if (opening || !seenCalls.has(id)) {
      seenCalls.add(id);
      closeStream();
      const agent = agentFor(update);
      if (agent) callAgents.set(id, agent);
      if (update.rawInput?.command) { if (callCommands.size > 500) callCommands.clear(); callCommands.set(id, fullInput(update.rawInput)); }
      const helper = typeof update.rawInput?.agent_type === 'string' && update.rawInput.agent_type ? update.rawInput : null;
      // The whole command: read by the proof of what the agent says (hub/ui/lib/proof.mjs), never by an approval.
      const ran = update.rawInput?.command ? fullInput(update.rawInput) : null;
      emit({ type: 'tool.call', id, agent, name: update.title ?? null, kind: helper ? 'agent' : kind ?? 'other', title: update.title || 'Tool call', detail: inputSummary(update.rawInput),
        ...(typeof ran === 'string' && ran ? { command: ran.slice(0, COMMAND_CAP) } : {}), locations: pathsOf(update.locations), status: STATUS[update.status] ?? 'pending' });
      if (helper) {
        openAgents.set(id, { name: helper.agent_type, key: null });
        emit({ type: 'agent.started', id, parent: agent || 'main', name: helper.agent_type.slice(0, 80), description: typeof helper.description === 'string' ? helper.description.slice(0, 200) : null });
      }
    }
    // A terminal the agent runs says how it ended on its own update (ACP v2 `terminal_update`): tie it to its call.
    for (const part of Array.isArray(update.content) ? update.content : []) {
      if (part?.type !== 'terminal' || typeof part.terminalId !== 'string') continue;
      if (callTerminals.size > 500) callTerminals.clear();
      callTerminals.set(part.terminalId, id);
      if (terminalExits.has(part.terminalId)) { emit({ type: 'tool.update', id, exit: terminalExits.get(part.terminalId) }); terminalExits.delete(part.terminalId); }
    }
    if (opening) return;
    // `exit`: how the command ended, only when the tool says it (many mark a call completed whatever its exit status).
    // Read from what the step reported, in the shapes the tools use (clip-output.mjs); never from an approval.
    const report = stepReport({ text: textOf(update.content), raw: update.rawOutput, meta: update._meta, tool: tool.id });
    const output = report.output || (update.rawOutput != null ? inputSummary(update.rawOutput) : '');
    const exit = report.exit;
    emit({ type: 'tool.update', id, status: STATUS[update.status] ?? undefined, title: update.title ?? undefined,
      output: output ? clipOutput(output) : undefined, ...(exit === null ? {} : { exit }), outputChars: output.length > OUTPUT_CAP ? output.length : undefined, locations: pathsOf(update.locations) });
    if (openAgents.has(id) && (update.status === 'completed' || update.status === 'failed')) {
      openAgents.delete(id);
      emit({ type: 'agent.ended', id, ok: update.status === 'completed' });
    }
  }

  function onUpdate(update) {
    if (!update || loading) return;
    switch (update.sessionUpdate) {
      case 'agent_message_chunk': case 'agent_message': chunk('message', update.content, update.messageId, agentFor(update)); break;
      case 'agent_thought_chunk': case 'agent_thought': chunk('thought', update.content, update.messageId, agentFor(update)); break;
      case 'tool_call': toolCall(update, true); break;
      case 'tool_call_update': toolCall(update, false); break;
      case 'terminal_update': {
        const exit = exitOf({ exitStatus: update.exitStatus });
        if (exit === null || typeof update.terminalId !== 'string') break;
        const callId = callTerminals.get(update.terminalId);
        if (callId) emit({ type: 'tool.update', id: callId, exit });
        else { if (terminalExits.size > 500) terminalExits.clear(); terminalExits.set(update.terminalId, exit); }
        break;
      }
      case 'terminal_output_chunk': break; // the live bytes of that terminal: the tool call carries what is kept
      case 'plan': case 'plan_update':
        emit({ type: 'plan', entries: (update.entries || []).map((entry) => ({ text: entry.content ?? entry.text ?? '', status: entry.status })) });
        break;
      case 'usage_update':
        emit({ type: 'usage', contextUsed: update.used, contextSize: update.size, ...(update.cost && update.cost.currency === 'USD' ? { costUsd: update.cost.amount } : {}) });
        break;
      case 'current_mode_update':
        if (tool.askingMode && !loading && opening === false && update.currentModeId !== tool.askingMode) { leftAskingMode(); break; }
        emit({ type: 'notice', level: 'info', text: `Mode: ${update.currentModeId}` });
        break;
      case 'session_info_update': {
        const percent = kiroContextPercent({ update });
        if (percent !== null) emit({ type: 'usage', contextPercent: percent });
        if (typeof update.title === 'string' && update.title.trim()) emit({ type: 'session.info', toolTitle: update.title.trim().slice(0, 200) });
        break;
      }
      case 'config_option_update':
        if (Array.isArray(update.configOptions)) {
          setOptions(mapConfigOptions(update.configOptions));
          checkMode(update.configOptions);
        }
        break;
      default: break; // available_commands_update, user_message_chunk
    }
  }

  function onRequest(msg) {
    if (msg.method === 'session/request_permission') {
      const params = msg.params || {};
      const offered = (params.options || []).map((option) => ({ id: option.optionId, label: option.name ?? option.optionId, kind: option.kind ?? 'allow_once' }));
      const call = params.toolCall || {};
      if (call.toolCallId && !seenCalls.has(call.toolCallId)) toolCall({ ...call, status: call.status ?? 'pending' }, true);
      said.add(call);
      const pagesOnly = Boolean(call.toolCallId) && call.kind === 'fetch' && onlyOpensPages(said.of(call.toolCallId));
      permissionSeq += 1;
      const id = `p${permissionSeq}`;
      const kind = KNOWN_KINDS.has(call.kind) ? call.kind : 'other';
      // The title is Cairn's words; the agent's own title is `agentNote`, and `command` is its whole input.
      const title = PERMISSION_TITLE[kind] ?? 'Use a tool';
      const where = pathsOf(call.locations);
      const from = agentFor(call) ?? callAgents.get(call.toolCallId) ?? null;
      // Copilot asks about the address alone when a command goes online: judge and show the command it belongs to.
      const ran = typeof call.rawInput?.command === 'string' ? null : callCommands.get(call.toolCallId) ?? null;
      // A call asked as something else than it was announced is unclear: nothing is accepted on its new name.
      const changedKind = !(kind === 'fetch' && ran) && said.of(call.toolCallId).some((one) => one.kind != null && one.kind !== call.kind);
      const judged = changedKind && !(typeof call.rawInput?.command === 'string' && kind !== 'fetch') ? 'other' : judgedKind(kind, call.rawInput);
      const { answer, risk, why, once: each } = options.judge
        ? options.judge({ agent: from, kind: judged, title: [call.title, inputName(call.rawInput)].filter(Boolean).join(' '), paths: where, command: ran ?? (judged === 'execute' ? fullInput(call.rawInput) : null), start: startOf(call.rawInput), input: fullInput(call.rawInput) })
        : { answer: 'ask', risk: null, why: null };
      const pick = (...kinds) => offered.find((option) => kinds.includes(option.kind)) ?? null;
      let auto = null;
      if (options.level === 'plan') auto = autoAnswer('plan', call, offered, cwd);
      if (auto) { /* Plan only refuses it, whatever the rules say */ } else if (answer === 'deny') auto = { option: pick('reject_once', 'reject_always'), outcome: 'denied', why };
      else if (answer === 'allow') auto = { option: pick('allow_once'), outcome: 'allowed', why };
      else if (!why) auto = autoAnswer(options.level ?? 'ask', changedKind && options.level === 'edits' ? { ...call, kind: 'other' } : call, offered, cwd);
      if (auto && !auto.option) {
        // "Never" holds even when the tool offers no way to say no: the request is cancelled, not put to the person.
        if (answer === 'deny') {
          emit({ type: 'permission.request', id, callId: call.toolCallId ?? null, agent: from, kind, pagesOnly, title, detail: null, command: ran ?? fullInput(call.rawInput), agentNote: call.title ?? null, options: [], risk, why });
          write({ id: msg.id, result: { outcome: { outcome: 'cancelled' } } });
          emit({ type: 'permission.resolved', id, outcome: 'denied', by: 'cairn', why });
          return;
        }
        auto = null;
      }
      // "Always" would keep later requests from reaching Cairn: not offered where a rule or a level must see each one,
      // nor by a tool that keeps the answer in its own settings, beyond this session and its level (askingMode).
      const shown = once(offered, options.level, why || each || tool.askingMode);
      emit({ type: 'permission.request', id, callId: call.toolCallId ?? null, agent: from, kind, pagesOnly, title, detail: where.length ? where.join('\n') : null,
        command: ran ?? fullInput(call.rawInput), agentNote: call.title ?? null,
        options: shown, risk, why });
      if (auto) {
        write({ id: msg.id, result: { outcome: { outcome: 'selected', optionId: auto.option.id } } });
        emit({ type: 'permission.resolved', id, optionId: auto.option.id, outcome: auto.outcome, by: 'cairn', why: auto.why });
        if (answer === 'ask') emit({ type: 'notice', level: 'info', text: `${auto.why} (${title})` });
        return;
      }
      permissions.set(id, { rpcId: msg.id, options: shown });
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
      else {
        const percent = loading ? null : kiroContextPercent(msg);
        if (percent !== null) emit({ type: 'usage', contextPercent: percent });
      }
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
    if (signedOut(error)) return `${tool.name} is not signed in. It said: ${message}`;
    return message;
  }
  // ACP's own "sign in first" is error -32000; tools use that number for other failures too, so the words decide.
  function signedOut(error) { return isSignedOutError(error?.message ?? error); }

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
    if (options.agent) opened = await startAs(options.agent, opened);
    if (tool.askingMode) opened = await holdAskingMode(opened);
    // What the person can choose in this session, then the choices made before it started.
    const legacy = Array.isArray(opened?.configOptions) ? null : legacyModelOption(opened?.models);
    legacyModels = Boolean(legacy);
    const offered = legacy ? [legacy] : mapConfigOptions(opened?.configOptions);
    if (offered.length) setOptions(offered);
    const wanted = { ...(options.choices ?? {}) };
    const modelOption = offered.find((option) => option.category === 'model');
    if (options.model && modelOption && wanted[modelOption.id] === undefined) wanted[modelOption.id] = options.model;
    for (const [id, value] of Object.entries(wanted)) {
      const option = sessionOptions.find((o) => o.id === id);
      if (!option || option.value === value) continue;
      if (!option.choices.some((choice) => choice.value === value)) { emit({ type: 'notice', level: 'warn', text: `${tool.name} does not offer ${option.name.toLowerCase()} "${value}" here; it keeps ${option.value ?? 'its default'}.` }); continue; }
      await setOption(id, value, null).catch((error) => emit({ type: 'notice', level: 'warn', text: `Could not set ${option.name.toLowerCase()} to ${value}: ${error.message}` }));
    }
  }

  /**
   * Start as the asked agent and say whether the tool really did: through its agent option (Copilot CLI), its
   * modes (Kiro CLI and others), or not at all. A tool that ignores the request must not look as if it obeyed.
   */
  async function startAs(agent, opened) {
    let active = null;
    let after = opened;
    try {
      const option = agentOption(opened?.configOptions);
      if (option && flatChoices(option.options).some((choice) => choice.value === agent)) {
        if (option.currentValue !== agent) {
          const result = await request('session/set_config_option', { sessionId, configId: option.id, value: agent }, { timeoutMs: 30_000 });
          if (Array.isArray(result?.configOptions)) after = { ...opened, configOptions: result.configOptions };
        }
        active = true;
      } else if (opened?.modes?.currentModeId === agent) {
        active = true;
      } else if (opened?.modes?.availableModes?.some((mode) => mode.id === agent)) {
        await request('session/set_mode', { sessionId, modeId: agent }, { timeoutMs: 30_000 });
        active = true;
      } else if (option || opened?.modes) {
        active = false; // it lists its agents, and this one is not there
      } else if (tool.id !== 'kiro') active = false;
    } catch { active = false; }
    if (active === false) emit({ type: 'notice', level: 'warn', text: `${tool.name} did not start as ${agent}: this session uses the tool's own agent. Update ${tool.name}, then run Setup again in Cairn.` });
    emit({ type: 'session.info', agentActive: active });
    return after;
  }

  /**
   * Put the agent in the mode where it asks before each change, and check that it is there: Cairn's levels answer
   * requests, so they need them. No such mode, or an agent that stays elsewhere: the session does not start.
   */
  async function holdAskingMode(opened) {
    const now = currentMode(opened);
    let after = opened;
    if (now.id !== tool.askingMode) {
      try {
        if (now.at) {
          const result = await request('session/set_config_option', { sessionId, configId: now.at, value: tool.askingMode }, { timeoutMs: 30_000 });
          after = { ...opened, configOptions: result?.configOptions ?? [] };
          if (currentMode(after).id !== tool.askingMode) throw new Error('it stayed in another mode');
        } else {
          if (!opened?.modes?.availableModes?.some((mode) => mode.id === tool.askingMode)) throw new Error('it offers no such mode');
          await request('session/set_mode', { sessionId, modeId: tool.askingMode }, { timeoutMs: 30_000 });
        }
      } catch (error) {
        throw new Error(`${tool.name} could not be set to ask before it changes something (${error.message}), so Cairn did not start this session. ${tool.install}`);
      }
    }
    modeListed = currentMode(after).at !== null;
    opening = false;
    return after;
  }

  /** Each list of options the agent sends says its mode: another one, or none any more, ends the session. */
  function checkMode(configOptions) {
    if (!tool.askingMode || loading || opening) return;
    const now = currentMode({ configOptions });
    if (now.at === null ? modeListed : now.id !== tool.askingMode) leftAskingMode();
  }

  /** The agent left the asking mode on its own: what it does next would not come to Cairn, so the session stops. */
  function leftAskingMode() {
    if (ended || stopping) return;
    emit({ type: 'notice', level: 'error', text: `${tool.name} stopped asking before it changes something, so Cairn stopped this session.` });
    stopping = true;
    stopTree(child);
  }

  async function setOption(id, value, by) {
    const option = sessionOptions.find((o) => o.id === id);
    if (!option) throw new Error(`${tool.name} does not offer "${id}" in this session.`);
    if (!option.choices.some((choice) => choice.value === value)) throw new Error(`"${value}" is not one of the choices ${tool.name} offers for ${option.name.toLowerCase()}.`);
    if (legacyModels) {
      await request('session/set_model', { sessionId, modelId: value }, { timeoutMs: 30_000 });
      setOptions(sessionOptions.map((o) => (o.id === id ? { ...o, value } : o)), by);
      return;
    }
    const result = await request('session/set_config_option', { sessionId, configId: id, value }, { timeoutMs: 30_000 });
    // The answer is the whole list: one change can alter the others (a model changes the effort levels).
    setOptions(Array.isArray(result?.configOptions) ? mapConfigOptions(result.configOptions) : sessionOptions.map((o) => (o.id === id ? { ...o, value } : o)), by);
    if (Array.isArray(result?.configOptions)) checkMode(result.configOptions);
  }

  // `brief`: what an earlier conversation said, sent with the message and kept apart from the person's words.
  async function send({ text, brief = null }) {
    busy = true;
    turn += 1;
    emit({ type: 'turn.started', turn, text });
    try {
      await ready;
      if (stopping) return; // stopped while it was opening: the message must not reach it
      const result = await request('session/prompt', { sessionId, prompt: [{ type: 'text', text: brief ? `${brief}\n\n${text}` : text }] }, { timeoutMs: 0 });
      closeStream();
      const usage = result.usage || {};
      if (Object.keys(usage).length) emit({ type: 'usage', inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, cacheReadTokens: usage.cachedReadTokens, cacheWriteTokens: usage.cachedWriteTokens });
      emit({ type: 'turn.ended', turn, stop: result.stopReason ?? 'end_turn' });
    } catch (error) {
      closeStream();
      cancelPermissions();
      if (!ended) emit({ type: 'turn.ended', turn, stop: 'error', error: explain(error), ...(signedOut(error) ? { signedOut: true } : {}) });
    } finally {
      busy = false;
      if (queue.length && !ended) send(queue.shift());
    }
  }

  return {
    args,
    command,
    get sessionId() { return sessionId; },
    get pid() { return child?.pid ?? null; },
    get alive() { return Boolean(child) && !ended; },
    get busy() { return busy; },
    get queued() { return queue.length; },
    start() {
      child = spawnLaunch(launch, args, { cwd, env, spawnImpl });
      emit({ type: 'session.started', tool: tool.id, cwd, command, agentName: options.agent ?? null, mode: options.level ?? 'ask', until: options.until ?? null, model: options.model ?? null, resumed: Boolean(options.resume) });
      if (tool.id === 'codex') for (const text of codexSettingsWarnings({ cwd, env, home })) emit({ type: 'notice', level: 'warn', text });
      readLines(child.stdout, onLine);
      readLines(child.stderr, (line) => { stderr.push(line); if (stderr.length > 30) stderr.shift(); });
      child.stdin.on('error', () => {});
      const finish = (code, signal, detail, out = false) => {
        if (ended) return;
        ended = true;
        for (const pending of waiting.values()) { clearTimeout(pending.timer); pending.reject(new Error(`${tool.name} stopped.`)); }
        waiting.clear();
        closeStream();
        cancelPermissions();
        const reason = stopping ? 'stopped' : code === 0 ? 'done' : 'failed';
        emit({ type: 'session.ended', code, signal, reason, detail: reason === 'failed' ? detail || stderr.slice(-8).join('\n') || `${tool.name} exited with code ${code}.` : null, ...(out ? { signedOut: true } : {}), ...(stopping && sleeping ? { asleep: true } : {}) });
      };
      child.on('error', (error) => finish(null, null, `${tool.name} could not start: ${error.code ?? error.message}`));
      child.on('close', (code, signal) => finish(code, signal));
      ready = handshake();
      ready.catch((error) => {
        emit({ type: 'notice', level: 'error', text: explain(error) });
        stopping = false;
        finish(1, null, explain(error), signedOut(error));
        stopTree(child);
      });
    },
    prompt(text, { brief = null } = {}) {
      if (ended) throw new Error('This session has ended.');
      if (busy) { queue.push({ text, brief }); return { queued: queue.length }; }
      send({ text, brief });
      return { queued: 0 };
    },
    answer(requestId, optionId, { by = 'you' } = {}) {
      const pending = permissions.get(requestId);
      if (!pending) throw new Error('That question is no longer open.');
      const option = pending.options.find((o) => o.id === optionId);
      if (!option) throw new Error('That answer is not one the tool offered.');
      permissions.delete(requestId);
      write({ id: pending.rpcId, result: { outcome: { outcome: 'selected', optionId } } });
      emit({ type: 'permission.resolved', id: requestId, optionId, outcome: option.kind.startsWith('allow') ? 'allowed' : 'denied', by });
    },
    /**
     * Approvals change at once: Cairn answers by the new level from the next request on. An option (model, effort,
     * speed, mode) is asked of the agent; the screen changes when the agent confirms.
     */
    configure({ level, option, until = null, by = 'you' } = {}) {
      if (level) {
        options.level = level;
        emit({ type: 'session.settings', mode: level, until, by });
      }
      if (option) {
        if (!sessionId || ended) throw new Error('This session is not ready yet.');
        if (!sessionOptions.some((o) => o.id === option.id)) throw new Error(`${tool.name} does not offer "${option.id}" in this session.`);
        setOption(option.id, option.value, 'you').catch((error) => emit({ type: 'notice', level: 'warn', text: `${tool.name} did not change it: ${error.message}` }));
      }
    },
    interrupt() {
      queue.length = 0;
      cancelPermissions('you');
      if (sessionId) notify('session/cancel', { sessionId });
    },
    /** `asleep`: stopped to free memory; the next message opens it again. */
    stop({ asleep = false } = {}) {
      if (!child || ended) return;
      stopping = true;
      sleeping = asleep;
      cancelPermissions('you');
      try { child.stdin.end(); } catch { /* closed */ }
      const timer = setTimeout(() => stopTree(child), 2000);
      timer.unref?.();
      child.once('close', () => clearTimeout(timer));
    },
  };
}
