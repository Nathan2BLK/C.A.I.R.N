// The workspace's sessions: start a tool's CLI, number and keep its events, answer the screen.
// Events live in memory (the last MAX_MEMORY per session, for live screens) and on disk without the
// streaming deltas: ~/.cairn/workspace/sessions/<id>.jsonl, secret-like values masked, plus index.json.
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, parse, resolve } from 'node:path';
import { redactSecrets } from '../brain/secrets.mjs';
import { logEvent } from '../log/events.mjs';
import { applyEvent, emptySession, reduceEvents, sessionSummary } from '../../hub/ui/lib/workspace-events.mjs';
import { sessionProof } from '../../hub/ui/lib/proof.mjs';
import { createAcpDriver } from './drivers/acp.mjs';
import { createClaudeDriver } from './drivers/claude-code.mjs';
import { displayCommand, resolveLaunch } from './launch.mjs';
import { defaultAgent, PERMISSION_LEVELS, toolById } from './tools.mjs';
import { handover, PASSES } from './handover.mjs';
import { assess, decide, FULL_TRUST_MINUTES, seenAfter } from './autonomy.mjs';
import { normalizeWorkspacePrefs } from '../../hub/ui/lib/workspace-prefs.mjs';
import { memory, processes, weigh } from './machine.mjs';
import { hasStrictRule, normalizeRules, rulesForAnyAgent, rulesProblem, strictestRules } from '../../hub/ui/lib/autonomy-rules.mjs';
import { toolTitle } from './titles.mjs';
import { validAgent, validModel, validOptionValue, validToolSessionId } from './argv-values.mjs';
import { rememberToolOptions } from './options.mjs';
import { isInside, realPathOf } from '../security/real-path.mjs';
import { parseJson } from '../fs/json.mjs';
import { changedFiles, COPY_ID, CopyError, copyNotes, copyStatus, createCopy, getCopy, inspectSource, linkSession, listCopies, removeCopy, tidyCopies, treeOf, workPlaces } from './copies.mjs';
import { diffLines, lineCounts } from './copy-diff.mjs';
import { bringBack, land, lastLandingOf, landingView, putBackLanding, undoLanding } from './landings.mjs';
import { ProjectStore, PROJECT_COLORS, PROJECT_ID, cleanName, projectFolder, projectId } from './projects.mjs';
import { CreationIndex } from './creations.mjs';

// The tools that name the agent behind each request (their helpers included). The others are judged as one.
const SAYS_AGENT = new Set(['claude-code', 'copilot']);

export const MAX_MEMORY = 5000;
export const KEEP_SESSIONS = 200;
export const MAX_TEXT_IN = 100_000;
export const MAX_LOG_BYTES = 50 * 1024 * 1024;

export class WorkspaceError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

const PERSISTED_SKIP = new Set(['message.delta', 'thought.delta']);
const MASKED_FIELDS = ['text', 'output', 'detail', 'title', 'brief'];

