// UI services any screen can call: confirmAction (preview, then apply), openDrawer, runAction, trackJob.
import { createStore, invalidate } from './hooks.mjs';
import { action, waitJob } from './api.mjs';
import { resultMessage, resultToast, ACTION_LABEL } from './model.mjs';
import { toast, dismiss } from '../components/toast.mjs';

export const ui = createStore({ confirm: null, drawer: null, palette: false, shortcuts: false, editHome: false });

/**
 * confirmAction({ action:'proposal-accept', params:{id}, context:{content}, title, verb, tone, reason?,
 *                 invalidates:['/api/proposals'], done:(data)=>{} })
 * Opens the ConfirmDialog. The dialog fetches the preview itself; jobs are tracked after apply.
 */
export function confirmAction(opts) { ui.set({ confirm: { ...opts, key: Date.now() } }); }
export function closeConfirm() { ui.set({ confirm: null }); }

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
  'proposal-accept': { title: 'Accept this improvement', verb: 'Accept and write' },
  'proposal-reject': { title: 'Reject this improvement', verb: 'Reject', tone: 'danger' },
  'proposal-revert': { title: 'Revert this improvement', verb: 'Revert', tone: 'danger' },
  'brain-index': { title: 'Rebuild the brain search index', verb: 'Rebuild' },
  'config-vault': { title: 'Connect your brain', verb: 'Connect' },
  'team-model': { title: 'Apply model tiers and mappings', verb: 'Apply' },
  'brain-use': { title: 'Switch the active brain', verb: 'Switch' },
  'brain-remove': { title: 'Remove a brain from the list', verb: 'Remove', tone: 'danger' },
  'brain-sync': { title: 'Save a brain to its remote', verb: 'Commit and push' },
  'brain-settings': { title: 'Change a brain’s settings', verb: 'Save' },
};

const JOB_NOUN = { audit: 'Audit', replay: 'Behaviour checks', collect: 'Usage collection', baseline: 'Before and after comparison', 'brain-index': 'Brain index rebuild' };

/** trackJob(jobId, name): toast while running, poll /api/jobs/:id, toast the last log line, refresh data. */
export async function trackJob(jobId, name, { invalidates = ['/api/'] } = {}) {
  const label = JOB_NOUN[name] || ACTION_LABEL[name] || name;
  const t = toast({ tone: 'info', title: `${label}: running…`, body: 'Runs in the background; keep using Cairn.', timeout: 0 });
  try {
    const job = await waitJob(jobId);
    dismiss(t);
    invalidates.forEach((p) => invalidate(p));
    if (job.status === 'failed') toast({ tone: 'error', title: `${label} failed`, body: (job.error && (job.error.message || job.error)) || 'See the job log.', timeout: 10000 });
    else toast({ tone: 'ok', title: `${label}: done`, body: resultMessage(name, job), timeout: 8000 });
  } catch (err) {
    dismiss(t);
    toast({ tone: 'error', title: `${label}: lost track of the job`, body: err.message, timeout: 10000 });
  }
}

/** After an apply: follow a job, or toast the result. meta.then names an action to open next (its own preview). */
export function handleApplied(name, data, { invalidates = ['/api/'], done, meta = {} } = {}) {
  if (data && data.jobId) { trackJob(data.jobId, name, { invalidates }); return; }
  invalidates.forEach((p) => invalidate(p));
  if (done) done(data, meta);
  else { const t = resultToast(name, data || {}); toast({ tone: t.tone || 'ok', title: t.title, body: t.body }); }
  if (meta.then) runAction(meta.then);
}

export async function runAction(name, { label, invalidates = ['/api/'], params } = {}) {
  if (!DIRECT_ACTIONS.has(name)) {
    const meta = ACTION_META[name] || { title: label || name, verb: 'Run' };
    confirmAction({ action: name, params, title: meta.title, verb: meta.verb, tone: meta.tone || 'primary', invalidates });
    return;
  }
  try {
    const env = await action(name, { ...(params || {}) });
    handleApplied(name, env.data, { invalidates });
  } catch (err) {
    if (err.code === 'job_running' && err.jobId) { trackJob(err.jobId, name, { invalidates }); return; }
    toast({ tone: 'error', title: `${label || ACTION_LABEL[name] || name} did not start`, body: err.message, timeout: 9000 });
  }
}
