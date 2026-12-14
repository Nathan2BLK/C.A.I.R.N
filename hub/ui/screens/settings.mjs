// Settings: theme, density, accent, Home preset and private notes, saved as hub-settings/1 (PUT /api/settings).
// The screen saves on its own (not through updateSettings) so it can show the save result in place and refresh
// brain data once the private-notes choice is stored on the server.
import { html, useEffect, useState } from '../vendor/preact-htm.mjs';
import { useStore, invalidate } from '../lib/hooks.mjs';
import { settings, ACCENTS, THEMES, PRESETS, presetLayout, toApi } from '../lib/settings.mjs';
import { apiMode, putSettings } from '../lib/api.mjs';
import { ui } from '../lib/ui.mjs';
import { navigate } from '../lib/router.mjs';
import { relTime } from '../lib/format.mjs';
import { Card } from '../components/card.mjs';
import { PageHeader } from '../components/page.mjs';
import { Segmented, Button, Switch } from '../components/controls.mjs';
import { Icon } from '../components/icons.mjs';
import { BackgroundCard } from '../components/background.mjs';

const DEFAULTS = { theme: 'system', density: 'comfortable', accent: 'sky', preset: 'overview', home: presetLayout('overview'), showRestricted: false, showCommands: false };

// One debounced save for the whole screen; resources to refresh accumulate until the save lands.
let timer = null;
const refreshAfterSave = new Set();
function useSave() {
  const [state, setState] = useState({ status: 'idle' });
  const flush = async () => {
    setState({ status: 'saving' });
    try {
      await putSettings(toApi(settings.get()));
      refreshAfterSave.forEach((prefix) => invalidate(prefix));
      refreshAfterSave.clear();
      setState({ status: 'saved', at: new Date().toISOString() });
    } catch (error) { setState({ status: 'error', error }); }
  };
  const save = (patch, refresh = []) => {
    settings.set(patch);
    refresh.forEach((prefix) => refreshAfterSave.add(prefix));
    setState({ status: 'saving' });
    clearTimeout(timer);
    timer = setTimeout(flush, 400);
  };
  return { state, save, retry: flush };
}

function Setting({ title, body, children }) {
  return html`<div class="setting">
    <div class="setting-text"><h3>${title}</h3><p class="muted">${body}</p></div>
    <div class="setting-control">${children}</div>
  </div>`;
}

// The name field keeps its own draft text (not trimmed, not saved) while typing, so a space between
// two names is not swallowed by a controlled input that re-renders with the trimmed store value on
// every keystroke. The trim (and the null for "cleared") happens once, on blur.
function NameField({ value, onCommit }) {
  const [draft, setDraft] = useState(value || '');
  useEffect(() => { setDraft(value || ''); }, [value]);
  const commit = () => {
    const next = draft.trim() || null;
    if (next !== (value || null)) onCommit(next);
    else setDraft(next || '');
  };
  return html`<input type="text" class="field-input" placeholder="Leave blank to use your profile name" value=${draft}
    onInput=${(e) => setDraft(e.currentTarget.value)} onBlur=${commit}
    onKeyDown=${(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />`;
}

function SaveStatus({ state, mock, onRetry }) {
  const where = mock ? 'this browser (sample data mode)' : 'your Cairn profile';
  return html`<p class=${`save-status is-${state.status}`} role="status" aria-live="polite">
    ${state.status === 'saving' ? html`<span class="btn-spinner" aria-hidden="true"></span><span>Saving…</span>`
      : state.status === 'saved' ? html`<${Icon} name="check" size=${14} /><span>Saved to ${where} ${relTime(state.at)}.</span>`
        : state.status === 'error' ? html`<${Icon} name="alert" size=${14} /><span>Not saved: ${state.error.message} The choice still applies in this window.</span>
          <button type="button" class="link-btn" onClick=${onRetry}>Try again</button>`
          : html`<${Icon} name="info" size=${14} /><span>Changes apply at once and save to ${where} automatically.</span>`}
  </p>`;
}

