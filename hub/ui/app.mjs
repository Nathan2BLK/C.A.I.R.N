// Cairn Hub entry: settings, router, shell, global keyboard, overlays.
import { html, render, useState, useEffect, useRef } from './vendor/preact-htm.mjs';
import { useRoute, navigate, href, ROUTES } from './lib/router.mjs';
import { Icon } from './components/icons.mjs';
import { Button } from './components/controls.mjs';
import { useResource, useStore, invalidate, initVisibilityRefresh, useMediaQuery } from './lib/hooks.mjs';
import { apiMode, onModeChange } from './lib/api.mjs';
import { overviewModel, healthChips } from './lib/model.mjs';
import { settings, loadSettings, updateSettings, resolvedTheme, onSettingsSaved, settingsNotices } from './lib/settings.mjs';
import { ui, closeConfirm, closeDrawer, confirmDone } from './lib/ui.mjs';
import { Rail, TopBar, StatusChip, ShortcutsSheet, WhatsNewButton } from './components/shell.mjs';
import { CommandPalette } from './components/palette.mjs';
import { Toaster, toast, dismiss } from './components/toast.mjs';
import { ConfirmDialog, Drawer } from './components/overlay.mjs';
import { EmptyState, CrashState } from './components/states.mjs';
import { Boundary } from './components/boundary.mjs';
import { setDiagnosticsVersion } from './lib/diagnostics.mjs';
import { IS_MAC } from './lib/shortcuts.mjs';
import { shellMode } from './lib/shell-mode.mjs';
import { HomeScreen } from './screens/home.mjs';
import { ControlScreen } from './screens/control.mjs';
import { ImprovementsScreen } from './screens/improvements.mjs';
import { SettingsScreen } from './screens/settings.mjs';
import { FeedbackScreen } from './screens/feedback.mjs';
import { BrainScreen } from './screens/brain.mjs';
import { TeamScreen } from './screens/team.mjs';
import { PacksScreen } from './screens/packs.mjs';
import { CreateScreen } from './screens/create.mjs';
import { UsageScreen } from './screens/usage.mjs';
import { QualityScreen } from './screens/quality.mjs';
import { SetupScreen } from './screens/setup.mjs';
import { WorkspaceScreen } from './screens/workspace.mjs';
import { ScheduledScreen } from './screens/scheduled.mjs';
import { WhatsNewScreen } from './screens/whats-new.mjs';
import { WelcomeScreen } from './screens/welcome.mjs';
import { shouldOpenGuide, guideResume } from './lib/model-guide.mjs';
import { startHubWatch } from './lib/hub-watch.mjs';
import { loadFeatures, routeShownNow } from './lib/features.mjs';
import { startLively, stopLively } from './lib/lively.mjs';
import { startMorph } from './lib/morph.mjs';
import { ThingLayer } from './components/thing-layer.mjs';
import { Shelf } from './components/shelf.mjs';
import { startLiveActivity, openPanel } from './lib/activity.mjs';
import { JobsDock, LiveButtons, LivePanels } from './components/activity.mjs';
import { CoachMarks } from './components/tour.mjs';
import { GoHint } from './components/go-hint.mjs';
import { startTour } from './lib/tour.mjs';
import { RECENT_KEY, readRecent, recentRows, searchTermFromPath } from './lib/model-palette.mjs';

// Route name -> screen. To add a screen: add it to ROUTES in lib/router.mjs and here (see CONTRIBUTING-UI.md).
const SCREENS = {
  home: () => html`<${HomeScreen} />`,
  control: (route) => html`<${ControlScreen} route=${route} />`,
  improvements: (route) => html`<${ImprovementsScreen} route=${route} />`,
  brain: (route) => html`<${BrainScreen} route=${route} />`,
  team: (route) => html`<${TeamScreen} route=${route} />`,
  packs: (route) => html`<${PacksScreen} route=${route} />`,
  create: (route) => html`<${CreateScreen} route=${route} />`,
  workspace: (route) => html`<${WorkspaceScreen} route=${route} />`,
  scheduled: (route) => html`<${ScheduledScreen} route=${route} />`,
  usage: (route) => html`<${UsageScreen} route=${route} />`,
  quality: (route) => html`<${QualityScreen} route=${route} />`,
  setup: (route) => html`<${SetupScreen} route=${route} />`,
  feedback: (route) => html`<${FeedbackScreen} route=${route} />`,
  settings: (route) => html`<${SettingsScreen} route=${route} />`,
  'whats-new': (route) => html`<${WhatsNewScreen} route=${route} />`,
  welcome: (route) => html`<${WelcomeScreen} route=${route} />`,
};

