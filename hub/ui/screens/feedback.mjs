// Feedback: tell the Cairn project what is broken, what you would like and where Cairn is too rigid, without
// anything private leaving this computer. You write; Cairn cleans the text here and shows exactly what will be
// sent; GitHub's own issue form opens in your browser with it filled in and you press its button. Cairn sends
// nothing itself and holds no account. Your own list of words to keep out stays in your hub settings.
import { html, useEffect, useMemo, useState } from '../vendor/preact-htm.mjs';
import { useStore } from '../lib/hooks.mjs';
import { settings, updateSettings } from '../lib/settings.mjs';
import { PageHeader, Notice } from '../components/page.mjs';
import { Card } from '../components/card.mjs';
import { Button, Checkbox, CopyButton, Field, IconButton, copyText } from '../components/controls.mjs';
import { Icon } from '../components/icons.mjs';
import { diagnosticsVersion } from '../lib/diagnostics.mjs';
import { platformOf, osName } from '../lib/platform.mjs';
import {
  FEEDBACK_KINDS, MAX_FIELD, MAX_TITLE, MAX_TERM, feedbackKind, prepareIssue, issueText, issueUrl, issueReadiness,
  foundSummary, normalizeTerms, termProblem,
} from '../lib/feedback.mjs';

const SECURITY_URL = 'https://github.com/Nathan2BLK/C.A.I.R.N/security/advisories/new';

function KindPicker({ kind, onPick }) {
  return html`<div class="fb-kinds" role="radiogroup" aria-label="What kind of feedback">
    ${FEEDBACK_KINDS.map((k) => html`<button key=${k.id} type="button" class=${`fb-kind ${k.id === kind ? 'is-on' : ''}`} role="radio" aria-checked=${String(k.id === kind)} onClick=${() => onPick(k.id)}>
      <span class="fb-kind-icon" aria-hidden="true"><${Icon} name=${k.icon} size=${18} /></span>
      <span class="fb-kind-name">${k.label}</span>
      <span class="fb-kind-pitch">${k.pitch}</span>
    </button>`)}
  </div>`;
}

function OwnWords({ terms }) {
  const [draft, setDraft] = useState('');
  const [problem, setProblem] = useState(null);
  const add = () => {
    const issue = termProblem(draft, terms);
    if (issue) { setProblem(issue); return; }
    updateSettings({ feedbackTerms: normalizeTerms([...terms, draft]) });
    setDraft('');
    setProblem(null);
  };
  return html`<${Card} title="Your own words to keep out" count=${terms.length || undefined}>
    <p class="small fb-note">Names of your employer, your clients, your projects or products. Cairn takes them out of every report, in any case and with or without spaces, before you see the preview. The list stays in your own hub settings on this computer and is never sent anywhere.</p>
    ${terms.length ? html`<ul class="fb-terms" aria-label="Words kept out">
      ${terms.map((term) => html`<li key=${term} class="fb-term"><span>${term}</span>
        <${IconButton} icon="close" size="sm" label=${`Stop taking out ${term}`} onClick=${() => updateSettings({ feedbackTerms: terms.filter((t) => t !== term) })} /></li>`)}
    </ul>` : html`<p class="small fb-empty">Nothing yet. Add the names you must never let out, even by accident.</p>`}
    <form class="fb-add" onSubmit=${(e) => { e.preventDefault(); add(); }}>
      <${Field} id="fb-term" label="Add a word or a name" error=${problem}>
        <input id="fb-term" class="input" type="text" maxlength=${MAX_TERM} autocomplete="off" spellcheck="false" value=${draft}
          onInput=${(e) => { setDraft(e.currentTarget.value); setProblem(null); }} />
      </${Field}>
      <${Button} type="submit" size="md" icon="plus" disabled=${!draft.trim()}>Add</${Button}>
    </form>
  </${Card}>`;
}

