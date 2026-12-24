// API client for the Cairn Hub.
// Live mode: GET /api/<resource>, POST /api/actions/<name> with X-Cairn-Token.
// Mock mode: when the page URL has ?mock (optionally ?mock=<scenario>), or when /api is unreachable,
// responses come from hub/ui/mock/<resource>.json (scenario files in mock/<scenario>/ win when present).

import { describeCron, nextRun } from './cron.mjs';
import { watchSoon } from './hub-watch.mjs';
import { mockCompareLanding, mockComparisons } from './mock-compare.mjs';
import { mockBring, mockReview } from './mock-review.mjs';
import { repairRounds } from './rounds.mjs';
import { mockScheduleAction, mockSchedulesView } from './mock-schedules.mjs';

export const SCHEMA = 'cairn.hub/1';

const params = new URLSearchParams(location.search);
const forcedMock = params.has('mock');
const scenario = (params.get('mock') || '').replace(/[^a-z0-9-]/gi, '');

const listeners = new Set();
const state = { mode: forcedMock ? 'mock' : 'unknown', scenario: scenario || null, reason: forcedMock ? 'requested' : null };

export function apiMode() { return { ...state }; }
export function onModeChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function setMode(mode, reason) {
  if (state.mode === mode) return;
  state.mode = mode; state.reason = reason;
  listeners.forEach((fn) => fn(apiMode()));
}

function token() {
  const meta = document.querySelector('meta[name="cairn-token"]');
  return meta ? meta.getAttribute('content') || '' : '';
}

export class ApiError extends Error {
  constructor(message, { status = 0, resource = '', detail = null } = {}) {
    super(message);
    this.status = status; this.resource = resource; this.detail = detail;
  }
}

