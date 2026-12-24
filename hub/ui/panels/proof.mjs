// Control panel slot "proof": the last answers of the sessions, set against what each session shows.
// The verdicts come from lib/proof.mjs (fixed rules, already on every row of GET /api/workspace); this panel
// only counts them and leads to the session. It sets nothing.
import { html, useEffect, useState } from '../vendor/preact-htm.mjs';
import { apiMode, workspaceRequest } from '../lib/api.mjs';
import { href } from '../lib/router.mjs';
import { plural } from '../lib/format.mjs';
import { sessionName, toolName } from '../lib/model-workspace.mjs';
import { PROOF_LIMITS, VERDICT_WORDS, proofTally } from '../lib/proof.mjs';
import { stuckSessions } from '../lib/rounds.mjs';
import { Readout, ReadoutRow } from '../components/control-panel.mjs';
import { Badge } from '../components/badge.mjs';
import { Skeleton } from '../components/states.mjs';

const REFRESH_MS = 5000;
const TONE = { contradicted: 'error', unverified: 'warn', proved: 'ok' };

// One reader for the tile, the page and the signal, which are often on screen together.
const shared = { sessions: undefined, subs: new Set(), timer: null, run: 0 };
async function read(run) {
  let sessions = shared.sessions;
  try { sessions = (await workspaceRequest('/api/workspace')).data.sessions || []; } catch { if (sessions === undefined) sessions = null; }
  if (run !== shared.run || !shared.subs.size) return;
  shared.sessions = sessions;
  shared.subs.forEach((set) => set(sessions));
  if (apiMode().mode !== 'mock') shared.timer = setTimeout(() => read(run), REFRESH_MS);
}

/** The sessions of the Workspace: undefined while the first answer is on its way, null when it cannot be read. */
function useSessions() {
  const [sessions, setSessions] = useState(shared.sessions);
  useEffect(() => {
    shared.subs.add(setSessions);
    if (shared.subs.size === 1) { shared.run += 1; read(shared.run); } else setSessions(shared.sessions);
    return () => {
      shared.subs.delete(setSessions);
      if (!shared.subs.size) { clearTimeout(shared.timer); shared.timer = null; shared.run += 1; }
    };
  }, []);
  return sessions;
}

function Rows({ rows }) {
  return html`<ul class="ctl-rows">
    ${rows.map((r) => html`<li key=${r.id}><a class="ctl-row cp-proof-row" href=${href('workspace', r.id)}>
      <span class="ctl-row-main"><span class="ctl-row-name">${sessionName(r.session)}</span><span class="ctl-row-line" title=${r.text}>${r.text}</span></span>
      <span class="ctl-row-side"><${Badge} tone=${TONE[r.verdict]}>${VERDICT_WORDS[r.verdict]}</${Badge}><span class="ctl-row-meta">${toolName(r.session.tool)}</span></span>
    </a></li>`)}
  </ul>`;
}

function Figures({ tally }) {
  const { count } = tally;
  return html`<${ReadoutRow} label="Last answers of your sessions">
    <${Readout} label="Proved" value=${String(count.proved)} hint="the check ran and passed" />
    <${Readout} label="Not verified" value=${String(count.unverified)} tone=${count.unverified ? 'warn' : null} hint="Cairn cannot tell" />
    <${Readout} label="Contradicted" value=${String(count.contradicted)} tone=${count.contradicted ? 'error' : null} hint="the session shows otherwise" />
  </${ReadoutRow}>`;
}

const EMPTY = 'No session ended on a claim yet. When an agent says "tests pass" or "done", the verdict shows here.';

function Tile() {
  const sessions = useSessions();
  if (sessions === undefined) return html`<${Skeleton} lines=${3} />`;
  if (sessions === null) return html`<p class="ctl-quiet">The sessions cannot be read right now.</p>`;
  const tally = proofTally(sessions);
  if (!tally.total) return html`<p class="ctl-quiet">${EMPTY}</p>`;
  const rows = tally.rows.slice(0, 3);
  return html`<${Figures} tally=${tally} />
    ${rows.length ? html`<${Rows} rows=${rows} />` : html`<p class="ctl-quiet">Every last answer that made a claim is proved by its session.</p>`}
    ${tally.rows.length > rows.length ? html`<p class="ctl-more"><a class="card-link" href=${`${href('control')}/proof`}>${tally.rows.length - rows.length} more</a></p>` : null}`;
}

function Page() {
  const sessions = useSessions();
  if (sessions === undefined) return html`<${Skeleton} lines=${5} />`;
  if (sessions === null) return html`<p class="ctl-quiet">The sessions cannot be read right now.</p>`;
  const tally = proofTally(sessions);
  return html`<div class="cp-proof-page">
    <section class="card"><div class="card-body cp-proof-body">
      ${tally.total ? html`<${Figures} tally=${tally} />` : html`<p class="ctl-quiet">${EMPTY}</p>`}
      ${tally.rows.length ? html`<${Rows} rows=${tally.rows} />` : null}
    </div></section>
    <section class="card" aria-labelledby="cp-proof-limits"><div class="card-body cp-proof-body">
      <h2 class="card-title" id="cp-proof-limits">What Cairn can and cannot see</h2>
      <ul class="cp-proof-limits">${PROOF_LIMITS.map((line) => html`<li key=${line}>${line}</li>`)}</ul>
    </div></section>
  </div>`;
}

const cut = (name) => (name.length > 48 ? `${name.slice(0, 47).trimEnd()}…` : name);

// A contradicted answer asks for the person ("not verified" is common and stays a figure on the tile), and so does
// an agent that keeps failing to repair the same check: it may still be spending, so it comes first.
function useSignal() {
  const sessions = useSessions();
  const bad = proofTally(sessions).rows.filter((r) => r.verdict === 'contradicted');
  const stuck = stuckSessions(sessions);
  const contradicted = `${plural(bad.length, 'answer')} contradicted by what the session shows`;
  if (stuck.length) {
    const [first] = stuck;
    const text = stuck.length === 1 ? `"${first.rounds.command}" failed ${first.rounds.runs} times in "${cut(sessionName(first))}", with changes in between` : `${stuck.length} sessions keep failing to repair the same check`;
    return { tone: 'warn', text: bad.length ? `${text}. Also ${contradicted}` : text, href: stuck.length === 1 ? href('workspace', first.id) : href('workspace') };
  }
  if (!bad.length) return null;
  // One: straight to that session. Several: the page that lists them.
  return { tone: 'warn', text: contradicted, href: bad.length === 1 ? href('workspace', bad[0].id) : `${href('control')}/proof` };
}

export default {
  id: 'proof',
  title: 'Proof of done',
  lede: 'What your agents said at the end of a task, set against what their session shows.',
  icon: 'check',
  Tile,
  Page,
  useSignal,
};
