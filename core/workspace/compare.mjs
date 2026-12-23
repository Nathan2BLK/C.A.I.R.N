// The same request given to two to four tools or models, each on a separate copy of the folder that starts from
// the same commit, so the results can be looked at side by side and the person keeps one, or pieces of several.
//
// Built on what exists: each run is an ordinary Workspace session (manager.mjs) on an ordinary copy
// (copies.mjs), and keeping is an ordinary landing (landings.mjs), so approvals, rules, "never delete unrecovered
// work" and Undo hold here without being written twice. What is added is one small file per comparison in
// <Cairn home>/workspace/comparisons: the task, the runs, the check the person ran, and what they chose.
//
// Not a referee: nothing here ranks the results. The person's choices are counted per kind of task and only
// read as a habit once chance is an unlikely explanation (pastChoices in hub/ui/lib/model-ws-compare.mjs).
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { writeFileAtomic } from '../fs/atomic.mjs';
import { parseJson } from '../fs/json.mjs';
import { git } from '../security/git.mjs';
import { redactSecrets } from '../security/secrets.mjs';
import { COMPARISON_ID, contender, fileRows, guessKind, MAX_RUNS, pastChoices, TASK_KINDS, workingTime } from '../../hub/ui/lib/model-ws-compare.mjs';
import { changedFiles, copyStatus, createCopy, getCopy, inspectSource, removeCopy, treeOf } from './copies.mjs';
import { landingView, readLanding } from './landings.mjs';
import { CHECK_MINUTES, CheckError, parseCommand, runCheck } from './check-run.mjs';
import { WorkspaceError } from './manager.mjs';
import { toolById } from './tools.mjs';

export { COMPARISON_ID };
export const KEEP_COMPARISONS = 200;
export const COMPARE_LEVELS = Object.freeze(['ask', 'edits', 'auto', 'plan']);
const KEYS = ['a', 'b', 'c', 'd'];
const MAX_ROWS = 400;
const MAX_DIFF_LINES = 1500;
const MAX_ANSWER = 40_000;
// Reading a copy takes several git commands: not while its tool works, and then only when something happened.
const LOOK_AGAIN_MS = 60_000;

const instances = new WeakMap();
/** The comparisons of one manager: one instance each, so a running check is known to every caller. */
export function comparisonsOf(manager) {
  if (!instances.has(manager)) {
    const all = new Comparisons({ manager });
    instances.set(manager, all);
    manager.closers.add(() => all.close());
  }
  return instances.get(manager);
}

export class Comparisons {
  constructor({ manager, checkSeams = {} }) {
    this.manager = manager;
    this.dir = join(manager.cairnHome, 'workspace', 'comparisons');
    this.checkSeams = checkSeams;
    this.running = new Map(); // comparison id -> the check that runs now
    this.looks = new Map(); // copy id -> { key, at, look }
  }

  // ---- storage ----
  #path(id) { return join(this.dir, `${id}.json`); }
  #read(id) {
    if (!COMPARISON_ID.test(String(id))) return null;
    try {
      const value = parseJson(readFileSync(this.#path(id), 'utf8'));
      return value && value.id === id && Array.isArray(value.runs) ? value : null;
    } catch { return null; }
  }
  #save(record) { writeFileAtomic(this.#path(record.id), `${JSON.stringify(record, null, 1)}\n`, { mode: 0o600 }); }
  #record(id) {
    const record = this.#read(id);
    if (!record) throw new WorkspaceError(404, 'unknown_comparison', 'Cairn does not keep that comparison (any more).');
    return record;
  }
  #records() {
    let names = [];
    try { names = readdirSync(this.dir).filter((name) => name.endsWith('.json')); } catch { return []; }
    return names.map((name) => this.#read(name.slice(0, -5))).filter(Boolean).sort((a, b) => String(b.at).localeCompare(String(a.at)));
  }
  /** The oldest ones that were decided go first; one that still waits for a choice, or still has a copy, stays. */
  #prune() {
    const records = this.#records();
    for (const record of records.slice(KEEP_COMPARISONS)) {
      if (record.decision && !record.runs.some((run) => run.copy && getCopy(this.manager.copiesDir, run.copy))) rmSync(this.#path(record.id), { force: true });
    }
  }

