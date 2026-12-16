#!/usr/bin/env node
// Hub stress test: build a throwaway Cairn home with many brains, many notes and many agents, start the
// real hub on it, and measure what a person feels: how long each screen's data takes (first load and
// warm), and how long the server stops answering while it computes (event-loop stalls), which is what
// shows up as an empty window in the desktop app.
//
//   node scripts/hub-stress.mjs                          # default load: 30 brains x 400 notes, 2000 own notes, 60 extra agents
//   node scripts/hub-stress.mjs --brains 80 --notes 1000 --own 5000 --agents 120
//   node scripts/hub-stress.mjs --preset ci              # small load with budgets, exit 1 when one is broken
//   node scripts/hub-stress.mjs --json out.json          # the full report as JSON as well
//   node scripts/hub-stress.mjs --ui                     # also time every screen in Chromium (needs Playwright)
//   node scripts/hub-stress.mjs --keep                   # keep the sandbox folder (its path is printed)
//   node scripts/hub-stress.mjs --preset ci --report-only  # print the budgets broken, exit 0 (Windows CI: numbers, no gate)
//
// Run at every release (scripts/release.mjs) and in CI (.github/workflows/ci.yml); on GitHub Actions the
// table is also written to the job summary. See docs/PERFORMANCE.md for what each number means.
//
// Nothing outside the sandbox is read or written: CAIRN_HOME, the vault and every brain live in a temp folder.

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { parseJson } from '../core/fs/json.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '..');

const PRESETS = {
  default: { brains: 30, notes: 400, own: 2000, agents: 60, dirty: 0.3, ledger: 100_000, sessions: 2000, repeat: 3 },
  ci: { brains: 12, notes: 150, own: 600, agents: 30, dirty: 0.3, ledger: 30_000, sessions: 500, repeat: 2 },
  huge: { brains: 80, notes: 1500, own: 8000, agents: 150, dirty: 0.3, ledger: 400_000, sessions: 8000, repeat: 2 },
};

// Budgets for --preset ci (a CI runner is slower than a desktop: generous on purpose, they catch a
// regression of an order of magnitude, not noise). Milliseconds.
const CI_BUDGETS = { warmGet: 400, coldGet: 4000, stall: 600, health: 250 };

function args(argv) {
  const out = { preset: 'default', json: '', ui: false, keep: false, git: true, reportOnly: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--ui') out.ui = true;
    else if (a === '--keep') out.keep = true;
    else if (a === '--no-git') out.git = false;
    else if (a === '--report-only') out.reportOnly = true;
    else if (a.startsWith('--')) out[a.slice(2)] = argv[++i] ?? '';
  }
  const base = PRESETS[out.preset];
  if (!base) throw new Error(`Unknown preset ${out.preset} (use ${Object.keys(PRESETS).join(', ')})`);
  for (const key of Object.keys(base)) out[key] = out[key] === undefined || out[key] === '' ? base[key] : Number(out[key]);
  return out;
}

// ---------- fixture ----------

const TYPES = ['concept', 'decision', 'howto', 'reference', 'meeting', 'project'];
const ZONES = ['Knowledge', 'Decisions', 'Projects', 'Meetings', 'Inbox'];
const WORDS = 'release brain agent pack hub usage quality setup budget retrieval index card zone policy token model tier deck review plan memory search route sync backup git commit note link schema lint security scan'.split(' ');

function words(seed, n) {
  let x = seed * 2654435761 >>> 0;
  const out = [];
  for (let i = 0; i < n; i++) { x = (x * 1103515245 + 12345) >>> 0; out.push(WORDS[x % WORDS.length]); }
  return out.join(' ');
}

