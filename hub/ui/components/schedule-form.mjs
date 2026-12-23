// The form of a scheduled task (#/scheduled/new, #/scheduled/<id>/edit): what to do, where, when, within which
// limits. Beside it, what will happen, as Cairn's own check of the task says it (schedule-save with preview),
// so nothing is saved that the person has not read.
import { html, useEffect, useRef, useState } from '../vendor/preact-htm.mjs';
import { action } from '../lib/api.mjs';
import { invalidate } from '../lib/hooks.mjs';
import { plainNote } from '../lib/format.mjs';
import { clampNumber, formGap, formOf, LEVEL_CHOICES, taskOf, whenWords } from '../lib/model-scheduled.mjs';
import { href, navigate } from '../lib/router.mjs';
import { Button, Checkbox, Field, Segmented } from './controls.mjs';
import { Icon, Waymark } from './icons.mjs';
import { SchedulePicker } from './schedule-picker.mjs';
import { toast } from './toast.mjs';
import { FolderPicker } from './ws-draft.mjs';

const KINDS = [{ value: 'ai', label: 'Ask an AI' }, { value: 'script', label: 'Run a script' }];

/** Ask Cairn to check the task after each change (debounced): `{ status: idle|checking|ok|error, plan, error, field }`. */
function useCheck(body, gap) {
  const [check, setCheck] = useState({ status: 'idle', plan: null, error: null, field: null });
  const key = gap ? null : JSON.stringify(body);
  useEffect(() => {
    if (!key) { setCheck({ status: 'idle', plan: null, error: null, field: null }); return undefined; }
    let alive = true;
    setCheck((c) => ({ ...c, status: 'checking' }));
    const timer = setTimeout(async () => {
      try {
        const env = await action('schedule-save', { ...body, preview: true });
        if (alive) setCheck({ status: 'ok', plan: env.data.plan, error: null, field: null });
      } catch (error) {
        if (alive) setCheck({ status: 'error', plan: null, error: error.message, field: error.field ?? null });
      }
    }, 450);
    return () => { alive = false; clearTimeout(timer); };
  }, [key]);
  return check;
}

function FolderField({ form, set, required, error }) {
  const [browsing, setBrowsing] = useState(false);
  const draft = { cwd: form.folder, setCwd: (folder) => set({ folder }), folders: [] };
  return html`<${Field} id="sf-folder" label=${required ? 'Folder' : 'Folder (optional)'} error=${error}
    hint=${form.kind === 'script' ? 'Where the script starts. Empty: its own folder.' : required ? null : 'Without a folder, the AI works in an empty one.'}>
    <div class="sf-folder">
      <input id="sf-folder" class="input code" value=${form.folder} spellcheck="false" autocomplete="off" placeholder="Full path of the folder" onInput=${(e) => set({ folder: e.currentTarget.value })} />
      <${Button} variant="secondary" icon="search" aria-expanded=${String(browsing)} onClick=${() => setBrowsing(!browsing)}>Browse…</${Button}>
    </div>
    ${browsing ? html`<div class="sf-browse"><${FolderPicker} draft=${draft} close=${() => setBrowsing(false)} startAt=${form.folder || ''} /></div>` : null}
  </${Field}>`;
}

/** The tool, and the model and other choices it offers. */
function ToolFields({ form, set, tools, tool }) {
  const options = (tool?.options || []).filter((o) => o.category !== 'mode' && o.choices.length > 1);
  return html`<div class="sf-grid">
    <${Field} id="sf-tool" label="AI tool">
      <select id="sf-tool" class="input field-select" value=${form.tool} onChange=${(e) => set({ tool: e.currentTarget.value, options: {}, cairnTeam: false })}>
        ${tools.map((t) => html`<option key=${t.id} value=${t.id} selected=${t.id === form.tool}>${t.name}</option>`)}
      </select>
    </${Field}>
    ${options.map((option) => html`<${Field} key=${`${tool.id}-${option.id}`} id=${`sf-${option.id}`} label=${option.name}>
      <select id=${`sf-${option.id}`} class="input field-select" value=${form.options[option.id] ?? option.value} onChange=${(e) => set({ options: { ...form.options, [option.id]: e.currentTarget.value } })}>
        ${option.choices.map((c) => html`<option key=${c.value} value=${c.value} selected=${c.value === (form.options[option.id] ?? option.value)}>${c.name}</option>`)}
      </select>
    </${Field}>`)}
  </div>`;
}