  // ---- starting ----
  /** What starting would do, for every run. Throws when one of them cannot start: all or nothing. */
  plan(body = {}) {
    const { runs, text = null } = body;
    const level = body.level ?? 'ask';
    if (!Array.isArray(runs) || runs.length < 2 || runs.length > MAX_RUNS) throw new WorkspaceError(400, 'invalid_runs', `Pick two to ${MAX_RUNS} tools or models to compare.`);
    if (level === 'full') throw new WorkspaceError(400, 'invalid_level', 'Full trust is for one session at a time: pick another level to compare.');
    if (!COMPARE_LEVELS.includes(level)) throw new WorkspaceError(400, 'invalid_level', `Permission level must be one of ${COMPARE_LEVELS.join(', ')}.`);
    const seen = new Set();
    for (const run of runs) {
      const key = JSON.stringify([run?.tool ?? null, Object.entries(run?.options ?? {}).sort()]);
      if (seen.has(key)) throw new WorkspaceError(400, 'same_twice', 'Two of these are the same tool with the same settings. Change the tool or the model of one of them.');
      seen.add(key);
    }
    const planned = runs.map((run) => {
      // The model is one of the options a tool offers; its id differs per tool, so it is named apart for people.
      const plan = this.manager.plan({ tool: run?.tool, agent: run?.agent ?? null, options: run?.options ?? null, cwd: body.cwd ?? null, text, level, place: level === 'plan' ? 'folder' : 'copy' });
      return { plan, model: label(run?.model), modelName: label(run?.modelName) };
    });
    return { level, runs: planned, source: planned[0].plan.source ?? planned[0].plan.folder, copies: level !== 'plan' };
  }

  start(body = {}) {
    const { manager } = this;
    const planned = this.plan(body);
    if (typeof body.text !== 'string' || !body.text.trim()) throw new WorkspaceError(400, 'invalid_text', 'Write the task to compare.');
    const live = manager.list().filter((row) => row.live).length;
    if (live + planned.runs.length > manager.maxLive) throw new WorkspaceError(429, 'too_many_sessions', `${live} sessions are running; comparing ${planned.runs.length} would pass the limit of ${manager.maxLive}. Stop some first.`);
    const stamp = () => `${manager.now().getTime().toString(36)}-${randomBytes(3).toString('hex')}`;
    const id = `cmp-${stamp()}`;
    // Every copy is made before any tool starts, all from the same commit: the runs begin equal.
    const copies = [];
    let base = null;
    if (planned.copies) {
      const source = inspectSource(planned.source);
      if (!source.ok) throw new WorkspaceError(409, source.code, source.why);
      base = source.head;
      try {
        for (const _ of planned.runs) copies.push(createCopy({ copiesDir: manager.copiesDir, id: `ws-${stamp()}`, folder: planned.source, base, now: manager.now }));
      } catch (error) {
        for (const copy of copies) { try { removeCopy({ copiesDir: manager.copiesDir, id: copy.id }); } catch { /* listed among the copies */ } }
        throw new WorkspaceError(error.status ?? 409, error.code ?? 'copy_failed', error.message);
      }
    }
    const { text } = redactSecrets(body.text);
    const record = {
      schema: 'cairn.workspace.comparison/1', id, at: manager.now().toISOString(), task: text, kind: guessKind(text), folder: body.cwd ? planned.source : null, base, level: planned.level,
      runs: planned.runs.map(({ plan, model, modelName }, n) => ({ key: KEYS[n], tool: plan.tool.id, agent: plan.options.agent, options: plan.options.choices, model, modelName, copy: copies[n]?.id ?? null, session: null, earlier: [], error: null, facts: null })),
      check: null, decision: null,
    };
    // Written before the first tool starts: whatever happens next, the copies are known to a comparison.
    this.#save(record);
    for (const run of record.runs) this.#startRun(record, run, body.text);
    this.#save(record);
    this.#prune();
    return this.view(id);
  }