function writeBrain(root, { id, notes, links = true }) {
  mkdirSync(join(root, '_brain'), { recursive: true });
  writeFileSync(join(root, '_brain', 'config.json'), JSON.stringify({ vault_id: id, display_name: `Brain ${id}`, owner: 'stress', schema_version: 2 }));
  writeFileSync(join(root, '_brain', 'card.json'), JSON.stringify({
    schema: 'cairn.brain-card/1', scope: `Stress brain ${id}`, topics: [id, 'stress'], languages: ['en'],
    vocabulary: WORDS.slice(0, 20), privacyCeiling: 'orange', encryption: 'none',
    zones: ZONES.map((folder) => ({ folder, title: folder, purpose: `${folder} notes` })),
  }, null, 2));
  for (const zone of ZONES) mkdirSync(join(root, zone), { recursive: true });
  for (let i = 0; i < notes; i++) {
    const zone = ZONES[i % ZONES.length];
    const title = `${id} note ${i}`;
    const link = links && i > 0 ? `\nSee [[${id} note ${i - 1}]].\n` : '\n';
    writeFileSync(join(root, zone, `${title}.md`), `---\ntype: ${TYPES[i % TYPES.length]}\ntitle: ${title}\nsummary: ${words(i + id.length, 8)}.\nclassification: ${i % 9 === 0 ? 'confidential' : 'internal'}\nupdated: 2026-12-${String(1 + (i % 14)).padStart(2, '0')}\n---\n\n# ${title}\n\n${words(i, 60)}\n${link}`);
  }
}

function git(cwd, ...rest) {
  execFileSync('git', ['-C', cwd, ...rest], { stdio: 'ignore', env: { ...process.env, GIT_AUTHOR_NAME: 'stress', GIT_AUTHOR_EMAIL: 'stress@example.invalid', GIT_COMMITTER_NAME: 'stress', GIT_COMMITTER_EMAIL: 'stress@example.invalid' } });
}

function writeAgentsPack(dir, count) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'pack.json'), JSON.stringify({
    schema: 'cairn.pack/2', name: 'stress', title: 'Stress agents', description: 'Many agents for the hub stress test.',
    version: '0.1.0', cairn: '>=0.1 <1', layer: 'contribution', requires: { packs: { core: '>=0.1 <1' } }, contributes: { agents: 'agents.json' },
  }, null, 2));
  const agents = Array.from({ length: count }, (_, i) => ({
    name: `stress-agent-${String(i).padStart(3, '0')}`,
    description: `Stress agent ${i}: ${words(i, 12)}.`,
    tier: ['fast', 'standard', 'deep'][i % 3],
    tools: ['read', 'search'],
    roster: `stress agent ${i}`,
    contract: `You are stress agent ${i}.\n\n## Workflow\n\n1. ${words(i, 20)}\n`,
  }));
  writeFileSync(join(dir, 'agents.json'), JSON.stringify({ schemaVersion: 1, agents }, null, 2));
}

// A usage ledger as `cairn usage collect` writes it: one row per model call, over the last 90 days,
// spread across tools and sessions (a heavy Claude Code user writes thousands of rows a day).
function writeLedger(file, o) {
  mkdirSync(dirname(file), { recursive: true });
  const now = Date.now();
  const tools = ['claude-code', 'copilot', 'kiro', 'claude-code'];
  const lines = [];
  for (let i = 0; i < o.ledger; i++) {
    const session = i % Math.max(1, o.sessions);
    const tool = tools[session % tools.length];
    const ts = new Date(now - ((o.ledger - i) / o.ledger) * 90 * 86400000).toISOString();
    lines.push(JSON.stringify({
      tool, session_id: `sess-${session}`, ts, model: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'][i % 3],
      unit: tool === 'claude-code' ? 'tokens' : tool === 'kiro' ? 'credit' : 'nano_aiu', cost_native: 1000 + (i % 97),
      input_tokens: 2000 + (i % 500), output_tokens: 300 + (i % 50), call_id: `call-${i}`,
    }));
  }
  writeFileSync(file, `${lines.join('\n')}\n`);
}

