// Setup view models: GET /api/install (+ the overview version) and the replies of the doctor, install,
// pack-enable, pack-disable and update-check actions -> what the Setup screen draws (docs/hub/API.md).
// Pure functions, no DOM: the Setup screen and test/hub-setup-model.test.mjs both import this file.
import { repairableFinding } from './model-repair.mjs';
import { fmtInt, plural } from './format.mjs';
import { toolsFacts, leadSort, listPhrase } from './model-tools.mjs';
import { PLATFORM, examplePath, gitInstallHint } from './platform.mjs';

export const ALWAYS_LOADED_LIMIT = 1850;

/** "~\.copilot\agents\x.md" -> "~/.copilot/agents/x.md" */
export const normPath = (p) => String(p ?? '').replace(/\\/g, '/');

/** Which tool reads a path: copilot (also VS Code), kiro, claude-code, vscode, cairn (internal copies) or other. */
export function toolOfPath(path) {
  const p = normPath(path).toLowerCase();
  if (/(^|\/)\.cairn(\/|$)/.test(p)) return 'cairn';
  if (/(^|\/)\.copilot(\/|$)/.test(p)) return 'copilot';
  if (/(^|\/)\.kiro(\/|$)/.test(p)) return 'kiro';
  if (/(^|\/)\.claude(\.json)?(\/|$)/.test(p)) return 'claude-code';
  if (/(^|\/)\.(codex|agents)(\/|$)/.test(p)) return 'codex';
  if (/(^|\/)code\/user(\/|$)/.test(p) || /(^|\/)\.vscode(\/|$)/.test(p)) return 'vscode';
  return 'other';
}

// What each tool reads and how a person starts with it (docs/howto/*.md, docs/PROVIDER-NOTES.md).
export const TOOLS = [
  {
    id: 'copilot', name: 'GitHub Copilot app', also: 'Desktop app and Copilot CLI', home: '~/.copilot', files: 'copilot', agent: 'coordinator',
    start: [
      'Start a new session. A session that is already open does not load new tools.',
      'Open Customization: the MCP server cairn shows a green check and the skill cairn is listed.',
      'In the agent picker, choose coordinator. The other roles are its helpers, so they are not listed.',
      'Ask “search my brain for <a topic you know>”. You should see brain_search results from your notes.',
    ],
    tip: 'If the agent-dev-team plugin is on, it ships agents with the same names. Turn it off to avoid duplicates.',
  },
  {
    id: 'vscode', name: 'VS Code', also: 'Chat, agent mode and the Agents window', home: '~/.copilot (shared)', files: 'copilot', agent: 'coordinator', shares: 'copilot',
    start: [
      'Restart VS Code, then open Customizations from the chat.',
      'Under MCP Servers, switch cairn on once if it shows “Disabled (Globally)”.',
      'Start a new chat and choose the agent coordinator.',
      'Ask “search my brain for <a topic you know>”. The model should call brain_search.',
    ],
    tip: 'VS Code reads the same ~/.copilot files as the Copilot app, so Cairn writes nothing of its own for it.',
  },
  {
    id: 'kiro', name: 'Kiro', also: 'Steering, agent and hooks', home: '~/.kiro', files: 'kiro', agent: 'cairn-coordinator',
    start: [
      'Restart Kiro and open a new chat session.',
      'In the agent selector (bottom right, next to Autopilot), pick cairn-coordinator under GLOBAL.',
      'Ask “search my brain for <a topic you know>”. You should see the skill cairn and a @cairn/brain_search call.',
    ],
    tip: 'Kiro does not report token usage, so Usage shows zero credits for it.',
  },
  {
    id: 'claude-code', name: 'Claude Code', also: 'Terminal and the Code tab of the Claude desktop app', home: '~/.claude/skills/cairn', files: 'claude-code', agent: 'cairn:coordinator',
    start: [
      'Start a new Claude Code session. A session that is already open does not load the new plugin.',
      'Run /plugin: the plugin cairn@skills-dir is listed and enabled.',
      'In a terminal, start the coordinator with `claude --agent cairn:coordinator`.',
      'Ask “search my brain for <a topic you know>”. You should see a brain_search call from the cairn MCP server.',
    ],
    tip: 'Cairn writes only the plugin folder ~/.claude/skills/cairn; your own settings and CLAUDE.md files stay untouched.',
  },
  {
    id: 'codex', name: 'Codex', also: 'Codex CLI', home: '~/.codex', files: 'codex', agent: 'cairn profile',
    start: [
      'In a terminal, start a session led by the coordinator with `codex --profile cairn`.',
      'The first time, type /hooks and trust the Cairn hook: Codex runs no hook before that.',
      'Ask “search my brain for <a topic you know>”. You should see a brain_search call from the cairn MCP server.',
    ],
    tip: 'Cairn never writes in your config.toml. A plain `codex` session has your rules, the skills and the team, but not the brain tools.',
  },
];

const KIND_LABEL = {
  agents: ['agent', 'agents'], skills: ['skill', 'skills'], instructions: ['instruction file', 'instruction files'],
  steering: ['steering file', 'steering files'], mcp: ['MCP server', 'MCP servers'], hooks: ['hook', 'hooks'],
};
const kindLabel = (kind, n) => { const [one, many] = KIND_LABEL[kind] || [kind, kind]; return n === 1 ? one : many; };

const STATE = {
  ready: { tone: 'ok', word: 'Installed by Cairn', kind: 'ok' },
  changed: { tone: 'warn', word: 'Files changed', kind: 'problem' },
  outdated: { tone: 'warn', word: 'Update ready', kind: 'needs' },
  'not-installed': { tone: 'warn', word: 'Found, not set up', kind: 'needs' },
  absent: { tone: 'neutral', word: 'Not on this laptop', kind: 'pending' },
  unknown: { tone: 'neutral', word: 'Not checked', kind: 'pending' },
};

function toolModel(def, { doctor, harnesses, pending, drifted }) {
  const doc = ((doctor && doctor.tools) || []).find((t) => t.id === def.id) || null;
  const harness = harnesses.find((h) => h.harness === def.files) || null;
  const counts = (harness && harness.counts) || {};
  const items = ['agents', 'skills', 'instructions', 'mcp', 'hooks']
    .map((kind) => ({ kind, count: counts[kind] || 0 }))
    .filter((x) => x.count > 0)
    .map((x) => {
      const kind = def.id === 'kiro' && x.kind === 'instructions' ? 'steering' : x.kind;
      return { ...x, label: kindLabel(kind, x.count), text: `${fmtInt(x.count)} ${kindLabel(kind, x.count)}` };
    });
  const artifacts = (harness && harness.artifacts) || {};
  const files = Object.entries(artifacts).flatMap(([kind, list]) => (list || []).map((a) => ({ kind, path: normPath(a.path), name: a.name })));
  const toolPending = pending.filter((c) => toolOfPath(c.path) === def.files);
  const toolDrift = drifted.filter((f) => toolOfPath(f.path) === def.files);
  // detected = the tool itself is on this laptop (core/tools/presence.mjs), never Cairn's own files.
  const detected = doc ? !!(doc.present ?? doc.detected) : null;
  const configured = doc ? !!doc.configured : null;
  let state = 'unknown';
  if (detected === false) state = 'absent';
  else if (configured) state = toolDrift.length ? 'changed' : toolPending.length ? 'outdated' : 'ready';
  else if (detected) state = 'not-installed';
  // The Copilot row is named after what was found: the desktop app, the CLI or both.
  const surfaces = (doc && doc.surfaces) || [];
  const also = def.id === 'copilot' && surfaces.length
    ? (surfaces.includes('app') && surfaces.includes('cli') ? 'Desktop app and Copilot CLI' : surfaces.includes('app') ? 'Desktop app' : 'Command line')
    : def.id === 'claude-code' && surfaces.length
      ? (surfaces.includes('app') && surfaces.includes('cli') ? 'Terminal and the Code tab of the Claude desktop app' : surfaces.includes('app') ? 'The Code tab of the Claude desktop app' : 'Terminal')
      : def.also;
  return {
    ...def, name: (doc && doc.name) || def.name, also, via: (doc && doc.via) || null, evidence: (doc && doc.evidence) || [],
    leftover: detected === false && !!configured && !(doc && doc.ignored),
    // ignored: the person told Cairn to leave this tool alone (config ignoredTools); found: it is on this laptop anyway.
    ignored: !!(doc && doc.ignored), found: !!(doc && doc.found),
    detected, configured, path: doc ? normPath(doc.path) : null, state, ...STATE[state],
    items, files, fileCount: items.reduce((n, x) => n + x.count, 0), renderError: harness && harness.error ? harness.error : null,
    // The one action specific to this row: install what is missing, repair what changed, or update.
    act: state === 'not-installed' ? 'install' : state === 'changed' ? 'repair' : state === 'outdated' ? 'update' : null,
    pending: toolPending.map((c) => normPath(c.path)), drifted: toolDrift,
  };
}

