// The brains folder: one folder that holds every brain. Give it once; Cairn connects the brains found in it,
// and the ones added later when it starts. Shown in Setup › Brain and on the Brains screen.
// Reads the saved folder from GET /api/brain/brains (`folder`); changes go through the brains-folder action
// (preview first). Without a main brain yet, the person picks which of the found brains is the main one.
import { html, useState } from '../vendor/preact-htm.mjs';
import { action } from '../lib/api.mjs';
import { useResource } from '../lib/hooks.mjs';
import { confirmAction } from '../lib/ui.mjs';
import { brainsFolderModel } from '../lib/model-brain.mjs';
import { Button } from './controls.mjs';
import { Waymark } from './icons.mjs';
import { PLATFORM, examplePath } from '../lib/platform.mjs';

/** <BrainsFolder id /> the saved folder with what waits in it, and the field to give or change it. */
export function BrainsFolder({ id = 'brains-folder' }) {
  const res = useResource('/api/brain/brains');
  const m = brainsFolderModel(res.env);
  const [path, setPath] = useState('');
  const [choice, setChoice] = useState(null); // { path, options, main }: which brain is the main one
  // Once a main brain is connected the question has been answered: never ask it again.
  const choosing = res.env && res.env.data.connected === false ? choice : null;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const ask = async (folder, main, keepRemoved = false) => {
    const params = { path: folder, ...(main ? { main } : {}), ...(keepRemoved ? { keepRemoved } : {}) };
    setBusy(true); setError(null);
    try {
      const env = await action('brains-folder', { ...params, preview: true });
      const plan = env.data.plan;
      if (!main && plan.mainOptions.length > 1) { setChoice({ path: folder, options: plan.mainOptions, main: plan.main }); return; }
      confirmAction({ action: 'brains-folder', params, title: 'Connect the brains of this folder', verb: 'Connect', tone: 'primary', invalidates: ['/api/'] });
    } catch (err) {
      setError(String(err.message || 'The folder could not be checked.').replace(/^Refused: /, ''));
    } finally { setBusy(false); }
  };
  const submit = (e) => {
    e.preventDefault();
    const folder = path.trim().replace(/^"(.*)"$/, '$1');
    if (!folder) { setError('Paste the full path of the folder first.'); return; }
    ask(folder, choosing && choosing.path === folder ? choosing.main : null);
  };

  return html`<div class="brains-folder">
    ${m.path ? html`<div class="brains-folder-now">
      <${Waymark} kind=${m.kind} size=${16} />
      <div><code class="code">${m.path}</code><p class="small muted">${m.text}</p></div>
      ${m.waiting ? html`<${Button} size="sm" variant="secondary" icon="brain" busy=${busy} onClick=${() => ask(m.path, null, true)}>${m.waiting === 1 ? 'Connect it…' : `Connect ${m.waiting}…`}</${Button}>` : null}
    </div>` : null}
    <form onSubmit=${submit} noValidate>
      <label class="field-label" for=${`${id}-path`}>${m.path ? 'Use another folder' : 'Folder that holds your brains'}</label>
      <div class="vault-row">
        <input id=${`${id}-path`} class="input vault-input" type="text" value=${path} spellcheck="false" autocomplete="off" maxlength="1024"
          placeholder=${examplePath(PLATFORM, 'Brains')} aria-invalid=${error ? 'true' : undefined} aria-describedby=${`${id}-help${error ? ` ${id}-err` : ''}`}
          onInput=${(e) => { setPath(e.currentTarget.value); setError(null); setChoice(null); }} />
        <${Button} type="submit" variant="secondary" icon="search" busy=${busy}>${choosing ? 'Preview…' : 'Find brains…'}</${Button}>
      </div>
      ${choosing ? html`<div class="brains-folder-main">
        <label class="field-label" for=${`${id}-main`}>Which one is your main brain?</label>
        <select id=${`${id}-main`} class="input" value=${choosing.main} onChange=${(e) => setChoice({ ...choice, main: e.currentTarget.value })}>
          ${choosing.options.map((name) => html`<option value=${name}>${name}</option>`)}
        </select>
        <p class="faint small">Cairn reads it first, for every question. The others open when a question fits.</p>
      </div>` : null}
      ${error ? html`<p id=${`${id}-err`} class="field-error small" role="alert">${error}</p>` : null}
      <p id=${`${id}-help`} class="faint small">Each brain in its own subfolder. Cairn connects the ones it finds, and those you add later when it starts. Your notes are not changed.</p>
    </form>
  </div>`;
}
