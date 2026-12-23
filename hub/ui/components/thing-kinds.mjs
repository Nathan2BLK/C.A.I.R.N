// What the preview card says and what the right-click menu offers, per kind of thing (lib/things.mjs).
// Every action here also has a visible control on its screen; the ones that write open their preview first.
import { fmtDayTime, fmtInt, fmtTime, fmtTokens, plural, relDay, relTime, KIND_LABEL, STATUS_LABEL } from '../lib/format.mjs';
import { kindsList, spanText, workHref } from '../lib/model-work.mjs';
import { href, navigate } from '../lib/router.mjs';
import { ui, runAction } from '../lib/ui.mjs';
import { proposalTitle } from '../lib/model.mjs';
import { wikiLink } from '../lib/model-graph.mjs';
import { copyText } from './controls.mjs';
import { toast } from './toast.mjs';

const enc = encodeURIComponent;
const copy = (label, text) => ({ id: `copy:${label}`, label, icon: 'copy', group: 'copy',
  run: async () => { if (await copyText(text)) toast({ tone: 'ok', title: 'Copied', body: text, timeout: 2500 }); } });
const fact = (label, value) => (value === null || value === undefined || value === '' ? null : { label, value });

// Screens: the card on the rail is the way straight to a section, one click instead of two.
const SCREENS = {
  home: { line: 'What needs you, what runs today and how the goals are doing.' },
  control: { line: 'What your agents do, what they may do, the models and the spend, in one place.' },
  improvements: { line: 'Changes the coach proposes. Nothing changes until you accept.', links: [['Waiting for you', '#/improvements'], ['Already decided', '#/improvements?show=decided']] },
  brain: { line: 'Your brains, their notes, backup and health.' },
  packs: { line: 'Sets of agents, skills and rules, each with its switch.', links: [['Packs that are on', '#/packs?show=on'], ['Packs that are off', '#/packs?show=off'], ['Packs to update', '#/packs?show=updates']] },
  create: { line: 'Make an agent, a skill, a mode, a rule or a whole pack.' },
  team: { line: 'Who does what, and how often.', links: [['Agents', '#/team'], ['Work', '#/team?view=work'], ['Models', '#/team?view=models'], ['Skills', '#/team?view=skills']] },
  workspace: { line: 'Run your AI tools from here and follow their agents live.' },
  scheduled: { line: 'What Cairn does by itself, and when: your tasks and its own jobs.', links: [['Your tasks and Cairn’s jobs', '#/scheduled'], ['New task', '#/scheduled/new']] },
  usage: { line: 'What your AI work costs, each tool in its own unit.', links: [['Overview', '#/usage'], ['Sessions', '#/usage?view=sessions'], ['Budgets and records', '#/usage?view=budgets']] },
  quality: { line: 'Cost and quality goals, behaviour checks and the audit.', links: [['Behaviour checks', '#/quality'], ['Before and after', '#/quality?view=compare'], ['Audit', '#/quality?view=audit']] },
  setup: { line: 'Your tools, brain, packs and updates.', links: [['Your tools', '#/setup/tools'], ['Brain', '#/setup/brain'], ['Health', '#/setup/health'], ['Updates', '#/setup/updates']] },
  feedback: { line: 'Report a bug, an idea or a limit. You see the cleaned text before anything leaves.' },
  settings: { line: 'Appearance, Home, privacy and how Cairn runs.' },
};
const SCREEN_ACTIONS = {
  home: () => [{ id: 'arrange', label: 'Arrange Home', icon: 'layout', keys: 'e', group: 'do', run: () => { navigate('home'); setTimeout(() => ui.set({ editHome: true }), 60); } }],
  improvements: () => [{ id: 'audit', label: 'Run an audit', icon: 'search', group: 'do', run: () => runAction('audit', { label: 'Audit' }) }],
  usage: () => [{ id: 'collect', label: 'Collect usage…', icon: 'refresh', group: 'do', run: () => runAction('collect') }],
  quality: () => [{ id: 'replay', label: 'Run the behaviour checks', icon: 'play', group: 'do', run: () => runAction('replay') }],
  setup: () => [{ id: 'doctor', label: 'Check my setup again', icon: 'shield', group: 'do', run: () => runAction('doctor', { label: 'Setup check' }) },
    { id: 'update', label: 'Check for updates', icon: 'refresh', group: 'do', run: () => runAction('update-check', { label: 'Update check' }) }],
};

