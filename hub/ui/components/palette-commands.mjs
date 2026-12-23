// Everything the command palette can jump to or run, in one place. buildCommands() is called by the
// palette with the data it has loaded (agents, brains, proposals) and the current settings.
// Item: { id, group, label, hint?, icon, keywords?, shortcut?, mode: 'jump' | 'action', writes?, cli?, run() }.
// `writes: true` marks an action that changes files: it always opens its preview first (runAction).
// `effect`: read (read-only, starts at once), preview (writes, preview first), look (your display only), nav (opens a place).
import { html } from '../vendor/preact-htm.mjs';
import { ROUTES, navigate } from '../lib/router.mjs';
import { routeShownNow } from '../lib/features.mjs';
import { ACCENTS, THEMES, updateSettings } from '../lib/settings.mjs';
import { ui, runAction, openDrawer } from '../lib/ui.mjs';
import { proposalTitle } from '../lib/model.mjs';
import { teamModel } from '../lib/model-team.mjs';
import { brainsModel, BRAIN_TABS } from '../lib/model-brain.mjs';
import { features, featureIsOn } from '../lib/features.mjs';
import { invalidate } from '../lib/hooks.mjs';
import { AgentDetail } from './team-agent.mjs';
import { toast } from './toast.mjs';
import { openPanel } from '../lib/activity.mjs';
import { startTour } from '../lib/tour.mjs';

const SCREEN_HINT = {
  home: 'What needs you, what runs today, how the goals are doing',
  control: 'What your agents do, what they may do, the models and the spend',
  improvements: 'Changes the coach proposes, each with a preview',
  brain: 'Your brains, their notes, backup and health',
  team: 'Agents, models and skills, and how often each was used',
  usage: 'What your AI work costs, each tool in its own unit',
  quality: 'Cost and quality goals, behaviour checks, audit',
  setup: 'Your tools, brain, packs, health and updates',
  scheduled: 'What Cairn does by itself, and when: your tasks and its own jobs',
  settings: 'Appearance, Home, privacy and how Cairn starts',
};

/** Scroll to the first element matching one of the selectors once the screen has rendered (up to ~1.5 s). */
export function revealSection(selectors) {
  let tries = 0;
  const look = () => {
    const el = selectors.map((s) => document.querySelector(s)).find(Boolean);
    if (el) {
      el.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      el.classList.add('pal-flash');
      setTimeout(() => el.classList.remove('pal-flash'), 1400);
      return;
    }
    tries += 1;
    if (tries < 15) setTimeout(look, 100);
  };
  setTimeout(look, 60);
}

const toSection = (route, selectors, hash) => () => {
  if (hash) location.hash = hash; else navigate(route);
  revealSection(selectors);
};

