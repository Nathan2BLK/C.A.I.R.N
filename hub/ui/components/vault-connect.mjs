// Connect the brain without a terminal, from a folder on this computer or straight from its git
// repository (owner/name on GitHub, or any https address). Preview first, then confirm: the server checks
// the folder (exists, is a vault or empty) or that git can read the repository, and the hub reads it at once.
// A browser cannot open a folder picker that returns a full path, so the folder field explains how to copy one.
import { html, useState } from '../vendor/preact-htm.mjs';
import { action } from '../lib/api.mjs';
import { confirmAction } from '../lib/ui.mjs';
import { looksLikeRepoText, vaultConnectRequest } from '../lib/model-brain.mjs';
import { Button, Kbd, Segmented } from './controls.mjs';
import { PLATFORM, examplePath, copyPathHint } from '../lib/platform.mjs';

let seq = 0;

// GitHub first: most brains live in a repository; a folder already on this laptop is the other way in.
const SOURCES = [
  { value: 'repo', label: 'From GitHub', icon: 'external', title: 'owner/name on GitHub, or any https git address' },
  { value: 'folder', label: 'A folder on this laptop', icon: 'note', title: 'An Obsidian vault or an empty folder' },
];

/** <VaultConnect id? compact? primary? onDone? /> primary when it is the one action of the view (Brain without a brain). */
export function VaultConnect({ id, compact = false, primary = false, onDone }) {
  const [base] = useState(() => id || `vault-${(seq += 1)}`);
  const [source, setSource] = useState('repo');
  const [path, setPath] = useState('');
  const [repo, setRepo] = useState({ repo: '', ref: '', into: '', keepPulled: true });
  const [more, setMore] = useState(false);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [pasteHint, setPasteHint] = useState(false);
  const isRepo = source === 'repo';

  const submit = async (e) => {
    e.preventDefault();
    setError(null);
    const request = vaultConnectRequest({ source, path, ...repo });
    if (request.error) { setError(request.error); return; }
    setBusy(true);
    try {
      // A quick check first, so a wrong path or a missing sign-in is explained here, next to the field.
      await action('config-vault', { ...request.params, preview: true });
      confirmAction({ action: 'config-vault', params: request.params, title: isRepo ? 'Connect your brain from git' : 'Connect your brain',
        verb: isRepo ? 'Clone and connect' : 'Connect', tone: 'primary', invalidates: ['/api/'] });
      if (onDone) onDone(request.params.path || request.params.repo);
    } catch (err) {
      setError(err.message || (isRepo ? 'The repository could not be checked.' : 'The folder could not be checked.'));
    } finally { setBusy(false); }
  };

  const paste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text && text.trim()) {
        const value = text.trim().replace(/^"(.*)"$/, '$1');
        // A repository pasted in the folder field (or the reverse): switch to the right source.
        if (looksLikeRepoText(value)) { setSource('repo'); setRepo((r) => ({ ...r, repo: value })); } else { setSource('folder'); setPath(value); }
        setError(null);
      }
      document.getElementById(`${base}-${isRepo ? 'repo' : 'path'}`)?.focus();
    } catch {
      setPasteHint(true);
      document.getElementById(`${base}-${isRepo ? 'repo' : 'path'}`)?.focus();
    }
  };

  const onPath = (e) => {
    const value = e.currentTarget.value;
    if (looksLikeRepoText(value)) { setSource('repo'); setRepo((r) => ({ ...r, repo: value.trim() })); setPath(''); } else setPath(value);
    if (error) setError(null);
  };
  const setR = (key) => (e) => { const t = e.currentTarget; setRepo((r) => ({ ...r, [key]: t.type === 'checkbox' ? t.checked : t.value })); if (error) setError(null); };

  return html`<form class=${`vault-connect ${compact ? 'is-compact' : ''}`} onSubmit=${submit} noValidate>
    <${Segmented} label="Where your brain is" value=${source} options=${SOURCES} onChange=${(v) => { setSource(v); setError(null); }} size="sm" />
    ${isRepo ? html`
      <label class="field-label" for=${`${base}-repo`}>GitHub repository</label>
      <div class="vault-row">
        <input id=${`${base}-repo`} class="input vault-input" type="text" value=${repo.repo} spellcheck="false" autocomplete="off" maxlength="1024"
          placeholder="you/life-brain  or  https://github.com/you/life-brain" aria-invalid=${error ? 'true' : undefined}
          aria-describedby=${`${base}-help${error ? ` ${base}-err` : ''}`} onInput=${setR('repo')} />
        <${Button} variant="ghost" icon="copy" onClick=${paste}>Paste</${Button}>
        <${Button} type="submit" variant=${primary ? 'primary' : 'secondary'} icon="brain" busy=${busy}>Preview…</${Button}>
      </div>
      ${error ? html`<p id=${`${base}-err`} class="field-error small" role="alert">${error}</p>` : null}
      <p id=${`${base}-help`} class="faint small">
        <strong>owner/name</strong> for GitHub, or the https address for another host. Cairn clones it into <code>~/Cairn/brains</code> and keeps it pulled; you edit it, and it is pushed only when you ask (Brains › Backup). A private repository works when git on this computer is signed in (your git credential manager): Cairn never asks for a password or token and keeps none.
      </p>
      <button type="button" class="link-btn small" aria-expanded=${more ? 'true' : 'false'} onClick=${() => setMore(!more)}>${more ? 'Fewer options' : 'More options'}</button>
      ${more ? html`<div class="brain-add-grid">
        <div>
          <label class="field-label" for=${`${base}-ref`}>Branch <span class="faint">(optional)</span></label>
          <input id=${`${base}-ref`} class="input" type="text" value=${repo.ref} spellcheck="false" autocomplete="off" maxlength="200" placeholder="its default branch" onInput=${setR('ref')} />
        </div>
        <div>
          <label class="field-label" for=${`${base}-into`}>Clone into <span class="faint">(optional)</span></label>
          <input id=${`${base}-into`} class="input" type="text" value=${repo.into} spellcheck="false" autocomplete="off" maxlength="1024" placeholder=${examplePath(PLATFORM).replace(/Documents[\\/]brain$/, PLATFORM === 'windows' ? 'Cairn\\brains' : 'Cairn/brains')} onInput=${setR('into')} />
        </div>
      </div>
      <label class="pack-org small"><input type="checkbox" checked=${repo.keepPulled} onChange=${setR('keepPulled')} />
        <span><strong>Keep it pulled</strong>: every 6 hours, fast-forward only, never over changes you have not pushed.</span></label>` : null}`
    : html`
      <label class="field-label" for=${`${base}-path`}>Folder path</label>
      <div class="vault-row">
        <input id=${`${base}-path`} class="input vault-input" type="text" value=${path} spellcheck="false" autocomplete="off" maxlength="1024"
          placeholder=${examplePath(PLATFORM)} aria-invalid=${error ? 'true' : undefined}
          aria-describedby=${`${base}-help${error ? ` ${base}-err` : ''}`} onInput=${onPath} />
        <${Button} variant="ghost" icon="copy" onClick=${paste}>Paste</${Button}>
        <${Button} type="submit" variant=${primary ? 'primary' : 'secondary'} icon="brain" busy=${busy}>Preview…</${Button}>
      </div>
      ${error ? html`<p id=${`${base}-err`} class="field-error small" role="alert">${error}</p>` : null}
      <p id=${`${base}-help`} class="faint small">
        ${pasteHint ? html`The browser blocked reading the clipboard: click the field and press <${Kbd}>${PLATFORM === 'mac' ? '⌘' : 'Ctrl'}</${Kbd}> <${Kbd}>V</${Kbd}>. ` : null}
        ${PLATFORM === 'windows' ? html`In File Explorer, open your vault (or an empty folder), press <${Kbd}>Alt</${Kbd}> <${Kbd}>D</${Kbd}> then <${Kbd}>Ctrl</${Kbd}> <${Kbd}>C</${Kbd}> to copy its path.` : `${copyPathHint(PLATFORM)} Use your vault, or an empty folder.`} You see the change before it is saved; the folder itself is never modified. In a repository? Choose <strong>From GitHub</strong> and Cairn clones it.
      </p>`}
  </form>`;
}