/** A screen on the rail. `waiting`: what its badge counts. */
export function screenThing(r, waiting = 0) {
  const info = SCREENS[r.name] || {};
  const links = (info.links || []).map(([label, to]) => ({ label, href: to }));
  return {
    icon: r.icon, kindLabel: waiting ? `${fmtInt(waiting)} waiting for you` : 'Screen', title: r.label, line: info.line, links,
    actions: [
      { id: 'open', label: `Open ${r.label}`, icon: r.icon, keys: `g ${r.key}`, href: href(r.name), group: 'open' },
      ...links.map((l) => ({ id: `go:${l.label}`, label: l.label, href: l.href, group: 'sections' })),
      ...(SCREEN_ACTIONS[r.name] ? SCREEN_ACTIONS[r.name]() : []),
    ],
  };
}

const names = (list, max = 5) => `${list.slice(0, max).join(', ')}${list.length > max ? ` and ${list.length - max} more` : ''}`;
// The card shows the first ones; `list` keeps them all, so that two kept cards compare on everything.
const listFact = (label, list, max) => (list.length ? { label, value: names(list, max), list } : null);
/** kin: the other things on this screen to light up while this one is previewed. */
const kin = (kind, ids, word) => (ids.length ? { keys: ids.map((id) => `${kind}:${id}`), word } : null);

export function packThing(p, { onToggle, art = null, packs = [] }) {
  const c = p.contents;
  const group = (id) => { const g = c && c.groups.find((x) => x.id === id); return g ? g.items.map((x) => x.name) : []; };
  const neededBy = packs.filter((x) => x.contents && (x.contents.needsPacks || []).includes(p.name)).map((x) => x.name);
  const needs = (c && c.needsPacks) || [];
  const allNeeds = c ? c.groups.filter((g) => g.id === 'needs').flatMap((g) => g.items.map((i) => i.text)) : [];
  const off = c ? c.agents.filter((a) => a.off) : [];
  return {
    icon: 'pack', art, kindLabel: `${p.layer ? `${p.layer} pack` : 'Pack'}, ${p.enabled ? 'on' : 'off'}`, title: p.title, line: p.blurb,
    facts: [
      listFact('Agents', c ? c.agents.map((a) => a.name) : [], 8),
      listFact('Turned off', off.map((a) => a.name)),
      listFact('Skills', group('skills')), listFact('MCP servers', group('mcp')), listFact('Needs', allNeeds),
    ].filter(Boolean),
    kin: kin('pack', [...new Set([...needs, ...neededBy])], 'it needs, or that need it'),
    actions: [
      { id: 'open', label: 'Open the pack', icon: 'pack', href: href('packs', p.name), group: 'open' },
      p.toggleable ? { id: 'toggle', label: p.enabled ? 'Turn off…' : 'Turn on…', icon: p.enabled ? 'minus' : 'check', group: 'do', run: () => onToggle(p) } : null,
      copy('Copy its name', p.name),
      copy('Copy the terminal command', `cairn pack info ${p.name}`),
    ],
  };
}

const PART = { agent: ['Agent', 'team'], skill: ['Skill', 'spark'], mode: ['Coordinator mode', 'route'] };

/** One openable part on a pack's page. `open` shows the same panel as a click; `flip` is the agent's own switch, when it has one. */
export function partThing(p, it, { open, flip = null }) {
  const [word, icon] = PART[it.open.kind] || ['Part', 'pack'];
  return {
    icon, kindLabel: `${word} of ${p.title}`, title: it.name, line: it.text || null,
    facts: [fact('Pack', p.title), fact('Model tier', it.tier || it.badge), it.open.kind === 'agent' ? fact('State', it.off ? 'Off' : it.lock ? 'Always on' : 'On') : null].filter(Boolean),
    actions: [
      { id: 'open', label: 'See what is inside', icon: 'note', run: open, group: 'open' },
      flip ? { id: 'flip', label: it.off ? 'Turn on…' : 'Turn off…', icon: it.off ? 'check' : 'minus', group: 'do', run: flip } : null,
      copy('Copy its name', it.name),
    ],
  };
}

export function agentThing(a, { days = 30, open, team = [] }) {
  const used = a.usage && a.usage.measured;
  return {
    icon: 'team', kindLabel: `Agent of the ${a.pack || 'unknown'} pack`, title: a.label, line: a.line,
    facts: [
      fact('Model tier', a.tierInfo ? a.tierInfo.label || a.tier : a.tier),
      fact('Started by', a.userInvocable ? 'You' : 'The coordinator'),
      fact(`Last ${days} days`, used ? `${plural(a.usage.sessions, 'session')}, ${plural(a.usage.dispatches, 'hand-off')}` : 'Not measured yet'),
      a.tools.length ? listFact('May use', a.tools.map((t) => t.label)) : fact('May use', 'The default tools'),
    ].filter(Boolean),
    kin: a.pack ? kin('agent', team.filter((x) => x.pack === a.pack && x.name !== a.name).map((x) => x.name), 'from the same pack') : null,
    actions: [
      { id: 'open', label: 'Read its contract', icon: 'note', run: open, group: 'open' },
      a.pack ? { id: 'pack', label: 'Open its pack', icon: 'pack', href: href('packs', a.pack), group: 'open' } : null,
      { id: 'models', label: 'Choose its model', icon: 'settings', href: '#/team?view=models', group: 'open' },
      copy('Copy its name', a.name),
    ],
  };
}

