// One run of a scheduled task, from start to outcome. Nobody watches it, so everything that would wait for a
// person is answered here: a question the agent asks is refused (web pages only when the task allows them),
// and the run is stopped at its time limit.
//
// An outcome is `{ status, summary, error, refused, costUsd, sessionId }` with status one of
//   done | failed | timeout | stopped | skipped (nothing was started, `error` says why).
import { redactSecrets } from '../brain/secrets.mjs';
import { readLines, spawnLaunch, stopTree } from '../workspace/launch.mjs';
import { toolById } from '../workspace/tools.mjs';
import { changedFiles, hashFile, resolveScript, scriptFolder, sessionInput } from './tasks.mjs';

const SUMMARY_CHARS = 1500;
const OUTPUT_CHARS = 4000;
const REFUSED = 'Refused by Cairn: this is a scheduled task, nobody is there to approve. Do not ask again; go on without it, and say in your final message what you could not do.';

const outcome = (status, fields = {}) => ({ status, summary: null, error: null, refused: 0, costUsd: null, sessionId: null, ...fields });

/** The end of a text, secret-like values masked. */
function tail(text, max) {
  const clean = redactSecrets(String(text ?? '').trim()).text;
  return clean.length > max ? `…${clean.slice(1 - max)}` : clean;
}

/** The message a run sends: the task's name (the session's title in the Workspace), its text, and what the agent must know. */
export function unattendedPrompt(task) {
  const rights = task.ai.level === 'edits'
    ? 'You may read, and edit files in this folder. Commands and anything else that needs an approval are refused.'
    : 'You may only read. Edits, commands and anything else that needs an approval are refused.';
  return `Scheduled task: ${task.name}\n\n${task.ai.text}\n\n---\nThis runs on a schedule and nobody is watching. ${rights} Do not ask questions: when something is unclear, take the most careful reading and say which one you took. End with a short message that says what you found or changed.`;
}

/**
 * The web switch opens pages, nothing more: everything the agent said about the call must be a page or a search
 * (workspace/pages.mjs). Copilot asks about a command that goes online by its address alone, so
 * what Cairn made of the request decides (autonomy.mjs), and an "ask me" rule holds: nobody is there to be asked.
 */
const opensPageOnly = ({ kind, pagesOnly, risk }) => kind === 'fetch' && pagesOnly === true && Boolean(risk) && risk.actions.every((action) => action === 'online') && !risk.held;

/** Wait for one session's turn to end, refusing what it asks. `why` is turn | ended | timeout | stopped. */
async function follow({ manager, id, web, deadline, signal, clock }) {
  let after = 0;
  let refused = 0;
  let end = null;
  while (!end) {
    if (signal.aborted) { end = { why: 'stopped' }; break; }
    const left = deadline - clock();
    if (left <= 0) { end = { why: 'timeout' }; break; }
    const { events, lastSeq, live } = await manager.waitEvents(id, after, Math.min(left, 1000));
    after = Math.max(after, lastSeq);
    const answered = new Set(events.filter((event) => event.type === 'permission.resolved').map((event) => event.id));
    for (const event of events) {
      if (event.type === 'permission.resolved' && event.by === 'cairn' && event.outcome === 'denied') refused += 1;
      if (event.type === 'permission.request' && !answered.has(event.id)) {
        const offered = Array.isArray(event.options) ? event.options : [];
        const allow = web && opensPageOnly(event) ? offered.find((option) => option.kind === 'allow_once') : null;
        const choice = allow ?? offered.find((option) => option.kind === 'reject_once') ?? offered.find((option) => String(option.kind).startsWith('reject'));
        // No way to say no: the session stops rather than wait or be allowed.
        if (!choice) { end = { why: 'ended', error: 'The tool asked a question it gave no way to refuse, so Cairn stopped the run.' }; break; }
        try { manager.answer(id, event.id, choice.id, { by: 'cairn', message: REFUSED }); } catch { /* the tool dropped the question meanwhile */ }
      }
      if (event.type === 'turn.ended') end = { why: 'turn', stop: event.stop, error: event.error ?? null };
      else if (event.type === 'session.ended' && !end) end = { why: 'ended', error: event.detail ?? null };
    }
    if (!end && !live) end = { why: 'ended', error: null };
  }
  return { ...end, refused };
}

async function sessionGone(manager, id, waitMs = 6000) {
  const until = Date.now() + waitMs;
  while (manager.get(id).summary.live && Date.now() < until) await new Promise((done) => { setTimeout(done, 50); });
}

