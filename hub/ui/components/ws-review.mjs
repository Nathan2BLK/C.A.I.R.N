// The review of a session's work before it reaches the person's folder: every changed file on the left, what
// changed in it on the right, and a choice for each one. Only the files marked "keep" are brought back; the
// others wait on the copy. Nothing is chosen for the person, and what lands is exactly the version they read:
// the server refuses when the copy moved since.
import { html, useEffect, useRef, useState } from '../vendor/preact-htm.mjs';
import { workspaceRequest } from '../lib/api.mjs';
import { fmtInt, plural } from '../lib/format.mjs';
import { folderName } from '../lib/model-workspace.mjs';
import { choiceOf, decide, isStale, keepRest, leftOutMessage, nextOpen, readChoices, splitPath, tally } from '../lib/model-ws-review.mjs';
import { keepUnsent, readUnsent } from '../lib/unsent.mjs';
import { visible } from '../lib/visible-text.mjs';
import { careWord } from '../lib/workspace-places.mjs';
import { Button, Kbd } from './controls.mjs';
import { ChangeNotes, DiffView } from './diff.mjs';
import { Icon } from './icons.mjs';
import { ErrorState, Skeleton } from './states.mjs';
import { toast } from './toast.mjs';

const OPS = { added: 'create', deleted: 'delete', changed: 'modify' };
const base = (id) => `/api/workspace/sessions/${encodeURIComponent(id)}`;
const MARK = { keep: ['check', 'kept'], leave: ['close', 'left out'] };

/** What changed in one file, and what the lines alone would not say. */
function FileChange({ id, file, onRead }) {
  const [res, setRes] = useState(null);
  useEffect(() => {
    let alive = true;
    setRes(null);
    workspaceRequest(`${base(id)}/review?path=${encodeURIComponent(file.path)}`)
      .then((env) => { if (alive) { setRes({ data: env.data.file }); onRead(env.data); } }, (error) => alive && setRes({ error }));
    return () => { alive = false; };
  }, [id, file.path, file.version]);
  if (!res) return html`<${Skeleton} lines=${8} block />`;
  if (res.error) return html`<p class="ws-review-note is-bad">${res.error.message}</p>`;
  const v = res.data;
  return html`<${ChangeNotes} v=${v} />
    <${DiffView} changes=${[{ path: file.path, op: OPS[v.change] ?? 'modify', lines: v.lines.map((l) => (l.type === 'gap' ? { type: 'ctx', text: '⋯' } : l)) }]} />`;
}