// The session summary the collect job writes (~/.cairn/hub/sessions.json), with a trace per session:
// one session per ledger session, up to 12 hand-offs each, some nested, for Team › Work.
function writeSessionsFile(home, o) {
  const now = Date.now();
  const tools = ['claude-code', 'copilot', 'kiro', 'claude-code'];
  const agents = ['planner', 'developer', 'qa', 'developer', 'qa', 'committer', 'explore', 'docs-keeper', 'brain-keeper'];
  const sessions = {};
  for (let i = 0; i < o.sessions; i++) {
    const tool = tools[i % tools.length];
    const start = now - ((o.sessions - i) / o.sessions) * 90 * 86400000;
    const iso = (min) => new Date(start + min * 60000).toISOString();
    const n = 2 + (i % 11);
    const calls = Array.from({ length: n }, (_, k) => ({
      order: k + 1, agent: agents[(i + k) % agents.length], parent: k > 2 && k % 4 === 0 ? k : null, turn: Math.floor(k / 4), ts: iso(2 + k * 3), doneTs: iso(4 + k * 3),
      sub: k > 2 && k % 4 === 0, ok: k % 13 === 7 ? false : true, model: null, tokens: 5000 + k * 900, toolCalls: 6, durationMs: 120000, durationExact: true, aiuNano: null,
      kinds: { read: 3 + (k % 4), edit: k % 3, run: k % 2 },
    }));
    sessions[`${tool}:sess-${i}`] = {
      harness: tool, id: `sess-${i}`, started: iso(0), agent: 'coordinator', dispatches: n, calls, callsOmitted: 0, turns: Math.ceil(n / 4), skillLoads: 1,
      lead: 'coordinator', ended: iso(5 + n * 3),
      flow: { turns: Array.from({ length: Math.ceil(n / 4) }, (_, t) => ({ ts: iso(t * 12), origin: 'user', kinds: { read: 2 } })), turnsOmitted: 0, mainKinds: { read: 4 }, unowned: 0 },
    };
  }
  mkdirSync(join(home, 'hub'), { recursive: true });
  writeFileSync(join(home, 'hub', 'sessions.json'), `${JSON.stringify({ schema: 'cairn.hub-sessions/1', generated: new Date(now).toISOString(), days: 90, sessions })}\n`);
}

export async function buildSandbox(o, log = () => {}) {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-hub-stress-'));
  const home = join(sandbox, '.cairn');
  mkdirSync(home, { recursive: true });
  const vault = join(sandbox, 'vault');
  // Every Cairn write in the sandbox (the registry's copy kept at each save, too) goes to its own home.
  process.env.CAIRN_HOME = home;
  const t0 = performance.now();
  writeBrain(vault, { id: 'own', notes: o.own });
  const { upsertBrain } = await import('../core/brain/brains.mjs');
  for (let b = 0; b < o.brains; b++) {
    const id = `brain-${String(b).padStart(3, '0')}`;
    const root = join(sandbox, 'brains', id);
    writeBrain(root, { id, notes: o.notes });
    if (o.git) {
      git(root, 'init', '-q', '-b', 'main');
      git(root, 'add', '-A');
      git(root, 'commit', '-q', '-m', 'stress');
      // Some brains with work in progress: git status then lists changes.
      if (b / o.brains < o.dirty) for (let i = 0; i < 20; i++) writeFileSync(join(root, 'Inbox', `wip ${i}.md`), `---\ntype: concept\ntitle: wip ${i}\nsummary: work in progress note for the stress test.\nclassification: internal\nupdated: 2026-12-15\n---\n\nwip\n`);
    }
    upsertBrain({ id, kind: b % 4 === 0 ? 'team' : 'pod', access: b % 2 ? 'write' : 'read', path: root }, vault);
  }
  // A few unreachable and URL-backed brains, like a real registry after a folder moved.
  upsertBrain({ id: 'gone-brain', kind: 'pod', access: 'read', path: join(sandbox, 'moved-away') }, vault);
  upsertBrain({ id: 'remote-brain', kind: 'provider', access: 'read', url: 'https://example.invalid/brain' }, vault);
  if (o.agents > 0) {
    const packDir = join(sandbox, 'stress-pack');
    writeAgentsPack(packDir, o.agents);
    const { addPack } = await import('../core/pack-source/add.mjs');
    addPack({ home, source: packDir });
    const { listPackDefinitions } = await import('../core/packs.mjs');
    const names = listPackDefinitions({ home }).map(({ name }) => name);
    writeFileSync(join(home, 'config.json'), JSON.stringify({ packs: [...new Set([...names, 'stress'])] }, null, 2));
  }
  if (o.ledger > 0) writeLedger(join(home, 'usage', 'ledger.jsonl'), o);
  if (o.sessions > 0) writeSessionsFile(home, o);
  log(`sandbox built in ${Math.round(performance.now() - t0)} ms: ${sandbox}`);
  return { sandbox, home, vault };
}

