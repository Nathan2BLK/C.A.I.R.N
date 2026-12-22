// Scheduled: what Cairn does by itself, and when. The person's own tasks (an AI, or a script) and Cairn's own
// jobs, on one screen. #/scheduled/new makes a task, #/scheduled/<id> shows one with its runs,
// #/scheduled/<id>/edit changes it. Reads /api/schedules and /api/maintenance (lib/model-scheduled.mjs).
import { html, useEffect, useState } from '../vendor/preact-htm.mjs';
import { action } from '../lib/api.mjs';
import { invalidate, useNow, useResource } from '../lib/hooks.mjs';
import { plural } from '../lib/format.mjs';
import { href, navigate } from '../lib/router.mjs';
import { confirmAction, repairFile } from '../lib/ui.mjs';
import { clampNumber, scheduledView, TEMPLATES } from '../lib/model-scheduled.mjs';
import { CairnJobs } from '../components/cairn-jobs.mjs';
import { Button, Switch } from '../components/controls.mjs';
import { Icon, Waymark } from '../components/icons.mjs';
import { Notice, PageHeader } from '../components/page.mjs';
import { ScheduleForm } from '../components/schedule-form.mjs';
import { EmptyState, ErrorState, Skeleton } from '../components/states.mjs';
import { toast } from '../components/toast.mjs';

const SLOTS = Array.from({ length: 48 }, (_, i) => i);
const POLL_MS = 3000; // while a task runs

/** The day ahead: a small cairn wherever something runs, taller when several things do. */
function DayAhead({ ahead, paused }) {
  const at = new Map(ahead.slots.map((slot) => [slot.index, slot]));
  const labels = new Map(ahead.hours.map((hour) => [Math.floor(hour.position * SLOTS.length), hour.label]));
  const says = ahead.next ? `Next: ${ahead.next.name}, ${ahead.next.when.toLowerCase()}` : 'Nothing runs in the next 24 hours';
  return html`<section class="sd-day" aria-labelledby="sd-day-h">
    <div class="sd-day-head"><h2 id="sd-day-h">The next 24 hours</h2><p class="muted small">${says}${paused ? '. Your tasks are paused' : ''}</p></div>
    <div class="sd-trail" role="img" aria-label=${`${says}. ${plural(ahead.count, 'run')} in all.`}>
      ${SLOTS.map((i) => {
        const slot = at.get(i);
        return html`<span key=${i} class=${`sd-slot ${slot ? 'has-run' : ''} ${slot?.yours ? 'is-yours' : ''}`} title=${slot?.title}>
          ${slot ? Array.from({ length: slot.stones }, (_, n) => html`<i key=${n} class="sd-stone"></i>`) : null}
          ${labels.has(i) ? html`<b class="sd-hour">${labels.get(i)}</b>` : null}
        </span>`;
      })}
    </div>
    <ul class="sd-legend" aria-hidden="true"><li class="is-yours"><i class="sd-stone"></i>Yours</li><li><i class="sd-stone"></i>Cairn’s jobs</li></ul>
  </section>`;
}

/** Start, stop, turn on or off: each acts at once and can be undone the same way. */
function useTaskActions() {
  const [busy, setBusy] = useState(null);
  const run = async (key, name, body, title = null) => {
    setBusy(key);
    try {
      await action(name, body);
      if (title) toast({ tone: 'ok', title });
    } catch (error) {
      toast({ tone: 'error', title: 'Not changed', body: error.message, timeout: 9000 });
    } finally { setBusy(null); invalidate('/api/schedules'); }
  };
  const toggle = (t, enabled) => {
    // A script that changed is approved again, never turned on in passing.
    if (enabled && t.kind === 'script') { confirmAction({ action: 'schedule-set', params: { id: t.id, enabled }, title: `Turn on ${t.name}`, verb: 'Turn on', invalidates: ['/api/schedules'] }); return; }
    run(`${t.id}-on`, 'schedule-set', { id: t.id, enabled });
  };
  const start = (t) => run(`${t.id}-run`, 'schedule-run', { id: t.id }, `${t.name} started`);
  const stop = (t) => run(`${t.id}-run`, 'schedule-stop', { id: t.id });
  return { busy, run, toggle, start, stop };
}

