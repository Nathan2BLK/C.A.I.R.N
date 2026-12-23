// Improvements: the proposals inbox. Evidence first, then exactly what would change, then a decision with preview.
import { html, useEffect, useMemo } from '../vendor/preact-htm.mjs';
import { useResource, useToolFacts } from '../lib/hooks.mjs';
import { toolNames, toolName, toolOrder, USAGE_SOURCE } from '../lib/model-tools.mjs';
import { confirmAction, runAction } from '../lib/ui.mjs';
import { href } from '../lib/router.mjs';
import { explainFinding, fmtInt, fmtPct, plural, fmtDayTime, relTime, KIND_LABEL, STATUS_LABEL } from '../lib/format.mjs';
import { proposalTitle, resultMessage, scenarioName, improvementsEmpty, proposalGone } from '../lib/model.mjs';
import { StatusBadge, Badge } from '../components/badge.mjs';
import { Button, Segmented, CommandHint } from '../components/controls.mjs';
import { DiffView } from '../components/diff.mjs';
import { EmptyState, ErrorState, Skeleton } from '../components/states.mjs';
import { thing } from '../lib/things.mjs';
import { proposalThing } from '../components/thing-kinds.mjs';
import { Icon } from '../components/icons.mjs';
import { ImCairn } from '../components/im-cairn.mjs';
import { toast } from '../components/toast.mjs';
import { PageHeader } from '../components/page.mjs';
import { Term } from '../components/term.mjs';
import { FoundPanel } from '../components/improve-found.mjs';
import { JobProgress, startJob, useJob } from '../components/quality-job.mjs';
import { improveModel, sinceAccepted } from '../lib/model-improve.mjs';

const CHECK_LABEL = { replay: 'Behaviour check', budgets: 'Size budget', unused: 'Unused part', cost: 'Cost', duplicates: 'Duplicate text', drift: 'Changed install', steering: 'Kiro loading' };
const TARGET = {
  'instruction-add': (p, where) => ({ path: '~/.cairn/packs/personal/instructions.md', effect: `Loaded by every agent in ${where}, under “Personal rules”.`, alwaysLoaded: true }),
  'skill-add': (p) => ({ path: `~/.cairn/packs/personal/skills/${p.target?.skill || 'new-skill'}/SKILL.md`, effect: 'A skill: loaded only when a task needs it, so it costs nothing on other turns.', alwaysLoaded: false }),
  note: (p) => ({ path: `~/.cairn/packs/personal/notes/${p.id}.md`, effect: 'Kept for reference. Agents do not load notes.', alwaysLoaded: false }),
};

const FILTERS = [
  { value: 'waiting', label: 'Waiting' },
  { value: 'decided', label: 'Decided' },
  { value: 'all', label: 'All' },
];

const wordCount = (s) => String(s || '').split(/\s+/).filter(Boolean).length;

/* ---------- Evidence visuals ---------- */
function PassPips({ pass, fail }) {
  const total = pass + fail;
  if (!total || total > 48) return null;
  return html`<div class="pips" role="img" aria-label=${`${pass} passed, ${fail} failed`}>
    ${Array.from({ length: total }, (_, i) => html`<span class=${`pip ${i < pass ? 'is-pass' : 'is-fail'}`}></span>`)}
  </div>`;
}

function Meter({ value, limit, label }) {
  const pct = Math.min(100, (value / limit) * 100);
  return html`<div class="meter" role="img" aria-label=${label}>
    <svg viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true">
      <rect class="meter-bg" x="0" y="0" width="100" height="10" rx="5" />
      <rect class=${`meter-fill ${pct >= 100 ? 'tone-error' : pct >= 90 ? 'tone-warn' : 'tone-accent'}`} x="0" y="0" width=${pct} height="10" rx="5" />
    </svg>
    <span class="meter-scale num"><span>0</span><span>${fmtInt(limit)} words</span></span>
  </div>`;
}