export function FeedbackScreen() {
  const terms = useStore(settings, (s) => s.feedbackTerms || []);
  const [kindId, setKindId] = useState('bug');
  const [title, setTitle] = useState('');
  const [values, setValues] = useState({});
  const [withSystem, setWithSystem] = useState(true);
  const [readFor, setReadFor] = useState(null);
  useEffect(() => { document.title = 'Feedback · Cairn'; }, []);

  const kind = feedbackKind(kindId);
  const version = diagnosticsVersion();
  const system = withSystem ? { version, line: `Cairn ${version || 'version unknown'}, ${osName(platformOf())}` } : null;
  const issue = useMemo(() => prepareIssue(kindId, { title, values, terms, system }), [kindId, title, values, terms, withSystem, version]);
  const text = issueText(issue);
  // The tick is for this exact text: when anything changes (a word, the kind, the list), it has to be read again.
  const confirmed = readFor === text;
  const ready = issueReadiness(issue, { confirmed });
  const link = issueUrl(issue);
  const summary = foundSummary(issue.found);
  const pick = (id) => { setKindId(id); setReadFor(null); };
  const setField = (id, value) => setValues((old) => ({ ...old, [id]: value }));

  return html`<div class="page page-feedback">
    <${PageHeader} title="Feedback"
      lede="Tell the Cairn project what is broken, what you would like, or where Cairn is too rigid for you. You stay in control of every word: Cairn cleans the text here, shows you what will be sent, and GitHub opens with it filled in." />
    <${Notice} tone="info" icon="shield">
      Reports are <strong>public</strong> on the Cairn project at GitHub, and you need a free GitHub account to send one. Cairn sends nothing on its own and attaches nothing: no notes, no files, no usage. For a security problem, use the <a href=${SECURITY_URL} target="_blank" rel="noopener noreferrer">private report form</a> instead.
    </${Notice}>
    <div class="fb-grid">
      <div class="fb-main">
        <section class="fb-step" aria-labelledby="fb-h-kind">
          <h2 id="fb-h-kind" class="fb-h">1. What is it about?</h2>
          <${KindPicker} kind=${kindId} onPick=${pick} />
        </section>
        <section class="fb-step" aria-labelledby="fb-h-text">
          <h2 id="fb-h-text" class="fb-h">2. Say it in your own words</h2>
          <${Field} id="fb-title" label="Title" hint=${kind.titleHint}>
            <input id="fb-title" class="input" type="text" maxlength=${MAX_TITLE} value=${title} onInput=${(e) => setTitle(e.currentTarget.value)} />
          </${Field}>
          ${kind.fields.map((f) => html`<${Field} key=${`${kind.id}-${f.id}`} id=${`fb-${f.id}`} label=${`${f.label}${f.required ? '' : ' (optional)'}`} hint=${f.hint}>
            <textarea id=${`fb-${f.id}`} class="input fb-text" rows="5" maxlength=${MAX_FIELD} value=${values[f.id] || ''} onInput=${(e) => setField(f.id, e.currentTarget.value)}></textarea>
          </${Field}>`)}
          <${Checkbox} checked=${withSystem} onChange=${setWithSystem} label="Add my Cairn version and system"
            hint=${`Shown as: Cairn ${version || '(version unknown)'}, ${osName(platformOf())}. Nothing else about your computer.`} />
          <p class="small fb-note">A file from Settings › Export diagnostics is anonymous too, but Cairn never attaches it: add it yourself on GitHub if a report needs it, after reading it.</p>
        </section>
        <${OwnWords} terms=${terms} />
      </div>
      <aside class="fb-side" aria-label="What will be sent">
        <${Card} title="3. Read what will be sent">
          <pre class="fb-preview" tabindex="0" aria-label="Text that will be sent">${text}</pre>
          ${summary ? html`<p class="fb-removed small" role="status"><${Icon} name="shield" size=${14} /> Cairn took out ${summary.parts.join(', ')}. Check that nothing private is left.</p>`
            : html`<p class="fb-removed small" role="status">Nothing needed taking out. Read it anyway: Cairn cannot know every name.</p>`}
          <${Checkbox} checked=${confirmed} onChange=${(on) => setReadFor(on ? text : null)} disabled=${!!issue.empty.length}
            label="I read it: it holds nothing about my employer, my clients or my private notes." />
          <div class="fb-send">
            ${ready.ready && !link.tooLong
              ? html`<a class="btn btn-primary btn-md" href=${link.url} target="_blank" rel="noopener noreferrer"><${Icon} name="external" size=${16} /><span>Open on GitHub</span></a>`
              : ready.ready
                ? html`<${Button} variant="primary" icon="external" onClick=${async () => { if (await copyText(text)) window.open(link.url, '_blank', 'noopener'); }}>Copy the text, then open GitHub</${Button}>`
                : html`<${Button} variant="primary" icon="external" disabled>Open on GitHub</${Button}>`}
            ${ready.ready ? html`<${CopyButton} text=${link.url} label="Copy the link" size="md" variant="ghost" />` : null}
          </div>
          <p class="small fb-note" role="status">${ready.ready
            ? (link.tooLong ? 'The text is too long for a link: it is copied, and GitHub opens a blank form to paste it into.' : 'GitHub opens in your browser with this text filled in. Nothing is sent until you press its Submit button, and you can still change every word there. If no browser opens (some work computers block it), copy the link and paste it in your browser.')
            : ready.why}</p>
        </${Card}>
      </aside>
    </div>
  </div>`;
}