function RunButton({ t, acts }) {
  const busy = acts.busy === `${t.id}-run`;
  return t.isRunning
    ? html`<${Button} size="sm" variant="ghost" icon="close" busy=${busy} aria-label=${`Stop ${t.name}`} onClick=${() => acts.stop(t)}>Stop</${Button}>`
    : html`<${Button} size="sm" variant="ghost" icon="play" busy=${busy} aria-label=${`Run now: ${t.name}`} onClick=${() => acts.start(t)}>Run now</${Button}>`;
}

function TaskItem({ t, acts }) {
  return html`<li class=${`sd-task ${t.enabled ? '' : 'is-off'} ${t.isRunning ? 'is-running' : ''}`}>
    <span class="sd-kind" aria-hidden="true"><${Icon} name=${t.icon} size=${18} /></span>
    <div class="sd-task-text">
      <h3><a class="sd-task-link" href=${href('scheduled', t.id)}>${t.name}</a></h3>
      <p class="muted small">${t.when}. ${t.does}.</p>
      ${t.needsYou ? html`<p class="sd-needs small"><${Waymark} kind="needs" size=${14} /><span>${t.needsYou}</span></p>`
        : t.last ? html`<p class="sd-last small"><${Waymark} kind=${t.last.glyph} size=${14} /><span><strong>${t.last.label}</strong> ${t.last.ago}${t.last.text ? html`: <span class="muted">${t.last.text}</span>` : ''}</span></p>`
          : html`<p class="sd-last small faint">Has not run yet</p>`}
    </div>
    <span class="sd-next">${t.enabled ? html`<span class="faint small">Next</span><span class="num">${t.next}</span>` : null}</span>
    <${RunButton} t=${t} acts=${acts} />
    <${Switch} label=${t.name} checked=${t.enabled} disabled=${acts.busy === `${t.id}-on`} onChange=${(on) => acts.toggle(t, on)} />
  </li>`;
}

function Templates() {
  return html`<ul class="sd-templates">${TEMPLATES.map((t) => html`<li key=${t.id}>
    <a class="sd-template" href=${`${href('scheduled', 'new')}?template=${t.id}`}><${Icon} name=${t.icon} size=${18} /><span><strong>${t.title}</strong><span class="muted small">${t.body}</span></span></a>
  </li>`)}</ul>`;
}

/** Every AI task together: how many runs a day at most, whatever the schedules ask. */
function AiCeiling({ ai, acts }) {
  const [text, setText] = useState(String(ai.max));
  useEffect(() => setText(String(ai.max)), [ai.max]);
  const settle = () => {
    const n = Math.round(clampNumber(text, ai.range, ai.max));
    setText(String(n));
    if (n !== ai.max) acts.run('limits', 'schedule-limits', { aiRunsPerDay: n }, `At most ${plural(n, 'AI run')} a day`);
  };
  return html`<p class="sd-ceiling small muted"><${Icon} name="shield" size=${14} /><label for="sd-ceiling">At most</label>
    <input id="sd-ceiling" class="input num" type="number" min=${ai.range.min} max=${ai.range.max} value=${text} onInput=${(e) => setText(e.currentTarget.value)} onBlur=${settle}
      onKeyDown=${(e) => { if (e.key === 'Enter') settle(); }} />
    <span>scheduled AI runs a day, all tasks together. ${ai.used} today.</span></p>`;
}