  /** One run that cannot start does not stop the others: the page says why and offers to try again. */
  #startRun(record, run, text) {
    try {
      const session = this.manager.start({ tool: run.tool, agent: run.agent, options: run.options, level: record.level, text, group: record.id, cwd: record.folder, ...(run.copy ? { place: 'copy', copy: run.copy } : {}) });
      if (run.session) run.earlier.push(run.session);
      Object.assign(run, { session: session.id, error: null });
    } catch (error) { run.error = error.message; }
  }

  /** Give the task again to one tool that failed or was signed out, on the same copy. The others are not touched. */
  retry(id, key) {
    const record = this.#record(id);
    const run = this.#run(record, key);
    this.#undecided(record);
    const row = this.#session(run);
    if (row && !['failed', 'stopped', 'ended'].includes(row.summary.status) && !row.summary.signedOut && row.state.turnOpen) throw new WorkspaceError(409, 'still_working', 'It is still working. Stop it first, or wait.');
    if (run.copy && !getCopy(this.manager.copiesDir, run.copy)) throw new WorkspaceError(409, 'copy_gone', 'The copy of this one was removed. Start a new comparison.');
    if (row?.summary.live) this.manager.stop(run.session);
    this.#startRun(record, run, record.task);
    this.#save(record);
    if (run.error) throw new WorkspaceError(409, 'not_started', run.error);
    return this.view(id);
  }

  /** Stop every run that still goes, and the check. What they did so far stays on their copies. */
  stop(id) {
    const record = this.#record(id);
    this.running.get(id)?.stop();
    for (const run of record.runs) if (this.#session(run)?.summary.live) this.manager.stop(run.session);
    return this.view(id);
  }

  // ---- looking ----
  #run(record, key) {
    const run = record.runs.find((r) => r.key === key);
    if (!run) throw new WorkspaceError(400, 'unknown_run', 'Not one of the results of this comparison.');
    return run;
  }
  #session(run) {
    if (!run.session) return null;
    try { return this.manager.get(run.session); } catch { return null; }
  }
  #undecided(record) {
    const landing = record.decision?.landing ? readLanding(this.manager.landingsDir, record.decision.landing) : null;
    if (landing?.state === 'landed') throw new WorkspaceError(409, 'already_kept', 'You already brought a result to your folder. Undo that first, then choose again.');
  }

  /** What one copy holds against the start they all share: every changed file, with its size of change. */
  #look(run, { fresh = false } = {}) {
    const meta = run.copy ? getCopy(this.manager.copiesDir, run.copy) : null;
    if (!meta) return { exists: false, known: true, files: [], more: 0, ignored: 0 };
    const row = this.#session(run);
    if (row?.state.turnOpen) return { exists: true, known: true, files: [], more: 0, ignored: 0, later: true };
    const key = `${row?.state.lastSeq ?? 0}|${row?.summary.status ?? ''}|${meta.brought?.at ?? ''}|${meta.brought?.tree ?? ''}`;
    const last = this.looks.get(run.copy);
    const age = Date.now() - (last?.at ?? 0);
    if (!fresh && last && last.key === key && age < LOOK_AGAIN_MS) return last.look;
    const status = copyStatus(meta);
    let look = { exists: status.exists, known: status.known, why: status.why ?? null, files: [], more: 0, ignored: status.ignored, ignoredFiles: status.ignoredFiles, unrecovered: status.unrecovered };
    if (status.exists && status.known) {
      try {
        const start = treeOf(meta, meta.base);
        const kept = meta.brought?.tree ?? start;
        const all = changedFiles(meta, start, status.tree, { objects: true });
        const pending = new Set((kept === start ? all : changedFiles(meta, kept, status.tree)).map((file) => file.path));
        const sizes = lineCounts(meta, start, status.tree);
        look = { ...look, tree: status.tree, start, more: Math.max(0, all.length - MAX_ROWS),
          files: all.slice(0, MAX_ROWS).map(({ mode, ...file }) => ({ ...file, pending: pending.has(file.path), ...(sizes.get(file.path) ?? { add: null, del: null }) })) };
      } catch (error) { look = { ...look, known: false, why: String(error.message).slice(0, 300) }; }
    }
    this.looks.set(run.copy, { key, at: Date.now(), look });
    return look;
  }

  #runView(record, run, options) {
    const row = this.#session(run);
    const look = this.#look(run, options);
    const summary = row?.summary ?? null;
    const items = row?.state.items ?? [];
    const answer = [...items].reverse().find((item) => item.kind === 'assistant' && !item.agent && item.text)?.text ?? null;
    const problem = [...items].reverse().find((item) => item.kind === 'notice' && item.level === 'error')?.text ?? null;
    const last = items.at(-1);
    const events = row ? this.manager.events(run.session).events : [];
    const time = row ? workingTime(events) : null;
    const turn = events.findLast((event) => event.type === 'turn.started' || event.type === 'turn.ended');
    const check = this.running.get(record.id)?.results[run.key] ?? record.check?.results?.[run.key] ?? null;
    const { tree, start, ...shown } = look;
    return {
      key: run.key, tool: run.tool, name: toolById(run.tool)?.name ?? run.tool, agent: run.agent, model: run.model, modelName: run.modelName, usedModel: summary?.model ?? null, options: run.options ?? {},
      session: row ? run.session : null, tries: run.earlier.length + 1, error: run.error, gone: Boolean(run.session && !row), status: summary?.status ?? null, live: Boolean(summary?.live), working: Boolean(row?.state.turnOpen),
      signedOut: Boolean(summary?.signedOut), turnError: Boolean(last?.kind === 'notice' && last.level === 'error'), cut: turn?.type !== 'turn.ended' || /cancel|interrupt/.test(turn.stop ?? ''), problem, asks: summary?.pending ?? 0, touched: row?.state.files.length ?? 0, calls: summary?.calls ?? 0, turns: summary?.turns ?? 0,
      answer: answer ? answer.slice(0, MAX_ANSWER) : null, ms: time?.ms ?? run.facts?.ms ?? null, waitedMs: time?.waited ?? null, usage: summary?.usage ?? run.facts?.usage ?? null,
      counted: row?.state.live ?? run.facts?.counted ?? null, copy: run.copy, copyPath: look.exists ? getCopy(this.manager.copiesDir, run.copy)?.path ?? null : null, ...shown, facts: run.facts, check,
    };
  }

  /** Everything the page shows. `fresh` reads the copies again instead of the last look. */
  view(id, options = {}) {
    const record = this.#record(id);
    const runs = record.runs.map((run) => this.#runView(record, run, options));
    // Kept for later: once the copies and the histories are gone, the list still says what each one did.
    let changed = false;
    for (const [n, run] of runs.entries()) {
      if (run.working || !run.session || (!run.exists && run.copy)) continue;
      const facts = { ms: run.ms, usage: run.usage, counted: run.counted, files: run.files.length + run.more, add: sum(run.files, 'add'), del: sum(run.files, 'del') };
      if (JSON.stringify(facts) !== JSON.stringify(record.runs[n].facts)) { record.runs[n].facts = facts; changed = true; }
    }
    if (changed) { try { this.#save(record); } catch { /* shown anyway */ } }
    const running = this.running.get(id);
    return { ...head(record, this.#decision(record)), task: record.task, base: record.base, runs, files: fileRows(runs),
      check: running ? { command: running.command, running: true, at: running.at } : record.check ? { command: record.check.command, running: false, at: record.check.at } : null,
      checkMinutes: CHECK_MINUTES, working: runs.some((run) => run.working), live: runs.some((run) => run.live) };
  }

  #decision(record) {
    if (!record.decision) return null;
    const landing = record.decision.landing ? landingView(readLanding(this.manager.landingsDir, record.decision.landing)) : null;
    return { ...record.decision, landing, undone: landing?.state === 'undone' };
  }

  /** Every comparison kept, newest first, and what the person's past choices say. */
  list() {
    const rows = this.#records().map((record) => {
      const runs = record.runs.map((run) => { const row = this.#session(run); return { key: run.key, tool: run.tool, model: run.model, modelName: run.modelName, agent: run.agent, error: run.error, status: row?.summary.status ?? null, working: Boolean(row?.state.turnOpen), signedOut: Boolean(row?.summary.signedOut), asks: row?.summary.pending ?? 0, facts: run.facts, check: record.check?.results?.[run.key]?.status ?? null, copy: Boolean(run.copy && getCopy(this.manager.copiesDir, run.copy)) }; });
      return { ...head(record, this.#decision(record)), task: record.task.slice(0, 300), runs };
    });
    return { comparisons: rows, past: pastChoices(rows) };
  }

  /** The version each result made of one file, as lines to read. The file must be among the changes of a copy. */
  file(id, path) {
    const record = this.#record(id);
    const versions = {};
    for (const run of record.runs) {
      const look = this.#look(run);
      const file = look.files.find((f) => f.path === path);
      if (!file) continue;
      versions[run.key] = { change: file.change, care: file.care ?? null, ...diffLines(getCopy(this.manager.copiesDir, run.copy), look, file) };
    }
    if (!Object.keys(versions).length) throw new WorkspaceError(404, 'not_on_copy', 'That file is not among the changes of these results any more.');
    return { path, versions };
  }

  // ---- the check ----
  /**
   * Run the person's command on every copy, one after the other. `command` is what they typed and saw in this
   * very request: the one kept with the comparison is only there to be read, never to be run again by itself.
   */
  check(id, { command, seen = false } = {}) {
    const record = this.#record(id);
    if (this.running.has(id)) throw new WorkspaceError(409, 'check_running', 'A check is running already. Stop it first, or wait.');
    if (seen !== true) throw new WorkspaceError(400, 'check_needs_yes', 'This runs what the agents just wrote, with your rights on this computer. Send seen: true once the person has read that.');
    let steps;
    try { steps = parseCommand(command); } catch (error) { if (error instanceof CheckError) throw new WorkspaceError(400, error.code, error.message); throw error; }
    const runs = record.runs.filter((run) => run.copy && getCopy(this.manager.copiesDir, run.copy));
    if (!runs.length) throw new WorkspaceError(409, 'copy_gone', 'There is no copy left to run it on.');
    if (runs.some((run) => this.#session(run)?.state.turnOpen)) throw new WorkspaceError(409, 'still_working', 'One of the tools is still working on its copy. Wait for it to finish, or stop it, so the check looks at finished work.');
    const job = { command: String(command).trim(), at: this.manager.now().toISOString(), results: Object.fromEntries(runs.map((run) => [run.key, { status: 'waiting' }])), stopped: false, current: null };
    job.stop = () => { job.stopped = true; job.current?.stop(); };
    this.running.set(id, job);
    job.done = this.#runCheck(id, job, steps, runs).finally(() => this.running.delete(id));
    job.done.catch(() => {});
    return this.view(id);
  }

  async #runCheck(id, job, steps, runs) {
    for (const run of runs) {
      if (job.stopped) { job.results[run.key] = { status: 'stopped' }; continue; }
      const meta = getCopy(this.manager.copiesDir, run.copy);
      if (!meta || !existsSync(meta.cwd)) { job.results[run.key] = { status: 'error', output: 'The copy is no longer there.' }; continue; }
      const before = this.#look(run, { fresh: true }).tree;
      job.results[run.key] = { status: 'running', at: this.manager.now().toISOString() };
      job.current = runCheck(steps, { cwd: meta.cwd, env: this.manager.env, platform: this.manager.platform, ...this.checkSeams });
      const result = await job.current.done;
      const after = this.#look(run, { fresh: true }).tree;
      // A check that writes into the project (a snapshot, a formatted file) changes the result: said, not hidden.
      const touched = before && after && before !== after ? changedFiles(meta, before, after).map((file) => file.path) : [];
      job.results[run.key] = { ...result, ...(touched.length ? { touched: touched.slice(0, 20), touchedCount: touched.length } : {}) };
    }
    const record = this.#read(id);
    if (!record) return;
    record.check = { command: redactSecrets(job.command).text, at: job.at, results: job.results };
    this.#save(record);
  }

  // ---- choosing ----
  /**
   * Bring what the person picked to their folder, in one go: `picks` is [{ run, paths: null (all of it) | [...] }].
   * The other copies are left as they are. Only what a copy holds can be picked (landings.mjs checks every name).
   */
  keep(id, { picks, confirm = false } = {}) {
    const record = this.#record(id);
    this.#undecided(record);
    if (this.running.has(id)) throw new WorkspaceError(409, 'check_running', 'The check is still running on these copies. Wait for it, or stop it.');
    if (!Array.isArray(picks) || !picks.length || picks.length > record.runs.length || new Set(picks.map((p) => p?.run)).size !== picks.length) throw new WorkspaceError(400, 'nothing_picked', 'Pick at least one file to bring to your folder.');
    const parts = picks.map(({ run: key, paths = null }) => {
      if (paths !== null && (!Array.isArray(paths) || !paths.length || paths.length > 5000 || paths.some((path) => typeof path !== 'string'))) throw new WorkspaceError(400, 'invalid_paths', 'paths must list the files to bring.');
      const run = this.#run(record, key);
      if (!run.copy) throw new WorkspaceError(409, 'no_copy', 'These tools only planned: there is nothing to bring to your folder.');
      if (this.#session(run)?.state.turnOpen) throw new WorkspaceError(409, 'still_working', 'That tool is still working on its copy. Wait for it to finish, or stop it.');
      return { run, paths, pending: this.#look(run, { fresh: true }).unrecovered ?? 0 };
    });
    const result = this.manager.bringParts(parts.map(({ run, paths }) => ({ session: run.copy, paths })), { confirm: confirm === true });
    if (!result.brought) throw new WorkspaceError(409, 'nothing_to_bring', 'There is nothing new to bring: this result changed no file, or it is in your folder already.');
    const counts = parts.map(({ run }) => ({ run: run.key, count: result.files.filter((file) => file.copy === run.copy).length })).filter((part) => part.count);
    const whole = counts.length === 1 && counts[0].count === parts.find((part) => part.run.key === counts[0].run).pending ? counts[0].run : null;
    record.decision = { at: this.manager.now().toISOString(), whole, picks: counts, none: false, prefer: null, landing: result.landing?.id ?? null };
    this.#save(record);
    return { ...this.view(id, { fresh: true }), brought: result.brought, undoWhy: result.undoWhy };
  }

  /** The choice when nothing is brought: none of them, or (tools that only planned) the answer preferred. */
  decide(id, { none = false, prefer = null, kind } = {}) {
    const record = this.#record(id);
    if (kind !== undefined) {
      if (!TASK_KINDS.some((k) => k.id === kind)) throw new WorkspaceError(400, 'invalid_kind', `kind must be one of ${TASK_KINDS.map((k) => k.id).join(', ')}.`);
      record.kind = kind;
    }
    if (none === true || prefer !== null) {
      this.#undecided(record);
      const run = prefer !== null ? this.#run(record, prefer) : null;
      if (run?.copy) throw new WorkspaceError(400, 'keep_instead', 'Bring the result to your folder to keep it.');
      record.decision = { at: this.manager.now().toISOString(), whole: run?.key ?? null, picks: [], none: !run, prefer: run?.key ?? null, landing: null };
    } else if (kind === undefined) throw new WorkspaceError(400, 'nothing_to_change', 'Send none, prefer or kind.');
    this.#save(record);
    return this.view(id);
  }

  /**
   * Delete the copies of a comparison; the sessions' histories and the comparison itself stay. All or nothing:
   * refused while one holds work that is not in the person's folder, unless `discard` is their explicit choice.
   */
  removeCopies(id, { discard = false } = {}) {
    const record = this.#record(id);
    if (this.running.has(id)) throw new WorkspaceError(409, 'check_running', 'The check is still running on these copies. Wait for it, or stop it.');
    const runs = record.runs.filter((run) => run.copy && getCopy(this.manager.copiesDir, run.copy));
    if (runs.some((run) => this.#session(run)?.summary.live)) throw new WorkspaceError(409, 'running', 'Stop the sessions of this comparison before removing their copies.');
    this.view(id, { fresh: true }); // the figures are kept before the copies go
    if (discard !== true) {
      const holds = runs.map((run) => ({ run, look: this.#look(run) })).filter(({ look }) => look.exists && (!look.known || look.unrecovered || look.ignored));
      if (holds.length) throw Object.assign(new WorkspaceError(409, 'copy_has_work', `${holds.map(({ run, look }) => `${toolById(run.tool)?.name ?? run.tool}: ${!look.known ? 'Cairn could not check it' : [look.unrecovered ? `${look.unrecovered} changed ${look.unrecovered === 1 ? 'file' : 'files'} not in your folder` : '', look.ignored ? `${look.ignored} that git ignores` : ''].filter(Boolean).join(', ')}`).join('; ')}. Deleting the copies deletes that for good.`), { runs: holds.map(({ run }) => run.key) });
    }
    for (const run of runs) { this.manager.removeCopy(run.copy, { discard: discard === true }); this.looks.delete(run.copy); }
    return this.view(id);
  }

  /** Take a comparison off the list. Its sessions stay; refused while it still has copies, which would be orphaned. */
  forget(id) {
    const record = this.#record(id);
    if (record.runs.some((run) => run.copy && getCopy(this.manager.copiesDir, run.copy))) throw new WorkspaceError(409, 'copies_left', 'Remove the copies of this comparison first.');
    rmSync(this.#path(id), { force: true });
    return { id, forgotten: true };
  }

  /** Stop the checks that run (the hub closes). */
  close() { for (const job of this.running.values()) job.stop(); }
}

const label = (value) => (typeof value === 'string' && value.trim() ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 80) : null);
const sum = (files, field) => files.reduce((total, file) => total + (file[field] ?? 0), 0);
const head = (record, decision) => ({ id: record.id, at: record.at, kind: record.kind, folder: record.folder, level: record.level, copies: record.runs.some((run) => run.copy), decision });

/** Lines added and removed per file (null for a binary one). */
function lineCounts(meta, from, to) {
  const counts = new Map();
  for (const row of git(meta.root, ['diff', '--no-renames', '--no-ext-diff', '--numstat', '-z', from, to], { maxBuffer: 256 * 1024 * 1024 }).split('\0')) {
    const match = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(row);
    if (match) counts.set(match[3], match[1] === '-' ? { add: null, del: null, binary: true } : { add: Number(match[1]), del: Number(match[2]) });
  }
  return counts;
}

/** One file's change as lines; secrets masked, long ones cut. */
function diffLines(meta, look, file) {
  if (file.binary) return { lines: [], binary: true, cut: 0 };
  const out = git(meta.root, ['diff', '--no-renames', '--no-ext-diff', '--no-color', '--unified=3', look.start, look.tree, '--', `:(top,literal)${file.path}`], { maxBuffer: 64 * 1024 * 1024 });
  const { text, count } = redactSecrets(out);
  const all = text.split('\n');
  const from = all.findIndex((l) => l.startsWith('@@'));
  const body = from < 0 ? [] : all.slice(from).filter((l, n, list) => !(n === list.length - 1 && l === ''));
  const lines = body.slice(0, MAX_DIFF_LINES).filter((l) => !l.startsWith('\\ ')).map((l) => (l.startsWith('@@') ? { type: 'gap', text: '' } : { type: l[0] === '+' ? 'add' : l[0] === '-' ? 'del' : 'ctx', text: l.slice(1, 1000) }));
  return { lines: lines[0]?.type === 'gap' ? lines.slice(1) : lines, cut: Math.max(0, body.length - MAX_DIFF_LINES), masked: count };
}

export { contender };
