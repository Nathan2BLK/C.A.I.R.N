// The workspace's sessions: start a tool's CLI, number and keep its events, answer the screen.
// Events live in memory (the last MAX_MEMORY per session, for live screens) and on disk without the
// streaming deltas: ~/.cairn/workspace/sessions/<id>.jsonl, secret-like values masked, plus index.json.
import { randomBytes } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, parse, resolve } from 'node:path';
import { redactSecrets } from '../brain/secrets.mjs';
import { logEvent } from '../log/events.mjs';
import { applyEvent, emptySession, reduceEvents, sessionSummary } from '../../hub/ui/lib/workspace-events.mjs';
import { createAcpDriver } from './drivers/acp.mjs';
import { createClaudeDriver } from './drivers/claude-code.mjs';
import { displayCommand, resolveLaunch } from './launch.mjs';
import { PERMISSION_LEVELS, toolById } from './tools.mjs';
import { toolTitle } from './titles.mjs';
import { validAgent, validModel, validToolSessionId } from './argv-values.mjs';
import { isInside, realPathOf } from '../security/real-path.mjs';
import { parseJson } from '../fs/json.mjs';

export const MAX_LIVE = 8;
export const MAX_MEMORY = 5000;
export const KEEP_SESSIONS = 200;
export const MAX_TEXT_IN = 100_000;
export const MAX_LOG_BYTES = 50 * 1024 * 1024;

export class WorkspaceError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

const PERSISTED_SKIP = new Set(['message.delta', 'thought.delta']);
const MASKED_FIELDS = ['text', 'output', 'detail', 'title'];

function mask(event) {
  let changed = null;
  for (const field of MASKED_FIELDS) {
    if (typeof event[field] !== 'string' || !event[field]) continue;
    const { text, count } = redactSecrets(event[field]);
    if (count) { changed = changed ?? { ...event }; changed[field] = text; }
  }
  return changed ?? event;
}

/** A folder a session may run in: absolute, existing, not a drive root, not the home folder, not Cairn's state. */
export function checkFolder(cwd, { home = homedir(), cairnHome = join(home, '.cairn') } = {}) {
  if (typeof cwd !== 'string' || !cwd.trim()) throw new WorkspaceError(400, 'invalid_folder', 'Choose the folder the session works in (its full path).');
  const raw = cwd.trim().replace(/^"(.*)"$/, '$1');
  if (!isAbsolute(raw)) throw new WorkspaceError(400, 'invalid_folder', `Use the folder's full path (got "${raw}").`);
  let real;
  try { real = realpathSync.native(resolve(raw)); } catch { throw new WorkspaceError(400, 'invalid_folder', `No folder at ${raw}.`); }
  if (!statSync(real).isDirectory()) throw new WorkspaceError(400, 'invalid_folder', `${raw} is a file, not a folder.`);
  if (parse(real).root === real || real === parse(real).root.replace(/[\\/]$/, '')) throw new WorkspaceError(400, 'invalid_folder', 'Refused: a whole drive is too wide for an agent session. Pick a project folder.');
  const homeReal = realPathOf(home) ?? home;
  if (isInside(real, homeReal, { allowEqual: true })) throw new WorkspaceError(400, 'invalid_folder', 'Refused: your home folder is too wide for an agent session. Pick a project folder.');
  const cairn = realPathOf(cairnHome) ?? cairnHome;
  if (isInside(cairn, real, { allowEqual: true }) || isInside(real, cairn)) throw new WorkspaceError(400, 'invalid_folder', "Refused: that is Cairn's own state folder.");
  return real;
}