function statusChips(data) {
  if (!data) return [html`<span class="chip chip-skeleton" aria-hidden="true"></span>`, html`<span class="chip chip-skeleton" aria-hidden="true"></span>`, html`<span class="chip chip-skeleton is-summary" aria-hidden="true"></span>`];
  // The full chips on wide windows; one summary chip ("2 to check") under 1100 px (components.css).
  const { chips, summary } = healthChips(overviewModel(data).health);
  return [
    ...chips.map((c) => html`<${StatusChip} key=${c.id} tone=${c.tone} icon=${c.icon} label=${c.label} value=${c.value} href=${c.href} title=${c.title} />`),
    html`<${StatusChip} key="summary" className="is-summary" tone=${summary.tone} icon=${summary.icon} label=${summary.label} value=${summary.value} href=${summary.href} title=${summary.title} />`,
  ];
}

// Screens with a side panel pinned next to a long page. There <main> scrolls, not the document (.app.is-pane in
// base.css): an engine that draws in software repaints the whole window at each frame when a pinned panel sits in
// a scrolling document. Measured in WebKitGTK: Settings and Improve 20 to 40 frames per second, What's new 8 to 40. The other
// screens stay on the document, which is faster without a pinned panel (57 against 43).
const PANE_SCREENS = new Set(['home', 'improvements', 'scheduled', 'settings', 'whats-new', 'feedback']);

// An unknown or old address: say so, list every screen so the next click is one away, and offer to search
// for what the address named ("Search for 'retry policy'" opens the palette with it).
function NotFound({ route }) {
  const term = searchTermFromPath(route && route.raw);
  return html`<div class="page page-not-found">
    <${EmptyState} icon="route" title="This page does not exist" body=${`The address may be from an older version of Cairn, or it was cut short. Pick a screen, or press ${IS_MAC ? '⌘ K' : 'Ctrl K'} to search.`}
      action=${term ? { label: `Search for ‘${term}’`, onClick: () => ui.set({ palette: true, paletteQuery: term }) } : { label: 'Go home', href: '#/' }} />
    <nav class="not-found-screens" aria-label="Screens">
      ${ROUTES.filter((r) => routeShownNow(r)).map((r) => html`<a key=${r.name} class="btn btn-ghost btn-sm" href=${`#${r.path}`}>${r.label}</a>`)}
    </nav>
  </div>`;
}

// While the guided setup is under way and the person is on another screen (a first session in the Workspace,
// a look at Setup): one line brings them back, or puts the guide away for later.
function GuideResume({ resume }) {
  return html`<aside class="guide-resume fade-in" aria-label="Guided setup">
    <${Icon} name="route" size=${16} />
    <p class="guide-resume-text">${resume.label}.</p>
    <div class="guide-resume-acts">
      <a class="btn btn-sm btn-secondary" href=${href('welcome', resume.step)}>Continue the setup</a>
      <${Button} size="sm" variant="ghost" onClick=${() => updateSettings({ guide: { state: 'later', step: resume.step } })}>Later</${Button}>
    </div>
  </aside>`;
}

// The palette's recent items for the shortcuts sheet, read when it opens (the palette keeps them in this browser).
function readRecentRows() {
  try { return recentRows(readRecent(localStorage.getItem(RECENT_KEY))); } catch { return []; }
}

// A drawer's body drawn as a component, so its render errors stay inside the drawer's Boundary.
function DrawerBody({ drawer }) {
  return drawer.render();
}

// The chips as a component, so a model error stays inside their Boundary instead of stopping the App render.
function Chips({ data }) {
  return statusChips(data);
}

