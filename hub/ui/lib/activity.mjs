// Live activity services (browser): follows GET /api/jobs for the jobs dock, keeps the notifications read
// state in this browser, and opens the notifications and activity drawers. View models: lib/model-activity.mjs.
import { createStore, invalidate } from './hooks.mjs';
import { get } from './api.mjs';
import { markRead, DOCK_LINGER_MS } from './model-activity.mjs';

const READ_KEY = 'cairn.hub.read/1';
const SINCE_KEY = 'cairn.hub.readSince/1';
// The first visit sets a baseline a day back: older news shows under Earlier, not as a wall of unread.
function loadSince() {
  try {
    const v = localStorage.getItem(SINCE_KEY);
    if (v && Number.isFinite(Date.parse(v))) return v;
    const since = new Date(Date.now() - 86400000).toISOString();
    localStorage.setItem(SINCE_KEY, since);
    return since;
  } catch { return null; }
}
const loadRead = () => { try { const v = JSON.parse(localStorage.getItem(READ_KEY) || '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; } catch { return []; } };

/** jobs: GET /api/jobs list; now: ms (ticks every second while a job runs); dismissed: ids closed in the dock. */
export const live = createStore({ jobs: [], now: Date.now(), dismissed: [], messages: {}, read: loadRead(), readSince: loadSince(), panel: null });

const tracked = new Set(); // jobs trackJob follows (it refreshes their data itself)
let timer = null;
let ticker = null;
let started = false;

function mergeJobs(list) {
  const prev = new Map(live.get().jobs.map((j) => [j.id, j]));
  const next = new Map((list || []).map((j) => [j.id, j]));
  // A job noted by trackJob but not yet listed (the list call raced the start) stays as running.
  for (const [id, j] of prev) if (!next.has(id) && j.status === 'running' && j.placeholder) next.set(id, j);
  let ended = false;
  for (const [id, j] of next) {
    const was = prev.get(id);
    if (was && was.status === 'running' && j.status !== 'running' && !tracked.has(id)) ended = true;
  }
  // A job started by the scheduler or elsewhere ended: its data changed.
  if (ended) invalidate('/api/');
  live.set({ jobs: [...next.values()].sort((a, b) => Date.parse(b.startedAt || 0) - Date.parse(a.startedAt || 0)) });
}

const anyRunning = () => live.get().jobs.some((j) => j.status === 'running');
const anyLingering = () => live.get().jobs.some((j) => j.status !== 'running' && j.finishedAt && Date.now() - Date.parse(j.finishedAt) < DOCK_LINGER_MS + 500);

async function poll() {
  clearTimeout(timer);
  if (typeof document !== 'undefined' && document.hidden) { timer = setTimeout(poll, 15_000); return; }
  try { const env = await get('/api/jobs'); mergeJobs(env.data && env.data.jobs); } catch { /* the hub may be away: hub-watch says so */ }
  const fast = anyRunning();
  timer = setTimeout(poll, fast ? 1_000 : 20_000);
  setTicker(fast || anyLingering());
}

function setTicker(on) {
  if (on && !ticker) ticker = setInterval(() => { live.set({ now: Date.now() }); if (!anyRunning() && !anyLingering()) setTicker(false); }, 1_000);
  if (!on && ticker) { clearInterval(ticker); ticker = null; live.set({ now: Date.now() }); }
}

/** Start following jobs (once, from app.mjs). */
export function startLiveActivity() {
  if (started) return;
  started = true;
  poll();
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
}

/** trackJob calls this when a job starts: the dock shows it at once, then the list takes over. */
export function noteJob(id, kind) {
  tracked.add(id);
  if (!live.get().jobs.some((j) => j.id === id)) {
    live.set((s) => ({ ...s, jobs: [{ id, kind, status: 'running', startedAt: new Date().toISOString(), finishedAt: null, log: [], placeholder: true }, ...s.jobs], now: Date.now() }));
  }
  setTicker(true);
  clearTimeout(timer);
  timer = setTimeout(poll, 400);
}

/** trackJob calls this when a job ends, with the job and the plain result line. */
export function jobEnded(job, message) {
  live.set((s) => ({ ...s, jobs: s.jobs.map((j) => (j.id === job.id ? { ...j, ...job, placeholder: false } : j)), messages: message ? { ...s.messages, [job.id]: message } : s.messages, now: Date.now() }));
  setTicker(true);
}

export function dismissJob(id) { live.set((s) => ({ ...s, dismissed: [...s.dismissed, id] })); }

export function setRead(ids) {
  const read = markRead(live.get().read, ids);
  try { localStorage.setItem(READ_KEY, JSON.stringify(read)); } catch { /* private mode: read state lasts this visit */ }
  live.set({ read });
}

/** Which top-bar panel is open: 'notifications', 'activity' or null. */
export function openPanel(name) { live.set({ panel: live.get().panel === name ? null : name }); }
export function closePanel() { live.set({ panel: null }); }
