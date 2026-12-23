// UI services any screen can call: confirmAction (preview, then apply), openDrawer, runAction, trackJob.
import { createStore, invalidate } from './hooks.mjs';
import { createWait } from './wait.mjs';
import { action, waitJob } from './api.mjs';
import { resultMessage, resultToast, ACTION_LABEL } from './model.mjs';
import { REPAIR_META } from './model-repair.mjs';
import { toast } from '../components/toast.mjs';
import { noteJob, jobEnded } from './activity.mjs';

export const ui = createStore({ confirm: null, drawer: null, palette: false, shortcuts: false, editHome: false });

/**
 * confirmAction({ action:'proposal-accept', params:{id}, context:{content}, title, verb, tone, reason?,
 *                 invalidates:['/api/proposals'], done:(data)=>{} })
 * Opens the ConfirmDialog. The dialog fetches the preview itself; jobs are tracked after apply.
 * Return its promise from the click handler: the button or switch then shows the work from the confirmation
 * until the new state is on screen (lib/wait.mjs).
 */
export function confirmAction(opts) {
  closeConfirm();
  const wait = createWait();
  ui.set({ confirm: { ...opts, key: Date.now(), wait } });
  return wait.promise;
}
export function closeConfirm() {
  const { confirm } = ui.get();
  if (!confirm) return;
  ui.set({ confirm: null });
  confirm.wait.end();
}
/** The person confirmed and the action ran: closes the dialog, then ends the wait once the result is on screen. */
export function confirmDone(data, meta = {}) {
  const { confirm: c } = ui.get();
  if (!c) return;
  ui.set({ confirm: null });
  Promise.resolve(handleApplied(c.action, data, { invalidates: c.invalidates || ['/api/'], done: c.done, meta })).then(c.wait.end, c.wait.end);
}

/** openDrawer({ title, subtitle, render: () => vnode, actions?: () => vnode }) */
export function openDrawer(d) { ui.set({ drawer: d }); }
export function closeDrawer() { ui.set({ drawer: null }); }

// Read-only or result-file-only actions run at once with a toast. Everything that changes the install,
// the ledger or the personal pack goes through confirmAction. `baseline` needs a split date: Quality screen only.
export const DIRECT_ACTIONS = new Set(['doctor', 'audit', 'replay', 'update-check']);

// Titles and verbs for actions that need a preview. Verbs name the action; never "OK".
export const ACTION_META = {
  install: { title: 'Apply Cairn to your tools', verb: 'Apply' },
  collect: { title: 'Collect usage from your sessions', verb: 'Collect' },
  'pack-enable': { title: 'Turn on a pack', verb: 'Turn on' },
  'pack-disable': { title: 'Turn off a pack', verb: 'Turn off', tone: 'danger' },
  'pack-agent': { title: 'Switch an agent of a pack', verb: 'Apply' },
  'pack-modules': { title: 'Choose the parts of a pack', verb: 'Apply' },
  'proposal-accept': { title: 'Accept this improvement', verb: 'Accept' },
  'proposal-reject': { title: 'Reject this improvement', verb: 'Reject', tone: 'danger' },
  'proposal-revert': { title: 'Revert this improvement', verb: 'Revert', tone: 'danger' },
  'brain-index': { title: 'Rebuild the brain search index', verb: 'Rebuild' },
  'config-vault': { title: 'Connect your brain', verb: 'Connect' },
  'team-model': { title: 'Apply model tiers and mappings', verb: 'Apply' },
  'brain-use': { title: 'Switch the active brain', verb: 'Switch' },
  'brains-folder': { title: 'Connect the brains of a folder', verb: 'Connect' },
  'brain-remove': { title: 'Remove a brain from the list', verb: 'Remove', tone: 'danger' },
  'brain-sync': { title: 'Save a brain to its remote', verb: 'Commit and push' },
  'brain-remote': { title: 'Tie a brain to its backup', verb: 'Set the backup' },
  'brain-note-checked': { title: 'Still true', verb: 'Record the check' },
  'brain-adaptation': { title: 'Choose the fields Cairn reads', verb: 'Use them' },
  'brain-settings': { title: 'Change a brain’s settings', verb: 'Save' },
  'schedule-set': { title: 'Turn on a scheduled task', verb: 'Turn on' },
  'schedule-delete': { title: 'Delete a scheduled task', verb: 'Delete', tone: 'danger' },
  'repair-file': { title: 'Repair a file Cairn cannot read', verb: 'Move it aside' },
};

/**
 * repairFile('config' | 'settings' | 'maintenance', { after }): preview, then move the unreadable file aside
 * (POST /api/actions/repair-file). `after()` runs once it is done (Settings loads its defaults again).
 */
export function repairFile(file, { after } = {}) {
  return confirmAction({
    action: 'repair-file', params: { file }, title: (REPAIR_META[file] || {}).title || ACTION_META['repair-file'].title, verb: 'Move it aside', tone: 'primary',
    invalidates: ['/api/'],
    done: (data) => { const t = resultToast('repair-file', data || {}); toast({ tone: t.tone, title: t.title, body: t.body }); if (after) after(data); },
  });
}

const JOB_NOUN = { audit: 'Audit', replay: 'Behaviour checks', collect: 'Usage collection', baseline: 'Before and after comparison', 'brain-index': 'Brain index rebuild', 'doctor-fix': 'Safe fixes' };

/**
 * trackJob(jobId, name): the jobs dock shows it while it runs (lib/activity.mjs), then its result for a few
 * seconds before it moves to the notifications centre; polls /api/jobs/:id and refreshes data when it ends.
 */
export async function trackJob(jobId, name, { invalidates = ['/api/'] } = {}) {
  const label = JOB_NOUN[name] || ACTION_LABEL[name] || name;
  noteJob(jobId, name);
  try {
    const job = await waitJob(jobId);
    const shown = invalidates.map((p) => invalidate(p));
    jobEnded(job, job.status === 'failed' ? null : resultMessage(name, job));
    await Promise.all(shown);
  } catch (err) {
    toast({ tone: 'error', title: `${label}: lost track of the job`, body: err.message, timeout: 10000 });
  }
}

/** After an apply: follow a job, or toast the result. meta.then names an action to open next (its own preview). Ends when the new state is on screen. */
export function handleApplied(name, data, { invalidates = ['/api/'], done, meta = {} } = {}) {
  if (data && data.jobId) return trackJob(data.jobId, name, { invalidates });
  const shown = invalidates.map((p) => invalidate(p));
  if (done) done(data, meta);
  else { const t = resultToast(name, data || {}); toast({ tone: t.tone || 'ok', title: t.title, body: t.body }); }
  if (meta.then) runAction(meta.then);
  return Promise.all(shown);
}

/** Runs an action, or opens its preview. Return its promise from the click handler, as for confirmAction. */
export function runAction(name, { label, invalidates = ['/api/'], params } = {}) {
  if (DIRECT_ACTIONS.has(name)) return runDirect(name, { label, invalidates, params });
  const meta = ACTION_META[name] || { title: label || name, verb: 'Run' };
  return confirmAction({ action: name, params, title: meta.title, verb: meta.verb, tone: meta.tone || 'primary', invalidates });
}

async function runDirect(name, { label, invalidates, params }) {
  try {
    const env = await action(name, { ...(params || {}) });
    await handleApplied(name, env.data, { invalidates });
  } catch (err) {
    if (err.code === 'job_running' && err.jobId) { await trackJob(err.jobId, name, { invalidates }); return; }
    toast({ tone: 'error', title: `${label || ACTION_LABEL[name] || name} did not start`, body: err.message, timeout: 9000 });
  }
}
