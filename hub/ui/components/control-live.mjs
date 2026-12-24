// What Control and Home need to know live: the sessions at a glance, and the lines of what needs the person.
import { useEffect, useRef, useState } from '../vendor/preact-htm.mjs';
import { apiMode, workspaceRequest } from '../lib/api.mjs';
import { useResource } from '../lib/hooks.mjs';
import { useFeatures } from '../lib/features.mjs';
import { overviewModel } from '../lib/model.mjs';
import { toolMeters } from '../lib/model-home.mjs';
import { ownSignals, haltTargets, bySeverity } from '../lib/model-control.mjs';
import { PANELS, cleanSignal } from '../panels/index.mjs';
import { toast } from './toast.mjs';

/**
 * The tools and sessions for a screen that only glances at them (Home): read once, then every `every` ms
 * while the window shows. Same shape as useWorkspace (components/ws-live.mjs), which refreshes faster.
 */
export function useSessionsGlance(every = 15000) {
  const [res, setRes] = useState({ status: 'loading', data: null, error: null });
  const [tick, setTick] = useState(0);
  const last = useRef(null);
  useEffect(() => {
    let alive = true;
    let timer = null;
    const load = async () => {
      try {
        const env = await workspaceRequest('/api/workspace');
        const text = JSON.stringify(env.data);
        if (alive && text !== last.current) { last.current = text; setRes({ status: 'ready', data: env.data, error: null }); }
      } catch (error) {
        if (alive) setRes((r) => ({ status: r.data ? 'ready' : 'error', data: r.data, error }));
      }
      if (alive && apiMode().mode !== 'mock' && !document.hidden) timer = setTimeout(load, every);
    };
    load();
    const onVisible = () => { if (!document.hidden) { clearTimeout(timer); load(); } };
    document.addEventListener('visibilitychange', onVisible);
    return () => { alive = false; clearTimeout(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, [tick, every]);
  return { ...res, reload: () => setTick((n) => n + 1) };
}

// Every panel's signal hook runs at each draw, in the same order (the list never changes while the page is open).
function usePanelSignals() {
  return PANELS.map((panel) => (panel.useSignal ? cleanSignal(panel.useSignal(), panel.id) : null));
}

/**
 * What needs the person, from Cairn's own facts and from every shown panel. `ws`: the sessions as the screen
 * already reads them (useWorkspace on Control, useSessionsGlance on Home).
 * @returns {{ signals, meters, loading }}
 */
export function useControlSignals(ws) {
  const overview = useResource('/api/overview');
  const usage = useResource('/api/usage?days=14');
  const shown = useFeatures();
  const fromPanels = usePanelSignals();
  const m = overview.data ? overviewModel(overview.data) : null;
  const meters = m ? toolMeters(m.credits, usage.data) : [];
  const own = ownSignals({ workspace: ws.data, pending: m ? m.pending : 0, meters });
  const panels = fromPanels.filter((signal, i) => signal && shown(PANELS[i].feature));
  return { signals: bySeverity([...own, ...panels]), meters, loading: ws.status === 'loading' || overview.status === 'loading', usageLoading: usage.status === 'loading' };
}

/**
 * Stop the turn of every session that is in one. The sessions stay: each waits for the person's next message.
 * Resolves once every request answered; says in a toast how many stopped and how many did not.
 */
export async function haltAll(workspace, { onDone } = {}) {
  const targets = haltTargets(workspace);
  if (!targets.length) return;
  const results = await Promise.allSettled(targets.map((s) => workspaceRequest(`/api/workspace/sessions/${encodeURIComponent(s.id)}/interrupt`, {})));
  const failed = results.filter((r) => r.status === 'rejected').length;
  const stopped = targets.length - failed;
  onDone && onDone();
  if (failed) toast({ tone: 'error', title: `${failed} of ${targets.length} sessions did not stop`, body: 'Open the Workspace and stop them there.', action: { label: 'Open the Workspace', onClick: () => { location.hash = '#/workspace'; } } });
  else toast({ tone: 'ok', title: stopped === 1 ? '1 session stopped where it was' : `${stopped} sessions stopped where they were`, body: 'Nothing is lost: send a message to one to go on.' });
}
