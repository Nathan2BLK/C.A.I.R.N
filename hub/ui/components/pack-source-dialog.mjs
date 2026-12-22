// Add, update or remove a pack that lives in its own repository, without the CLI. The same steps as
// `cairn pack add | update | remove`: the server fetches the pack (git over https, signed in by your
// git credential manager), checks it against the pack contract and shows what it found; nothing is
// written until you confirm. The confirmed add is pinned to the content hash that was previewed.
import { html, useEffect, useState } from '../vendor/preact-htm.mjs';
import { action as postAction } from '../lib/api.mjs';
import { packSourcePreview } from '../lib/model-setup.mjs';
import { Dialog } from './overlay.mjs';
import { Button, CommandHint } from './controls.mjs';
import { Icon } from './icons.mjs';

const HINT = {
  auth: 'Sign-in needed',
  ref: 'Unknown tag or commit',
  network: 'Host not reachable',
};

function Problem({ error }) {
  const detail = (error && error.detail && error.detail.error) || {};
  const findings = detail.findings || [];
  const title = HINT[detail.hint] || (detail.code === 'pack_invalid' ? 'The pack does not meet the pack contract' : detail.code === 'refused' ? 'Refused' : 'The pack could not be checked');
  return html`<div class="state state-error is-compact" role="alert">
    <span class="state-glyph" aria-hidden="true"><${Icon} name="alert" size=${18} /></span>
    <div class="state-text">
      <p class="state-title">${title}</p>
      <p class="state-body">${String((error && error.message) || 'Unknown error.').replace(/^Refused: /, '')}</p>
      ${findings.length ? html`<ul class="pack-findings small">${findings.map((f) => html`<li><code>${f.rule}</code> ${f.message}</li>`)}</ul>` : null}
    </div>
  </div>`;
}

function Preview({ p }) {
  return html`<div class="preview setup-preview">
    <p class="preview-summary"><${Icon} name="info" size=${16} /><span>${p.summary}</span></p>
    ${p.warnings.map((w) => html`<p class="preview-blocked" role="note"><${Icon} name="alert" size=${16} /><span>${w}</span></p>`)}
    ${p.pin && p.pin.sha256 ? html`<dl class="pack-pin small">
      <dt>Version</dt><dd class="num">${p.pin.version}</dd>
      ${p.pin.ref ? html`<dt>Tag or commit asked</dt><dd><code>${p.pin.ref}</code></dd>` : null}
      ${p.pin.commit ? html`<dt>Commit read</dt><dd><code>${p.pin.commit.slice(0, 12)}</code></dd>` : null}
      <dt>Content hash</dt><dd><code title=${p.pin.sha256}>${p.pin.sha256.slice(0, 16)}…</code></dd>
    </dl>` : null}
    <ul class="preview-facts">${p.facts.map((f) => html`<li><${Icon} name=${f.icon} size=${14} /> <span>${f.text}</span></li>`)}</ul>
    <${Capabilities} c=${p.capabilities} />
  </div>`;
}

// What the pack can make your tools do: MCP commands, auto-approve requests, skills that pre-approve tools
// or run commands, agent tools. For an update, what it adds (+) and drops (-).
function Capabilities({ c }) {
  if (!c) return null;
  const rows = [...c.list.map((text) => ['', text]), ...c.added.map((text) => ['+', text]), ...c.removed.map((text) => ['-', text])];
  if (!rows.length) return null;
  return html`<div class="pack-capabilities small">
    <p class="field-label">${c.list.length ? 'What it can make your tools do once enabled' : 'What changes in what it can do'}</p>
    <ul class="pack-findings">${rows.map(([mark, text]) => html`<li>${mark ? html`<code>${mark}</code> ` : null}${text}</li>`)}</ul>
  </div>`;
}

/**
 * <PackSourceDialog request={{ key, action: 'pack-add'|'pack-update'|'pack-remove', pack? }} onClose onApplied={(request, data) => …} />
 * pack-add asks for the address, the tag or commit and whether it is an organization pack, then checks it.
 * pack-update asks for the tag or commit (empty keeps the pinned one); pack-remove checks at once.
 */