function Overview({ v, maint, acts }) {
  const pause = (paused) => acts.run('pause', 'schedule-limits', { paused }, paused ? 'Your tasks are paused' : 'Your tasks run again');
  const has = v.tasks.length > 0;
  return html`<div class="page page-scheduled">
    <${PageHeader} title="Scheduled" lede="What Cairn does by itself, and when: your own tasks, with an AI or a script, and the jobs that keep Cairn up to date."
      actions=${html`${has ? html`<${Button} variant="ghost" busy=${acts.busy === 'pause'} onClick=${() => pause(!v.paused)}>${v.paused ? 'Resume my tasks' : 'Pause my tasks'}</${Button}>` : null}
        <a class="btn btn-primary btn-md" href=${href('scheduled', 'new')}><${Icon} name="plus" size=${16} /><span>New task</span></a>`} />
    ${v.notices.map((n) => html`<${Notice} key=${n.text} tone=${n.tone} className="sd-notice"
      action=${n.repair ? { label: 'Repair…', onClick: () => repairFile(n.repair, { after: () => invalidate('/api/schedules') }) } : null}>${n.text}</${Notice}>`)}
    ${v.startsAlone ? null : html`<${Notice} className="sd-notice" action=${{ label: 'Start at sign-in…', onClick: () => navigate('settings', 'background') }}>Things run only while Cairn is open, and Cairn does not start with your computer yet.</${Notice}>`}
    <${DayAhead} ahead=${v.ahead} paused=${v.paused} />
    <section class="sd-section" aria-labelledby="sd-yours">
      <h2 id="sd-yours">Your tasks</h2>
      ${has ? html`<ul class="sd-list">${v.tasks.map((t) => html`<${TaskItem} key=${t.id} t=${t} acts=${acts} />`)}</ul>
          <${AiCeiling} ai=${v.ai} acts=${acts} />`
        : html`<p class="muted sd-intro">Nothing scheduled yet. Start from one of these, or from an empty task.</p><${Templates} />`}
    </section>
    <section class="sd-section" aria-labelledby="sd-cairn">
      <h2 id="sd-cairn">Cairn’s own jobs</h2>
      ${maint.data ? html`<${CairnJobs} env=${maint.env} />` : maint.error ? html`<${ErrorState} error=${maint.error} onRetry=${maint.reload} what="Cairn’s jobs" />` : html`<${Skeleton} lines=${6} label="Loading Cairn’s jobs" />`}
    </section>
  </div>`;
}

function RunItem({ r }) {
  return html`<li class="sd-run">
    <${Waymark} kind=${r.glyph} size=${16} />
    <div class="sd-run-text">
      <p><strong>${r.label}</strong> <span class="num">${r.when}</span></p>
      ${r.text ? html`<p class=${`sd-run-words small ${r.isError ? 'is-error' : ''}`}>${r.text}</p>` : null}
      <p class="faint small">${[r.trigger, ...r.facts].filter(Boolean).join(', ')}</p>
    </div>
    ${r.sessionId ? html`<a class="btn btn-sm btn-ghost" href=${href('workspace', r.sessionId)}>Read it</a>` : null}
  </li>`;
}