export class WorkspaceManager {
  /** cairnHome: Cairn's state folder (~/.cairn); userHome: the person's home folder. */
  constructor({ cairnHome, userHome = homedir(), env = process.env, platform = process.platform, spawnImpl, now = () => new Date(), resolve: resolveSeam, maxLive = MAX_LIVE, titleOf = null, titleDelays = [1500, 8000] } = {}) {
    this.cairnHome = cairnHome ?? env.CAIRN_HOME ?? join(userHome, '.cairn');
    this.home = userHome;
    this.env = env;
    this.platform = platform;
    this.spawnImpl = spawnImpl;
    this.now = now;
    this.resolveLaunch = resolveSeam ?? ((name, options) => resolveLaunch(name, { platform, env, ...options }));
    this.maxLive = maxLive;
    this.titleOf = titleOf ?? ((tool, sessionId) => toolTitle(tool, sessionId, { home: userHome }));
    this.titleDelays = titleDelays;
    this.dir = join(this.cairnHome, 'workspace', 'sessions');
    this.sessions = new Map(); // id -> record
    this.index = this.#readIndex();
    this.#closeLost();
  }

  // ---- storage ----
  #indexPath() { return join(this.dir, 'index.json'); }
  #logPath(id) { return join(this.dir, `${id}.jsonl`); }
  #readIndex() {
    try {
      const value = parseJson(readFileSync(this.#indexPath(), 'utf8'));
      return Array.isArray(value?.sessions) ? value.sessions.filter((row) => row && /^ws-[a-z0-9-]+$/.test(row.id)) : [];
    } catch { return []; }
  }
  #writeIndex() {
    mkdirSync(this.dir, { recursive: true });
    const keep = this.index.slice(0, KEEP_SESSIONS);
    for (const dropped of this.index.slice(KEEP_SESSIONS)) rmSync(this.#logPath(dropped.id), { force: true });
    this.index = keep;
    const tmp = `${this.#indexPath()}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ schema: 'cairn.workspace/1', sessions: keep }, null, 1)}\n`);
    renameSync(tmp, this.#indexPath());
  }
  #upsertIndex(summary, meta) {
    const row = { ...summary, ...(meta ? { meta } : {}) };
    const at = this.index.findIndex((r) => r.id === summary.id);
    if (at >= 0) this.index[at] = { ...this.index[at], ...row };
    else this.index.unshift(row);
    this.#writeIndex();
  }
  /** Sessions the index shows running when the hub starts were cut by a stop or crash: close them. */
  #closeLost() {
    let changed = false;
    for (const row of this.index) {
      if (['ended', 'failed', 'stopped'].includes(row.status)) continue;
      const event = { seq: (row.lastSeq ?? 0) + 1, at: this.now().toISOString(), type: 'session.ended', code: null, signal: null, reason: 'lost' };
      try { mkdirSync(this.dir, { recursive: true }); appendFileSync(this.#logPath(row.id), `${JSON.stringify(event)}\n`); } catch { /* keep going */ }
      Object.assign(row, { status: 'ended', endedAt: event.at, pending: 0, lastSeq: event.seq });
      changed = true;
    }
    if (changed) { try { this.#writeIndex(); } catch { /* read-only home: listed anyway */ } }
  }
  #loadState(row) {
    let events = [];
    try {
      events = readFileSync(this.#logPath(row.id), 'utf8').split('\n').filter(Boolean).map((line) => { try { return parseJson(line); } catch { return null; } }).filter(Boolean);
    } catch { /* missing log: summary only */ }
    const state = reduceEvents(events, { id: row.id, tool: row.tool, cwd: row.cwd, startedAt: row.startedAt, group: row.group ?? row.meta?.group ?? null });
    if (!events.length) Object.assign(state, { title: row.title, status: row.status ?? 'ended', endReason: 'lost' });
    return { state, events: events.slice(-MAX_MEMORY) };
  }

  // ---- reading ----
  list() {
    const live = new Map([...this.sessions.values()].map((rec) => [rec.state.id, this.#summary(rec)]));
    const rows = this.index.map((row) => live.get(row.id) ?? { ...row, meta: undefined, live: false });
    for (const [id, summary] of live) if (!rows.some((row) => row.id === id)) rows.unshift(summary);
    return rows.map(({ meta, ...row }) => row);
  }

  #summary(rec) {
    return { ...sessionSummary(rec.state), live: Boolean(rec.driver?.alive), queued: rec.driver?.queued ?? 0, canContinue: this.#canContinue(rec.state, rec.meta) };
  }

  #canContinue(state, meta) {
    const tool = toolById(state.tool);
    return Boolean(tool?.supports.resume && validToolSessionId(state.toolSessionId || meta?.toolSessionId));
  }

  #record(id) {
    let rec = this.sessions.get(id);
    if (rec) return rec;
    const row = this.index.find((r) => r.id === id);
    if (!row) throw new WorkspaceError(404, 'unknown_session', `No workspace session ${id}.`);
    const { state, events } = this.#loadState(row);
    rec = { state, events, meta: row.meta ?? {}, driver: null, waiters: new Set(), firstSeq: events[0]?.seq ?? 1 };
    this.sessions.set(id, rec);
    return rec;
  }

  get(id) {
    const rec = this.#record(id);
    return { summary: this.#summary(rec), state: rec.state };
  }

  /** Events after `after`. `reset` says the caller missed events and must reload the session. */
  events(id, after = 0) {
    const rec = this.#record(id);
    const reset = after > 0 && after < rec.firstSeq - 1;
    const events = reset ? [] : rec.events.filter((event) => event.seq > after);
    return { events, lastSeq: rec.state.lastSeq, reset, status: rec.state.status, live: Boolean(rec.driver?.alive) };
  }

  /** Like events(), but waits up to `waitMs` for the first new event. */
  waitEvents(id, after = 0, waitMs = 0) {
    const first = this.events(id, after);
    if (first.events.length || first.reset || !waitMs || !first.live) return Promise.resolve(first);
    const rec = this.#record(id);
    return new Promise((resolvePromise) => {
      const done = () => { clearTimeout(timer); rec.waiters.delete(done); resolvePromise(this.events(id, after)); };
      const timer = setTimeout(done, waitMs);
      timer.unref?.();
      rec.waiters.add(done);
    });
  }

  // The diagnostic journal: the tool, how the session ended and how long it ran; never the folder or the text.
  #journal(rec, event) {
    if (event.type === 'session.started') {
      logEvent('workspace.session.start', { tool: rec.state.tool, level: rec.state.mode, resumed: Boolean(event.resumed) }, { home: this.cairnHome });
    } else if (event.type === 'session.ended') {
      const failed = event.reason === 'failed' || event.reason === 'lost';
      logEvent('workspace.session.end', {
        tool: rec.state.tool, reason: event.reason, exit: event.code ?? undefined, turns: rec.state.turn,
        ms: rec.state.startedAt ? Math.max(0, Date.parse(event.at) - Date.parse(rec.state.startedAt)) : undefined,
      }, { home: this.cairnHome, level: failed ? 'error' : 'info' });
    }
  }

  // ---- acting ----
  #emitFor(rec) {
    return (event) => {
      const full = mask({ ...event, seq: rec.state.lastSeq + 1, at: this.now().toISOString() });
      applyEvent(rec.state, full);
      this.#journal(rec, full);
      rec.events.push(full);
      if (rec.events.length > MAX_MEMORY) { rec.events.splice(0, rec.events.length - MAX_MEMORY); rec.firstSeq = rec.events[0].seq; }
      if (!PERSISTED_SKIP.has(full.type) && rec.logBytes < MAX_LOG_BYTES) {
        const line = `${JSON.stringify(full)}\n`;
        rec.logBytes += line.length;
        try { appendFileSync(this.#logPath(rec.state.id), line); } catch { /* disk full or read-only: live view still works */ }
      }
      if (full.type === 'turn.ended' || full.type === 'session.ended') this.#probeTitle(rec);
      if (['session.started', 'session.info', 'session.settings', 'turn.started', 'turn.ended', 'session.ended', 'permission.request'].includes(full.type)) {
        try { this.#upsertIndex(sessionSummary(rec.state), { ...rec.meta, toolSessionId: rec.state.toolSessionId ?? rec.meta.toolSessionId ?? null }); } catch { /* best effort */ }
      }
      for (const wake of [...rec.waiters]) wake();
    };
  }

  /**
   * Look for the name the tool gave the session in its own files, a little after a turn ends (tools write
   * their generated title late); emit it once it differs. ACP agents that send session_info_update need none.
   */
  #probeTitle(rec) {
    for (const delay of this.titleDelays) {
      const timer = setTimeout(() => {
        const id = rec.state.toolSessionId ?? rec.meta.toolSessionId;
        let title = null;
        try { title = this.titleOf(rec.state.tool, id); } catch { title = null; }
        if (title && title !== rec.state.toolTitle) this.#emitFor(rec)({ type: 'session.info', toolTitle: title });
      }, delay);
      timer.unref?.();
    }
  }

  /** Change approvals (every tool) or the model (Claude Code) while a session runs. */
  configure(id, { level = null, model = null } = {}) {
    const rec = this.#liveDriver(id);
    if (level !== null && !PERMISSION_LEVELS.includes(level)) throw new WorkspaceError(400, 'invalid_level', `Permission level must be one of ${PERMISSION_LEVELS.join(', ')}.`);
    const tool = toolById(rec.state.tool);
    if (model !== null && tool?.protocol !== 'claude-stream') throw new WorkspaceError(409, 'model_fixed', `${tool?.name ?? 'This tool'} keeps the model it started with; start a new session to change it.`);
    if (model !== null && model !== 'default' && !validModel(model)) throw new WorkspaceError(400, 'invalid_model', 'Model names start with a letter or digit and use letters, digits and ". : / @ - _ [ ]".');
    if (level === null && model === null) throw new WorkspaceError(400, 'nothing_to_change', 'Send level or model.');
    rec.driver.configure({ ...(level ? { level } : {}), ...(model ? { model } : {}) });
    if (level) rec.meta.level = level;
    if (model) rec.meta.model = model === 'default' ? null : model;
    return this.#summary(rec);
  }

  /** What starting would do: tool, folder, command line, permission level. Throws when it cannot start. */
  plan({ tool: toolId, cwd, text, agent = null, level = 'ask', model = null, maxBudgetUsd = null } = {}) {
    const tool = toolById(toolId);
    if (!tool) throw new WorkspaceError(400, 'unknown_tool', `Unknown tool ${toolId}.`);
    if (!PERMISSION_LEVELS.includes(level)) throw new WorkspaceError(400, 'invalid_level', `Permission level must be one of ${PERMISSION_LEVELS.join(', ')}.`);
    if (text !== undefined && text !== null && (typeof text !== 'string' || text.length > MAX_TEXT_IN)) throw new WorkspaceError(400, 'invalid_text', `The message must be text of at most ${MAX_TEXT_IN} characters.`);
    if (agent !== null && !validAgent(agent)) throw new WorkspaceError(400, 'invalid_agent', 'Agent names start with a letter or digit and use letters, digits, ":", ".", "_" and "-".');
    if (model !== null && !validModel(model)) throw new WorkspaceError(400, 'invalid_model', 'Model names start with a letter or digit and use letters, digits and ". : / @ - _ [ ]".');
    if (maxBudgetUsd !== null && (!Number.isFinite(maxBudgetUsd) || maxBudgetUsd <= 0 || maxBudgetUsd > 1000)) throw new WorkspaceError(400, 'invalid_budget', 'The spending cap must be a number of dollars from 0.01 to 1000.');
    const folder = checkFolder(cwd, { home: this.home, cairnHome: this.cairnHome });
    let launch = { ok: false, reason: 'not-found' };
    for (const name of tool.commands) { launch = this.resolveLaunch(name, { skip: tool.skip ?? null }); if (launch.ok) break; }
    if (!launch.ok) throw new WorkspaceError(409, 'tool_not_found', launch.reason === 'shim-unreadable' ? `${tool.name} is installed through a launcher Cairn cannot read (${launch.path}).` : `${tool.name} was not found on this computer. ${tool.install}`);
    const options = { level, agent, model, maxBudgetUsd };
    const args = tool.protocol === 'claude-stream' ? null : tool.args;
    const preview = tool.protocol === 'claude-stream'
      ? createClaudeDriver({ launch, cwd: folder, options, emit: () => {} }).command
      : displayCommand(tool.commands[0], args);
    const warnings = [];
    if (tool.protocol === 'claude-stream') warnings.push("Claude Code runs this folder's own hooks and MCP servers (.claude/settings.json, .mcp.json) without asking, as in any `claude -p` run. Start sessions only in folders you trust.");
    if (tool.note) warnings.push(tool.note);
    if (level === 'edits') warnings.push('File edits inside this folder are accepted without asking; commands and everything else still ask you.');
    if (level === 'plan') warnings.push('The agent can read and plan; edits and commands are refused.');
    return { tool, launch, folder, options, command: preview, warnings };
  }

  start(body = {}) {
    const live = [...this.sessions.values()].filter((rec) => rec.driver?.alive).length;
    if (live >= this.maxLive) throw new WorkspaceError(429, 'too_many_sessions', `${live} sessions are running; stop one before starting another (at most ${this.maxLive}).`);
    const { tool, launch, folder, options } = this.plan(body);
    const id = `ws-${this.now().getTime().toString(36)}-${randomBytes(3).toString('hex')}`;
    const startedAt = this.now().toISOString();
    const group = typeof body.group === 'string' && /^cmp-[a-z0-9-]{4,40}$/.test(body.group) ? body.group : null;
    const state = emptySession({ id, tool: tool.id, cwd: folder, startedAt, agentName: options.agent, mode: options.level, model: options.model, group });
    const rec = { state, events: [], meta: { tool: tool.id, cwd: folder, agent: options.agent, level: options.level, model: options.model, maxBudgetUsd: options.maxBudgetUsd, group }, driver: null, waiters: new Set(), firstSeq: 1, logBytes: 0 };
    mkdirSync(this.dir, { recursive: true });
    this.sessions.set(id, rec);
    rec.driver = this.#driver(tool, launch, folder, options, rec);
    rec.driver.start();
    if (typeof body.text === 'string' && body.text.trim()) rec.driver.prompt(body.text);
    return this.#summary(rec);
  }

  /**
   * The same task on several tools at once, to compare how each one works it out. They share one folder,
   * so only Plan only is allowed: two agents editing the same files would overwrite each other.
   * Everything is checked before anything starts (all or nothing).
   */
  planMany({ tools, agents = {}, ...rest } = {}) {
    if (!Array.isArray(tools) || tools.length < 2 || tools.length > 4 || new Set(tools).size !== tools.length) throw new WorkspaceError(400, 'invalid_tools', 'Pick two to four different tools to compare.');
    if ((rest.level ?? 'ask') !== 'plan') throw new WorkspaceError(400, 'compare_needs_plan', 'Several tools in one folder would edit the same files: compare them in Plan only.');
    return tools.map((tool) => this.plan({ ...rest, tool, agent: agents?.[tool] ?? null, model: null }));
  }

  startMany(body = {}) {
    const plans = this.planMany(body);
    const live = [...this.sessions.values()].filter((rec) => rec.driver?.alive).length;
    if (live + plans.length > this.maxLive) throw new WorkspaceError(429, 'too_many_sessions', `${live} sessions are running; comparing ${plans.length} tools would pass the limit of ${this.maxLive}.`);
    if (typeof body.text !== 'string' || !body.text.trim()) throw new WorkspaceError(400, 'invalid_text', 'Write the task to compare.');
    const group = `cmp-${this.now().getTime().toString(36)}-${randomBytes(2).toString('hex')}`;
    return { group, sessions: plans.map((plan) => this.start({ ...body, tool: plan.tool.id, agent: body.agents?.[plan.tool.id] ?? null, model: null, group })) };
  }

  #driver(tool, launch, cwd, options, rec) {
    const emit = this.#emitFor(rec);
    const common = { launch, cwd, options: { ...options, turn: rec.state.turn }, emit, env: this.env, ...(this.spawnImpl ? { spawnImpl: this.spawnImpl } : {}) };
    return tool.protocol === 'claude-stream'
      ? createClaudeDriver(common)
      : createAcpDriver({ ...common, tool: { ...tool, commandName: tool.commands[0] } });
  }

  /** Continue an ended session in its tool (Claude Code --resume, ACP session/load). */
  continue(id, { text } = {}) {
    const rec = this.#record(id);
    if (rec.driver?.alive) throw new WorkspaceError(409, 'running', 'This session is still running.');
    const tool = toolById(rec.state.tool);
    const toolSessionId = rec.state.toolSessionId ?? rec.meta.toolSessionId;
    if (toolSessionId && !validToolSessionId(toolSessionId)) throw new WorkspaceError(409, 'cannot_continue', 'The tool\'s session id is not one Cairn can pass on; start a new session.');
    if (!tool?.supports.resume || !toolSessionId) throw new WorkspaceError(409, 'cannot_continue', `${tool?.name ?? 'This tool'} cannot reopen this session; start a new one.`);
    const live = [...this.sessions.values()].filter((r) => r.driver?.alive).length;
    if (live >= this.maxLive) throw new WorkspaceError(429, 'too_many_sessions', `${live} sessions are running; stop one first.`);
    const { launch, folder, options } = this.plan({ tool: tool.id, cwd: rec.state.cwd, agent: rec.meta.agent ?? null, level: rec.meta.level ?? rec.state.mode ?? 'ask', model: rec.meta.model ?? null, maxBudgetUsd: rec.meta.maxBudgetUsd ?? null });
    rec.logBytes = rec.logBytes ?? 0;
    rec.driver = this.#driver(tool, launch, folder, { ...options, resume: toolSessionId }, rec);
    rec.driver.start();
    if (typeof text === 'string' && text.trim()) rec.driver.prompt(text);
    return this.#summary(rec);
  }

  #liveDriver(id) {
    const rec = this.#record(id);
    if (!rec.driver?.alive) throw new WorkspaceError(409, 'not_running', 'This session is not running.');
    return rec;
  }

  prompt(id, text) {
    if (typeof text !== 'string' || !text.trim() || text.length > MAX_TEXT_IN) throw new WorkspaceError(400, 'invalid_text', `Write a message of at most ${MAX_TEXT_IN} characters.`);
    const rec = this.#liveDriver(id);
    const { queued } = rec.driver.prompt(text);
    return { ...this.#summary(rec), queued };
  }

  answer(id, requestId, optionId) {
    const rec = this.#liveDriver(id);
    try { rec.driver.answer(String(requestId), String(optionId)); } catch (error) { throw new WorkspaceError(409, 'not_open', error.message); }
    return this.#summary(rec);
  }

  interrupt(id) {
    const rec = this.#liveDriver(id);
    rec.driver.interrupt();
    return this.#summary(rec);
  }

  stop(id) {
    const rec = this.#record(id);
    rec.driver?.stop();
    return this.#summary(rec);
  }

  /** Delete an ended session's history from this computer. */
  forget(id) {
    const rec = this.#record(id);
    if (rec.driver?.alive) throw new WorkspaceError(409, 'running', 'Stop the session before deleting its history.');
    this.sessions.delete(id);
    this.index = this.index.filter((row) => row.id !== id);
    rmSync(this.#logPath(id), { force: true });
    this.#writeIndex();
    return { id, forgotten: true };
  }

  stopAll() {
    for (const rec of this.sessions.values()) { try { rec.driver?.stop(); } catch { /* keep stopping the others */ } }
  }

  /** Stop every session and wait until their processes are gone (at most `timeoutMs`). */
  async close({ timeoutMs = 6000 } = {}) {
    this.stopAll();
    const end = Date.now() + timeoutMs;
    while ([...this.sessions.values()].some((rec) => rec.driver?.alive) && Date.now() < end) {
      await new Promise((done) => setTimeout(done, 50));
    }
  }
}
