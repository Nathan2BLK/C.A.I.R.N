// Overlays: Dialog (modal, protected focus), Drawer (side sheet for details), ConfirmDialog (preview, then apply).
import { html, useEffect, useRef, useState } from '../vendor/preact-htm.mjs';
import { Icon } from './icons.mjs';
import { Button, IconButton, CommandHint } from './controls.mjs';
import { DiffView } from './diff.mjs';
import { Skeleton, ErrorState } from './states.mjs';
import { action as runAction } from '../lib/api.mjs';
import { previewModel } from '../lib/model.mjs';
import { plural } from '../lib/format.mjs';

// Focus: the element that opened an overlay gets focus back when it closes (unless the caller moved focus
// on purpose, for example to the next proposal). The primary button of a dialog takes the first focus.
function useDialog(open, onClose) {
  const ref = useRef(null);
  const opener = useRef(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) {
      opener.current = document.activeElement && document.activeElement !== document.body ? document.activeElement : null;
      el.showModal();
      const primary = el.querySelector('[data-autofocus]:not(:disabled), .dialog-foot .btn-primary:not(:disabled)');
      if (primary) primary.focus();
    }
    if (!open && el.open) {
      el.close();
      const back = opener.current;
      opener.current = null;
      // Restore only when focus fell back to the page; a caller that moved focus (next proposal) wins.
      requestAnimationFrame(() => {
        const active = document.activeElement;
        if (back && back.isConnected && (!active || active === document.body || active === el || el.contains(active))) back.focus({ preventScroll: true });
      });
    }
  }, [open]);
  // The confirm dialog is keyed per request, so it unmounts instead of closing: restore the focus then too.
  useEffect(() => () => {
    const back = opener.current;
    opener.current = null;
    if (back) requestAnimationFrame(() => { if (back.isConnected && (!document.activeElement || document.activeElement === document.body)) back.focus({ preventScroll: true }); });
  }, []);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const onCancel = (e) => { e.preventDefault(); onClose && onClose(); };
    const onClick = (e) => { if (e.target === el) onClose && onClose(); };
    el.addEventListener('cancel', onCancel);
    el.addEventListener('click', onClick);
    return () => { el.removeEventListener('cancel', onCancel); el.removeEventListener('click', onClick); };
  }, [onClose]);
  return ref;
}

/** <Dialog open title onClose size="md|lg" footer>children</Dialog> — use only when focus must be protected. */
export function Dialog({ open, title, description, onClose, children, footer, size = 'md', className = '' }) {
  const ref = useDialog(open, onClose);
  return html`<dialog ref=${ref} class=${`dialog dialog-${size} ${className}`} aria-labelledby="dlg-title">
    ${open ? html`<div class="dialog-frame">
      <header class="dialog-head">
        <div><h2 id="dlg-title">${title}</h2>${description ? html`<p class="dialog-desc">${description}</p>` : null}</div>
        <${IconButton} icon="close" label="Close" onClick=${onClose} />
      </header>
      <div class="dialog-body">${children}</div>
      ${footer ? html`<footer class="dialog-foot">${footer}</footer>` : null}
    </div>` : null}
  </dialog>`;
}

/** <Drawer open title subtitle onClose actions>children</Drawer> — details on demand, slides from the right. */
export function Drawer({ open, title, subtitle, onClose, children, actions }) {
  const ref = useDialog(open, onClose);
  return html`<dialog ref=${ref} class="drawer" aria-labelledby="drawer-title">
    ${open ? html`<div class="drawer-frame">
      <header class="drawer-head">
        <div class="grow"><h2 id="drawer-title">${title}</h2>${subtitle ? html`<p class="drawer-sub">${subtitle}</p>` : null}</div>
        <${IconButton} icon="close" label="Close details" onClick=${onClose} />
      </header>
      <div class="drawer-body">${children}</div>
      ${actions ? html`<footer class="drawer-foot">${actions}</footer>` : null}
    </div>` : null}
  </dialog>`;
}

/**
 * <ConfirmDialog open action="proposal-accept" params={{id}} context={{content}} title verb="Accept" tone="primary|danger"
 *   reason={{label, required}} onClose onDone={(data) => …} />
 * 1. POST {preview:true, …params}; previewModel() (lib/model.mjs) turns the reply into summary, changes, command, blocked.
 * 2. The confirm button applies the same action without preview. Nothing changes before step 2.
 *    A blocked preview may offer another way (previewModel's `retryWith`: [{ label, params }]): each button
 *    previews again with those params added, and the confirm button then applies that version.
 *    onDone receives the action data; a job reply carries jobId and the caller tracks it.
 */