function TaskPage({ t, acts }) {
  const remove = () => confirmAction({ action: 'schedule-delete', params: { id: t.id }, title: `Delete ${t.name}`, verb: 'Delete', tone: 'danger', invalidates: ['/api/schedules'],
    done: () => { toast({ tone: 'ok', title: 'Task deleted' }); navigate('scheduled'); } });
  return html`<div class="page page-scheduled">
    <a class="pk-back small" href=${href('scheduled')}><${Icon} name="arrowLeft" size=${14} />Scheduled</a>
    <${PageHeader} title=${t.name} lede=${`${t.when}. ${t.isRunning ? 'Running now.' : t.enabled ? `Next: ${t.next.toLowerCase()}.` : 'Off.'}`}
      actions=${html`<${RunButton} t=${t} acts=${acts} />
        <a class="btn btn-sm btn-secondary" href=${`${href('scheduled', t.id)}/edit`}><${Icon} name="edit" size=${16} /><span>Edit</span></a>
        <${Switch} label=${t.name} checked=${t.enabled} disabled=${acts.busy === `${t.id}-on`} onChange=${(on) => acts.toggle(t, on)} />`} />
    ${t.needsYou ? html`<${Notice} tone="warn" className="sd-notice">${t.needsYou}</${Notice}>` : null}
    <div class="sd-detail">
      <section class="sd-section" aria-labelledby="sd-runs">
        <h2 id="sd-runs">Runs</h2>
        ${t.isRunning && t.sessionId ? html`<p class="small"><a href=${href('workspace', t.sessionId)}>Watch it work in the Workspace</a></p>` : null}
        ${t.runs.length ? html`<ul class="sd-runs">${t.runs.map((r) => html`<${RunItem} key=${r.id} r=${r} />`)}</ul>`
          : html`<${EmptyState} compact icon="clock" title="No run yet" body="Each run shows here with what it did. Use “Run now” to try it before its first turn." />`}
      </section>
      <aside class="sd-facts">
        <h2>The task</h2>
        <p class=${`sd-prompt ${t.kind === 'script' ? 'code' : ''}`}>${t.text}</p>
        <dl class="facts">${t.facts.map(([name, value]) => html`<div key=${name}><dt>${name}</dt><dd>${value}</dd></div>`)}</dl>
        <${Button} size="sm" variant="ghost" onClick=${remove}>Delete this task…</${Button}>
      </aside>
    </div>
  </div>`;
}

function FormPage({ task, template, limits }) {
  const res = useResource('/api/workspace');
  const tools = (res.data?.tools || []).filter((t) => t.found);
  return html`<div class="page page-scheduled">
    <a class="pk-back small" href=${href('scheduled', task?.id)}><${Icon} name="arrowLeft" size=${14} />${task ? task.name : 'Scheduled'}</a>
    <${PageHeader} title=${task ? 'Edit the task' : 'New task'} lede="It runs without you. So it stays inside the limits you set here, and anything outside them is refused." />
    ${res.data ? html`<${ScheduleForm} key=${task?.id ?? template ?? 'new'} task=${task} template=${template} tools=${tools} limits=${limits} />`
      : res.error ? html`<${ErrorState} error=${res.error} onRetry=${res.reload} what="your AI tools" />` : html`<${Skeleton} lines=${10} label="Loading your AI tools" />`}
  </div>`;
}

export function ScheduledScreen({ route }) {
  const { id, rest } = route.params;
  const res = useResource('/api/schedules');
  const maint = useResource('/api/maintenance');
  const now = useNow(30000);
  const acts = useTaskActions();
  const running = Boolean(res.data?.running);
  useEffect(() => { document.title = 'Scheduled · Cairn'; }, []);
  useEffect(() => {
    if (!running) return undefined;
    const timer = setInterval(() => invalidate('/api/schedules'), POLL_MS);
    return () => clearInterval(timer);
  }, [running]);
  if (!res.data) {
    return html`<div class="page page-scheduled"><${PageHeader} title="Scheduled" />
      ${res.error ? html`<${ErrorState} error=${res.error} onRetry=${res.reload} what="your scheduled tasks" />` : html`<${Skeleton} lines=${8} label="Loading your scheduled tasks" />`}</div>`;
  }
  if (id === 'new') return html`<${FormPage} template=${route.query.template || null} limits=${res.data.limits} />`;
  const v = scheduledView(res.data, maint.data, now);
  if (!id) return html`<${Overview} v=${v} maint=${maint} acts=${acts} />`;
  const row = v.tasks.find((t) => t.id === id);
  if (!row) {
    return html`<div class="page page-scheduled"><${PageHeader} title="Scheduled" />
      <${EmptyState} icon="clock" title="This task is no longer there" body="It was deleted, or the address is from another computer." action=${{ label: 'All scheduled tasks', href: href('scheduled') }} /></div>`;
  }
  if (rest[0] === 'edit') return html`<${FormPage} task=${res.data.tasks.find((t) => t.id === id)} limits=${res.data.limits} />`;
  return html`<${TaskPage} t=${row} acts=${acts} />`;
}
