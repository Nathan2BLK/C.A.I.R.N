// Settings: theme, density, accent, look (motion, text size, corners, rail), Home preset and private notes, saved as hub-settings/1 (PUT /api/settings).
// The screen saves on its own (not through updateSettings) so it can show the save result in place and refresh
// brain data once the private-notes choice is stored on the server.
import { html, useEffect, useState } from '../vendor/preact-htm.mjs';
import { useStore, invalidate, useMediaQuery } from '../lib/hooks.mjs';
import { settings, ACCENTS, PRESETS, presetLayout, toApi, settingsNotices, savedNotes, themeOptions, loadSettings } from '../lib/settings.mjs';
import { action, apiMode, putSettings } from '../lib/api.mjs';
import { toast } from '../components/toast.mjs';
import { ui, openDrawer, repairFile } from '../lib/ui.mjs';
import { startTour } from '../lib/tour.mjs';
import { supportResult } from '../lib/model-setup.mjs';
import { SetupPreviewDialog } from '../components/setup-preview.mjs';
import { navigate, href } from '../lib/router.mjs';
import { relTime } from '../lib/format.mjs';
import { PageHeader, Notice } from '../components/page.mjs';
import { Segmented, Button, Switch, Field, CopyButton, HoldButton } from '../components/controls.mjs';
import { DEFAULT_LOOK, normalizeLook } from '../lib/look.mjs';
import { PLATFORM, osName } from '../lib/platform.mjs';
import { Icon } from '../components/icons.mjs';
import { BackgroundCard } from '../components/background.mjs';
import { DiagnosticsRow } from '../components/diagnostics.mjs';
import { ForecastDays } from '../components/forecast-days.mjs';
import { features, featureIsOn, setFeature } from '../lib/features.mjs';

const DEFAULTS = { theme: 'system', density: 'comfortable', accent: 'sky', look: { ...DEFAULT_LOOK }, preset: 'overview', home: presetLayout('overview'), showRestricted: false, showCommands: false };