function Evidence({ p }) {
  const f = p.evidence || {};
  const e = f.evidence || {};
  const ex = explainFinding(f.check === 'replay' ? { ...f, evidence: { ...e, title: (p.scenario && p.scenario.title) || scenarioName(f.subject) } } : f);
  return html`<section class="detail-section" aria-labelledby="ev-title">
    <h3 id="ev-title" class="detail-head"><${Icon} name="search" size=${16} />Why the coach suggests this</h3>
    <div class="evidence">
      <p class="evidence-lead">${ex.text}</p>
      ${f.check === 'replay' ? html`<${PassPips} pass=${e.pass || 0} fail=${e.fail || 0} />` : null}
      ${f.check === 'budgets' ? html`<${Meter} value=${e.words} limit=${e.limit} label=${`${e.words} of ${e.limit} words`} />` : null}
      <dl class="facts facts-grid">
        <div><dt>Found by</dt><dd>${CHECK_LABEL[f.check] || f.check} <${Badge} tone=${f.severity === 'warn' ? 'warn' : 'info'}>${f.severity === 'warn' ? 'Warning' : 'Note'}</${Badge}></dd></div>
        <div><dt>About</dt><dd><code>${f.subject}</code></dd></div>
        ${(() => {
          // One sentence that adds up (critique I1): "13 of 19 cases in 5 sessions · 68%".
          const nSessions = e.sessions === undefined ? null : Array.isArray(e.sessions) ? e.sessions.length + (e.sessionsOmitted || 0) : e.sessions;
          if (e.passRate !== undefined) return html`<div><dt>Followed</dt><dd class="num">${fmtInt(e.pass || 0)} of ${plural((e.pass || 0) + (e.fail || 0), 'case')}${nSessions !== null ? ` in ${plural(nSessions, 'session')}` : ''} · ${fmtPct(e.passRate)}</dd></div>`;
          return nSessions !== null ? html`<div><dt>Sessions</dt><dd class="num">${fmtInt(nSessions)}</dd></div>` : null;
        })()}
        ${f.audit ? html`<div><dt>Audit</dt><dd>${relTime(f.audit.generated)}, last ${f.audit.days} days</dd></div>` : null}
      </dl>
      <p class="faint small">Finding <code>${f.findingId}</code>. The audit reads counts and names only, never message text.</p>
    </div>
  </section>`;
}

function Changes({ p }) {
  const facts = useToolFacts();
  const ids = facts && facts.known ? (facts.configured.length ? facts.configured : facts.present) : [];
  const t = (TARGET[p.kind] || TARGET.note)(p, ids.length ? toolNames(ids, facts.names) : 'your AI tools');
  const install = useResource('/api/install');
  // One line per tool (critique I1), only the tools found on this laptop, in the neutral order.
  const shownIds = facts && facts.known ? facts.present.map((id) => USAGE_SOURCE[id] || id) : null;
  const loadedRows = install.data && install.data.budget ? install.data.budget.harnesses
    .filter((h) => h.alwaysLoaded && (!shownIds || shownIds.includes(h.harness) || (facts.present || []).includes(h.harness))) : [];
  const loaded = toolOrder(loadedRows.map((h) => h.harness)).map((id) => loadedRows.find((h) => h.harness === id));
  const words = wordCount(p.content);
  const lines = String(p.content || '').split('\n').map((text) => ({ type: p.status === 'reverted' || p.status === 'rejected' ? 'ctx' : 'add', text }));
  const verb = p.status === 'accepted' ? 'What was written' : p.status === 'proposed' ? 'What would change' : 'What was proposed';
  return html`<section class="detail-section" aria-labelledby="ch-title">
    <h3 id="ch-title" class="detail-head"><${Icon} name="edit" size=${16} />${verb}</h3>
    <${DiffView} changes=${[{ path: t.path, op: p.kind === 'instruction-add' ? 'append' : 'create', lines }]} />
    ${p.contentTruncated ? html`<p class="faint small">Showing the first ${fmtInt(String(p.content || '').length)} of ${fmtInt(p.contentLength)} characters. The full text is in the proposal file.</p>` : null}
    <ul class="impact">
      <li><${Icon} name="info" size=${14} /><span>${t.effect}</span></li>
      ${t.alwaysLoaded ? html`<li><${Icon} name="usage" size=${14} /><span><span class="num">+${words}</span> words on every turn.${loaded.length ? html` Always-loaded text today: ${loaded.map((h, i) => html`${i ? '; ' : ''}${toolName(h.harness)} <span class="num">${fmtInt(h.alwaysLoaded.words)}</span> of <span class="num">${fmtInt(h.alwaysLoaded.limit)}</span> words`)}.` : null}</span></li>` : null}
      <li><${Icon} name="shield" size=${14} /><span>Only your personal pack changes. Shared packs and your repositories are never touched.</span></li>
    </ul>
  </section>`;
}

