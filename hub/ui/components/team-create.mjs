// Team › Create: make your own agents, skills, modes, rules and packs, checked as you type by the same core as
// `cairn new` (core/author). Two ways in: describe it and let the coach build it with you in your AI tool, or
// fill the guided form here. Reads GET /api/author; checks with author-check (no change), saves with author-save.
import { html, useEffect, useMemo, useRef, useState } from '../vendor/preact-htm.mjs';
import { useResource, invalidate } from '../lib/hooks.mjs';
import { action } from '../lib/api.mjs';
import { runAction } from '../lib/ui.mjs';
import { href } from '../lib/router.mjs';
import { Card } from './card.mjs';
import { Badge } from './badge.mjs';
import { Button, Checkbox, CopyButton, Field, Segmented, CommandHint } from './controls.mjs';
import { EmptyState, ErrorState, Skeleton } from './states.mjs';
import { Icon } from './icons.mjs';
import { toast } from './toast.mjs';
import { aiPrompt, draftToSend, findingsByField, shownValue } from '../lib/model-author.mjs';

const CHECK_DELAY_MS = 400;
const DEFAULT_PACK = 'my-team';
const KIND_ICON = { skill: 'spark', agent: 'team', mode: 'route', rule: 'shield', 'brain-template': 'brain', pack: 'pack' };
const KIND_WORD = { skill: 'Skill', agent: 'Agent', mode: 'Mode', rule: 'Rule', 'brain-template': 'Brain template', pack: 'Pack' };

const severityWord = { error: 'Must fix', warn: 'Cairn practice', info: 'Good to know' };
const severityTone = { error: 'error', warn: 'warn', info: 'neutral' };

function useLiveCheck(kind, values, fields, target, editing) {
  const [check, setCheck] = useState({ status: 'idle', data: null, error: null });
  const seq = useRef(0);
  const request = { kind, draft: draftToSend(kind, values, fields), target, editing };
  const body = JSON.stringify(request);
  useEffect(() => {
    if (!kind) return undefined;
    const mine = ++seq.current;
    setCheck((c) => ({ ...c, status: 'checking' }));
    const timer = setTimeout(async () => {
      try {
        const env = await action('author-check', request);
        if (mine === seq.current) setCheck({ status: 'ready', data: env.data, error: null });
      } catch (error) {
        if (mine === seq.current) setCheck({ status: 'error', data: null, error });
      }
    }, CHECK_DELAY_MS);
    return () => clearTimeout(timer);
  }, [body]);
  return check;
}

function FieldInput({ field, value, onChange, finding, touched }) {
  const id = `cr-${field.id}`;
  const hintId = `${id}-hint`;
  const show = finding && (touched || finding.severity !== 'error' || finding.rule !== 'required');
  const invalid = show && finding.severity === 'error' ? 'true' : undefined;
  const label = html`${field.label}${field.required ? null : html` <span class="faint">(optional)</span>`}`;
  const hint = html`${field.help}${field.example ? html` <span class="cr-example">Example: <q>${String(field.example).split('\n')[0]}</q></span>` : null}`;
  const message = show ? html`<span class=${`cr-finding is-${finding.severity}`}><${Icon} name=${finding.severity === 'error' ? 'problem' : 'info'} size=${13} />${finding.message}</span>` : null;

  if (field.type === 'boolean') {
    return html`<div class="field cr-field"><${Checkbox} checked=${value} onChange=${onChange} label=${field.label} hint=${field.help} />${message}</div>`;
  }
  if (field.type === 'choice') {
    const options = (field.options || []).map((o) => ({ value: o, label: o[0].toUpperCase() + o.slice(1), title: field.explain?.[o] }));
    return html`<div class="field cr-field">
      <span class="field-label" id=${`${id}-label`}>${label}</span>
      <${Segmented} label=${field.label} value=${value || ''} options=${options} onChange=${onChange} />
      <p class="field-hint">${value && field.explain?.[value] ? field.explain[value] : field.help}</p>${message}
    </div>`;
  }
  if (field.type === 'choices') {
    const picked = new Set(value);
    return html`<fieldset class="field cr-field cr-choices">
      <legend class="field-label">${label}</legend>
      <p class="field-hint">${field.help}</p>
      <div class="cr-choice-grid">${(field.options || []).map((o) => html`<${Checkbox} key=${o} checked=${picked.has(o)} label=${o} hint=${field.explain?.[o]}
        onChange=${(on) => onChange(on ? [...picked, o] : [...picked].filter((x) => x !== o))} />`)}</div>
      ${message}
    </fieldset>`;
  }
  const multi = field.type === 'long' || field.type === 'list';
  return html`<${Field} id=${id} label=${label} className="cr-field">
    ${multi
      ? html`<textarea id=${id} class="input" rows=${field.type === 'list' ? 4 : 3} value=${value}
          aria-invalid=${invalid} aria-describedby=${hintId} onInput=${(e) => onChange(e.currentTarget.value)}></textarea>`
      : html`<input id=${id} class="input" value=${value} spellcheck=${field.id === 'name' ? 'false' : undefined}
          aria-invalid=${invalid} aria-describedby=${hintId} onInput=${(e) => onChange(e.currentTarget.value)} />`}
    <p class="field-hint" id=${hintId}>${field.type === 'list' ? html`One per line. ` : null}${hint}</p>
    ${message}
  </${Field}>`;
}

