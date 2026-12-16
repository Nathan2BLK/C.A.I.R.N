// Workspace: agent sessions driven through each tool's CLI (Claude Code stream-json, ACP for Copilot/Kiro/Codex).
// The CLIs are replaced by scripted fakes in test/fixtures/workspace; nothing here calls a model.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createHub } from '../core/hub/server.mjs';
import { autoAnswer, insideFolder } from '../core/workspace/drivers/acp.mjs';
import { claudeArgs, describeClaudeTool } from '../core/workspace/drivers/claude-code.mjs';
import { displayCommand, resolveLaunch, shimScript } from '../core/workspace/launch.mjs';
import { checkFolder, WorkspaceManager } from '../core/workspace/manager.mjs';
import { defaultAgent, listWorkspaceTools, toolById } from '../core/workspace/tools.mjs';
import { claudeTitle, claudeTitleFromText, copilotTitle, copilotTitleFromYaml } from '../core/workspace/titles.mjs';
import { compareModel, draftSentence, groupSessions, handoffText, sessionName, usageModel, relPath, workLog, workTraceDetail } from '../hub/ui/lib/model-workspace.mjs';
import { applyEvent, emptySession, reduceEvents, sessionFlow, sessionSummary } from '../hub/ui/lib/workspace-events.mjs';