// Plain words for Cairn's own packs; any other pack shows its pack.json title and description from the API.
export const PACK_INFO = {
  core: {
    title: 'Cairn core', base: true,
    blurb: 'The base of the agent team: a coordinator that plans the work and hands it to specialists, with a brain-keeper, a researcher and a coach. Always on: every other pack builds on it.',
  },
  dev: {
    title: 'Software development',
    blurb: 'Adds a planner, developer, qa, committer and docs-keeper, and teaches the coordinator how to implement, validate and release code.',
    offWarning: 'Turning this off removes the development agents and the coordinator modes for writing, testing and releasing code.',
  },
  creative: {
    title: 'Creative work',
    blurb: 'Adds the presenter, for slides and decks, and the skill that builds a branding pack.',
  },
  'brain-skill': {
    title: 'Brain skill',
    blurb: 'Teaches the agents to search and read your brain (the Obsidian vault) through compact tools, so they reuse what the team already knows.',
    offWarning: 'Agents would stop using the brain tools, even when a vault is connected.',
  },
  personal: {
    title: 'Your improvements',
    blurb: 'Rules and skills you accepted from the coach, kept in ~/.cairn/packs/personal. Installed whenever it has content; revert single changes in Improvements.',
  },
};
const LAYER = { team: 'Team', skill: 'Skill', core: 'Core', organization: 'Organization', org: 'Organization', contribution: 'Community', personal: 'Personal' };

function packAdds(p) {
  const agents = /(\d+)\s+agent/.exec(p.description || '');
  return (p.contributes || []).map((kind) => (kind === 'agents' && agents ? plural(Number(agents[1]), 'agent') : kind === 'mcp' ? 'MCP server' : kind));
}

/** Always-loaded words a pack adds (largest over the tools), or null when not measured. */
function packWords(name, budget) {
  const values = ((budget && budget.harnesses) || []).flatMap((h) => (h.packAdditions || []).filter((a) => a.pack === name).map((a) => a.words));
  return values.length ? Math.max(...values) : null;
}

/**
 * What the last update check found for an added pack, for its row, or null when never checked:
 * { available, label, major, error, checkedAt, latestRef }. `label` names the newer version or commit.
 */
export function packUpdateView(u) {
  if (!u || typeof u !== 'object') return null;
  const latest = u.latestRef && u.track === 'version-tag' ? u.latestRef : u.latestCommit ? `commit ${String(u.latestCommit).slice(0, 12)}` : u.latestRef || null;
  return { available: u.available === true, label: latest, major: u.major === true, error: u.error || null, checkedAt: u.checkedAt || null, latestRef: u.latestRef || null };
}

/** Where an added pack comes from, for its row: source shown without git+, ref, short commit, problems. */
function externalFields(p) {
  const source = String(p.source || '');
  const fromGit = /^git\+/.test(source);
  return {
    source: fromGit ? source.replace(/^git\+/, '') : source.startsWith('home:') ? 'a local folder' : source || null,
    fromGit, ref: p.ref || null, commit: p.commit ? String(p.commit).slice(0, 12) : null,
    problems: p.skipped ? (p.problems || []) : [],
    update: packUpdateView(p.update),
    // A pack Cairn cannot load (changed since it was pinned, invalid lock) has no switch until it is updated or removed.
    toggleable: !p.skipped,
  };
}

const cap = (word) => (word ? word[0].toUpperCase() + word.slice(1) : word);

/**
 * What a pack holds, as groups for its page in Packs and its drop-down in Setup: agents, skills, coordinator
 * modes, MCP servers, brand and templates, models, rules and presets, and what it needs. An item with `open`
 * ({ kind, name }) can be opened to see what is inside (GET /api/packs/item). `summary` is the closed line
 * ("5 agents, 4 skills, 4 modes"); null when the API sent no contents (an older hub server).
 */
export function packContentsView(c, choice = null) {
  if (!c || typeof c !== 'object') return null;
  const list = (value) => (Array.isArray(value) ? value : []);
  // A part of an optional module that is off carries `out`, the title of that module.
  const leftOut = list(choice && choice.modules).filter((m) => !m.on);
  const out = (kind, name) => { const m = leftOut.find((x) => list(x.parts && x.parts[kind]).includes(name)); return m ? { out: m.title } : {}; };
  const here = (kind, items) => items.filter((x) => !out(kind, x.name).out).length;
  const groups = [];
  const agents = list(c.agents);
  if (agents.length) groups.push({ id: 'agents', title: 'Agents', items: agents.map((a) => ({ name: a.name, badge: a.tier ? cap(a.tier) : null, text: a.description || '', open: { kind: 'agent', name: a.name }, ...out('agents', a.name) })) });
  const skills = list(c.skills);
  if (skills.length) groups.push({ id: 'skills', title: 'Skills', items: skills.map((s) => ({ name: s.name, text: s.description || '', open: { kind: 'skill', name: s.name }, ...out('skills', s.name) })) });
  const modes = list(c.modes);
  if (modes.length) groups.push({ id: 'modes', title: 'Coordinator modes', items: modes.map((m) => ({ name: m.name, text: m.route || '', open: { kind: 'mode', name: m.name }, ...out('modes', m.name) })) });
  const mcp = list(c.mcp);
  if (mcp.length) groups.push({ id: 'mcp', title: 'MCP servers', items: mcp.map((m) => ({ name: m.name, text: m.purpose || '', open: { kind: 'mcp', name: m.name }, ...out('mcp', m.name) })) });
  const recipes = list(c.recipes);
  if (recipes.length) groups.push({ id: 'recipes', title: 'Recipes', items: recipes.map((r) => ({ name: r.name, text: r.description || '', open: { kind: 'recipe', name: r.name }, ...out('recipes', r.name) })) });
  const brand = [];
  if (c.branding) brand.push({ name: c.branding, text: 'Colours, fonts, logos and tone for decks and documents.', open: { kind: 'branding', name: '' } });
  if (c.templates) brand.push({ name: 'Templates', text: plural(c.templates, 'template'), open: { kind: 'templates', name: '' } });
  if (brand.length) groups.push({ id: 'brand', title: 'Brand and templates', plain: true, items: brand });
  const models = c.models && typeof c.models === 'object' ? c.models : null;
  if (models) {
    const rows = [];
    const open = { kind: 'models', name: '' };
    const catalogs = list(models.tools).filter((t) => t.count > 0);
    if (catalogs.length) rows.push({ name: 'Model catalogue', text: catalogs.map((t) => `${t.tool}: ${plural(t.count, 'model')}`).join(', '), open });
    const sets = list(models.tierSets);
    if (sets.length) rows.push({ name: 'Tier sets', text: sets.map((t) => t.title || t.name).join(', '), open });
    const tierPresets = list(models.presets);
    if (tierPresets.length) rows.push({ name: 'Tier presets', text: tierPresets.map((t) => t.title || t.name).join(', '), open });
    if (rows.length) groups.push({ id: 'models', title: 'Models', plain: true, items: rows });
  }
  const presets = list(c.presets);
  const rules = [];
  if (c.instructions) rules.push({ name: 'Base rules', text: 'Instructions every tool loads with each message.', open: { kind: 'rules', name: '' } });
  for (const p of presets) rules.push({ name: p.title || p.name, badge: 'Preset', text: '', open: { kind: 'preset', name: p.name } });
  if (rules.length) groups.push({ id: 'rules', title: c.instructions && presets.length ? 'Rules and presets' : presets.length ? 'Presets' : 'Rules', plain: true, items: rules });
  const needs = [];
  const req = c.requires || {};
  const packs = list(req.packs);
  if (packs.length) needs.push({ name: 'Packs', text: packs.map((p) => (PACK_INFO[p.name] && PACK_INFO[p.name].title) || p.name).join(', ') });
  const engines = list(req.engines);
  const must = engines.filter((e) => !e.optional);
  const opt = engines.filter((e) => e.optional);
  if (must.length) needs.push({ name: 'Tools', text: must.map((e) => (e.range ? `${e.name} ${e.range}` : e.name)).join(', ') });
  if (opt.length) needs.push({ name: 'Optional tools', text: opt.map((e) => e.name).join(', ') });
  if (needs.length) groups.push({ id: 'needs', title: 'Needs', plain: true, items: needs });
  const parts = [
    agents.length ? plural(agents.length, 'agent') : null,
    skills.length ? plural(skills.length, 'skill') : null,
    modes.length ? plural(modes.length, 'mode') : null,
    mcp.length ? plural(mcp.length, 'MCP server') : null,
    recipes.length ? plural(recipes.length, 'recipe') : null,
    c.instructions ? 'base rules' : null,
    c.branding ? 'a branding' : null,
    presets.length ? plural(presets.length, 'preset') : null,
    models && list(models.tierSets).length ? plural(list(models.tierSets).length, 'tier set') : null,
  ].filter(Boolean);
  // The agents one by one for the Packs screen: off (the person turned it off) and lock (why it cannot be).
  const agentRows = agents.map((a) => ({ name: a.name, tier: a.tier ? cap(a.tier) : null, text: a.description || '', off: a.off === true, lock: lockView(a.lock), named: list(a.named).map(String), ...out('agents', a.name) }));
  return { groups, agents: agentRows, counts: { agents: agents.length, agentsOn: agentRows.filter((a) => !a.off && !a.out).length, skills: here('skills', skills), modes: here('modes', modes), mcp: here('mcp', mcp), recipes: here('recipes', recipes) },
    summary: parts.length ? parts.join(', ') : 'nothing to install', problems: list(c.problems), empty: groups.every((g) => g.id === 'needs'),
    needsPacks: packs.map((p) => p.name) };
}

