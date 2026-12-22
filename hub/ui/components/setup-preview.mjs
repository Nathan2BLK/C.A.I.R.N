// Setup preview dialog: preview first (POST {preview:true}), then apply the same action. Used for install,
// repair and pack toggles. Files are grouped per tool, Cairn's own copies fold away, skips are always listed.
import { html, useEffect, useState } from '../vendor/preact-htm.mjs';
import { action as postAction, apiMode } from '../lib/api.mjs';
import { previewSetup } from '../lib/model-setup.mjs';
import { plural } from '../lib/format.mjs';
import { Dialog } from './overlay.mjs';
import { Button, CommandHint } from './controls.mjs';
import { Skeleton, ErrorState } from './states.mjs';
import { Icon } from './icons.mjs';

const OP_ICON = { create: 'plus', update: 'edit', delete: 'minus', remove: 'minus' };

function FileGroup({ g }) {
  const rows = html`<ul class="setup-files">
    ${g.items.map((i) => html`<li class=${`setup-file op-${i.action}`}>
      <span class="setup-file-op" aria-hidden="true"><${Icon} name=${OP_ICON[i.action] || 'edit'} size=${12} /></span>
      <span class="setup-file-verb">${i.verb}</span>
      <code class="setup-file-path">${i.path}</code>
      ${i.edited ? html`<span class="badge badge-warn">edited by you</span>` : null}
    </li>`)}
  </ul>`;
  if (g.internal) {
    return html`<details class="setup-group is-internal">
      <summary><${Icon} name="chevronRight" size=${14} /><span class="setup-group-title">${g.title}</span>
        <span class="faint small">${plural(g.items.length, 'file')} in <code>${g.home}</code>. Your tools do not read these; Cairn uses them to check for changes.</span></summary>
      ${rows}
    </details>`;
  }
  return html`<section class="setup-group" aria-label=${`${g.title}: ${plural(g.items.length, 'file')}`}>
    <h3 class="setup-group-head"><span class="setup-group-title">${g.title}</span><code class="faint">${g.home}</code><span class="num faint">${g.items.length}</span></h3>
    ${rows}
  </section>`;
}

// A titled list of plan steps (doctor --fix) or plain facts (support report).
function PlanList({ l }) {
  return html`<section class=${`step-list is-${l.id}`} aria-label=${l.title}>
    <h3 class="sub-head">${l.title}</h3>
    <ol class="step-items">${l.items.map((i, n) => html`<li key=${n} class="step-item">
      ${i.head ? html`<p class="step-head"><strong>${i.head}</strong>${i.badge ? html` <span class="badge badge-info">${i.badge}</span>` : null}</p>` : null}
      ${i.code ? html`<code class="step-code">${i.code}</code>` : null}
      ${i.text ? html`<p class="small muted">${i.text}</p>` : null}
      ${i.sub ? html`<p class="faint small">${i.sub}</p>` : null}
    </li>`)}</ol>
  </section>`;
}

/**
 * <SetupPreviewDialog request={{action, params, title, verb, tone, pack}} onClose onApplied={(request, data) => …} />
 * Nothing changes until the verb button is pressed. Apply errors stay in the dialog with the reason.
 */