/** <CopyReview id state refresh onTell onClose onLanded />: takes the place of the conversation while the person reads. */
export function CopyReview({ id, state, refresh = 0, onTell, onClose, onLanded }) {
  const [res, setRes] = useState({ status: 'loading' });
  const [choices, setChoicesNow] = useState(() => readChoices(readUnsent(`review:${id}`)));
  const setChoices = (next) => { setChoicesNow(next); keepUnsent(`review:${id}`, JSON.stringify(next)); };
  const [opened, setOpened] = useState({}); // path: the version that was shown
  const [at, setAt] = useState(null);
  const [busy, setBusy] = useState(false);
  const rows = useRef(null);
  const placed = useRef(false);
  const focusRow = (path) => setTimeout(() => rows.current?.querySelector(`[data-path="${CSS.escape(path)}"]`)?.focus(), 0);
  const load = async () => {
    try { const { data } = await workspaceRequest(`${base(id)}/review`); setRes({ status: 'ready', data }); return data; } catch (error) { setRes({ status: 'error', error }); return null; }
  };
  useEffect(() => { load(); }, [id, state.status, state.files.length, state.turn, refresh]);
  const data = res.data;
  const files = data?.files ?? [];
  // The list takes the keyboard as soon as it is there, so that its keys work without a click; never while writing.
  useEffect(() => {
    if (placed.current || !files.length) return;
    placed.current = true;
    const first = files.find((f) => !choiceOf(choices, f)) ?? files[0];
    setAt(first.path);
    if (!document.activeElement?.closest?.('input, textarea, [contenteditable]')) focusRow(first.path);
  }, [files.length]);
  const current = files.find((f) => f.path === at) ?? files[0] ?? null;
  if (res.status === 'loading') return html`<div class="ws-review"><div class="ws-pad"><${Skeleton} lines=${8} block /></div></div>`;
  if (res.status === 'error') return html`<div class="ws-review"><div class="ws-pad"><${ErrorState} error=${res.error} onRetry=${load} what="the changes on the copy" /></div></div>`;
  const folder = folderName(state.source) || 'your folder';
  if (!files.length) return html`<div class="ws-review"><div class="ws-review-done"><${Icon} name="check" size=${20} /><p><b>Nothing is waiting on the copy.</b> Everything the agent changed is in ${folder}, or it changed nothing yet.</p><${Button} size="sm" onClick=${onClose}>Back to the conversation</${Button}></div></div>`;

  const { kept, left, open } = tally(choices, files);
  const working = Boolean(data.busy) || state.status === 'working';
  const go = (path, focus = false) => { setAt(path); if (focus) focusRow(path); };
  const read = ({ tree, file }) => {
    setOpened((seen) => ({ ...seen, [file.path]: file.version }));
    if (tree !== data.tree) load(); // the agent wrote in between: the list and the choices follow
  };
  const choose = (file, does, focus = false) => {
    const next = decide(choices, file, does);
    setChoices(next);
    const to = choiceOf(next, file) ? nextOpen(next, files, file.path) : null;
    if (to) go(to, focus);
  };
  const seen = (file) => opened[file.path] === file.version;
  const waiting = files.filter((f) => f.care && !choiceOf(choices, f) && !seen(f));
  const onKey = (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || !current) return;
    const n = files.indexOf(current);
    const key = e.key.toLowerCase();
    if (key === 'arrowdown' || key === 'arrowup') { e.preventDefault(); go(files[Math.min(files.length - 1, Math.max(0, n + (key === 'arrowdown' ? 1 : -1)))].path, true); }
    else if ((key === 'k' && seen(current)) || key === 'l') { e.preventDefault(); e.stopPropagation(); choose(current, key === 'k' ? 'keep' : 'leave', true); }
  };
  const bring = async () => {
    setBusy(true);
    try {
      // Files that act on their own were opened before they could be kept: that is the look the server asks for.
      const { data: done } = await workspaceRequest(`${base(id)}/copy`, { action: 'bring', paths: kept.map((f) => f.path), seen: data.tree, confirm: kept.some((f) => f.care) });
      toast({ tone: 'ok', title: `${plural(done.brought, 'file')} brought to ${folder}`, body: `${done.brought === 1 ? 'It is' : 'They are'} there as changes you can review and save.${files.length > kept.length ? ' The rest waits on the copy.' : ''}${done.landing ? ' Undo is under the title of the session.' : ` ${done.undoWhy}`}` });
      onLanded();
    } catch (error) {
      toast({ tone: 'error', title: 'Nothing was brought back', body: error.message, timeout: 15000 });
    } finally { setBusy(false); load(); }
  };
  const does = current ? choiceOf(choices, current) : null;
  return html`<section class="ws-review" aria-label="Review the changes">
    <header class="ws-review-head">
      <p role="status"><b>${plural(kept.length, 'file')} kept</b>, ${left.length} left out, ${open} to decide.
        <span>${working ? 'The agent is still working: you can read, and bring back when it has finished.' : `Only the files you keep go to ${folder}. The others wait on the copy.`}</span></p>
      <div>
        ${left.length ? html`<${Button} size="sm" variant="ghost" title="Puts the files you left out in the message box, so you can say what you want instead." onClick=${() => onTell(leftOutMessage(left))}>Tell the agent</${Button}>` : null}
        ${open > waiting.length ? html`<${Button} size="sm" onClick=${() => setChoices(keepRest(choices, files, opened))}>${open === files.length ? 'Keep all' : 'Keep the rest'}</${Button}>` : null}
        <${Button} size="sm" variant="primary" busy=${busy} disabled=${!kept.length || working} onClick=${bring}>${kept.length ? `Bring ${plural(kept.length, 'file')} to ${folder}` : `Bring to ${folder}`}</${Button}>
      </div>
    </header>
    <div class="ws-review-body">
      <nav class="ws-review-list" aria-label="Changed files" onKeyDown=${onKey}>
        <ul ref=${rows}>
          ${files.map((file) => {
            const choice = choiceOf(choices, file);
            const { folder: dir, name } = splitPath(visible(file.path));
            return html`<li key=${file.path}><button type="button" data-path=${file.path} data-choice=${choice ?? 'open'} aria-current=${file === current ? 'true' : null} tabindex=${file === current ? 0 : -1} title=${visible(file.path)} onClick=${() => go(file.path)}>
              <span class="ws-review-mark" aria-hidden="true">${choice ? html`<${Icon} name=${MARK[choice][0]} size=${12} />` : null}</span>
              <span class="ws-review-name"><b>${name}</b>${dir ? html`<small>${dir}</small>` : null}${file.care ? html`<small class="is-care">${file.care === 'link' ? 'a link' : 'can run commands'}</small>` : null}${isStale(choices, file) ? html`<small class="is-care">changed since you decided</small>` : null}</span>
              <span class="ws-review-size num">${file.binary ? 'not text' : file.change === 'deleted' ? 'deleted' : html`<span class="diff-stat-add">+${fmtInt(file.add ?? 0)}</span> <span class="diff-stat-del">−${fmtInt(file.del ?? 0)}</span>`}</span>
              ${choice ? html`<span class="sr-only">, ${MARK[choice][1]}</span>` : null}</button></li>`;
          })}
        </ul>
        ${data.more ? html`<p class="ws-review-note">${plural(data.more, 'more file')} not listed here. “Bring everything back” brings them all.</p>` : null}
        <p class="ws-review-keys"><${Kbd}>↑</${Kbd}><${Kbd}>↓</${Kbd}> move <${Kbd}>K</${Kbd}> keep <${Kbd}>L</${Kbd}> leave out</p>
      </nav>
      <div class="ws-review-file">
        <div class="ws-review-choice" role="group" aria-label=${`Your choice for ${current.path}`}>
          <${Button} size="sm" icon="check" aria-pressed=${String(does === 'keep')} disabled=${!seen(current)} className=${does === 'keep' ? 'is-keep' : ''} onClick=${() => choose(current, 'keep')}>Keep</${Button}>
          <${Button} size="sm" icon="close" aria-pressed=${String(does === 'leave')} className=${does === 'leave' ? 'is-leave' : ''} onClick=${() => choose(current, 'leave')}>Leave out</${Button}>
          ${current.care ? html`<p><${Icon} name="shield" size=${14} />Read this one closely: it is ${current.care === 'link' ? careWord('link') : 'a file that ' + careWord(current.care)}.</p>` : null}
        </div>
        <${FileChange} key=${current.path} id=${id} file=${current} onRead=${read} />
      </div>
    </div>
  </section>`;
}