/** One run on a session's trace: who got the work, how it went. `open` picks it, `zoom` shows its passage up close. */
export function runThing(r, { session, runs = [], open, zoom, picked = false }) {
  return {
    icon: 'route', kindLabel: `Hand-off ${r.n}, from ${r.fromLabel}`, title: r.label,
    facts: [
      fact('Outcome', r.running ? 'Still working' : r.open ? 'No answer recorded' : r.ok === false ? 'Came back failed' : r.ok === true ? 'Answered' : 'Not reported'),
      fact('Started', r.ts ? fmtTime(r.ts) : null), fact('Took', typeof r.ms === 'number' ? spanText(r.ms) : null),
      fact('Model', r.model), fact('Tokens', r.tokens ? fmtTokens(r.tokens) : null), fact('Tool calls', r.toolCalls || null),
      listFact('It did', kindsList(r.kinds).map((k) => k.label), 4),
    ].filter(Boolean),
    kin: kin('run', runs.filter((x) => x.agent === r.agent && x.n !== r.n).map((x) => `${session}/${x.n}`), 'by the same agent'),
    actions: [
      { id: 'open', label: picked ? 'Stop reading it' : 'Read it below', icon: 'note', run: open, group: 'here' },
      { id: 'zoom', label: 'Zoom on it', icon: 'search', run: zoom, group: 'here' },
    ],
  };
}

/** One of your requests on the trace; its runs light up while the card is open. */
export function askThing(q, { session, open, zoom, picked = false }) {
  return {
    icon: 'dot', kindLabel: q.origin === 'user' ? 'Your request' : 'Request', title: `Request ${q.n}, ${fmtTime(q.ts)}`,
    line: q.runs.length ? null : 'The main agent answered it alone.',
    facts: [
      listFact('Handed to', q.agents.map((a) => (a.n > 1 ? `${a.label} ×${a.n}` : a.label)), 4),
      fact('Agents took', q.ms !== null ? spanText(q.ms) : null), fact('Failed', q.failed ? plural(q.failed, 'hand-off') : null),
    ].filter(Boolean),
    kin: kin('run', q.runs.map((n) => `${session}/${n}`), 'came from it'),
    actions: [
      { id: 'open', label: picked ? 'Stop reading it' : 'Read it below', icon: 'note', run: open, group: 'here' },
      { id: 'zoom', label: 'Zoom on it', icon: 'search', run: zoom, group: 'here' },
    ],
  };
}

/** A session in the list of Team › Work. */
export function workSessionThing(s, { days, sessions = [] }) {
  const route = s.routeSteps.map((x) => x.label).join(', ');
  return {
    icon: 'terminal', kindLabel: `Session in ${s.toolLabel}`, title: fmtDayTime(s.started),
    facts: [
      fact('Led by', s.leadLabel), fact('Lasted', s.spanText), fact('Hand-offs', s.handoffs), fact('Failed', s.failed || null),
      fact('No answer', s.open || null), listFact('Route', s.routeSteps.map((x) => (x.times > 1 ? `${x.label} ×${x.times}` : x.label)), 5),
    ].filter(Boolean),
    kin: route ? kin('trace', sessions.filter((x) => x.key !== s.key && x.routeSteps.map((y) => y.label).join(', ') === route).map((x) => x.key), 'took the same route') : null,
    actions: [
      { id: 'open', label: 'Open its trace', icon: 'route', href: workHref(s.harness, s.id, { days: days === 30 ? undefined : days }), group: 'open' },
      copy('Copy its id', s.id),
    ],
  };
}

export function brainThing(b, c, { art = null } = {}) {
  const base = `#/brain/${enc(b.id)}`;
  const tab = (id, label, icon) => ({ id, label, icon, href: `${base}?tab=${id}`, group: 'tabs' });
  return {
    icon: 'brain', art, kindLabel: b.kindLabel, title: b.displayName, line: b.scope || (b.own ? 'Your main vault: Cairn reads it first, for every question.' : null),
    facts: [
      fact('Notes', c.notes === null ? 'Not on this computer' : fmtInt(c.notes)), fact('Last change', c.lastChange),
      fact('Backup', c.sync.word), listFact('Zones', b.zones.map((z) => z.title), 4),
    ].filter(Boolean),
    actions: [
      { id: 'open', label: 'Open the brain', icon: 'brain', href: base, group: 'open' },
      ...(b.reachable ? [tab('notes', 'Read its notes', 'note'), tab('map', 'See its map', 'route'), tab('backup', 'Back it up', 'arrowUp')] : []),
      tab('settings', 'Change its settings', 'settings'),
      b.path ? copy('Copy its folder', b.path) : null,
    ],
  };
}