const MODULE_PARTS = [['agents', 'agent'], ['skills', 'skill'], ['modes', 'mode'], ['mcp', 'MCP server'], ['recipes', 'recipe']];

/** The optional modules of a pack for its page, or null when it has none: rows with what each brings, and its profiles. */
export function modulesView(choice) {
  if (!choice || !Array.isArray(choice.modules) || !choice.modules.length) return null;
  const modules = choice.modules.map((m) => ({
    id: m.id, title: m.title, text: m.description, on: !!m.on, chosen: !!m.chosen,
    brings: MODULE_PARTS.map(([kind, word]) => ((m.counts && m.counts[kind]) ? plural(m.counts[kind], word) : null)).filter(Boolean).join(', '),
    words: m.words || 0,
    needed: (m.needed || []).length ? `A step of ${m.needed.length > 1 ? 'the modes' : 'the mode'} ${m.needed.join(', ')} in another pack needs it.` : null,
  }));
  const profiles = (choice.profiles || []).map((x) => ({ id: x.id, title: x.title, text: x.description || '', on: x.id === choice.profile }));
  return { modules, profiles, on: modules.filter((m) => m.on).length, chosen: modules.some((m) => m.chosen) };
}

/** Why an agent of a pack cannot be turned off, in words, or null when it can. */
export function lockView(lock) {
  if (!lock || typeof lock !== 'object') return null;
  if (lock.kind === 'core') return { kind: 'core', text: 'Cairn itself works through this agent, so it stays on.' };
  if (lock.kind === 'policy') return { kind: 'policy', text: 'Your organisation’s policy requires this pack whole.' };
  if (lock.kind === 'mode') {
    const names = (Array.isArray(lock.names) ? lock.names : []).map((n) => String(n));
    return { kind: 'mode', names, text: names.length ? `A step of ${names.length > 1 ? 'the modes' : 'the mode'} ${names.join(', ')}, which cannot run without it.` : 'A step of a coordinator mode, which cannot run without it.' };
  }
  return null;
}

function packsModel(packs = {}, budget) {
  const list = (packs.available || []).map((p) => {
    const info = PACK_INFO[p.name] || {};
    return {
      name: p.name, title: info.title || p.title || p.name, layer: LAYER[p.layer] || p.layer || '', version: p.version || null,
      // The base pack has no switch: `cairn pack disable core` is refused.
      enabled: !!p.enabled, defaultEnabled: p.defaultEnabled !== false, toggleable: !info.base, base: !!info.base,
      blurb: info.blurb || p.description || '', adds: packAdds(p), words: info.base ? null : packWords(p.name, budget),
      offWarning: info.offWarning || null, kind: p.origin === 'external' ? 'external' : 'shipped',
      ...(p.origin === 'external' ? externalFields(p) : {}),
      contents: packContentsView(p.contents, p.choice), modules: modulesView(p.choice),
    };
  });
  const order = ['core', 'dev', 'creative', 'brain-skill'];
  list.sort((a, b) => ((order.indexOf(a.name) + 1 || 9) - (order.indexOf(b.name) + 1 || 9)) || a.name.localeCompare(b.name));
  // Packs you added come after Cairn's own; the personal pack stays last.
  list.sort((a, b) => (a.kind === 'external') - (b.kind === 'external'));
  list.push({
    name: 'personal', title: PACK_INFO.personal.title, layer: LAYER.personal, version: null, enabled: !!packs.personal, toggleable: false,
    base: false, blurb: PACK_INFO.personal.blurb, adds: packs.personal ? ['your accepted rules and skills'] : [], words: packWords('personal', budget),
    offWarning: null, kind: 'personal', contents: null,
  });
  return list;
}

/**
 * "Brain backup" health check. Cairn's own `backup.remote` config is one way to back up the
 * vault, but the vault may already be its own git repo with a remote (common for an Obsidian
 * vault the user manages themselves) — in that case the real state is "backed up", and the
 * fix (if any) is to add a remote to that existing repo, not to run `cairn backup init`, which
 * would create a separate, parallel copy.
 */
function backupCheck(backup) {
  if (backup.configured) return { id: 'backup', title: 'Brain backup', status: 'ok', detail: 'A backup remote is set.' };
  const git = backup.vaultGit || {};
  if (git.isRepo && git.hasRemote) {
    const bits = [];
    if (git.dirty) bits.push('You have uncommitted changes.');
    if (typeof git.ahead === 'number' && git.ahead > 0) bits.push(`${plural(git.ahead, 'commit')} not pushed to ${git.remoteName || 'the remote'}.`);
    if (typeof git.behind === 'number' && git.behind > 0) bits.push(`${plural(git.behind, 'commit')} behind ${git.remoteName || 'the remote'}.`);
    if (git.enclosing) {
      // Part of a bigger repository: versioned by it, saved with its own commit and push (Cairn never commits part of a repository).
      const detail = `Your brain folder is versioned by the repository ${git.enclosing.name}, which has a remote (${git.remote || git.remoteName}).${bits.length ? ` In this folder: ${bits.join(' ')}` : ''}`;
      return bits.length
        ? { id: 'backup', title: 'Brain backup', status: 'info', detail, fix: 'Commit and push that repository to save these notes. Cairn shows the state of this folder but does not commit part of a repository.', command: `git -C "${git.enclosing.top}" push`, link: { href: '#/brain/own?tab=backup', label: 'Open its backup' } }
        : { id: 'backup', title: 'Brain backup', status: 'ok', detail };
    }
    const detail = `Your brain folder is already a git repo with a remote (${git.remote || git.remoteName}).${bits.length ? ` ${bits.join(' ')}` : ''}`;
    return bits.length
      ? { id: 'backup', title: 'Brain backup', status: 'info', detail, fix: 'Open your main vault’s Backup tab to see which notes are not saved yet, then Commit and push from there (checked for secrets first).', command: 'cairn brain sync --push', link: { href: '#/brain/own?tab=backup', label: 'Open its backup' } }
      : { id: 'backup', title: 'Brain backup', status: 'ok', detail };
  }
  if (git.refused) {
    // A repo, but Cairn's git safety refuses its own settings: say so, never "no history" or "no remote".
    const keys = git.refused.keys.join(', ');
    return { id: 'backup', title: 'Brain backup', status: 'warn', detail: `Your brain folder is a git repo, but Cairn does not run git in it: its own git settings ${keys} name a program or another file for git to use.`, fix: 'If you did not set it on purpose, remove it; otherwise move it to your global git config. Cairn can then read the repo’s remote and backup state.', command: git.refused.commands[0] };
  }
  if (git.isRepo && git.enclosing) {
    return { id: 'backup', title: 'Brain backup', status: 'info', detail: `Your brain folder is versioned by the repository ${git.enclosing.name}, which has no remote. Optional.`, fix: 'Add a private remote to that repository to back up your notes.', command: `git -C "${git.enclosing.top}" remote add origin <url>`, link: { href: '#/brain/own?tab=backup', label: 'Open its backup' } };
  }
  if (git.isRepo) {
    return { id: 'backup', title: 'Brain backup', status: 'info', detail: 'Your brain folder is a git repo but has no remote. Optional.', fix: 'Add a private remote to that repo to back up your notes; its Backup tab then shows what is saved and pushes it.', command: 'git -C <brain> remote add origin <url>', link: { href: '#/brain/own?tab=backup', label: 'Open its backup' } };
  }
  return { id: 'backup', title: 'Brain backup', status: 'info', detail: 'No backup remote for the brain. Optional.', fix: 'Set a private git remote to back up your notes.', command: 'cairn backup init --remote <url>' };
}

