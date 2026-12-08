// Connect the brain without a terminal: paste the folder path, preview the one config line that changes,
// confirm. The server checks the folder (exists, is a vault or empty) and the hub reads it at once.
// A browser cannot open a folder picker that returns a full path, so the field explains how to copy one.
import { html, useState } from '../vendor/preact-htm.mjs';
import { action } from '../lib/api.mjs';
import { confirmAction } from '../lib/ui.mjs';
import { Button, Kbd } from './controls.mjs';

let seq = 0;

/** <VaultConnect id? compact? primary? onDone? /> primary when it is the one action of the view (Brain without a brain). */
export function VaultConnect({ id, compact = false, primary = false, onDone }) {
  const [base] = useState(() => id || `vault-${(seq += 1)}`);
  const [path, setPath] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [pasteHint, setPasteHint] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    const value = path.trim();
    setError(null);
    if (!value) { setError('Paste the full path of the folder first.'); return; }
    setBusy(true);
    try {
      // A quick check first, so a wrong path is explained here, next to the field, not in a dialog.
      await action('config-vault', { path: value, preview: true });
      confirmAction({ action: 'config-vault', params: { path: value }, title: 'Connect your brain', verb: 'Connect', tone: 'primary', invalidates: ['/api/'] });
      if (onDone) onDone(value);
    } catch (err) {
      setError(err.message || 'The folder could not be checked.');
    } finally { setBusy(false); }
  };

  const paste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text && text.trim()) { setPath(text.trim().replace(/^"(.*)"$/, '$1')); setError(null); }
      document.getElementById(`${base}-path`)?.focus();
    } catch {
      setPasteHint(true);
      document.getElementById(`${base}-path`)?.focus();
    }
  };

  return html`<form class=${`vault-connect ${compact ? 'is-compact' : ''}`} onSubmit=${submit} noValidate>
    <label class="field-label" for=${`${base}-path`}>Folder path</label>
    <div class="vault-row">
      <input id=${`${base}-path`} class="input vault-input" type="text" value=${path} spellcheck="false" autocomplete="off" maxlength="1024"
        placeholder="C:\\Users\\you\\Documents\\Brain" aria-invalid=${error ? 'true' : undefined}
        aria-describedby=${`${base}-help${error ? ` ${base}-err` : ''}`}
        onInput=${(e) => { setPath(e.currentTarget.value); if (error) setError(null); }} />
      <${Button} variant="ghost" icon="copy" onClick=${paste}>Paste</${Button}>
      <${Button} type="submit" variant=${primary ? 'primary' : 'secondary'} icon="brain" busy=${busy}>Preview…</${Button}>
    </div>
    ${error ? html`<p id=${`${base}-err`} class="field-error small" role="alert">${error}</p>` : null}
    <p id=${`${base}-help`} class="faint small">
      ${pasteHint ? html`The browser blocked reading the clipboard: click the field and press <${Kbd}>Ctrl</${Kbd}> <${Kbd}>V</${Kbd}>. ` : null}
      In File Explorer, open your vault (or an empty folder), press <${Kbd}>Alt</${Kbd}> <${Kbd}>D</${Kbd}> then <${Kbd}>Ctrl</${Kbd}> <${Kbd}>C</${Kbd}> to copy its path. You see the change before it is saved; the folder itself is never modified.
    </p>
  </form>`;
}