// After "g", the next key is a destination for this long; the hint (GoHint) lists the keys meanwhile.
const GO_MS = 3000;

function useGlobalKeys({ onPalette, onHelp, route }) {
  const pendingG = useRef(0);
  const hintTimer = useRef(0);
  useEffect(() => {
    const endGo = () => { pendingG.current = 0; clearTimeout(hintTimer.current); if (ui.get().goKeys) ui.set({ goKeys: false }); };
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); endGo(); onPalette(); return; }
      const typing = e.target.closest && e.target.closest('input, textarea, select, [contenteditable="true"], dialog[open]');
      if (typing || e.ctrlKey || e.metaKey || e.altKey) { if (pendingG.current) endGo(); return; }
      if (pendingG.current && Date.now() - pendingG.current < GO_MS) {
        // A modifier alone (Shift before "?") is not an answer; Escape or any other key ends the wait.
        if (e.key === 'Shift') return;
        const r = ROUTES.find((x) => x.key === e.key && routeShownNow(x));
        endGo();
        if (r) { e.preventDefault(); navigate(r.name); return; }
        if (e.key === 'Escape' || e.key === 'g') { e.preventDefault(); return; }
      }
      if (e.key === '?') { e.preventDefault(); onHelp(); return; }
      // "/" opens the palette from anywhere; the Brain screen keeps it for its own search (lib/shortcuts.mjs).
      if (e.key === '/' && route.name !== 'brain') { e.preventDefault(); onPalette(); return; }
      if (e.key === 'g') {
        pendingG.current = Date.now();
        ui.set({ goKeys: true });
        clearTimeout(hintTimer.current);
        hintTimer.current = setTimeout(endGo, GO_MS);
        return;
      }
      if (route.name === 'home' && e.key === 'e') { e.preventDefault(); ui.set({ editHome: !ui.get().editHome }); }
      if (route.name === 'home' && e.key === 'r') { e.preventDefault(); invalidate('/api/'); toast({ tone: 'info', title: 'Refreshing all cards', timeout: 2000 }); }
    };
    // A click or leaving the window also ends the wait, so the hint never stays over what the person does next.
    addEventListener('keydown', onKey);
    addEventListener('pointerdown', endGo);
    addEventListener('blur', endGo);
    return () => { removeEventListener('keydown', onKey); removeEventListener('pointerdown', endGo); removeEventListener('blur', endGo); clearTimeout(hintTimer.current); };
  }, [route.name]);
}

// What every window of Cairn needs from the hub: a failed save is said, a restarted hub is followed.
function useHubLink() {
  useEffect(() => onSettingsSaved((err) => { if (err) toast({ tone: 'error', title: 'Could not save your layout', body: err.message }); }), []);
  // The background hub restarts after an update: say so while it is away, reload when it is back on a new boot.
  useEffect(() => {
    let away = null;
    return startHubWatch({
      isLive: () => apiMode().mode === 'live',
      onAway: () => { away = toast({ tone: 'info', title: 'Cairn is not answering', body: 'It may be restarting after an update. This page reconnects by itself.', timeout: 0 }); },
      onBack: () => { if (away) dismiss(away); away = null; },
      onLocked: () => { toast({ tone: 'warn', title: 'Cairn restarted', body: 'Open Cairn again from its app, or run cairn hub, to go on. What you see here stays until then.', timeout: 0 }); },
    });
  }, []);
}