/** Doctor report -> checks with a status, a one-line detail and the one-line fix. */
export function healthChecks(doctor, { pending = [], tools = [], platform = PLATFORM } = {}) {
  if (!doctor) return [];
  const checks = [];
  // A config or install manifest that cannot be read (half-written by a crash or a full disk): first, named, with its fix.
  for (const f of (doctor.findings || []).filter((x) => x && (x.rule === 'config-invalid' || x.rule === 'install-manifest-invalid'))) {
    // A config that cannot be read at all can be moved aside from here (Repair…, previewed); one wrong value is fixed by hand.
    const repair = repairableFinding(f);
    checks.push({ id: f.rule === 'config-invalid' ? 'config' : 'manifest', title: f.rule === 'config-invalid' ? 'Cairn config' : 'Install record', status: 'error', detail: f.message,
      fix: repair ? 'Repair moves it aside (kept next to it) and starts from the defaults; or fix it by hand, then check again.' : f.fix || 'Fix or remove the file, then check again.',
      ...(repair ? { action: 'repair-file', actionLabel: 'Repair…', repair } : {}) });
  }
  const node = doctor.node || {};
  checks.push(node.supported === false
    ? { id: 'node', title: 'Node.js', status: 'error', detail: `Version ${node.version || 'unknown'} is not supported.`, fix: node.message || `Install Node.js ${node.minimum || 'LTS'} or later, then check again.` }
    : { id: 'node', title: 'Node.js', status: 'ok', detail: `Version ${node.version || 'unknown'}${node.minimum ? ` (needs ${node.minimum} or later)` : ''}.` });

  const waiting = tools.filter((t) => t.state === 'not-installed');
  const ready = tools.filter((t) => t.configured && t.detected !== false);
  checks.push(waiting.length
    ? { id: 'tools', title: 'Your AI tools', status: 'warn', detail: `${waiting.map((t) => t.name).join(' and ')} ${waiting.length === 1 ? 'is' : 'are'} on this laptop without Cairn.`, fix: 'Apply Cairn to your tools. You see every file first.', action: 'install' }
    : ready.length
      ? { id: 'tools', title: 'Your AI tools', status: 'ok', detail: `${ready.map((t) => t.name).join(', ')} set up.` }
      : { id: 'tools', title: 'Your AI tools', status: 'warn', word: 'To do', detail: 'No AI tool found on this laptop yet. Cairn works inside one.', fix: 'Install Claude Code, the GitHub Copilot app, VS Code or Kiro, then check again.' });

  const drift = doctor.drift || { count: 0, files: [], checked: 0 };
  const blocks = doctor.installedBlocks || {};
  // Nothing installed yet: one honest "to do" row, never "All 0 files match" beside "N files would change".
  const nothingInstalled = !drift.checked && (blocks.manifest === false || !tools.some((t) => t.configured));
  if (nothingInstalled) {
    checks.push({ id: 'files', title: 'Installed files', status: 'info', word: 'To do', detail: 'Nothing installed yet.', fix: 'Preview the install, then apply it.', action: 'install' });
  } else if (drift.count > 0) {
    checks.push({ id: 'files', title: 'Installed files', status: 'warn', detail: `${plural(drift.count, 'file')} changed or missing since the last install.`, fix: 'Repair: reinstall them. Your edited copies are backed up first.', action: 'install', actionLabel: 'Repair…' });
  } else {
    checks.push({ id: 'files', title: 'Installed files', status: 'ok', detail: `All ${fmtInt(drift.checked)} files match what Cairn wrote.` });
  }
  if (blocks.manifest && blocks.intact === false) {
    checks.push({ id: 'blocks', title: 'Shared files', status: 'warn', detail: 'A Cairn block inside a shared file (for example copilot-instructions.md) was edited.', fix: 'Repair: reinstall writes the block again and keeps your other lines.', action: 'install', actionLabel: 'Repair…' });
  }
  if (pending.length && drift.count === 0 && !waiting.length && !nothingInstalled) {
    checks.push({ id: 'pending', title: 'Install up to date', status: 'warn', detail: `${plural(pending.length, 'file')} would change on the next install (new version or pack change).`, fix: 'Apply to your tools to bring them up to date.', action: 'install' });
  }

  const vault = doctor.vault || {};
  if (!vault.found && vault.missing) {
    // Configured but out of reach: name the place, never invite a "first" brain.
    const where = normPath(vault.missingPath || vault.path || '');
    checks.push({ id: 'vault', title: 'Brain folder', status: 'warn', detail: `Brain folder not found at ${where}. It may have moved, or sit on a drive that is not plugged in.`, fix: 'Plug the drive back in and check again, or connect the brain at its new place in Setup › Brain.', command: `cairn config set vault ${examplePath(platform)}`, action: 'vault', missing: true, path: where });
  } else if (!vault.found) {
    checks.push({ id: 'vault', title: 'Brain folder', status: 'warn', detail: 'No brain (Obsidian vault) found. The agents work, but cannot search your notes.', fix: 'Connect it in Setup › Brain, from GitHub or a folder on this laptop. No restart needed.', command: `cairn config set vault ${examplePath(platform)}`, action: 'vault' });
  } else if (vault.schemaVersion !== 2) {
    checks.push({ id: 'vault', title: 'Brain folder', status: 'warn', detail: `${normPath(vault.path)} uses schema ${vault.schemaVersion ?? 'unknown'}; Cairn expects 2.`, fix: 'Preview the migration, then apply it on a clean git tree.', command: 'cairn brain migrate --to 2' });
  } else {
    checks.push({ id: 'vault', title: 'Brain folder', status: 'ok', detail: `${normPath(vault.path)} (schema 2).` });
  }
  const sqlite = doctor.sqlite || {};
  checks.push(sqlite.fts5
    ? { id: 'search', title: 'Brain search index', status: 'ok', detail: 'SQLite full-text search is available.' }
    : { id: 'search', title: 'Brain search index', status: 'warn', detail: 'This Node.js has no SQLite full-text search, so brain search is slower.', fix: 'Update Node.js to the version cairn doctor asks for.' });
  const git = doctor.git || {};
  checks.push(git.available
    ? { id: 'git', title: 'Git', status: 'ok', detail: `${String(git.version || 'Installed').replace(/^git version\s*/i, 'Version ')}.` }
    : { id: 'git', title: 'Git', status: 'warn', detail: 'Git is not installed.', fix: `${gitInstallHint(platform)} Updates and brain backup need it.` });
  const backup = doctor.backup || {};
  checks.push(backupCheck(backup));
  return checks;
}

const RANK = { error: 0, warn: 1, info: 2, ok: 3 };
export const worst = (checks) => checks.reduce((w, c) => (RANK[c.status] < RANK[w] ? c.status : w), 'ok');

function budgetModel(budget) {
  if (!budget || !Array.isArray(budget.harnesses)) return { available: false, rows: [], limit: ALWAYS_LOADED_LIMIT };
  const limit = (budget.budgets && budget.budgets.alwaysLoaded) || ALWAYS_LOADED_LIMIT;
  const rows = budget.harnesses.filter((h) => h.alwaysLoaded).map((h) => {
    const a = h.alwaysLoaded;
    const lim = a.limit || limit;
    return {
      harness: h.harness, tool: h.harness === 'copilot' ? 'Copilot app and VS Code' : h.harness === 'kiro' ? 'Kiro' : h.harness === 'claude-code' ? 'Claude Code' : h.harness,
      words: a.words, limit: lim, ratio: lim ? a.words / lim : 0, status: a.status === 'ok' && a.words <= lim ? 'ok' : 'warn',
      parts: [h.instructions && { label: 'instructions', words: h.instructions.words, limit: h.instructions.limit }, h.coordinator && { label: 'coordinator', words: h.coordinator.words, limit: h.coordinator.limit }].filter(Boolean),
    };
  });
  return { available: true, rows, limit, findings: (budget.findings || []).length };
}

// Only the tools on this laptop: Kiro's always-loaded words mean nothing without Kiro.
function presentBudget(b, facts) {
  if (!b || !b.available || !facts.known || !Array.isArray(b.rows)) return b;
  const readers = { copilot: ['copilot', 'vscode'], kiro: ['kiro'], 'claude-code': ['claude-code'] };
  const copilotName = facts.present.includes('copilot') && facts.present.includes('vscode') ? 'Copilot app and VS Code' : facts.present.includes('vscode') ? 'VS Code' : 'Copilot app';
  return { ...b, rows: b.rows.filter((r) => (readers[r.harness] || [r.harness]).some((id) => facts.present.includes(id))).map((r) => (r.harness === 'copilot' ? { ...r, tool: copilotName } : r)) };
}

const KNOWN_NOTE = /^(Sample data|vscode renders no files of its own)/i;

/**
 * setupModel(installData, { notes, version }) -> {
 *   tools[], packs[], checks[], status, counts, drift{count, checked, files[]}, pending[], skipped[], budget,
 *   installed, vaultFound, firstRun, headline{tone, text}, notes[], version }
 */