function Rights({ form, set }) {
  return html`<fieldset class="sf-rights"><legend class="field-label">What it may do</legend>
    ${LEVEL_CHOICES.map((level) => html`<label key=${level.value} class=${`sf-right ${form.level === level.value ? 'is-on' : ''}`}>
      <input type="radio" name="sf-level" value=${level.value} checked=${form.level === level.value} onChange=${() => set({ level: level.value })} />
      <span><strong>${level.label}</strong><span class="muted small">${level.hint}</span></span>
    </label>`)}
    <${Checkbox} checked=${form.web} onChange=${(web) => set({ web })} label="It may also search and open web pages" />
  </fieldset>`;
}

function NumberField({ id, label, unit, value, range, step = 1, onChange }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const settle = () => { const n = clampNumber(text, range, value); onChange(n); setText(String(n)); };
  return html`<${Field} id=${id} label=${label}><div class="sf-number">
    <input id=${id} class="input num" type="number" min=${range.min} max=${range.max} step=${step} value=${text} onInput=${(e) => setText(e.currentTarget.value)} onBlur=${settle}
      onKeyDown=${(e) => { if (e.key === 'Enter') settle(); }} /><span class="muted small">${unit}</span>
  </div></${Field}>`;
}

/** Cairn's check of the task, in plain words. */
function Review({ check, gap, editing }) {
  const { plan } = check;
  if (gap || !plan) {
    const text = gap ? gap.text : check.status === 'error' ? check.error : 'Checking…';
    return html`<div class="sf-wait" role="status"><${Waymark} kind=${check.status === 'error' ? 'problem' : 'pending'} size=${16} /><p>${text}</p></div>`;
  }
  return html`<div class=${`sf-plan ${check.status === 'checking' ? 'is-checking' : ''}`} role="status">
    <p class="sf-plan-when"><strong>${plan.schedule}</strong><span class="muted small">${editing ? 'Next' : 'First'} run: ${plan.next[0] ? whenWords(plan.next[0]).replace(/^T/, 't') : 'none ahead'}</span></p>
    <ul class="sf-points">
      ${plan.can.map((text) => html`<li key=${text}><${Waymark} kind="ok" size=${14} /><span>${text}</span></li>`)}
      ${plan.limits.map((text) => html`<li key=${text}><${Icon} name="shield" size=${14} /><span>${text}</span></li>`)}
      ${plan.warnings.map((text) => html`<li key=${text} class="is-warn"><${Icon} name="alert" size=${14} /><span>${text}</span></li>`)}
    </ul>
    <details class="sf-command"><summary>The exact command</summary><code>${plainNote(plan.command)}</code>${plan.folder ? html`<p class="faint small">in ${plan.folder}</p>` : null}</details>
  </div>`;
}

