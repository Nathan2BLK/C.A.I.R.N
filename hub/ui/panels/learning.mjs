// Control panel slot "learning": what the brains learnt from each session.
// Fill it with the object panels/index.mjs describes (id: 'learning', title, lede, Tile, Page?, useSignal?).
export default null;
// Control panel "learning": what the person told their AI tools and may want kept, what comes back at the start of
// each session, and the notes a newer one seems to have overtaken. Reads GET /api/learning; every write goes
// through a learn-* action, after its preview (docs/hub/API.md).
import { html, useEffect, useMemo, useState } from '../vendor/preact-htm.mjs';
import { invalidate, useResource } from '../lib/hooks.mjs';
import { action } from '../lib/api.mjs';
import { href } from '../lib/router.mjs';
import { trackJob } from '../lib/ui.mjs';
import { plural } from '../lib/format.mjs';
import { brainNoteHash } from '../lib/model-brain.mjs';
import { learningModel, learningSignal } from '../lib/model-learning.mjs';
import { Badge, Freshness } from '../components/badge.mjs';
import { Card } from '../components/card.mjs';
import { Button, Checkbox, Field, Switch } from '../components/controls.mjs';
import { Readout, ReadoutRow } from '../components/control-panel.mjs';
import { Icon } from '../components/icons.mjs';
import { Notice } from '../components/page.mjs';
import { EmptyState, ErrorState, Skeleton } from '../components/states.mjs';
import { toast } from '../components/toast.mjs';

const JOB = 'learn-sessions';
const refresh = () => Promise.all([invalidate('/api/learning'), invalidate('/api/maintenance'), invalidate('/api/brain')]);

/** Run one action and refresh the panel; a refusal is said in Cairn's own words. Returns the result, or null. */
async function act(name, body, failed) {
  try {
    const env = await action(name, body);
    await refresh();
    return env.data;
  } catch (error) {
    toast({ tone: 'error', title: failed, body: error.message, timeout: 9000 });
    return null;
  }
}

async function look() {
  const data = await act('maintenance-run', { job: JOB }, 'The sessions were not read');
  if (data?.jobId) await trackJob(data.jobId, 'maintenance-run', { invalidates: ['/api/learning', '/api/maintenance'] });
}

async function turn(on) {
  if (await act('maintenance-set', { job: JOB, enabled: on }, 'The switch did not change') && on) await look();
}

/** The note exactly as it would be written, asked again shortly after each change. `same`: it matches what is typed. */
function usePreview(body) {
  const key = JSON.stringify(body);
  const [state, setState] = useState({ key: null, plan: null, error: null });
  useEffect(() => {
    let live = true;
    const timer = setTimeout(async () => {
      try {
        const env = await action('learn-keep', { ...body, preview: true });
        if (live) setState({ key, plan: env.data.plan, error: null });
      } catch (error) { if (live) setState({ key, plan: null, error: error.message }); }
    }, 250);
    return () => { live = false; clearTimeout(timer); };
  }, [key]);
  return { ...state, same: state.key === key };
}