// The Workspace window: only the Workspace, on the whole window (no rail, no top bar, no other screen).
// The app opens it from the control board; it has its own title bar line (WorkspaceScreen standalone).
function WorkspaceWindow() {
  useLively();
  useHubLink();
  const route = useRoute();
  const u = useStore(ui);
  const s = useStore(settings);
  // Every address of this window is a Workspace address; anything else goes back to the Workspace.
  useEffect(() => { if (route.name !== 'workspace') location.hash = '#/workspace'; }, [route.name]);
  useMediaQuery('(prefers-color-scheme: dark)');
  const theme = resolvedTheme(s);
  const confirm = u.confirm;
  const drawer = u.drawer;
  return html`<div class="app is-window">
    <a class="skip-link" href="#main">Skip to content</a>
    <main id="main" tabindex="-1">
      <${Boundary} resetKey=${route.raw} fallback=${(error, retry) => html`<div class="page"><${CrashState} error=${error} onRetry=${retry} what="the Workspace" /></div>`}>
        <${WorkspaceScreen} route=${route} standalone theme=${theme} onTheme=${() => updateSettings({ theme: theme === 'light' ? 'dark' : 'light' })} />
      </${Boundary}>
    </main>
    <${Drawer} open=${!!drawer} title=${drawer && drawer.title} subtitle=${drawer && drawer.subtitle} onClose=${closeDrawer}
      actions=${drawer && drawer.actions ? drawer.actions() : null}>${drawer ? html`<${Boundary} what="these details" compact resetKey=${drawer}><${DrawerBody} drawer=${drawer} /></${Boundary}>` : null}</${Drawer}>
    <${ConfirmDialog} key=${confirm ? confirm.key : 'none'} open=${!!confirm} action=${confirm && confirm.action} params=${confirm ? confirm.params || {} : {}}
      context=${confirm ? confirm.context || {} : {}} title=${confirm && confirm.title} verb=${confirm && confirm.verb} tone=${confirm && confirm.tone} reason=${confirm && confirm.reason}
      onClose=${closeConfirm}
      onStart=${confirm ? confirm.wait.begin : undefined} onDone=${confirmDone} />
    <div class="live-corner"><${Toaster} /></div>
  </div>`;
}

// Livelier controls: pointer effects on top of the motion rules, off with reduced motion or without hover.
function useLively() {
  useEffect(() => { startLively(); return stopLively; }, []);
  useEffect(startMorph, []);
}