function mask(event) {
  let changed = null;
  // The whole command of a step is kept for the proof (hub/ui/lib/proof.mjs): masked like its title and its output.
  // A question keeps its command as it is: nobody should allow what they were not shown whole.
  for (const field of event.type === 'tool.call' ? [...MASKED_FIELDS, 'command'] : MASKED_FIELDS) {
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

export const MAX_FOLDER_ROWS = 400;

/**
 * The folders inside `path` (the home folder when none is given), for the folder picker: names only, no files,
 * nothing hidden, never Cairn's own state. `usable` says whether a session may run in `path` itself, and why not.
 * @returns {{ path, parent, name, folders: string[], more: number, usable: boolean, why: string|null, roots: string[] }}
 */
export function listFolders(path, { home = homedir(), cairnHome = join(home, '.cairn'), platform = process.platform } = {}) {
  const raw = typeof path === 'string' && path.trim() ? path.trim().replace(/^"(.*)"$/, '$1') : home;
  if (!isAbsolute(raw)) throw new WorkspaceError(400, 'invalid_folder', `Use the folder's full path (got "${raw.slice(0, 80)}").`);
  let real;
  try { real = realpathSync.native(resolve(raw)); } catch { throw new WorkspaceError(400, 'invalid_folder', `No folder at ${raw}.`); }
  let entries;
  try { entries = readdirSync(real, { withFileTypes: true }); } catch (error) { throw new WorkspaceError(400, 'invalid_folder', error.code === 'ENOTDIR' ? `${raw} is a file, not a folder.` : `Cairn cannot read ${raw}.`); }
  const cairn = realPathOf(cairnHome) ?? cairnHome;
  const names = entries.filter((entry) => {
    if (entry.name.startsWith('.') || entry.name.startsWith('$') || entry.name === 'node_modules') return false;
    if (join(real, entry.name) === cairn) return false;
    if (entry.isDirectory()) return true;
    if (!entry.isSymbolicLink()) return false;
    try { return statSync(join(real, entry.name)).isDirectory(); } catch { return false; }
  }).map((entry) => entry.name).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
  let usable = true; let why = null;
  try { checkFolder(real, { home, cairnHome }); } catch (error) { usable = false; why = error.message; }
  const up = dirname(real);
  const roots = platform === 'win32' ? 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((letter) => `${letter}:\\`).filter((drive) => existsSync(drive)) : ['/'];
  return { path: real, parent: up === real ? null : up, name: parse(real).base || real, home: realPathOf(home) ?? home,
    folders: names.slice(0, MAX_FOLDER_ROWS), more: Math.max(0, names.length - MAX_FOLDER_ROWS), usable, why, roots };
}

/** A question longer than this is not sent with the list: it is read, and answered, in its session. */
export const MAX_ASK_IN_LIST = 8000;

/** The open questions of a session, as the conversation shows them, so the page of all sessions can answer each one. */
export function openAsks(state) {
  return state.pending.map((id) => state.items[state.index[`perm-${id}`]]).filter(Boolean).map((item) => {
    const ask = { ...item, agentName: item.agent ? state.agents.find((agent) => agent.id === item.agent)?.name ?? null : null };
    // Nobody should allow what they were not shown whole: a long one goes without its text and without its answers.
    return JSON.stringify(ask).length <= MAX_ASK_IN_LIST ? ask : { ...ask, detail: null, command: null, agentNote: null, options: [], long: true };
  });
}

/** What the main agent, or the last helper still at work, is doing now: the title of its running step. */
function doingNow(state) {
  if (!state.turnOpen) return null;
  for (let i = state.items.length - 1; i >= 0 && i > state.items.length - 60; i -= 1) {
    const item = state.items[i];
    if (item.kind === 'tool' && (item.status === 'pending' || item.status === 'in_progress')) return String(item.title ?? '').slice(0, 160) || null;
  }
  return null;
}

const OPTION_ID = /^[A-Za-z0-9][\w.:-]{0,79}$/;

/** The choices made before a session starts ({ <option id>: <value> }), checked like model names. */
export function checkChoices(choices) {
  if (choices === null || choices === undefined) return {};
  if (typeof choices !== 'object' || Array.isArray(choices)) throw new WorkspaceError(400, 'invalid_options', 'options must be an object of option id and value.');
  const entries = Object.entries(choices).filter(([, value]) => value !== null && value !== undefined && value !== '');
  if (entries.length > 8) throw new WorkspaceError(400, 'invalid_options', 'At most 8 options can be set when a session starts.');
  for (const [id, value] of entries) {
    if (!OPTION_ID.test(id) || !validOptionValue(value)) throw new WorkspaceError(400, 'invalid_options', `Option "${String(id).slice(0, 40)}" has a name or value Cairn does not pass on (letters, digits and ". : / @ - _ [ ]").`);
  }
  return Object.fromEntries(entries);
}

export class WorkspaceManager {
  /** cairnHome: Cairn's state folder (~/.cairn); userHome: the person's home folder. */
  constructor({ cairnHome, userHome = homedir(), env = process.env, platform = process.platform, spawnImpl, now = () => new Date(), resolve: resolveSeam, maxLive = null, sleepTickMs = 60_000, processesOf = processes, titleOf = null, titleDelays = [1500, 8000], trustMs = FULL_TRUST_MINUTES * 60_000 } = {}) {
    this.trustMs = trustMs;
    this.cairnHome = cairnHome ?? env.CAIRN_HOME ?? join(userHome, '.cairn');
    this.home = userHome;
    this.env = env;
    this.platform = platform;
    this.spawnImpl = spawnImpl;
    this.now = now;
    this.resolveLaunch = resolveSeam ?? ((name, options) => resolveLaunch(name, { platform, env, ...options }));
    this.openLimit = maxLive;
    this.sleepTickMs = sleepTickMs;
    this.processesOf = processesOf;
    this.titleOf = titleOf ?? ((tool, sessionId) => toolTitle(tool, sessionId, { home: userHome }));
    this.titleDelays = titleDelays;
    this.dir = join(this.cairnHome, 'workspace', 'sessions');
    // Chats started without a folder each get an empty folder of their own here: never the home folder.
    this.chatsDir = join(this.cairnHome, 'workspace', 'chats');
    // Sessions that work on a separate copy of a folder: one git worktree each, described beside it.
    this.copiesDir = join(this.cairnHome, 'workspace', 'copies');
    // What was brought from a copy into the person's folder, kept so it can be undone (landings.mjs).
    this.landingsDir = join(this.cairnHome, 'workspace', 'landings');
    this.sessions = new Map(); // id -> record
    this.closers = new Set(); // what else runs for the Workspace and stops with it (the check of a comparison)
    this.index = this.#readIndex();
    this.#closeLost();
    this.projects = new ProjectStore({ cairnHome: this.cairnHome, platform, now });
    this.creations = new CreationIndex({ cairnHome: this.cairnHome, sessions: () => this.list(), logPath: (id) => this.#logPath(id), projectOf: (row) => row.project });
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
      if (['ended', 'failed', 'stopped', 'asleep'].includes(row.status)) continue;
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
    const state = reduceEvents(events, { id: row.id, tool: row.tool, cwd: row.cwd, startedAt: row.startedAt, group: row.group ?? row.meta?.group ?? null, scratch: row.scratch ?? row.meta?.scratch ?? false,
      place: row.place ?? row.meta?.place ?? null, source: row.source ?? row.meta?.source ?? null });
    if (!events.length) Object.assign(state, { title: row.title, status: row.status ?? 'ended', endReason: 'lost' });
    return { state, events: events.slice(-MAX_MEMORY) };
  }

  // ---- this computer ----
  /** The person's own limits (Workspace > This computer), read again each time; the defaults when unreadable. */
  #prefs() {
    try { return normalizeWorkspacePrefs(parseJson(readFileSync(join(this.cairnHome, 'hub', 'settings.json'), 'utf8'))?.workspace); } catch { return normalizeWorkspacePrefs(null); }
  }
  get maxLive() { return this.openLimit ?? this.#prefs().openLimit; }

  /** A session that waits for the person and that its tool can open again as it was. */
  #canSleep(rec) {
    const { state } = rec;
    return Boolean(rec.driver?.alive) && !rec.sleeping && state.status === 'ready' && state.mode !== 'full' && !(rec.driver.queued > 0)
      && !state.agents.some((agent) => agent.id !== 'main' && agent.status === 'working') && this.#canContinue(state, rec.meta);
  }

  /** Close the tool of a session that waits, to free its memory. The next message opens it again. */
  sleep(id) {
    const rec = this.#liveDriver(id);
    if (!this.#canSleep(rec)) throw new WorkspaceError(409, 'cannot_sleep', rec.sleeping ? 'This session is already going to sleep.' : 'Only a session that waits for your message, and that its tool can open again, can be put to sleep.');
    rec.sleeping = true;
    rec.driver.stop({ asleep: true });
    return this.#summary(rec);
  }

  /** Puts to sleep what has waited longer than the person chose. Runs only while a session is open. */
  #watchSleep() {
    if (this.sleepTimer) return;
    this.sleepTimer = setInterval(() => {
      const live = [...this.sessions.values()].filter((rec) => rec.driver?.alive);
      if (!live.length) { clearInterval(this.sleepTimer); this.sleepTimer = null; return; }
      const minutes = this.#prefs().sleepAfter;
      if (!minutes) return;
      const before = this.now().getTime() - minutes * 60_000;
      for (const rec of live) if (this.#canSleep(rec) && Date.parse(rec.state.updatedAt) <= before) this.sleep(rec.state.id);
    }, this.sleepTickMs);
    this.sleepTimer.unref?.();
  }

  /** What the open sessions weigh now (machine.mjs). */
  async machine() {
    const live = [...this.sessions.values()].filter((rec) => rec.driver?.alive);
    const weights = weigh(live.length ? await this.processesOf({ platform: this.platform }) : [], live.map((rec) => rec.driver.pid));
    const { sleepAfter, openLimit } = this.#prefs();
    return {
      memory: { ...memory({ platform: this.platform }), cairn: process.memoryUsage().rss },
      limit: this.openLimit ?? openLimit, sleepAfter,
      sessions: live.map((rec) => ({ ...this.#summary(rec), bytes: weights.get(rec.driver.pid)?.bytes ?? null, programs: weights.get(rec.driver.pid)?.programs ?? null, canSleep: this.#canSleep(rec) })),
    };
  }

  // ---- approvals ----
  /** The person's rules for agents, read again each time. A file that cannot be read is an error, not "no rules". */
  rules() {
    const path = join(this.cairnHome, 'hub', 'settings.json');
    if (!existsSync(path)) return normalizeRules(null);
    let value;
    try { value = parseJson(readFileSync(path, 'utf8'))?.autonomy ?? null; } catch { throw new WorkspaceError(409, 'rules_unreadable', 'Cairn cannot read its settings file, where your rules for agents are. Repair it in Settings, then try again.'); }
    const problem = rulesProblem(value);
    if (problem) throw new WorkspaceError(409, 'rules_unreadable', `Your rules for agents cannot be read (${problem}). Save them again from the Workspace.`);
    return normalizeRules(value);
  }

  /** Rules changed on the way: stricter ones apply at once; looser ones wait until a level is chosen again. */
  #rulesFor(rec) {
    try { return strictestRules(rec.rules, this.rules()); } catch { return rec.rules; }
  }

  /** Your rules were saved: running sessions take the stricter ones now, and their tool is told too. */
  rulesChanged() {
    for (const rec of this.sessions.values()) if (rec.driver?.alive) this.#tellRules(rec);
  }

  #tellRules(rec) {
    try { rec.driver.configure({ rules: this.#rulesFor(rec) }); } catch { /* the session is ending: Cairn still judges what it is asked */ }
  }

  #levelRules(level) {
    try { return this.rules(); } catch (error) { if (level === 'auto' || level === 'full') throw error; return normalizeRules(null); }
  }

  /** Controlled and Accept edits go on without rules that cannot be read: the person is told, not left to think they hold. */
  #sayUnreadable(rec) {
    try { this.rules(); } catch (error) { this.#emitFor(rec)({ type: 'notice', level: 'warn', text: `${error.message} Until then they do not apply here; what needs an approval still comes to you.` }); }
  }

  /** Who may be asking: the agent the tool names, or every agent at work when it does not say. */
  #askers(rec, agent) {
    const { agents } = rec.state;
    const one = agent ? agents.find((a) => a.id === agent) : null;
    return (one ? [one] : agents.filter((a) => a.id === 'main' || a.status === 'working')).map((a) => a.name);
  }

  #judge(rec, request) {
    const context = { cwd: rec.state.cwd, cairnHome: this.cairnHome, seen: rec.meta.seen ?? {}, seams: { platform: this.platform } };
    const risk = assess(request, context);
    const level = rec.state.mode === 'full' && !(Date.now() < (rec.trustUntil ?? 0)) ? 'ask' : rec.state.mode ?? 'ask';
    // A tool that never says which agent asks: a rule for one agent holds for all of the session.
    const rules = SAYS_AGENT.has(rec.meta.tool) ? this.#rulesFor(rec) : rulesForAnyAgent(this.#rulesFor(rec));
    const { answer, why, rule } = decide({ level, risk, rules, agents: this.#askers(rec, request.agent) });
    return { answer, why, once: hasStrictRule(this.#rulesFor(rec)), risk: { level: risk.level, reason: risk.reason, actions: risk.actions, ...(rule === 'ask' || risk.guarded ? { held: true } : {}) } };
  }

  /** What the agent has been shown from outside its folder, kept with the session (autonomy.mjs, assess). */
  #notice(rec, event) {
    let seen = rec.meta.seen ?? {};
    if (event.type === 'tool.update' && event.status === 'completed') {
      const item = rec.state.items.find((i) => i.id === event.id);
      if (item) seen = seenAfter(seen, { kind: item.toolKind, name: item.name });
    } else if (event.type === 'permission.resolved' && event.outcome === 'allowed') {
      const item = rec.state.items.find((i) => i.id === `perm-${event.id}`);
      if (item?.risk) seen = seenAfter(seen, { kind: null, risk: item.risk });
    }
    rec.meta.seen = seen;
  }

  #armTrust(rec, until, back) {
    clearTimeout(rec.trustTimer);
    rec.trustUntil = until;
    if (!until) return;
    rec.trustBack = back;
    rec.trustTimer = setTimeout(() => this.#endTrust(rec, 'time'), Math.max(0, until - Date.now()));
    rec.trustTimer.unref?.();
  }

  #endTrust(rec, by) {
    if (rec.state.mode !== 'full' || !rec.driver?.alive) return;
    const level = rec.trustBack ?? 'ask';
    this.#armTrust(rec, null);
    rec.driver.configure({ level, by });
  }

  // ---- reading ----
  folders(path) { return listFolders(path, { home: this.home, cairnHome: this.cairnHome, platform: this.platform }); }

  list() {
    const live = new Map([...this.sessions.values()].map((rec) => [rec.state.id, this.#row(rec)]));
    const rows = this.index.map((row) => live.get(row.id) ?? { ...row, meta: undefined, live: false });
    for (const [id, summary] of live) if (!rows.some((row) => row.id === id)) rows.unshift(summary);
    return rows.map(({ meta, ...row }) => { const folder = projectFolder(row); return { ...row, project: folder ? projectId(folder, this.platform) : null }; });
  }

  /** A row of the list: the summary and, while the session runs, its open questions, its step and its plan. Never stored. */
  #row(rec) {
    const summary = this.#summary(rec);
    if (!summary.live) return summary;
    return { ...summary, asks: openAsks(rec.state), doing: doingNow(rec.state), plan: rec.state.plan.map((part) => part.status) };
  }

  // ---- projects (projects.mjs) ----
  listProjects(rows = this.list()) { return this.projects.list(rows); }

  #projectChange({ name, color } = {}) {
    if (name !== undefined && name !== null && !cleanName(name)) throw new WorkspaceError(400, 'invalid_name', 'Write a name for the project.');
    if (color !== undefined && color !== null && !PROJECT_COLORS.includes(color)) throw new WorkspaceError(400, 'invalid_color', `color must be one of ${PROJECT_COLORS.join(', ')}.`);
    return { ...(name !== undefined ? { name } : {}), ...(color !== undefined ? { color } : {}) };
  }

  #project(id) {
    const project = PROJECT_ID.test(String(id)) ? this.listProjects().find((row) => row.id === id) : null;
    if (!project) throw new WorkspaceError(404, 'unknown_project', 'No such project.');
    return project;
  }

  /** Add a folder as a project before any session works in it. Same rules as a session's folder. */
  addProject({ folder, name, color } = {}) {
    const change = this.#projectChange({ name, color });
    const id = this.projects.save(checkFolder(folder, { home: this.home, cairnHome: this.cairnHome }), change);
    return this.#project(id);
  }

  editProject(id, body = {}) {
    const change = this.#projectChange(body);
    if (!Object.keys(change).length) throw new WorkspaceError(400, 'nothing_to_change', 'Send name or color.');
    this.projects.save(this.#project(id).folder, change);
    return this.#project(id);
  }

  /** Take a project without sessions off the list, or forget the name and colour of one that has some. */
  removeProject(id) {
    const project = this.#project(id);
    this.projects.forget(id);
    return { id, removed: project.sessions === 0 };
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

  /**
   * What a turn of the session claims, set against what the session shows (hub/ui/lib/proof.mjs): the last finished
   * turn unless `turn` names another. Read only: nothing is run and nothing is written.
   */
  proof(id, { turn = null } = {}) {
    const { state } = this.#record(id);
    if (turn !== null && (!Number.isInteger(turn) || turn < 1 || turn > state.turn)) throw new WorkspaceError(400, 'invalid_turn', `turn must be a whole number from 1 to ${Math.max(1, state.turn)} for this session.`);
    return sessionProof(state, { turn });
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
      this.#notice(rec, full);
      if (full.type === 'session.ended') { clearTimeout(rec.trustTimer); rec.sleeping = false; }
      this.#journal(rec, full);
      rec.events.push(full);
      if (rec.events.length > MAX_MEMORY) { rec.events.splice(0, rec.events.length - MAX_MEMORY); rec.firstSeq = rec.events[0].seq; }
      if (!PERSISTED_SKIP.has(full.type) && rec.logBytes < MAX_LOG_BYTES) {
        const line = `${JSON.stringify(full)}\n`;
        rec.logBytes += line.length;
        try { appendFileSync(this.#logPath(rec.state.id), line); } catch { /* disk full or read-only: live view still works */ }
      }
      if (full.type === 'turn.ended' || full.type === 'session.ended') this.#probeTitle(rec);
      if (full.type === 'session.options') { try { rememberToolOptions(this.cairnHome, rec.state.tool, rec.state.options); } catch { /* best effort */ } }
      if (['session.started', 'session.info', 'session.settings', 'session.options', 'turn.started', 'turn.ended', 'session.ended', 'permission.request'].includes(full.type)) {
        try { this.#upsertIndex(sessionSummary(rec.state), { ...rec.meta, toolSessionId: rec.state.toolSessionId ?? rec.meta.toolSessionId ?? null }); } catch { /* best effort */ }
      }
      this.#settleHandover(rec, full);
      for (const wake of [...rec.waiters]) wake();
    };
  }

  /**
   * A conversation carried on in another tool: once that tool really answers, the earlier session is linked to it
   * and its process stopped. When the new tool fails first (not signed in), the earlier one is still there.
   */
  #settleHandover(rec, event) {
    if (!rec.takesOver || !['message', 'message.delta', 'tool.call'].includes(event.type)) return;
    const from = rec.takesOver;
    rec.takesOver = null;
    try {
      const old = this.#record(from);
      old.logBytes ??= 0;
      this.#emitFor(old)({ type: 'session.linked', to: rec.state.id, tool: rec.state.tool });
      this.#upsertIndex(sessionSummary(old.state), old.meta);
      old.driver?.stop();
    } catch { /* the earlier session was deleted meanwhile */ }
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

  /**
   * Change approvals (every tool) or one of the tool's own options (model, effort, speed, mode) while a session
   * runs. `model` is the short form of `option: { id: <the model option>, value }`.
   */
  configure(id, { level = null, model = null, option = null, confirm = false } = {}) {
    const rec = this.#liveDriver(id);
    if (level !== null && !PERMISSION_LEVELS.includes(level)) throw new WorkspaceError(400, 'invalid_level', `Permission level must be one of ${PERMISSION_LEVELS.join(', ')}.`);
    const tool = toolById(rec.state.tool);
    if (model !== null && option === null) {
      const modelOption = rec.state.options.find((o) => o.category === 'model');
      if (!modelOption) throw new WorkspaceError(409, 'model_fixed', `${tool?.name ?? 'This tool'} did not offer a choice of model in this session.`);
      option = { id: modelOption.id, value: model };
    }
    if (option !== null) {
      if (!option || typeof option !== 'object' || !OPTION_ID.test(String(option.id ?? '')) || !validOptionValue(option.value)) throw new WorkspaceError(400, 'invalid_option', 'Send option as { id, value }, with a value the tool offers.');
      const known = rec.state.options.find((o) => o.id === option.id);
      if (!known) throw new WorkspaceError(409, 'unknown_option', `${tool?.name ?? 'This tool'} does not offer "${option.id}" in this session.`);
      if (!known.live) throw new WorkspaceError(409, 'option_fixed', `${known.name} is set when the session starts. Start a new session to change it.`);
      if (!known.choices.some((choice) => choice.value === option.value)) throw new WorkspaceError(400, 'invalid_option', `"${option.value}" is not one of the choices for ${known.name.toLowerCase()}.`);
    }
    if (level === null && option === null) throw new WorkspaceError(400, 'nothing_to_change', 'Send level, model or option.');
    if (level === 'full') this.#confirmed(confirm);
    const rules = level ? this.#levelRules(level) : null;
    const until = level === 'full' ? Date.now() + this.trustMs : null;
    const back = rec.state.mode === 'full' ? rec.trustBack : rec.state.mode;
    try { rec.driver.configure({ ...(level ? { level, until: until && new Date(until).toISOString() } : {}), ...(option ? { option: { id: option.id, value: option.value } } : {}) }); } catch (error) { throw new WorkspaceError(409, 'not_changed', error.message); }
    if (level) { rec.rules = rules; this.#tellRules(rec); this.#armTrust(rec, until, back); if (level !== 'full') rec.meta.level = level; }
    if (option) rec.meta.choices = { ...(rec.meta.choices ?? {}), [option.id]: option.value };
    return this.#summary(rec);
  }

  /** What starting would do: tool, folder, command line, permission level. Throws when it cannot start. */
  plan({ tool: toolId, cwd, text, agent = null, level = 'ask', model = null, maxBudgetUsd = null, options: asked = null, scratch = null, place = 'folder', copy = null } = {}) {
    const tool = toolById(toolId);
    if (!tool) throw new WorkspaceError(400, 'unknown_tool', `Unknown tool ${toolId}.`);
    if (!PERMISSION_LEVELS.includes(level)) throw new WorkspaceError(400, 'invalid_level', `Permission level must be one of ${PERMISSION_LEVELS.join(', ')}.`);
    if (text !== undefined && text !== null && (typeof text !== 'string' || text.length > MAX_TEXT_IN)) throw new WorkspaceError(400, 'invalid_text', `The message must be text of at most ${MAX_TEXT_IN} characters.`);
    if (agent !== null && !validAgent(agent)) throw new WorkspaceError(400, 'invalid_agent', 'Agent names start with a letter or digit and use letters, digits, ":", ".", "_" and "-".');
    if (model !== null && !validModel(model)) throw new WorkspaceError(400, 'invalid_model', 'Model names start with a letter or digit and use letters, digits and ". : / @ - _ [ ]".');
    if (maxBudgetUsd !== null && (!Number.isFinite(maxBudgetUsd) || maxBudgetUsd <= 0 || maxBudgetUsd > 1000)) throw new WorkspaceError(400, 'invalid_budget', 'The spending cap must be a number of dollars from 0.01 to 1000.');
    const choices = checkChoices(asked);
    // No folder: a chat. It runs in an empty folder Cairn makes for it (`scratch` names one that exists already).
    const isChat = scratch !== null || cwd === undefined || cwd === null || (typeof cwd === 'string' && !cwd.trim());
    const source = isChat ? null : checkFolder(cwd, { home: this.home, cairnHome: this.cairnHome });
    const where = this.#place({ place, copy, source, isChat, scratch });
    const folder = isChat ? (scratch ?? null) : (where.copy?.cwd ?? source);
    let launch = { ok: false, reason: 'not-found' };
    for (const name of tool.commands) { launch = this.resolveLaunch(name, { skip: tool.skip ?? null }); if (launch.ok) break; }
    if (!launch.ok) throw new WorkspaceError(409, 'tool_not_found', launch.reason === 'shim-unreadable' ? `${tool.name} is installed through a launcher Cairn cannot read (${launch.path}).` : `${tool.name} was not found on this computer. ${tool.install}`);
    const options = { level, agent, model, maxBudgetUsd, choices };
    const args = tool.protocol === 'claude-stream' ? null : tool.args;
    const preview = tool.protocol === 'claude-stream'
      ? createClaudeDriver({ launch, cwd: folder, options: { ...options, rules: this.#levelRules(level) }, emit: () => {} }).command
      : displayCommand(tool.commands[0], args);
    const warnings = [];
    if (tool.protocol === 'claude-stream' && !isChat) warnings.push("Claude Code runs this folder's own hooks and MCP servers (.claude/settings.json, .mcp.json) without asking, as in any `claude -p` run. Start sessions only in folders you trust.");
    if (tool.note) warnings.push(tool.note);
    if (level === 'edits') warnings.push('File edits inside this folder are accepted without asking; commands and everything else still ask you.');
    if (level === 'auto') warnings.push("Edits in this folder and everyday commands (tests, builds, checks, local git) go ahead without asking; the rest asks you. Tests and builds run the project's own code with your rights on this computer.");
    if (level === 'full') warnings.push(`For ${FULL_TRUST_MINUTES} minutes the agents do everything without asking, except what your rules hold back: they can delete, install and send. Use it on work you can afford to lose.`);
    if (level === 'plan') warnings.push('The agent can read and plan; edits and commands are refused.');
    warnings.push(...where.notes);
    return { tool, launch, folder, chat: isChat, options, command: preview, warnings, place: where.place, source: where.place === 'copy' ? source : null, copy: where.copy };
  }

  /**
   * Where the session works. 'folder': the person's folder itself. 'copy': a separate copy of it (a git
   * worktree), new unless `copy` names one a linked session already works on. Anything else is refused: a
   * place Cairn cannot really provide is never accepted, whatever the screen sent.
   */
  #place({ place, copy, source, isChat, scratch }) {
    if (scratch !== null) return { place: 'folder', copy: null, notes: [] }; // a session reopened where it already lives
    const known = workPlaces({ platform: this.platform }).find((p) => p.id === (place ?? 'folder'));
    if (!known) throw new WorkspaceError(400, 'invalid_place', 'Choose where the session works: folder or copy.');
    if (!known.available) throw new WorkspaceError(409, 'place_unavailable', `${known.label}: ${known.hint}`);
    if (known.id === 'folder') {
      if (copy !== null) throw new WorkspaceError(400, 'invalid_place', 'copy goes with place "copy".');
      return { place: 'folder', copy: null, notes: [] };
    }
    if (isChat) throw new WorkspaceError(400, 'copy_needs_folder', 'A separate copy is a copy of a project folder: pick the folder first.');
    if (copy !== null) {
      const meta = COPY_ID.test(String(copy)) ? getCopy(this.copiesDir, copy) : null;
      if (!meta || !existsSync(meta.path)) throw new WorkspaceError(409, 'copy_gone', 'That separate copy is no longer on this computer.');
      if ((realPathOf(meta.source) ?? meta.source) !== (realPathOf(source) ?? source)) throw new WorkspaceError(409, 'copy_mismatch', 'That copy was made from another folder.');
      return { place: 'copy', copy: { id: meta.id, cwd: meta.cwd, existing: true }, notes: [`Works on the separate copy already made for this work.`] };
    }
    const inspected = inspectSource(source);
    if (!inspected.ok) throw new WorkspaceError(409, inspected.code, inspected.why);
    return { place: 'copy', copy: { id: null, cwd: null, existing: false, uncommitted: inspected.uncommitted, from: inspected.branch }, notes: copyNotes(inspected) };
  }

  /** The empty folder of a chat started without one. Made by Cairn, inside its own state, named by the session. */
  #chatFolder(id) {
    const dir = join(this.chatsDir, id);
    mkdirSync(dir, { recursive: true });
    return realPathOf(dir) ?? dir;
  }

  /** `carry` comes from switchTool only, never from a request: { from, tool, title, brief, scratch, scratchOf }. */
  start(body = {}, carry = null) {
    const live = [...this.sessions.values()].filter((rec) => rec.driver?.alive && rec.state.id !== carry?.from).length;
    if (live >= this.maxLive) throw new WorkspaceError(429, 'too_many_sessions', `${live} sessions are open, the most you allow at once. Stop one, or put one to sleep under This computer.`);
    const planned = this.plan({ ...body, scratch: carry?.scratch ?? null });
    const { tool, launch, chat, options } = planned;
    const id = `ws-${this.now().getTime().toString(36)}-${randomBytes(3).toString('hex')}`;
    const startedAt = this.now().toISOString();
    const group = typeof body.group === 'string' && /^cmp-[a-z0-9-]{4,40}$/.test(body.group) ? body.group : null;
    mkdirSync(this.dir, { recursive: true });
    if (options.level === 'full') this.#confirmed(body.confirm);
    // A separate copy is made now, before the tool starts; when that fails nothing was started or changed.
    let copyId = null;
    if (planned.place === 'copy') {
      try {
        const meta = planned.copy.existing ? linkSession(this.copiesDir, planned.copy.id, id) : createCopy({ copiesDir: this.copiesDir, id, folder: planned.source, now: this.now });
        copyId = meta.id; planned.folder = meta.cwd;
      } catch (error) { throw error instanceof CopyError ? new WorkspaceError(error.status, error.code, error.message) : error; }
    }
    const folder = chat && !carry?.scratch ? this.#chatFolder(id) : planned.folder;
    const place = planned.place === 'copy' ? 'copy' : null;
    const state = emptySession({ id, tool: tool.id, cwd: folder, startedAt, agentName: options.agent, mode: options.level, model: options.model, group, scratch: chat, place, source: planned.source });
    const rec = { state, events: [], meta: { tool: tool.id, cwd: folder, agent: options.agent, level: options.level === 'full' ? 'ask' : options.level, seen: carry?.seen ?? {}, model: options.model, maxBudgetUsd: options.maxBudgetUsd, group, scratch: chat, ...(carry?.scratchOf ? { scratchOf: carry.scratchOf } : {}), choices: options.choices, ...(place ? { place, source: planned.source, copy: copyId } : {}) }, driver: null, waiters: new Set(), firstSeq: 1, logBytes: 0 };
    rec.rules = this.#levelRules(options.level);
    if (options.level === 'full') { this.#armTrust(rec, Date.now() + this.trustMs, 'ask'); options.until = new Date(rec.trustUntil).toISOString(); }
    this.sessions.set(id, rec);
    rec.driver = this.#driver(tool, launch, folder, options, rec);
    if (carry) { rec.takesOver = carry.from; this.#emitFor(rec)({ type: 'session.linked', from: carry.from, tool: carry.tool, title: carry.title, brief: carry.brief, ...(carry.fresh ? { fresh: true } : {}) }); }
    rec.driver.start();
    this.#watchSleep();
    this.#sayUnreadable(rec);
    if (typeof body.text === 'string' && body.text.trim()) rec.driver.prompt(body.text, { brief: carry?.brief ?? null });
    return this.#summary(rec);
  }

  /** The parts of this conversation held in other tools before this session, oldest first. */
  #earlierParts(state) {
    const parts = [];
    for (let link = state.from; link?.id && parts.length < 10 && !parts.some((part) => part.state.id === link.id); link = parts[0].state.from) {
      try { const earlier = this.#record(link.id).state; parts.unshift({ state: earlier, from: toolById(earlier.tool)?.name ?? earlier.tool }); } catch { break; /* deleted since */ }
    }
    return parts;
  }

  /**
   * Carry a conversation on in another tool: a new session in the same folder, told what was said so far
   * (handover.mjs), with the person's next message. Same approvals.
   * `fresh`: the same tool and agent with an empty context, when the conversation has grown too long to be worth
   * sending again. It keeps the model and settings chosen here; `option` changes one of those the tool offered.
   * `pass`: what the next one is told, 'all' that was said or the person's 'requests' only (handover.mjs).
   */
  switchTool(id, { tool: toolId, text, agent, preview = false, fresh = false, option = null, pass = 'all' } = {}) {
    const rec = this.#record(id);
    const { state } = rec;
    const tool = toolById(fresh ? toolId ?? state.tool : toolId);
    if (!tool) throw new WorkspaceError(400, 'unknown_tool', `Unknown tool ${String(toolId).slice(0, 40)}.`);
    if (!preview && (typeof text !== 'string' || !text.trim() || text.length > MAX_TEXT_IN)) throw new WorkspaceError(400, 'invalid_text', `Write a message of at most ${MAX_TEXT_IN} characters.`);
    if (fresh && tool.id !== state.tool) throw new WorkspaceError(400, 'not_fresh', 'A fresh start stays in the same tool. To change tools, leave fresh out.');
    if (!PASSES.includes(pass)) throw new WorkspaceError(400, 'invalid_pass', 'pass is "all" or "requests".');
    if (option !== null && !fresh) throw new WorkspaceError(400, 'invalid_option', 'option goes with fresh: true.');
    const choices = fresh ? this.#freshChoices(rec, option) : null;
    const as = agent !== undefined ? agent : fresh ? (state.agentActive === false ? null : state.agentName ?? null) : defaultAgent(tool, { home: this.home });
    if (!fresh && tool.id === state.tool && as === state.agentName && state.agentActive !== false) throw new WorkspaceError(400, 'same_tool', `This conversation is already in ${tool.name}, with the same agent.`);
    if (state.turnOpen) throw new WorkspaceError(409, 'working', `${toolById(state.tool)?.name ?? 'The agent'} is still working: let it finish or stop it, then ${fresh ? 'start fresh' : 'switch'}.`);
    const from = toolById(state.tool)?.name ?? state.tool;
    const isChat = Boolean(state.scratch || rec.meta.scratch);
    const owner = rec.meta.scratchOf ?? state.id;
    const brief = handover(state, { from, before: this.#earlierParts(state), fresh, pass });
    // A conversation on a separate copy goes on in the other tool on the same copy, never in the person's folder.
    const onCopy = this.#isCopySession(rec);
    const where = onCopy ? { cwd: rec.meta.source ?? state.source, place: 'copy', copy: rec.meta.copy ?? state.id } : { cwd: state.cwd, place: 'folder', copy: null };
    if (preview) {
      this.plan({ tool: tool.id, cwd: isChat ? null : where.cwd, agent: as, place: where.place, copy: where.copy }); // is the tool there, is the folder (or the copy) still fine
      return { preview: true, tool: tool.id, name: tool.name, agent: as, brief: brief?.text ?? null, passed: brief ? { messages: brief.messages, left: brief.left, cut: brief.cut, files: brief.files, plan: brief.plan, answers: brief.answers, check: brief.check } : null };
    }
    return this.start({
      tool: tool.id, cwd: isChat ? null : where.cwd, text, level: state.mode === 'full' ? 'ask' : state.mode ?? 'ask',
      agent: as, place: where.place, copy: where.copy,
      ...(fresh ? { model: choices.model, options: choices.options, maxBudgetUsd: rec.meta.maxBudgetUsd ?? null } : {}),
    }, { from: state.id, fresh, tool: state.tool, title: state.toolTitle ?? state.title, seen: rec.meta.seen ?? {}, brief: brief?.text ?? null, ...(isChat ? { scratch: this.#chatFolder(owner), scratchOf: owner } : {}) });
  }

  /** The model and settings a fresh start keeps, with the one the person changes. Only what this session's tool offered. */
  #freshChoices(rec, option) {
    const kept = { ...(rec.meta.choices ?? {}) };
    let model = rec.meta.model ?? null;
    if (option !== null) {
      const known = rec.state.options.find((o) => o.id === option?.id);
      if (!known || !known.choices.some((choice) => choice.value === option.value)) throw new WorkspaceError(400, 'invalid_option', 'Send option as { id, value }, with a value this session\'s tool offers.');
      kept[known.id] = option.value;
      if (known.category === 'model') model = null; // a model typed by hand at the start would win over the choice
    }
    return { model, options: Object.keys(kept).length ? kept : null };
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
    const common = { launch, cwd, options: { ...options, turn: rec.state.turn, rules: rec.rules, judge: (request) => this.#judge(rec, request) }, emit, env: this.env, ...(this.spawnImpl ? { spawnImpl: this.spawnImpl } : {}) };
    return tool.protocol === 'claude-stream'
      ? createClaudeDriver(common)
      : createAcpDriver({ ...common, home: this.home, tool: { ...tool, commandName: tool.commands[0] } });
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
    if (live >= this.maxLive) throw new WorkspaceError(429, 'too_many_sessions', `${live} sessions are open, the most you allow at once. Stop one, or put one to sleep under This computer.`);
    const isChat = Boolean(rec.state.scratch || rec.meta.scratch);
    // A session on a separate copy reopens on that copy, never in the person's folder.
    const onCopy = this.#copyOf(rec);
    if (this.#isCopySession(rec) && (!onCopy || !existsSync(onCopy.cwd))) throw new WorkspaceError(409, 'copy_gone', 'The separate copy this session worked on was removed. Start a new session to go on.');
    const { launch, folder, options } = this.plan({ tool: tool.id, cwd: isChat || onCopy ? null : rec.state.cwd, scratch: isChat ? this.#chatFolder(rec.meta.scratchOf ?? rec.state.id) : onCopy ? onCopy.cwd : null,
      agent: rec.meta.agent ?? null, level: [rec.meta.level, rec.state.mode].find((level) => level && level !== 'full') ?? 'ask', model: rec.meta.model ?? null, maxBudgetUsd: rec.meta.maxBudgetUsd ?? null, options: rec.meta.choices ?? null });
    rec.logBytes = rec.logBytes ?? 0;
    rec.rules = this.#levelRules(options.level);
    rec.driver = this.#driver(tool, launch, folder, { ...options, resume: toolSessionId }, rec);
    rec.driver.start();
    this.#watchSleep();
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
    const known = this.#record(id);
    // Asleep, or falling asleep: the message opens the session again instead of reaching a tool that is closing.
    if (known.sleeping || (!known.driver?.alive && known.state.asleep)) return this.#wake(known, text);
    const rec = this.#liveDriver(id);
    const { queued } = rec.driver.prompt(text);
    return { ...this.#summary(rec), queued };
  }

  async #wake(rec, text) {
    const until = Date.now() + 8000;
    while (rec.driver?.alive && Date.now() < until) await new Promise((done) => { setTimeout(done, 50); });
    if (rec.driver?.alive && !rec.sleeping) return this.prompt(rec.state.id, text); // another message woke it first
    return { ...this.continue(rec.state.id, { text }), queued: 0, woken: true };
  }

  /** Full trust is never turned on by a stray click or an old request: the person confirms it each time. */
  #confirmed(confirm) {
    if (confirm !== true) throw new WorkspaceError(400, 'confirm_full_trust', `Full trust lets the agents do everything without asking for ${FULL_TRUST_MINUTES} minutes. Send confirm: true once the person has agreed.`);
  }

  answer(id, requestId, optionId, as = {}) {
    const rec = this.#liveDriver(id);
    try { rec.driver.answer(String(requestId), String(optionId), as); } catch (error) { throw new WorkspaceError(409, 'not_open', error.message); }
    return this.#summary(rec);
  }

  interrupt(id) {
    const rec = this.#liveDriver(id);
    rec.driver.interrupt();
    this.#endTrust(rec, 'you');
    return this.#summary(rec);
  }

  stop(id) {
    const rec = this.#record(id);
    rec.driver?.stop();
    return this.#summary(rec);
  }

  /** Delete an ended session's history from this computer. */
  forget(id, { discard = false } = {}) {
    const rec = this.#record(id);
    if (rec.driver?.alive) throw new WorkspaceError(409, 'running', 'Stop the session before deleting its history.');
    // Its separate copy goes with it, unless another session still works there. Refused, with nothing
    // deleted, while the copy holds work that was not brought back and the person did not say to drop it.
    const copy = this.#copyOf(rec);
    if (copy) {
      const others = (copy.sessions ?? []).filter((other) => other !== id && this.index.some((row) => row.id === other));
      if (others.length) linkSession(this.copiesDir, copy.id, id, false);
      else this.#copyCall(() => removeCopy({ copiesDir: this.copiesDir, id: copy.id, discard: discard === true }));
    }
    this.sessions.delete(id);
    this.index = this.index.filter((row) => row.id !== id);
    rmSync(this.#logPath(id), { force: true });
    this.creations.forget(id);
    // A chat's own folder goes too when the agent left nothing in it; files it wrote stay where they are.
    let kept = null;
    if (rec.state.scratch && /^ws-[a-z0-9-]+$/.test(id)) { try { rmdirSync(join(this.chatsDir, id)); } catch (error) { if (error.code !== 'ENOENT') kept = join(this.chatsDir, id); } }
    if (kept) { this.#writeIndex(); return { id, forgotten: true, kept }; }
    this.#writeIndex();
    return { id, forgotten: true };
  }

  // ---- separate copies ----
  #isCopySession(rec) { return (rec.meta?.place ?? rec.state.place) === 'copy'; }
  #copyOf(rec) {
    if (!this.#isCopySession(rec)) return null;
    const copyId = rec.meta?.copy ?? rec.state.id;
    return COPY_ID.test(String(copyId)) ? getCopy(this.copiesDir, copyId) : null;
  }
  #copyCall(run) {
    try { return run(); } catch (error) {
      if (error instanceof CopyError) throw Object.assign(new WorkspaceError(error.status, error.code, error.message), { unrecovered: error.unrecovered, ignored: error.ignored, care: error.care });
      throw error;
    }
  }
  #sessionCopy(id) {
    // A copy outlives its session's history: it is then reached by its own id, so its work can still come back.
    if (!this.sessions.has(id) && !this.index.some((row) => row.id === id)) {
      const orphan = COPY_ID.test(String(id)) ? getCopy(this.copiesDir, id) : null;
      if (orphan) return { rec: null, copy: orphan };
    }
    const rec = this.#record(id);
    const copy = this.#copyOf(rec);
    if (!copy) throw new WorkspaceError(404, 'no_copy', this.#isCopySession(rec) ? 'The separate copy of this session was removed.' : 'This session works in its folder, not on a separate copy.');
    return { rec, copy };
  }
  /** Sessions of a copy that are running now: nothing is brought back or removed under a working agent. */
  #busyOn(copy) {
    return (copy.sessions ?? []).some((sessionId) => { const rec = this.sessions.get(sessionId); return Boolean(rec?.driver?.alive && rec.state.turnOpen); });
  }

  /** The places a session can work in on this computer, with what each really does. */
  places() { return workPlaces({ platform: this.platform }); }

  /** What a session's separate copy holds: files changed, and how many were not brought back yet. */
  copy(id) {
    const { copy } = this.#sessionCopy(id);
    return { ...copyStatus(copy), busy: this.#busyOn(copy), landing: landingView(lastLandingOf(this.landingsDir, copy.id)) };
  }

  /**
   * What the person reads before bringing work back: every waiting file with its lines added and removed, or
   * with `path` that file's change as lines (against what is already in the folder). `tree` names the exact
   * state read; given back to bringBack as `seen`, nothing else can land.
   */
  copyReview(id, { path = null } = {}) {
    const { copy } = this.#sessionCopy(id);
    const { status, from } = this.#copyCall(() => ({ status: copyStatus(copy), from: copy.brought?.tree ?? treeOf(copy, copy.base) }));
    if (!status.exists) throw new WorkspaceError(409, 'copy_gone', 'The separate copy is no longer on this computer.');
    if (!status.known) throw new WorkspaceError(409, 'copy_unreadable', `Cairn could not read the copy (${status.why}).`);
    const busy = this.#busyOn(copy);
    if (path === null) {
      const sizes = lineCounts(copy, from, status.tree);
      // `version` tells two states of a file apart, so a choice made on one is not kept for another.
      const versions = new Map(changedFiles(copy, from, status.tree, { objects: true }).map((file) => [file.path, `${file.mode}-${file.oid}`]));
      return { tree: status.tree, busy, files: status.files.map((file) => ({ ...file, ...(sizes.get(file.path) ?? { add: 0, del: 0 }), version: versions.get(file.path) })), more: status.more, path: status.path };
    }
    const file = changedFiles(copy, from, status.tree, { objects: true }).find((row) => row.path === path);
    if (!file) throw new WorkspaceError(404, 'not_on_copy', 'That file is not among the changes waiting on this copy any more.');
    const { mode, oid, ...shown } = file;
    return { tree: status.tree, busy, file: { ...shown, version: `${mode}-${oid}`, ...diffLines(copy, from, status.tree, path) } };
  }

  /**
   * Apply the copy's work, or the files in `paths`, to the person's folder (all or nothing). Never while the agent is mid-turn, and
   * only with `confirm` when the work holds files that steer a tool or links (409 copy_needs_look names them).
   */
  bringBack(id, { paths = null, seen = null, confirm = false } = {}) {
    const { copy } = this.#sessionCopy(id);
    if (this.#busyOn(copy)) throw new WorkspaceError(409, 'copy_busy', 'The agent is still working on the copy. Wait for it to finish its turn, or stop it, then bring the work back.');
    const result = this.#copyCall(() => bringBack({ copiesDir: this.copiesDir, landingsDir: this.landingsDir, id: copy.id, paths, seen, confirm: confirm === true, now: this.now }));
    return { brought: result.brought, files: result.files, landing: result.landing, undoWhy: result.undoWhy, copy: { ...result.status, busy: false, landing: result.landing } };
  }

  /** Bring some files, from one or more copies, in one go (landings.mjs). `parts`: [{ session, paths }]. */
  bringParts(parts, { confirm = false } = {}) {
    const from = parts.map(({ session, paths = null }) => ({ copy: this.#sessionCopy(session).copy, paths }));
    if (from.some(({ copy }) => this.#busyOn(copy))) throw new WorkspaceError(409, 'copy_busy', 'An agent is still working on one of these copies. Wait for it to finish its turn, or stop it.');
    const { statuses, ...result } = this.#copyCall(() => land({ copiesDir: this.copiesDir, landingsDir: this.landingsDir, parts: from.map(({ copy, paths }) => ({ id: copy.id, paths })), confirm: confirm === true, now: this.now }));
    return result;
  }

  /** The last thing brought from a session's copy, also when the copy or the history is gone. */
  landingOf(id) { return COPY_ID.test(String(id)) ? landingView(lastLandingOf(this.landingsDir, this.sessions.get(id)?.meta?.copy ?? this.index.find((row) => row.id === id)?.meta?.copy ?? id)) : null; }

  /** Take what was brought out of the person's folder again, or put it back. Only those changes, all or nothing. */
  undoLanding(id) { return this.#copyCall(() => undoLanding({ copiesDir: this.copiesDir, landingsDir: this.landingsDir, id, now: this.now })); }
  putBackLanding(id) { return this.#copyCall(() => putBackLanding({ copiesDir: this.copiesDir, landingsDir: this.landingsDir, id })); }

  /**
   * Remove a session's copy and keep its history. Refused while a session runs on it, and while it holds work
   * that was not brought back unless `discard` is true (the person's explicit choice).
   */
  removeCopy(id, { discard = false } = {}) {
    const { copy } = this.#sessionCopy(id);
    const running = (copy.sessions ?? []).some((sessionId) => this.sessions.get(sessionId)?.driver?.alive);
    if (running) throw new WorkspaceError(409, 'running', 'Stop the session before removing its copy.');
    return this.#copyCall(() => removeCopy({ copiesDir: this.copiesDir, id: copy.id, discard: discard === true }));
  }

  /** Every copy on this computer, including those whose session history is gone. */
  copies() { return listCopies(this.copiesDir); }

  /** Remove copies that hold nothing to lose and belong to no session that still exists. */
  tidyCopies() {
    return tidyCopies(this.copiesDir, { isOpen: (sessionId) => this.index.some((row) => row.id === sessionId) || this.sessions.has(sessionId) });
  }

  stopAll() {
    for (const stop of this.closers) { try { stop(); } catch { /* keep stopping the others */ } }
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