export function SetupPreviewDialog({ request, onClose, onApplied }) {
  const open = !!request;
  const [preview, setPreview] = useState({ status: 'idle' });
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState(null);
  const mock = apiMode().mode === 'mock';

  const load = async () => {
    if (!request) return;
    setPreview({ status: 'loading' });
    try {
      const env = await postAction(request.action, { ...(request.params || {}), preview: true });
      setPreview({ status: 'ready', data: previewSetup(request.action, env.data, { notes: env.notes || [], pack: request.pack, mock, packsAfter: mock ? request.packsAfter : null, tool: request.tool || null, toolName: request.toolName || null }) });
    } catch (error) { setPreview({ status: 'error', error }); }
  };
  useEffect(() => { if (open) { setApplyError(null); setApplying(false); load(); } }, [open, request && request.key]);

  const apply = async () => {
    setApplying(true); setApplyError(null);
    if (request.wait) request.wait.begin();
    try {
      const env = await postAction(request.action, { ...(request.params || {}) });
      setApplying(false);
      onApplied(request, env.data, env.notes || []);
    } catch (error) { setApplying(false); setApplyError(error); }
  };

  const d = preview.data;
  const close = applying ? undefined : onClose;
  return html`<${Dialog} open=${open} title=${request ? request.title : ''} onClose=${close} size="lg" className="setup-dialog"
    description="Preview first: nothing changes until you confirm."
    footer=${html`
      ${d ? html`<${CommandHint} cmd=${d.command} />` : html`<span></span>`}
      <div class="row">
        <${Button} variant="ghost" onClick=${onClose} disabled=${applying}>Cancel</${Button}>
        <${Button} variant=${request && request.tone === 'danger' ? 'danger' : 'primary'} busy=${applying}
          disabled=${preview.status !== 'ready' || (d && d.empty)} onClick=${apply}>${d && d.empty ? d.emptyVerb || 'Nothing to install' : request ? request.verb : 'Apply'}</${Button}>
      </div>`}>
    ${preview.status === 'loading' || preview.status === 'idle' ? html`<${Skeleton} lines=${6} label="Preparing the preview" />` : null}
    ${preview.status === 'error' ? html`<${ErrorState} error=${preview.error} onRetry=${load} what="the preview" />` : null}
    ${preview.status === 'ready' ? html`<div class="preview setup-preview">
      <p class="preview-summary"><${Icon} name="info" size=${16} /><span>${d.summary}</span></p>
      ${d.warning ? html`<p class="preview-blocked" role="note"><${Icon} name="alert" size=${16} /><span>${d.warning}</span></p>` : null}
      ${d.groups.length ? html`<div class="setup-groups">${d.groups.map((g) => html`<${FileGroup} key=${g.id} g=${g} />`)}</div>`
        : d.lists ? (d.empty && d.emptyText ? html`<p class="diff-empty"><${Icon} name="check" size=${16} />${d.emptyText}</p>` : null)
        : html`<p class="diff-empty"><${Icon} name="check" size=${16} />${d.empty ? 'Your tools already have the latest files.' : 'No file changes; only the pack list in ~/.cairn/config.json.'}</p>`}
      ${(d.lists || []).map((l) => html`<${PlanList} key=${l.id} l=${l} />`)}
      ${d.skipped.length ? html`<section class="setup-skipped" aria-label="Skipped files">
        <h3><${Icon} name="alert" size=${14} /> ${d.skippedTitle || `${plural(d.skipped.length, 'file')} will be skipped`}</h3>
        <ul>${d.skipped.map((s) => html`<li><code>${s.path}</code> <span class="muted">${s.reason}</span></li>`)}</ul>
        <p class="faint small">${d.skippedNote || 'Cairn never overwrites a file it did not write. Review it, then use cairn install --force in a terminal only if you mean it.'}</p>
      </section>` : null}
      <ul class="preview-facts">${d.facts.map((f) => html`<li><${Icon} name=${f.icon} size=${14} /> <span>${f.text}</span></li>`)}</ul>
      ${d.notes.length ? html`<ul class="setup-notes">${d.notes.map((n) => html`<li class="faint small">${n}</li>`)}</ul>` : null}
      ${applyError ? html`<div class="state state-error is-compact" role="alert">
        <span class="state-glyph" aria-hidden="true"><${Icon} name="alert" size=${18} /></span>
        <div class="state-text">
          <p class="state-title">The change did not finish</p>
          <p class="state-body">${applyError.message || 'Unknown error.'} Check your setup again to see what was written; cairn rollback restores the last backup.</p>
        </div>
      </div>` : null}
    </div>` : null}
  </${Dialog}>`;
}
