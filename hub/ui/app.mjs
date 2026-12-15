// Cairn Hub entry: settings, router, shell, global keyboard, overlays.
import { html, render, useState, useEffect, useMemo, useRef } from './vendor/preact-htm.mjs';
import { useRoute, navigate, ROUTES } from './lib/router.mjs';
import { useResource, useStore, invalidate, initVisibilityRefresh } from './lib/hooks.mjs';
import { apiMode, onModeChange } from './lib/api.mjs';
import { overviewModel, proposalTitle, healthChips } from './lib/model.mjs';
import { brainNoteHash } from './lib/model-brain.mjs';
import { settings, loadSettings, updateSettings, resolvedTheme, onSettingsSaved } from './lib/settings.mjs';
import { ui, closeConfirm, closeDrawer, runAction, handleApplied } from './lib/ui.mjs';
import { Rail, TopBar, StatusChip, ShortcutsSheet } from './components/shell.mjs';
import { CommandPalette } from './components/palette.mjs';
import { Toaster, toast, dismiss } from './components/toast.mjs';
import { ConfirmDialog, Drawer } from './components/overlay.mjs';
import { EmptyState } from './components/states.mjs';
import { HomeScreen } from './screens/home.mjs';
import { ImprovementsScreen } from './screens/improvements.mjs';
import { SettingsScreen } from './screens/settings.mjs';
import { BrainScreen } from './screens/brain.mjs';
import { TeamScreen } from './screens/team.mjs';
import { UsageScreen } from './screens/usage.mjs';
import { QualityScreen } from './screens/quality.mjs';
import { SetupScreen } from './screens/setup.mjs';
import { startHubWatch } from './lib/hub-watch.mjs';
import { startLiveActivity, openPanel } from './lib/activity.mjs';
import { JobsDock, LiveButtons, LivePanels } from './components/activity.mjs';

// Route name -> screen. To add a screen: add it to ROUTES in lib/router.mjs and here (see CONTRIBUTING-UI.md).
const SCREENS = {
  home: () => html`<${HomeScreen} />`,
  improvements: (route) => html`<${ImprovementsScreen} route=${route} />`,
  brain: (route) => html`<${BrainScreen} route=${route} />`,
  team: (route) => html`<${TeamScreen} route=${route} />`,
  usage: (route) => html`<${UsageScreen} route=${route} />`,
  quality: (route) => html`<${QualityScreen} route=${route} />`,
  setup: (route) => html`<${SetupScreen} route=${route} />`,
  settings: () => html`<${SettingsScreen} />`,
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

function useGlobalKeys({ onPalette, onHelp, route }) {
  const pendingG = useRef(0);
  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); onPalette(); return; }
      const typing = e.target.closest && e.target.closest('input, textarea, select, [contenteditable="true"], dialog[open]');
      if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === '?') { e.preventDefault(); onHelp(); return; }
      if (e.key === 'g') { pendingG.current = Date.now(); return; }
      if (Date.now() - pendingG.current < 1200) {
        const r = ROUTES.find((x) => x.key === e.key);
        pendingG.current = 0;
        if (r) { e.preventDefault(); navigate(r.name); }
        return;
      }
      if (route.name === 'home' && e.key === 'e') { e.preventDefault(); ui.set({ editHome: !ui.get().editHome }); }
      if (route.name === 'home' && e.key === 'r') { e.preventDefault(); invalidate('/api/'); toast({ tone: 'info', title: 'Refreshing all cards', timeout: 2000 }); }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [route.name]);
}

