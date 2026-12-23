// Side by side: the same request done by several tools or models, each on its own copy (core/workspace/compare.mjs).
// One card per result (state, time, files, cost, check, answer), then every changed file with each version, so the
// person keeps one result or pieces of several. Nothing is ranked. Also the list of past comparisons, with what the
// person's own choices say, never read from too few of them.
import { html, useEffect, useRef, useState } from '../vendor/preact-htm.mjs';
import { apiMode, workspaceRequest } from '../lib/api.mjs';
import { folderName, stateMeta } from '../lib/model-workspace.mjs';
import { allOf, CHECK_WORDS, decisionWords, isMixed, kindLabel, picksOf, runCost, runName, runState, TASK_KINDS, timeWords } from '../lib/model-ws-compare.mjs';
import { careWord } from '../lib/workspace-places.mjs';
import { fmtInt, plural, relTime } from '../lib/format.mjs';
import { useNow } from '../lib/hooks.mjs';
import { Markdown } from './brain-markdown.mjs';
import { Button } from './controls.mjs';
import { DiffView } from './diff.mjs';
import { Icon, Waymark } from './icons.mjs';
import { Notice } from './page.mjs';
import { EmptyState, ErrorState, Skeleton } from './states.mjs';
import { toast } from './toast.mjs';
import { LandingLine } from './ws-landing.mjs';
import { Questions } from './ws-overview.mjs';
import { SignInNotice } from './ws-signin.mjs';

const REFRESH_MS = 2000;
const base = (id) => `/api/workspace/comparisons/${encodeURIComponent(id)}`;
const sessionHref = (id) => `#/workspace/${encodeURIComponent(id)}`;