function Impact({ impact }) {
  const rows = Object.entries(impact || {}).filter(([, v]) => v && typeof v.value === 'number');
  if (!rows.length) return null;
  const name = { everyTurn: 'Every turn', bodyWords: 'When it is used', contractWords: 'When it is dispatched', coordinator: 'Every turn (coordinator)', instructions: 'Every turn (rules)' };
  return html`<div class="cr-impact">
    <h3 class="cr-side-head">What it costs</h3>
    ${rows.map(([key, v]) => html`<div class="cr-meter" key=${key}>
      <div class="cr-meter-top"><span>${name[key] || key}</span><span class="num">${v.value} / ${v.limit} words${v.added ? html` <span class="faint">(+${v.added})</span>` : null}</span></div>
      <meter min="0" max=${v.limit} low=${Math.round(v.limit * 0.75)} high=${Math.round(v.limit * 0.9)} optimum="0" value=${v.value}>${v.value} of ${v.limit}</meter>
      ${v.note ? html`<p class="faint small">${v.note}</p>` : null}
    </div>`)}
  </div>`;
}

function CheckPanel({ check, kind }) {
  const d = check.data;
  const findings = d?.findings || [];
  return html`<aside class="cr-side" aria-label="Cairn's checks">
    <div class="cr-side-status" aria-live="polite">
      ${check.status === 'checking' ? html`<span class="muted small"><span class="btn-spinner" aria-hidden="true"></span> Checking…</span>`
        : check.status === 'error' ? html`<span class="cr-finding is-error"><${Icon} name="problem" size=${14} />The check did not run: ${check.error?.message}</span>`
        : !d ? html`<span class="faint small">Cairn checks as you type.</span>`
        : d.clean ? html`<${Badge} tone="ok" icon="check">Meets Cairn's practices</${Badge}>`
        : d.ok ? html`<${Badge} tone="warn" icon="info">${findings.filter((f) => f.severity === 'warn').length} to improve</${Badge}>`
        : html`<${Badge} tone="error" icon="problem">${findings.filter((f) => f.severity === 'error').length} to fix before saving</${Badge}>`}
    </div>
    ${findings.length ? html`<ul class="cr-findings">${findings.map((f, i) => html`<li key=${i} class=${`is-${f.severity}`}>
      <span class="cr-sev">${severityWord[f.severity] || f.severity}</span> ${f.message}</li>`)}</ul>` : null}
    ${d ? html`<${Impact} impact=${d.impact} />` : null}
    ${d?.file?.content ? html`<details class="cr-preview" open=${kind !== 'agent'}>
      <summary><${Icon} name="note" size=${14} />The file Cairn writes: <code>${d.file.file}</code></summary>
      <pre class="cr-pre">${d.file.content}</pre>
    </details>` : null}
  </aside>`;
}

function WhereChooser({ kindInfo, target, setTarget, packs }) {
  const allowed = kindInfo.targets.filter((t) => t === 'personal' || t === 'pack');
  const packIds = packs.length ? packs : [DEFAULT_PACK];
  const options = allowed.map((t) => ({ value: t, label: t === 'personal' ? 'Just for me' : 'In one of my packs' }));
  return html`<div class="cr-where">
    ${options.length > 1 ? html`<div class="field"><span class="field-label">Where it goes</span>
      <${Segmented} label="Where it goes" value=${target.kind} options=${options} onChange=${(v) => setTarget(v === 'pack' ? { kind: 'pack', pack: target.pack || packIds[0] } : { kind: 'personal' })} />
      <p class="field-hint">${target.kind === 'personal' ? 'Your personal pack: yours only, never shared.' : 'A pack in your workshop, checked, added to Cairn and turned on when you save. You can push it to a repository to share it.'}</p>
    </div>` : html`<p class="muted small">${kindInfo.label}s live in a pack: Cairn keeps yours in your workshop and adds it when you save.</p>`}
    ${target.kind === 'pack' ? html`<${Field} id="cr-pack" label="Pack" hint=${packs.length ? 'One of your packs, or a new id (lowercase words joined by "-").' : `Your first pack: Cairn makes ${DEFAULT_PACK} unless you name it otherwise.`}>
      <input id="cr-pack" class="input" list="cr-pack-ids" value=${target.pack || ''} spellcheck="false" onInput=${(e) => setTarget({ kind: 'pack', pack: e.currentTarget.value.trim() })} />
      <datalist id="cr-pack-ids">${packIds.map((id) => html`<option value=${id}></option>`)}</datalist>
    </${Field}>` : null}
  </div>`;
}

function Editor({ data, kind, start, onClose }) {
  const kindInfo = data.kinds.find((k) => k.id === kind);
  const fields = kindInfo.fields;
  const [values, setValues] = useState(() => Object.fromEntries(fields.map((f) => [f.id, shownValue(f, start?.draft?.[f.id])])));
  const [touched, setTouched] = useState(() => new Set(start ? fields.map((f) => f.id) : []));
  const [advanced, setAdvanced] = useState(() => fields.some((f) => f.advanced && start?.draft?.[f.id]));
  const [target, setTarget] = useState(() => start?.target || (kindInfo.targets.includes('personal') ? { kind: 'personal' } : { kind: 'pack', pack: data.packs[0] || DEFAULT_PACK }));
  const [force, setForce] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(null);
  const editing = start?.editing || null;
  const sendTarget = kind === 'pack' ? undefined : target;
  const check = useLiveCheck(kind, values, fields, sendTarget, editing);
  const byField = findingsByField(check.data?.findings);
  const set = (id) => (v) => { setValues((s) => ({ ...s, [id]: v })); setTouched((t) => new Set(t).add(id)); setForce(false); };
  const shown = fields.filter((f) => !f.advanced || advanced);
  const usesAdvanced = fields.some((f) => f.advanced && String(values[f.id] || '').trim());
  const ok = check.status === 'ready' && check.data?.ok;
  const clean = ok && check.data.clean;

  const save = async () => {
    setTouched(new Set(fields.map((f) => f.id)));
    if (!ok) return;
    setSaving(true);
    try {
      const env = await action('author-save', { kind, draft: draftToSend(kind, values, fields), target: sendTarget, editing, force: !clean && force });
      setSaved(env.data);
      invalidate('/api/author'); invalidate('/api/agents'); invalidate('/api/overview');
      toast({ tone: 'ok', title: `${kindInfo.label} saved`, body: (env.notes || []).join('. ') || 'Install to put it in your tools.' });
    } catch (error) {
      toast({ tone: 'error', title: 'Not saved', body: error.message, timeout: 9000 });
    } finally { setSaving(false); }
  };

  if (saved) {
    return html`<${Card} title=${`${kindInfo.label} saved`}>
      <div class="cr-saved">
        <p>${values.name || values.id ? html`<code>${values.name || values.id}</code> ` : 'It '}is saved${saved.published ? html` in the <span class="kind-tag">${saved.published.pack}</span> pack, which Cairn ${saved.published.action} and turned on` : ''}.</p>
        ${saved.install ? html`<p class="muted">Your tools get it once Cairn installs again; then start a new session in your tool.</p>` : null}
        ${kind === 'brain-template' ? html`<p class="muted">It is offered when you add a brain (Brain › Add a brain… › a new brain from a template) and by <code>cairn init --template ${values.id}</code>. Push the pack's folder to share it.</p>` : null}
        <div class="cr-actions">
          ${saved.install ? html`<${Button} variant="primary" icon="play" onClick=${() => runAction('install', { label: 'Install' })}>Install in my tools…</${Button}>` : null}
          ${kind === 'brain-template' ? html`<a class="btn btn-primary btn-md" href="#/brain"><${Icon} name="brain" size=${16} /><span>Create a brain from it…</span></a>` : null}
          <${Button} icon="plus" onClick=${onClose}>Create something else</${Button}>
        </div>
      </div>
    </${Card}>`;
  }

  return html`<div class="cr-editor">
    <div class="cr-editor-head">
      <${Button} variant="ghost" size="sm" icon="undo" onClick=${onClose}>Back</${Button}>
      <h2 class="cr-title"><${Icon} name=${KIND_ICON[kind]} size=${18} />${editing ? `Change ${editing}` : `New ${kindInfo.label.toLowerCase()}`}</h2>
      <p class="muted">${kindInfo.what} <span class="faint">${kindInfo.cost}</span></p>
    </div>
    <div class="cr-grid">
      <form class="cr-form card card-pad" onSubmit=${(e) => { e.preventDefault(); save(); }} novalidate>
        ${kind !== 'pack' ? html`<${WhereChooser} kindInfo=${kindInfo} target=${target} setTarget=${(t) => { setTarget(t); setForce(false); }} packs=${data.packs} />` : null}
        ${shown.map((f) => html`<${FieldInput} key=${f.id} field=${f} value=${values[f.id]} onChange=${set(f.id)} finding=${byField.get(f.id)} touched=${touched.has(f.id)} />`)}
        ${fields.some((f) => f.advanced) ? html`<${Checkbox} checked=${advanced} onChange=${setAdvanced} label="Write the whole text myself"
          hint=${usesAdvanced ? 'Your own text replaces the guided fields above.' : 'For people who know the format: one field for the full text instead of the guided ones.'} />` : null}
        ${ok && !clean ? html`<${Checkbox} checked=${force} onChange=${setForce} label="Save it with the points to improve, on purpose"
          hint="Cairn's practices keep your team cheap and reliable. Saving anyway is your call." />` : null}
        <div class="cr-actions">
          <${Button} type="submit" variant="primary" icon="check" busy=${saving} disabled=${!ok || (!clean && !force)}>${editing ? 'Save the change' : 'Save'}</${Button}>
          <${CommandHint} cmd=${`cairn new ${kind}${editing ? ` --edit ${editing}` : ''}`} />
        </div>
        ${check.status === 'ready' && !ok ? html`<p class="faint small">Saving opens once the points marked "Must fix" are done.</p>` : null}
      </form>
      <${CheckPanel} check=${check} kind=${kind} />
    </div>
  </div>`;
}

function AskAi({ kind }) {
  const [text, setText] = useState('');
  const prompt = aiPrompt(text, kind);
  const workspace = `#/workspace/new?${new URLSearchParams({ text: prompt })}`;
  return html`<section class="cr-ai card card-pad" aria-labelledby="cr-ai-h">
    <div class="cr-ai-top">
      <span class="cr-ai-mark" aria-hidden="true"><${Icon} name="spark" size=${20} /></span>
      <div>
        <h2 id="cr-ai-h" class="cr-title">Create it with the coach</h2>
        <p class="muted small">Say what you need in your own words. The coach asks what it needs, picks the right kind, writes it with you and runs the same checks as this page. Nothing is saved before you say yes.</p>
      </div>
    </div>
    <${Field} id="cr-ai-text" label="What do you need?" hint="For example: someone who reviews my SQL before I run it, or a checklist I follow before each release.">
      <textarea id="cr-ai-text" class="input" rows="3" value=${text} onInput=${(e) => setText(e.currentTarget.value)}></textarea>
    </${Field}>
    <div class="cr-actions">
      <a class="btn btn-primary btn-md" href=${workspace}><${Icon} name="terminal" size=${16} /><span>Start in Workspace</span></a>
      <${CopyButton} text=${prompt} label="Copy for my AI tool" size="md" />
    </div>
    <p class="faint small">Or type <code>/create</code> in Claude Code, Copilot or Kiro chat with the Cairn coordinator.</p>
  </section>`;
}