function App() {
  const route = useRoute();
  const overview = useResource('/api/overview');
  const proposals = useResource('/api/proposals');
  const u = useStore(ui);
  const s = useStore(settings);
  const [mode, setMode] = useState(apiMode());
  const main = useRef(null);

  useEffect(() => onModeChange(setMode), []);
  useEffect(() => { startLiveActivity(); }, []);
  useEffect(() => onSettingsSaved((err) => { if (err) toast({ tone: 'error', title: 'Could not save your layout', body: err.message }); }), []);
  useEffect(() => { if (route.name !== 'home' && ui.get().editHome) ui.set({ editHome: false }); }, [route.name]);
  // The background hub restarts after an update: say so while it is away, reload when it is back on a new boot.
  useEffect(() => {
    let away = null;
    return startHubWatch({
      isLive: () => apiMode().mode === 'live',
      onAway: () => { away = toast({ tone: 'info', title: 'Cairn is not answering', body: 'It may be restarting after an update. This page reconnects by itself.', timeout: 0 }); },
      onBack: () => { if (away) dismiss(away); away = null; },
    });
  }, []);

  // Move focus to the page on navigation so screen readers announce the new screen.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    if (main.current) main.current.focus({ preventScroll: true });
    scrollTo(0, 0);
  }, [route.name]);

  const theme = resolvedTheme(s);
  const toggleTheme = () => updateSettings({ theme: theme === 'light' ? 'dark' : 'light' });
  useGlobalKeys({ onPalette: () => ui.set({ palette: true }), onHelp: () => ui.set({ shortcuts: true }), route });

  const commands = useMemo(() => {
    const go = ROUTES.map((r) => ({ id: `go:${r.name}`, group: 'Go to', label: r.label, icon: r.icon, shortcut: `g ${r.key}`, run: () => navigate(r.name) }));
    const acts = [
      { id: 'a:doctor', label: 'Check my setup', keywords: 'doctor health', icon: 'shield', run: () => runAction('doctor', { label: 'Setup check' }) },
      { id: 'a:audit', label: 'Run an audit', keywords: 'audit findings coach', icon: 'search', run: () => runAction('audit', { label: 'Audit' }) },
      { id: 'a:replay', label: 'Run the behaviour checks', keywords: 'replay eval scenarios quality g2', icon: 'quality', run: () => runAction('replay', { label: 'Behaviour checks' }) },
      { id: 'a:collect', label: 'Collect usage…', keywords: 'usage ledger cost credits', icon: 'usage', run: () => runAction('collect') },
      { id: 'a:install', label: 'Apply Cairn to my tools…', keywords: 'install render copilot kiro vscode', icon: 'pack', run: () => runAction('install') },
      { id: 'a:vault', label: 'Connect my brain…', keywords: 'vault obsidian folder brain config', icon: 'brain', run: () => navigate('setup', 'brain') },
      { id: 'a:brains', label: 'Brains: see, set up, back up or add one…', keywords: 'brain brains add life vault switch registry multiple backup push settings card', icon: 'brain', run: () => { location.hash = '/brain'; } },
      { id: 'a:background', label: 'Background and maintenance jobs', keywords: 'service autostart startup background jobs pull reindex maintenance schedule', icon: 'settings', run: () => { navigate('settings'); setTimeout(() => document.querySelector('[data-card=background]')?.scrollIntoView({ block: 'start' }), 50); } },
      { id: 'a:update', label: 'Check for updates', keywords: 'update version', icon: 'refresh', run: () => runAction('update-check', { label: 'Update check' }) },
      { id: 'a:theme', label: theme === 'light' ? 'Switch to dark theme' : 'Switch to light theme', keywords: 'theme dark light', icon: theme === 'light' ? 'moon' : 'sun', run: toggleTheme },
      { id: 'a:density', label: s.density === 'compact' ? 'Comfortable density' : 'Compact density', keywords: 'density compact', icon: 'layout', run: () => updateSettings({ density: s.density === 'compact' ? 'comfortable' : 'compact' }) },
      { id: 'a:customize', label: 'Customize Home', keywords: 'layout edit cards preset', icon: 'edit', shortcut: 'e', run: () => { navigate('home'); ui.set({ editHome: true }); } },
      { id: 'a:notifications', label: 'Notifications', keywords: 'bell alerts unread finished failed jobs updates', icon: 'bell', run: () => openPanel('notifications') },
      { id: 'a:activity', label: 'Recent activity', keywords: 'history timeline what happened jobs sessions log', icon: 'history', run: () => openPanel('activity') },
      { id: 'a:shortcuts', label: 'Keyboard shortcuts', keywords: 'help keys', icon: 'keyboard', shortcut: '?', run: () => ui.set({ shortcuts: true }) },
      { id: 'a:docs', label: 'Open the documentation', keywords: 'docs help manual guide architecture', icon: 'book', run: () => window.open('/docs/', '_blank', 'noopener') },
    ].map((c) => ({ ...c, group: 'Actions' }));
    const props = proposals.data ? proposals.data.proposals.filter((p) => p.status === 'proposed').map((p) => ({ id: `p:${p.id}`, group: 'Improvements waiting', label: proposalTitle(p), icon: 'improve', keywords: 'proposal', run: () => navigate('improvements', p.id) })) : [];
    return [...go, ...props, ...acts];
  }, [proposals.data, theme, s.density]);

  const confirm = u.confirm;
  const drawer = u.drawer;
  const Screen = SCREENS[route.name];
  const pending = overview.data ? overview.data.proposals.pending : 0;

  return html`<div class="app">
    <a class="skip-link" href="#main">Skip to content</a>
    <${Rail} current=${route.name} badges=${{ improvements: pending }} />
    <${TopBar} chips=${statusChips(overview.data)} theme=${theme} dataMode=${mode} live=${html`<${LiveButtons} />`}
      onPalette=${() => ui.set({ palette: true })} onHelp=${() => ui.set({ shortcuts: true })} onTheme=${toggleTheme} />
    <main id="main" ref=${main} tabindex="-1">
      <div class="route-enter" key=${route.name}>
        ${Screen ? Screen(route) : html`<div class="page"><${EmptyState} icon="route" title="This page does not exist" body="The address may be from an older version of Cairn." action=${{ label: 'Go home', href: '#/' }} /></div>`}
      </div>
    </main>
    <${CommandPalette} open=${u.palette} onClose=${() => ui.set({ palette: false })} commands=${commands}
      onOpenNote=${(n) => { location.hash = brainNoteHash(n.path); }} />
    <${ShortcutsSheet} open=${u.shortcuts} onClose=${() => ui.set({ shortcuts: false })} />
    <${Drawer} open=${!!drawer} title=${drawer && drawer.title} subtitle=${drawer && drawer.subtitle} onClose=${closeDrawer}
      actions=${drawer && drawer.actions ? drawer.actions() : null}>${drawer ? drawer.render() : null}</${Drawer}>
    <${ConfirmDialog} key=${confirm ? confirm.key : 'none'} open=${!!confirm} action=${confirm && confirm.action} params=${confirm ? confirm.params || {} : {}}
      context=${confirm ? confirm.context || {} : {}} title=${confirm && confirm.title} verb=${confirm && confirm.verb} tone=${confirm && confirm.tone} reason=${confirm && confirm.reason}
      onClose=${closeConfirm}
      onDone=${(data, meta = {}) => {
        const c = ui.get().confirm;
        closeConfirm();
        handleApplied(c.action, data, { invalidates: c.invalidates || ['/api/'], done: c.done, meta });
      }} />
    <${LivePanels} />
    <div class="live-corner"><${Toaster} /><${JobsDock} /></div>
  </div>`;
}

loadSettings().finally(() => {
  initVisibilityRefresh(); // Set up window focus/visibility refresh handlers
  const root = document.getElementById('app');
  root.textContent = '';
  render(html`<${App} />`, root);
});