export function ConfirmDialog({ open, action, params = {}, context = {}, title, verb = 'Confirm', tone = 'primary', reason, onClose, onStart, onDone }) {
  const [preview, setPreview] = useState({ status: 'idle' });
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState(null);
  const [reasonText, setReasonText] = useState('');
  const [extra, setExtra] = useState(null);
  const sent = { ...params, ...(extra || {}) };

  const loadPreview = async () => {
    setPreview({ status: 'loading' });
    try {
      const env = await runAction(action, { ...sent, preview: true });
      setPreview({ status: 'ready', data: previewModel(action, env.data, context) });
    } catch (error) { setPreview({ status: 'error', error }); }
  };

  useEffect(() => {
    if (open) { setApplyError(null); setReasonText(''); loadPreview(); }
  }, [open, action, JSON.stringify(params), JSON.stringify(extra)]);
  useEffect(() => { if (!open) setExtra(null); }, [open]);

  // The confirm button is disabled while the preview loads; it takes focus as soon as it can be used
  // (a reason field, when the action asks for one, comes first).
  useEffect(() => {
    if (!open || preview.status !== 'ready') return;
    const dlg = document.querySelector('dialog.dialog[open]');
    const field = dlg && dlg.querySelector('.dialog-body textarea');
    const confirm = dlg && dlg.querySelector('[data-confirm]');
    const target = field || (confirm && !confirm.disabled ? confirm : null);
    if (target) target.focus();
  }, [open, preview.status]);

  // then: 'install' when the person chose "Accept and install in my tools…": the caller opens the install preview after.
  const apply = async (then = null) => {
    setApplying(true); setApplyError(null);
    if (onStart) onStart();
    try {
      const env = await runAction(action, { ...sent, ...(reason ? { reason: reasonText.trim() || undefined } : {}) });
      setApplying(false);
      onDone && onDone(env.data, { then });
    } catch (error) { setApplying(false); setApplyError(error); }
  };

  const d = preview.data;
  const blocked = (reason && reason.required && !reasonText.trim()) || !!(d && d.blocked);
  const followAction = d && d.followUp && d.followUp.action && d.followUp.label ? d.followUp : null;
  return html`<${Dialog} open=${open} title=${title} onClose=${applying ? undefined : onClose} size="lg"
    description="Preview first: nothing changes until you confirm."
    footer=${html`
      ${d && d.command ? html`<${CommandHint} cmd=${d.command} />` : html`<span></span>`}
      <div class="row">
        <${Button} variant="ghost" onClick=${onClose} disabled=${applying}>Cancel</${Button}>
        ${followAction ? html`<${Button} variant="secondary" disabled=${preview.status !== 'ready' || blocked || applying} onClick=${() => apply(followAction.action)}>${followAction.label}</${Button}>` : null}
        <${Button} variant=${tone} busy=${applying} disabled=${preview.status !== 'ready' || blocked} onClick=${() => apply(null)} data-confirm="true">${verb}</${Button}>
      </div>`}>
    ${preview.status === 'loading' || preview.status === 'idle' ? html`<${Skeleton} lines=${5} label="Preparing preview" />` : null}
    ${preview.status === 'error' ? html`<${ErrorState} error=${preview.error} onRetry=${loadPreview} what="the preview" />` : null}
    ${preview.status === 'ready' ? html`<div class="preview">
      <p class="preview-summary"><${Icon} name="info" size=${16} /> <span>${d.summary}</span></p>
      <${DiffView} changes=${d.changes || []} />
      ${d.more ? html`<p class="faint small">and ${plural(d.more, 'more file')}.</p>` : null}
      <ul class="preview-facts">
        ${d.undo ? html`<li><${Icon} name="undo" size=${14} /> ${d.undo}</li>` : null}
        ${d.followUp ? html`<li><${Icon} name="arrowRight" size=${14} /> ${d.followUp.note}</li>` : null}
        ${(d.notes || []).map((n) => html`<li><${Icon} name="info" size=${14} /> ${n}</li>`)}
      </ul>
      ${d.blocked ? html`<div class="preview-blocked" role="alert"><${Icon} name="alert" size=${16} /> <div>
        <span>This cannot run now: ${d.blocked}.</span>
        ${d.blockedList && d.blockedList.length ? html`<ul>${d.blockedList.map((x) => html`<li>${x}</li>`)}</ul>` : null}
        ${d.blockedFix ? html`<p class="preview-fix">${d.blockedFix}</p>` : null}
        ${d.retryWith && d.retryWith.length ? html`<p class="row">${d.retryWith.map((way) => html`<${Button} variant="secondary" size="sm" onClick=${() => setExtra({ ...(extra || {}), ...way.params })}>${way.label}</${Button}>`)}</p>` : null}
      </div></div>` : null}
      ${reason && !(d && d.blocked) ? html`<label class="field">
        <span class="field-label">${reason.label}${reason.required ? '' : html` <span class="faint">(optional)</span>`}</span>
        <textarea class="input" rows="2" value=${reasonText} onInput=${(e) => setReasonText(e.currentTarget.value)} placeholder=${reason.placeholder || ''}></textarea>
      </label>` : null}
      ${applyError ? html`<${ErrorState} error=${applyError} compact what="the change" />` : null}
    </div>` : null}
  </${Dialog}>`;
}