function KindCards({ kinds, onPick }) {
  return html`<section class="cr-kinds" aria-label="Or fill it in here">
    <h2 class="cr-section-head">Or fill it in here, step by step</h2>
    <div class="cr-kind-grid">
      ${kinds.map((k) => html`<button type="button" key=${k.id} class="cr-kind card" onClick=${() => onPick(k.id)}>
        <span class="cr-kind-top"><${Icon} name=${KIND_ICON[k.id]} size=${18} /><strong>${k.label}</strong></span>
        <span class="cr-kind-what">${k.what}</span>
        <span class="cr-kind-pick"><span class="faint">Pick it when</span> ${k.pick.charAt(0).toLowerCase()}${k.pick.slice(1)}</span>
      </button>`)}
    </div>
  </section>`;
}

function itemTarget(item) { return item.target?.kind === 'pack' ? { kind: 'pack', pack: item.target.pack } : { kind: 'personal' }; }

function CreationRow({ item, onEdit }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const remove = async () => {
    setBusy(true);
    try {
      await action('author-remove', { kind: item.kind, name: item.name, target: itemTarget(item) });
      invalidate('/api/author'); invalidate('/api/agents');
      toast({ tone: 'ok', title: `${item.name} removed`, body: 'Install again so your tools drop it too.' });
    } catch (error) {
      toast({ tone: 'error', title: 'Not removed', body: error.message, timeout: 9000 });
    } finally { setBusy(false); setAsking(false); }
  };
  return html`<li class="cr-item">
    <span class="cr-item-kind"><${Icon} name=${KIND_ICON[item.kind] || 'note'} size=${14} />${KIND_WORD[item.kind] || item.kind}</span>
    <span class="cr-item-main"><strong>${item.name}</strong>${item.description ? html`<span class="faint small">${item.description}</span>` : null}</span>
    <span class="cr-item-actions">
      ${asking
        ? html`<span class="small">Remove it?</span><${Button} size="sm" variant="danger" busy=${busy} onClick=${remove}>Remove</${Button}><${Button} size="sm" variant="ghost" onClick=${() => setAsking(false)}>Keep</${Button}>`
        : html`<${Button} size="sm" icon="edit" onClick=${() => onEdit(item)}>Change</${Button}><${Button} size="sm" variant="ghost" onClick=${() => setAsking(true)}>Remove…</${Button}>`}
    </span>
  </li>`;
}