// One debounced save for the whole screen; resources to refresh accumulate until the save lands.
let timer = null;
const refreshAfterSave = new Set();
function useSave() {
  const [state, setState] = useState({ status: 'idle' });
  const flush = async () => {
    setState({ status: 'saving' });
    try {
      savedNotes(await putSettings(toApi(settings.get())));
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
  return html`<input id="set-name" type="text" class="input" aria-label="Your name" placeholder="Your profile name" maxlength="80" value=${draft}
    onInput=${(e) => setDraft(e.currentTarget.value)} onBlur=${commit}
    onKeyDown=${(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />`;
}

function SaveStatus({ state, mock, onRetry, invalid = false }) {
  const where = mock ? 'this browser (sample data mode)' : 'your Cairn profile';
  if (state.status === 'idle' && invalid) {
    return html`<p class="save-status is-warn" role="status" aria-live="polite"><${Icon} name="alert" size=${14} /><span>Showing the defaults: your settings file could not be read.</span></p>`;
  }
  return html`<p class=${`save-status is-${state.status}`} role="status" aria-live="polite">
    ${state.status === 'saving' ? html`<span class="btn-spinner" aria-hidden="true"></span><span>Saving…</span>`
      : state.status === 'saved' ? html`<${Icon} name="check" size=${14} /><span>Saved to ${where} ${relTime(state.at)}.</span>`
        : state.status === 'error' ? html`<${Icon} name="alert" size=${14} /><span>Not saved: ${state.error.message} It still applies in this window.</span>
          <button type="button" class="link-btn" onClick=${onRetry}>Try again</button>`
          : html`<${Icon} name="check" size=${14} /><span>All saved to ${where}.</span>`}
  </p>`;
}

// A small live Home: it reads the same tokens as the hub, so theme, accent and density show here at once.
function Preview({ s }) {
  const stones = [7, 11, 6, 13, 9, 4, 12];
  return html`<div class="set-preview" aria-hidden="true" data-density=${s.density}>
    <div class="set-preview-rail"><span></span><span class="is-on"></span><span></span><span></span></div>
    <div class="set-preview-main">
      <div class="set-preview-top"><span class="set-preview-search"></span><span class="set-preview-chip"></span><span class="set-preview-chip"></span></div>
      <p class="set-preview-hello">${s.displayName ? `Good morning, ${s.displayName}` : 'Good morning'}</p>
      <svg class="set-preview-trail" viewBox="0 0 140 30" preserveAspectRatio="none">
        <path class="set-preview-route" d="M4 22 C30 8 50 26 74 16 S116 6 136 14" />
        ${stones.map((r, i) => html`<ellipse class=${i === 6 ? 'is-today' : ''} cx=${String(10 + i * 20)} cy=${String(i % 2 ? 20 : 15)} rx=${String(r / 1.7)} ry=${String(r / 2.6)} />`)}
      </svg>
      <div class="set-preview-cards">
        <div class="set-preview-card"><span class="bar w-70"></span><span class="bar w-40"></span><span class="btn-dot"></span></div>
        <div class="set-preview-card"><span class="bar w-50"></span><span class="bar w-80"></span><span class="bar w-30"></span></div>
      </div>
    </div>
  </div>`;
}

const ALL_SECTIONS = [['appearance', 'Appearance'], ['home', 'Home'], ['forecast', 'Usage forecast'], ['privacy', 'Privacy and data'], ['early', 'Early features'], ['support', 'Help and support'], ['background', 'Background jobs']];

// Finished features that wait for a later version (core/features.mjs): each can be turned on now.
function EarlyFeatures({ list, mock }) {
  const [busy, setBusy] = useState(null);
  const toggle = async (f, on) => {
    setBusy(f.name);
    try {
      await setFeature(f.name, on);
      invalidate('/api/usage');
      toast({ tone: 'ok', title: on ? `${f.title} is on` : `${f.title} is off`, body: on ? `It is part of Cairn ${f.target}; you are using it early.` : `It comes back with Cairn ${f.target}.` });
    } catch (error) {
      toast({ tone: 'error', title: `${f.title} was not changed`, body: error && error.message ? error.message : 'The hub did not answer.' });
    } finally { setBusy(null); }
  };
  return html`<section class="set-section" id="set-early" aria-labelledby="set-early-h">
    <h2 class="set-h" id="set-early-h">Early features</h2>
    <p class="muted small">Finished and tested, but presented in a later version. Turn one on to use it now; nothing else changes.${mock ? ' In sample data mode the choice stays in this browser.' : ''}</p>
    <div class="settings-rows">
      ${list.map((f) => html`<${Setting} key=${f.name} title=${`${f.title} · Cairn ${f.target}`} body=${f.summary.replaceAll('`', '')}>
        <${Switch} label=${`Use ${f.title} now`} checked=${f.on} disabled=${busy === f.name} word=${['On', 'Off']} onChange=${(v) => toggle(f, v)} />
      </${Setting}>`)}
    </div>
  </section>`;
}

// Shows the report in its folder (selected) or opens it, through the hub (support-open): a page cannot open files.
async function openReport(r, how, mock) {
  if (mock) { toast({ tone: 'ok', title: 'Sample data: nothing to open' }); return; }
  try {
    await action('support-open', { file: r.file, open: how });
  } catch (error) {
    toast({ tone: 'error', title: how === 'folder' ? 'Could not show the folder' : 'Could not open the file', body: error.message, timeout: 9000 });
  }
}

// Where the support report went and what was replaced in it.
function reportDrawer(r, mock) {
  openDrawer({
    title: 'Support report written',
    subtitle: mock ? 'Sample data: no file was written' : 'Read it before you share it',
    render: () => html`<div class="stack report-drawer">
      <p class="small muted">The file is on this laptop${r.size ? html`, <span class="num">${r.size}</span>` : ''}:</p>
      ${r.path ? html`<p class="report-path"><code>${r.path}</code></p>
        <div class="row report-actions">
          ${r.file ? html`<${Button} variant="primary" icon="external" onClick=${() => openReport(r, 'folder', mock)}>${PLATFORM === 'mac' ? 'Show in Finder' : PLATFORM === 'windows' ? 'Show in Explorer' : 'Open the folder'}</${Button}>
          <${Button} icon="note" onClick=${() => openReport(r, 'file', mock)}>Open the file</${Button}>` : null}
          <${CopyButton} text=${r.path} label="Copy the path" />
        </div>` : null}
      <p class="small muted">${r.redacted.length ? `Replaced before writing: ${r.redacted.join(', ')}.` : 'Nothing needed replacing.'} It was scanned for secrets; nothing was sent anywhere.</p>
      ${r.contains.length ? html`<h3 class="sub-head">It holds</h3><ul class="small muted report-holds">${r.contains.map((c) => html`<li>${c}</li>`)}</ul>` : null}
      <p class="faint small">Names, paths and tokens are replaced, but only you know what else in it is private.</p>
    </div>`,
  });
}

export function SettingsScreen({ route } = {}) {
  const s = useStore(settings);
  const feats = useStore(features);
  const early = feats.list;
  const canForecastDays = featureIsOn(feats, 'forecast-calendar');
  const SECTIONS = ALL_SECTIONS.filter(([id]) => (id !== 'forecast' || canForecastDays) && (id !== 'early' || early.length > 0));
  const { state, save, retry } = useSave();
  const [confirmReset, setConfirmReset] = useState(false);
  const [report, setReport] = useState(null);
  const openReport = () => setReport({ key: Date.now(), action: 'support-report', params: {}, title: 'Create a support report', verb: 'Write the report', tone: 'primary' });
  const onReport = (req, data) => { setReport(null); reportDrawer(supportResult(data), mock); };
  const mock = apiMode().mode === 'mock';
  const notices = settingsNotices(s.notes);
  // "System" names what it resolves to now and follows the OS live.
  const systemDark = useMediaQuery('(prefers-color-scheme: dark)');
  const systemCalm = useMediaQuery('(prefers-reduced-motion: reduce)');
  const look = normalizeLook(s.look);
  const saveLook = (patch) => save({ look: { ...look, ...patch } });
  useEffect(() => { document.title = 'Settings · Cairn'; }, []);
  const jump = (id) => (e) => {
    e.preventDefault();
    const el = document.getElementById(`set-${id}`);
    if (el) { el.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); el.querySelector('button, input, select')?.focus({ preventScroll: true }); }
  };

  // #/settings/<section> (from a Home routine, for example) opens at that section.
  const section = route && route.params ? route.params.id : null;
  useEffect(() => {
    if (!section || !SECTIONS.some(([id]) => id === section)) return;
    const t = setTimeout(() => document.getElementById(`set-${section}`)?.scrollIntoView({ block: 'start' }), 60);
    return () => clearTimeout(t);
  }, [section]);

  return html`<div class="page page-settings">
    <${PageHeader} title="Settings" lede="Make Cairn yours. Changes apply at once and save by themselves."
      sample="Sample data: your settings are saved in this browser only." />
    ${notices.items.map((n, i) => html`<${Notice} key=${i} tone=${n.tone} className="set-notice"
      action=${n.repair && !mock ? { label: 'Repair…', onClick: () => repairFile(n.repair, { after: () => loadSettings() }) } : null}>${n.text}</${Notice}>`)}
    <div class="settings-grid">
      <div class="settings-main">
        <section class="set-section" id="set-appearance" aria-labelledby="set-appearance-h">
          <h2 class="set-h" id="set-appearance-h">Appearance</h2>
          <div class="settings-rows">
            <${Setting} title="Theme" body=${`Slate is dark, for a dim room and long sessions. Paper is light, for daylight and screen sharing. System follows your ${osName(PLATFORM)} setting.`}>
              <${Segmented} label="Theme" value=${s.theme} onChange=${(v) => save({ theme: v })}
                options=${themeOptions(systemDark).map((t) => ({ ...t, icon: t.value === 'dark' ? 'moon' : t.value === 'light' ? 'sun' : undefined }))} />
            </${Setting}>
            <${Setting} title="Accent" body="One hue for actions, selection and the week route. Status colours never change.">
              <${Segmented} label="Accent colour" value=${s.accent} onChange=${(v) => save({ accent: v })} options=${ACCENTS.map((a) => ({ ...a, swatch: true }))} />
            </${Setting}>
            <${Setting} title="Density" body="Compact fits more rows on a laptop screen. The hierarchy stays the same.">
              <${Segmented} label="Density" value=${s.density} onChange=${(v) => save({ density: v })}
                options=${[{ value: 'comfortable', label: 'Comfortable' }, { value: 'compact', label: 'Compact' }]} />
            </${Setting}>
            <${Setting} title="Motion" body=${systemCalm
              ? 'Your system asks for less motion, so nothing moves whatever you choose here.'
              : 'Full: buttons lean towards the pointer, cards catch the light, numbers count and markers glide. Calm: only the gliding and fading. Still: nothing moves.'}>
              <${Segmented} label="Motion" value=${look.motion} onChange=${(v) => saveLook({ motion: v })}
                options=${[{ value: 'full', label: 'Full' }, { value: 'calm', label: 'Calm' }, { value: 'still', label: 'Still' }]} />
            </${Setting}>
            <${Setting} title="Text size" body="Scales the whole hub, text and spacing together, without the browser zoom.">
              <${Segmented} label="Text size" value=${look.text} onChange=${(v) => saveLook({ text: v })}
                options=${[{ value: 'small', label: 'Small' }, { value: 'default', label: 'Default' }, { value: 'large', label: 'Large' }]} />
            </${Setting}>
            <${Setting} title="Corners" body="Stone is Cairn’s own: small, firm corners. Sharp is crisper, Round is softer.">
              <${Segmented} label="Corners" value=${look.corners} onChange=${(v) => saveLook({ corners: v })}
                options=${[{ value: 'sharp', label: 'Sharp' }, { value: 'stone', label: 'Stone' }, { value: 'round', label: 'Round' }]} />
            </${Setting}>
            <${Setting} title="Side bar" body="Icons only gives the screens more room; each icon still says its name when you point at it.">
              <${Segmented} label="Side bar" value=${look.rail} onChange=${(v) => saveLook({ rail: v })}
                options=${[{ value: 'labels', label: 'Icons and names' }, { value: 'icons', label: 'Icons only' }]} />
            </${Setting}>
            <${Setting} title="Previews" body="Rest the pointer on an agent, a pack, a brain or a screen to see what is in it without opening it. Space does the same from the keyboard, and right-click lists what you can do.">
              <${Segmented} label="Previews" value=${look.previews} onChange=${(v) => saveLook({ previews: v })}
                options=${[{ value: 'hover', label: 'When I point' }, { value: 'key', label: 'Only with Space' }]} />
            </${Setting}>
            <${Setting} title="Show commands" body="Each card can show the terminal command that gives the same answer, to copy. Off keeps the hub quiet.">
              <${Switch} label="Show commands" checked=${!!s.showCommands} onChange=${(v) => save({ showCommands: v })} word=${['Shown', 'Hidden']} />
            </${Setting}>
          </div>
        </section>
        <section class="set-section" id="set-home" aria-labelledby="set-home-h">
          <h2 class="set-h" id="set-home-h">Home</h2>
          <div class="settings-rows">
            <${Setting} title="Your name" body=${'The greeting on Home (“Good morning, Alex”). Leave it blank to use your profile name.'}>
              <${Field} id="set-name" className="set-name"><${NameField} value=${s.displayName} onCommit=${(displayName) => save({ displayName })} /></${Field}>
            </${Setting}>
            <${Setting} title="Layout" body=${s.preset === 'custom' ? 'You arranged Home yourself. Pick a preset to start again from it.' : (PRESETS[s.preset] ? `${PRESETS[s.preset].hint}.` : '')}>
              <div class="setting-stack">
                <${Segmented} label="Home preset" value=${s.preset} onChange=${(v) => save({ preset: v, home: presetLayout(v) })}
                  options=${Object.entries(PRESETS).map(([value, p]) => ({ value, label: p.label, title: p.hint }))} />
                <${Button} size="sm" variant="ghost" icon="layout" onClick=${() => { navigate('home'); ui.set({ editHome: true }); }}>${s.preset === 'custom' ? 'Custom layout: edit on Home' : 'Move, resize or hide cards on Home'}</${Button}>
              </div>
            </${Setting}>
          </div>
        </section>
        ${canForecastDays ? html`<section class="set-section" id="set-forecast" aria-labelledby="set-forecast-h">
          <h2 class="set-h" id="set-forecast-h">Usage forecast</h2>
          <div class="settings-rows">
            <${Setting} title="Days you do not work" body="The quota forecast on Usage counts only the other days: the pace is per working day, and only working days before the reset add to the projection. Changes apply at once, no new scan needed. Weekends alone move it little when you rarely work then (fewer days ahead, but a higher pace per working day); a holiday before the next reset lowers it. Usage shows the forecast both ways.">
              <${ForecastDays} value=${s.forecastDays} onChange=${(forecastDays) => save({ forecastDays }, ['/api/usage'])} />
            </${Setting}>
          </div>
        </section>` : null}
        <section class="set-section" id="set-privacy" aria-labelledby="set-privacy-h">
          <h2 class="set-h" id="set-privacy-h">Privacy and data</h2>
          <div class="settings-rows">
            <${Setting} title="Show private notes" body="Notes marked privacy: red stay hidden by default, which is safer when you share your screen. Cairn always counts what it hides.">
              <${Switch} label="Show private notes" checked=${!!s.showRestricted} word=${['Shown', 'Hidden']} onChange=${(v) => save({ showRestricted: v }, ['/api/brain', '/api/overview'])} />
            </${Setting}>
            <${Setting} title="Where these settings live" body=${mock ? 'In sample data mode they stay in this browser; nothing is sent to a server.'
              : 'In ~/.cairn/hub/settings.json, apart from the Cairn configuration: they never change how your agents behave.'}>
              <div class="settings-reset">
                ${confirmReset ? html`<p class="small">Reset theme, accent, density, motion, text size, corners, side bar, commands, name, Home layout and private notes?</p>
                  <div class="row">
                    <${HoldButton} label="Hold to reset" icon="undo" hint="Press and hold for about a second to reset every setting above"
                      onConfirm=${() => { save({ ...DEFAULTS, displayName: null }, ['/api/brain', '/api/overview']); setConfirmReset(false); }} />
                    <${Button} size="sm" variant="ghost" onClick=${() => setConfirmReset(false)}>Cancel</${Button}>
                  </div>`
                  : html`<${Button} size="sm" variant="ghost" icon="undo" onClick=${() => setConfirmReset(true)}>Reset to defaults…</${Button}>`}
              </div>
            </${Setting}>
          </div>
        </section>
        ${early.length ? html`<${EarlyFeatures} list=${early} mock=${mock} />` : null}
        <section class="set-section" id="set-support" aria-labelledby="set-support-h">
          <h2 class="set-h" id="set-support-h">Help and support</h2>
          <div class="settings-rows">
            <${Setting} title="Guided setup" body="The first-run path again, one step at a time: your tools, the team, your brain, a first session, usage and checks. It shows what is done and what is left; nothing changes without a preview.">
              <a class="btn btn-sm btn-secondary" href=${href('welcome', 'welcome')}>Open the guided setup</a>
            </${Setting}>
            <${Setting} title="The 60-second tour" body="Five short stops: the screens, search, the status at the top, Setup and Settings. Escape ends it at any time.">
              <${Button} size="sm" variant="secondary" icon="route" onClick=${(e) => startTour({ from: e.currentTarget })}>Take the 60-second tour</${Button}>
            </${Setting}>
            <${Setting} title="Support report" body="One file with what someone helping you needs: versions, the doctor report, packs, the diagnostic journal and recent logs. Names, paths and tokens are replaced; it stays on this laptop until you share it.">
              <${Button} size="sm" variant="secondary" icon="note" onClick=${openReport}>Create a support report…</${Button}>
            </${Setting}>
            <${DiagnosticsRow} />
          </div>
        </section>
        <div id="set-background"><${BackgroundCard} /></div>
      </div>
      <aside class="settings-side">
        <div class="set-sticky">
          <${SaveStatus} state=${state} mock=${mock} onRetry=${retry} invalid=${notices.invalid} />
          <${Preview} s=${s} />
          <nav class="set-nav" aria-label="Settings sections">
            ${SECTIONS.map(([id, label]) => html`<a key=${id} href=${`#/settings`} onClick=${jump(id)}>${label}</a>`)}
          </nav>
          <p class="faint small">Updates of Cairn itself: <a href="#/setup/updates">Setup › Updates</a>.</p>
        </div>
      </aside>
    </div>
    <${SetupPreviewDialog} request=${report} onClose=${() => setReport(null)} onApplied=${onReport} />
  </div>`;
}