/** One comparison, read again while something still runs. */
function useComparison(id) {
  const [res, setRes] = useState({ status: 'loading', data: null, error: null });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true; let timer = null;
    const load = async () => {
      let next = null;
      try { next = (await workspaceRequest(base(id))).data.comparison; if (alive) setRes({ status: 'ready', data: next, error: null }); } catch (error) { if (alive) setRes((r) => ({ status: r.data ? 'ready' : 'error', data: r.data, error })); }
      const moving = next ? next.working || next.check?.running || next.runs.some((run) => run.status === 'starting') : false;
      if (alive && !document.hidden && (moving || !next) && apiMode().mode !== 'mock') timer = setTimeout(load, REFRESH_MS);
    };
    load();
    const onVisible = () => { if (!document.hidden) { clearTimeout(timer); load(); } };
    document.addEventListener('visibilitychange', onVisible);
    return () => { alive = false; clearTimeout(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, [id, tick]);
  return { ...res, set: (data) => setRes({ status: 'ready', data, error: null }), reload: () => setTick((n) => n + 1) };
}

function Head({ listButton, title, children, actions }) {
  return html`<header class="ws-bar">
    <a class="ws-bar-back" href="#/workspace" aria-label="Back to the first screen"><${Icon} name="arrowLeft" size=${16} /></a>
    <span class="ws-bar-list">${listButton}</span>
    <div class="ws-bar-text"><h2 id="wcmp-title" class="ws-title">${title}</h2><p class="ws-bar-meta">${children}</p></div>
    <div class="ws-bar-actions">${actions}</div>
  </header>`;
}

/** The figures of one result. What a tool does not report is said, never guessed. */
function Figures({ run, plan }) {
  const files = run.files ?? [];
  const add = files.reduce((n, f) => n + (f.add ?? 0), 0); const del = files.reduce((n, f) => n + (f.del ?? 0), 0);
  const count = run.later ? run.touched : files.length + (run.more ?? 0);
  const check = run.check;
  return html`<dl class="wcmp-figures">
    <div><dt>Worked</dt><dd>${timeWords(run.ms) ?? 'Not started'}${run.waitedMs > 5000 ? html`<small title="Not counted: the time it waited for your answers">+ ${timeWords(run.waitedMs)} waiting for you</small>` : null}</dd></div>
    ${plan ? null : html`<div><dt>Changed</dt><dd>${run.later ? (count ? `${plural(count, 'file')} so far` : 'Nothing yet') : !run.known ? 'Cairn could not check' : !run.exists && run.facts ? plural(run.facts.files, 'file') : count ? html`${plural(count, 'file')}<small><span class="diff-stat-add">+${fmtInt(add)}</span> <span class="diff-stat-del">−${fmtInt(del)}</span></small>` : 'No file'}</dd></div>`}
    <div><dt>Used</dt><dd>${runCost(run) ?? html`<span class="wcmp-none">Not reported</span>`}</dd></div>
    ${check ? html`<div><dt>Your check</dt><dd class=${`wcmp-check is-${check.status}`}><${Waymark} kind=${{ passed: 'ok', failed: 'problem', timeout: 'problem', error: 'problem' }[check.status] ?? 'pending'} size=${12} />${CHECK_WORDS[check.status] ?? check.status}${Number.isFinite(check.ms) ? html`<small>in ${timeWords(check.ms)}</small>` : null}</dd></div>` : null}
  </dl>`;
}

function RunCard({ run, comparison: c, act, busy, landed }) {
  const state = runState(run);
  const [open, setOpen] = useState(false);
  const tall = (run.answer ?? '').length > 700;
  const pending = (run.files ?? []).filter((f) => f.pending).length;
  const kept = c.decision && !c.decision.undone && (c.decision.whole === run.key || (c.decision.picks ?? []).some((p) => p.run === run.key));
  const retry = () => act('retry', { run: run.key }, null);
  return html`<li class=${`wcmp-card ${kept ? 'is-kept' : ''} ${run.asks ? 'is-asking' : ''}`} aria-label=${runName(run)}>
    <header class="wcmp-card-head">
      <h3>${run.name}${run.modelName ? html`<small>${run.modelName}</small>` : run.usedModel ? html`<small>${run.usedModel}</small>` : null}</h3>
      <span class="wcmp-state"><${Waymark} kind=${state.waymark} size=${13} />${state.word}</span>
    </header>
    <${Figures} run=${run} plan=${!c.copies} />
    ${run.signedOut ? html`<${SignInNotice} ids=${[run.tool]} refused onReady=${retry} readyLabel="Give it the task again" />` : null}
    ${state.problem && !run.signedOut ? html`<p class="wcmp-problem">${String(state.problem).slice(0, 400)}</p>` : null}
    ${state.settled && !landed && (run.signedOut || run.error || run.status === 'failed' || (run.status === 'stopped' && run.cut) || run.turnError) ? html`<${Button} size="sm" icon="refresh" busy=${busy === 'retry'} onClick=${retry}>Try ${run.name} again</${Button}>` : null}
    ${run.turns > 1 ? html`<p class="ws-chip-note">You sent it more messages after the task, so it had more help than the others.</p>` : null}
    ${run.answer ? html`<div class=${`wcmp-answer ${tall && !open ? 'is-cut' : ''}`} tabIndex=${tall && !open ? '0' : undefined}><${Markdown} text=${run.answer} topLevel=${4} /></div>
      ${tall ? html`<button type="button" class="link-btn" aria-expanded=${String(open)} onClick=${() => setOpen(!open)}>${open ? 'Show less' : 'Read all of it'}</button>` : null}` : null}
    ${run.check?.output ? html`<details class="wcmp-output" open=${run.check.status === 'failed'}><summary>What the check printed</summary><pre class="ws-output">${run.check.output}</pre></details>` : null}
    ${run.check?.touchedCount ? html`<p class="ws-chip-note">The check itself changed ${plural(run.check.touchedCount, 'file')} on this copy: ${run.check.touched.slice(0, 4).join(', ')}.</p>` : null}
    <footer class="wcmp-card-foot">
      ${run.session ? html`<a class="btn btn-ghost btn-sm" href=${sessionHref(run.session)}>Open its session</a>` : null}
      ${kept ? html`<span class="wcmp-kept"><${Icon} name="check" size=${13} />${c.decision.prefer ? 'You preferred this one' : c.decision.whole ? 'In your folder' : 'Partly in your folder'}</span>`
        : c.copies ? (pending && !landed ? html`<${Button} size="sm" variant="secondary" disabled=${run.working || Boolean(busy) || c.check?.running} title=${run.working ? 'Wait for it to finish, or stop it.' : null} onClick=${() => act('keep', { picks: [{ run: run.key }] }, run)}>Keep all of this one</${Button}>` : null)
          : run.answer && !run.working ? html`<${Button} size="sm" disabled=${Boolean(busy)} onClick=${() => act('decide', { prefer: run.key }, null)}>I prefer this answer</${Button}>` : null}
    </footer>
  </li>`;
}

/** The person's own check, run on every copy. It executes what the agents wrote: said before, and one click each time. */
function CheckForm({ comparison: c, act, busy }) {
  const [command, setCommand] = useState(c.check?.command ?? '');
  const running = Boolean(c.check?.running);
  const typed = command.trim();
  const submit = (e) => { e.preventDefault(); if (typed && !running && !c.working) act('check', { command: typed, seen: true }, null); };
  return html`<form class="wcmp-checkform" onSubmit=${submit}>
    <label for="wcmp-command"><b>Check them the same way</b><span>Type the command you would run yourself. Cairn runs it on each copy, one after the other.</span></label>
    <div class="wcmp-checkrow">
      <input id="wcmp-command" class="input code" value=${command} placeholder="npm ci && npm test" spellcheck="false" autocomplete="off" maxlength="500" disabled=${running} onInput=${(e) => setCommand(e.currentTarget.value)} />
      ${running ? html`<${Button} type="button" icon="close" onClick=${() => act('stop', {}, null)}>Stop the check</${Button}>`
        : html`<${Button} type="submit" icon="play" disabled=${!typed || c.working || Boolean(busy)} busy=${busy === 'check'} title=${c.working ? 'Wait until every tool has finished, or stop them.' : null}>Run it on each copy</${Button}>`}
    </div>
    <p class="ws-chip-note"><b>This runs the code the agents just wrote, with your rights on this computer.</b> Look at the changes first if you are not sure. Copies start without installed packages or .env files. It stops after ${c.checkMinutes} minutes per copy.</p>
  </form>`;
}

const OPS = { added: 'create', deleted: 'delete', changed: 'modify' };
/** Every version of one file, next to each other. */
function Versions({ id, row, runs }) {
  const [res, setRes] = useState(null);
  useEffect(() => {
    let alive = true;
    workspaceRequest(`${base(id)}/file?path=${encodeURIComponent(row.path)}`).then((env) => alive && setRes({ data: env.data }), (error) => alive && setRes({ error }));
    return () => { alive = false; };
  }, [id, row.path]);
  if (!res) return html`<div class="wcmp-versions"><${Skeleton} lines=${3} /></div>`;
  if (res.error) return html`<p class="wcmp-problem">${res.error.message}</p>`;
  const shown = row.alike ? runs.filter((run) => res.data.versions[run.key]).slice(0, 1) : runs;
  return html`<div class="wcmp-versions" data-count=${shown.length}>
    ${shown.map((run) => {
      const v = res.data.versions[run.key];
      return html`<div key=${run.key} class="wcmp-version">
        ${!v ? html`<p class="wcmp-untouched"><b>${runName(run)}</b> did not change this file.</p>`
          : html`<${DiffView} changes=${[{ path: row.alike ? 'the same way in every result' : runName(run), op: OPS[v.change] ?? 'modify', lines: v.lines.map((l) => (l.type === 'gap' ? { type: 'ctx', text: '⋯' } : l)) }]} />
            ${v.binary ? html`<p class="ws-chip-note">Not text: open it on the copy to look at it.</p>` : null}
            ${v.cut ? html`<p class="ws-chip-note">${fmtInt(v.cut)} more lines: open the copy to read them.</p>` : null}
            ${v.masked ? html`<p class="ws-chip-note">Something that looks like a secret is hidden here.</p>` : null}`}
      </div>`;
    })}
  </div>`;
}

/** Every changed file, with a choice of version. Nothing is chosen for the person. */
function Files({ comparison: c, choice, setChoice, locked }) {
  const [open, setOpen] = useState(null);
  const runs = c.runs.filter((run) => run.copy);
  if (!c.files.length) return null;
  const more = runs.reduce((n, run) => n + (run.more ?? 0), 0);
  return html`<section class="wcmp-files" aria-labelledby="wcmp-files-title">
    <header><h3 id="wcmp-files-title">File by file</h3><p>Open a file to read each version side by side. Pick the version you want for each file, from one result or from several.</p></header>
    <div class="wcmp-table" role="table" aria-label="Changed files and their versions" data-runs=${runs.length}>
      <div role="row" class="wcmp-row is-head"><span role="columnheader">File</span>
        ${runs.map((run) => html`<span key=${run.key} role="columnheader">${runName(run)}${locked ? null : html`<button type="button" class="link-btn" onClick=${() => setChoice(allOf(c.files, run.key))}>Choose all</button>`}</span>`)}
        <span role="columnheader">${locked ? '' : html`Leave out<button type="button" class="link-btn" onClick=${() => setChoice({})}>Clear</button>`}</span></div>
      ${c.files.map((row, n) => {
        const picked = choice[row.path] ?? null;
        return html`<div key=${row.path} role="rowgroup" class=${`wcmp-rowgroup ${open === row.path ? 'is-open' : ''}`}>
          <div role="row" class="wcmp-row">
            <span role="cell" class="wcmp-file"><button type="button" aria-expanded=${String(open === row.path)} onClick=${() => setOpen(open === row.path ? null : row.path)}><${Icon} name=${open === row.path ? 'chevronDown' : 'chevronRight'} size=${13} /><code title=${row.path}>${row.path}</code></button>
              ${row.care ? html`<span class="ws-copy-care">${careWord(row.care)}</span>` : null}${row.alike ? html`<span class="ws-tag">same in ${Object.keys(row.versions).length === runs.length ? 'all' : Object.keys(row.versions).length}</span>` : null}</span>
            ${runs.map((run) => {
              const v = row.versions[run.key];
              if (!v) return html`<span key=${run.key} role="cell" class="wcmp-cell is-none">Not changed</span>`;
              const size = v.change === 'deleted' ? 'Deleted' : v.binary ? 'Not text' : html`<span class="diff-stat-add">+${fmtInt(v.add ?? 0)}</span> <span class="diff-stat-del">−${fmtInt(v.del ?? 0)}</span>`;
              return html`<span key=${run.key} role="cell" class=${`wcmp-cell ${picked === run.key ? 'is-picked' : ''}`}>${locked || !v.pending ? html`<span>${size}${!v.pending ? html` <small>in your folder</small>` : null}</span>`
                : html`<label><input type="radio" name=${`wcmp-${n}`} checked=${picked === run.key} aria-label=${`${row.path}: keep the version of ${runName(run)}`} onChange=${() => setChoice({ ...choice, [row.path]: run.key })} /><span>${size}</span></label>`}</span>`;
            })}
            <span role="cell" class="wcmp-cell">${locked ? null : html`<label><input type="radio" name=${`wcmp-${n}`} checked=${!picked} aria-label=${`${row.path}: leave it out`} onChange=${() => setChoice({ ...choice, [row.path]: null })} /><span class="wcmp-none">None</span></label>`}</span>
          </div>
          ${open === row.path ? html`<${Versions} id=${c.id} row=${row} runs=${runs} />` : null}
        </div>`;
      })}
    </div>
    ${more ? html`<p class="ws-chip-note">Only the first files of each result are listed. “Keep all of this one” brings all of them.</p>` : null}
  </section>`;
}

/** Copies stay until the person says otherwise: what is lost is said first, and it takes a second click. */
function Copies({ comparison: c, act, busy }) {
  const [warn, setWarn] = useState(null);
  const left = c.runs.filter((run) => run.exists);
  if (!c.copies || !left.length) return null;
  const go = async (discard) => { const error = await act('copies', { action: 'remove', discard }, null, true); setWarn(error?.code === 'copy_has_work' ? error.message : null); };
  return html`<div class="wcmp-copies">
    ${warn ? html`<div class="ws-copybar-confirm" role="alert"><p><b>${warn}</b></p>
        <${Button} size="sm" variant="danger" busy=${busy === 'copies'} onClick=${() => go(true)}>Delete the copies and that work</${Button}>
        <${Button} size="sm" variant="ghost" onClick=${() => setWarn(null)}>Keep them</${Button}></div>`
      : html`<p>The ${left.length === 1 ? 'copy stays' : `${left.length} copies stay`} on this computer until you remove ${left.length === 1 ? 'it' : 'them'}. The sessions keep their history either way.</p>
        <${Button} size="sm" variant="ghost" disabled=${c.live || Boolean(busy)} busy=${busy === 'copies'} title=${c.live ? 'End the sessions first (End all).' : null} onClick=${() => go(false)}>Remove the copies…</${Button}>`}
  </div>`;
}

export function CompareView({ id, sessions = [], projects = [], faces, listButton, onChanged }) {
  const res = useComparison(id);
  const now = useNow(30000);
  const [busy, setBusy] = useState(null);
  const [choice, setChoice] = useState({});
  const [look, setLook] = useState(null); // files to look at before they land, with the picks that wait
  const lookBox = useRef(null);
  useEffect(() => { if (look) lookBox.current?.focus(); }, [look]);
  const c = res.data;
  if (res.status === 'loading') return html`<section class="ws-main"><div class="ws-pad"><${Skeleton} lines=${8} block /></div></section>`;
  if (!c) return res.error?.status === 404
    ? html`<section class="ws-main"><div class="ws-pad"><${EmptyState} icon="route" title="Cairn does not keep this comparison" body="It was taken off the list, or made with an earlier version. Its sessions are still in the list." action=${html`<a class="btn btn-secondary btn-md" href="#/workspace/comparisons">All comparisons</a>`} /></div></section>`
    : html`<section class="ws-main"><div class="ws-pad"><${ErrorState} error=${res.error} onRetry=${res.reload} what="this comparison" /></div></section>`;

  /** One action. Resolves to the error when it was refused (shown here unless `quiet`), else to null. */
  const act = async (verb, body, run, quiet = false) => {
    setBusy(verb);
    try {
      const { data } = await workspaceRequest(`${base(id)}/${verb}`, body);
      res.set(data.comparison); setLook(null);
      if (verb === 'keep') {
        setChoice({});
        toast({ tone: 'ok', title: `In ${folderName(c.folder)}`, body: `${plural(data.comparison.brought, 'changed file')}, for you to review and save. ${data.comparison.undoWhy ?? 'Undo is on this page.'}` });
      }
      if (['retry', 'check', 'stop'].includes(verb)) res.reload();
      onChanged && onChanged();
      return null;
    } catch (error) {
      if (verb === 'keep' && error.code === 'copy_needs_look') setLook({ message: error.message, body, name: run ? runName(run) : null });
      else if (!quiet || error.code !== 'copy_has_work') toast({ tone: 'error', title: verb === 'keep' ? 'Nothing was brought to your folder' : 'That did not work', body: error.message, timeout: 15000 });
      return error;
    } finally { setBusy(null); }
  };
  const landed = c.decision?.landing?.state === 'landed';
  const picks = picksOf(c.files, choice);
  const count = picks.reduce((n, p) => n + p.paths.length, 0);
  const nameOf = (key) => runName(c.runs.find((run) => run.key === key));
  const [title, ...rest] = c.task.split('\n');
  const mine = sessions.filter((s) => c.runs.some((run) => run.session === s.id));
  const settled = !c.working;
  return html`<section class="ws-main wcmp" aria-labelledby="wcmp-title">
    <${Head} listButton=${listButton} title=${title || 'Comparison'}
      actions=${html`${c.live ? html`<${Button} size="sm" busy=${busy === 'stop'} onClick=${() => act('stop', {}, null)}>${c.working ? 'Stop all' : 'End all'}</${Button}>` : null}<a class="btn btn-ghost btn-sm" href="#/workspace/comparisons">All comparisons</a>`}>
      <span>${c.copies ? `${c.runs.length} results, each on its own copy of ${folderName(c.folder)}` : `${c.runs.length} answers${c.folder ? ` about ${folderName(c.folder)}` : ''}`}, ${relTime(c.at, now)}</span></${Head}>
    <div class="wcmp-scroll">
      ${rest.join('').trim() ? html`<details class="wcmp-task"><summary>The whole request</summary><pre class="ws-output">${c.task}</pre></details>` : null}
      ${c.decision ? html`<div class="wcmp-decision" role="status"><p><${Icon} name="check" size=${15} /><b>${decisionWords(c)}</b></p>
        ${c.decision.landing ? html`<${LandingLine} landing=${c.decision.landing} onChanged=${res.reload} />` : null}
        ${landed && !c.decision.whole ? html`<p class="ws-chip-note">These pieces were made apart from each other: check that they work together in your folder before you save them.</p>` : null}</div>` : null}
      <${Questions} sessions=${mine} projects=${projects} faces=${faces} onChanged=${() => { onChanged && onChanged(); res.reload(); }} />
      <ul class="wcmp-cards" data-runs=${c.runs.length}>${c.runs.map((run) => html`<${RunCard} key=${run.key} run=${run} comparison=${c} act=${act} busy=${busy} landed=${landed} />`)}</ul>
      ${look ? html`<div class="ws-copybar-confirm wcmp-look" role="alert" tabIndex="-1" ref=${lookBox}>
        <p>${look.message}</p>
        <${Button} size="sm" variant="primary" busy=${busy === 'keep'} onClick=${() => act('keep', { ...look.body, confirm: true }, null)}>I looked: bring ${look.name ? 'everything' : 'them'}</${Button}>
        <${Button} size="sm" variant="ghost" onClick=${() => setLook(null)}>Not now</${Button}></div>` : null}
      ${c.copies && c.runs.some((run) => run.exists) && !landed ? html`<${CheckForm} comparison=${c} act=${act} busy=${busy} />` : null}
      ${settled ? html`<${Files} comparison=${c} choice=${choice} setChoice=${setChoice} locked=${landed || Boolean(c.check?.running)} />` : html`<p class="ws-chip-note">The files appear side by side once every tool has finished.</p>`}
      <div class="wcmp-end">
        <label class="wcmp-kind">Kind of task<select class="input field-select" value=${c.kind} onChange=${(e) => act('decide', { kind: e.currentTarget.value }, null)}>${TASK_KINDS.map((k) => html`<option key=${k.id} value=${k.id}>${k.label}</option>`)}</select></label>
        ${!c.decision && settled ? html`<${Button} size="sm" variant="ghost" busy=${busy === 'decide'} onClick=${() => act('decide', { none: true }, null)}>${c.copies ? 'Keep none of them' : 'Neither helped'}</${Button}>` : null}
      </div>
      <${Copies} comparison=${c} act=${act} busy=${busy} />
    </div>
    ${count && !landed ? html`<div class="wcmp-tray" role="region" aria-label="Your selection">
      <p><b>${plural(count, 'file')}</b> chosen: ${picks.map((p) => `${p.paths.length} from ${nameOf(p.run)}`).join(', ')}.${isMixed(picks) ? html` <span>Pieces of several results were never run together: check them once in your folder.</span>` : null}</p>
      <${Button} variant="ghost" onClick=${() => setChoice({})}>Clear</${Button}>
      <${Button} variant="primary" busy=${busy === 'keep'} disabled=${Boolean(busy)} onClick=${() => act('keep', { picks }, null)}>Bring to ${folderName(c.folder)}</${Button}></div>` : null}
  </section>`;
}

/** Past comparisons, and what the person's choices say so far. */
export function ComparisonsView({ listButton, onNew }) {
  const [res, setRes] = useState({ status: 'loading' });
  const now = useNow(30000);
  const load = () => workspaceRequest('/api/workspace/comparisons').then((env) => setRes({ status: 'ready', data: env.data }), (error) => setRes({ status: 'error', error }));
  useEffect(() => { load(); }, []);
  const start = html`<${Button} size="sm" variant="secondary" icon="plus" onClick=${() => onNew({ compare: true })}>New comparison</${Button}>`;
  const rows = res.data?.comparisons ?? []; const past = res.data?.past ?? [];
  const forget = async (row) => { try { await workspaceRequest(`${base(row.id)}/forget`, {}); load(); } catch (error) { toast({ tone: 'error', title: 'Still on the list', body: error.message, timeout: 12000 }); } };
  return html`<section class="ws-main wcmp" aria-labelledby="wcmp-title">
    <${Head} listButton=${listButton} title="Comparisons" actions=${start}><span>The same request, several tools or models, and what you kept</span></${Head}>
    <div class="wcmp-scroll">
      ${res.status === 'loading' ? html`<${Skeleton} lines=${5} />` : null}
      ${res.status === 'error' ? html`<${ErrorState} error=${res.error} onRetry=${load} what="your comparisons" />` : null}
      ${res.status === 'ready' && !rows.length ? html`<${EmptyState} icon="route" stones=${2} title="No comparison yet" body="Give the same task to two tools, or to two models of one tool. Each works on its own copy of your project; you keep one result, or pieces of each." action=${start} />` : null}
      ${past.length ? html`<section class="wcmp-past" aria-labelledby="wcmp-past-title"><h3 id="wcmp-past-title">What you kept, by kind of task</h3>
        <ul>${past.map((p) => html`<li key=${`${p.kind}${p.a.id}${p.b.id}`}><b>${kindLabel(p.kind)}</b>
          <span class="wcmp-score">${p.a.name} <b class="num">${p.a.kept}</b> · ${p.b.name} <b class="num">${p.b.kept}</b>${p.neither ? html` · neither or both <b class="num">${p.neither}</b>` : null}</span>
          <span class=${p.clear ? 'wcmp-clear' : 'wcmp-none'}>${p.says}</span></li>`)}</ul>
        <p class="ws-chip-note">These are your choices on your tasks, not a ranking of the tools. Cairn only calls it a habit when such a split would happen by chance less than once in twenty, so at least six times in a row.</p></section>` : null}
      ${rows.length ? html`<ul class="wcmp-list">${rows.map((row) => {
        const asks = row.runs.reduce((n, run) => n + run.asks, 0); const working = row.runs.some((run) => run.working);
        const kind = asks ? stateMeta('needs-you').waymark : working ? stateMeta('working').waymark : row.decision && !row.decision.undone ? 'ok' : 'pending';
        return html`<li key=${row.id}><a href=${`#/workspace/${row.id}`}>
            <${Waymark} kind=${kind} size=${14} />
            <span class="wcmp-list-text"><b>${row.task.split('\n')[0]}</b><span>${row.runs.map(runName).join(' and ')}${row.folder ? `, ${folderName(row.folder)}` : ''}, ${relTime(row.at, now)}</span></span>
            <span class="wcmp-list-end">${asks ? `${plural(asks, 'question')} for you` : working ? 'Working' : decisionWords(row) ?? 'Waits for your choice'}</span></a>
          ${row.runs.some((run) => run.copy) || working ? null : html`<${Button} size="sm" variant="ghost" onClick=${() => forget(row)}>Take off the list</${Button}>`}</li>`;
      })}</ul>` : null}
    </div>
  </section>`;
}

/** On the first screen: what the comparison will use, and the way out when the folder cannot be copied. */
export function CompareNotes({ draft }) {
  if (!draft.compare) return null;
  const noCopy = ['copy_needs_git', 'copy_needs_commit'].includes(draft.check.code);
  return html`${draft.use ? html`<p class="ws-home-hint wcmp-use"><${Icon} name="info" size=${13} /> ${draft.use}</p>` : null}
    ${!draft.cwd ? html`<p class="ws-home-hint"><${Icon} name="editor" size=${13} /> Pick a project folder to let each one do the work on its own copy. Without one, you compare their answers.</p>` : null}
    ${noCopy ? html`<${Notice} tone="info" action=${{ label: 'Compare plans only', onClick: () => draft.comparing.setPlanOnly(true) }}>Each tool needs its own copy, and this folder cannot be copied yet. You can still compare how they would do it.</${Notice}>` : null}`;
}