function History({ p }) {
  const audit = useResource('/api/audit', { skip: p.status !== 'accepted' || p.evidence?.check !== 'replay' });
  const since = sinceAccepted(p, audit.data);
  const items = [
    { at: p.created, label: 'Drafted by the coach', icon: 'spark' },
    p.decided ? { at: p.decided, label: p.status === 'rejected' ? 'Rejected' : 'Accepted', icon: p.status === 'rejected' ? 'cross' : 'check' } : null,
    p.reverted ? { at: p.reverted, label: 'Reverted', icon: 'undo' } : null,
  ].filter(Boolean);
  return html`<section class="detail-section" aria-labelledby="hi-title">
    <h3 id="hi-title" class="detail-head"><${Icon} name="clock" size=${16} />History</h3>
    <ol class="timeline">
      ${items.map((it) => html`<li><span class="timeline-node"><${Icon} name=${it.icon} size=${12} /></span><span>${it.label}</span><time class="faint num" datetime=${it.at}>${fmtDayTime(it.at)}</time></li>`)}
    </ol>
    ${since ? html`<p class="reason">${since.now === null
      ? html`The latest audit no longer reports this check as failing. It was followed ${fmtPct(since.then)} of the time when drafted.`
      : html`Followed ${fmtPct(since.now)} in the latest audit, ${fmtPct(since.then)} when drafted. The figure still counts sessions from before you accepted.`}</p>` : null}
    ${p.reason ? html`<p class="reason"><span class="faint">Reason:</span> ${p.reason}</p>` : null}
  </section>`;
}

function decide(p, verb, after) {
  const name = `proposal-${verb}`;
  return confirmAction({
    action: name,
    params: { id: p.id },
    context: { content: p.content },
    title: { accept: 'Accept this improvement', reject: 'Reject this improvement', revert: 'Revert this improvement' }[verb],
    verb: { accept: 'Accept', reject: 'Reject', revert: 'Revert' }[verb],
    tone: verb === 'accept' ? 'primary' : 'danger',
    reason: verb === 'reject' ? { label: 'Why not? This helps the coach.', placeholder: 'For example: too broad, or already covered.' } : null,
    invalidates: ['/api/proposals', '/api/overview'],
    done: (data, meta = {}) => {
      const applying = meta.then === 'install';
      toast({
        tone: 'ok', title: resultMessage(`proposal-${verb}`, data),
        body: verb === 'reject' ? null : applying ? 'Opening the preview of the apply to your tools.' : 'Apply it to your tools when you are ready; you’ll see a preview.',
        action: verb !== 'reject' && !applying ? { label: 'Apply now…', onClick: () => runAction('install') } : null,
        timeout: 8000,
      });
      after && after({ applying });
    },
  });
}

// The inbox sits under "What Cairn found": a draft opened from there, or from another screen, would open out of view.
const LOW = 0.6; // of the window: a draft that starts lower than this is brought up
function showDetail() {
  requestAnimationFrame(() => {
    const el = document.querySelector('.inbox .detail');
    if (el && el.getBoundingClientRect().top > innerHeight * LOW) el.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  });
}

