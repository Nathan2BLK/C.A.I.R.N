// View models: turn cairn.hub/1 API data (docs/hub/API.md) into what the screens draw.
// Screens never read raw API fields directly; when the contract moves, only this file changes.
import { listPhrase, creditSources, leadSort, usageToolsPhrase, TOOLS, unitWord } from './model-tools.mjs';
import { explainFinding, scenarioTitle, plainNote, plural, KIND_LABEL } from './format.mjs';
import { READ_ROLES } from './model-brain.mjs';
import { doctorSummary, updateModel, setupModel } from './model-setup.mjs';
import { repairPreview, repairToast } from './model-repair.mjs';

export const G1_TARGET = -30; // product goal: credits per session down 30% or more (PRODUCT.md)

export const ACTION_LABEL = {
  audit: 'Run audit', replay: 'Run the checks', baseline: 'Compare before and after', collect: 'Collect usage', doctor: 'Check setup',
  install: 'Apply to my tools', 'update-check': 'Check for updates', 'update-apply': 'Update Cairn', 'pack-enable': 'Turn on', 'pack-disable': 'Turn off', 'pack-agent': 'Switch an agent', 'pack-modules': 'Choose the parts of a pack', 'brain-index': 'Rebuild brain index', 'doctor-fix': 'Run the safe fixes',
  'config-vault': 'Connect the brain', 'team-model': 'Apply model tiers',
  'brain-use': 'Switch the active brain', 'brain-add': 'Add a brain', 'brains-folder': 'Connect a folder of brains', 'brain-remove': 'Remove a brain', 'brain-sync': 'Save or update a brain', 'brain-remote': 'Set where a brain is backed up', 'brain-settings': 'Change a brain’s settings', 'brain-adaptation': 'Choose the fields Cairn reads', 'brain-note-checked': 'Record that a note is still true',
  'repair-file': 'Repair a file',
};

/* ---------- Onboarding: one step list for Home (short form) and Setup (full form) ---------- */

/**
 * The first-run path, in order. Home shows `title` and `short`; Setup shows `title` and `body` with richer actions.
 * Both read the same list through onboarding(), so the count, the titles and the order never differ.
 */
export const ONBOARDING_STEPS = [
  { id: 'check', title: 'Check this laptop', short: 'Node.js, git, your AI tools and a brain folder. Reads only.',
    body: 'Looks for Node.js, git, your AI tools and a brain folder. Reads only; nothing changes.' },
  { id: 'install', title: 'Install the team in your tools', short: 'You see every file first, and a backup is kept.',
    body: 'Adds the coordinator and its specialists to the AI tools on this laptop (Claude Code, Copilot, VS Code or Kiro). You see every file before anything is written, and a backup is kept.' },
  { id: 'brain', title: 'Connect your brain', optional: true, short: 'Your Obsidian vault, or an empty folder. Optional.',
    body: 'Paste the path of your Obsidian vault or an empty folder, or give its GitHub repository (owner/name) and Cairn clones it for you, so the team can search and keep notes. Skip it if you only want the agents.' },
  { id: 'open', title: 'Start a session with the coordinator', manual: true, short: 'In your tool, pick the coordinator and ask it something.',
    body: 'In Claude Code pick “cairn:coordinator”; in Copilot or VS Code pick “coordinator”; in Kiro pick “cairn-coordinator”. Always in a new session. Ask it to “search my brain for” a topic you know.' },
  { id: 'collect', title: 'Collect your usage', short: 'Counts what each session used, in each tool’s own unit (tokens, credits). Free.',
    body: 'Reads the session files your tools already write, to count what each session used (tokens for Claude Code, credits for the others). Message text is never read or stored, and it costs nothing.' },
  { id: 'replay', title: 'Run the behaviour checks', short: 'Replays your sessions against 12 rules. Free.',
    body: 'Replays your recorded sessions against 12 rules of good teamwork, on this laptop. No model is called and it costs no credits.' },
];

/**
 * onboardingFacts({ overview, install }) -> { laptopOk, installed, upToDate, vaultFound, ledger, replay, tools[], toolsKnown }
 * From GET /api/overview alone (Home) or with GET /api/install (Setup, more precise). Unknown facts are null.
 * `tools` are the AI tools really found on this laptop; `toolsKnown` false means nobody looked yet.
 */
export function onboardingFacts({ overview = null, install = null } = {}) {
  const h = (overview && overview.health) || {};
  const doctor = typeof h.doctor === 'object' && h.doctor !== null ? h.doctor.status : h.doctor;
  const issues = Array.isArray(h.issues) ? h.issues : null;
  const ot = overview && overview.tools && Array.isArray(overview.tools.present) ? overview.tools : null;
  const facts = {
    laptopOk: doctor === undefined || doctor === null ? null : doctor !== 'error',
    installed: typeof h.installed === 'boolean' ? h.installed : null,
    upToDate: true,
    vaultFound: issues ? !issues.includes('vault') : overview ? !!overview.brain : null,
    ledger: overview ? !!(overview.sources && overview.sources.ledger) : null,
    replay: overview ? !!(overview.quality && overview.quality.replay) : null,
    answered: overview ? overview.coordinatorAnswered === true : null,
    tools: ot ? ot.present.map((id) => ({ id, name: TOOLS[id] ? TOOLS[id].name : (ot.names && ot.names[id]) || id, agent: null })) : [],
    toolsKnown: !!ot,
  };
  if (install) {
    const m = install.tools ? install : setupModel(install);
    facts.laptopOk = m.status !== 'error' && m.status !== 'unknown';
    facts.installed = m.installed;
    facts.upToDate = !m.pending.length;
    facts.vaultFound = m.vaultFound;
    facts.tools = m.tools.filter((t) => t.detected).map((t) => ({ id: t.id, name: t.name, agent: t.agent }));
    facts.toolsKnown = !!(m.toolFacts && m.toolFacts.known);
  }
  return facts;
}

export const NO_TOOL_TEXT = 'No AI tool found on this laptop. Install Claude Code, the GitHub Copilot app, VS Code or Kiro, then check again.';

/**
 * onboarding(facts, ticks) -> { steps[], next, doneCount, total, complete, noTool }
 * steps: ONBOARDING_STEPS with status done|todo|skipped. `ticks` holds what only the person can confirm
 * ({ open, brainSkip }), saved in this browser. A skipped optional step counts as done. A session the coordinator
 * answered in the Workspace is seen by Cairn (`seen`): nothing to confirm there, and nothing to take back.
 * The steps adapt to the tools found: "Check this laptop" is never ticked while no AI tool is found
 * (the check ran, but there is nothing to install into), and the bodies name the tools that are here.
 */
export function onboarding(facts = {}, ticks = {}) {
  const tools = facts.tools || [];
  const noTool = !!facts.toolsKnown && tools.length === 0;
  const status = {
    check: facts.laptopOk && !noTool ? 'done' : 'todo',
    install: facts.installed && facts.upToDate !== false ? 'done' : 'todo',
    brain: facts.vaultFound ? 'done' : ticks.brainSkip ? 'skipped' : 'todo',
    open: facts.answered || ticks.open ? 'done' : 'todo',
    collect: facts.ledger ? 'done' : 'todo',
    replay: facts.replay ? 'done' : 'todo',
  };
  const names = listPhrase(tools.map((t) => t.name));
  const body = (s) => {
    if (noTool) {
      if (s.id === 'check') return NO_TOOL_TEXT;
      if (s.id === 'install') return 'Waits for an AI tool: once one is found, Cairn adds the coordinator and its specialists to it. You see every file first.';
    }
    if (!tools.length) return s.body;
    if (s.id === 'check') return `Found ${names} on this laptop. Reads only; nothing changes.`;
    if (s.id === 'install') return `Adds the coordinator and its specialists to ${names}. You see every file before anything is written, and a backup is kept.`;
    if (s.id === 'open' && tools.every((t) => t.agent)) return `${tools.map((t) => `${t.name}: new session, agent “${t.agent}”.`).join(' ')} Then ask it to “search my brain for” a topic you know.`;
    return s.body;
  };
  const steps = ONBOARDING_STEPS.map((s) => ({ ...s, status: status[s.id], ...(s.id === 'open' ? { seen: !!facts.answered } : {}), body: body(s), short: noTool && s.id === 'check' ? 'No AI tool found yet: install one, then check again.' : s.short }));
  const next = steps.findIndex((s) => s.status === 'todo');
  const doneCount = steps.filter((s) => s.status !== 'todo').length;
  return { steps, next, doneCount, total: steps.length, complete: doneCount === steps.length, noTool };
}