export function setupModel(d = {}, { notes = [], version = null } = {}) {
  const doctor = d.doctor || null;
  const harnesses = d.harnesses || [];
  const pending = ((d.pending && d.pending.changed) || []).map((c) => (typeof c === 'string' ? { path: c, action: 'update' } : c));
  const skipped = ((d.pending && d.pending.skipped) || []).map((s) => ({ path: normPath(s.path), reason: s.reason || s.action || 'skipped' }));
  const driftFiles = ((doctor && doctor.drift && doctor.drift.files) || (d.drift && d.drift.drifted) || []).map((f) => ({ path: normPath(f.path || f), status: f.status || 'changed' }));
  const facts = toolsFacts(doctor);
  const byId = Object.fromEntries(TOOLS.map((def) => [def.id, toolModel(def, { doctor, harnesses, pending, drifted: driftFiles })]));
  // Present tools first, the lead tool on top; tools not on this laptop after them (Setup folds those away).
  const listed = facts.known ? [...facts.present, ...leadSort(facts.absent)] : [];
  // A tool an older doctor report does not list stays, as "not checked".
  const order = [...listed, ...TOOLS.map((def) => def.id).filter((id) => !listed.includes(id))];
  const tools = order.filter((id) => byId[id]).map((id) => {
    const t = byId[id];
    // VS Code reads the Copilot files; when the Copilot app is not here, VS Code is their only reader.
    const shares = t.shares && facts.known && !facts.present.includes(t.shares) ? null : t.shares;
    const items = t.shares && !shares ? byId[t.shares].items : t.items;
    return { ...t, shares, items, lead: facts.lead === id && facts.present.length > 1 };
  });
  const checks = healthChecks(doctor, { pending, tools });
  const checked = (d.drift && d.drift.checked) || (doctor && doctor.drift && doctor.drift.checked) || 0;
  const installed = checked > 0 || tools.some((t) => t.configured);
  const vaultFound = !!(doctor && doctor.vault && doctor.vault.found);
  const status = doctor ? worst(checks) : 'unknown';
  const counts = { ok: 0, warn: 0, error: 0, info: 0 };
  checks.forEach((c) => { counts[c.status] += 1; });
  const toFix = counts.error + counts.warn;
  // Only tools really found get a row; a tool the report does not list is not on the laptop as far as we know.
  const shown = facts.known ? tools.filter((t) => t.detected === true) : tools;
  const notShown = facts.known ? tools.filter((t) => t.detected !== true) : [];
  const ready = shown.filter((t) => t.state === 'ready').length;
  const found = facts.known ? (shown.length ? `Cairn found ${listPhrase(shown.map((t) => t.name))}.` : 'Cairn found no AI tool on this laptop yet.') : '';
  const lead = (t) => `${found ? `${found} ` : ''}${t}`;
  const headline = facts.known && !shown.length
    ? { tone: 'warn', text: lead('Install Claude Code, the GitHub Copilot app, VS Code or Kiro, then check again.') }
    : !installed
      ? { tone: 'info', text: lead(`Cairn is not installed in ${shown.length === 1 ? 'it' : 'them'} yet: about five minutes, every file shown first.`) }
      : counts.error
        ? { tone: 'error', text: lead(`Something blocks Cairn: ${checks.find((c) => c.status === 'error').title}. See Health.`) }
        : toFix
          ? { tone: 'warn', text: lead(`${toFix === 1 ? 'One thing' : `${toFix} things`} to look at, each with a one-line fix.`) }
          : { tone: 'ok', text: lead(`Everything is set up and healthy${ready ? `: ${ready === 1 ? '1 tool' : `${ready} tools`} ready` : ''}.`) };
  return {
    version, tools, packs: packsModel(d.packs, d.budget), checks, status, counts,
    toolFacts: facts, lead: tools.find((t) => t.lead) || null,
    shownTools: shown, absentTools: notShown.filter((t) => !t.ignored), ignoredTools: notShown.filter((t) => t.ignored),
    absentText: notShown.filter((t) => !t.ignored).length ? `Not on this laptop: ${listPhrase(notShown.filter((t) => !t.ignored).map((t) => t.name))}.` : null,
    drift: { count: driftFiles.length, checked, files: driftFiles },
    pending: pending.map((c) => ({ path: normPath(c.path), action: c.action || 'update' })), skipped,
    budget: presentBudget(budgetModel(d.budget), facts), installed, vaultFound, firstRun: !installed || !vaultFound, headline,
    // An unreadable config or manifest already has its own Health row: its echoes (every tool that could not
    // render because of it) fold into that row instead of repeating it five times under "Also reported".
    notes: notes.filter((n) => !KNOWN_NOTE.test(n) && !(checks.some((c) => c.id === 'config' || c.id === 'manifest') && /\b(config|manifest)\.json is not valid JSON|Config unreadable/.test(n))),
  };
}

/* ---------- Previews and results of Setup actions ---------- */

const VERB = { create: 'Creates', update: 'Updates', delete: 'Removes', remove: 'Removes' };
const GROUP = {
  copilot: { title: 'Copilot app and VS Code', home: '~/.copilot', order: 0 },
  kiro: { title: 'Kiro', home: '~/.kiro', order: 1 },
  'claude-code': { title: 'Claude Code', home: '~/.claude', order: 1.5 },
  codex: { title: 'Codex', home: '~/.codex', order: 1.7 },
  vscode: { title: 'VS Code settings', home: 'Code/User', order: 2 },
  other: { title: 'Other files', home: '', order: 3 },
  cairn: { title: 'Cairn’s own copies', home: '~/.cairn', order: 4, internal: true },
};

// The tool folder a path sits in (".../.copilot", ".../.cairn"), else the fixed label of its group.
const GROUP_DIR = { copilot: /^(.*?\/\.copilot)(\/|$)/, kiro: /^(.*?\/\.kiro)(\/|$)/, 'claude-code': /^(.*?\/\.claude)(\/|$)/, codex: /^(.*?\/\.codex)(\/|$)/, cairn: /^(.*?\/\.cairn)(\/|$)/i };
function groupHome(tool, path) {
  const m = GROUP_DIR[tool] && GROUP_DIR[tool].exec(path);
  return m ? m[1] : (GROUP[tool] || GROUP.other).home;
}

/** Changed paths -> groups per tool; Cairn's internal copies come last and are marked internal. */
export function groupChanges(changed = []) {
  const groups = new Map();
  for (const c of changed) {
    const path = normPath(typeof c === 'string' ? c : c.path);
    const action = (typeof c === 'string' ? 'update' : c.action) || 'update';
    const tool = toolOfPath(path);
    // The header names the folder really written ("/tmp/demo/home/.copilot" under --home), not a fixed "~/.copilot".
    if (!groups.has(tool)) groups.set(tool, { id: tool, ...GROUP[tool], home: groupHome(tool, path), items: [] });
    groups.get(tool).items.push({ path, action, verb: (c && c.verb) || VERB[action] || 'Changes', edited: !!(c && c.note) });
  }
  return [...groups.values()].sort((a, b) => a.order - b.order);
}

/**
 * previewSetup(action, data, { notes, pack, mock }) -> { summary, groups[], toolFiles, internalFiles, edited,
 *   skipped[], facts[], warning, command, empty, packsAfter }
 */
export function previewSetup(action, data = {}, { notes = [], pack = null, mock = false, packsAfter: expected = null, tool = null, toolName = null } = {}) {
  if (action === 'uninstall') return previewUninstall(data, { notes, mock, tool, toolName });
  if (action === 'doctor-fix') return previewDoctorFix(data, { notes, mock });
  if (action === 'support-report') return previewSupportReport(data, { notes, mock });
  if (action === 'tool-ignore') return previewToolIgnore(data, { notes, mock, tool, toolName });
  const isPack = action === 'pack-enable' || action === 'pack-disable';
  const plan = isPack ? (data.plan || {}) : null;
  const res = isPack ? ((plan && plan.install) || {}) : (data.result || {});
  const changed = res.changed || [];
  const groups = groupChanges(changed);
  const internalFiles = groups.filter((g) => g.internal).reduce((n, g) => n + g.items.length, 0);
  const toolFiles = changed.length - internalFiles;
  const edited = groups.flatMap((g) => g.items).filter((i) => i.edited).length;
  const skipped = (res.skipped || []).map((s) => ({ path: normPath(s.path), reason: s.reason || s.action || 'skipped' }));
  const otherNotes = notes.filter((n) => !/^install (would )?skip/.test(n) && !/^Sample data/i.test(n));
  const facts = [];
  if (changed.length) facts.push({ icon: 'undo', text: 'Every file that changes is backed up first in ~/.cairn/backups. To undo, run cairn rollback in a terminal.' });
  if (edited) facts.push({ icon: 'alert', text: `${plural(edited, 'file')} you edited by hand will be replaced. Your version stays in the backup.` });
  facts.push({ icon: 'arrowRight', text: 'Then start a new session in your tool: open sessions do not load the change.' });
  let summary;
  let warning = null;
  let command = 'cairn install --apply';
  let packsAfter = null;
  if (isPack) {
    const on = action === 'pack-enable';
    const name = (pack && pack.name) || plan.pack;
    const title = (pack && pack.title) || (PACK_INFO[name] && PACK_INFO[name].title) || name;
    packsAfter = expected || plan.packs || null;
    summary = `${on ? 'Turns on' : 'Turns off'} ${title} and applies the install: ${changed.length ? `${plural(toolFiles, 'file')} your tools read${internalFiles ? `, plus ${fmtInt(internalFiles)} of Cairn’s own copies` : ''}.` : 'no file changes, only the pack list.'}`;
    command = `cairn pack ${on ? 'enable' : 'disable'} ${name}`;
    facts.unshift({ icon: 'pack', text: `Cairn saves the pack list in ~/.cairn/config.json, then runs the install for you.${packsAfter ? ` Packs after: ${packsAfter.join(', ') || 'none'}.` : ''}` });
    if (!on && pack && pack.words) facts.push({ icon: 'info', text: `About ${fmtInt(pack.words)} fewer always-loaded words on every message.` });
    if (on) facts.push({ icon: 'info', text: 'The always-loaded budget is measured again after the install.' });
    if (!on && pack && pack.offWarning) warning = pack.offWarning;
  } else {
    summary = changed.length
      ? `Writes ${plural(toolFiles, 'file')} your tools read${internalFiles ? `, plus ${fmtInt(internalFiles)} of Cairn’s own copies` : ''}.`
      : 'Everything is already installed and up to date. Nothing would change.';
  }
  if (mock) otherNotes.unshift('Sample preview: the file list is an example.');
  return { summary, groups, toolFiles, internalFiles, edited, skipped, facts, warning, command, empty: !isPack && changed.length === 0, packsAfter, notes: otherNotes };
}

