// A session that works on a separate copy of the person's folder: the "where" choice of a new chat, and the
// bar of a session that says what the copy holds, brings the work back, and removes the copy.
// Removing a copy that still holds work takes a second, explicit click: nothing is deleted on one.
import { html, useEffect, useState } from '../vendor/preact-htm.mjs';
import { workspaceRequest } from '../lib/api.mjs';
import { folderName } from '../lib/model-workspace.mjs';
import { copyLine, workPlaces } from '../lib/workspace-places.mjs';
import { PLATFORM } from '../lib/platform.mjs';
import { Button } from './controls.mjs';
import { Icon } from './icons.mjs';
import { toast } from './toast.mjs';
import { Chip, Choices } from './ws-controls.mjs';

/** The chip of a new chat: where the session works. Only shown once a project folder is picked. */
export function PlaceChip({ draft, up = false }) {
  const places = draft.places && draft.places.length ? draft.places : workPlaces({ platform: PLATFORM });
  const current = places.find((p) => p.id === draft.place) || places[0];
  if (draft.compare) return html`<${Chip} key="place" label="Works" icon="copy" quiet value="In my folder" locked="Comparing runs in Plan only: the tools read your folder and change nothing, so no copy is needed." />`;
  return html`<${Chip} key="place" name="place" label="Works" icon="copy" quiet value=${current.label} hint=${current.hint} wide up=${up}>
    ${(close) => html`<p class="ws-place-q">Where should it work?</p>
      <${Choices} value=${current.id} onPick=${(id) => { draft.setPlace(id); close(); }}
        options=${places.map((p) => ({ value: p.id, label: p.available ? p.label : `${p.label} (not available yet)`, hint: p.hint, disabled: !p.available }))} />
      <p class="ws-chip-note">You stay in charge of your files either way: approvals still apply, and Cairn never deletes work on a copy without asking you.</p>`}
  </${Chip}>`;
}

/**
 * <CopyBar id state live />: under a session's title when it works on a separate copy.
 * It reads the copy when the session's state changes (a turn ended, a file changed), never on a timer.
 */
export function CopyBar({ id, state, live }) {
  const [copy, setCopy] = useState({ status: 'loading', data: null, error: null });
  const [busy, setBusy] = useState(null);
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const load = async () => {
    try {
      const env = await workspaceRequest(`/api/workspace/sessions/${encodeURIComponent(id)}/copy`);
      setCopy({ status: 'ready', data: env.data, error: null });
    } catch (e) {
      setCopy({ status: 'error', data: null, error: e.message });
    }
  };
  useEffect(() => { load(); }, [id, state.status, state.files.length, state.turn]);
  const run = async (name, body, done) => {
    setBusy(name);
    try {
      const env = await workspaceRequest(`/api/workspace/sessions/${encodeURIComponent(id)}/copy`, body);
      done(env.data);
    } catch (e) {
      toast({ tone: 'error', title: name === 'bring' ? 'The work was not brought back' : 'The copy was not removed', body: e.message, timeout: 15000 });
    } finally {
      setBusy(null); setConfirm(false);
      load();
    }
  };
  const d = copy.data;
  const source = folderName(state.source) || 'your folder';
  const working = Boolean(d?.busy) || state.status === 'working';
  const gone = d && !d.exists;
  const bring = () => run('bring', { action: 'bring' }, (data) => toast({ tone: 'ok', title: data.brought ? `Brought back to ${source}` : 'Nothing new to bring back',
    body: data.brought ? `${data.brought === 1 ? '1 changed file is' : `${data.brought} changed files are`} now in your folder, as changes you can review and save.` : null }));
  const remove = (discard) => run('remove', { action: 'remove', discard }, () => toast({ tone: 'info', title: 'Copy removed', body: 'The session\'s history stays. Your folder was not touched.' }));
  const risky = d && d.exists && (!d.known || d.unrecovered > 0);
  return html`<div class=${`ws-copybar ${d?.unrecovered ? 'has-work' : ''}`} role="group" aria-label="Separate copy">
    <span class="ws-copybar-what"><${Icon} name="copy" size=${14} /><b>On a separate copy of ${source}.</b>
      <span>${copy.status === 'error' ? copy.error : copyLine(d)}</span></span>
    <span class="ws-copybar-actions">
      ${d?.unrecovered ? html`<${Button} type="button" size="sm" variant="primary" busy=${busy === 'bring'} disabled=${working || Boolean(busy)}
        title=${working ? 'Wait for the agent to finish its turn, or stop it.' : `Apply the copy's changes to ${source}. All of them, or nothing if they no longer fit.`}
        onClick=${bring}>Bring back to my folder</${Button}>` : null}
      ${d && d.exists ? html`<${Button} type="button" size="sm" variant="ghost" aria-expanded=${String(open)} onClick=${() => { setOpen(!open); setConfirm(false); }}>${open ? 'Hide' : 'Details'}</${Button}>` : null}
    </span>
    ${open && d ? html`<div class="ws-copybar-more">
      ${d.files.length ? html`<ul class="ws-files" aria-label="Changes not in your folder yet">
        ${d.files.slice(0, 40).map((f) => html`<li key=${f.path} class="code" title=${f.path}><span class=${`ws-copy-change is-${f.change}`}>${f.change}</span> ${f.path}</li>`)}
        ${d.files.length > 40 || d.more ? html`<li class="ws-chip-note">And ${d.files.length - 40 + d.more} more.</li>` : null}
      </ul>` : null}
      <p class="ws-chip-note">A copy keeps your own files as they are. It is not a locked room: the agent can still reach other folders and the internet, within the approvals you chose.</p>
      <p class="ws-chip-note">The copy is at <span class="code ws-break">${d.path}</span>${d.branch ? html`, on the git branch <span class="code">${d.branch}</span>` : null}. Bringing back adds the changes to your folder without saving a commit there.</p>
      ${gone ? null : confirm
        ? html`<div class="ws-copybar-confirm" role="alert">
            <p><b>${d.known ? `${d.unrecovered === 1 ? '1 changed file' : `${d.unrecovered} changed files`} on the copy ${d.unrecovered === 1 ? 'is' : 'are'} not in your folder.` : 'Cairn could not check what the copy holds.'}</b> Removing the copy deletes that work for good.</p>
            <${Button} type="button" size="sm" variant="danger" busy=${busy === 'remove'} onClick=${() => remove(true)}>Delete the copy and its work</${Button}>
            <${Button} type="button" size="sm" variant="ghost" onClick=${() => setConfirm(false)}>Keep the copy</${Button}>
          </div>`
        : html`<${Button} type="button" size="sm" variant="ghost" disabled=${live || Boolean(busy)} busy=${busy === 'remove'}
            title=${live ? 'End the session first.' : risky ? 'Asks you again first: the copy holds work that is not in your folder.' : 'Nothing on the copy would be lost.'}
            onClick=${() => (risky ? setConfirm(true) : remove(false))}>Remove the copy…</${Button}>`}
    </div>` : null}
  </div>`;
}