/* ---------- Top bar status chips ---------- */

/**
 * healthChips(health) -> { chips[], summary } for the top bar. Every chip says something true and actionable:
 * "Not installed" when no tool has the team, "Not run" when a check has no result yet, never an endless "Running".
 * summary is the one chip shown on narrow windows ("2 to check", "All good").
 */
export function healthChips(h = {}) {
  const issues = Array.isArray(h.issues) ? h.issues : null;
  const chips = [];
  // Something that blocks Cairn (an unreadable config) outranks "Not installed": it is what to fix first.
  if (h.installed === false && h.doctor !== 'error') {
    chips.push({ id: 'setup', tone: 'attention', icon: 'pack', label: 'Setup', value: 'Not installed', href: '#/setup', title: 'Cairn is not installed in your AI tools yet. Open Setup to install it.' });
  } else {
    const setup = h.doctor === null || h.doctor === undefined
      ? { tone: 'neutral', icon: 'clock', value: 'Not run', title: 'The setup check has not run yet. Open Setup to run it.' }
      : h.doctor === 'error' ? { tone: 'error', icon: 'cross', value: 'Blocked', title: 'Something blocks Cairn. Open Setup to see what.' }
        : issues && issues.length === 1 && issues[0] === 'vault' ? { tone: 'warn', icon: 'alert', value: 'Connect brain', title: 'No brain folder is connected. Open Setup to connect one.' }
          : issues && issues.length ? { tone: 'warn', icon: 'alert', value: `${fmtCount(issues.length)} to check`, title: 'cairn doctor found something to look at. Open Setup for the one-line fixes.' }
            : h.doctor === 'ok' || (issues && !issues.length) ? { tone: 'ok', icon: 'check', value: 'Healthy', title: 'cairn doctor finds nothing to fix' }
              : { tone: 'warn', icon: 'alert', value: 'To check', title: 'cairn doctor found something to look at. Open Setup for the one-line fixes.' };
    chips.push({ id: 'setup', label: 'Setup', href: '#/setup', ...setup });
    if (h.installed !== false) chips.push(h.drift === null || h.drift === undefined
      ? { id: 'install', tone: 'neutral', icon: 'clock', label: 'Files', value: 'Not run', href: '#/setup', title: 'Installed files have not been compared yet.' }
      : h.drift > 0 ? { id: 'install', tone: 'warn', icon: 'alert', label: 'Files', value: `${fmtCount(h.drift)} changed`, href: '#/setup', title: 'Installed files changed by hand since the install. Open Setup to repair them.' }
        : { id: 'install', tone: 'ok', icon: 'check', label: 'Files', value: 'Unchanged', href: '#/setup', title: 'Installed files match what Cairn wrote.' });
  }
  // Nothing installed: there are no agent files to judge, so never "Clean" (K1).
  chips.push(h.installed === false
    ? { id: 'checks', tone: 'neutral', icon: 'clock', label: 'Agent files', value: 'Not installed', href: '#/setup', title: 'No agent files yet: they are written when you install Cairn in a tool.' }
    : h.check === null || h.check === undefined
    ? { id: 'checks', tone: 'neutral', icon: 'clock', label: 'Agent files', value: 'Not run', href: '#/setup', title: 'cairn check (agent definitions and size budgets) has no result yet.' }
    : h.check === 'ok' ? { id: 'checks', tone: 'ok', icon: 'check', label: 'Agent files', value: 'Clean', href: '#/setup', title: 'cairn check: agent definitions and size budgets are clean.' }
      : { id: 'checks', tone: h.check === 'error' ? 'error' : 'warn', icon: 'alert', label: 'Agent files', value: h.check === 'error' ? 'Check failed' : 'Warnings', href: '#/setup', title: 'cairn check reports warnings about agent definitions or size budgets.' });
  const open = chips.filter((c) => c.tone !== 'ok' && c.tone !== 'neutral');
  const summary = h.installed === false ? { ...chips[0], id: 'summary' }
    : open.length ? { id: 'summary', tone: open.some((c) => c.tone === 'error') ? 'error' : 'warn', icon: 'alert', label: 'Status', value: `${fmtCount(open.length)} to check`, href: open[0].href, title: open.map((c) => `${c.label}: ${c.value}`).join('; ') }
      : { id: 'summary', tone: 'ok', icon: 'check', label: 'Status', value: 'All good', href: '#/setup', title: chips.map((c) => `${c.label}: ${c.value}`).join('; ') };
  return { chips, summary };
}
const fmtCount = (n) => String(n);

const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// The API gives the last 7 UTC days; the hub draws the current week Monday to Sunday and keeps only its days.
export function weekDays(trend = [], now = new Date()) {
  const byDay = new Map(trend.map((t) => [t.day, t.value]));
  const monday = new Date(now); monday.setHours(12, 0, 0, 0); monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  const today = ymd(now);
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(monday); d.setDate(monday.getDate() + i);
    const day = ymd(d);
    return { day, value: day <= today ? (byDay.has(day) ? byDay.get(day) : null) : null };
  });
}

export const unitLabel = (u) => unitWord(u);

// Server alert messages in the hub's words (the server keeps its CLI wording; the hub never shows "(s)" or jargon).
const ALERT_WORDS = [
  [/^(\d+) replay scenario(?:\(s\)|s)? failing$/, (_, n) => `${plural(Number(n), 'behaviour check')} failing`],
  [/^No replay results yet$/, () => 'The behaviour checks have not run yet'],
  [/^The usage ledger is (.+)$/, (_, age) => plainNote(`The usage records are ${age}`)],
  [/^cairn check reports (\d+) warning(?:\(s\)|s)?$/, (_, n) => `Agent files: ${plural(Number(n), 'warning')} from cairn check`],
  [/^(\d+) brain lint error(?:\(s\)|s)?$/, (_, n) => `${plural(Number(n), 'note check error')} in the brain`],
  [/^The audit has (\d+) warning(?:\(s\)|s)?$/, (_, n) => `The audit found ${plural(Number(n), 'warning')}`],
];
export function alertText(message) {
  const text = String(message ?? '');
  for (const [re, fn] of ALERT_WORDS) { const m = re.exec(text); if (m) return fn(...m); }
  return plainNote(text);
}

/** Normalize one alert: API {level, message, action:string|null} or richer mock fields. */
function alertModel(a, i) {
  const action = typeof a.action === 'string' ? { action: a.action, label: ACTION_LABEL[a.action] || a.action }
    : a.action && typeof a.action === 'object' ? a.action
      // A server alert that leads to a screen (route, routeId: "setup", "brain" opens Setup › Brain).
      : typeof a.route === 'string' && a.route ? { route: a.route, id: a.routeId || undefined, label: a.routeLabel || `Open ${a.route.charAt(0).toUpperCase()}${a.route.slice(1)}` } : null;
  return { id: a.id || `alert-${i}`, level: a.level || 'info', title: alertText(a.title || a.message), message: a.title ? plainNote(a.message) : null, action, source: a.source || null };
}

const LEVEL_ORDER = { attention: 0, error: 1, warn: 2, info: 3 };

/**
 * Name for the greeting: the settings override wins first (raw text from the input, not yet resolved
 * by the server, so it still gets its own trim and first-word split here; a whitespace-only override
 * falls through instead of reading "Good morning, null"). Otherwise the server-resolved `displayName`
 * is used as-is: core/hub/data.mjs resolveGreetingName already picks one first name (the vault display
 * name, else `git config user.name`, else the cleaned OS login id), so the client does not re-derive
 * it. `owner` (a raw login id) and "there" remain the fallback for an older server or missing data.
 */