export async function runAiTask(task, { manager, signal = new AbortController().signal, clock = Date.now, onSession = () => {}, git } = {}) {
  const { ai } = task;
  let id;
  try {
    if (ai.level === 'edits') {
      const changed = changedFiles(ai.folder, git ? { git } : {});
      if (changed.length && ai.skipDirty) {
        return outcome('skipped', { error: `The folder has ${changed.length === 1 ? '1 change that is' : `${changed.length} changes that are`} not committed, so Cairn left it alone. Commit or undo, and the next run goes ahead.` });
      }
    }
    id = manager.start({ ...sessionInput(ai), text: unattendedPrompt(task) }).id;
  } catch (error) {
    return outcome('failed', { error: tail(error.message, SUMMARY_CHARS) });
  }
  onSession(id);
  let end;
  try {
    end = await follow({ manager, id, web: ai.web, deadline: clock() + ai.maxMinutes * 60_000, signal, clock });
  } catch (error) {
    end = { why: 'ended', error: error.message, refused: 0 };
  }
  manager.stop(id);
  await sessionGone(manager, id);
  const { state } = manager.get(id);
  const said = [...state.items].reverse().find((item) => item.kind === 'assistant' && item.text && !item.agent)?.text ?? null;
  const base = { sessionId: id, refused: end.refused ?? 0, costUsd: Number.isFinite(state.usage.costUsd) ? state.usage.costUsd : null, summary: said ? tail(said, SUMMARY_CHARS) : null };
  if (end.why === 'timeout') return outcome('timeout', { ...base, error: `Stopped at its limit of ${ai.maxMinutes} min.` });
  if (end.why === 'stopped') return outcome('stopped', { ...base, error: 'You stopped it.' });
  if (end.why === 'turn' && !end.error && (!end.stop || end.stop === 'end_turn')) return outcome('done', base);
  const name = toolById(ai.tool)?.name ?? 'The tool';
  let why = `${name} stopped before it finished.`;
  if (end.stop === 'max_budget') why = `It reached its cap of $${ai.maxBudgetUsd}.`;
  else if (end.error) why = end.error;
  else if (end.stop && end.stop !== 'end_turn') why = `${name} stopped before the end (${String(end.stop).replaceAll('_', ' ')}).`;
  return outcome('failed', { ...base, error: tail(why, SUMMARY_CHARS) });
}

export async function runScriptTask(task, { signal = new AbortController().signal, env = process.env, spawnImpl, seams = {} } = {}) {
  const { script } = task;
  let launch;
  try {
    launch = resolveScript(script.path, { env, ...seams });
    if (launch.path !== script.path || hashFile(launch.path) !== script.sha256) {
      return outcome('skipped', { changed: true, error: 'The script is not the one you saved: its content changed. Look at it, then turn the task on again to accept it.' });
    }
  } catch (error) {
    return outcome('failed', { error: error.message });
  }
  return new Promise((resolvePromise) => {
    const lines = [];
    let size = 0;
    let why = null;
    let settled = false;
    let child = null;
    const keep = (line) => {
      lines.push(line);
      size += line.length + 1;
      while (size > OUTPUT_CHARS * 2 && lines.length > 1) size -= lines.shift().length + 1;
    };
    const end = (reason) => {
      why = why ?? reason;
      stopTree(child);
      setTimeout(() => stopTree(child, { signal: 'SIGKILL' }), 3000).unref?.();
      // A process that survives even that must not hold the other tasks.
      setTimeout(() => finish(why), 6000).unref?.();
    };
    const onAbort = () => end({ status: 'stopped', error: 'You stopped it.' });
    const timer = setTimeout(() => end({ status: 'timeout', error: `Stopped at its limit of ${script.maxMinutes} min.` }), script.maxMinutes * 60_000);
    function finish(value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      resolvePromise(outcome(value.status, { error: value.error ?? null, summary: lines.length ? tail(lines.join('\n'), OUTPUT_CHARS) : null }));
    }
    try {
      child = spawnLaunch(launch, script.args, { cwd: scriptFolder(script), env, ...(spawnImpl ? { spawnImpl } : {}) });
    } catch (error) {
      finish({ status: 'failed', error: `It could not start: ${error.code ?? error.message}` });
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
    child.stdin.on('error', () => {});
    child.stdin.end();
    readLines(child.stdout, keep, { maxLine: 100_000 });
    readLines(child.stderr, keep, { maxLine: 100_000 });
    child.on('error', (error) => finish({ status: 'failed', error: `It could not start: ${error.code ?? error.message}` }));
    child.on('close', (code, sig) => finish(why ?? (code === 0 ? { status: 'done' } : { status: 'failed', error: code === null ? `It was stopped by ${sig}.` : `It ended with code ${code}.` })));
  });
}