const TOOL_NAME = Object.fromEntries(TOOLS.map((t) => [t.id, t.name]));
const UNINSTALL_VERB = { file: 'Deletes', block: 'Edits', 'mcp entry': 'Edits', setting: 'Edits', state: 'Updates' };
const sampleNote = (mock, list) => (mock ? ['Sample preview: the list is an example.', ...list] : list);

/** Uninstall from one tool: the exact files, blocks and MCP entries, what is kept and why. */
export function previewUninstall(data = {}, { notes = [], mock = false, tool = null, toolName = null } = {}) {
  const plan = data.plan || {};
  const id = tool || plan.tool || null;
  const name = toolName || TOOL_NAME[id] || id || 'this tool';
  const mine = (i) => !id || i.tool === id || i.tool === 'install';
  const remove = (plan.remove || []).filter(mine);
  const own = remove.filter((i) => i.tool !== 'install');
  const groups = groupChanges(remove.map((i) => ({ path: i.path, action: 'remove', verb: UNINSTALL_VERB[i.kind] || 'Removes' })));
  const skipped = (plan.keep || []).filter(mine).map((k) => ({ path: normPath(k.path), reason: k.reason || 'kept' }));
  const edits = own.filter((i) => i.kind !== 'file').length;
  const facts = [
    { icon: 'undo', text: 'Every file that changes is backed up first in ~/.cairn/backups. To put it back, run cairn rollback in a terminal.' },
    ...(edits ? [{ icon: 'edit', text: `${plural(edits, 'file')} you share with ${name} ${edits === 1 ? 'is' : 'are'} edited, not deleted: only Cairn’s block or its cairn MCP entry comes out, the rest stays.` }] : []),
    { icon: 'shield', text: `Only ${name} changes. Your other tools, your brains, packs and ~/.cairn/config.json are never touched.` },
    { icon: 'arrowRight', text: `${name} itself stays installed. Start a new session in it: open sessions keep what they loaded.` },
  ];
  return {
    summary: own.length ? `Takes Cairn out of ${name}: ${plural(own.length, 'item')} in ${plural(new Set(own.map((i) => i.path)).size, 'file')}.` : `Cairn has nothing installed in ${name}.`,
    groups, toolFiles: own.length, internalFiles: remove.length - own.length, edited: 0, skipped, facts, warning: null,
    command: id ? `cairn uninstall --tool ${id} --apply` : data.command, empty: own.length === 0, emptyVerb: 'Nothing to remove', emptyText: `Cairn has nothing installed in ${name}.`,
    skippedTitle: `${plural(skipped.length, 'item')} will be kept`, skippedNote: 'Cairn removes only what it wrote and you did not change. Delete these by hand if you want them gone.',
    lists: [], packsAfter: null, notes: sampleNote(mock, notes.filter((n) => !/^Sample data/i.test(n))),
  };
}