export function SettingsScreen() {
  const s = useStore(settings);
  const { state, save, retry } = useSave();
  const [confirmReset, setConfirmReset] = useState(false);
  const mock = apiMode().mode === 'mock';
  useEffect(() => { document.title = 'Settings · Cairn'; }, []);

  return html`<div class="page page-settings">
    <${PageHeader} title="Settings" lede="Make Cairn yours. The name, the type and the status colours stay fixed, so Cairn reads the same everywhere."
      sample="Sample data: your settings are saved in this browser only." />
    <div class="settings-grid">
      <div class="settings-main">
        <${Card} id="appearance" title="Appearance">
          <div class="settings-rows">
            <${Setting} title="Theme" body="Slate is dark and suits a dim room and long sessions; Paper is light and suits daylight and screen sharing. System follows Windows.">
              <${Segmented} label="Theme" value=${s.theme} onChange=${(v) => save({ theme: v })}
                options=${THEMES.map((t) => ({ ...t, icon: t.value === 'dark' ? 'moon' : t.value === 'light' ? 'sun' : undefined }))} />
            </${Setting}>
            <${Setting} title="Density" body="Compact fits more rows on a laptop screen. The hierarchy stays the same.">
              <${Segmented} label="Density" value=${s.density} onChange=${(v) => save({ density: v })}
                options=${[{ value: 'comfortable', label: 'Comfortable' }, { value: 'compact', label: 'Compact' }]} />
            </${Setting}>
            <${Setting} title="Accent" body="One hue for actions, selection and the week route. Status colours never change.">
              <${Segmented} label="Accent colour" value=${s.accent} onChange=${(v) => save({ accent: v })} options=${ACCENTS.map((a) => ({ ...a, swatch: true }))} />
            </${Setting}>
            <${Setting} title="Show commands" body="Each card can show the terminal command that gives the same answer, to copy. Off keeps the hub quiet.">
              <${Switch} label="Show commands" checked=${!!s.showCommands} onChange=${(v) => save({ showCommands: v })} />
            </${Setting}>
          </div>
        </${Card}>
        <${Card} id="home-privacy" title="Home and privacy">
          <div class="settings-rows">
            <${Setting} title="Your name" body=${'The greeting on Home (“Good morning, Alex”) uses your display name. You can override it here.'}>
              <${NameField} value=${s.displayName} onCommit=${(displayName) => save({ displayName })} />
            </${Setting}>
            <${Setting} title="Home layout" body=${s.preset === 'custom' ? 'You arranged Home yourself. Pick a preset to start again from it.' : (PRESETS[s.preset] ? `${PRESETS[s.preset].hint}.` : '')}>
              <div class="setting-stack">
                <${Segmented} label="Home preset" value=${s.preset} onChange=${(v) => save({ preset: v, home: presetLayout(v) })}
                  options=${Object.entries(PRESETS).map(([value, p]) => ({ value, label: p.label, title: p.hint }))} />
                <${Button} size="sm" variant="ghost" icon="layout" onClick=${() => { navigate('home'); ui.set({ editHome: true }); }}>${s.preset === 'custom' ? 'Custom layout: edit on Home' : 'Move, resize or hide cards on Home'}</${Button}>
              </div>
            </${Setting}>
            <${Setting} title="Private notes" body="Notes marked privacy: red stay hidden by default, which is safer when you share your screen. Cairn always counts what it hides.">
              <${Segmented} label="Private notes" value=${s.showRestricted ? 'show' : 'hide'} onChange=${(v) => save({ showRestricted: v === 'show' }, ['/api/brain', '/api/overview'])}
                options=${[{ value: 'hide', label: 'Hide', icon: 'eyeOff' }, { value: 'show', label: 'Show', icon: 'eye' }]} />
            </${Setting}>
          </div>
        </${Card}>
        <${BackgroundCard} />
      </div>
      <div class="settings-side">
        <${Card} id="saved" title="Saving">
          <${SaveStatus} state=${state} mock=${mock} onRetry=${retry} />
          <p class="muted small settings-where">${mock
            ? 'In sample data mode nothing is sent to a server.'
            : html`Stored in <code>~/.cairn/hub/settings.json</code> (<code>hub-settings/1</code>), apart from the Cairn configuration, so these settings never change how your agents behave.`}</p>
          <div class="settings-reset">
            ${confirmReset ? html`<p class="small">Reset theme, density, accent, commands, Home layout and private notes to the defaults?</p>
              <div class="row">
                <${Button} size="sm" variant="danger" icon="undo" onClick=${() => { save(DEFAULTS, ['/api/brain', '/api/overview']); setConfirmReset(false); }}>Reset</${Button}>
                <${Button} size="sm" variant="ghost" onClick=${() => setConfirmReset(false)}>Cancel</${Button}>
              </div>`
              : html`<${Button} size="sm" variant="ghost" icon="undo" onClick=${() => setConfirmReset(true)}>Reset to defaults…</${Button}>`}
          </div>
        </${Card}>
        <${Card} id="later" title="Coming later">
          <ul class="plan-list">
            <li><h3>Time zones</h3><p class="muted">Up to two extra clocks in the top bar for a team across time zones.</p></li>
            <li><h3>Cards from packs</h3><p class="muted">Packs may add Home cards with their own data; the look stays the same.</p></li>
            <li><h3>Effects</h3><p class="muted">Optional motion such as the split-flap board. Always off when Windows asks for reduced motion.</p></li>
          </ul>
        </${Card}>
      </div>
    </div>
  </div>`;
}