// Sections of a screen: [route, label, selectors, keywords, hash?]. Cards carry data-card=<id>.
const SECTIONS = [
  ['home', 'Today’s brief', ['[data-card=brief]'], 'brief today daily summary status'],
  ['home', 'Needs you', ['[data-card=attention]'], 'attention alerts problems'],
  ['home', 'Routines today', ['[data-card=routines]'], 'routines jobs schedule today'],
  ['home', 'Goals: cost and quality', ['[data-card=gates]'], 'goals gates g1 g2'],
  ['home', 'Heaviest sessions', ['[data-card=sessions]'], 'sessions expensive credits'],
  ['home', 'Setup health', ['[data-card=setup]'], 'doctor health'],
  ['usage', 'Usage records', ['[data-card=coverage]'], 'ledger collect records'],
  ['usage', 'Sessions', ['[data-card=sessions]'], 'sessions list'],
  ['usage', 'Usage per day', ['[data-card=trend]'], 'trend chart day'],
  ['usage', 'Usage by agent', ['[data-card=by-agent]'], 'agent breakdown'],
  ['usage', 'What your brain saved', ['[data-card=savings]'], 'brain savings tokens avoided retrieval estimate'],
  ['usage', 'Usage by model', ['[data-card=by-model]'], 'model breakdown'],
  ['quality', 'Goals', ['[data-card=goals]'], 'baseline goals'],
  ['quality', 'Behaviour checks', ['[data-card=checks]'], 'replay scenarios'],
  ['quality', 'Before and after Cairn', ['[data-card=before-after]'], 'baseline compare'],
  ['quality', 'Audit findings', ['[data-card=audit]'], 'audit findings coach'],
  ['team', 'Agents', ['.tm-stack', 'main'], 'roster roles', '/team'],
  ['team', 'Models', ['main'], 'model tiers mapping', '/team?view=models'],
  ['team', 'Skills', ['main'], 'skills procedures', '/team?view=skills'],
  ['setup', 'Your tools', ['main'], 'tools copilot claude kiro vscode', '/setup/tools'],
  ['setup', 'Connect a brain', ['main'], 'vault obsidian github brain', '/setup/brain'],
  ['setup', 'Packs', ['main'], 'packs add update', '/setup/packs'],
  ['setup', 'Health', ['main'], 'doctor checks', '/setup/health'],
  ['setup', 'Updates', ['main'], 'version update', '/setup/updates'],
  ['settings', 'Appearance', ['#set-appearance'], 'theme density accent'],
  ['settings', 'Home layout and name', ['#set-home'], 'name preset layout'],
  ['settings', 'Privacy and data', ['#set-privacy'], 'privacy restricted red commands'],
  ['scheduled', 'New scheduled task', ['main'], 'schedule cron recurring automation repeat task', '/scheduled/new'],
  ['scheduled', 'Cairn’s own jobs', ['#sd-cairn'], 'maintenance background jobs pull index collect'],
  ['settings', 'Running in the background', ['#set-background', '[data-card=background]'], 'service autostart sign-in'],
];

/**
 * buildCommands({ s, proposals, agentsEnv, brainsEnv }) -> items.
 * `s` is the settings store value; envs may be null while loading.
 */