// Built-in and service accounts are not people: greet without a name rather than "Welcome, root".
export const SYSTEM_ACCOUNTS = new Set(['root', 'admin', 'administrator', 'administrateur', 'user', 'users', 'guest', 'default', 'defaultuser0', 'owner', 'system', 'ubuntu', 'vagrant', 'runner', 'runneradmin', 'node', 'codespace', 'unknown']);
export function greetingName(d = {}) {
  const real = (v) => (typeof v === 'string' && v.trim() && v.trim().toLowerCase() !== 'unknown' ? v.trim() : null);
  const override = real(d.overriddenName);
  if (override) return override.split(/\s+/)[0];
  const name = real(d.displayName);
  if (name && !SYSTEM_ACCOUNTS.has(name.toLowerCase())) return name;
  // A raw login id ("asmith"): skip system accounts, and capitalise an all-lower-case login so it reads as a name.
  const login = real(d.owner);
  if (!login || SYSTEM_ACCOUNTS.has(login.toLowerCase())) return 'there';
  return login === login.toLowerCase() ? login.charAt(0).toUpperCase() + login.slice(1) : login;
}

/**
 * overviewModel(data, { install, now, ticks, displayNameOverride }) -> {
 *   owner, health, week{days, weekTotal, windowTotal, unit, exact, others[]}, sessions, g1, g2, replay,
 *   pending, alerts[], automations[], brain, topSessions[], sources, firstRun, steps[], journey }
 */
export function overviewModel(d, { install = null, now = new Date(), ticks = {}, displayNameOverride = null } = {}) {
  const week = (d.usage && d.usage.week) || { units: {}, trend: [], sessions: 0 };
  const unit = week.trendUnit || Object.keys(week.units || {})[0] || 'nano_aiu';
  const main = (week.units || {})[unit] || { total: null, exact: true };
  const days = weekDays(week.trend || [], now);
  const weekTotal = days.reduce((s, x) => s + (x.value || 0), 0);
  const others = Object.entries(week.units || {}).filter(([u]) => u !== unit).map(([u, v]) => ({ unit: u, label: unitLabel(u), total: v.total, exact: !!v.exact }));
  const gates = (d.quality && d.quality.gates) || {};
  // The API sends the cost goal change as a ratio (-0.628 = 62.8% fewer credits per session); the hub shows percent.
  const g1 = { status: (gates.g1 && (gates.g1.unclear ? 'unclear' : gates.g1.status || gates.g1.verdict)) || 'insufficient data', pct: gates.g1 && typeof gates.g1.pct === 'number' && Number.isFinite(gates.g1.pct) ? gates.g1.pct * 100 : null, target: G1_TARGET, coverage: gates.g1 && gates.g1.coverage };
  const g2 = { status: (gates.g2 && (gates.g2.unclear ? 'unclear' : gates.g2.status || gates.g2.verdict)) || 'insufficient data', before: gates.g2 && gates.g2.before, regressions: ((gates.g2 && gates.g2.regressions) || []).map((r) => (typeof r === 'string' ? { id: r, title: scenarioTitle(r) } : { id: r.id, title: scenarioTitle(r.id, r.title) })) };
  const replay = (d.quality && d.quality.replay) || null;
  // The quality tile says why, not only "Not met": "97.5% · 2 checks got worse".
  g2.reason = g2.status === 'not met'
    ? (g2.regressions.length ? `${plural(g2.regressions.length, 'check')} got worse` : replay && replay.fail ? `${plural(replay.fail, 'check')} failing` : 'Worse than before Cairn')
    : g2.status === 'unclear' ? 'No clear change' : g2.status === 'met' ? 'As good as before, or better' : replay ? 'Compare before and after to judge' : 'Not run yet';
  const pending = (d.proposals && d.proposals.pending) || 0;

  let alerts = (d.alerts || []).map(alertModel);
  // Waiting proposals are the one thing that needs a person: raise them as "needs you" with a route.
  alerts = alerts.filter((a) => !/proposal/i.test(a.title || ''));
  if (pending) alerts.unshift({ id: 'proposals-waiting', level: 'attention', title: `${pending === 1 ? '1 improvement waits' : `${pending} improvements wait`} for your decision`, message: 'Each one shows its evidence and exactly what it would change.', action: { route: 'improvements', label: 'Review' } });
  alerts.sort((a, b) => (LEVEL_ORDER[a.level] ?? 9) - (LEVEL_ORDER[b.level] ?? 9));

  // `health.doctor` is a status string, an older { status, summary } object, or null when the setup check failed.
  const health = d.health?.doctor && typeof d.health.doctor === 'object'
    ? { doctor: d.health.doctor.status, drift: d.health.drift?.count ?? 0, check: d.health.check?.status ?? null, summary: d.health.doctor.summary, installed: d.health.installed ?? null, issues: d.health.issues ?? null }
    : { doctor: d.health?.doctor ?? null, drift: d.health?.drift ?? 0, check: d.health?.check ?? null, summary: null, installed: d.health?.installed ?? null, issues: d.health?.issues ?? null };

  const harnesses = install ? install.harnesses || [] : [];
  const sources = d.sources || {};
  // The AI tools really on this laptop and the one Cairn leads with (GET /api/overview `tools`).
  const t = d.tools && Array.isArray(d.tools.present) ? d.tools : null;
  const toolFacts = t
    ? { known: true, present: leadSort(t.present, t.lead), lead: t.lead || null, names: t.names || {}, configured: t.configured || [] }
    : { known: false, present: [], lead: null, names: {}, configured: [] };
  const credits = creditSources(toolFacts, week.tools || {});
  const facts = onboardingFacts({ overview: d, install });
  const journey = onboarding(facts, ticks);
  const installed = facts.installed;
  // First run: the team is not installed yet, or nothing was measured yet. Unknown (older server) waits for /api/install.
  const firstRun = d.onboarding ? d.onboarding.complete === false
    : installed === null ? false : (!installed || (!sources.ledger && !replay)) && !journey.complete;

  return {
    owner: greetingName({ ...d, overriddenName: displayNameOverride }),
    version: d.version,
    health,
    week: { days, weekTotal, windowTotal: main.total, unit, unitLabel: unitLabel(unit), exact: !!main.exact, others },
    sessions: week.sessions ?? 0,
    toolFacts, credits, usageTools: usageToolsPhrase(toolFacts),
    g1, g2, replay, pending, alerts,
    automations: d.automations || [],
    brain: d.brain || { notes: 0, recent: [], lint: { errors: 0, warnings: 0 } },
    topSessions: ((d.usage && d.usage.topSessions) || []).map((s) => ({
      id: s.session || s.id, harness: s.harness, start: s.start || s.started, agent: s.agent, dispatches: s.dispatches,
      unit: s.unit || 'nano_aiu', cost: s.cost ?? s.nano_aiu, exact: s.exact ?? s.precision === 'exact',
    })),
    sources,
    harnesses,
    firstRun,
    journey,
    foundTools: facts.tools,
    steps: journey.steps,
  };
}

// Scenario id -> its one display name (catalog, then the API title, else the id itself; never words made from the id).
export const scenarioName = (id, titles = {}) => scenarioTitle(id, titles[id]);

/**
 * Title for a proposal: the coach title if any, else from its finding. A behaviour-check proposal uses the
 * scenario title the server sends (p.scenario.title), the same name the Quality screen shows.
 */
/**
 * The Improvements empty state, from the answer of GET /api/audit: an audit that exists but cannot be read is
 * not "your first audit" (it says so and offers to run it again to replace the file).
 */
export function improvementsEmpty(auditError = null) {
  if (auditError && auditError.code === 'audit_unreadable') {
    return { unreadable: true, title: 'The last audit file is unreadable', body: 'An audit ran, but its file cannot be read (it may have been cut short). Run the audit again to replace it; the coach drafts its changes from the new one.', action: 'Run the audit again' };
  }
  return { unreadable: false, title: 'This fills after your first audit', body: 'The audit lists here what could work better; you then ask the coach to draft a small change to your personal pack, and accept or reject it. An audit reads your sessions on this laptop and costs no credits.', action: 'Run audit' };
}