function KeepForm({ item, model, onClose }) {
  const [form, setForm] = useState({ title: item.title, text: item.wording, type: item.type, brain: 'own', remind: item.remind, project: null });
  const set = (patch) => setForm((old) => ({ ...old, ...patch }));
  const brain = model.brains.find(({ id }) => id === form.brain) ?? { id: 'own', name: 'Your brain', shared: false };
  const canRemind = brain.id === 'own' && !brain.shared;
  const body = { id: item.id, ...form, remind: canRemind && form.remind };
  const preview = usePreview(body);
  const id = (name) => `learn-${name}-${item.id}`;
  const keep = async () => {
    const data = await act('learn-keep', body, 'Not kept');
    if (data) toast({ tone: 'ok', title: 'Kept as a note', body: data.result.path, action: brain.id === 'own' ? { label: 'Open it', onClick: () => { location.hash = brainNoteHash(data.result.path); } } : undefined });
  };
  return html`<div class="cp-learning-form">
    <div class="cp-learning-fields">
      <${Field} label="What to keep" id=${id('text')} hint="Word it so that it makes sense on its own in six months.">
        <textarea id=${id('text')} class="input" rows="3" maxlength="600" value=${form.text} onInput=${(e) => set({ text: e.currentTarget.value })}></textarea>
      </${Field}>
      <${Field} label="Title" id=${id('title')}><input id=${id('title')} class="input" maxlength="100" value=${form.title} onInput=${(e) => set({ title: e.currentTarget.value })} /></${Field}>
      <div class="cp-learning-pair">
        <${Field} label="Kind of note" id=${id('type')}><select id=${id('type')} class="input" value=${form.type} onChange=${(e) => set({ type: e.currentTarget.value })}>
          ${model.types.map((t) => html`<option key=${t.value} value=${t.value}>${t.label}</option>`)}</select></${Field}>
        <${Field} label="Brain" id=${id('brain')}><select id=${id('brain')} class="input" value=${form.brain} onChange=${(e) => set({ brain: e.currentTarget.value })}>
          ${model.brains.map((b) => html`<option key=${b.id} value=${b.id}>${b.id === 'own' ? `${b.name} (yours)` : b.name}${b.shared ? ', shared' : ''}</option>`)}</select></${Field}>
      </div>
      ${brain.shared ? html`<${Notice} tone="warn">Everyone who shares ${brain.name} will read this note. If this computer sends that brain by itself, it leaves within the hour.</${Notice}>` : null}
      ${item.projects.length ? html`<${Field} label="Where it holds" id=${id('project')}><select id=${id('project')} class="input" value=${form.project ?? ''} onChange=${(e) => set({ project: e.currentTarget.value || null })}>
        <option value="">Everywhere</option>${item.projects.map((p) => html`<option key=${p} value=${p}>Only in ${p}</option>`)}</select></${Field}>` : null}
      <${Checkbox} checked=${canRemind && form.remind} disabled=${!canRemind} onChange=${(remind) => set({ remind })} label="Bring it back at the start of each session"
        hint=${canRemind ? 'Your tools read its summary before they start. You can stop it below at any time.' : 'Only for a note of your own brain that is not shared.'} />
    </div>
    <div class="cp-learning-preview">
      <p class="cp-learning-label">The note, as it will be written</p>
      ${preview.error ? html`<${Notice} tone="warn">${preview.error}</${Notice}>` : preview.plan ? html`
        <p class="cp-learning-path"><code>${preview.plan.path}</code></p>
        <pre class=${`cp-learning-note ${preview.same ? '' : 'is-old'}`} tabindex="0" aria-label="The whole note">${preview.plan.text}</pre>` : html`<${Skeleton} lines=${5} />`}
    </div>
    <div class="cp-learning-actions">
      <${Button} variant="primary" icon="check" disabled=${!preview.same || !preview.plan} onClick=${keep}>Keep it in ${brain.id === 'own' ? 'my brain' : brain.name}</${Button}>
      <${Button} variant="ghost" onClick=${onClose}>Close</${Button}>
    </div>
  </div>`;
}

function Lesson({ item, model, open, onOpen }) {
  const drop = async () => { if (await act('learn-drop', { ids: [item.id] }, 'Not dropped')) toast({ tone: 'ok', title: 'Dropped. It will not be proposed again.' }); };
  return html`<li class=${`cp-learning-item ${open ? 'is-open' : ''}`}>
    <div class="cp-learning-row">
      <div class="cp-learning-main">
        <p class="cp-learning-kind"><${Badge} tone=${item.kind === 'correction' ? 'accent' : 'neutral'}>${item.word}</${Badge}>${item.repeated ? html`<${Badge} tone="attention">Said again</${Badge}>` : null}</p>
        <blockquote class="cp-learning-quote">${item.text}</blockquote>
        <p class="cp-learning-meta">${item.said}</p>
        ${item.already ? html`<p class="cp-learning-meta"><${Icon} name="info" size=${14} />Your brain may already say this: <a href=${brainNoteHash(item.already.path)}>${item.already.title}</a></p>` : null}
      </div>
      ${open ? null : html`<div class="cp-learning-side">
        <${Button} size="sm" aria-label=${`Keep… ${item.title}`} onClick=${() => onOpen(item.id)}>Keep…</${Button}>
        <${Button} size="sm" variant="ghost" aria-label=${`Drop: ${item.title}`} onClick=${drop}>Drop</${Button}>
      </div>`}
    </div>
    ${open ? html`<${KeepForm} item=${item} model=${model} onClose=${() => onOpen(null)} />` : null}
  </li>`;
}

function Waiting({ model }) {
  const [open, setOpen] = useState(null);
  const clear = async () => { if (await act('learn-clear', {}, 'The list was not emptied')) toast({ tone: 'ok', title: 'List emptied' }); };
  return html`<${Card} id="learn-waiting" title="Waiting for your yes" count=${model.waiting.length || undefined}
    actions=${model.waiting.length > 1 ? html`<${Button} size="sm" variant="ghost" onClick=${clear} title="Empties the list without deciding: a later look may find the same again">Empty the list</${Button}>` : null}>
    ${model.waiting.length ? html`<ul class="cp-learning-list">${model.waiting.map((item) => html`<${Lesson} key=${item.id} item=${item} model=${model} open=${open === item.id} onOpen=${setOpen} />`)}</ul>`
      : html`<${EmptyState} compact icon="check" title=${model.on ? 'Nothing waits' : 'Cairn does not read your sessions'}
          body=${model.on ? 'When you correct a tool or tell it how you work, it shows here.' : 'Turn it on above to see what you keep telling your tools.'} />`}
    ${model.skipped ? html`<p class="cp-learning-foot">${model.skipped}</p>` : null}
  </${Card}>`;
}