// ---------- measuring ----------

function call(port, path) {
  return new Promise((ok, ko) => {
    const started = performance.now();
    const req = httpRequest({ host: '127.0.0.1', port, path, headers: { host: `127.0.0.1:${port}` } }, (res) => {
      let size = 0;
      res.on('data', (c) => { size += c.length; });
      res.on('end', () => ok({ status: res.statusCode, ms: performance.now() - started, bytes: size }));
    });
    req.on('error', ko);
    req.end();
  });
}

// Pings /api/health every 20 ms while `work` runs: the slowest ping is how long a window would wait
// for anything at all (a page, a screen, the app's own health check) during that work.
async function withPing(port, work) {
  let stop = false;
  let worst = 0;
  const pinger = (async () => {
    while (!stop) {
      const r = await call(port, '/api/health').catch(() => ({ ms: 0 }));
      worst = Math.max(worst, r.ms);
      await new Promise((ok) => setTimeout(ok, 20));
    }
  })();
  const loop = stallMeter();
  try {
    return { result: await work(), loop };
  } finally {
    stop = true;
    await pinger;
    loop.stop();
    Object.assign(work, { worstPing: worst });
  }
}

// The longest time the server's thread could not run a 5 ms timer: how long it answered nothing at all.
function stallMeter() {
  let last = performance.now();
  let max = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    max = Math.max(max, now - last - 5);
    last = now;
  }, 5);
  return { get max() { return Math.max(max, performance.now() - last - 5) * 1e6; }, stop() { clearInterval(timer); } };
}

export const ENDPOINTS = [
  '/api/overview', '/api/brief', '/api/brain/brains', '/api/brain/context', '/api/brain/health', '/api/brain/timeline',
  '/api/brain/search?q=release%20brain', '/api/brain/search/all?q=release%20brain', '/api/brain/route?q=release',
  '/api/agents', '/api/install', '/api/usage', '/api/usage?days=90', '/api/usage/savings', '/api/quality', '/api/proposals', '/api/maintenance', '/api/settings',
  '/api/agents/work', '/api/agents/work?days=90', '/api/agents/work/session?tool=claude-code&id=sess-0',
];

export async function measure(o, { home, vault }, log = () => {}) {
  const { createHub } = await import('../core/hub/server.mjs');
  const roots = { copilot: join(home, 'no-copilot'), kiro: join(home, 'no-kiro'), vscode: join(home, 'no-vscode') };
  const hub = createHub({ home, vault, roots, ledgerPath: join(home, 'usage', 'ledger.jsonl') });
  const report = { load: { brains: o.brains, notesPerBrain: o.notes, ownNotes: o.own, agents: o.agents, ledgerRows: o.ledger }, startup: {}, endpoints: [] };
  const warmLoop = stallMeter();
  let t = performance.now();
  await hub.warm();
  warmLoop.stop();
  report.startup.warmMs = Math.round(performance.now() - t);
  report.startup.warmStallMs = Math.round(warmLoop.max / 1e6);
  const { port } = await hub.listen(0);
  try {
    // First load: every screen of the app asks at once, as the desktop window does when it opens.
    t = performance.now();
    const first = await withPing(port, () => Promise.all(ENDPOINTS.map((path) => call(port, path).then((r) => ({ path, ...r })))));
    report.startup.firstBurstMs = Math.round(performance.now() - t);
    report.startup.firstBurstStallMs = Math.round(first.loop.max / 1e6);
    const firstByPath = new Map(first.result.map((r) => [r.path, r]));
    for (const path of ENDPOINTS) {
      const samples = [];
      let stall = 0;
      let worstPing = 0;
      for (let i = 0; i < o.repeat; i++) {
        const work = () => call(port, path);
        const { result, loop } = await withPing(port, work);
        samples.push(result.ms);
        stall = Math.max(stall, loop.max / 1e6);
        worstPing = Math.max(worstPing, work.worstPing ?? 0);
        if (result.status >= 500) log(`  ${path} answered ${result.status}`);
      }
      const row = {
        path,
        status: firstByPath.get(path)?.status,
        firstMs: Math.round(firstByPath.get(path)?.ms ?? 0),
        warmMs: Math.round(Math.min(...samples)),
        worstMs: Math.round(Math.max(...samples)),
        stallMs: Math.round(stall),
        healthMs: Math.round(worstPing),
        kb: Math.round((firstByPath.get(path)?.bytes ?? 0) / 1024),
      };
      report.endpoints.push(row);
    }
  } finally {
    await hub.close?.();
  }
  report.endpoints.push(await measureMainAway({ home, vault, roots }));
  return report;
}