/** An improvement link whose proposal is gone (404): show "no longer exists", never a Retry that cannot work. */
export const proposalGone = (error) => !!error && (error.status === 404 || error.code === 'not_found');

export function proposalTitle(p, titles = {}) {
  if (p.title) return p.title;
  const f = p.evidence || {};
  if (f.check === 'replay') {
    const id = (p.scenario && p.scenario.id) || (f.evidence && f.evidence.scenario) || f.subject;
    return `${KIND_LABEL[p.kind] || p.kind} for “${scenarioTitle(id, (p.scenario && p.scenario.title) || titles[id])}”`;
  }
  return `${KIND_LABEL[p.kind] || p.kind}: ${explainFinding(f).title}`;
}

// How each kind of change is undone (the preview dialog shows it under the diff).
export const UNDO = {
  proposal: 'You can revert this later from Improvements. Revert removes exactly what was written.',
  backup: 'Cairn backs up every file it changes. To undo, run cairn rollback in a terminal: it restores the last backup.',
};

const OP = { 'append-block': 'append', append: 'append', create: 'create', write: 'create', 'remove-block': 'remove-block', remove: 'delete', delete: 'delete', modify: 'modify', update: 'modify', restore: 'restore' };

/**
 * previewModel(actionName, data, context) -> { summary, changes[], command, reversible, undo, followUp, blocked, job }
 * undo: how this change is reversed, in words that depend on the action (null when it is not reversible):
 * an accepted proposal is reverted from Improvements; an install or a pack change restores the backup.
 * Accepts the API shapes: proposal plan, job preview {command, writes}, install dry run {result.changed}, pack plan {install.changed}.
 * context.content: proposal text to show as the lines of the change.
 */
/** How to clear what stops a brain push, from the kinds of problem found (privacy-red, secret, risky-file). */
function pushFix(problems) {
  const kinds = new Set(problems.map((x) => x.rule));
  const out = [];
  if (kinds.has('privacy-red')) out.push('for a private (red) note: keep it on this computer (button below), make the repository private, or encrypt the brain');
  if (kinds.has('privacy-red-committed')) out.push('for a private note already committed: make the repository private, or undo that commit in a terminal (git reset HEAD~1)');
  if (kinds.has('secret')) out.push('for a secret: remove it from the note (keep it in your password manager)');
  if (kinds.has('risky-file')) out.push('for a key or .env file: move it out of the brain or list it in .gitignore');
  return out.length ? `To push, ${out.join('; ')}. Then open this again.` : null;
}