export function PackSourceDialog({ request, onClose, onApplied }) {
  const open = !!request;
  const kind = request ? request.action : null;
  const pack = (request && request.pack) || null;
  const [source, setSource] = useState('');
  const [ref, setRef] = useState('');
  const [org, setOrg] = useState(false);
  const [check, setCheck] = useState({ status: 'idle' });
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState(null);

  const params = () => {
    if (kind === 'pack-add') return { source: source.trim(), ...(ref.trim() ? { ref: ref.trim() } : {}), ...(org ? { org: true } : {}) };
    if (kind === 'pack-update') return { id: pack.name, ...(ref.trim() ? { ref: ref.trim() } : {}) };
    return { id: pack.name };
  };

  const runCheck = async (e) => {
    if (e) e.preventDefault();
    if (kind === 'pack-add' && !source.trim()) { setCheck({ status: 'error', error: { message: 'Paste the https address of the pack repository first.' } }); return; }
    setCheck({ status: 'loading' }); setApplyError(null);
    const asked = params();
    try {
      const env = await postAction(kind, { ...asked, preview: true });
      setCheck({ status: 'ready', asked, preview: packSourcePreview(kind, env.data) });
    } catch (error) { setCheck({ status: 'error', error }); }
  };

  useEffect(() => {
    if (!open) return;
    setSource(''); setOrg(false); setApplying(false); setApplyError(null);
    // An update the last check found is proposed as is: its newer version tag, or the pinned branch.
    setRef(kind === 'pack-update' && pack ? (pack.update && pack.update.available && pack.update.latestRef) || pack.ref || '' : '');
    setCheck({ status: 'idle' });
    if (kind === 'pack-remove') runCheck();
  }, [open, request && request.key]);

  // Editing a field after a check asks for a new check: what is confirmed is always what was shown.
  const edit = (setter) => (e) => { setter(e.currentTarget.type === 'checkbox' ? e.currentTarget.checked : e.currentTarget.value); if (check.status !== 'idle' && check.status !== 'loading') setCheck({ status: 'idle' }); };

  const apply = async () => {
    setApplying(true); setApplyError(null);
    if (request.wait) request.wait.begin();
    const p = check.preview;
    // Pin to what was previewed: if the source changed in between, the server refuses (hash mismatch).
    const body = { ...check.asked, ...(kind !== 'pack-remove' && p.pin && p.pin.sha256 ? { sha256: p.pin.sha256 } : {}),
      // The capability diff was shown in the preview: confirming is the user's OK for what it adds.
      ...(kind === 'pack-update' && p.capabilities && p.capabilities.grew ? { yes: true } : {}) };
    try {
      const env = await postAction(kind, body);
      setApplying(false);
      onApplied(request, env.data, env.notes || []);
    } catch (error) { setApplying(false); setApplyError(error); }
  };

  const ready = check.status === 'ready';
  const title = kind === 'pack-add' ? 'Add a pack from a repository' : kind === 'pack-update' ? `Update ${pack ? pack.title : ''}` : `Remove ${pack ? pack.title : ''}`;
  const verb = kind === 'pack-add' ? 'Add the pack' : kind === 'pack-update' ? 'Update' : 'Remove';
  const close = applying ? undefined : onClose;
  return html`<${Dialog} open=${open} title=${title} onClose=${close} size="lg" className="setup-dialog pack-source-dialog"
    description=${kind === 'pack-remove' ? 'Preview first: nothing changes until you confirm.' : 'Cairn reads the pack and checks it first: nothing is installed until you confirm.'}
    footer=${html`
      ${ready && check.preview.command ? html`<${CommandHint} cmd=${check.preview.command} />` : html`<span></span>`}
      <div class="row">
        <${Button} variant="ghost" onClick=${onClose} disabled=${applying}>Cancel</${Button}>
        ${kind !== 'pack-remove' && !ready
          ? html`<${Button} variant="primary" icon="shield" busy=${check.status === 'loading'} onClick=${runCheck}>Check the pack</${Button}>`
          : html`<${Button} variant=${kind === 'pack-remove' ? 'danger' : 'primary'} busy=${applying} disabled=${!ready} onClick=${apply}>${verb}</${Button}>`}
      </div>`}>
    ${kind === 'pack-add' ? html`<form class="pack-source-form" onSubmit=${runCheck} noValidate>
      <label class="field-label" for="pack-source-url">Repository address</label>
      <input id="pack-source-url" class="input" type="text" value=${source} spellcheck="false" autocomplete="off" maxlength="1024"
        placeholder="https://github.com/owner/my-pack.git" onInput=${edit(setSource)} aria-describedby="pack-source-url-help" />
      <p id="pack-source-url-help" class="faint small">The https address you would give to git clone. A private repository works when git on this computer is signed in to its host (your git credential manager): Cairn never asks for a password and keeps none.</p>
      <label class="field-label" for="pack-source-ref">Tag or commit</label>
      <input id="pack-source-ref" class="input pack-ref-input" type="text" value=${ref} spellcheck="false" autocomplete="off" maxlength="200"
        placeholder="v0.1.0" onInput=${edit(setRef)} aria-describedby="pack-source-ref-help" />
      <p id="pack-source-ref-help" class="faint small">A release tag such as v0.1.0 (recommended) or a full commit id. Empty takes the default branch as it is now.</p>
      <label class="pack-org small"><input type="checkbox" checked=${org} onChange=${edit(setOrg)} />
        <span><strong>Organization pack</strong>: the rules your company or team shares. Its rules sit above community packs; tick it only for a pack you trust as your organization’s.</span></label>
      <button type="submit" hidden></button>
    </form>` : null}
    ${kind === 'pack-update' ? html`<form class="pack-source-form" onSubmit=${runCheck} noValidate>
      <p class="small muted">From <code>${pack && pack.source}</code>${pack && pack.ref ? html`, pinned at <code>${pack.ref}</code>` : null}.</p>
      <label class="field-label" for="pack-update-ref">Tag or commit</label>
      <input id="pack-update-ref" class="input pack-ref-input" type="text" value=${ref} spellcheck="false" autocomplete="off" maxlength="200"
        placeholder=${(pack && pack.ref) || 'v0.2.0'} onInput=${edit(setRef)} />
      <p class="faint small">Type the new tag to move to it, or keep the current one to fetch it again.</p>
      <button type="submit" hidden></button>
    </form>` : null}
    ${check.status === 'loading' ? html`<p class="small muted" role="status"><${Icon} name="refresh" size=${14} /> ${kind === 'pack-remove' ? 'Preparing the preview…' : 'Fetching and checking the pack…'}</p>` : null}
    ${check.status === 'error' ? html`<${Problem} error=${check.error} />` : null}
    ${ready ? html`<${Preview} p=${check.preview} />` : null}
    ${applyError ? html`<${Problem} error=${applyError} />` : null}
  </${Dialog}>`;
}
