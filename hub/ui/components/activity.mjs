// Live activity: the jobs dock (bottom right), the top-bar buttons for notifications and recent activity,
// their drawers, and the optional "Recent activity" Home card. Data: lib/activity.mjs (jobs, read state),
// view models: lib/model-activity.mjs.
import { html, useMemo, useState } from '../vendor/preact-htm.mjs';
import { useStore, useResource } from '../lib/hooks.mjs';
import { live, dismissJob, setRead, openPanel, closePanel } from '../lib/activity.mjs';
import { dockRows, dockSummary, notifications, unreadCount, activityFeed } from '../lib/model-activity.mjs';
import { runAction } from '../lib/ui.mjs';
import { Icon, Waymark, Stones } from './icons.mjs';
import { Button } from './controls.mjs';
import { Drawer } from './overlay.mjs';
import { Card } from './card.mjs';
import { Skeleton } from './states.mjs';

// Session records are per usage record (VS Code shares Copilot's); names only, no order implied.
const RECORD_NAMES = { copilot: 'Copilot', kiro: 'Kiro', 'claude-code': 'Claude Code' };

/* ---------------- Jobs dock ---------------- */

/** <JobsDock /> every running job, then each result for a few seconds; failures stay until dismissed. */
export function JobsDock() {
  const s = useStore(live);
  const [folded, setFolded] = useState(false);
  const [open, setOpen] = useState(() => new Set());
  const toggleLog = (id) => setOpen((now) => { const next = new Set(now); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const rows = dockRows(s.jobs, { now: new Date(s.now), dismissed: new Set(s.dismissed), messages: s.messages });
  if (!rows.length) return null;
  const sum = dockSummary(rows);
  return html`<section class=${`jobs-dock lift-in ${folded ? 'is-folded' : ''}`} aria-label="Jobs">
    <header class="jd-head">
      <span class="jd-glyph" aria-hidden="true"><${Waymark} kind=${sum.glyph} size=${14} /></span>
      <span class="jd-title" role="status" aria-live="polite">${sum.text}</span>
      <button type="button" class="jd-fold" aria-expanded=${!folded} aria-label=${folded ? 'Show the jobs' : 'Fold the jobs'} onClick=${() => setFolded(!folded)}>
        <${Icon} name=${folded ? 'chevronRight' : 'chevronDown'} size=${14} /></button>
    </header>
    ${folded ? null : html`<ol class="jd-list">
      ${rows.map((r) => html`<li key=${r.id} class=${`jd-row is-${r.state} ${r.leaving ? 'is-leaving' : ''}`} data-kind=${r.kind}
        title=${r.state === 'running' ? 'Runs in the background: keep using Cairn. A job cannot be stopped once it runs.' : undefined}>
        <span class="jd-mark" aria-hidden="true"><${Waymark} kind=${r.glyph} size=${16} /></span>
        <div class="jd-main">
          <p class="jd-line"><span class="jd-label">${r.label}</span><span class="jd-time num">${r.elapsed}</span></p>
          <p class="jd-step" title=${r.step}>${r.step}</p>
          ${r.log ? html`<button type="button" class="jd-log-toggle" aria-expanded=${String(open.has(r.id))} aria-controls=${`jd-log-${r.id}`}
            onClick=${() => toggleLog(r.id)}><${Icon} name=${open.has(r.id) ? 'chevronDown' : 'chevronRight'} size=${12} />${open.has(r.id) ? 'Hide the log' : 'Show the log'}</button>` : null}
          ${r.state === 'running' ? html`<span class="jd-trail" aria-hidden="true">${Array.from({ length: 6 }, (_, i) => html`<i class=${i < Math.min(6, r.steps) ? 'is-on' : ''}></i>`)}</span>` : null}
        </div>
        <div class="jd-acts">
          ${r.state === 'failed' && r.retry ? html`<button type="button" class="jd-act" onClick=${() => { dismissJob(r.id); runAction(r.retry); }}>Try again</button>` : null}
          ${r.state !== 'running' && r.href ? html`<a class="jd-act" href=${r.href} onClick=${() => dismissJob(r.id)}>${r.see}</a>` : null}
          ${r.state !== 'running' ? html`<button type="button" class="jd-close" aria-label=${`Dismiss ${r.label}`} onClick=${() => dismissJob(r.id)}><${Icon} name="close" size=${13} /></button>` : null}
        </div>
        ${r.log && open.has(r.id) ? html`<div class="jd-log" id=${`jd-log-${r.id}`} role="region" aria-label=${`Last lines of the ${r.label} log`}>
          ${r.log.omitted ? html`<p class="jd-log-more faint small">${r.log.omitted} earlier ${r.log.omitted === 1 ? 'line' : 'lines'} not kept.</p>` : null}
          <pre class="jd-log-lines" tabindex="0">${r.log.lines.join('\n')}</pre>
        </div>` : null}
      </li>`)}
    </ol>`}
  </section>`;
}

/* ---------------- Data hooks ---------------- */

/** Notifications from the data the hub already has: jobs, overview, proposals, maintenance, schedules, brains, install. */
export function useNotifications() {
  const s = useStore(live);
  const overview = useResource('/api/overview');
  const proposals = useResource('/api/proposals');
  const maintenance = useResource('/api/maintenance');
  const schedules = useResource('/api/schedules');
  const brains = useResource('/api/brain/brains');
  const install = useResource('/api/install');
  const read = useMemo(() => new Set(s.read), [s.read]);
  const list = useMemo(() => notifications({ jobs: s.jobs, overview: overview.data, proposals: proposals.data, maintenance: maintenance.data, schedules: schedules.data, brains: brains.data, install: install.data },
    { read, readBefore: s.readSince, now: new Date() }), [s.readSince, s.jobs, overview.data, proposals.data, maintenance.data, schedules.data, brains.data, install.data, read]);
  return { list, unread: unreadCount(list), loading: !overview.data && overview.status === 'loading' };
}

function useActivity(days = 7) {
  const s = useStore(live);
  const overview = useResource('/api/overview');
  const usage = useResource('/api/usage?days=14');
  const proposals = useResource('/api/proposals');
  const maintenance = useResource('/api/maintenance');
  const schedules = useResource('/api/schedules');
  const feed = useMemo(() => activityFeed({
    sessions: usage.data ? usage.data.sessions || [] : (overview.data && overview.data.usage && overview.data.usage.topSessions) || [],
    toolNames: RECORD_NAMES,
    notes: (overview.data && overview.data.brain && overview.data.brain.recent) || [],
    proposals: proposals.data ? proposals.data.proposals : [],
    jobs: s.jobs, maintenance: maintenance.data, schedules: schedules.data, sources: overview.data && overview.data.sources,
  }, { now: new Date(), days }), [usage.data, overview.data, proposals.data, maintenance.data, schedules.data, s.jobs, days]);
  return { feed, loading: !overview.data && overview.status === 'loading' };
}

/* ---------------- Top bar ---------------- */

/** <LiveButtons /> the two top-bar buttons: Recent activity, and Notifications with the unread count. */
export function LiveButtons() {
  const s = useStore(live);
  const { unread } = useNotifications();
  const running = s.jobs.filter((j) => j.status === 'running').length;
  return html`<div class="live-buttons" role="group" aria-label="Activity">
    <button type="button" class=${`icon-btn live-btn ${s.panel === 'activity' ? 'is-on' : ''}`} onClick=${() => openPanel('activity')}
      aria-label=${`Recent activity${running ? `, ${running} running` : ''}`} title="Recent activity">
      <${Icon} name="history" size=${18} />${running ? html`<span class="live-dot" aria-hidden="true"></span>` : null}
    </button>
    <button type="button" class=${`icon-btn live-btn ${s.panel === 'notifications' ? 'is-on' : ''}`} onClick=${() => openPanel('notifications')}
      aria-label=${unread ? `Notifications, ${unread} unread` : 'Notifications'} title="Notifications">
      <${Icon} name="bell" size=${18} />${unread ? html`<span class="live-count num" aria-hidden="true">${unread > 9 ? '9+' : unread}</span>` : null}
    </button>
  </div>`;
}

/* ---------------- Drawers ---------------- */

function NoticeRow({ n, onAct }) {
  const a = n.action;
  return html`<li class=${`nc-item ${n.unread ? 'is-unread' : ''}`}>
    <span class="nc-mark" aria-hidden="true"><${Waymark} kind=${n.glyph} size=${16} /></span>
    <div class="nc-main">
      <p class="nc-title">${n.title}${n.unread ? html`<span class="sr-only"> (new)</span>` : null}</p>
      ${n.body ? html`<p class="nc-body">${n.body}</p>` : null}
      <p class="nc-meta"><time class="faint" datetime=${n.at || undefined}>${n.when}</time>
        ${a ? (a.href
          ? html`<a class="nc-act" href=${a.href} onClick=${() => onAct(n)}>${a.label}<${Icon} name="arrowRight" size=${13} /></a>`
          : html`<button type="button" class="nc-act" onClick=${() => { onAct(n); runAction(a.run, { params: a.params }); }}>${a.label}<${Icon} name="arrowRight" size=${13} /></button>`) : null}
      </p>
    </div>
  </li>`;
}

function NotificationsBody() {
  const { list, loading } = useNotifications();
  const fresh = list.filter((n) => n.unread);
  const earlier = list.filter((n) => !n.unread);
  const act = (n) => { setRead([n.id]); closePanel(); };
  if (loading) return html`<${Skeleton} lines=${6} />`;
  if (!list.length) {
    return html`<div class="nc-empty"><${Stones} placed=${4} size=${56} /><p class="nc-empty-title">Nothing new</p>
      <p class="faint">Finished jobs, failures, new improvements, updates and checks that got worse land here.</p></div>`;
  }
  return html`<div class="nc">
    ${fresh.length ? html`<h3 class="nc-group">New <span class="num faint">${fresh.length}</span></h3><ul class="nc-list">${fresh.map((n) => html`<${NoticeRow} key=${n.id} n=${n} onAct=${act} />`)}</ul>` : html`<p class="nc-caught faint"><${Waymark} kind="ok" size=${14} /> You are up to date.</p>`}
    ${earlier.length ? html`<h3 class="nc-group">Earlier</h3><ul class="nc-list">${earlier.map((n) => html`<${NoticeRow} key=${n.id} n=${n} onAct=${act} />`)}</ul>` : null}
  </div>`;
}

/** The timeline, by day; `limit` cuts it for the Home card. */
export function ActivityTimeline({ feed, limit = 0 }) {
  let left = limit || Infinity;
  const days = [];
  for (const d of feed.days) {
    if (left <= 0) break;
    const items = d.items.slice(0, left);
    left -= items.length;
    days.push({ ...d, items });
  }
  return html`<ol class="af">
    ${days.map((d) => html`<li class="af-day" key=${d.day}>
      <h3 class="af-day-label">${d.label}</h3>
      <ol class="af-list">
        ${d.items.map((it, i) => html`<li key=${it.id} class=${`af-item kind-${it.kind}`}>
          <span class="af-time num faint">${it.time}</span>
          <span class="af-mark" aria-hidden="true"><${Waymark} kind=${it.glyph} size=${14} /></span>
          <div class="af-main">
            ${it.href ? html`<a class="af-title" href=${it.href} onClick=${closePanel}>${it.title}</a>` : html`<span class="af-title">${it.title}</span>`}
            ${it.detail ? html`<p class="af-detail">${it.detail}</p>` : null}
          </div>
        </li>`)}
      </ol>
    </li>`)}
  </ol>`;
}

function ActivityBody() {
  const { feed, loading } = useActivity(7);
  if (loading) return html`<${Skeleton} lines=${8} />`;
  if (feed.empty) {
    return html`<div class="nc-empty"><${Stones} placed=${1} size=${56} /><p class="nc-empty-title">A quiet week</p>
      <p class="faint">Sessions, brain notes, decisions and jobs from the last seven days show here as they happen.</p></div>`;
  }
  return html`<${ActivityTimeline} feed=${feed} />`;
}

/** <LivePanels /> mounted once in app.mjs: the notifications and the activity drawers. */
export function LivePanels() {
  const s = useStore(live);
  const { list } = useNotifications();
  const close = () => {
    // Closing the centre marks what it showed as read.
    if (live.get().panel === 'notifications') setRead(list.filter((n) => n.unread).map((n) => n.id));
    closePanel();
  };
  const which = s.panel;
  const unread = list.filter((n) => n.unread);
  return html`<${Drawer} open=${!!which} onClose=${close}
    title=${which === 'activity' ? 'Recent activity' : 'Notifications'}
    subtitle=${which === 'activity' ? 'What happened on this laptop in the last seven days.' : 'Jobs, failures, improvements, updates and checks.'}
    actions=${which === 'notifications' && unread.length ? html`<${Button} size="sm" variant="secondary" icon="check" onClick=${() => setRead(unread.map((n) => n.id))}>Mark all as read</${Button}>` : null}>
    ${which === 'activity' ? html`<${ActivityBody} />` : which === 'notifications' ? html`<${NotificationsBody} />` : null}
  </${Drawer}>`;
}

/* ---------------- Home card (off by default: Customize Home › add it) ---------------- */

export function ActivityCard({ env }) {
  const { feed, loading } = useActivity(3);
  return html`<${Card} id="activity" title="Recent activity" count=${feed.count || null} generatedAt=${env && env.generatedAt} staleAfter=${60}
    status=${loading ? 'loading' : 'ready'}
    footer=${html`<button type="button" class="card-link" onClick=${() => openPanel('activity')}>The whole week</button>`}>
    ${feed.empty ? html`<p class="faint small">Nothing in the last three days yet. Sessions, notes, decisions and jobs show here.</p>` : html`<${ActivityTimeline} feed=${feed} limit=${6} />`}
  </${Card}>`;
}