export function previewModel(name, data = {}, context = {}) {
  if (name === 'repair-file' && data.plan) return repairPreview(data);
  const contentLines = (context.content ? String(context.content).split('\n') : []);
  if (name === 'config-vault' && data.plan && data.plan.mode === 'clone') {
    const p = data.plan;
    const where = String(p.path).replace(/\\/g, '/');
    const lines = [
      ...(p.before ? [{ type: 'del', text: `"vault": ${JSON.stringify(p.before)}` }] : []),
      { type: 'add', text: `"vault": ${JSON.stringify(p.after)}` },
    ];
    return {
      summary: p.reuse
        ? `${p.repo.path} is already cloned in ${where}: Cairn connects it as your brain and brings it up to date.`
        : `Clones ${p.repo.path}${p.ref || p.defaultBranch ? ` (${p.ref || p.defaultBranch})` : ''} into ${where} and connects it as your brain.${p.keepPulled ? ' Cairn keeps it pulled; it pushes only when you ask.' : ''}`,
      changes: [
        ...(p.reuse ? [] : [{ path: where, op: 'create', lines: [{ type: 'add', text: `git clone ${p.repo.url}` }] }]),
        { path: String(p.configFile).replace(/\\/g, '/'), op: p.before ? 'modify' : 'append', lines },
        ...(p.keepPulled ? [{ path: '~/.cairn/hub/maintenance.json', op: 'modify', lines: [{ type: 'add', text: '"brains-pull": { "enabled": true }' }] }] : []),
      ],
      command: data.command || null, reversible: true,
      undo: p.before ? `To go back, connect ${p.before} again. The clone stays in ${where}: delete it yourself if you no longer need it.` : `To disconnect, run cairn config set vault null. The clone stays in ${where}.`,
      followUp: { note: 'Cairn reads the new brain at once; no restart needed. Agents pick it up in their next session.' },
      notes: (p.notes || []).map(plainNote), blocked: null, job: false,
    };
  }
  if (name === 'config-vault' && data.plan && data.plan.mode === 'create') {
    const p = data.plan;
    const where = String(p.path).replace(/\\/g, '/');
    const t = p.template || {};
    return {
      summary: `Makes a new brain in ${where} from the “${t.title || t.id}” template (${plural(t.files || 0, 'file')}), gives it a history (a git repository), and connects it as your ${p.before ? 'main vault' : 'brain'}. Nothing leaves this computer.`,
      changes: [
        { path: where, op: 'create', lines: (t.zones || []).slice(0, 16).map((folder) => ({ type: 'add', text: `${folder}/` })) },
        { path: String(p.configFile).replace(/\\/g, '/'), op: p.before ? 'modify' : 'append', lines: [
          ...(p.before ? [{ type: 'del', text: `"vault": ${JSON.stringify(p.before)}` }] : []),
          { type: 'add', text: `"vault": ${JSON.stringify(p.after)}` },
        ] },
      ],
      command: data.command || null, reversible: true,
      undo: `To disconnect, ${p.before ? `connect ${p.before} again` : 'run cairn config set vault null'}. The new folder stays in ${where}: delete it yourself if you do not want it.`,
      followUp: { note: 'Cairn reads the new brain at once. Next, the guide shows how to back it up.' },
      notes: (p.notes || []).map(plainNote), blocked: null, job: false,
    };
  }
  if (name === 'brain-remote' && data.plan) {
    const p = data.plan;
    const where = String(p.path || '').replace(/\\/g, '/');
    const label = p.repo ? (p.repo.host === 'github.com' ? p.repo.path : p.repo.url) : 'the repository';
    return {
      summary: p.unchanged ? `${label} is already where this brain is backed up. Nothing would change.`
        : p.create ? `Makes a private, empty repository ${label} in your GitHub account, then records it as the place ${p.id === 'own' ? 'your brain' : p.id} is backed up to${p.init ? ' (after starting a history in its folder)' : ''}. Nothing of your notes is sent yet: the first backup is the next step.`
        : `Records ${label} as the place ${p.id === 'own' ? 'your brain' : p.id} is backed up to${p.init ? ', after starting a history in its folder (git init)' : ''}. Nothing is sent yet: the first backup is the next step.`,
      changes: p.unchanged ? [] : [{ path: `${where}/.git/config`, op: p.init ? 'create' : 'modify', lines: [{ type: 'add', text: `[remote "origin"] url = ${p.repo.url}` }] }],
      command: data.command || null, reversible: true,
      undo: p.unchanged ? null : p.create ? `To take it back, delete the repository on GitHub (its Settings, at the bottom) and run git -C "${where}" remote remove origin in a terminal. No note is touched either way.` : `To take it back, run git -C "${where}" remote remove origin in a terminal. No note is touched either way.`,
      followUp: null, notes: (data.notes || p.notes || []).map(plainNote), blocked: null, job: false,
    };
  }
  if (name === 'config-vault' && data.plan) {
    const p = data.plan;
    const kind = { cairn: 'a Cairn brain', obsidian: 'an Obsidian vault', empty: 'an empty folder' }[p.kind] || 'a folder';
    const lines = [
      ...(p.before ? [{ type: 'del', text: `"vault": ${JSON.stringify(p.before)}` }] : []),
      { type: 'add', text: `"vault": ${JSON.stringify(p.after)}` },
    ];
    return {
      summary: p.unchanged ? `This brain is already connected (${kind}). Nothing would change.`
        : `Connects ${kind} as your ${p.before ? 'main vault' : 'brain'}. ${p.carry && p.carry.brains && p.carry.brains.length ? 'The vault line of your Cairn config changes and the list of your other brains moves into it (_brain/brains.json); no note is touched.' : 'Only the vault line of your Cairn config changes; the folder itself is not touched.'}`,
      changes: [
        { path: String(p.configFile).replace(/\\/g, '/'), op: p.before ? 'modify' : 'append', lines },
        ...(p.carry && p.carry.brains && p.carry.brains.length ? [{ path: `${String(p.path).replace(/\\/g, '/')}/_brain/brains.json`, op: 'modify', lines: p.carry.brains.map((id) => ({ type: 'add', text: id })) }] : []),
      ],
      command: data.command || null, reversible: true,
      undo: p.before ? `To go back, connect ${p.before} again the same way.` : 'To disconnect, run cairn config set vault null in a terminal.',
      followUp: { note: 'Cairn reads the new brain at once; no restart needed. Agents pick it up in their next session.' },
      notes: (p.notes || []).map(plainNote), blocked: null, job: false,
    };
  }
  if (name === 'brains-folder' && data.plan) {
    const p = data.plan;
    const of = (state) => (p.found || []).filter((item) => item.state === state);
    const names = (items) => items.map((item) => item.name).join(', ');
    const parts = [
      p.main ? `${p.main} becomes your main brain.` : '',
      of('new').length ? `Connects ${plural(of('new').length, 'brain')}: ${names(of('new'))}.` : '',
      of('moved').length ? `Finds again ${names(of('moved'))}, listed at an old path.` : '',
      of('connected').length ? `Already connected: ${names(of('connected'))}.` : '',
    ].filter(Boolean);
    const config = [
      ...(p.main ? [{ type: 'add', text: `"vault": ${JSON.stringify(p.root)}` }] : []),
      ...(p.saveFolder || p.main ? [{ type: 'add', text: `"brainsFolder": { "path": ${JSON.stringify(p.path)} }` }] : []),
    ];
    const listed = [
      ...of('new').map((item) => ({ type: 'add', text: `${item.id}: ${item.path}` })),
      ...of('moved').flatMap((item) => [{ type: 'del', text: `${item.id}: ${item.from}` }, { type: 'add', text: `${item.id}: ${item.path}` }]),
    ];
    const slash = (path) => String(path).replace(/\\/g, '/');
    return {
      summary: p.unchanged ? 'Every brain of this folder is already connected. Nothing would change.' : parts.join(' ') || 'Saves this folder; no brain to connect now.',
      changes: [
        ...(config.length ? [{ path: slash(p.configFile), op: 'modify', lines: config }] : []),
        ...(listed.length ? [{ path: slash(p.registryFile), op: 'modify', lines: listed }] : []),
      ],
      command: data.command || null, reversible: true,
      undo: 'Remove a brain from its own page at any time. To stop looking in this folder, run cairn brain brains folder --forget.',
      followUp: { note: 'Cairn reads the brains at once; no restart needed. Agents pick them up in their next session.' },
      notes: (p.notes || []).map(plainNote), blocked: null, job: false,
    };
  }
  if (name === 'brain-remove' && data.plan) {
    const p = data.plan;
    return {
      summary: `Removes ${p.id} from your brains. Its folder${p.path ? ` (${String(p.path).replace(/\\/g, '/')})` : ''} and its notes stay where they are.${p.active ? ' The Brain screen goes back to your main vault.' : ''}`,
      changes: (data.writes || []).map((w) => ({ path: String(w).replace(/\\/g, '/'), op: 'modify', lines: [] })),
      command: data.command || null, reversible: true, undo: 'To get it back, add the same folder again with “Add a brain…”.',
      followUp: null, notes: [], blocked: null, job: false,
    };
  }
  if (name === 'brain-settings' && data.plan) {
    const p = data.plan;
    const NAME = { scope: 'What it holds', topics: 'Topics', vocabulary: 'Words that point to it', languages: 'Languages', policy: 'Opening policy', privacyCeiling: 'Privacy ceiling', encryption: 'Encryption', privateNotes: 'Private notes on push', collaboration: 'Who writes in it', sharesHere: 'Shares by itself from this computer', access: 'Access', kind: 'Kind' };
    const show = (v) => (Array.isArray(v) ? (v.length ? v.join(', ') : '(empty)') : v === null || v === undefined || v === '' ? '(empty)' : v === true ? 'yes' : v === false ? 'no' : String(v));
    const lines = (p.diff || []).flatMap((d) => [{ type: 'del', text: `${NAME[d.field] || d.field}: ${show(d.before)}` }, { type: 'add', text: `${NAME[d.field] || d.field}: ${show(d.after)}` }]);
    return {
      summary: p.unchanged ? 'Nothing would change.' : `Changes ${(p.diff || []).length === 1 ? '1 setting' : `${(p.diff || []).length} settings`} of ${p.own ? 'your main vault' : p.id}. Notes are not touched.`,
      changes: (data.writes || []).map((w, i) => ({ path: String(w).replace(/\\/g, '/'), op: 'modify', lines: i === 0 ? lines : [] })),
      command: data.command || null, reversible: true, undo: 'Change it back the same way at any time.',
      followUp: null, notes: (data.notes || p.notes || []).map(plainNote), blocked: null, job: false,
    };
  }
  if (name === 'brain-sync' && data.plan) {
    const p = data.plan;
    const st = p.state || {};
    const where = String(p.path || '').replace(/\\/g, '/');
    if (p.op === 'fetch') {
      return { summary: 'Asks the remote what it has. No file of the brain changes.', changes: [], command: data.command || null, reversible: true, undo: null, followUp: null, notes: [], blocked: null, job: false };
    }
    if (p.op === 'pull') {
      return {
        summary: p.blocked ? `${p.id === 'own' ? 'Your main vault' : p.id} cannot be updated now.` : `Brings the commits from ${st.upstream || 'the remote'} into ${where}. If both sides changed, they are merged note by note: your notes are never overwritten.`,
        changes: [], command: data.command || null, reversible: false, undo: null, followUp: null,
        notes: (data.notes || p.notes || []).map(plainNote), blocked: p.blocked || null, job: false,
      };
    }
    const files = p.files || [];
    const commits = p.commits || [];
    const OPW = { add: 'create', modify: 'modify', delete: 'delete', rename: 'modify', conflict: 'modify' };
    const changes = [
      ...files.slice(0, 40).map((f) => ({ path: f.from ? `${f.from} → ${f.path}` : f.path, op: OPW[f.op] || 'modify', lines: [] })),
      ...(commits.length ? [{ path: `Commits not pushed yet (${commits.length})`, op: 'modify', lines: commits.slice(0, 12).map((c) => ({ type: 'add', text: `${c.id} ${c.subject}` })) }] : []),
    ];
    const problems = (p.problems || []).map((x) => x.message);
    return {
      summary: p.blocked
        ? `${p.id === 'own' ? 'Your main vault' : p.id} cannot be saved now: nothing was committed or pushed.`
        : `Saves ${files.length ? `${files.length === 1 ? '1 changed file' : `${files.length} changed files`} in one commit (“${p.message}”)` : 'nothing new locally'}${commits.length ? ` and ${commits.length === 1 ? '1 earlier commit' : `${commits.length} earlier commits`}` : ''}, then pushes to ${p.target || st.remoteName || 'the remote'}${st.remote ? ` (${st.remote})` : ''}. Checked first: ${p.checked === 1 ? '1 file' : `${p.checked || 0} files`} for secrets, key files and privacy-red notes.${p.privateNotes && p.privateNotes.keptLocal && p.privateNotes.keptLocal.length ? ` ${p.privateNotes.keptLocal.length === 1 ? '1 private note stays' : `${p.privateNotes.keptLocal.length} private notes stay`} on this computer.` : ''}`,
      changes, more: files.length > 40 ? files.length - 40 : 0,
      command: data.command || null, reversible: false,
      undo: 'A push cannot be taken back from here: once on the remote, the notes are there. Their history stays in git.',
      followUp: null,
      notes: (data.notes || p.notes || []).map(plainNote),
      // Files that stop the push are listed in the alert itself, with how to clear them, not lost among the notes.
      blocked: p.blocked ? (problems.length ? `${problems.length === 1 ? '1 file' : `${problems.length} files`} must not leave this computer as they are` : p.blocked) : null,
      blockedList: problems,
      blockedFix: pushFix(p.problems || []),
      retryWith: [
        ...(p.privateNotes && p.privateNotes.canKeepLocal ? [{ label: `Push the rest, keep the ${p.privateNotes.count === 1 ? 'private note' : 'private notes'} here`, params: { keepPrivateLocal: true } }] : []),
        ...(p.privateNotes && p.privateNotes.canTrustEncryption ? [{ label: `It is encrypted with ${p.privateNotes.encryption.label === 'other' ? 'another tool' : p.privateNotes.encryption.label}, I am sure: send ${p.privateNotes.count === 1 ? 'it' : 'them'}`, params: { trustEncryption: true } }] : []),
      ],
      job: false,
    };
  }
  if (name === 'brain-adaptation' && data.plan) {
    const p = data.plan;
    const moved = (p.read || []).filter((r) => r.before !== r.after).map((r) => `${READ_ROLES[r.role]}: found on ${r.before}% of the pages, then on ${r.after}%.`);
    return {
      summary: p.unchanged ? 'Nothing would change.' : `Changes which fields Cairn reads in ${p.id}. Its pages are not touched.`,
      changes: (data.writes || []).map((w) => ({ path: String(w).replace(/\\/g, '/'), op: 'modify',
        lines: (p.diff || []).flatMap((d) => [{ type: 'del', text: `${READ_ROLES[d.role]}: ${d.before || 'the usual fields'}` }, { type: 'add', text: `${READ_ROLES[d.role]}: ${d.after || 'the usual fields'}` }]) })),
      command: data.command || null, reversible: true, undo: 'Choose “Let Cairn choose” again at any time.',
      followUp: null, notes: [...moved, ...(p.limits || []), ...(data.notes || [])].map(plainNote), blocked: null, job: false,
    };
  }
  if (name === 'brain-adopt' && data.plan) {
    const p = data.plan;
    return {
      summary: `${p.id} becomes a Cairn brain where it is: two small files are written into its _brain folder. ${p.counts ? `Its ${p.counts.notes === 1 ? 'note stays' : `${p.counts.notes} notes stay`} exactly as ${p.counts.notes === 1 ? 'it is' : 'they are'}.` : ''}`,
      changes: (data.writes || []).map((w) => ({ path: String(w).replace(/\\/g, '/'), op: /brains\.json/.test(String(w)) ? 'modify' : 'create', lines: [] })),
      command: data.command || null, reversible: true, undo: 'Delete its _brain folder to make it foreign again; no note was touched.',
      followUp: null, notes: (data.notes || p.notes || []).map(plainNote), blocked: null, job: false,
    };
  }
  if (name === 'brain-note-checked' && data.plan) {
    const p = data.plan;
    return {
      summary: `Records that “${p.title}” was read again today and is still true. Its text does not change.`,
      changes: [{ path: p.path, op: 'modify', lines: [{ type: 'add', text: String(p.set || '').replace('=', ': ') }] }],
      command: data.command || null, reversible: true, undo: 'Change the date in the note, or go back in its git history.',
      followUp: null, notes: [], blocked: null, job: false,
    };
  }
  if (name === 'brain-relink' && data.plan) {
    const p = data.plan;
    return {
      summary: `Cairn reads ${p.id} from ${p.to} from now on${p.from ? ` (it was ${p.from})` : ''}. No note is changed or moved.`,
      changes: (data.writes || []).map((w) => ({ path: String(w).replace(/\\/g, '/'), op: 'modify', lines: [] })),
      command: data.command || null, reversible: true, undo: 'Link it back the same way, or remove it from your brains: its folder stays.',
      followUp: null, notes: (data.notes || p.notes || []).map(plainNote), blocked: null, job: false,
    };
  }
  if (name === 'brain-use' && data.plan) {
    const id = data.plan.activeBrain;
    return {
      summary: id ? `The Brain screen reads ${id}: its notes, its search and its health. Your main vault is not changed.` : 'The Brain screen reads your main vault again.',
      changes: (data.writes || []).map((w) => ({ path: String(w).replace(/\\/g, '/'), op: 'modify', lines: [] })),
      command: data.command || null, reversible: true, undo: 'Read another brain, or your main vault, from the same list at any time.',
      followUp: null, notes: [], blocked: null, job: false,
    };
  }
  if (data.plan && name.startsWith('proposal-')) {
    const p = data.plan;
    const root = String(p.root || '~/.cairn/packs/personal').replace(/\\/g, '/');
    const verb = name.replace('proposal-', '');
    const changes = (p.files || []).map((f) => ({
      path: `${root}/${String(f.file).replace(/\\/g, '/')}`,
      op: OP[f.operation] || (verb === 'revert' ? 'delete' : 'modify'),
      lines: contentLines.map((text) => ({ type: verb === 'revert' ? 'del' : 'add', text })),
    }));
    return {
      summary: { accept: `Writes ${changes.length === 1 ? '1 file' : `${changes.length} files`} in your personal pack.`, reject: 'Marks the proposal as rejected. Nothing is written.', revert: 'Removes exactly what accepting wrote. Other content stays byte for byte.' }[verb] || 'Changes this proposal.',
      changes, command: `cairn propose ${verb} ${p.id}`, reversible: verb === 'accept', undo: verb === 'accept' ? UNDO.proposal : null,
      // Accepting writes the personal pack; the tools see it after an apply (its own preview).
      followUp: p.followUp && verb !== 'reject' ? { note: verb === 'accept' ? 'Accept writes the change to your personal pack. Accept and install also updates your AI tools, after a preview.' : 'Revert takes the change out of your personal pack. Revert and install also updates your AI tools, after a preview.', action: 'install', label: verb === 'accept' ? 'Accept and install in my tools…' : 'Revert and install in my tools…' } : null,
      blocked: p.blocked || null, job: false,
    };
  }
  if (data.plan && name === 'update-apply') {
    const p = data.plan;
    const n = p.behind || 0;
    const commits = (p.incoming || []).map((c) => `${c.id} ${c.subject}`);
    return {
      summary: p.blocked ? 'Cairn cannot be updated now.' : `Fast-forwards your Cairn clone ${p.current ? `from ${p.current} ` : ''}to ${p.upstream || 'its upstream'}${p.available ? ` (${p.available})` : ''}: ${n === 1 ? '1 new commit' : `${n} new commits`}. Then reinstalls Cairn in your tools, with a backup.`,
      // The commits the fast-forward brings, as the one change to the clone; the reinstall is previewed by Apply to my tools.
      changes: p.blocked || !commits.length ? [] : [{ path: `Cairn clone: ${p.branch || 'branch'} → ${p.upstream || 'upstream'}`, op: 'modify', lines: commits.slice(0, 12).map((text) => ({ type: 'add', text })) }],
      more: 0, command: data.command || 'cairn update --apply', reversible: false,
      undo: 'The install keeps a backup: cairn rollback restores your tools. The clone itself can go back with git reset in a terminal.',
      followUp: { note: 'Afterwards Cairn restarts on the new version by itself when it runs in the background; if you started it with cairn hub in a terminal, restart Cairn (Ctrl+C, then cairn hub again).' },
      notes: commits.length > 12 ? [`and ${commits.length - 12} more commits`] : [],
      blocked: p.blocked || null, job: false,
    };
  }
  if (data.plan && name === 'team-model') {
    const p = data.plan;
    const changed = (p.install && p.install.changed) || [];
    const parts = [
      p.tierChanges ? plural(p.tierChanges, 'agent tier') : null,
      p.mappingChanges ? plural(p.mappingChanges, 'tier mapping') : null,
      p.availableChanges ? plural(p.availableChanges, 'list of offered models', 'lists of offered models') : null,
      p.agentModelChanges ? plural(p.agentModelChanges, 'agent model') : null,
      p.tierSetChanged ? 'the tier set' : null,
    ].filter(Boolean);
    return {
      summary: parts.length
        ? `Changes ${parts.join(', ')}, then re-renders ${plural(changed.length, 'file')} for your tools. A backup is kept.`
        : 'No tier or model actually changes.',
      changes: changed.slice(0, 40).map((c) => ({ path: String(c.path).replace(/\\/g, '/'), op: OP[c.action] || 'modify', lines: [] })),
      more: Math.max(0, changed.length - 40), command: 'cairn team model apply', reversible: true,
      undo: UNDO.backup, followUp: null, blocked: null, job: false,
    };
  }
  if (data.plan && name === 'pack-modules') {
    // Optional modules of a pack, one by one or with a profile (config packChoices.<pack>.modules).
    const p = data.plan;
    const changed = (p.install && p.install.changed) || [];
    const turned = (on) => (p.changed || []).filter((id) => p.modules[id] === on);
    const what = [turned(true).length ? `turns on ${turned(true).join(', ')}` : null, turned(false).length ? `turns off ${turned(false).join(', ')}` : null].filter(Boolean).join(' and ');
    return {
      summary: p.unchanged ? 'It is already that way. Nothing changes.'
        : !what ? 'The same parts stay on; Cairn keeps your choice when the pack is updated.'
          : p.enabledPack ? `In the ${p.pack} pack, this ${what}, then applies the install: ${plural(changed.length, 'file')} change. A backup is kept.`
            : `In the ${p.pack} pack, this ${what}. The pack is off, so your tools change only when you turn it on.`,
      changes: [
        ...(p.unchanged ? [] : [{ path: '~/.cairn/config.json', op: 'modify', lines: p.profile === 'default' ? [{ type: 'del', text: `"packChoices": { "${p.pack}": { "modules": … } }` }]
          : [{ type: 'add', text: `"packChoices": { "${p.pack}": { "modules": ${JSON.stringify(p.profile ? p.modules : { [p.module]: p.enabled })} } }` }] }]),
        ...changed.slice(0, 40).map((c) => ({ path: String(c.path).replace(/\\/g, '/'), op: OP[c.action] || 'modify', lines: [] })),
      ],
      more: Math.max(0, changed.length - 40), command: data.command, reversible: true,
      undo: `Choose the parts again the same way. ${UNDO.backup}`, followUp: null,
      // What can act on its own is named, not left among the changed files.
      notes: [
        ...((p.brings && p.brings.mcp) || []).map((s) => `Brings the MCP server ${s.name}, which ${s.url ? `connects to ${s.url}` : `runs: ${s.runs}`}.${s.managed ? ' Cairn writes it into your tools.' : ' You set it up yourself.'}`),
        ...((p.brings && p.brings.recipes) || []).map((r) => `Brings the recipe ${r}, which Cairn runs itself when an agent asks.`),
      ], blocked: null, job: false,
    };
  }
  if (data.plan && name === 'pack-agent') {
    // One agent of a pack on or off (config packChoices): the rest of the pack stays as it is.
    const p = data.plan;
    const changed = (p.install && p.install.changed) || [];
    const what = `${p.enabled ? 'Turns on' : 'Turns off'} ${p.agent} in the ${p.pack} pack`;
    return {
      summary: p.unchanged ? `${p.agent} is already ${p.enabled ? 'on' : 'off'}. Nothing changes.`
        : p.enabledPack ? `${what}, then applies the install: ${plural(changed.length, 'file')} change. A backup is kept.`
          : `${what}. The pack is off, so your tools change only when you turn it on.`,
      changes: [
        { path: '~/.cairn/config.json', op: 'modify', lines: [{ type: p.enabled ? 'del' : 'add', text: `"packChoices": { "${p.pack}": { "agentsOff": [ "${p.agent}" ] } }` }] },
        ...changed.slice(0, 40).map((c) => ({ path: String(c.path).replace(/\\/g, '/'), op: OP[c.action] || 'modify', lines: [] })),
      ],
      more: Math.max(0, changed.length - 40), command: data.command || `cairn pack agent ${p.pack} ${p.agent} ${p.enabled ? 'on' : 'off'}`, reversible: true,
      undo: `Turn ${p.agent} ${p.enabled ? 'off' : 'on'} again the same way. ${UNDO.backup}`, followUp: null,
      // A mode that only names the agent keeps working: say what happens in its place before the person confirms.
      notes: p.named && p.named.length ? [`${p.named.length > 1 ? 'Modes' : 'Mode'} ${p.named.join(', ')} ${p.named.length > 1 ? 'mention' : 'mentions'} ${p.agent}. Without it, the coordinator does a small step itself, or tells you the agent is off.`] : [], blocked: null, job: false,
    };
  }
  if (data.plan && data.plan.pack) {
    const p = data.plan;
    const changed = (p.install && p.install.changed) || [];
    return {
      summary: `${p.enabled ? 'Turns on' : 'Turns off'} the ${p.pack} pack (packs: ${(p.packs || []).join(', ')}) and applies the install: ${plural(changed.length, 'file')} change. A backup is kept.`,
      changes: changed.slice(0, 40).map((c) => ({ path: String(c.path).replace(/\\/g, '/'), op: OP[c.action] || 'modify', lines: [] })),
      more: Math.max(0, changed.length - 40), command: `cairn pack ${p.enabled ? 'enable' : 'disable'} ${p.pack}`, reversible: true,
      undo: `${UNDO.backup} Or turn the pack ${p.enabled ? 'off' : 'on'} again the same way.`, followUp: null, blocked: null, job: false,
    };
  }
  if (data.result && data.result.dryRun) {
    const changed = data.result.changed || [];
    return {
      summary: changed.length ? `Writes ${plural(changed.length, 'file')} for your tools. Changed files are backed up first.` : 'Everything is already installed and up to date. Nothing would change.',
      changes: changed.slice(0, 40).map((c) => ({ path: String(c.path || c).replace(/\\/g, '/'), op: OP[c.action] || 'modify', lines: [] })),
      more: Math.max(0, changed.length - 40), command: 'cairn install --apply', reversible: changed.length > 0, undo: changed.length > 0 ? UNDO.backup : null, followUp: null, blocked: null, job: false,
    };
  }
  if (name === 'schedule-set' || name === 'schedule-delete') {
    const changes = (data.writes || []).map((w) => ({ path: String(w).replace(/\\/g, '/'), op: 'modify', lines: [] }));
    const base = { changes, command: null, followUp: null, notes: [], blocked: null, job: false };
    return name === 'schedule-delete'
      ? { ...base, summary: 'Deletes this task and the list of its runs. The sessions it had in the Workspace stay there.', reversible: false, undo: null }
      : { ...base, summary: data.scriptChanged ? 'The script is not the one you approved: its content changed. Read it first. Turning the task on accepts it as it is now.' : 'The script is the one you approved. It runs again at its next time.', reversible: true, undo: 'Turn the task off again at any time.' };
  }
  const writes = data.writes || [];
  return {
    summary: writes.length ? `Runs ${data.command || name}. It writes only the ${writes.length === 1 ? 'file' : 'files'} listed below.` : `Runs ${data.command || name}. Nothing is written.`,
    changes: writes.map((w) => ({ path: String(w).replace(/\\/g, '/'), op: 'modify', lines: [] })),
    command: data.command || null, reversible: false, undo: null, followUp: data.job ? { note: 'Runs in the background; you can keep using Cairn.' } : null, blocked: null, job: !!data.job,
  };
}

