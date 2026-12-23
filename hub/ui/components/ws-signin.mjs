// Are the AI tools signed in, and signing in again from Cairn. The sign-in is the tool's own: Cairn starts its
// login command and shows the address and code it prints; it never asks for a password or token
// (core/workspace/signin.mjs). Asked only by the screens that show it, after they are drawn.
//   <SignInCard />          every tool, in the guided setup and Setup › Your tools
//   <SignInNotice ids />    only the signed-out tools among `ids`, in the Workspace
import { html, useEffect, useRef, useState } from '../vendor/preact-htm.mjs';
import { workspaceRequest } from '../lib/api.mjs';
import { signInRow, signedOutTools } from '../lib/model-signin.mjs';
import { Button, CopyButton } from './controls.mjs';
import { Icon, Waymark } from './icons.mjs';
import { Skeleton } from './states.mjs';
import { toast } from './toast.mjs';

const POLL_MS = 1500;
const BASE = '/api/workspace/signin';

/** The sign-in state of the tools: { status, rows, act(id, verb, body), busy, reload }. */
export function useSignIns({ skip = false } = {}) {
  const [st, setSt] = useState({ status: 'loading', rows: [], error: null });
  const [busy, setBusy] = useState([]); // '<tool>:<verb>' of each request under way (Check all runs several)
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const put = (row) => { if (alive.current) setSt((s) => ({ ...s, rows: s.rows.map((r) => (r.id === row.id ? row : r)) })); };
  const reload = async () => {
    try {
      const env = await workspaceRequest(BASE);
      if (alive.current) setSt({ status: 'ready', rows: env.data.tools, error: null });
    } catch (error) { if (alive.current) setSt((s) => ({ ...s, status: 'error', error })); }
  };
  useEffect(() => { if (!skip) reload(); }, [skip]);

  const waiting = st.rows.filter((row) => row.job?.state === 'waiting').map((row) => row.id).join(' ');
  useEffect(() => {
    if (!waiting) return undefined;
    const timer = setInterval(() => {
      for (const id of waiting.split(' ')) {
        workspaceRequest(`${BASE}/${id}`).then((env) => {
          put(env.data.tool);
          if (alive.current && env.data.tool.job?.state === 'done') toast({ tone: 'ok', title: `${env.data.tool.name} is signed in` });
        }).catch(() => { /* the hub restarts: asked again */ });
      }
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [waiting]);

  const act = async (id, verb, body = {}) => {
    const key = `${id}:${verb}`;
    setBusy((b) => [...b, key]);
    try {
      put((await workspaceRequest(`${BASE}/${id}/${verb}`, body)).data.tool);
      if (verb === 'cancel') await reload();
    } catch (error) { toast({ tone: 'error', title: 'That did not work', body: error.message }); }
    if (alive.current) setBusy((b) => b.filter((k) => k !== key));
  };
  return { ...st, act, busy, reload };
}

function Row({ row, act, busy, renew = false }) {
  const m = signInRow(row);
  const is = (verb) => busy.includes(`${m.id}:${verb}`);
  return html`<li class="sgn-row" data-phase=${m.phase}>
    <${Waymark} kind=${m.kind} size=${16} />
    <div class="sgn-text">
      <p class="sgn-name"><strong>${m.name}</strong> <span class="small muted" role="status">${m.word}</span></p>
      <p class="small muted">${m.text}</p>
      ${m.code ? html`<p class="sgn-code"><span class="small muted">Code</span> <code>${m.code}</code> <${CopyButton} text=${m.code} label="Copy the code" /></p>` : null}
      ${m.phase === 'waiting' && m.url ? html`<p class="small"><a class="sgn-link" href=${m.url} target="_blank" rel="noopener noreferrer"><${Icon} name="external" size=${12} /> ${m.useCode ? 'Open the page' : 'Nothing opened? Open the sign-in page'}</a></p>` : null}
      ${m.phase === 'failed' ? html`<p class="small muted">Or run it yourself in a terminal: <code>${m.command}</code> <${CopyButton} text=${m.command} label="Copy the command" /></p>` : null}
    </div>
    <div class="sgn-acts">
      ${m.act === 'signin' ? html`<${Button} size="sm" variant="primary" busy=${is('start')} onClick=${() => act(m.id, 'start', { again: m.again })}>${m.again ? 'Sign out and in again' : 'Sign in'}</${Button}>` : null}
      ${renew && m.phase === 'idle' && row.state === 'in' && row.canSignIn ? html`<${Button} size="sm" variant="ghost" busy=${is('start')} onClick=${() => act(m.id, 'start')}>Sign in again</${Button}>` : null}
      ${m.act === 'check' ? html`<${Button} size="sm" variant="secondary" icon="refresh" busy=${is('check')} onClick=${() => act(m.id, 'check')}>Check</${Button}>` : null}
      ${m.phase === 'waiting' ? html`<${Button} size="sm" variant="ghost" busy=${is('cancel')} onClick=${() => act(m.id, 'cancel')}>Cancel</${Button}>` : null}
      ${m.canUseCode && ((m.phase === 'failed' && m.act) || (m.phase === 'waiting' && !m.useCode)) ? html`<${Button} size="sm" variant="ghost" onClick=${() => act(m.id, 'start', { useCode: true })}>Use a code instead</${Button}>` : null}
    </div>
  </li>`;
}

/** Every tool with its sign-in. */
export function SignInCard({ title = 'Are they signed in?' }) {
  const s = useSignIns();
  if (s.status === 'ready' && !s.rows.length) return null;
  return html`<section class="sgn-card" aria-labelledby="sgn-title">
    <header class="sgn-head"><h3 id="sgn-title">${title}</h3>
      ${s.status === 'ready' ? html`<${Button} size="sm" variant="ghost" icon="refresh" onClick=${() => Promise.all(s.rows.map((row) => s.act(row.id, 'check')))}>Check all</${Button}>` : null}</header>
    <p class="small muted">Cairn runs your sessions through each tool’s command line, with the tool’s own sign-in. A tool that is signed out can sign in from here: its page opens in your browser. Cairn never sees your password or token.</p>
    ${s.status === 'loading' ? html`<${Skeleton} lines=${2} label="Asking your tools" />` : null}
    ${s.status === 'error' ? html`<p class="small muted">Your tools could not be asked: ${s.error.message} <button type="button" class="link-btn" onClick=${s.reload}>Try again</button></p>` : null}
    ${s.rows.length ? html`<ul class="sgn-list">${s.rows.map((row) => html`<${Row} key=${row.id} row=${row} act=${s.act} busy=${s.busy} />`)}</ul>` : null}
  </section>`;
}

/**
 * The signed-out tools among `ids`, or nothing. `refused`: a session of theirs was just refused, so it shows even
 * when the tool itself says it is signed in (an expired sign-in): signing in again is offered. `onReady` + `readyLabel`: what to offer once signed in.
 */
export function SignInNotice({ ids, refused = false, onReady = null, readyLabel = 'Try again' }) {
  const s = useSignIns();
  const shown = useRef(new Set());
  if (s.status !== 'ready') return null;
  for (const row of refused ? s.rows.filter((r) => ids.includes(r.id)) : signedOutTools(s.rows, ids)) shown.current.add(row.id);
  // A tool that was signed out stays here once signed in, so the person sees that it worked.
  const rows = s.rows.filter((row) => ids.includes(row.id) && shown.current.has(row.id));
  if (!rows.length) return null;
  const ready = rows.every((row) => row.state === 'in');
  return html`<section class="sgn-card is-notice" aria-label="Sign-in">
    <ul class="sgn-list">${rows.map((row) => html`<${Row} key=${row.id} row=${row} renew=${refused && row.job?.state !== 'done'} act=${s.act} busy=${s.busy} />`)}</ul>
    ${ready && onReady ? html`<div class="sgn-foot"><${Button} size="sm" variant="primary" icon="play" onClick=${onReady}>${readyLabel}</${Button}></div>` : null}
  </section>`;
}
