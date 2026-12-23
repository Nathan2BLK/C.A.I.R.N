// Live data of the Workspace: the tools and sessions (refreshed while the screen is open), one session as it
// runs (the folded state, then each new event through a long poll), and the actions on a session.
// Shared by the Workspace screen and by Team › Create (the coach's chat on the page).
import { useEffect, useRef, useState } from '../vendor/preact-htm.mjs';
import { apiMode, workspaceRequest } from '../lib/api.mjs';
import { applyEvent } from '../lib/workspace-events.mjs';
import { toast } from './toast.mjs';

const LIST_REFRESH_MS = 2500;

/** The tools and sessions; refreshed every few seconds while the screen is open (local, cheap). */
export function useWorkspace() {
  const [res, setRes] = useState({ status: 'loading', data: null, error: null });
  const [tick, setTick] = useState(0);
  const lastText = useRef(null);
  useEffect(() => {
    let alive = true;
    let timer = null;
    const load = async () => {
      try {
        const env = await workspaceRequest('/api/workspace');
        // The same answer as last time changes nothing on screen: with many sessions that is most of them.
        const text = JSON.stringify(env.data);
        if (alive && text !== lastText.current) { lastText.current = text; setRes({ status: 'ready', data: env.data, error: null, at: env.generatedAt }); }
        else if (alive) setRes((r) => (r.error || r.status !== 'ready' ? { ...r, status: 'ready', error: null } : r));
      } catch (error) {
        if (alive) setRes((r) => ({ status: r.data ? 'ready' : 'error', data: r.data, error }));
      }
      if (alive && apiMode().mode !== 'mock' && !document.hidden) timer = setTimeout(load, LIST_REFRESH_MS);
    };
    load();
    const onVisible = () => { if (!document.hidden) { clearTimeout(timer); load(); } };
    document.addEventListener('visibilitychange', onVisible);
    return () => { alive = false; clearTimeout(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, [tick]);
  return { ...res, reload: () => setTick((n) => n + 1) };
}

/** One session, live: the folded state, then every new event through a long poll. */
export function useSession(id) {
  const stateRef = useRef(null);
  const [, setVersion] = useState(0);
  const [status, setStatus] = useState('loading');
  const [error, setError] = useState(null);
  const [summary, setSummary] = useState(null);
  const [reloadKey, setReloadKey] = useState(0);
  useEffect(() => {
    if (!id) return undefined;
    let alive = true;
    stateRef.current = null;
    setStatus('loading');
    const path = `/api/workspace/sessions/${encodeURIComponent(id)}`;
    const run = async () => {
      try {
        const env = await workspaceRequest(path);
        if (!alive) return;
        stateRef.current = env.data.state;
        setSummary(env.data.summary);
        setStatus('ready');
        setVersion((v) => v + 1);
        if (apiMode().mode === 'mock') return;
        let live = env.data.summary.live;
        while (alive && live) {
          const page = await workspaceRequest(`${path}/events?after=${stateRef.current.lastSeq}&wait=20000`);
          if (!alive) return;
          if (page.data.reset) { setReloadKey((k) => k + 1); return; }
          for (const event of page.data.events) applyEvent(stateRef.current, event);
          if (page.data.events.length) setVersion((v) => v + 1);
          live = page.data.live || page.data.events.length > 0;
        }
        if (alive) {
          const after = await workspaceRequest(path);
          if (alive) { stateRef.current = after.data.state; setSummary(after.data.summary); setVersion((v) => v + 1); }
        }
      } catch (err) {
        if (alive) { setError(err); setStatus(stateRef.current ? 'ready' : 'error'); }
      }
    };
    run();
    return () => { alive = false; };
  }, [id, reloadKey]);
  const state = stateRef.current;
  const live = Boolean(state) && (summary?.live || (['working', 'needs-you', 'ready', 'starting'].includes(state.status) && !state.endReason));
  return { state, summary, status, error, live, reload: () => setReloadKey((k) => k + 1) };
}

/**
 * The actions of one session (prompt, answer, interrupt, stop, continue, settings, switch, forget).
 * `act(verb, body, label)` resolves true when it worked; a failure is a toast that says what did not work.
 */
export function useSessionActions(id, { onChanged, reload, onForgotten, onSwitched } = {}) {
  const [busy, setBusy] = useState(null);
  const act = async (verb, body = {}, label = verb) => {
    setBusy(verb);
    try {
      const env = await workspaceRequest(`/api/workspace/sessions/${encodeURIComponent(id)}/${verb}`, body);
      onChanged && onChanged();
      if (verb === 'continue' || env.data?.woken) reload && reload();
      if (verb === 'switch') onSwitched && onSwitched(env.data.session);
      if (verb === 'forget') {
        if (env.data?.kept) toast({ tone: 'info', title: 'History deleted, files kept', body: `The agent left files in this chat's folder: ${env.data.kept}`, timeout: 12000 });
        onForgotten && onForgotten();
      }
      return true;
    } catch (err) {
      // The session's separate copy still holds work: say so and offer the confirmation right here.
      if (verb === 'forget' && err.code === 'copy_has_work' && body.discard !== true) {
        toast({ tone: 'warn', title: 'Not deleted: its separate copy still holds work', body: err.message, timeout: 30000,
          action: { label: 'Delete the history, the copy and its work', onClick: () => { act('forget', { ...body, discard: true }, label); } } });
        return false;
      }
      toast({ tone: 'error', title: `${label} did not work`, body: err.message });
      return false;
    } finally {
      setBusy(null);
    }
  };
  return { act, busy };
}