// The main vault unplugged (a drive, a moved folder): the hub starts without it and the Brains screen still
// lists every other brain, from this computer's copy of the list. Measured once, cold, like a fresh start.
async function measureMainAway({ home, vault, roots }) {
  const { createHub } = await import('../core/hub/server.mjs');
  const configFile = join(home, 'config.json');
  let saved = null;
  try { saved = readFileSync(configFile, 'utf8'); } catch (cause) { if (cause.code !== 'ENOENT') throw cause; }
  const away = `${vault}-away`;
  renameSync(vault, away);
  writeFileSync(configFile, JSON.stringify({ ...(saved ? parseJson(saved) : {}), vault }, null, 2));
  const hub = createHub({ home, vault: null, roots, ledgerPath: join(home, 'usage', 'ledger.jsonl') });
  try {
    await hub.warm();
    const { port } = await hub.listen(0);
    const path = '/api/brain/brains';
    const { result, loop } = await withPing(port, () => call(port, path));
    const warm = await call(port, path);
    return { path: `${path} (main vault away)`, status: result.status, firstMs: Math.round(result.ms), warmMs: Math.round(warm.ms), worstMs: Math.round(Math.max(result.ms, warm.ms)), stallMs: Math.round(loop.max / 1e6), healthMs: 0, kb: Math.round((result.bytes ?? 0) / 1024) };
  } finally {
    await hub.close?.();
    renameSync(away, vault);
    if (saved === null) rmSync(configFile, { force: true }); else writeFileSync(configFile, saved);
  }
}

// Every screen in Chromium: time until no skeleton is left, the browser's own long tasks (main thread
// busy > 50 ms: the page cannot react), and how many elements the screen holds.
export const UI_SCREENS = { home: '#/', brains: '#/brain?brains=1', brain: '#/brain', team: '#/team', usage: '#/usage', quality: '#/quality', setup: '#/setup', improvements: '#/improvements', settings: '#/settings' };

async function measureUi(base, log) {
  const require = createRequire(import.meta.url);
  let pw;
  for (const name of ['playwright', 'playwright-core']) { try { pw = require(name); break; } catch { /* next */ } }
  if (!pw) { log('UI timing skipped: Playwright is not installed'); return []; }
  const browser = await pw.chromium.launch();
  const out = [];
  try {
    for (const [name, hash] of Object.entries(UI_SCREENS)) {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      await page.addInitScript(() => {
        window.__longTasks = [];
        try { new PerformanceObserver((list) => { for (const e of list.getEntries()) window.__longTasks.push(e.duration); }).observe({ type: 'longtask', buffered: true }); } catch { /* not supported */ }
      });
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      const t = performance.now();
      await page.goto(`${base}${hash}`);
      let ready = true;
      await page.waitForFunction(() => document.querySelector('main, #app') && !document.querySelector('.skeleton, .skeleton-lines, .chip-skeleton'), null, { timeout: 30000 }).catch(() => { ready = false; });
      const readyMs = Math.round(performance.now() - t);
      await page.waitForTimeout(300);
      const facts = await page.evaluate(() => ({ nodes: document.getElementsByTagName('*').length, longTasks: window.__longTasks.length, longestTask: Math.round(Math.max(0, ...window.__longTasks)), busy: Math.round(window.__longTasks.reduce((a, b) => a + b, 0)) }));
      out.push({ screen: name, readyMs: ready ? readyMs : null, ...facts, errors: errors.length });
      await page.close();
    }
  } finally {
    await browser.close();
  }
  return out;
}