function App() {
  useLively();
  const route = useRoute();
  const overview = useResource('/api/overview');
  const proposals = useResource('/api/proposals');
  const u = useStore(ui);
  const s = useStore(settings);
  const [mode, setMode] = useState(apiMode());
  const main = useRef(null);

  useEffect(() => onModeChange(setMode), []);
  useEffect(() => { startLiveActivity(); }, []);
  useHubLink();
  useEffect(() => { if (route.name !== 'home' && ui.get().editHome) ui.set({ editHome: false }); }, [route.name]);

  // A real first run opens the guided setup, once: Cairn is in no tool yet and the guide was never opened.
  // Home is not drawn for the moment in between, so the first thing a new person sees is the guide, not a flash of Home.
  const opening = shouldOpenGuide(s, overview.data, { invalidSettings: settingsNotices(s.notes).invalid, route: route.name });
  useEffect(() => { if (opening) navigate('welcome'); }, [opening]);
  const guided = route.name === 'welcome';
  const resume = guideResume(s, route.name);

  // Move focus to the page on navigation so screen readers announce the new screen.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      // A pane scrolls from the keyboard only once it has the focus; the document needs no help.
      if (PANE_SCREENS.has(route.name) && main.current && document.activeElement === document.body) main.current.focus({ preventScroll: true });
      return;
    }
    if (main.current) { main.current.focus({ preventScroll: true }); main.current.scrollTo(0, 0); }
    scrollTo(0, 0);
  }, [route.name]);

  // "System" follows the OS live: a change of the OS setting draws again what depends on the resolved theme.
  useMediaQuery('(prefers-color-scheme: dark)');
  const theme = resolvedTheme(s);
  const toggleTheme = () => updateSettings({ theme: theme === 'light' ? 'dark' : 'light' });
  useGlobalKeys({ onPalette: () => ui.set({ palette: true }), onHelp: () => ui.set({ shortcuts: true }), route });

  // Palette items (screens, sections, agents, brains, notes, actions) are built in components/palette-commands.mjs.

  const confirm = u.confirm;
  const drawer = u.drawer;
  const Screen = opening ? () => null : SCREENS[route.name];
  const pending = (overview.data && overview.data.proposals && overview.data.proposals.pending) || 0;
  if (overview.data) setDiagnosticsVersion(overview.data.version);
  // Each region draws inside its own Boundary: one that fails shows why, the rail and the rest keep working.
  const chips = html`<${Boundary} what="the status chips" compact resetKey=${overview.data} fallback=${null}><${Chips} data=${overview.data} /></${Boundary}>`;

  return html`<div class=${`app ${guided ? 'is-guided' : ''} ${PANE_SCREENS.has(route.name) ? 'is-pane' : ''}`}>
    <a class="skip-link" href="#main">Skip to content</a>
    <${Rail} current=${route.name} badges=${{ improvements: pending }} />
    <${TopBar} chips=${chips} theme=${theme} dataMode=${mode} live=${html`<${WhatsNewButton} current=${route.name === 'whats-new'} /><${LiveButtons} />`}
      onPalette=${() => ui.set({ palette: true })} onHelp=${() => ui.set({ shortcuts: true })} onTheme=${toggleTheme} />
    <main id="main" ref=${main} tabindex="-1">
      ${resume ? html`<${GuideResume} resume=${resume} />` : null}
      <div class="route-enter" key=${route.name}>
        <${Boundary} resetKey=${route.raw} fallback=${(error, retry) => html`<div class="page"><${CrashState} error=${error} onRetry=${retry}
          what=${`the ${route.name === 'not-found' ? 'page' : `${(ROUTES.find((r) => r.name === route.name) || {}).label || route.name} screen`}`} /></div>`}>
          ${Screen ? Screen(route) : html`<${NotFound} route=${route} />`}
        </${Boundary}>
      </div>
    </main>
    <${Boundary} what="the command palette" resetKey=${u.palette} fallback=${null}>
      <${CommandPalette} open=${u.palette} query=${u.paletteQuery || ''} onClose=${() => ui.set({ palette: false, paletteQuery: '' })} proposals=${proposals.data} />
    </${Boundary}>
    <${ShortcutsSheet} open=${u.shortcuts} onClose=${() => ui.set({ shortcuts: false })} recent=${u.shortcuts ? readRecentRows() : []}
      onRecent=${(r) => ui.set({ shortcuts: false, palette: true, paletteQuery: r.label })}
      onTour=${() => { ui.set({ shortcuts: false }); startTour({ from: main.current }); }} />
    <${Boundary} what="the tour" compact fallback=${null}><${CoachMarks} /></${Boundary}>
    <${Boundary} what="the go-to keys" compact fallback=${null}><${GoHint} open=${!!u.goKeys} current=${route.name} /></${Boundary}>
    <${Drawer} open=${!!drawer} title=${drawer && drawer.title} subtitle=${drawer && drawer.subtitle} onClose=${closeDrawer}
      actions=${drawer && drawer.actions ? drawer.actions() : null}>${drawer ? html`<${Boundary} what="these details" compact resetKey=${drawer}><${DrawerBody} drawer=${drawer} /></${Boundary}>` : null}</${Drawer}>
    <${ConfirmDialog} key=${confirm ? confirm.key : 'none'} open=${!!confirm} action=${confirm && confirm.action} params=${confirm ? confirm.params || {} : {}}
      context=${confirm ? confirm.context || {} : {}} title=${confirm && confirm.title} verb=${confirm && confirm.verb} tone=${confirm && confirm.tone} reason=${confirm && confirm.reason}
      onClose=${closeConfirm}
      onStart=${confirm ? confirm.wait.begin : undefined} onDone=${confirmDone} />
    <${Boundary} what="the preview and the menu" compact fallback=${null}><${ThingLayer} /></${Boundary}>
    <${Boundary} what="the cards kept aside" compact fallback=${null}><${Shelf} /></${Boundary}>
    <${Boundary} what="the activity panels" compact fallback=${null}><${LivePanels} /></${Boundary}>
    <div class="live-corner"><${Toaster} /><${JobsDock} /></div>
  </div>`;
}

Promise.allSettled([loadSettings(), loadFeatures()]).finally(() => {
  initVisibilityRefresh(); // Set up window focus/visibility refresh handlers
  const root = document.getElementById('app');
  root.textContent = '';
  render(shellMode().window === 'workspace' ? html`<${WorkspaceWindow} />` : html`<${App} />`, root);
});