// "/api/brain/context" -> "brain-context"; "/api/proposals/abc" -> "proposals/abc"
function mockName(path) {
  const clean = path.replace(/^\/?api\//, '').split('?')[0];
  if (/^(proposals|jobs)\/[^/]+$/.test(clean)) return clean;
  return clean.replace(/\//g, '-');
}

const mockCache = new Map();
const mockOverrides = new Map(); // in-memory mutations so mock actions feel real during a session

// Mock files use relative date tokens so sample data always looks current:
// "@now(-5m)" / "@now(-3h)" / "@now(-2d)" -> ISO time; "@day(-1)" -> YYYY-MM-DD; "@monday(+2)" -> date in this week;
// "@at(07:30)" -> today at that local time (ISO).
function hydrate(text) {
  const now = new Date();
  const iso = (d) => d.toISOString();
  const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const unit = { m: 60000, h: 3600000, d: 86400000 };
  return text
    .replace(/@now\(([+-]?\d+)([mhd])\)/g, (_, n, u) => iso(new Date(now.getTime() + Number(n) * unit[u])))
    .replace(/@day\(([+-]?\d+)\)/g, (_, n) => ymd(new Date(now.getTime() + Number(n) * unit.d)))
    .replace(/@monday\(([+-]?\d+)\)/g, (_, n) => {
      const d = new Date(now); const dow = (d.getDay() + 6) % 7;
      d.setDate(d.getDate() - dow + Number(n));
      return ymd(d);
    })
    .replace(/@at\((\d{2}):(\d{2})\)/g, (_, h, m) => { const d = new Date(now); d.setHours(Number(h), Number(m), 0, 0); return iso(d); });
}

async function loadMockFile(name) {
  const candidates = scenario ? [`mock/${scenario}/${name}.json`, `mock/${name}.json`] : [`mock/${name}.json`];
  for (const url of candidates) {
    if (mockCache.has(url)) return structuredClone(mockCache.get(url));
    const res = await fetch(url, { cache: 'no-store' }).catch(() => null);
    if (res && res.ok) {
      const json = JSON.parse(hydrate(await res.text()));
      mockCache.set(url, json);
      return structuredClone(json);
    }
  }
  throw new ApiError(`No sample data for ${name}`, { status: 404, resource: name });
}

function envelope(resource, data, notes = []) {
  return { schema: SCHEMA, resource, generatedAt: new Date().toISOString(), data, notes };
}

async function mockGet(path) {
  const name = mockName(path);
  const query = new URLSearchParams(path.split('?')[1] || '');
  if (name === 'settings') {
    const saved = localStorage.getItem('cairn.hub.settings/1');
    if (saved) return envelope('settings', JSON.parse(saved), ['Saved in this browser (sample data mode).']);
  }
  if (name === 'changelog') {
    const read = localStorage.getItem('cairn.hub.changelog-seen');
    if (read) {
      const env = await loadMockFile(name);
      const versions = env.data.versions.map((v) => ({ ...v, isNew: false }));
      return { ...env, generatedAt: new Date().toISOString(), data: { ...env.data, lastSeen: env.data.current, unread: 0, versions } };
    }
  }
  if (/^jobs\//.test(name)) return mockJob(name.slice(5));
  if (name === 'jobs') return mockJobList();
  if (name === 'schedules') { const env = await loadMockFile(name); return { ...env, data: mockSchedulesView(env.data) }; }
  let env = await loadMockFile(name);
  if (mockOverrides.has(name)) env = mockOverrides.get(name)(env);
  // A cron schedule has real times ahead, whatever the day the sample is looked at.
  if (name === 'maintenance') for (const job of env.data.jobs) if (job.enabled && job.cron) job.nextRun = nextRun(job.cron).toISOString();
  env = withMockVault(name, env);
  if (name === 'usage') env = mockUsageRange(env, Number(query.get('days')) || 7);
  if (name === 'usage-savings') env = mockSavingsRange(env, Number(query.get('days')) || 30);
  if (name === 'proposals') { env = applyProposalOverrides(env); env.data.pending = env.data.proposals.filter((p) => p.status === 'proposed').length; }
  if (name === 'overview' && env.data.proposals && proposalStatus.size) {
    const decided = [...proposalStatus.values()].filter((p) => p.status !== 'proposed').length;
    env = { ...env, data: { ...env.data, proposals: { ...env.data.proposals, pending: Math.max(0, env.data.proposals.pending - decided) } } };
  }
  if (/^proposals\//.test(name)) env = applyProposalDetailOverride(env);
  if (name === 'packs-item') {
    const key = `${query.get('pack')}/${query.get('kind')}/${query.get('name') || query.get('kind')}`;
    const item = env.data.items[key];
    if (!item) throw new ApiError('The sample data has no text for this one.', { status: 404, resource: name });
    return envelope('packs/item', item, item.cut ? ['Long text: only the start is shown.'] : []);
  }
  if (name === 'brain-search' && query.get('brain')) {
    // The map's search in the text: in the sample, the notes that link to a note of that name say its name.
    const q = (query.get('q') || '').trim().toLowerCase();
    const { nodes, links } = (await loadMockFile('brain-graph')).data;
    const named = new Set(nodes.filter((n) => q && n.title.toLowerCase().includes(q)).map((n) => n.id));
    const saying = new Set(links.filter((l) => named.has(l.target)).map((l) => l.source));
    env = { ...env, data: { ...env.data, query: q, results: nodes.filter((n) => saying.has(n.id)).map((n) => ({ path: n.id, title: n.title, type: n.type, summary: n.summary })) } };
  } else if (name === 'brain-search') {
    const q = (query.get('q') || '').trim().toLowerCase();
    const results = (env.data.results || []).filter((r) => !q || `${r.title} ${r.summary} ${r.type}`.toLowerCase().includes(q));
    env = { ...env, data: { ...env.data, query: q, results } };
  }
  return { ...env, generatedAt: env.generatedAt || new Date().toISOString() };
}

const proposalStatus = new Map(); // id -> {status, decided, reverted, reason}
function applyProposalOverrides(env) {
  const list = env.data.proposals.map((p) => (proposalStatus.has(p.id) ? { ...p, ...proposalStatus.get(p.id) } : p));
  return { ...env, data: { ...env.data, proposals: list } };
}
function applyProposalDetailOverride(env) {
  const p = env.data;
  return proposalStatus.has(p.id) ? { ...env, data: { ...p, ...proposalStatus.get(p.id) } } : env;
}

// Sample-data brain connection: the same refusals as the server for what a browser can check (a full path),
// then the plan and the result; afterwards the sample install and overview show the brain as connected.
let mockVault = null;
// A brain made or tied in the sample: null, then { name, remote, pushed } as the guide's backup steps go.
let mockBackup = null;
function mockBrainRemote(body) {
  if (body.create) return mockBrainRepoCreate(body);
  const asked = String(body.repo || '').trim();
  const m = /^(?:https:\/\/github\.com\/|github\.com\/)?([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/.exec(asked);
  if (!m) throw new ApiError(`Refused: ${asked || 'this'} is not a repository: give owner/name (GitHub) or its https address.`, { status: 400, resource: 'actions/brain-remote' });
  const url = `https://github.com/${m[1]}/${m[2]}.git`;
  const path = mockVault || 'C:\\Users\\you\\Cairn\\brains\\my-brain';
  const plan = { id: 'own', path, repo: { url, path: `${m[1]}/${m[2]}`, host: 'github.com' }, remoteName: 'origin', init: false, unchanged: false, identity: true, visibility: { visibility: 'private', reason: null },
    notes: ['Sample data: the repository is not checked; on your own data Cairn checks that it is empty and private.', 'Only the address is recorded. Nothing is sent now.'] };
  if (body.preview) return envelope('actions/brain-remote', { action: 'brain-remote', preview: true, plan, command: `git -C "${path}" remote add origin ${url}`, writes: [`${path}/.git/config`] }, plan.notes);
  mockBackup = { ...(mockBackup || { name: 'my-brain' }), remote: url, pushed: false };
  return envelope('actions/brain-remote', { action: 'brain-remote', preview: false, result: { id: 'own', remote: url, changed: true, initialised: false } });
}
// Sample data: the GitHub CLI is "signed in as you", so the guide shows the one-click path.
function mockBrainRepoCreate(body) {
  const repoName = String(body.name || 'my-brain');
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(repoName)) throw new ApiError(`“${repoName}” cannot be a repository name: use letters, digits, dashes, dots and underscores.`, { status: 400, resource: 'actions/brain-remote' });
  const url = `https://github.com/you/${repoName}.git`;
  const path = mockVault || 'C:\\Users\\you\\Cairn\\brains\\my-brain';
  const plan = { id: body.id || 'own', path, repo: { url, path: `you/${repoName}`, host: 'github.com' }, remoteName: 'origin', init: false, unchanged: false, identity: true, visibility: null,
    create: { owner: 'you', name: repoName, private: true, description: 'Private backup of a Cairn brain' },
    notes: ['Sample data: nothing is made on GitHub; on your own data the GitHub CLI makes a private, empty repository.', 'Cairn never sees or keeps your GitHub token: the GitHub CLI holds the sign-in and Cairn only receives its answer.'] };
  const command = `gh api --hostname github.com -X POST user/repos -f name=${repoName} -F private=true && git -C "${path}" remote add origin ${url}`;
  if (body.preview) return envelope('actions/brain-remote', { action: 'brain-remote', preview: true, plan, command, writes: [`https://github.com/you/${repoName} (a new private repository)`, `${path}/.git/config`] }, plan.notes);
  mockBackup = { ...(mockBackup || { name: 'my-brain' }), remote: url, pushed: false };
  return envelope('actions/brain-remote', { action: 'brain-remote', preview: false, result: { id: body.id || 'own', remote: url, changed: true, initialised: false, created: true, repository: `you/${repoName}`, htmlUrl: `https://github.com/you/${repoName}` } });
}
function mockVaultAction(body) {
  if (body.template) {
    const name = String(body.name || 'my-brain');
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(name)) throw new ApiError('name is the folder of the new brain: lowercase letters, digits and dashes, 40 at most (for example my-brain)', { status: 400, resource: 'actions/config-vault' });
    const path = `C:\\Users\\you\\Cairn\\brains\\${name}`;
    const zones = { life: ['Admin', 'Health', 'Finances', 'Housing', 'Vehicles', 'Family', 'Projects', 'Career', 'Leisure', 'Inbox', 'Maps', 'Sources', 'Journal'] }[body.template] || ['Inbox', 'Journal', 'Maps', 'Sources'];
    const title = `${String(body.template).charAt(0).toUpperCase()}${String(body.template).slice(1)} brain`;
    const plan = { mode: 'create', path, kind: 'cairn', name, owner: body.owner || 'me', template: { id: body.template, title, version: '1.0.0', files: body.template === 'life' ? 63 : 34, zones },
      configFile: '~/.cairn/config.json', before: mockVault, after: path, unchanged: false,
      notes: ['Sample data: nothing is written; on your own data Cairn makes the folder and its files.', 'The folder becomes a git repository, so every change has a history. Nothing leaves this computer until you back it up yourself.'] };
    const command = `cairn init --template ${body.template} --vault "${path}" --git`;
    if (body.preview) return envelope('actions/config-vault', { action: 'config-vault', preview: true, plan, command, writes: [path, plan.configFile] }, plan.notes);
    mockVault = path;
    mockBackup = { name, remote: null, pushed: false };
    return envelope('actions/config-vault', { action: 'config-vault', preview: false, command, result: { configFile: plan.configFile, before: plan.before, after: path, kind: 'cairn', created: true, template: body.template, files: plan.template.files, repository: true, live: true } });
  }
  const asked = String(body.repo || '').trim();
  if (asked) {
    const m = /^(?:https:\/\/github\.com\/|github\.com\/)?([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/.exec(asked);
    if (!m) throw new ApiError(`Refused: ${asked} is not a repository: give owner/name (GitHub) or its https address.`, { status: 400, resource: 'actions/config-vault' });
    const path = `C:\\Users\\you\\Cairn\\brains\\${m[2]}`;
    const plan = { mode: 'clone', repo: { url: `https://github.com/${m[1]}/${m[2]}.git`, path: `${m[1]}/${m[2]}`, host: 'github.com' }, ref: body.ref || null, defaultBranch: 'main', path, reuse: false, kind: 'clone',
      keepPulled: body.keepPulled !== false, configFile: '~/.cairn/config.json', before: mockVault, after: path, unchanged: mockVault === path,
      notes: ['Sample data: nothing is cloned; on your own data Cairn checks that git can read the repository first.'] };
    if (body.preview) return envelope('actions/config-vault', { action: 'config-vault', preview: true, plan, command: `cairn brain connect ${plan.repo.path}`, writes: [path, plan.configFile] }, plan.notes);
    mockVault = path;
    return envelope('actions/config-vault', { action: 'config-vault', preview: false, result: { configFile: plan.configFile, before: plan.before, after: path, kind: 'cairn', cloned: true, repo: plan.repo.url, branch: 'main', keepPulled: plan.keepPulled, live: true } });
  }
  const path = String(body.path || '').trim().replace(/^"(.*)"$/, '$1');
  if (!path) throw new ApiError('path is required: the full path of your Obsidian vault or of an empty folder', { status: 400, resource: 'actions/config-vault' });
  if (!/^([a-zA-Z]:[\\/]|\\\\|\/)/.test(path)) throw new ApiError(`Use the full path, for example C:\\Users\\you\\Documents\\brain (got "${path}")`, { status: 400, resource: 'actions/config-vault' });
  const plan = { path, kind: /obsidian|vault|brain/i.test(path) ? 'obsidian' : 'empty', configFile: '~/.cairn/config.json', before: mockVault, after: path, unchanged: mockVault === path,
    notes: ['Sample data: the folder is not checked on disk; on your own data Cairn checks it exists and looks like a vault.'] };
  if (body.preview) return envelope('actions/config-vault', { action: 'config-vault', preview: true, plan, command: `cairn config set vault "${path}"`, writes: [plan.configFile] }, plan.notes);
  mockVault = path;
  return envelope('actions/config-vault', { action: 'config-vault', preview: false, result: { configFile: plan.configFile, before: plan.before, after: path, kind: plan.kind, live: true } });
}
function withMockVault(name, env) {
  if (!mockVault) return env;
  const d = structuredClone(env.data);
  if (name === 'install' && d.doctor) d.doctor.vault = { path: mockVault, found: true, schemaVersion: 2, v2: true };
  if (name === 'overview' && d.health && Array.isArray(d.health.issues)) d.health.issues = d.health.issues.filter((i) => i !== 'vault');
  // The brain connected in the sample is listed, with the backup state the guide's steps brought it to.
  if (name === 'brain-brains' && !(d.brains || []).length) {
    const b = mockBackup || { name: mockVault.split(/[\\/]/).pop(), remote: 'https://github.com/you/brain.git', pushed: true };
    const summary = !b.remote ? 'no-remote' : b.pushed ? 'clean' : 'no-upstream';
    d.connected = true;
    d.active = { id: null, kind: 'own', access: 'write' };
    d.brains = [{ id: 'own', own: true, name: b.name, kind: 'own', access: 'write', location: 'local', encryption: 'none', privacyCeiling: 'orange', policy: 'auto', path: mockVault, state: 'ok', reachable: true, files: 29, format: 'cairn', cardProblems: [],
      git: { isRepo: true, branch: 'main', remoteName: b.remote ? 'origin' : null, remote: b.remote, hasRemote: Boolean(b.remote), upstream: b.pushed ? 'origin/main' : null, ahead: 0, behind: 0,
        changes: [], changeCount: b.pushed ? 0 : 64, unpushed: [], canPush: Boolean(b.remote), canPull: b.pushed, summary } }];
  }
  return { ...env, data: d };
}

// Sample savings hold 30 days; a shorter or longer range scales the counts so each range tab differs.
function mockSavingsRange(env, days) {
  const d = env.data || {};
  const have = Number(d.days) || 30;
  if (days === have || !d.exists) return { ...env, data: { ...d, days } };
  const k = Math.min(days, 90) / have;
  const sc = (o) => Object.fromEntries(Object.entries(o || {}).map(([key, v]) => [key, typeof v === 'number' && key !== 'ratio' ? Math.round(v * k) : v]));
  return { ...env, data: { ...d, days, questions: Math.round(d.questions * k), answered: Math.round(d.answered * k), measured: sc(d.measured), notMeasurable: sc(d.notMeasurable) } };
}

// Sample usage holds 30 days; each range shows its own days so the range picked matches the numbers shown.
function mockUsageRange(env, days) {
  const d = structuredClone(env.data);
  const have = Number(d.days) || 30;
  if (!days || days >= have) return { ...env, data: { ...d, days: days || have }, notes: (env.notes || []).filter((n) => !/^Sample data/i.test(n)).concat(days > have ? [`Sample data: invented values; the sample holds ${have} days, so ${days} days shows the same sessions.`] : ['Sample data: invented values in the shape of docs/hub/API.md.']) };
  const from = new Date(Date.now() - (days - 1) * 86400000).toISOString().slice(0, 10);
  const byDay = (d.byDay || []).filter((x) => x.key >= from);
  const sum = (rows, unit) => rows.reduce((s, r) => s + ((r.cost && r.cost[unit]) || 0), 0);
  const ratio = {};
  for (const unit of Object.keys(d.units || {})) {
    const all = sum(d.byDay || [], unit);
    const part = sum(byDay, unit);
    ratio[unit] = all ? part / all : 0;
    d.units[unit] = { ...d.units[unit], total: part };
  }
  const scaleRows = (rows) => rows.map((r) => ({ ...r, rows: Math.round(r.rows * (ratio.nano_aiu ?? 1)), cost: Object.fromEntries(Object.entries(r.cost || {}).map(([u, v]) => [u, Math.round(v * (ratio[u] ?? 1) * 10) / 10])) }))
    .filter((r) => Object.values(r.cost).some((v) => v > 0));
  const cutoff = Date.now() - days * 86400000;
  const sessions = (d.sessions || []).filter((s) => new Date(s.start).getTime() >= cutoff);
  return {
    ...env,
    data: { ...d, days, since: new Date(cutoff).toISOString(), byDay, byModel: scaleRows(d.byModel || []), byTool: scaleRows(d.byTool || []), sessions, sessionCount: sessions.length,
      ledger: { ...d.ledger, rows: byDay.reduce((s, r) => s + (r.rows || 0), 0) } },
    notes: (env.notes || []).filter((n) => !/^Sample data/i.test(n)).concat(['Sample data: invented values in the shape of docs/hub/API.md.']),
  };
}

/** A job switched or timed on sample data shows it until the page is loaded again. */
function mockMaintenanceSet({ job: id, enabled, cron }) {
  const before = mockOverrides.get('maintenance') || ((env) => env);
  mockOverrides.set('maintenance', (loaded) => {
    const env = before(loaded);
    for (const job of env.data.jobs) {
      if (job.id !== id) continue;
      if (enabled !== undefined) job.enabled = enabled;
      if (cron) Object.assign(job, { cron, words: describeCron(cron) });
      job.nextRun = !job.enabled ? null : job.nextRun || new Date(Date.now() + 300000).toISOString();
    }
    return env;
  });
}

async function mockAction(name, body) {
  await new Promise((r) => setTimeout(r, body.preview ? 300 : 500));
  if (name.startsWith('proposal-')) return mockProposalAction(name, body);
  if (name.startsWith('author-')) return mockAuthorAction(name, body);
  if (name.startsWith('schedule-')) {
    const { data } = await loadMockFile('schedules');
    try { return envelope(`actions/${name}`, mockScheduleAction(name, body, data), ['Sample data.']); } catch (error) { throw new ApiError(error.message, { status: 400, resource: name }); }
  }
  if (name === 'maintenance-set' && !body.preview) mockMaintenanceSet(body);
  if (name === 'config-vault') return mockVaultAction(body);
  if (name === 'brain-remote') return mockBrainRemote(body);
  // The first backup of the brain made in this sample: a clean preview, then "pushed" (the guide's last backup step).
  if (name === 'brain-sync' && mockBackup && mockBackup.remote && (body.op || 'push') === 'push') {
    const files = ['.gitignore', 'AGENTS.md', 'Home.md', 'Admin/Admin.md', 'Finances/Finances.md', 'Health/Health.md', 'Housing/Housing.md', 'Journal/.gitkeep'].map((path) => ({ path, op: 'add' }));
    const state = { isRepo: true, branch: 'main', remoteName: 'origin', remote: mockBackup.remote, upstream: null };
    const plan = { op: 'push', id: 'own', path: mockVault, message: 'First backup from Cairn', state, files, commits: [], target: 'origin/main', checked: 64, problems: [], blocked: null,
      notes: ['Sample data: nothing is pushed.', 'This brain is not encrypted: the remote stores these notes as they are. Keep it private.'] };
    if (body.preview) return envelope('actions/brain-sync', { action: name, preview: true, plan, command: `git -C "${mockVault}" push -u origin HEAD` }, plan.notes);
    mockBackup = { ...mockBackup, pushed: true };
    return envelope('actions/brain-sync', { action: name, preview: false, result: { id: 'own', committed: 'a1b2c3d', files: 64, commits: 1, target: 'origin/main', keptLocal: [] } });
  }
  if (name === 'tool-ignore') {
    // The sample answers for the tool asked about, so the preview says the right thing.
    const ignored = body.ignore ? [body.tool] : [];
    const command = `cairn config set ignoredTools ${ignored.length ? ignored.join(',') : 'null'}`;
    const remove = body.ignore ? [`~/.${body.tool === 'claude-code' ? 'claude/skills/cairn' : body.tool}/agents/coordinator.md`, `~/.${body.tool === 'claude-code' ? 'claude/skills/cairn' : body.tool}/mcp.json`] : [];
    return envelope('actions/tool-ignore', body.preview ? { action: name, preview: true, command, writes: ['~/.cairn/config.json', ...remove], ignored, remove }
      : { action: name, preview: false, command, ignored }, ['Sample data.']);
  }
  if (name === 'pack-modules') {
    const install = await loadMockFile('install');
    const { modules = [], profiles = [] } = (install.data.packs.available.find((p) => p.name === body.pack) || {}).choice || {};
    const profile = profiles.find((x) => x.id === body.profile);
    const after = Object.fromEntries(modules.map((m) => [m.id, profile ? profile.modules.includes(m.id) : body.profile ? m.default : m.id === body.module ? !!body.enabled : m.on]));
    const plan = { pack: body.pack, ...(body.profile ? { profile: body.profile } : { module: body.module, enabled: !!body.enabled }), modules: after,
      changed: modules.filter((m) => m.on !== after[m.id]).map((m) => m.id), unchanged: false, enabledPack: false };
    if (plan.changed.includes('maps') && after.maps) plan.brings = { mcp: [{ name: 'map-server', managed: false, runs: 'map-server' }], recipes: [] };
    const command = body.profile ? `cairn pack profile ${body.pack} ${body.profile}` : `cairn pack module ${body.pack} ${body.module} ${body.enabled ? 'on' : 'off'}`;
    return envelope('actions/pack-modules', body.preview ? { action: name, preview: true, command, plan } : { action: name, preview: false, result: plan }, ['Sample data.']);
  }
  if (name === 'pack-agent') {
    // The sample answers for the agent asked about; a refusal is the real one's shape (lock from mock/install.json).
    const command = `cairn pack agent ${body.pack} ${body.agent} ${body.enabled ? 'on' : 'off'}`;
    const install = await loadMockFile('install');
    const row = (((install.data.packs.available.find((p) => p.name === body.pack) || {}).contents || {}).agents || []).find((a) => a.name === body.agent);
    const plan = { pack: body.pack, agent: body.agent, enabled: !!body.enabled, unchanged: false, enabledPack: false, ...(!body.enabled && row && row.named ? { named: row.named } : {}) };
    return envelope('actions/pack-agent', body.preview ? { action: name, preview: true, command, plan }
      : { action: name, preview: false, result: { pack: body.pack, agent: body.agent, enabled: !!body.enabled, unchanged: false } }, ['Sample data.']);
  }
  const env = await loadMockFile(`actions/${name}`);
  if (body.preview) return envelope(`actions/${name}`, { action: name, preview: true, ...env.data.preview }, env.notes || []);
  if (env.data.job) {
    const id = `mock-${name}-${Date.now()}`;
    mockJobs.set(id, { at: Date.now(), job: { id, kind: name === 'maintenance-run' && body.job ? (body.job === 'usage-collect' ? 'collect' : body.job) : name, args: {}, ...env.data.job } });
    return envelope(`actions/${name}`, { action: name, preview: false, jobId: id, kind: name, status: 'running', poll: `/api/jobs/${id}` });
  }
  return envelope(`actions/${name}`, { action: name, preview: false, result: env.data.result });
}

// Mock jobs finish after `durationMs` (1.5 s by default) from mock/actions/<name>.json "job", with the result
// recorded there; while they run, their log lines appear one by one so the jobs dock shows progress.
const mockJobs = new Map();
function mockJobView(j) {
  const span = Number(j.job.durationMs) || 1500;
  const age = Date.now() - j.at;
  const done = age > span;
  const log = j.job.log || [];
  const { durationMs, ...job } = j.job;
  return { ...job, status: done ? j.job.status || 'done' : 'running', startedAt: new Date(j.at).toISOString(), finishedAt: done ? new Date(j.at + span).toISOString() : null,
    log: done ? log : log.slice(0, Math.max(1, Math.ceil((age / span) * Math.max(0, log.length - 1)))), result: done ? j.job.result : null, error: done ? j.job.error || null : null, logOmitted: 0 };
}
function mockJob(id) {
  const j = mockJobs.get(id);
  if (!j) throw new ApiError('No such job', { status: 404, resource: `jobs/${id}` });
  return envelope('job', mockJobView(j));
}
// GET /api/jobs: the jobs started in this sample session, then the sample history (mock/jobs.json).
async function mockJobList() {
  let history = [];
  try { history = (await loadMockFile('jobs')).data.jobs || []; } catch { /* no history in this scenario */ }
  const mine = [...mockJobs.values()].map(mockJobView).reverse();
  return envelope('jobs', { jobs: [...mine, ...history] }, ['Sample data: jobs started here finish by themselves.']);
}

// Team › Create in sample mode: required fields only (the real checks run in Cairn), nothing is written.
async function mockAuthorAction(name, body) {
  const catalog = (await loadMockFile('author')).data;
  const kind = catalog.kinds.find((k) => k.id === body.kind) || catalog.kinds[0];
  const notes = ['Sample data: the real checks run in Cairn; nothing is written here.'];
  if (name === 'author-load') {
    const items = [...(catalog.creations.personal || []), ...(catalog.creations.packs || []).flatMap((p) => p.items)];
    const item = items.find((i) => i.kind === body.kind && i.name === body.name) || {};
    if (body.kind === 'pack' || body.kind === 'brain-template') {
      const pack = (catalog.creations.packs || []).find((p) => p.id === body.name) || item;
      const draft = { id: body.name, title: pack.title || body.name, description: pack.description || '',
        ...(body.kind === 'pack' ? { audience: 'My own work, and whoever I share it with.', data: 'internal', network: ['none'], technologies: ['Node.js [program]: runs the checks (https://nodejs.org)'] }
          : { scope: 'Questions about bank accounts, taxes and bills.', extends: 'base', zones: ['Accounts [sensitive]: bank accounts and statements (bank, account)', 'Taxes: returns and deadlines (tax, return)'] }) };
      return envelope('actions/author-load', { action: name, preview: true, kind: body.kind, draft, editing: body.name, target: body.target }, notes);
    }
    const draft = body.kind === 'rule' ? { text: body.name } : { name: body.name, ...(item.description ? { description: item.description } : {}) };
    return envelope('actions/author-load', { action: name, preview: true, kind: body.kind, draft, editing: body.name, target: body.target }, notes);
  }
  if (name === 'author-remove') return envelope('actions/author-remove', { action: name, preview: Boolean(body.preview), changes: [] }, notes);
  const draft = body.draft || {};
  const usesAdvanced = kind.fields.some((f) => f.advanced && draft[f.id]);
  const findings = kind.fields.filter((f) => f.required && !(usesAdvanced && ['purpose', 'workflow', 'rules', 'output', 'steps', 'done'].includes(f.id)) && !(Array.isArray(draft[f.id]) ? draft[f.id].length : draft[f.id]))
    .map((f) => ({ severity: 'error', rule: 'required', field: f.id, message: `${f.label} is required.` }));
  const ok = findings.length === 0;
  if (name === 'author-save') {
    return envelope('actions/author-save', { action: name, preview: false, kind: body.kind, check: { ok, clean: ok, findings }, published: body.kind === 'skill' || body.kind === 'rule' ? null : { pack: body.target?.pack || 'my-team', action: 'updated', enabled: true }, install: body.kind !== 'pack' }, notes);
  }
  return envelope('actions/author-check', { action: name, preview: true, kind: body.kind, ok, clean: ok, findings, impact: {}, file: null }, notes);
}

async function mockProposalAction(name, body) {
  const detail = (await mockGet(`/api/proposals/${body.id}`)).data;
  const verb = name.replace('proposal-', '');
  const to = { accept: 'accepted', reject: 'rejected', revert: 'reverted' }[verb];
  const from = detail.status;
  const allowed = { accept: 'proposed', reject: 'proposed', revert: 'accepted' }[verb];
  const file = detail.kind === 'skill-add' ? `skills/${detail.target?.skill || 'new-skill'}/SKILL.md` : detail.kind === 'note' ? `notes/${detail.id}.md` : 'instructions.md';
  if (body.preview) {
    return envelope(`actions/${name}`, { action: name, preview: true, plan: {
      id: detail.id, kind: detail.kind, from, to, root: '~/.cairn/packs/personal',
      files: verb === 'reject' ? [] : [{ file, operation: verb === 'revert' ? (detail.kind === 'instruction-add' ? 'remove-block' : 'delete') : (detail.kind === 'instruction-add' ? 'append-block' : 'create') }],
      blocked: from === allowed ? null : `the proposal is ${from}`,
      followUp: verb === 'reject' ? null : 'run the install action to render the personal pack',
    } });
  }
  const now = new Date().toISOString();
  const patch = { status: to, ...(verb === 'revert' ? { reverted: now } : { decided: now }), ...(body.reason ? { reason: body.reason } : {}) };
  proposalStatus.set(detail.id, { ...(proposalStatus.get(detail.id) || {}), ...patch });
  return envelope(`actions/${name}`, { action: name, preview: false, result: { id: detail.id, ...patch } }, verb === 'reject' ? [] : ['run the install action to update the rendered files']);
}

const RESTARTED = 'Cairn restarted since this page was opened. The page reconnects by itself when it can; if it does not, open Cairn again.';

async function liveFetch(path, init) {
  let res;
  try {
    // Every call carries the hub token: reads of session traces, messages and notes need it too.
    const headers = { 'X-Cairn-Token': token(), ...(init?.headers || {}) };
    res = await fetch(path, { cache: 'no-store', ...init, headers });
  } catch (err) {
    watchSoon(500); // it may be restarting: the page says so, and reconnects as soon as it is back
    throw new ApiError('Cairn is not reachable.', { status: 0, resource: path, detail: String(err) });
  }
  const type = res.headers.get('content-type') || '';
  if (!type.includes('json')) throw new ApiError(`Unexpected response (${res.status}).`, { status: res.status || 0, resource: path });
  const json = await res.json();
  // Each start of Cairn has its own key. A page opened before a restart holds the old one: look for the new boot
  // now, which reloads the page, instead of at the next tick 30 s later.
  const restarted = json?.error?.code === 'bad_token';
  if (restarted) watchSoon(0);
  if (!res.ok) { const e = new ApiError(restarted ? RESTARTED : json?.error?.message || json?.message || `Request failed (${res.status}).`, { status: res.status, resource: path, detail: json }); e.code = json?.error?.code; e.field = json?.error?.field ?? null; e.jobId = json?.error?.jobId ?? json?.jobId; throw e; }
  if (json.schema !== SCHEMA) throw new ApiError(`Unknown schema ${json.schema}.`, { status: res.status, resource: path });
  return json;
}

// GET a resource. Returns the envelope {schema, resource, generatedAt, data, notes}.
export async function get(path) {
  if (state.mode === 'mock') return mockGet(path);
  try {
    const env = await liveFetch(path);
    setMode('live', null);
    return env;
  } catch (err) {
    if (err.status === 0 && state.mode !== 'live') {
      setMode('mock', 'unreachable');
      return mockGet(path);
    }
    throw err;
  }
}

// POST an action. Always call with {preview:true} first for mutating actions.
export async function action(name, body = {}) {
  if (state.mode === 'mock') return mockAction(name, body);
  const env = await liveFetch(`/api/actions/${encodeURIComponent(name)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Cairn-Token': token() },
    body: JSON.stringify(body),
  });
  // The background hub restarts after an update: look for its new boot soon, to reload this page.
  if (env?.data?.result?.restart === 'automatic' || env?.data?.result?.restarting) watchSoon(2_000);
  return env;
}

export async function putSettings(settings) {
  if (state.mode === 'mock') {
    localStorage.setItem('cairn.hub.settings/1', JSON.stringify(settings));
    return envelope('settings', settings, ['Saved in this browser (sample data mode).']);
  }
  return liveFetch('/api/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'X-Cairn-Token': token() },
    body: JSON.stringify(settings),
  });
}

/** What's new: marks the release notes of the running Cairn as read (POST /api/changelog/seen). */
export async function markChangelogSeen() {
  if (state.mode === 'mock') {
    localStorage.setItem('cairn.hub.changelog-seen', '1');
    return envelope('changelog/seen', { changed: true }, ['Saved in this browser (sample data mode).']);
  }
  return liveFetch('/api/changelog/seen', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Cairn-Token': token() },
    body: '{}',
  });
}

export function setMockOverride(name, fn) { mockOverrides.set(name, fn); }

// Sample-data mode: applied changes to the install (packs, agents) are replayed onto the mock /api/install, in
// order, so Setup and Packs react like the real screens and agree with each other.
const installSteps = [];
export function recordInstallMock(step) {
  installSteps.push(step);
  setMockOverride('install', (env) => installSteps.reduce((e, f) => f(e), env));
}

/**
 * Workspace requests (agent sessions). Every one carries the hub token, reads included: sessions hold code
 * and prompts. `body` makes it a POST. Sample-data mode answers from mock/workspace*.json and starts nothing.
 */
export async function workspaceRequest(path, body) {
  if (state.mode === 'mock') return mockWorkspace(path, body);
  return liveFetch(path, body === undefined
    ? { headers: { 'X-Cairn-Token': token() } }
    : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cairn-Token': token() }, body: JSON.stringify(body) });
}

/** The GitHub CLI's sign-in: read it, or 'start' / 'cancel' it. The hub runs one fixed command; nothing is passed. */
export async function githubSignIn(verb) {
  if (state.mode === 'mock') return mockGithubSignIn(verb);
  if (!verb) return liveFetch('/api/github/signin');
  return liveFetch(`/api/github/signin${verb === 'cancel' ? '/cancel' : ''}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
}
let mockGithub = null;
function mockGithubSignIn(verb) {
  if (verb === 'start') mockGithub = { state: 'waiting', url: 'https://github.com/login/device', code: 'ABCD-1234', message: null };
  if (verb === 'cancel') mockGithub = null;
  return envelope('github/signin', { signin: mockGithub }, ['Sample data: no sign-in is started.']);
}

/** A small made-up folder tree, so the folder picker can be tried on sample data. */
const MOCK_TREE = {
  'C:\\Users\\you': ['code', 'Documents', 'Desktop', 'Downloads'],
  'C:\\Users\\you\\code': ['cairn-public', 'trail-notes', 'summit-api', 'field-guide'],
  'C:\\Users\\you\\code\\trail-notes': ['docs', 'src', 'test'],
  'C:\\Users\\you\\Documents': ['Notes', 'Projects'],
};
function mockFolders(path) {
  const home = 'C:\\Users\\you';
  const at = path && (MOCK_TREE[path] || path.startsWith(home)) ? path : home;
  const cut = at.lastIndexOf('\\');
  const isHome = at === home;
  return { path: at, parent: isHome ? null : at.slice(0, cut), name: at.slice(cut + 1), home,
    folders: MOCK_TREE[at] || [], more: 0,
    usable: !isHome, why: isHome ? 'Your whole home folder is too wide: pick a project folder inside it.' : null,
    roots: ['C:\\', 'E:\\'] };
}

// A made-up separate copy, so the copy bar of a session can be tried on sample data.
const MOCK_COPY = { id: 'ws-mock-kiro', exists: true, known: true, busy: false, path: 'C:\\Users\\you\\.cairn\\workspace\\copies\\ws-mock-kiro', source: 'C:\\Users\\you\\code\\garage-log', branch: null,
  changed: 4, unrecovered: 4, more: 0, care: 1, ignored: 1, ignoredFiles: ['coverage/'], files: [{ change: 'changed', path: 'package.json', care: 'steers' }, { change: 'changed', path: 'src/chart.ts' }, { change: 'added', path: 'src/chart-scale.ts' }, { change: 'added', path: 'test/chart.test.ts' }],
  landing: { id: 'ld-mock-kiro', at: new Date(Date.now() - 4 * 60000).toISOString(), state: 'landed', undoneAt: null, count: 2, files: [{ change: 'changed', path: 'src/axis.ts' }, { change: 'added', path: 'src/axis-labels.ts' }], source: 'C:\\Users\\you\\code\\garage-log', canUndo: true, canPutBack: false } };
function mockLanding(step) {
  const undone = step === 'undo';
  Object.assign(MOCK_COPY.landing, { state: undone ? 'undone' : 'landed', undoneAt: undone ? new Date().toISOString() : null, canUndo: !undone, canPutBack: undone });
  return envelope(`workspace/landing-${step}`, { landing: structuredClone(MOCK_COPY.landing) }, ['Sample data: no file changes.']);
}
async function mockCreations(clean, query) {
  const { data } = await mockGet('/api/workspace/creations');
  const id = clean.split('/')[4];
  if (id) return envelope('workspace/creations', { creation: data.creations.find((c) => c.id === id), content: data.contents[id] });
  const scope = data.creations.filter((c) => (!query.get('project') || (c.project ?? 'none') === query.get('project')) && (!query.get('session') || c.sessions.some((s) => s.id === query.get('session'))));
  const counts = {};
  for (const c of scope) counts[c.kind] = (counts[c.kind] || 0) + 1;
  const creations = scope.filter((c) => !query.get('kind') || c.kind === query.get('kind'));
  return envelope('workspace/creations', { creations, total: creations.length, counts, outside: data.outside });
}

// Sample sign-ins: Kiro is signed out; signing in "finishes" after a few seconds. No tool is started.
const mockSignIns = [
  { id: 'claude-code', name: 'Claude Code', state: 'in', at: null, asks: true, canSignIn: true, canUseCode: false, command: 'claude auth login', job: null },
  { id: 'copilot', name: 'GitHub Copilot CLI', state: 'unknown', at: null, asks: false, canSignIn: true, canUseCode: true, command: 'copilot login', job: null },
  { id: 'kiro', name: 'Kiro CLI', state: 'out', at: null, asks: true, canSignIn: true, canUseCode: true, command: 'kiro-cli login', job: null },
];
function mockSignIn(path, body) {
  const [id, verb] = path.split('/').slice(4);
  if (!id) return envelope('workspace/signin', { tools: structuredClone(mockSignIns) });
  const row = mockSignIns.find((r) => r.id === id);
  if (!row) throw new ApiError('Sample data: no such tool.', { status: 404, resource: path });
  if (verb === 'start') row.job = { state: 'waiting', useCode: Boolean(body.useCode), url: 'https://example.com/', code: body.useCode ? 'ABCD-1234' : null, message: null, stillIn: false, startedAt: new Date().toISOString() };
  else if (verb === 'cancel') row.job = null;
  else if (verb === 'check') { if (row.state === 'unknown') row.state = 'in'; }
  else if (row.job?.state === 'waiting' && Date.now() - Date.parse(row.job.startedAt) > 6000) { row.job.state = 'done'; row.state = 'in'; }
  return envelope('workspace/signin', { tool: structuredClone(row) }, ['Sample data: no tool is started.']);
}

// Sample weights; putting a session to sleep takes it off the list, nothing is stopped.
const mockAsleep = new Set();
const MB = 1024 ** 2;
const MOCK_WEIGHT = { 'ws-mock-claude': [742 * MB, 6], 'ws-mock-kiro': [518 * MB, 4], 'ws-mock-chat': [386 * MB, 2] };
async function mockMachine() {
  const { sessions } = (await mockGet('/api/workspace')).data;
  const open = sessions.filter((s) => MOCK_WEIGHT[s.id] && !mockAsleep.has(s.id));
  return { memory: { total: 16384 * MB, free: (6100 + 386 * mockAsleep.size) * MB, cairn: 118 * MB }, limit: 8, sleepAfter: 0,
    sessions: open.map((s) => ({ ...s, bytes: MOCK_WEIGHT[s.id][0], programs: MOCK_WEIGHT[s.id][1], canSleep: s.status === 'ready' })) };
}

let mockRules = { all: { send: 'ask', delete: 'ask' }, agents: { researcher: { online: 'alone' } } };

async function mockWorkspace(path, body) {
  const clean = path.split('?')[0];
  if (clean.startsWith('/api/workspace/signin')) return mockSignIn(clean, body);
  if (clean.startsWith('/api/workspace/comparisons')) {
    await new Promise((r) => setTimeout(r, 200));
    const refuse = (status, code, message) => Object.assign(new ApiError(message, { status, resource: clean }), { code });
    return envelope('workspace/comparisons', structuredClone(mockComparisons(path, body, refuse)), ['Sample data: nothing runs and no file changes.']);
  }
  if (body === undefined) {
    if (/\/events$/.test(clean)) return envelope('workspace/events', { events: [], lastSeq: 0, reset: false, live: false });
    if (clean === '/api/workspace/rules') return envelope('workspace/rules', { rules: mockRules, minutes: 60 });
    if (clean === '/api/workspace/machine') return envelope('workspace/machine', await mockMachine());
    if (/\/review$/.test(clean)) return envelope('workspace/review', mockReview(MOCK_COPY, new URLSearchParams(path.split('?')[1] || '').get('path')));
    if (/\/copy$/.test(clean)) return envelope('workspace/copy', structuredClone(MOCK_COPY));
    if (clean === '/api/workspace/folders') return envelope('workspace/folders', mockFolders(new URLSearchParams(path.split('?')[1] || '').get('path')));
    if (clean.startsWith('/api/workspace/creations')) return mockCreations(clean, new URLSearchParams(path.split('?')[1] || ''));
    return mockGet(clean);
  }
  await new Promise((r) => setTimeout(r, 300));
  if (clean.startsWith('/api/workspace/landings/')) {
    const [id, step] = clean.split('/').slice(-2);
    const compared = mockCompareLanding(id, step);
    return compared ? envelope(`workspace/landing-${step}`, { landing: structuredClone(compared) }, ['Sample data: no file changes.']) : mockLanding(step);
  }
  if (clean === '/api/workspace/sessions' && body.preview) {
    const level = { ask: 'default', edits: 'acceptEdits', plan: 'plan' }[body.level] || 'default';
    const command = body.tool === 'claude-code'
      ? `claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages --permission-prompt-tool stdio --permission-mode ${level}${body.agent ? ` --agent ${body.agent}` : ''}`
      : body.tool === 'kiro' ? 'kiro-cli acp' : body.tool === 'copilot' ? 'copilot --acp --stdio' : 'codex-acp';
    return envelope('workspace/sessions', { preview: true, tool: body.tool, cwd: body.cwd || 'C:\\Users\\you\\code\\project', command, level: body.level, agent: body.agent, warnings: ['Sample data: nothing starts on this laptop.'] });
  }
  if (/\/copy$/.test(clean) && body.action === 'bring') return envelope('workspace/copy', structuredClone(mockBring(MOCK_COPY, body)), ['Sample data: no file changes.']);
  if (/\/sleep$/.test(clean)) { mockAsleep.add(clean.split('/')[4]); return envelope('workspace/session', { status: 'asleep' }, ['Sample data: nothing is stopped.']); }
  if (clean === '/api/workspace/rules') { mockRules = body.rules; return envelope('workspace/rules', { rules: mockRules, minutes: 60 }); }
  if (/\/switch$/.test(clean) && body.preview) {
    const { state } = (await mockGet(clean.replace(/\/switch$/, ''))).data;
    const asked = body.pass === 'requests';
    const both = state.items.filter((item) => (item.kind === 'user' || (item.kind === 'assistant' && !item.agent)) && item.text);
    const said = both.filter((item) => !asked || item.kind === 'user');
    const check = asked ? repairRounds(state)?.command ?? null : null;
    const brief = `${asked ? 'You take over work the person started with another tool. You get what the person wrote, not what the tool answered.' : 'You are taking over a conversation the person had with another tool.'} You work in the same folder.\n\n${said.map((item) => `${item.kind === 'user' ? 'Person' : 'Agent'}: ${item.text}`).join('\n\n')}${check ? `\n\nStill failing: ${check}` : ''}\n\nThe person's next message:`;
    return envelope('workspace/switch', { preview: true, tool: body.tool, agent: body.agent, brief, passed: { messages: said.length, left: 0, cut: 0, files: state.files.length, plan: asked ? 0 : state.plan.length, answers: both.length - said.length, check } });
  }
  // Team › Create on sample data: the request to the coach opens a made-up chat, so the page can be tried.
  if (clean === '/api/workspace/sessions' && /^Ask the coach to /.test(body.text || '')) return envelope('workspace/sessions', { session: { id: 'ws-mock-coach' } }, ['Sample data: a made-up chat with the coach. Nothing is created.']);
  throw new ApiError('Sample data: no session starts or changes. Open Cairn on your own data to use the workspace.', { status: 409, resource: clean });
}

/** waitJob(id, {onTick}) polls GET /api/jobs/:id every second until the job is done or failed (10 min cap). */
export async function waitJob(id, { onTick, intervalMs = 1000, timeoutMs = 600000 } = {}) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const env = await get(`/api/jobs/${encodeURIComponent(id)}`);
    if (onTick) onTick(env.data);
    if (env.data.status !== 'running') return env.data;
    if (Date.now() > until) throw new ApiError('The job is still running after 10 minutes.', { status: 0, resource: `jobs/${id}` });
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}