export function buildCommands({ s, proposals, agentsEnv, brainsEnv }) {
  const routeLabel = Object.fromEntries(ROUTES.map((r) => [r.name, r.label]));
  const iconOf = Object.fromEntries(ROUTES.map((r) => [r.name, r.icon]));

  const screens = ROUTES.filter((r) => routeShownNow(r)).map((r) => ({
    id: `go:${r.name}`, group: 'Screens', mode: 'jump', label: r.label, hint: SCREEN_HINT[r.name], icon: r.icon,
    shortcut: `g ${r.key}`, keywords: r.short || '', run: () => navigate(r.name),
  }));

  const sections = SECTIONS.map(([route, label, selectors, keywords, hash]) => ({
    id: `sec:${route}:${label}`, group: 'Sections', mode: 'jump', label, hint: routeLabel[route], icon: iconOf[route], keywords,
    run: toSection(route, selectors, hash),
  }));

  const waiting = (proposals && proposals.proposals ? proposals.proposals : []).filter((p) => p.status === 'proposed').map((p) => ({
    id: `p:${p.id}`, group: 'Needs you', mode: 'jump', label: proposalTitle(p), hint: 'Improvement waiting for your answer', icon: 'improve',
    keywords: 'proposal improvement', run: () => navigate('improvements', p.id),
  }));

  const tm = agentsEnv ? teamModel(agentsEnv) : null;
  const agents = tm ? tm.agents.map((a) => ({
    id: `agent:${a.name}`, group: 'Agents', mode: 'jump', label: a.label, hint: a.description || `${a.pack || 'unknown'} pack`, icon: 'team',
    keywords: `${a.name} agent role ${a.pack || ''}`, cli: a.name,
    run: () => {
      navigate('team');
      openDrawer({ title: a.label, subtitle: html`<code>${a.name}</code>, ${a.pack || 'unknown'} pack`, render: () => html`<${AgentDetail} a=${a} days=${30} harness="all" tools=${[]} />` });
    },
  })) : [];
  const skills = tm ? tm.skills.filter((x) => x.installed !== false).map((x) => ({
    id: `skill:${x.name}`, group: 'Skills', mode: 'jump', label: `/${x.name}`, hint: x.description || '', icon: 'pack',
    keywords: `skill ${x.pack || ''}`, run: () => { location.hash = '/team?view=skills'; },
  })) : [];

  const bm = brainsEnv ? brainsModel(brainsEnv) : null;
  const brainList = bm ? bm.brains : [];
  const brains = brainList.flatMap((b) => [
    {
      id: `brain:${b.id}`, group: 'Brains', mode: 'jump', label: b.displayName, hint: `${b.kindLabel}${b.active ? ', shown now' : ''}${b.filesText ? `, ${b.filesText}` : ''}`,
      icon: 'brain', keywords: `brain ${b.id} ${b.tag || ''}`, run: () => { location.hash = `/brain/${encodeURIComponent(b.id)}`; },
    },
    ...BRAIN_TABS.filter((t) => t.id !== 'overview' && (t.id !== 'map' || featureIsOn(features.get(), 'brain-map'))).map((t) => ({
      id: `brain:${b.id}:${t.id}`, group: 'Brains', mode: 'jump', label: `${b.displayName}: ${t.label}`, hint: `A tab of ${b.displayName}`, icon: t.icon,
      keywords: `brain ${b.id} ${t.id}`, minQuery: true, run: () => { location.hash = `/brain/${encodeURIComponent(b.id)}?tab=${t.id}`; },
    })),
  ]);

  const settingsJump = [
    { id: 'set:showRestricted', label: 'Private notes (privacy: red)', hint: 'Settings › Privacy and data', keywords: 'restricted red privacy private', run: toSection('settings', ['#set-privacy']) },
    { id: 'set:name', label: 'Your name on Home', hint: 'Settings › Home', keywords: 'display name greeting profile', run: toSection('settings', ['#set-home']) },
  ].map((c) => ({ ...c, group: 'Settings', mode: 'jump', icon: 'settings' }));
  // The tour in jump mode too, so typing "tour" finds it without the ">".
  const tourJump = [{ id: 'j:tour', group: 'Help', mode: 'jump', effect: 'nav', icon: 'route', label: 'Take the 60-second tour', hint: 'Five short stops: where everything is', keywords: 'tour help start begin new onboarding guide welcome', run: () => startTour({ from: document.getElementById('main') }) }];

  // Actions. Read-only ones start at once; everything that writes opens its preview first.
  const run = [
    { id: 'a:doctor', label: 'Check my setup again', hint: 'Tools, brain, packs and files on this laptop', keywords: 'doctor health check again', icon: 'shield', cli: 'cairn doctor', run: () => runAction('doctor', { label: 'Setup check' }) },
    { id: 'a:replay', label: 'Run the behaviour checks', hint: 'Replays recorded sessions against the expected behaviour; no credits', keywords: 'replay eval scenarios quality g2 checks', icon: 'quality', cli: 'cairn eval replay', run: () => runAction('replay', { label: 'Behaviour checks' }) },
    { id: 'a:audit', label: 'Run an audit', hint: 'Counts what each agent and skill did; the coach may propose changes', keywords: 'audit findings coach', icon: 'search', cli: 'cairn audit', run: () => runAction('audit', { label: 'Audit' }) },
    { id: 'a:update', label: 'Check for updates', hint: 'Compares this Cairn with the latest version', keywords: 'update version', icon: 'refresh', cli: 'cairn update --check', run: () => runAction('update-check', { label: 'Update check' }) },
    { id: 'a:refresh', label: 'Refresh all data on screen', hint: 'Reads every card again', keywords: 'reload refresh again', icon: 'refresh', run: () => { invalidate('/api/'); toast({ tone: 'info', title: 'Refreshing', timeout: 2000 }); } },
    { id: 'a:collect', label: 'Collect usage…', hint: 'Reads your session files into usage records', keywords: 'usage ledger cost credits', icon: 'usage', writes: true, cli: 'cairn usage collect', run: () => runAction('collect') },
    { id: 'a:install', label: 'Preview applying Cairn to my tools…', hint: 'Agents, skills and instructions for each tool found', keywords: 'install render copilot kiro vscode claude apply', icon: 'pack', writes: true, cli: 'cairn install', run: () => runAction('install') },
    { id: 'a:index', label: 'Rebuild the brain search index…', hint: 'Notes are only read; the index lives in _brain/cache', keywords: 'index reindex search brain', icon: 'brain', writes: true, cli: 'cairn brain index', run: () => runAction('brain-index') },
    { id: 'a:vault', effect: 'nav', label: 'Connect a brain…', hint: 'A folder, an Obsidian vault or a GitHub repository', keywords: 'vault obsidian folder brain github add', icon: 'brain', run: () => navigate('setup', 'brain') },
    { id: 'a:customize', effect: 'nav', label: 'Customize Home', hint: 'Pick, order and size the cards', keywords: 'layout edit cards preset', icon: 'edit', shortcut: 'e', run: () => { navigate('home'); ui.set({ editHome: true }); } },
  ].map((c) => ({ ...c, group: 'Run', mode: 'action', effect: c.effect || (c.writes ? 'preview' : 'read') }));

  const look = [
    ...THEMES.filter((t) => t.value !== s.theme).map((t) => ({ id: `a:theme:${t.value}`, label: `Theme: ${t.label}`, hint: t.title, keywords: `theme switch ${t.value}`, icon: t.value === 'light' ? 'sun' : t.value === 'dark' ? 'moon' : 'layout', run: () => updateSettings({ theme: t.value }) })),
    { id: 'a:density', label: s.density === 'compact' ? 'Comfortable density' : 'Compact density', keywords: 'density compact comfortable', icon: 'layout', run: () => updateSettings({ density: s.density === 'compact' ? 'comfortable' : 'compact' }) },
    ...ACCENTS.filter((a) => a.value !== s.accent).map((a) => ({ id: `a:accent:${a.value}`, label: `Accent: ${a.label}`, hint: a.title, keywords: 'accent colour color', icon: 'spark', swatch: a.value, run: () => updateSettings({ accent: a.value }) })),
    { id: 'a:commands', label: s.showCommands ? 'Hide terminal commands' : 'Show terminal commands', hint: 'The cairn command under each card', keywords: 'cli commands terminal show hide', icon: 'terminal', run: () => updateSettings({ showCommands: !s.showCommands }) },
  ].map((c) => ({ ...c, group: 'Appearance', mode: 'action', effect: 'look' }));

  const help = [
    { id: 'a:notifications', effect: 'nav', label: 'Notifications', hint: 'Finished and failed jobs, updates, what needs a look', keywords: 'bell alerts unread finished failed jobs updates', icon: 'bell', run: () => openPanel('notifications') },
    { id: 'a:activity', effect: 'nav', label: 'Recent activity', hint: 'What happened on this laptop, day by day', keywords: 'history timeline what happened jobs sessions log', icon: 'history', run: () => openPanel('activity') },
    { id: 'a:guide', label: 'Open the guided setup', hint: 'The first-run path, one step at a time: tools, team, brain, first session', keywords: 'guide guided setup welcome onboarding first run start begin new wizard', icon: 'route', run: () => navigate('welcome', 'welcome') },
    { id: 'a:tour', label: 'Take the 60-second tour', hint: 'Five short stops: the screens, search, the status, Setup and Settings', keywords: 'tour help start begin new onboarding guide welcome', icon: 'route', run: () => startTour({ from: document.getElementById('main') }) },
    { id: 'a:shortcuts', label: 'Keyboard shortcuts', keywords: 'help keys', icon: 'keyboard', shortcut: '?', run: () => ui.set({ shortcuts: true }) },
    { id: 'a:docs', label: 'Open the documentation', keywords: 'docs help manual guide', icon: 'book', run: () => window.open('/docs/', '_blank', 'noopener') },
    { id: 'a:docs-api', label: 'Open the hub API reference', keywords: 'docs api reference', icon: 'book', run: () => window.open('/docs/reference/hub-api/', '_blank', 'noopener') },
  ].map((c) => ({ ...c, group: 'Help', mode: 'action', effect: 'nav' }));

  return [...waiting, ...screens, ...sections, ...agents, ...skills, ...brains, ...settingsJump, ...tourJump, ...run, ...look, ...help];
}