function Creations({ creations, onEdit }) {
  const personal = creations.personal || [];
  const packs = creations.packs || [];
  if (!personal.length && !packs.some((p) => p.items.length)) return null;
  return html`<${Card} id="cr-mine" title="What you made" source="cairn new list">
    ${personal.length ? html`<h3 class="cr-group">Just for me <span class="faint small">(personal pack)</span></h3>
      <ul class="cr-list">${personal.map((item) => html`<${CreationRow} key=${`${item.kind}:${item.name}`} item=${item} onEdit=${onEdit} />`)}</ul>` : null}
    ${packs.map((p) => html`<h3 class="cr-group"><span class="kind-tag">${p.id}</span> ${p.title} ${p.added ? null : html`<${Badge} tone="warn">Not added yet</${Badge}>`}</h3>
      ${p.items.length ? html`<ul class="cr-list">${p.items.map((item) => html`<${CreationRow} key=${`${item.kind}:${item.name}`} item=${item} onEdit=${onEdit} />`)}</ul>` : html`<p class="faint small cr-group-empty">Empty for now.</p>`}`)}
  </${Card}>`;
}

/** <CreateView query /> the Team › Create tab. `query.kind` opens the form for that kind at once. */
export function CreateView({ query = {} }) {
  const res = useResource('/api/author');
  const [open, setOpen] = useState(null); // { kind, start? }
  const data = res.env?.data;
  const kinds = useMemo(() => (data?.kinds || []), [data]);
  useEffect(() => { if (query.kind && kinds.some((k) => k.id === query.kind) && !open) setOpen({ kind: query.kind }); }, [query.kind, kinds.length]);

  const edit = async (item) => {
    try {
      const env = await action('author-load', { kind: item.kind, name: item.name, target: itemTarget(item) });
      setOpen({ kind: item.kind, start: { draft: env.data.draft, editing: env.data.editing || item.name, target: itemTarget(item) }, key: Date.now() });
    } catch (error) {
      toast({ tone: 'error', title: `Cannot open ${item.name}`, body: error.message, timeout: 9000 });
    }
  };

  if (res.status === 'loading' && !data) return html`<div class="tm-stack"><div class="card card-pad"><${Skeleton} lines=${6} /></div></div>`;
  if (!data) return html`<${ErrorState} error=${res.error} onRetry=${res.reload} what="what you can create" />`;

  return html`<div class="tm-stack cr-page">
    ${open ? html`<${Editor} key=${open.key || open.kind} data=${data} kind=${open.kind} start=${open.start} onClose=${() => setOpen(null)} />` : html`
      <${AskAi} />
      <${KindCards} kinds=${kinds} onPick=${(kind) => setOpen({ kind })} />
      <${Creations} creations=${data.creations || {}} onEdit=${edit} />
      ${!(data.creations?.personal || []).length && !(data.creations?.packs || []).length ? html`<${EmptyState} compact icon="spark" title="Nothing of yours yet"
        body="What you make here lands in your personal pack or in your own pack in the workshop, never in Cairn's shipped packs, so an update never overwrites it." />` : null}
      <p class="faint small cr-foot">Every-turn load now: coordinator ${data.words?.coordinator ?? '–'} of ${data.limits?.coordinatorWords} words, rules ${data.words?.instructions ?? '–'} of ${data.limits?.instructionsWords}, skill list ${data.words?.skillList ?? '–'} of ${data.limits?.skillListWords}. <a href=${href('team')}>See the team</a></p>`}
  </div>`;
}