function Detail({ id, asked, onNext }) {
  const res = useResource(id ? `/api/proposals/${encodeURIComponent(id)}` : null, { skip: !id });
  useEffect(() => { if (asked && res.status === 'ready') showDetail(); }, [asked && id, res.status]);
  useEffect(() => {
    const onKey = (e) => {
      if (e.target.closest('input, textarea, dialog[open]') || e.ctrlKey || e.metaKey || e.altKey || !res.data) return;
      const p = res.data;
      if (e.key === 'a' && p.status === 'proposed') { e.preventDefault(); decide(p, 'accept', onNext); }
      if (e.key === 'x' && p.status === 'proposed') { e.preventDefault(); decide(p, 'reject', onNext); }
      if (e.key === 'v' && p.status === 'accepted') { e.preventDefault(); decide(p, 'revert'); }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [res.data]);

  if (!id) return html`<div class="detail detail-empty"><${EmptyState} icon="improve" title="Pick a proposal" body="Its evidence, the exact change and your options appear here." /></div>`;
  if (res.status === 'loading' || res.status === 'idle') return html`<div class="detail" aria-busy="true"><${Skeleton} lines=${2} /><${Skeleton} block /><${Skeleton} lines=${4} /></div>`;
  if (res.status === 'error' && proposalGone(res.error)) return html`<div class="detail detail-empty"><${EmptyState} icon="improve" title="This improvement no longer exists" body="It may have been removed, or the link is from another computer." action=${{ label: 'Show all improvements', href: '#/improvements' }} /></div>`;
  if (res.status === 'error') return html`<div class="detail"><${ErrorState} error=${res.error} onRetry=${res.reload} what="this proposal" /></div>`;
  const p = res.data;
  return html`<article class="detail" aria-labelledby="detail-title">
    <header class="detail-top">
      <div class="detail-meta">
        <${StatusBadge} status=${p.status} />
        <span class="kind-tag">${KIND_LABEL[p.kind] || p.kind}</span>
        <span class="faint small">Drafted ${relTime(p.created)}</span>
      </div>
      <h2 id="detail-title" class="detail-title">${proposalTitle(p)}</h2>
      <div class="decision-bar">
        ${p.status === 'proposed' ? html`
          <${Button} variant="primary" icon="check" onClick=${() => decide(p, 'accept', onNext)}>Accept…</${Button}>
          <${Button} variant="ghost" icon="cross" onClick=${() => decide(p, 'reject', onNext)}>Reject…</${Button}>
          <span class="faint small">You will see a preview first. Keys: <kbd class="kbd">a</kbd> accept, <kbd class="kbd">x</kbd> reject.</span>` : null}
        ${p.status === 'accepted' ? html`
          <${Button} variant="secondary" icon="undo" onClick=${() => decide(p, 'revert')}>Revert…</${Button}>
          <span class="faint small">Removes exactly what accepting wrote; refuses if you edited it since.</span>` : null}
        ${p.status === 'rejected' || p.status === 'reverted' ? html`<span class="faint small">${p.status === 'rejected' ? 'Rejected: nothing was written.' : 'Reverted: the change was removed.'}</span>` : null}
      </div>
    </header>
    <${Evidence} p=${p} />
    <${Changes} p=${p} />
    <${History} p=${p} />
    <footer class="detail-foot"><${CommandHint} cmd=${`cairn propose show ${p.id}`} /></footer>
  </article>`;
}

export function ImprovementsScreen({ route }) {
  const res = useResource('/api/proposals');
  // The tab lives in the address (#/improvements?show=decided), so a link or a reload keeps it.
  const filter = FILTERS.some((f) => f.value === route.query.show) ? route.query.show : 'waiting';
  const setFilter = (v) => {
    const id = route.params.id;
    const next = `#/improvements${id ? `/${encodeURIComponent(id)}` : ''}${v === 'waiting' ? '' : `?show=${v}`}`;
    if (location.hash !== next) location.hash = next;
  };
  useEffect(() => { document.title = 'Improvements · Cairn'; }, []);

  const all = res.data ? res.data.proposals : [];
  const list = useMemo(() => {
    const f = filter === 'waiting' ? all.filter((p) => p.status === 'proposed') : filter === 'decided' ? all.filter((p) => p.status !== 'proposed') : all;
    const sev = (p) => (p.evidence && p.evidence.severity === 'warn' ? 1 : 0);
    return [...f].sort((a, b) => (b.status === 'proposed') - (a.status === 'proposed') || sev(b) - sev(a) || new Date(b.created) - new Date(a.created));
  }, [all, filter]);
  const waiting = all.filter((p) => p.status === 'proposed').length;
  const selected = route.params.id || (list[0] && list[0].id) || null;
  const query = filter === 'waiting' ? '' : `?show=${filter}`;
  const itemHref = (id) => `${href('improvements', id)}${query}`;

  // keep the selection visible when the filter hides it
  useEffect(() => {
    if (res.status === 'ready' && route.params.id && !list.some((p) => p.id === route.params.id) && all.some((p) => p.id === route.params.id)) setFilter('all');
  }, [res.status, route.params.id]);

  const go = (delta) => {
    if (!list.length) return;
    const i = Math.max(0, list.findIndex((p) => p.id === selected));
    const next = list[Math.min(list.length - 1, Math.max(0, i + delta))];
    if (next) location.hash = itemHref(next.id).slice(1);
  };
  // After a decision, the next waiting proposal opens and takes the focus (unless an apply preview opens next).
  const nextWaiting = ({ applying } = {}) => {
    const rest = list.filter((p) => p.status === 'proposed' && p.id !== selected);
    if (rest[0]) location.hash = itemHref(rest[0].id).slice(1);
    if (applying) return;
    let tries = 0;
    const focusNext = () => {
      const el = document.querySelector(rest[0] ? '.inbox-item.is-selected' : '.inbox-filter [role="radio"][aria-checked="true"]');
      if (el && (!rest[0] || el.getAttribute('href') === itemHref(rest[0].id))) { el.focus(); return; }
      if ((tries += 1) < 20) setTimeout(focusNext, 50);
    };
    setTimeout(focusNext, 50);
  };

  useEffect(() => {
    const onKey = (e) => {
      if (e.target.closest('input, textarea, dialog[open]') || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'j') { e.preventDefault(); go(1); }
      if (e.key === 'k') { e.preventDefault(); go(-1); }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [list, selected]);

  const auditRes = useResource('/api/audit');
  const found = useMemo(() => (auditRes.status === 'ready' ? improveModel(auditRes.data, all) : null), [auditRes.status, auditRes.data, all]);
  const checking = [useJob('replay'), useJob('audit')].some(Boolean);
  // The audit only reads the last check results, so the checks run first: otherwise a new audit repeats old ones.
  const check = async () => { await startJob('replay'); await startJob('audit'); };
  // The big first-run panel: nothing drafted and no audit to list findings from (none yet, or unreadable).
  const empty = improvementsEmpty(auditRes.status === 'error' ? auditRes.error : null);
  const first = res.status === 'ready' && all.length === 0 && (auditRes.status === 'error' || (auditRes.status === 'ready' && !auditRes.data));
  return html`<div class="page page-improvements">
    <${PageHeader} title="Improvements"
      lede=${html`Cairn's <${Term} id="audit">audit</${Term}> says what could work better. Ask the coach to draft a fix, then accept or reject it. Every accepted change can be reverted.`}
      actions=${first ? null : html`<${Button} icon="refresh" busy=${checking} onClick=${check} title="Runs the behaviour checks, then the audit. No credits.">Check again</${Button}>`} />
    <${JobProgress} kinds=${['replay', 'audit']} />
    ${found ? html`<${FoundPanel} model=${found} onCheck=${check} onReview=${showDetail} />` : null}

    ${res.status === 'error' ? html`<${ErrorState} error=${res.error} onRetry=${res.reload} what="proposals" />` : null}
    ${res.status === 'loading' ? html`<div class="inbox" aria-busy="true"><div class="inbox-list"><${Skeleton} lines=${6} /></div><div class="detail"><${Skeleton} block /></div></div>` : null}
    ${first ? html`<div class="im-ghost">
      <div class="im-ghost-shape" aria-hidden="true">
        <div class="im-ghost-list">${[0, 1, 2, 3].map((i) => html`<div class="im-ghost-item" key=${i}><span class="im-ghost-line is-short"></span><span class="im-ghost-line"></span></div>`)}</div>
        <div class="im-ghost-detail"><span class="im-ghost-line is-title"></span><span class="im-ghost-line"></span><span class="im-ghost-line"></span><span class="im-ghost-block"></span></div>
      </div>
      <div class="im-ghost-over"><${EmptyState} icon="improve" title=${empty.title} body=${empty.body}
        action=${{ label: empty.action, icon: 'play', onClick: check }} /></div>
    </div>` : null}

    ${res.status === 'ready' && all.length > 0 ? html`<div class="inbox">
      <nav class="inbox-list" aria-label="Proposals">
        <${ImCairn} accepted=${all.filter((p) => p.status === 'accepted').length} />
        <div class="inbox-filter">
          <${Segmented} size="sm" label="Show" value=${filter} onChange=${setFilter} options=${FILTERS.map((f) => ({ ...f, label: f.value === 'waiting' ? `Waiting · ${waiting}` : f.label }))} />
        </div>
        ${list.length === 0 ? html`<${EmptyState} compact icon="check" title="You are all caught up" body="Nothing waits for a decision. Decided proposals are under Decided." />` : html`<ul class="inbox-items">
          ${list.map((p) => html`<li><a class=${`inbox-item kind-${p.kind} status-${p.status} ${p.id === selected ? 'is-selected' : ''}`} href=${itemHref(p.id)} aria-current=${p.id === selected ? 'true' : undefined} ...${thing('proposal', p.id, () => proposalThing(p, { href: itemHref(p.id), decide, source: CHECK_LABEL[p.evidence?.check] || 'Audit' }))}>
            <span class="inbox-item-top">
              <span class=${`inbox-kind kind-${p.kind}`}>${KIND_LABEL[p.kind] || p.kind}</span>
              ${p.status !== 'proposed' ? html`<span class="inbox-status">${STATUS_LABEL[p.status]}</span>` : html`<span class="inbox-dot" aria-hidden="true"></span><span class="sr-only">Waiting for you</span>`}
            </span>
            <span class="inbox-title">${proposalTitle(p)}</span>
            <span class="inbox-meta faint">${CHECK_LABEL[p.evidence?.check] || 'Audit'} · ${relTime(p.created)}</span>
          </a></li>`)}
        </ul>`}
        <p class="inbox-hint faint small"><kbd class="kbd">j</kbd> <kbd class="kbd">k</kbd> to move</p>
      </nav>
      <${Detail} id=${selected} asked=${!!route.params.id} onNext=${nextWaiting} />
    </div>` : null}
  </div>`;
}