/** doctor --fix: the safe steps (what each fixes, writes, downloads) and what is left for you. */
export function previewDoctorFix(data = {}, { notes = [], mock = false } = {}) {
  const plan = data.plan || {};
  const steps = plan.steps || [];
  const manual = plan.manual || [];
  const fixed = steps.reduce((n, s) => n + (s.fixes || []).length, 0);
  const lists = [];
  if (steps.length) {
    lists.push({ id: 'steps', title: 'Runs one by one', items: steps.map((s) => ({ head: s.title, code: s.command, badge: s.network ? 'Downloads' : null,
      text: (s.fixes || []).map((f) => f.message).join(' '), sub: `Writes ${String(s.writes || '').replace(/`/g, '')}.${s.networkNote ? ` It ${s.networkNote}.` : ''}` })) });
  }
  if (manual.length) {
    lists.push({ id: 'manual', title: 'Left for you', items: manual.map((m) => ({ head: m.message, text: m.fix || '', sub: m.why ? cap(m.why) : '' })) });
  }
  const facts = [];
  if (steps.some((s) => s.id === 'install-apply')) facts.push({ icon: 'undo', text: 'The install backs up every file it changes in ~/.cairn/backups; cairn rollback puts them back.' });
  if (steps.some((s) => s.network)) facts.push({ icon: 'external', text: 'One step downloads pinned packs with git. No paid service is called.' });
  facts.push({ icon: 'info', text: 'Only Cairn’s own commands run, from a fixed list. Anything else is left for you, with the reason.' });
  return {
    summary: steps.length
      ? `${plural(steps.length, 'safe fix', 'safe fixes')} for ${plural(fixed, 'finding')}${manual.length ? `; ${plural(manual.length, 'finding')} left for you` : ''}.`
      : manual.length ? `No finding has a safe automatic fix. ${plural(manual.length, 'finding')} left for you, below.` : 'Nothing to fix: the doctor found nothing.',
    groups: [], toolFiles: 0, internalFiles: 0, edited: 0, skipped: [], facts, warning: null, command: data.command || 'cairn doctor --fix --apply',
    empty: steps.length === 0, emptyVerb: 'Nothing to fix automatically', emptyText: null, lists, packsAfter: null, notes: sampleNote(mock, notes.filter((n) => !/^Sample data/i.test(n))),
  };
}

/** Support report: where the file goes, what it holds, what it never holds. */
export function previewSupportReport(data = {}, { notes = [], mock = false } = {}) {
  const plan = data.plan || {};
  return {
    summary: `Writes one file on this laptop, in ${plan.where || '~/.cairn/support'}. Nothing is sent: you choose whether to share it.`,
    groups: [], toolFiles: 0, internalFiles: 0, edited: 0, skipped: [], warning: null, command: data.command || 'cairn doctor --report',
    facts: [{ icon: 'eye', text: 'Read it before you share it: only you know what else in it is private.' }],
    empty: false, emptyText: null,
    lists: [{ id: 'holds', title: 'What it holds', items: (plan.contains || []).map((t) => ({ text: t })) }, { id: 'never', title: 'How it stays safe', items: (plan.never || []).map((t) => ({ text: t })) }],
    packsAfter: null, notes: sampleNote(mock, notes.filter((n) => !/^Sample data/i.test(n))),
  };
}

/** Leave a tool alone, or use it again: one setting, nothing removed now. */
export function previewToolIgnore(data = {}, { notes = [], mock = false, tool = null, toolName = null } = {}) {
  const name = toolName || TOOL_NAME[tool] || tool || 'this tool';
  const off = (data.ignored || []).includes(tool);
  return {
    summary: off
      ? `Cairn stops using ${name}: no agents, skills or MCP server there, and it leaves Home, Usage, sessions and the brief. ${name} itself is not touched.`
      : `Cairn uses ${name} again: it comes back to Setup, Home and Usage, and Apply to my tools… installs Cairn there.`,
    groups: [], toolFiles: 0, internalFiles: 0, edited: 0, skipped: [], warning: null, command: data.command || 'cairn config set ignoredTools',
    lists: off && data.remove && data.remove.length ? [{ id: 'remove', title: 'Files taken out', items: data.remove.map((p) => ({ code: normPath(p) })) }] : [],
    facts: off
      ? [{ icon: 'info', text: 'Saved in ~/.cairn/config.json, so every later install respects it.' },
        (data.remove && data.remove.length
          ? { icon: 'minus', text: `Cairn takes out the ${plural(data.remove.length, 'file')} it wrote for ${name} now; a file you edited by hand is kept.` }
          : { icon: 'minus', text: `Cairn has no file installed for ${name}.` })]
      : [{ icon: 'info', text: 'Saved in ~/.cairn/config.json. Nothing is installed until you apply.' }],
    empty: false, emptyText: null,
    packsAfter: null, notes: sampleNote(mock, notes.filter((n) => !/^Sample data/i.test(n))),
  };
}

// What each redaction count means, said plainly ("225 home" read like a typo).
const word = (n, one, many) => (Number(n) === 1 ? one : many);
const REDACTED_LABELS = {
  secrets: (n) => word(n, 'secret', 'secrets'),
  emails: (n) => word(n, 'email address', 'email addresses'),
  names: (n) => word(n, 'brain, pack or agent name', 'brain, pack and agent names'),
  cairnHome: (n) => word(n, 'Cairn folder path', 'Cairn folder paths'),
  home: (n) => word(n, 'home folder path', 'home folder paths'),
  username: (n) => word(n, 'user name', 'user names'),
  machine: (n) => word(n, 'computer name', 'computer names'),
};

/** Support report written: { path, file, size, redacted[] , contains[] } for the drawer. */
export function supportResult(data = {}) {
  const r = data.result || {};
  const counts = (r.redaction && r.redaction.counts) || {};
  const redacted = Object.entries(counts).filter(([, n]) => n > 0).map(([kind, n]) => `${fmtInt(n)} ${REDACTED_LABELS[kind] ? REDACTED_LABELS[kind](n) : kind}`);
  const kb = Number(r.bytes) > 0 ? Math.max(1, Math.round(Number(r.bytes) / 1024)) : null;
  const path = r.path ? normPath(r.path) : null;
  const file = path ? path.split('/').pop() : null;
  return { path, file, size: kb ? `${fmtInt(kb)} KB` : null, redacted, contains: r.contains || [] };
}

const VERIFY_KIND = { ok: 'ok', warn: 'needs', fail: 'problem' };
const VERIFY_CHECK = { installed: 'Installed', agents: 'Agents', coordinator: 'Coordinator roster', mcp: 'MCP server', models: 'Models per tier', drift: 'Unchanged since the install' };
/** cairn verify for one tool -> { tone, title, rows[] } for the drawer. */
export function verifyModel(result = {}, tool = null, toolName = null) {
  const t = ((result && result.tools) || []).find((x) => !tool || x.id === tool) || null;
  const name = toolName || TOOL_NAME[tool] || (t && t.name) || tool || 'This tool';
  if (!t) return { tone: 'neutral', title: `${name}: nothing to verify`, rows: [] };
  const rows = (t.checks || []).map((c, i) => ({ id: `${c.check}-${i}`, status: c.status, kind: VERIFY_KIND[c.status] || 'info', check: VERIFY_CHECK[c.check] || cap(String(c.check || '')), message: c.message, fix: c.status === 'ok' ? null : c.fix || null }));
  const fails = rows.filter((r) => r.status === 'fail').length;
  const warns = rows.filter((r) => r.status === 'warn').length;
  if (!t.installed) return { tone: 'neutral', title: `Cairn is not installed in ${name}`, rows };
  return { tone: fails ? 'error' : warns ? 'warn' : 'ok',
    title: fails ? `${name}: ${plural(fails, 'check')} failed` : warns ? `${name}: ${plural(warns, 'check')} to look at` : `${name} sees everything Cairn installed`, rows };
}

/** Summary of a doctor report for a toast: { tone, title, body }. */
export function doctorSummary(report) {
  if (!report || !report.node) return { tone: (report && report.tone) || 'ok', title: (report && report.message) || 'Setup checked' };
  const tools = TOOLS.map((def) => toolModel(def, { doctor: report, harnesses: [], pending: [], drifted: [] }));
  const checks = healthChecks(report, { tools });
  const bad = checks.filter((c) => c.status === 'error' || c.status === 'warn');
  if (!bad.length) return { tone: 'ok', title: 'Setup checked: everything is fine', body: `${checks.length} checks passed or optional.` };
  return { tone: checks.some((c) => c.status === 'error') ? 'error' : 'warn', title: `Setup checked: ${bad.length === 1 ? '1 thing' : `${bad.length} things`} to look at`, body: bad.map((c) => c.title).join(', ') };
}

/** Toast for an applied install or pack toggle: { tone, title, body }. */
export function resultSetup(action, data = {}, { tool = null, toolName = null } = {}) {
  const r = data.result || {};
  if (r.message) return { tone: r.tone || 'ok', title: r.message };
  if (action === 'pack-enable' || action === 'pack-disable') {
    const title = (PACK_INFO[r.pack] && PACK_INFO[r.pack].title) || r.pack || 'Pack';
    const inst = r.install || {};
    const n = (inst.changed || []).length;
    return { tone: 'ok', title: `${title} turned ${r.enabled ? 'on' : 'off'}`, body: `${n ? `${plural(n, 'file')} written${inst.backup ? `; backup ${inst.backup}` : ''}.` : 'No file changed.'} Start a new session in your tool to load it.` };
  }
  if (action === 'install') {
    const n = (r.changed || []).length;
    const skipped = (r.skipped || []).length;
    if (!n) return { tone: 'ok', title: 'Nothing to install', body: 'Your tools already had the latest files.' };
    return { tone: skipped ? 'warn' : 'ok', title: `Installed: ${plural(n, 'file')} written`, body: `${r.backup ? `Backup ${r.backup} kept; undo with cairn rollback. ` : ''}${skipped ? `${plural(skipped, 'file')} skipped (see Setup). ` : ''}Start a new session in your tool.` };
  }
  if (action === 'uninstall') {
    const id = tool || r.tool;
    const n = (r.removed || []).filter((i) => i.tool === id).length;
    const name = toolName || TOOL_NAME[id] || id || 'the tool';
    const kept = (r.keep || []).filter((i) => i.tool === id).length;
    return { tone: kept ? 'warn' : 'ok', title: n ? `Cairn removed from ${name}` : `Nothing removed from ${name}`,
      body: `${n ? `${plural(n, 'item')} removed. ` : ''}${r.backup ? `Backup ${r.backup}: cairn rollback puts it back. ` : ''}${kept ? `${plural(kept, 'item')} kept (edited by you).` : ''}`.trim() };
  }
  if (action === 'tool-ignore') {
    const id = tool || null;
    const name = toolName || TOOL_NAME[id] || id || 'the tool';
    const off = (data.ignored || r.ignored || []).includes(id);
    return off
      ? { tone: 'ok', title: `Cairn leaves ${name} alone`, body: 'It is left out of Home, Usage and every install. Files Cairn wrote there before go at the next install (with a backup); Remove… takes them out now.' }
      : { tone: 'ok', title: `${name} is used again`, body: 'Apply to my tools… installs Cairn there.' };
  }
  if (action === 'doctor-fix') {
    const results = r.results || [];
    const failed = results.filter((x) => x.status === 'failed').length;
    const after = r.after || {};
    return { tone: failed ? 'error' : after.manual ? 'warn' : 'ok', title: failed ? `${plural(failed, 'fix', 'fixes')} failed` : `${plural(results.length, 'fix', 'fixes')} done`,
      body: `${after.manual ? `${plural(after.manual, 'finding')} left for you: see Health.` : 'Health is checked again.'}` };
  }
  return { tone: 'ok', title: 'Done' };
}

/**
 * updateModel({ status: 'idle'|'running'|'done'|'error', result?, error? }, version) ->
 * { tone, title, body, current, available, changelog[], how }
 */
export function updateModel(state = { status: 'idle' }, version = null) {
  const r = state.result || null;
  const current = (r && r.current) || version;
  if (state.status === 'error') {
    return { tone: 'neutral', title: 'Could not compare versions', body: String((state.error && state.error.message) || 'The check did not finish.').replace(/^Refused: /, ''), current, available: null, changelog: [], how: 'cairn update --check', canApply: false, incoming: [] };
  }
  if (!r) return { tone: 'neutral', title: state.status === 'running' ? 'Checking…' : 'Not checked in this session', body: 'Asks the git upstream of your Cairn clone for newer versions (git fetch). Nothing changes until you update.', current, available: null, changelog: [], how: null, canApply: false, incoming: [] };
  if (r.message) return { tone: r.tone || 'ok', title: r.message, body: r.hint || '', current, available: null, changelog: [], how: null, canApply: false, incoming: [] };
  const changelog = (r.changelog || []).map((c) => ({ version: c.version, date: c.date || null, lines: String(c.changes || '').split('\n').map((l) => l.replace(/^[-*]\s*/, '').trim()).filter(Boolean).slice(0, 6) }));
  if (r.applied && r.restart === 'automatic') {
    return { tone: 'ok', title: `Updated${r.available ? ` to ${r.available}` : ''}: Cairn is restarting`, body: 'Your Cairn clone was fast-forwarded and your tools reinstalled with a backup. Cairn restarts on the new version and this page reloads by itself. Undo the install with cairn rollback.',
      current: r.from || r.current, available: r.available, changelog: [], how: null, canApply: false, incoming: [] };
  }
  if (r.applied) {
    return { tone: 'ok', title: `Updated${r.available ? ` to ${r.available}` : ''}: restart Cairn`, body: 'Your Cairn clone was fast-forwarded and your tools reinstalled with a backup. This window still runs the old version: restart Cairn (if you started it with cairn hub in a terminal: Ctrl+C, then cairn hub again). Undo the install with cairn rollback.',
      current: r.from || r.current, available: r.available, changelog: [], how: 'cairn hub', canApply: false, incoming: [] };
  }
  const incoming = (r.incoming || []).map((c) => ({ id: c.id, subject: c.subject }));
  if (r.update) {
    const behind = r.behind ? ` ${plural(r.behind, 'change')} behind ${r.upstream || 'upstream'}.` : '';
    const blocked = (r.ahead > 0 ? ` Your clone also has ${plural(r.ahead, 'commit')} the upstream does not: push or move them before updating.` : '')
      + (r.clean === false ? ' Your clone also has uncommitted changes: commit or stash them (git stash push -u) before updating.' : '');
    return {
      tone: 'info', title: r.available && r.available !== r.current ? `Version ${r.available} is available` : 'Newer changes are available',
      body: `You run ${r.current}.${behind} Updating fast-forwards your Cairn copy (only a fast-forward, never a merge), then reinstalls with a backup.${blocked}`,
      current: r.current, available: r.available, changelog, how: 'cairn update --apply', incoming,
      canApply: !!(r.behind > 0 && !(r.ahead > 0) && r.clean !== false && r.upstreamCommit), target: r.upstreamCommit || null,
    };
  }
  return {
    tone: 'ok', title: 'You have the latest version', body: `${r.current} matches ${r.fetched ? 'the upstream, fetched just now' : `the copy fetched last${r.offline ? ' (from the update manifest)' : ''}`}.`,
    current: r.current, available: r.available, changelog: [], how: null, canApply: false, incoming: [],
  };
}

/* The first-run journey lives in lib/model.mjs (onboarding): one step list for Home and Setup. */

/* ---------- Sample-data mode: make applied actions visible in the mock install ---------- */

/** Mock /api/install after an install apply: every detected tool configured, nothing pending. */
export function mockAfterInstall(env) {
  const d = structuredClone(env.data);
  const total = (d.harnesses || []).reduce((n, h) => n + Object.values(h.counts || {}).reduce((a, b) => a + b, 0), 0) || 1;
  if (d.doctor) {
    d.doctor.tools = (d.doctor.tools || []).map((t) => ({ ...t, configured: true, status: 'installed' }));
    d.doctor.drift = { count: 0, files: [], checked: total };
    d.doctor.installedBlocks = { ...(d.doctor.installedBlocks || {}), manifest: true, intact: true };
  }
  d.drift = { checked: total, drifted: [] };
  d.pending = { changed: [], skipped: [] };
  return { ...env, data: d };
}

/** Mock /api/install after a pack toggle. */
export function mockAfterPack(env, name, enabled) {
  const d = structuredClone(env.data);
  d.packs.available = d.packs.available.map((p) => (p.name === name ? { ...p, enabled } : p));
  d.packs.enabled = d.packs.available.filter((p) => p.enabled).map((p) => p.name);
  return { ...env, data: d };
}

/* ---------- Packs you add from a repository (pack-add, pack-update, pack-remove) ---------- */

const KINDS = { agents: 'agents', skills: 'skills', instructions: 'rules', mcp: 'MCP servers', branding: 'branding', modes: 'coordinator modes', recipes: 'recipes', hooks: 'hooks' };

/**
 * packSourcePreview(action, data) -> { summary, facts[], warnings[], pin, command, id }
 * `data` is the preview envelope data ({ plan, command }). Pure: the dialog draws it as is.
 */
export function packSourcePreview(action, data = {}) {
  const plan = data.plan || {};
  const command = data.command || null;
  const warnings = (plan.findings || []).filter((f) => f.severity === 'warn').map((f) => f.message);
  if (action === 'pack-remove') {
    return { id: plan.removed, command, warnings: [], pin: null,
      summary: `Removes ${plan.removed}${plan.version ? ` ${plan.version}` : ''} and its pin. Nothing else changes: the pack is already off.`,
      facts: [{ icon: 'minus', text: `Deletes ~/.cairn/packs/${plan.removed} and its line in ~/.cairn/packs.lock.json.` },
        { icon: 'undo', text: 'To get it back, add it again from its repository.' }] };
  }
  const pack = (action === 'pack-add' ? plan.added : plan.updated) || {};
  const counts = [
    pack.agents && pack.agents.length ? plural(pack.agents.length, 'agent') : null,
    pack.skills && pack.skills.length ? plural(pack.skills.length, 'skill') : null,
    ...Object.keys(pack.contributes || {}).filter((k) => k !== 'agents' && k !== 'skills').map((k) => KINDS[k] || k),
  ].filter(Boolean);
  const pin = { id: pack.id, version: pack.version, sha256: pack.sha256, ref: (plan.to && plan.to.ref) || plan.ref || null, commit: (plan.to && plan.to.commit) || plan.commit || null };
  const facts = [
    { icon: 'shield', text: 'Checked against the pack contract: nothing in it replaces Cairn’s rules, and nothing from it is run.' },
    { icon: 'pack', text: `Pinned by version and content hash in ~/.cairn/packs.lock.json${pin.commit ? ` (commit ${pin.commit.slice(0, 12)})` : ''}. If the files change later, Cairn stops loading it until you update it.` },
  ];
  // What the pack can make your tools do (core/pack-source/capabilities.mjs): every capability for an add,
  // what an update adds or drops. `grew`: confirming the update is the user's OK for what it adds.
  const caps = data.capabilities || {};
  const capabilities = action === 'pack-add' ? { list: caps.facts || [], added: [], removed: [], grew: false }
    : { list: [], added: caps.added || [], removed: caps.removed || [], grew: Boolean(caps.grew) };
  if (action === 'pack-add') {
    if (plan.layer === 'org') facts.push({ icon: 'info', text: 'Added as an organization pack: its rules sit above community packs and below Cairn core.' });
    facts.push({ icon: 'arrowRight', text: 'It is added turned off. Turn it on with its switch: you see the files it writes first.' });
    return { id: pack.id, command, warnings, pin, facts, capabilities,
      summary: `${pack.title || pack.id} ${pack.version || ''} meets the pack contract${counts.length ? `: ${counts.join(', ')}` : ''}.`.replace(/\s+/g, ' ') };
  }
  const from = plan.from || {};
  const to = plan.to || {};
  facts.push({ icon: 'arrowRight', text: plan.changed ? 'If the pack is on, Cairn installs it again for your tools, with a backup.' : 'The content is the same: only the pin is refreshed.' });
  if (capabilities.grew) warnings.unshift('This version can do more than the one installed (listed below). Update only if you trust what it adds.');
  return { id: pack.id, command, warnings, pin, facts, capabilities,
    summary: plan.changed ? `Moves ${pack.id} from ${from.version}${from.ref ? ` (${from.ref})` : ''} to ${to.version}${to.ref ? ` (${to.ref})` : ''}.` : `${pack.id} is already at ${to.version}${to.ref ? ` (${to.ref})` : ''}: nothing new.` };
}

/** Toast after pack-add, pack-update or pack-remove: { tone, title, body }. */
export function packSourceResult(action, data = {}) {
  const r = data.result || {};
  if (action === 'pack-remove') return { tone: 'ok', title: `${r.removed} removed`, body: 'Its folder and its pin are gone.' };
  if (action === 'pack-add') {
    const p = r.added || {};
    return { tone: 'ok', title: `${p.title || p.id} added`, body: `Pinned at ${p.version}${r.ref ? ` (${r.ref})` : ''}. It is off: turn it on in Packs to install it for your tools.` };
  }
  const p = r.updated || {};
  const n = r.install ? (r.install.changed || []).length : 0;
  return { tone: 'ok', title: r.changed ? `${p.id} updated to ${p.version}` : `${p.id} already up to date`,
    body: r.install ? `${plural(n, 'file')} installed again; start a new session in your tool.` : r.changed ? 'Turn it on in Packs to install it.' : 'Nothing changed.' };
}

/* ---------- Setup sub-navigation ---------- */

export const SETUP_SECTIONS = ['start', 'tools', 'brain', 'packs', 'health', 'updates'];

/**
 * setupSections(m, { journey, showJourney, version }) -> [{ id, label, meta, kind }] for the sticky section nav.
 * `kind` is a Waymark kind (ok, needs, problem, pending, info). Get started is listed only while it shows.
 */
export function setupSections(m, { journey = null, showJourney = false } = {}) {
  const shown = m.shownTools || [];
  const toolsKnown = !!(m.toolFacts && m.toolFacts.known);
  const notReady = shown.filter((t) => t.state !== 'ready').length;
  const on = m.packs.filter((p) => p.enabled).length;
  const packUpdates = m.packs.filter((p) => p.update && p.update.available).length;
  const toFix = m.counts.warn + m.counts.error;
  const vault = m.checks.find((c) => c.id === 'vault');
  // S1: blaze ("needs") marks only what blocks; an update or a tool to refresh is a turn ("check").
  const list = [
    showJourney && journey ? { id: 'start', label: 'Get started', meta: `${journey.doneCount} of ${journey.total} done`, kind: journey.complete ? 'ok' : 'needs' } : null,
    { id: 'tools', label: 'Your tools', meta: !toolsKnown ? 'not checked' : shown.length ? `${shown.length} found` : 'none found',
      kind: !toolsKnown ? 'pending' : !shown.length ? 'problem' : notReady ? 'check' : 'ok' },
    { id: 'brain', label: 'Brain', meta: m.vaultFound ? 'connected' : 'not connected', kind: m.vaultFound ? (vault && vault.status !== 'ok' ? 'needs' : 'ok') : 'pending' },
    { id: 'packs', label: 'Packs', meta: packUpdates ? `${on} on, ${packUpdates} to update` : `${on} on`, kind: packUpdates ? 'check' : 'info' },
    { id: 'health', label: 'Health', meta: !m.checks.length ? 'not checked' : toFix ? `${toFix} to look at` : 'all good',
      kind: !m.checks.length ? 'pending' : m.counts.error ? 'problem' : toFix ? 'needs' : 'ok' },
    { id: 'updates', label: 'Updates', meta: m.version ? `version ${m.version}` : 'version unknown', kind: 'info' },
  ];
  return list.filter(Boolean);
}

/** Which section to open: the one in the route when it exists, else Get started while it shows, else Your tools. */
export function setupSection(routeId, sections) {
  const ids = sections.map((s) => s.id);
  if (routeId && ids.includes(routeId)) return routeId;
  return ids.includes('start') ? 'start' : 'tools';
}