function Reminders({ model }) {
  if (!model.reminders.length) return null;
  const set = (item, on) => act('learn-remind', { note: item.note, on }, on ? 'Not brought back' : 'Still brought back');
  return html`<${Card} id="learn-reminders" title="Comes back in every session" count=${model.active || undefined}>
    <ul class="cp-learning-list">${model.reminders.map((item) => html`<li key=${item.note} class="cp-learning-row cp-learning-reminder">
      <div class="cp-learning-main">
        <p class="cp-learning-quote">${item.text || item.title}</p>
        <p class="cp-learning-meta">${item.why ? `${item.why} ` : ''}${item.project ? `Only in ${item.project}. ` : ''}${item.again ? `You said it ${plural(item.again, 'more time')} since. ` : ''}<a href=${brainNoteHash(item.note)}>Open the note</a></p>
      </div>
      ${item.on || item.canTurnOn ? html`<${Switch} label=${`Bring back: ${item.title}`} checked=${item.on} onChange=${(on) => set(item, on)} />` : null}
    </li>`)}</ul>
  </${Card}>`;
}

function Doubts({ model }) {
  const still = async (note) => { if (await act('note-still-true', { note }, 'Not recorded')) toast({ tone: 'ok', title: 'Checked today', body: 'The note says so. It will be asked again only if it gets old.' }); };
  return html`<${Card} id="learn-doubts" title="Notes that may be out of date" count=${model.doubts.length || undefined}>
    ${model.doubts.length ? html`<ul class="cp-learning-list">${model.doubts.map((d) => html`<li key=${d.path} class="cp-learning-row">
      <div class="cp-learning-main">
        <p class="cp-learning-title"><a href=${brainNoteHash(d.path)}>${d.title}</a></p>
        <blockquote class="cp-learning-quote">${d.quote}</blockquote>
        <p class="cp-learning-meta">Written ${plural(d.ageDays, 'day')} ago. Newer on the same subject: <a href=${brainNoteHash(d.newer.path)}>${d.newer.title}</a></p>
      </div>
      <div class="cp-learning-side"><${Button} size="sm" aria-label=${`Still true: ${d.title}`} onClick=${() => still(d.path)}>Still true</${Button}></div>
    </li>`)}</ul>` : html`<p class="cp-learning-foot">No note of your brain says "not done yet" while a newer one says otherwise.</p>`}
  </${Card}>`;
}

function Page() {
  const res = useResource('/api/learning');
  const m = useMemo(() => learningModel(res.data), [res.data]);
  if (res.status === 'loading' && !res.data) return html`<${Skeleton} lines=${8} />`;
  if (res.status === 'error') return html`<${ErrorState} error=${res.error} onRetry=${res.reload} what="what your sessions taught" />`;
  return html`<div class="cp-learning">
    <section class="cp-learning-switch" aria-labelledby="learn-switch-title">
      <div class="cp-learning-main">
        <h2 id="learn-switch-title">Learn from my sessions</h2>
        <p>Cairn reads the messages you typed to Claude Code, Copilot and Kiro on this computer, and finds what sounds lasting with fixed rules. No AI is asked, nothing leaves this computer, and nothing enters a brain without your yes.</p>
        ${m.lookedAt ? html`<p class="cp-learning-meta"><span>Last look</span><${Freshness} at=${m.lookedAt} staleAfter=${m.on ? m.everyHours * 120 : 1e9} prefix="Last look" />${m.last ? html`<span>${plural(m.last.messages, 'message')} read</span>` : null}</p>` : null}
      </div>
      <div class="cp-learning-side">
        <${Switch} label="Learn from my sessions" checked=${m.on} onChange=${turn} />
        ${m.on ? html`<${Button} size="sm" icon="refresh" onClick=${look}>Look now</${Button}>` : null}
      </div>
    </section>
    <${Waiting} model=${m} />
    <${Reminders} model=${m} />
    <${Doubts} model=${m} />
  </div>`;
}

function Tile() {
  const res = useResource('/api/learning');
  const m = learningModel(res.data);
  if (res.status === 'loading' && !res.data) return html`<${Skeleton} lines=${2} />`;
  if (res.status === 'error') return html`<${ErrorState} compact error=${res.error} onRetry=${res.reload} what="what your sessions taught" />`;
  return html`<${ReadoutRow} label="Learning">
      <${Readout} label="Waiting for your yes" value=${String(m.waiting.length)} tone=${m.waiting.length ? 'attention' : null} />
      <${Readout} label="Come back each session" value=${String(m.active)} hint=${m.again ? `said ${plural(m.again, 'more time')} since` : null} />
      <${Readout} label="Maybe out of date" value=${String(m.doubts.length)} tone=${m.doubts.length ? 'warn' : null} />
    </${ReadoutRow}>
    ${m.on ? null : html`<p class="cp-learning-foot">Cairn does not read your sessions yet. <a href=${`${href('control')}/learning`}>See what it would do</a></p>`}`;
}

export default {
  id: 'learning',
  title: 'Learning',
  lede: 'What you keep telling your AI tools, kept once you say yes.',
  icon: 'brain',
  Tile,
  Page,
  useSignal() {
    const res = useResource('/api/learning');
    return res.data ? learningSignal(learningModel(res.data)) : null;
  },
};