// What a merge of two people's work leaves to look at, or that there is nothing to do.
function mergeText(merge) {
  if (!merge) return '';
  const names = (list) => `${list.slice(0, 3).join(', ')}${list.length > 3 ? ` and ${list.length - 3} more` : ''}`;
  if (merge.conflicts.length) return `The same passage was changed on both sides in ${names(merge.conflicts.map((c) => c.path))}: both versions are in the note, under Conflict. Keep the right one.`;
  if (merge.copies.length) return `Kept as two files: ${names(merge.copies.map((c) => c.copy))}.`;
  if (merge.clashes.length) return `A setting had two values in ${names(merge.clashes.map((c) => c.path))}: the shared one is kept.`;
  return `Merged with the team’s changes, nothing to settle.`;
}

/**
 * resultToast(name, data) -> { tone, title, body? } for an applied action or a finished job.
 * Doctor and update-check say what they found ("Setup checked: 2 things to look at", "You have the latest version").
 */
export function resultToast(name, data = {}) {
  const r = data.result || data;
  if (name.startsWith('proposal-')) return { tone: 'ok', title: { accepted: 'Accepted. Written to your personal pack.', rejected: 'Rejected. Nothing was written.', reverted: 'Reverted. The change was removed.' }[r.status] || 'Done' };
  if (name === 'doctor-fix' && r && Array.isArray(r.results)) {
    const failed = r.results.filter((x) => x.status === 'failed').length;
    const manual = (r.after && r.after.manual) || 0;
    return { tone: failed ? 'error' : manual ? 'warn' : 'ok', title: failed ? `${plural(failed, 'fix', 'fixes')} failed` : `${plural(r.results.length, 'fix', 'fixes')} done`, body: manual ? `${plural(manual, 'finding')} left for you: see Health.` : 'Health is checked again.' };
  }
  if (name === 'pack-agent' && r && r.agent) return { tone: 'ok', title: `${r.agent} is ${r.enabled ? 'on' : 'off'} in the ${r.pack} pack`, body: r.install ? 'Your tools were updated. A backup was kept.' : r.unchanged ? 'Nothing changed.' : 'Your tools follow when the pack is on.' };
  if (name === 'pack-modules' && r && r.modules) {
    const on = Object.values(r.modules).filter(Boolean).length;
    return { tone: 'ok', title: `${on} of ${plural(Object.keys(r.modules).length, 'module')} on in the ${r.pack} pack`, body: r.install ? 'Your tools were updated. A backup was kept.' : r.unchanged ? 'Nothing changed.' : r.enabledPack ? 'Your choice is kept.' : 'Your tools follow when the pack is on.' };
  }
  if (name === 'repair-file' && r && r.file) return repairToast(r);
  if (name === 'schedule-set') return { tone: 'ok', title: r.enabled ? 'The task is on' : 'The task is off' };
  if (name === 'doctor' && r && r.node) { const s = doctorSummary(r); return { tone: s.tone, title: s.title, body: s.body }; }
  if (name === 'update-check' && r && (r.current || r.message)) {
    const u = updateModel({ status: 'done', result: r }); return { tone: u.tone === 'info' ? 'info' : u.tone, title: u.title, body: u.body };
  }
  if (name === 'collect' && r && typeof r.sessionsSummarized === 'number') {
    return { tone: 'ok', title: r.sessionsSummarized ? `Usage collected: ${plural(r.sessionsSummarized, 'recent session')} read` : 'Usage collected. No recent session was found.' };
  }
  if (name === 'brain-index' && r && typeof r.notes === 'number') {
    return { tone: 'ok', title: `Search index rebuilt: ${r.notes} note${r.notes === 1 ? '' : 's'} (${r.added || 0} added, ${r.updated || 0} updated, ${r.removed || 0} removed)` };
  }
  if (name === 'config-vault' && r && r.after && r.created) {
    return { tone: r.repository === false ? 'warn' : 'ok', title: 'Your brain is made and connected', body: `${String(r.after).replace(/\\/g, '/')}: ${plural(r.files || 0, 'file')}. ${r.repository === false ? 'git was not found, so it has no history yet.' : 'It is on this computer only: back it up when you are ready.'}` };
  }
  if (name === 'brain-note-checked' && r && r.path) return { tone: 'ok', title: 'Recorded', body: `“${r.title}” is marked as checked today.` };
  if (name === 'brain-remote' && r && r.id) {
    if (r.created) return { tone: 'ok', title: 'Private repository made', body: `${r.repository || 'It'} is private and empty on GitHub, and your brain is tied to it. Nothing was sent yet: send the first backup when you are ready.` };
    return { tone: 'ok', title: r.changed ? 'Backup place set' : 'Nothing to change', body: r.changed ? 'Nothing was sent yet. Send the first backup when you are ready.' : 'This brain was already tied to that repository.' };
  }
  if (name === 'config-vault' && r && r.after && r.repo) {
    return { tone: 'ok', title: r.cloned ? 'Brain cloned and connected' : 'Brain connected', body: `${String(r.after).replace(/\\/g, '/')}${r.branch ? ` (${r.branch})` : ''}. Cairn reads it now${r.keepPulled ? ' and keeps it pulled' : ''}; start a new session in your tool so the agents use it too.` };
  }
  if (name === 'config-vault' && r && r.after) {
    return { tone: 'ok', title: 'Brain connected', body: `${String(r.after).replace(/\\/g, '/')}. Cairn reads it now; start a new session in your tool so the agents use it too.` };
  }
  if (name === 'brains-folder' && r && r.path) {
    const failed = (r.failed || []).length;
    const count = (r.added || []).length + (r.moved || []).length + (r.main ? 1 : 0);
    return { tone: failed ? 'warn' : 'ok', title: count ? `${plural(count, 'brain')} connected` : 'Brains folder saved',
      body: failed ? `Not connected: ${r.failed.map((f) => `${f.id} (${f.reason})`).join('; ')}` : 'Brains you add to this folder later are connected when Cairn starts.' };
  }
  if (name === 'brain-use' && r && r.activeBrain) {
    return { tone: 'ok', title: r.activeBrain.id ? `Reading the ${r.activeBrain.id} brain` : 'Reading your main vault' };
  }
  // 'own' is the main vault's internal id: nobody reads it on screen.
  const brain = r && r.id === 'own' ? 'Main vault' : r && r.id;
  if (name === 'brain-settings' && r && r.id) {
    return { tone: 'ok', title: r.changed && r.changed.length ? `${brain}: settings saved` : `${brain}: nothing changed` };
  }
  if (name === 'brain-adaptation' && r && r.id) {
    return { tone: 'ok', title: r.written ? `${brain}: Cairn now reads the fields you chose` : `${brain}: nothing changed`, ...(r.cardKept ? { body: 'Its card was edited, so its words were kept as they are.' } : {}) };
  }
  if (name === 'brain-sync' && r && r.id) {
    const merged = mergeText(r.merge);
    const tone = r.merge && r.merge.conflicts.length + r.merge.copies.length ? 'warn' : 'ok';
    if ('pulled' in r) return { tone, title: r.pulled ? `${brain}: ${r.pulled} new commit${r.pulled === 1 ? '' : 's'} pulled` : `${brain} was already up to date`, ...(merged ? { body: merged } : {}) };
    if ('committed' in r) return { tone, title: `${brain} saved to ${r.target}`, body: `${r.files ? `${r.files} file${r.files === 1 ? '' : 's'} committed. ` : ''}${r.commits} commit${r.commits === 1 ? '' : 's'} pushed.${merged ? ` ${merged}` : ''}` };
    const st = r.state || {};
    return { tone: 'ok', title: `${brain} checked with its remote`, body: st.behind ? `The remote has ${st.behind} new commit${st.behind === 1 ? '' : 's'}: pull them.` : 'The remote has nothing new.' };
  }
  if (name === 'brain-remove' && r && r.id) {
    return { tone: 'ok', title: `Removed ${r.id} from your brains`, body: `Its folder is untouched.${r.activeReset ? ' The Brain screen reads your main vault again.' : ''}` };
  }
  if (data.log && data.log.length) return { tone: 'ok', title: plainNote(data.log[data.log.length - 1]) };
  return { tone: r.tone || 'ok', title: plainNote(r.message || `${ACTION_LABEL[name] || name}: done`) };
}

/** Message (one line) for an applied action or a finished job; see resultToast for the tone and the details. */
export function resultMessage(name, data = {}) {
  return resultToast(name, data).title;
}

/** Note detail: outline objects -> section names (depth 2+). */
export function noteModel(n = {}) {
  const outline = Array.isArray(n.outline) ? n.outline.map((o) => (typeof o === 'string' ? o : o.depth > 1 ? o.title : null)).filter(Boolean) : [];
  return { ...n, outline };
}