/** <ScheduleForm task template tools limits />: `task` when editing, `template` an id of TEMPLATES. */
export function ScheduleForm({ task = null, template = null, tools, limits }) {
  const [form, setForm] = useState(() => formOf({ task, template, tools, limits }));
  const [saving, setSaving] = useState(false);
  const [tried, setTried] = useState(false);
  const first = useRef(null);
  useEffect(() => { first.current?.querySelector('textarea, input.input')?.focus({ preventScroll: true }); }, []);
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const isAi = form.kind === 'ai';
  const tool = tools.find((t) => t.id === form.tool) || null;
  const minGap = limits.minGapMinutes[form.kind];
  const gap = formGap(form, minGap);
  const body = { ...(task ? { id: task.id } : {}), task: taskOf(form, { tool, enabled: task ? task.enabled : true }) };
  const check = useCheck(body, gap);
  const errorAt = (field) => (tried && gap?.field === field ? gap.text : check.field === field ? check.error : null);
  const save = async (e) => {
    e.preventDefault();
    setTried(true);
    if (gap || check.status !== 'ok' || saving) return;
    setSaving(true);
    try {
      const env = await action('schedule-save', body);
      invalidate('/api/schedules');
      toast({ tone: 'ok', title: task ? 'Task saved' : 'Task scheduled', body: check.plan.next[0] && (!task || task.enabled) ? `${task ? 'Next' : 'First'} run: ${whenWords(check.plan.next[0]).replace(/^T/, 't')}.` : null });
      navigate('scheduled', env.data.result.id);
    } catch (error) {
      setSaving(false);
      toast({ tone: 'error', title: 'Not saved', body: error.message, timeout: 9000 });
    }
  };
  return html`<form class="sf" onSubmit=${save} novalidate>
    <div class="sf-main" ref=${first}>
      <section class="sf-block" aria-labelledby="sf-what">
        <div class="sf-head"><h2 id="sf-what">What</h2>${task ? null : html`<${Segmented} size="sm" label="Kind of task" value=${form.kind} options=${KINDS} onChange=${(kind) => set({ kind, folder: '', needsFolder: false })} />`}</div>
        ${isAi ? html`
          <${Field} id="sf-text" label="What should the AI do?" error=${errorAt('text')} hint="Write it as you would in a chat. Nobody is there to answer questions, so say what to do when something is unclear.">
            <textarea id="sf-text" class="input sf-text" rows="6" maxlength=${limits.textLength} value=${form.text} onInput=${(e) => set({ text: e.currentTarget.value })}></textarea>
          </${Field}>
          ${tools.length ? html`<${ToolFields} form=${form} set=${set} tools=${tools} tool=${tool} />` : null}
          <${Rights} form=${form} set=${set} />
          <${FolderField} form=${form} set=${set} required=${form.level === 'edits' || Boolean(form.needsFolder)} error=${errorAt('folder')} />`
        : html`
          <${Field} id="sf-path" label="Script" error=${errorAt('script')} hint="Its full path. Node.js, Python, shell, PowerShell or a program.">
            <input id="sf-path" class="input code" value=${form.path} spellcheck="false" autocomplete="off" onInput=${(e) => set({ path: e.currentTarget.value })} />
          </${Field}>
          <${Field} id="sf-args" label="Arguments (optional)" error=${errorAt('args')} hint="One per line, passed as they are: there is no shell. Never a password or a token.">
            <textarea id="sf-args" class="input code" rows="2" value=${form.args} spellcheck="false" onInput=${(e) => set({ args: e.currentTarget.value })}></textarea>
          </${Field}>
          <${FolderField} form=${form} set=${set} required=${false} error=${errorAt('folder')} />`}
      </section>
      <section class="sf-block" aria-labelledby="sf-when">
        <h2 id="sf-when">When</h2>
        <${SchedulePicker} id="sf-cron" choice=${form.choice} minGap=${minGap} onChange=${(choice) => set({ choice })} />
        <${Checkbox} checked=${form.catchUp} onChange=${(catchUp) => set({ catchUp })} label="Catch up when Cairn was closed" hint="Runs once when Cairn opens again, if the time passed less than a day ago." />
      </section>
      <section class="sf-block" aria-labelledby="sf-limits">
        <h2 id="sf-limits">Limits</h2>
        <div class="sf-grid">
          <${NumberField} id="sf-minutes" label="Stop a run after" unit="minutes" value=${form.maxMinutes} range=${limits.maxMinutes} onChange=${(n) => set({ maxMinutes: Math.round(n) })} />
          ${isAi && tool?.supports?.cost ? html`<${NumberField} id="sf-budget" label="Or when it has cost" unit="dollars" step=${0.5} value=${form.maxBudgetUsd} range=${limits.maxBudgetUsd} onChange=${(maxBudgetUsd) => set({ maxBudgetUsd })} />` : null}
        </div>
        ${isAi && form.level === 'edits' ? html`<${Checkbox} checked=${form.skipDirty} onChange=${(skipDirty) => set({ skipDirty })} label="Skip a run while the folder has uncommitted changes" hint="Keeps its edits apart from yours." />` : null}
        ${isAi && tool?.defaultAgent ? html`<${Checkbox} checked=${form.cairnTeam} onChange=${(cairnTeam) => set({ cairnTeam })} label="Work with the Cairn team" hint="The coordinator shares the work between agents: better on large tasks, and uses more." />` : null}
      </section>
      <section class="sf-block" aria-labelledby="sf-name-h">
        <h2 id="sf-name-h">Name</h2>
        <${Field} id="sf-name" error=${errorAt('name')}><input id="sf-name" class="input" aria-labelledby="sf-name-h" maxlength=${limits.nameLength} value=${form.name} placeholder="Morning summary" onInput=${(e) => set({ name: e.currentTarget.value })} /></${Field}>
      </section>
    </div>
    <aside class="sf-side"><div class="sf-sticky">
      <h2>What will happen</h2>
      <${Review} check=${check} gap=${gap} editing=${Boolean(task)} />
      <div class="sf-actions">
        <${Button} type="submit" variant="primary" busy=${saving} disabled=${Boolean(gap) || check.status !== 'ok'}>${task ? 'Save' : 'Schedule it'}</${Button}>
        <a class="btn btn-ghost" href=${href('scheduled', task?.id)}>Cancel</a>
      </div>
    </div></aside>
  </form>`;
}