const FIXTURES = resolve(fileURLToPath(new URL('.', import.meta.url)), 'fixtures', 'workspace');
const fake = (script, extra = []) => ({ ok: true, file: process.execPath, prefix: [join(FIXTURES, script), '--cairn-fake', ...extra], path: join(FIXTURES, script), via: 'exe' });
const fakeResolve = (extra = []) => (name) => fake(name === 'claude' ? 'fake-claude.mjs' : 'fake-acp.mjs', extra);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function until(read, check, { timeout = 8000, label = 'condition' } = {}) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = read();
    if (check(value)) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${label}: ${JSON.stringify(value).slice(0, 400)}`);
    await sleep(25);
  }
}

// Cleanup runs in one hook, processes first: Windows cannot delete a folder a live process works in.
function sandbox(t) {
  const root = mkdtempSync(join(tmpdir(), 'cairn-workspace-'));
  const before = [];
  t.after(async () => {
    for (const step of before.reverse()) await step();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const userHome = join(root, 'home');
  const cairnHome = join(userHome, '.cairn');
  const project = join(userHome, 'project');
  mkdirSync(cairnHome, { recursive: true });
  mkdirSync(project, { recursive: true });
  return { root, userHome, cairnHome, project, before };
}

function manager(t, box, options = {}) {
  const m = new WorkspaceManager({ cairnHome: box.cairnHome, userHome: box.userHome, resolve: fakeResolve(options.extra), ...options });
  box.before.push(() => m.close());
  return m;
}

// ---- event model ----

test('workspace events: the reducer folds a turn, skips replays and derives the session status', () => {
  const meta = { id: 'ws-test-1', tool: 'claude-code', cwd: '/p', startedAt: '2026-12-15T20:00:00.000Z' };
  const events = [
    { seq: 1, type: 'session.started', at: '2026-12-15T20:00:00.000Z', toolSessionId: 'abc' },
    { seq: 2, type: 'turn.started', at: '2026-12-15T20:00:01.000Z', text: 'Fix the chart' },
    { seq: 3, type: 'message.delta', at: '2026-12-15T20:00:02.000Z', id: 'm1', text: 'Look' },
    { seq: 4, type: 'message.delta', at: '2026-12-15T20:00:02.100Z', id: 'm1', text: 'ing.' },
    { seq: 5, type: 'tool.call', at: '2026-12-15T20:00:03.000Z', id: 't1', kind: 'edit', title: 'Edit src/a.ts', locations: ['/p/src/a.ts'], status: 'pending' },
    { seq: 6, type: 'permission.request', at: '2026-12-15T20:00:03.100Z', id: 'r1', callId: 't1', title: 'Edit src/a.ts', kind: 'edit', options: [{ id: 'allow', label: 'Allow', kind: 'allow_once' }, { id: 'deny', label: 'Deny', kind: 'reject_once' }] },
  ];
  let state = reduceEvents(events, meta);
  assert.equal(sessionSummary(state).status, 'needs-you');
  assert.deepEqual(state.pending, ['r1']);
  const message = state.items.find((item) => item.kind === 'assistant');
  assert.equal(message.text, 'Looking.');
  state = applyEvent(state, events[3]);
  assert.equal(state.items.find((item) => item.kind === 'assistant').text, 'Looking.', 'a replayed event is skipped');
  state = applyEvent(state, { seq: 7, type: 'permission.resolved', at: '2026-12-15T20:00:04.000Z', id: 'r1', optionId: 'allow', outcome: 'allowed', by: 'you' });
  state = applyEvent(state, { seq: 8, type: 'tool.update', at: '2026-12-15T20:00:05.000Z', id: 't1', status: 'completed' });
  assert.equal(sessionSummary(state).status, 'working');
  state = applyEvent(state, { seq: 9, type: 'usage', at: '2026-12-15T20:00:05.500Z', costUsd: 0.02 });
  state = applyEvent(state, { seq: 10, type: 'turn.ended', at: '2026-12-15T20:00:06.000Z', turn: 1, stop: 'end_turn' });
  const summary = sessionSummary(state);
  assert.equal(summary.status, 'ready');
  assert.equal(summary.title, 'Fix the chart');
  assert.ok(state.files.some((file) => file.endsWith('src/a.ts')));
  const flow = sessionFlow(state);
  assert.equal(flow.turns, 1);
  assert.ok(flow.runs.length >= 1);
});

test('workspace model: sessions group by what they need, usage stays in the tool\'s unit', () => {
  const groups = groupSessions([
    { id: 'a', status: 'working', updatedAt: '2026-12-15T20:00:00Z' },
    { id: 'b', status: 'needs-you', updatedAt: '2026-12-15T19:00:00Z' },
    { id: 'c', status: 'stopped', updatedAt: '2026-12-15T18:00:00Z' },
  ]);
  assert.equal(groups[0].rows[0].id, 'b', 'needs-you comes first');
  const claude = usageModel('claude-code', {});
  assert.match(claude.note, /end of each turn/);
  const kiro = usageModel('kiro', { contextUsed: 50, contextSize: 200 });
  assert.equal(kiro.context.ratio, 0.25);
  assert.equal(kiro.lines.length, 0);
  assert.equal(relPath('C:\\Code\\app', 'C:\\Code\\app\\src\\x.ts'), 'src/x.ts');
  assert.equal(relPath('/p', '/other/x.ts'), '/other/x.ts');
});

// ---- launching ----

test('workspace launch: Windows npm shims run their script with Node, never through a shell', () => {
  const shim = '/npm/copilot.cmd'; // absolute on the test machine; the shim text is the Windows one
  const text = '@ECHO off\r\nSETLOCAL\r\n"%_prog%"  "%dp0%\\node_modules\\@github\\copilot\\index.js" %*\r\n';
  const script = shimScript(shim, { read: () => text });
  assert.ok(script.replace(/\\/g, '/').endsWith('node_modules/@github/copilot/index.js'));
  const found = resolveLaunch(shim, { platform: 'win32', exists: () => true, read: () => text, nodePath: 'C:\\node\\node.exe' });
  assert.equal(found.ok, true);
  assert.equal(found.via, 'shim');
  assert.equal(found.file, 'C:\\node\\node.exe');
  assert.ok(found.prefix[0].replace(/\\/g, '/').endsWith('copilot/index.js'));
  const unreadable = resolveLaunch(shim, { platform: 'win32', exists: (path) => path === shim, read: () => 'node something' });
  assert.deepEqual([unreadable.ok, unreadable.reason], [false, 'shim-unreadable']);
  assert.equal(resolveLaunch('/nowhere/claude', { platform: 'linux', exists: () => false }).ok, false);
  assert.equal(displayCommand('claude', ['-p', '--agent', 'cairn:coordinator', 'two words']), 'claude -p --agent cairn:coordinator "two words"');
});

test('workspace tools: absent tools are listed as not found, the Cairn coordinator is the default agent when installed', (t) => {
  const box = sandbox(t);
  mkdirSync(join(box.userHome, '.claude', 'skills', 'cairn'), { recursive: true });
  assert.equal(defaultAgent(toolById('claude-code'), { home: box.userHome }), 'cairn:coordinator');
  assert.equal(defaultAgent(toolById('kiro'), { home: box.userHome }), null);
  const rows = listWorkspaceTools({ home: box.userHome, cairnHome: box.cairnHome, env: { PATH: '' }, platform: 'linux' });
  assert.deepEqual(rows.map((row) => row.id).sort(), ['claude-code', 'codex', 'copilot', 'kiro']);
  assert.ok(rows.every((row) => row.found === false));
  writeFileSync(join(box.cairnHome, 'config.json'), JSON.stringify({ ignoredTools: ['kiro'] }));
  const kept = listWorkspaceTools({ home: box.userHome, cairnHome: box.cairnHome, env: { PATH: '' }, platform: 'linux' });
  const kiro = kept.find((row) => row.id === 'kiro');
  assert.ok(!kiro || kiro.ignored === true, 'a tool switched off in Setup is not offered');
});

test('workspace claude driver: flags follow the approval level, tool calls get readable titles', () => {
  assert.deepEqual(claudeArgs({ level: 'plan', sessionId: 'a1b2c3d4-0000' }).slice(0, 1), ['-p']);
  assert.ok(claudeArgs({ level: 'plan' }).join(' ').includes('--permission-mode plan'));
  assert.ok(claudeArgs({ level: 'edits' }).join(' ').includes('--permission-mode acceptEdits'));
  assert.ok(claudeArgs({ level: 'ask', agent: 'cairn:coordinator' }).join(' ').includes('--agent cairn:coordinator'));
  assert.ok(claudeArgs({ resume: 'abc12345-ef' }).join(' ').includes('--resume abc12345-ef'));
  assert.ok(claudeArgs({ level: 'ask' }).includes('--permission-prompt-tool'));
  assert.equal(describeClaudeTool('Bash', { command: 'npm test' }).kind, 'execute');
  assert.equal(describeClaudeTool('Edit', { file_path: '/p/a.ts' }).kind, 'edit');
  assert.equal(describeClaudeTool('Agent', { subagent_type: 'cairn:planner' }).kind, 'agent');
});

test('workspace ACP: Cairn answers by itself only what the chosen level allows', () => {
  const options = [{ optionId: 'yes', kind: 'allow_once', name: 'Allow' }, { optionId: 'no', kind: 'reject_once', name: 'Reject' }];
  const picked = (answer) => answer?.option?.optionId ?? null;
  // A folder in this system's own form (C:\p on Windows, where /p is not a full path).
  const P = resolve('/p');
  const at = (...parts) => join(P, ...parts);
  assert.equal(insideFolder(P, [at('src', 'a.ts')]), true);
  assert.equal(insideFolder(P, [`${P}/../etc/passwd`]), false);
  assert.equal(autoAnswer('ask', { kind: 'edit', locations: [{ path: at('a.ts') }] }, options, P), null);
  assert.equal(picked(autoAnswer('edits', { kind: 'edit', locations: [{ path: at('a.ts') }] }, options, P)), 'yes');
  assert.equal(autoAnswer('edits', { kind: 'edit', locations: [{ path: resolve('/elsewhere/a.ts') }] }, options, P), null);
  assert.equal(autoAnswer('edits', { kind: 'execute' }, options, P), null);
  assert.equal(picked(autoAnswer('plan', { kind: 'execute' }, options, P)), 'no');
});

// ---- folders ----

test('workspace folders: relative paths, missing folders, the home folder and Cairn state are refused', (t) => {
  const box = sandbox(t);
  const check = (cwd) => checkFolder(cwd, { home: box.userHome, cairnHome: box.cairnHome });
  assert.throws(() => check('project'), /full path/);
  assert.throws(() => check(join(box.root, 'missing')), /No folder/);
  assert.throws(() => check(box.userHome), /home folder/);
  assert.throws(() => check(box.cairnHome), /Cairn's own state/);
  assert.throws(() => check(resolve('/')), /whole drive/);
  writeFileSync(join(box.project, 'file.txt'), 'x');
  assert.throws(() => check(join(box.project, 'file.txt')), /not a folder/);
  assert.ok(check(box.project).endsWith('project'));
});

// ---- sessions end to end with the fake CLIs ----

test('workspace manager: a Claude Code session asks, is answered, hands off, and keeps its history', async (t) => {
  const box = sandbox(t);
  const m = manager(t, box);
  const preview = m.plan({ tool: 'claude-code', cwd: box.project, agent: 'cairn:coordinator' });
  assert.match(preview.command, /^claude -p/);
  assert.ok(preview.warnings.some((w) => /hooks and MCP servers/.test(w)));
  const started = m.start({ tool: 'claude-code', cwd: box.project, text: 'please use an agent and ask permission', agent: 'cairn:coordinator' });
  assert.match(started.id, /^ws-[a-z0-9]+-[0-9a-f]{6}$/);
  const asking = await until(() => m.get(started.id), (g) => g.summary.status === 'needs-you', { label: 'permission' });
  m.answer(started.id, asking.state.pending[0], 'allow-session');
  const ready = await until(() => m.get(started.id), (g) => g.summary.status === 'ready', { label: 'end of turn' });
  assert.ok(ready.state.agents.some((agent) => agent.name === 'cairn:planner'), 'sub-agent shown');
  assert.ok(ready.state.usage.costUsd > 0);
  const planner = ready.state.agents.find((agent) => agent.name === 'cairn:planner');
  assert.ok(planner.tokens?.outputTokens > 0, 'tokens counted per agent while it works');
  assert.equal(planner.model, 'claude-sonnet-5-5');
  const main = ready.state.agents.find((agent) => agent.id === 'main');
  assert.equal(ready.state.live.outputTokens, (main.tokens?.outputTokens ?? 0) + planner.tokens.outputTokens, 'live total is the sum of the agents, each step counted once');
  assert.ok(ready.state.toolSessionId);

  m.prompt(started.id, 'slow please');
  await until(() => m.get(started.id), (g) => g.summary.status === 'working', { label: 'working' });
  m.interrupt(started.id);
  const stopped = await until(() => m.get(started.id), (g) => g.summary.status === 'ready', { label: 'interrupted' });
  assert.ok(stopped.state.items.some((item) => /interrupted/i.test(item.text ?? '')));

  m.prompt(started.id, 'print a secret');
  const masked = await until(() => m.get(started.id), (g) => g.summary.status === 'ready' && g.state.turn >= 3, { label: 'secret turn' });
  m.stop(started.id);
  await until(() => m.get(started.id), (g) => ['stopped', 'ended'].includes(g.summary.status), { label: 'stopped' });
  assert.ok(masked);
  const log = readFileSync(join(box.cairnHome, 'workspace', 'sessions', `${started.id}.jsonl`), 'utf8');
  assert.doesNotMatch(log, new RegExp(['ghp', 'abcdefghijklmnopqrstuvwxyz0123456789AB'].join('_')), 'secrets are masked before they are written');
  assert.doesNotMatch(log, /"message\.delta"/, 'streaming deltas are not kept on disk');

  // A new manager (hub restart) reads the history back.
  const again = new WorkspaceManager({ cairnHome: box.cairnHome, userHome: box.userHome, resolve: fakeResolve() });
  const row = again.list().find((r) => r.id === started.id);
  assert.ok(row);
  const reread = again.get(started.id);
  assert.ok(reread.state.items.some((item) => item.kind === 'user'));
  const events = again.events(started.id, 0);
  assert.ok(events.events.length > 0);
  assert.equal(events.live, false);
  again.forget(started.id);
  assert.equal(existsSync(join(box.cairnHome, 'workspace', 'sessions', `${started.id}.jsonl`)), false);
  assert.equal(again.list().some((r) => r.id === started.id), false);
});

test('workspace manager: a session the hub lost when it stopped is closed as lost on the next start', (t) => {
  const box = sandbox(t);
  const dir = join(box.cairnHome, 'workspace', 'sessions');
  mkdirSync(dir, { recursive: true });
  const id = 'ws-lost-000001';
  writeFileSync(join(dir, 'index.json'), JSON.stringify({ schema: 'cairn.workspace/1', sessions: [{ id, tool: 'claude-code', cwd: box.project, title: 'Old', status: 'working', startedAt: '2026-12-15T10:00:00Z', updatedAt: '2026-12-15T10:01:00Z' }] }));
  writeFileSync(join(dir, `${id}.jsonl`), `${JSON.stringify({ seq: 1, type: 'session.started', at: '2026-12-15T10:00:00Z' })}\n${JSON.stringify({ seq: 2, type: 'turn.started', at: '2026-12-15T10:00:01Z', text: 'Old' })}\n`);
  const m = new WorkspaceManager({ cairnHome: box.cairnHome, userHome: box.userHome, resolve: fakeResolve() });
  const row = m.list().find((r) => r.id === id);
  assert.ok(row);
  assert.notEqual(row.status, 'working');
  assert.match(readFileSync(join(dir, `${id}.jsonl`), 'utf8'), /"lost"/);
});

test('workspace manager: a crash and an error result end the turn with a reason', async (t) => {
  const box = sandbox(t);
  const m = manager(t, box);
  const crashed = m.start({ tool: 'claude-code', cwd: box.project, text: 'crash now' });
  const end = await until(() => m.get(crashed.id), (g) => ['failed', 'ended'].includes(g.summary.status), { label: 'crash' });
  assert.equal(end.summary.status, 'failed');
  const failing = m.start({ tool: 'claude-code', cwd: box.project, text: 'fail please' });
  // Wait for the error notice itself: on a slow runner another notice can arrive first.
  const failed = await until(() => m.get(failing.id), (g) => g.state.items.some((item) => item.kind === 'notice' && /login|API key/i.test(item.text ?? '')), { label: 'error result' });
  assert.ok(failed.state.items.some((item) => /login|API key/i.test(item.text ?? '')));
});

test('workspace manager: an ACP session (Kiro) streams, lets Cairn allow edits in the folder, and asks for commands', async (t) => {
  const box = sandbox(t);
  const m = manager(t, box);
  const started = m.start({ tool: 'kiro', cwd: box.project, text: 'plan then ask permission', level: 'edits', agent: 'cairn-coordinator' });
  const asking = await until(() => m.get(started.id), (g) => g.summary.status === 'needs-you', { label: 'ACP permission' });
  assert.ok(asking.state.plan?.length >= 2, 'plan entries arrive');
  assert.ok(asking.state.items.some((item) => item.kind === 'permission' && item.by === 'cairn'), 'the edit was allowed by Cairn');
  m.answer(started.id, asking.state.pending[0], 'no');
  const done = await until(() => m.get(started.id), (g) => g.summary.status === 'ready', { label: 'ACP end of turn' });
  assert.ok(done.state.usage.contextSize > 0);

  m.prompt(started.id, 'slow');
  await until(() => m.get(started.id), (g) => g.summary.status === 'working', { label: 'ACP working' });
  m.interrupt(started.id);
  await until(() => m.get(started.id), (g) => g.summary.status === 'ready', { label: 'ACP cancelled' });
  m.stop(started.id);
  await until(() => m.get(started.id), (g) => ['stopped', 'ended'].includes(g.summary.status), { label: 'ACP stopped' });
});

test('workspace manager: an ACP agent that needs sign-in says so in plain words', async (t) => {
  const box = sandbox(t);
  const m = manager(t, box, { extra: ['--noauth'] });
  const started = m.start({ tool: 'copilot', cwd: box.project, text: 'hello' });
  const failed = await until(() => m.get(started.id), (g) => g.summary.status === 'failed', { label: 'auth failure' });
  assert.ok(failed.state.items.some((item) => /sign in|signed in|log in|login/i.test(item.text ?? '')), JSON.stringify(failed.state.items));
});

test('workspace manager: input is checked before anything starts', (t) => {
  const box = sandbox(t);
  const m = manager(t, box);
  assert.throws(() => m.plan({ tool: 'nope', cwd: box.project }), (e) => e.status === 400 && e.code === 'unknown_tool');
  assert.throws(() => m.plan({ tool: 'kiro', cwd: box.project, level: 'yolo' }), (e) => e.code === 'invalid_level');
  assert.throws(() => m.plan({ tool: 'kiro', cwd: box.project, agent: 'a b; rm' }), (e) => e.code === 'invalid_agent');
  assert.throws(() => m.plan({ tool: 'kiro', cwd: box.project, maxBudgetUsd: -1 }), (e) => e.code === 'invalid_budget');
  const missing = new WorkspaceManager({ cairnHome: box.cairnHome, userHome: box.userHome, resolve: () => ({ ok: false, reason: 'not-found' }) });
  assert.throws(() => missing.plan({ tool: 'codex', cwd: box.project }), (e) => e.status === 409 && e.code === 'tool_not_found');
  assert.throws(() => m.prompt('ws-none-000000', 'x'), (e) => e.status === 404);
});

// ---- hub routes ----

function call(port, method, path, body, token) {
  return new Promise((done, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, 'content-type': 'application/json', ...(token ? { 'x-cairn-token': token } : {}) } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => done({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null') }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(JSON.stringify(body));
    req.end();
  });
}

test('hub workspace API: every route, reads included, needs the token; sessions start, stream and stop', async (t) => {
  const box = sandbox(t);
  const ui = join(box.root, 'ui');
  mkdirSync(ui, { recursive: true });
  writeFileSync(join(ui, 'index.html'), '<!doctype html><html><head></head><body></body></html>');
  const m = new WorkspaceManager({ cairnHome: box.cairnHome, userHome: box.userHome, resolve: fakeResolve() });
  const toolsSeam = async () => [{ id: 'claude-code', name: 'Claude Code', found: true }];
  const roots = { copilot: join(box.root, 'no-copilot'), kiro: join(box.root, 'no-kiro'), vscode: join(box.root, 'no-vscode') };
  const hub = createHub({ home: box.cairnHome, vault: null, roots, uiDir: ui, ledgerPath: join(box.cairnHome, 'usage', 'ledger.jsonl'), workspace: { manager: m, toolsSeam } });
  const { port } = await hub.listen(0);
  box.before.push(async () => { await m.close(); await hub.close(); });

  assert.equal((await call(port, 'GET', '/api/workspace')).status, 403, 'a read without the token is refused');
  const list = await call(port, 'GET', '/api/workspace', undefined, hub.token);
  assert.equal(list.status, 200);
  assert.equal(list.json.resource, 'workspace');
  assert.deepEqual(list.json.data.levels, ['ask', 'edits', 'plan']);

  const preview = await call(port, 'POST', '/api/workspace/sessions', { preview: true, tool: 'claude-code', cwd: box.project }, hub.token);
  assert.equal(preview.status, 200);
  assert.match(preview.json.data.command, /^claude -p/);
  const comparePreview = await call(port, 'POST', '/api/workspace/sessions', { preview: true, tools: ['claude-code', 'kiro'], cwd: box.project, level: 'plan' }, hub.token);
  assert.deepEqual(comparePreview.json.data.runs.map((r) => r.tool), ['claude-code', 'kiro']);
  assert.equal((await call(port, 'POST', '/api/workspace/sessions', { tools: ['claude-code', 'kiro'], cwd: box.project, level: 'ask', text: 'x' }, hub.token)).status, 400);
  const bad = await call(port, 'POST', '/api/workspace/sessions', { tool: 'claude-code', cwd: box.userHome, text: 'x' }, hub.token);
  assert.equal(bad.status, 400);

  const created = await call(port, 'POST', '/api/workspace/sessions', { tool: 'claude-code', cwd: box.project, text: 'hello there' }, hub.token);
  assert.equal(created.status, 201);
  const id = created.json.data.session.id;
  const events = await call(port, 'GET', `/api/workspace/sessions/${id}/events?after=0&wait=3000`, undefined, hub.token);
  assert.equal(events.status, 200);
  assert.ok(events.json.data.events.length > 0);
  await until(() => m.get(id), (g) => g.summary.status === 'ready', { label: 'hub session ready' });
  const one = await call(port, 'GET', `/api/workspace/sessions/${id}`, undefined, hub.token);
  assert.equal(one.json.data.summary.id, id);
  const settings = await call(port, 'POST', `/api/workspace/sessions/${id}/settings`, { level: 'edits' }, hub.token);
  assert.equal(settings.status, 200);
  assert.equal(settings.json.data.mode, 'edits');
  assert.equal((await call(port, 'POST', `/api/workspace/sessions/${id}/settings`, { level: 'edits' })).status, 403, 'settings need the token');
  assert.equal((await call(port, 'POST', `/api/workspace/sessions/${id}/settings`, {}, hub.token)).status, 400);
  assert.equal((await call(port, 'POST', `/api/workspace/sessions/${id}/stop`, {}, hub.token)).status, 200);
  assert.equal((await call(port, 'GET', '/api/workspace/sessions/../../etc', undefined, hub.token)).status, 404);
  assert.equal((await call(port, 'POST', `/api/workspace/sessions/${id}/explode`, {}, hub.token)).status, 404);
});

test('workspace trace: a live session maps onto the Team › Work trace shape, running runs stay open', () => {
  const at = (s) => `2026-12-15T20:00:${String(s).padStart(2, '0')}.000Z`;
  const state = reduceEvents([
    { seq: 1, type: 'session.started', at: at(0) },
    { seq: 2, type: 'turn.started', at: at(1), text: 'Go' },
    { seq: 3, type: 'tool.call', at: at(2), id: 'a1', kind: 'agent', name: 'Agent', title: 'Hand off' },
    { seq: 4, type: 'agent.started', at: at(2), id: 'a1', parent: 'main', name: 'cairn:planner' },
    { seq: 5, type: 'tool.call', at: at(3), id: 'r1', agent: 'a1', kind: 'read', title: 'Read a' },
    { seq: 6, type: 'usage', at: at(3), step: 'm1', agent: 'a1', model: 'claude-sonnet-5-5', inputTokens: 100, outputTokens: 10, cacheWriteTokens: 5 },
    { seq: 7, type: 'usage', at: at(4), step: 'm1', agent: 'a1', inputTokens: 100, outputTokens: 40, cacheWriteTokens: 5 },
    { seq: 8, type: 'tool.call', at: at(4), id: 'a2', agent: 'a1', kind: 'agent', name: 'Agent', title: 'Hand off' },
    { seq: 9, type: 'agent.started', at: at(4), id: 'a2', parent: 'a1', name: 'cairn:explore' },
    { seq: 10, type: 'agent.ended', at: at(6), id: 'a2', ok: true },
  ], { id: 'ws-trace-1', tool: 'claude-code', agentName: 'cairn:coordinator' });
  const detail = workTraceDetail(state, { now: Date.parse(at(9)) });
  assert.equal(detail.lead, 'cairn:coordinator');
  assert.equal(detail.turnsAt.length, 1);
  const [planner, explore] = detail.calls;
  assert.deepEqual([planner.agent, planner.parent, planner.doneTs, planner.ok], ['cairn:planner', null, null, null]);
  assert.equal(planner.tokens, 145, 'a repeated step replaces its numbers');
  assert.equal(planner.ms, 7000);
  assert.equal(planner.kinds.read, 1);
  assert.deepEqual([explore.parent, explore.ok, explore.ms], [1, true, 2000]);
  assert.equal(state.live.outputTokens, 40);
});

test('workspace trace: live fields show what each agent runs now, and the step log reads in plain words', () => {
  const state = reduceEvents([
    { seq: 1, type: 'session.started', at: '2026-12-15T20:00:00.000Z' },
    { seq: 2, type: 'turn.started', at: '2026-12-15T20:00:01.000Z', text: 'Go' },
    { seq: 3, type: 'tool.call', at: '2026-12-15T20:00:02.000Z', id: 'a1', kind: 'agent', name: 'Agent', title: 'Hand off to cairn:planner', status: 'in_progress' },
    { seq: 4, type: 'agent.started', at: '2026-12-15T20:00:02.000Z', id: 'a1', parent: 'main', name: 'cairn:planner' },
    { seq: 5, type: 'tool.call', at: '2026-12-15T20:00:03.000Z', id: 'r1', agent: 'a1', kind: 'execute', title: 'npm test', status: 'in_progress' },
  ], { id: 'ws-trace-2', tool: 'claude-code' });
  const detail = workTraceDetail(state, { now: Date.parse('2026-12-15T20:00:05.000Z') });
  assert.equal(detail.live, true);
  assert.deepEqual(detail.calls[0].current, { kind: 'run', title: 'npm test' });
  assert.equal(detail.now, '2026-12-15T20:00:05.000Z');
  const log = workLog(state);
  assert.deepEqual(log.map((entry) => entry.kind), ['you', 'handoff', 'run']);
  assert.equal(log[2].agent, 'cairn:planner');
});

test('cairn workspace run: prints each step, refuses approvals with no terminal to ask, keeps the history', async (t) => {
  const { runWorkspace } = await import('../cli/commands/workspace.mjs');
  const box = sandbox(t);
  let out = '';
  let err = '';
  const make = (options) => new WorkspaceManager({ ...options, userHome: box.userHome, resolve: fakeResolve() });
  const code = await runWorkspace(['run', '--tool', 'claude-code', '--cwd', box.project, '--home', box.cairnHome, 'ask', 'permission'], {
    env: {}, write: (s) => { out += s; }, writeErr: (s) => { err += s; }, manager: make, interactive: false, signal: null,
  });
  assert.match(out, /Turn ended/);
  assert.match(out, /History kept: ws-/);
  assert.match(err, /Refused \(no terminal to ask\)/);
  assert.equal(code, 0);
  let listed = '';
  assert.equal(await runWorkspace(['list', '--json', '--home', box.cairnHome], { env: {}, write: (s) => { listed += s; }, manager: make }), 0);
  assert.equal(JSON.parse(listed).sessions.length, 1);
  assert.equal(await runWorkspace(['run', '--tool', 'claude-code'], { env: {}, write: () => {}, writeErr: () => {} }), 1);
});

test('workspace compare: the same task on several tools, Plan only, all checked before any starts', async (t) => {
  const box = sandbox(t);
  const m = manager(t, box);
  assert.throws(() => m.planMany({ tools: ['kiro'], cwd: box.project, level: 'plan' }), (e) => e.code === 'invalid_tools');
  assert.throws(() => m.planMany({ tools: ['kiro', 'kiro'], cwd: box.project, level: 'plan' }), (e) => e.code === 'invalid_tools');
  assert.throws(() => m.planMany({ tools: ['kiro', 'copilot'], cwd: box.project, level: 'edits' }), (e) => e.code === 'compare_needs_plan');
  assert.throws(() => m.startMany({ tools: ['kiro', 'nope'], cwd: box.project, level: 'plan', text: 'x' }), (e) => e.code === 'unknown_tool');
  assert.equal(m.list().length, 0, 'nothing started when one tool is wrong');
  const { group, sessions } = m.startMany({ tools: ['claude-code', 'kiro'], cwd: box.project, level: 'plan', text: 'plan the export', agents: { kiro: 'cairn-coordinator' } });
  assert.match(group, /^cmp-/);
  assert.equal(sessions.length, 2);
  const done = await until(() => sessions.map((s) => m.get(s.id)), (all) => all.every((g) => g.summary.status === 'ready'), { label: 'both ready' });
  assert.ok(done.every((g) => g.summary.group === group && g.state.mode === 'plan'));
  const cards = compareModel(m.list().filter((row) => row.group === group));
  assert.deepEqual(cards.map((c) => c.tool), ['Claude Code', 'Kiro CLI'], 'by name, none first');
  assert.match(cards[0].figures, /tool call/);
  assert.match(cards[1].figures, /% context/, "Kiro's own unit: how full its context is");
});

test('workspace hand-off: another tool gets the task and the last answer as its brief', () => {
  const state = reduceEvents([
    { seq: 1, type: 'turn.started', at: '2026-12-15T20:00:00.000Z', text: 'Plan the export' },
    { seq: 2, type: 'message', at: '2026-12-15T20:00:01.000Z', id: 'x', agent: 'a1', text: 'sub-agent notes' },
    { seq: 3, type: 'message', at: '2026-12-15T20:00:02.000Z', id: 'y', text: '1. Add exportToMarkdown 2. Add the button' },
    { seq: 4, type: 'turn.ended', at: '2026-12-15T20:00:03.000Z', turn: 1, stop: 'end_turn' },
  ], { id: 'ws-h-1', tool: 'kiro' });
  const brief = handoffText(state);
  assert.match(brief, /^Kiro CLI worked on: Plan the export/);
  assert.match(brief, /Add exportToMarkdown/);
  assert.doesNotMatch(brief, /sub-agent notes/, 'only the lead agent\'s answer');
  assert.equal(handoffText(reduceEvents([], { id: 'ws-h-2', tool: 'kiro' })), null);
});

// ---- names the tools give their sessions, settings changed mid-session, the new-session draft ----

test('workspace titles: Claude Code /rename wins over its generated title, Copilot reads its session summary', (t) => {
  const lines = [
    JSON.stringify({ type: 'summary', summary: 'Old summary' }),
    JSON.stringify({ type: 'ai-title', aiTitle: 'Fix the export' }),
    JSON.stringify({ type: 'user', message: { content: 'hi' } }),
  ];
  assert.equal(claudeTitleFromText(lines.join('\n')), 'Fix the export');
  assert.equal(claudeTitleFromText([...lines, JSON.stringify({ type: 'custom-title', customTitle: '  My   name ' })].join('\n')), 'My name');
  assert.equal(claudeTitleFromText('not json\n{"type":"user"}'), null);
  assert.equal(copilotTitleFromYaml('id: abc\nsummary: "Tidy the README"\ncwd: /x\n'), 'Tidy the README');
  assert.equal(copilotTitleFromYaml('id: abc\n'), null);

  const box = sandbox(t);
  const id = '0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b';
  mkdirSync(join(box.userHome, '.claude', 'projects', 'C--code-app'), { recursive: true });
  writeFileSync(join(box.userHome, '.claude', 'projects', 'C--code-app', `${id}.jsonl`), `${lines.join('\n')}\n`);
  assert.equal(claudeTitle(id, { home: box.userHome }), 'Fix the export');
  assert.equal(claudeTitle('../../etc', { home: box.userHome }), null, 'ids that could leave the folder are refused');
  mkdirSync(join(box.userHome, '.copilot', 'session-state', 'abc123def'), { recursive: true });
  writeFileSync(join(box.userHome, '.copilot', 'session-state', 'abc123def', 'workspace.yaml'), 'summary: Copilot named it\n');
  assert.equal(copilotTitle('abc123def', { home: box.userHome }), 'Copilot named it');
});

test('workspace manager: the tool\'s own session name reaches the session, live (ACP) or read after a turn (Claude Code)', async (t) => {
  const box = sandbox(t);
  const m = manager(t, box, { titleOf: (tool, sid) => (tool === 'claude-code' && sid ? 'Named by the tool' : null), titleDelays: [0] });
  const claude = m.start({ tool: 'claude-code', cwd: box.project, text: 'hello' });
  const named = await until(() => m.get(claude.id), (g) => g.summary.toolTitle === 'Named by the tool', { label: 'Claude Code title' });
  assert.equal(named.state.toolTitle, 'Named by the tool');
  assert.equal(sessionName(named.summary), 'Named by the tool');
  assert.equal(named.summary.title, 'hello', 'Cairn keeps its own title too');

  const kiro = m.start({ tool: 'kiro', cwd: box.project, text: 'give it a title' });
  const kiroNamed = await until(() => m.get(kiro.id), (g) => g.summary.toolTitle === 'Fix the login bug', { label: 'ACP session_info_update' });
  assert.equal(kiroNamed.state.toolTitle, 'Fix the login bug');
});

test('workspace manager: approvals change mid-session for every tool, the model only in Claude Code', async (t) => {
  const box = sandbox(t);
  const m = manager(t, box);
  const claude = m.start({ tool: 'claude-code', cwd: box.project, text: 'hello' });
  await until(() => m.get(claude.id), (g) => g.summary.status === 'ready', { label: 'first turn' });
  assert.throws(() => m.configure(claude.id, {}), /Send level or model/);
  assert.throws(() => m.configure(claude.id, { level: 'yolo' }), /Permission level/);
  const summary = m.configure(claude.id, { level: 'plan', model: 'opus' });
  assert.equal(summary.mode, 'plan');
  m.prompt(claude.id, 'settings?');
  const answered = await until(() => m.get(claude.id), (g) => g.state.items.some((i) => i.kind === 'assistant' && /mode=plan model=opus/.test(i.text)), { label: 'Claude Code got the new settings' });
  assert.equal(answered.state.mode, 'plan');
  assert.equal(answered.state.model, 'opus');
  assert.ok(answered.state.items.some((i) => i.kind === 'notice' && /Plan only/.test(i.text)), 'the trail says what changed');

  const kiro = m.start({ tool: 'kiro', cwd: box.project, text: 'hello', level: 'ask' });
  await until(() => m.get(kiro.id), (g) => g.summary.status === 'ready', { label: 'ACP turn' });
  assert.throws(() => m.configure(kiro.id, { model: 'opus' }), /keeps the model/);
  assert.equal(m.configure(kiro.id, { level: 'edits' }).mode, 'edits');
  m.prompt(kiro.id, 'ask permission');
  const asking = await until(() => m.get(kiro.id), (g) => g.summary.status === 'needs-you', { label: 'ACP asks for the command only' });
  assert.ok(asking.state.items.some((item) => item.kind === 'permission' && item.by === 'cairn'), 'edits are now allowed by Cairn');
});

test('workspace draft: one sentence says what sending the first message will do', () => {
  const claude = { id: 'claude-code', name: 'Claude Code' };
  assert.equal(draftSentence({ tools: [claude], level: 'ask', agent: 'cairn:coordinator', folder: 'C:\\code\\app' }),
    'Claude Code starts in app as cairn:coordinator, and asks you before anything that needs approval.');
  assert.match(draftSentence({ tools: [claude], level: 'plan', model: 'opus' }), /in the folder you choose with the tool's own agent on opus, and reads and plans/);
  assert.match(draftSentence({ tools: [claude, { id: 'kiro', name: 'Kiro CLI' }], compare: true, folder: '/x/app' }), /^Claude Code and Kiro CLI each get the same task in app/);
  assert.equal(draftSentence({ tools: [] }), 'Pick a tool to start.');
});