function table(report) {
  const lines = [];
  lines.push(`load: ${report.load.brains} brains x ${report.load.notesPerBrain} notes, ${report.load.ownNotes} own notes, ${report.load.agents} extra agents, ${report.load.ledgerRows} usage rows`);
  lines.push(`warm: ${report.startup.warmMs} ms (longest stall ${report.startup.warmStallMs} ms); first burst of ${ENDPOINTS.length} GETs: ${report.startup.firstBurstMs} ms (longest stall ${report.startup.firstBurstStallMs} ms)`);
  lines.push('');
  lines.push('endpoint'.padEnd(42) + 'first'.padStart(8) + 'warm'.padStart(8) + 'worst'.padStart(8) + 'stall'.padStart(8) + 'health'.padStart(8) + 'KB'.padStart(7));
  for (const r of report.endpoints) {
    lines.push(`${r.path.slice(0, 41).padEnd(42)}${String(r.firstMs).padStart(8)}${String(r.warmMs).padStart(8)}${String(r.worstMs).padStart(8)}${String(r.stallMs).padStart(8)}${String(r.healthMs).padStart(8)}${String(r.kb).padStart(7)}`);
  }
  if (report.ui?.length) {
    lines.push('');
    lines.push('screen'.padEnd(14) + 'ready'.padStart(8) + 'longest'.padStart(9) + 'busy'.padStart(7) + 'nodes'.padStart(7) + 'errors'.padStart(8));
    for (const r of report.ui) lines.push(`${r.screen.padEnd(14)}${String(r.readyMs ?? 'never').padStart(8)}${String(r.longestTask).padStart(9)}${String(r.busy).padStart(7)}${String(r.nodes).padStart(7)}${String(r.errors).padStart(8)}`);
  }
  return lines.join('\n');
}

export function overBudget(report, budgets = CI_BUDGETS) {
  const problems = [];
  for (const r of report.endpoints) {
    if (r.status >= 500) problems.push(`${r.path} answered ${r.status}`);
    if (r.warmMs > budgets.warmGet) problems.push(`${r.path} warm ${r.warmMs} ms > ${budgets.warmGet}`);
    if (r.firstMs > budgets.coldGet) problems.push(`${r.path} first ${r.firstMs} ms > ${budgets.coldGet}`);
    if (r.stallMs > budgets.stall) problems.push(`${r.path} blocked the server ${r.stallMs} ms > ${budgets.stall}`);
    if (r.healthMs > budgets.health) problems.push(`${r.path} delayed /api/health ${r.healthMs} ms > ${budgets.health}`);
  }
  return problems;
}

async function main() {
  const o = args(process.argv.slice(2));
  const log = (line) => process.stderr.write(`${line}\n`);
  const fixture = await buildSandbox(o, log);
  process.env.CAIRN_HOME = fixture.home;
  let failed = false;
  try {
    const report = await measure(o, fixture, log);
    if (o.ui) {
      const { createHub } = await import('../core/hub/server.mjs');
      const roots = { copilot: join(fixture.home, 'no-copilot'), kiro: join(fixture.home, 'no-kiro'), vscode: join(fixture.home, 'no-vscode') };
      const hub = createHub({ home: fixture.home, vault: fixture.vault, roots });
      await hub.warm();
      const { port } = await hub.listen(0);
      // The launch address: the screens get the token (a plain address shows the locked page).
      report.ui = await measureUi(hub.launchUrl(), log);
      await hub.close?.();
    }
    console.log(table(report));
    if (o.json) writeFileSync(o.json, `${JSON.stringify(report, null, 2)}\n`);
    const problems = o.preset === 'ci' ? overBudget(report) : [];
    if (o.preset === 'ci') {
      if (problems.length) { failed = !o.reportOnly; console.log(`\nOver budget:\n- ${problems.join('\n- ')}`); } else console.log('\nAll within budget.');
    }
    if (process.env.GITHUB_STEP_SUMMARY) {
      const { appendFileSync } = await import('node:fs');
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Hub stress test (${o.preset}, ${process.platform})\n\n\`\`\`\n${table(report)}\n\`\`\`\n${problems.length ? `\nOver budget:\n\n- ${problems.join('\n- ')}\n` : ''}\n`);
    }
  } finally {
    if (o.keep) log(`kept: ${fixture.sandbox}`);
    else rmSync(fixture.sandbox, { recursive: true, force: true });
  }
  process.exit(failed ? 1 : 0);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(error.stack ?? error); process.exit(2); });
}