/** A note of the brain map, on the canvas or in one of its lists. */
export function noteThing(base, i, { current, local, open, read, path, around, whole }) {
  const n = base.nodes[i];
  const cluster = base.clusters[n.cluster];
  const near = base.adj[i].map(({ n: j }) => base.nodes[j]).sort((a, b) => b.degree - a.degree);
  return {
    icon: n.wanted ? 'plus' : 'note', kindLabel: n.wanted ? 'Not written yet' : `${n.type}${n.group && n.group !== '(root)' ? ` in ${n.group}` : ''}`, title: n.title,
    line: n.wanted ? `${plural(n.refs || n.degree, 'link')} to a note nobody has written.` : n.summary || null,
    facts: [
      listFact(n.wanted ? 'Named by' : 'Linked with', near.map((m) => m.title), 3),
      base.unlinkedOf[i].length ? listFact('Missing links', base.unlinkedOf[i].map(({ n: j }) => base.nodes[j].title), 2) : null,
      cluster && cluster.size > 1 && cluster.lead !== i ? fact('Cluster', cluster.name) : null,
      n.updated ? fact('Updated', relDay(n.updated)) : null,
    ].filter(Boolean),
    actions: [
      { id: 'open', label: 'See its links', icon: 'route', run: open, group: 'open' },
      n.wanted ? null : { id: 'read', label: 'Read it', icon: 'note', run: read, group: 'open' },
      local ? { id: 'whole', label: 'Show the whole brain', icon: 'eye', run: whole, group: 'map' } : { id: 'around', label: 'Show only what is around it', icon: 'search', run: around, group: 'map' },
      path && !current ? { id: 'path', label: 'Find the path to another note…', icon: 'arrowRight', run: path, group: 'map' } : null,
      copy('Copy a link to it', wikiLink(n)),
      n.wanted ? null : copy('Copy its path', n.id),
    ],
  };
}

export function proposalThing(p, { href: to, decide, source }) {
  const waiting = p.status === 'proposed';
  const e = p.evidence || {};
  return {
    icon: 'improve', kindLabel: `${KIND_LABEL[p.kind] || p.kind}, ${waiting ? 'waiting for you' : String(STATUS_LABEL[p.status] || p.status).toLowerCase()}`, title: proposalTitle(p), line: e.message || null,
    facts: [fact('Found by', source), fact('Drafted', relTime(p.created)), fact('Sessions', e.evidence && e.evidence.sessions ? fmtInt(e.evidence.sessions.length) : null)].filter(Boolean),
    actions: [
      { id: 'open', label: 'Read it', icon: 'improve', href: to, group: 'open' },
      waiting ? { id: 'accept', label: 'Accept…', icon: 'check', keys: 'a', group: 'do', run: () => decide(p, 'accept') } : null,
      waiting ? { id: 'reject', label: 'Reject…', icon: 'cross', keys: 'x', tone: 'danger', group: 'do', run: () => decide(p, 'reject') } : null,
      p.status === 'accepted' ? { id: 'revert', label: 'Revert…', icon: 'undo', keys: 'v', tone: 'danger', group: 'do', run: () => decide(p, 'revert') } : null,
    ],
  };
}

export function sessionThing(s, { when, cost, open, onlyAgent, sessions = [] }) {
  return {
    icon: 'terminal', kindLabel: `Session in ${s.harnessLabel}`, title: s.title || `Started ${relTime(s.start)}`,
    facts: [
      fact('Started', when(s.start)), fact('Cost', s.zero ? 'Nothing recorded' : cost), fact('Agent', s.agentLabel),
      fact('Hand-offs', s.dispatches), fact('Turns', s.turns), listFact('Models', s.models, 3),
    ].filter(Boolean),
    kin: s.agentLabel ? kin('session', sessions.filter((x) => x.agent === s.agent && x.id !== s.id).map((x) => x.id), 'of the same agent') : null,
    actions: [
      { id: 'open', label: 'See its details', icon: 'usage', run: open, group: 'open' },
      s.agentLabel ? { id: 'agent', label: `Only sessions of ${s.agentLabel}`, icon: 'search', run: onlyAgent, group: 'here' } : null,
      copy('Copy its id', s.id),
    ],
  };
}
