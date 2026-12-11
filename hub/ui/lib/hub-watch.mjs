// Keeps an open page in step with the hub process: when the background hub restarts (after an update,
// or Restart hub in Settings) it comes back with a new boot id, and the page reloads to run the new UI.
// Light: one small GET every 30 s while the tab is visible, every 2 s only while the hub is away.

/** What to do with a health answer: 'keep', 'reload' (new boot), or 'away' (no answer). Exported for tests. */
export function healthDecision(known, health) {
  if (!health) return 'away';
  if (known && health.bootId && health.bootId !== known) return 'reload';
  return 'keep';
}

let checkNow = null;
/** Look again shortly (after asking for a restart), instead of at the next 30 s tick. */
export function watchSoon(ms = 1_500) { checkNow?.(ms); }

export function startHubWatch({ isLive = () => true, onAway = () => {}, onBack = () => {}, reload = () => location.reload(), fetchImpl = (...args) => fetch(...args), every = 30_000, retry = 2_000 } = {}) {
  let known = null;
  let away = false;
  let timer = null;
  const check = async () => {
    if (!isLive() || document.hidden) return schedule(every);
    let health = null;
    try {
      const res = await fetchImpl('/api/health', { cache: 'no-store' });
      if (res.ok) health = (await res.json()).data;
    } catch { /* away */ }
    const decision = healthDecision(known, health);
    if (decision === 'reload') { reload(); return undefined; }
    if (decision === 'away') {
      if (!away) { away = true; onAway(); }
      return schedule(retry);
    }
    known = health.bootId || known;
    if (away) { away = false; onBack(); }
    return schedule(every);
  };
  const schedule = (ms) => { clearTimeout(timer); timer = setTimeout(check, ms); };
  checkNow = schedule;
  schedule(1_000);
  return () => { clearTimeout(timer); checkNow = null; };
}
