// Workspace: all sessions on one page, projects (a folder and what your sessions did in it) and creations.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createHub } from '../core/hub/server.mjs';
import { pathOpenPlan } from '../core/support/open.mjs';
import { CreationIndex, creationKind, editCollector } from '../core/workspace/creations.mjs';
import { MAX_ASK_IN_LIST, WorkspaceManager } from '../core/workspace/manager.mjs';
import { coordinatorAnswered } from '../core/workspace/tools.mjs';
import { cleanName, PROJECT_COLORS, projectFolder, projectId, ProjectStore } from '../core/workspace/projects.mjs';
import { groupSessionsBy } from '../hub/ui/lib/model-workspace.mjs';
import { creationFilters, creationTitle, excerptLines, isActive, keepQuestions, linkLine, nowLine, openQuestions, overviewModel, parseTable, trustedUntil, workspaceView } from '../hub/ui/lib/model-ws-projects.mjs';

const FIXTURES = resolve(fileURLToPath(new URL('.', import.meta.url)), 'fixtures', 'workspace');
const fakeResolve = (name) => { const path = join(FIXTURES, name === 'claude' ? 'fake-claude.mjs' : 'fake-acp.mjs'); return { ok: true, file: process.execPath, prefix: [path, '--cairn-fake'], path, via: 'exe' }; };
const SECRET = ['ghp', 'abcdefghijklmnopqrstuvwxyz0123456789AB'].join('_');

async function until(read, check, label) {
  const end = Date.now() + 8000;
  for (;;) {
    const value = read();
    if (check(value)) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((done) => setTimeout(done, 25));
  }
}

// Cleanup runs in one hook, processes first: Windows cannot delete a folder a live process works in.
function sandbox(t) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'cairn-projects-')));
  const before = [];
  t.after(async () => { for (const step of before.reverse()) await step(); rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
  const cairnHome = join(root, 'home', '.cairn');
  const project = join(root, 'home', 'project');
  mkdirSync(cairnHome, { recursive: true });
  mkdirSync(project, { recursive: true });
  return { root, userHome: join(root, 'home'), cairnHome, project, before };
}
function manager(box) {
  const m = new WorkspaceManager({ cairnHome: box.cairnHome, userHome: box.userHome, resolve: fakeResolve });
  box.before.push(() => m.close());
  return m;
}

const edit = (id, path, { name = 'Edit', title = `Edit ${path}`, output = 'ok', status = 'completed', at = '2026-12-22T10:00:00.000Z' } = {}) => [
  { type: 'tool.call', id, kind: 'edit', name, title, locations: [path], status: 'pending', at },
  { type: 'tool.update', id, status, output, at },
];
/** A creation index over made-up sessions and their logs. */
function index(box, sessions) {
  const logs = join(box.root, 'logs');
  mkdirSync(logs, { recursive: true });
  mkdirSync(join(box.cairnHome, 'workspace'), { recursive: true });
  for (const { events = [], ...s } of sessions) writeFileSync(join(logs, `${s.id}.jsonl`), events.map((e) => JSON.stringify(e)).join('\n'));
  const rows = sessions.map(({ events = [], ...s }) => ({ title: s.id, tool: 'claude-code', lastSeq: events.length, ...s }));
  const make = () => new CreationIndex({ cairnHome: box.cairnHome, sessions: () => rows, logPath: (id) => join(logs, `${id}.jsonl`), projectOf: (row) => row.project ?? null });
  return { rows, logs, make, creations: make() };
}

// ---- projects ----

test('projects: one folder is one project, however its path is written; a chat belongs to none', () => {
  assert.equal(projectId('C:\\Code\\Notes\\', 'win32'), projectId('c:/code/notes', 'win32'));
  assert.equal(projectId('/code/Notes/', 'linux'), projectId('/code/Notes', 'linux'));
  assert.notEqual(projectId('/code/Notes', 'linux'), projectId('/code/notes', 'linux'), 'case matters on Linux');
  assert.equal(projectFolder({ cwd: '/home/.cairn/workspace/chats/ws-1', scratch: true }), null);
  assert.equal(projectFolder({ cwd: '/copies/ws-1', source: '/code/notes' }), '/code/notes', 'a session on a separate copy belongs to the folder it was copied from');
  assert.equal(cleanName('  a\n\u202Eb  '), 'a b');
});

test('projects: listed from sessions and by hand; same names are told apart; what is set survives, the folder is not touched', (t) => {
  const box = sandbox(t);
  const store = new ProjectStore({ cairnHome: box.cairnHome, platform: 'linux' });
  const sessions = [
    { id: 'a', cwd: '/work/app', live: true, status: 'needs-you', updatedAt: '2026-12-22T10:00:00Z' },
    { id: 'b', cwd: '/copies/b', source: '/work/app', live: false, status: 'needs-you', updatedAt: '2026-12-22T09:00:00Z' },
    { id: 'c', cwd: '/home/app', live: false, status: 'stopped', updatedAt: '2026-12-21T09:00:00Z' },
    { id: 'd', cwd: '/chats/d', scratch: true, live: true, status: 'ready' },
  ];
  const [first, second] = store.list(sessions);
  assert.deepEqual(readdirSync(box.cairnHome), [], 'listing writes nothing');
  assert.deepEqual([first.name, first.sessions, first.live, first.needs], ['app (work)', 2, 1, 1]);
  assert.equal(second.name, 'app (home)');
  assert.ok(PROJECT_COLORS.includes(first.color));
  store.save('/work/app', { name: 'Shop', color: 'tarn' });
  store.save('/work/empty');
  const named = store.list(sessions);
  assert.deepEqual(named.filter((p) => p.folder !== '/work/empty').map((p) => p.name), ['Shop', 'app'], 'the other one no longer needs its parent');
  assert.equal(named.find((p) => p.folder === '/work/empty').sessions, 0);
  store.save('/work/app', { color: 'ochre' });
  assert.deepEqual((({ name, color }) => [name, color])(store.list(sessions)[0].folder === '/work/app' ? store.list(sessions)[0] : store.list(sessions)[1]), ['Shop', 'ochre'], 'a colour alone keeps the name');
  store.forget(projectId('/work/app', 'linux'));
  assert.equal(store.list(sessions).find((p) => p.folder === '/work/app').named, false);
  writeFileSync(store.path, '{ not json');
  assert.equal(store.list(sessions).length, 2, 'an unreadable file costs the names, not the list');
});

test('workspace manager: a project is added, changed and taken off; bad input is refused', (t) => {
  const box = sandbox(t);
  const m = manager(box);
  const project = m.addProject({ folder: box.project, name: 'Notes', color: 'heather' });
  assert.deepEqual([project.name, project.color, project.sessions, project.added], ['Notes', 'heather', 0, true]);
  assert.throws(() => m.addProject({ folder: box.userHome }), /home folder|too wide/i);
  assert.throws(() => m.addProject({ folder: join(box.root, 'nowhere') }));
  assert.throws(() => m.editProject(project.id, { color: 'red' }), /colou?r/i);
  assert.throws(() => m.editProject('../../etc', { name: 'x' }));
  assert.equal(m.editProject(project.id, { name: 'Trail notes' }).name, 'Trail notes');
  m.removeProject(project.id);
  assert.deepEqual(m.listProjects(), []);
  assert.equal(existsSync(box.project), true);
});

// ---- the list carries what waits for the person ----

test('workspace list: a running session carries its open question, whole; none is written to the index', async (t) => {
  const box = sandbox(t);
  const m = manager(box);
  const { id } = m.start({ tool: 'claude-code', cwd: box.project, text: 'please ask permission' });
  const row = await until(() => m.list().find((s) => s.id === id), (s) => s.status === 'needs-you', 'a question');
  assert.equal(row.project, projectId(box.project));
  assert.equal(row.asks.length, 1);
  const state = m.get(id).state;
  assert.equal(row.asks[0].requestId, state.pending[0]);
  assert.deepEqual(row.asks[0].options, state.items.find((item) => item.requestId === row.asks[0].requestId).options, 'the tool\'s own answers, unchanged');
  m.answer(id, row.asks[0].requestId, row.asks[0].options[0].id);
  const done = await until(() => m.list().find((s) => s.id === id), (s) => s.status === 'ready', 'the end of the turn');
  assert.deepEqual(done.asks, []);
  await m.close();
  assert.doesNotMatch(readFileSync(join(box.cairnHome, 'workspace', 'sessions', 'index.json'), 'utf8'), /"(asks|doing|project)"/);
});

test('workspace list: a question too long for the list is not answerable from it', async (t) => {
  const box = sandbox(t);
  const m = manager(box);
  const { id } = m.start({ tool: 'claude-code', cwd: box.project, text: 'please ask permission' });
  await until(() => m.list().find((s) => s.id === id), (s) => s.status === 'needs-you', 'a question');
  const state = m.sessions.get(id).state;
  const item = state.items.find((i) => i.kind === 'permission');
  item.detail = 'x'.repeat(MAX_ASK_IN_LIST + 1);
  const [ask] = m.list().find((s) => s.id === id).asks;
  assert.equal(ask.long, true);
  assert.deepEqual(ask.options, [], 'you cannot allow what you have not been shown');
});

// ---- creations ----

test('creations: only finished edits count, and "made" is said only when the tool said so', () => {
  const edits = editCollector('/p');
  for (const event of [
    ...edit('1', '/p/a.md', { name: 'Write', output: 'File created successfully at: /p/a.md' }),
    ...edit('2', 'b.md'),
    ...edit('3', '/p/refused.md', { status: 'failed' }),
    { type: 'tool.call', id: '4', kind: 'read', locations: ['/p/read.md'], status: 'completed' },
    { type: 'tool.call', id: '5', kind: 'edit', title: 'Edit c', locations: ['/p/pending.md'], status: 'pending' },
  ]) edits.add(event);
  assert.deepEqual(edits.list().map((f) => [f.path, f.isNew]), [[resolve('/p/a.md'), true], [resolve('/p', 'b.md'), false]]);
  assert.deepEqual(['a.MD', 'b.csv', 'c.png', 'd.svg', 'e.html', 'f.pptx', 'g.mjs', 'Makefile'].map(creationKind), ['document', 'table', 'picture', 'diagram', 'page', 'slides', 'code', 'code']);
});

test('creations: before the first session the page is empty, not an error', async (t) => {
  const { creations } = index(sandbox(t), []);
  assert.deepEqual(await creations.list(), { creations: [], total: 0, counts: {}, outside: 0 });
});

test('creations: one per document, code together, chats by their folder; a log is read once', async (t) => {
  const box = sandbox(t);
  const chat = join(box.root, 'chat');
  mkdirSync(join(chat, '.hidden'), { recursive: true });
  writeFileSync(join(chat, 'plan.md'), '# Plan\n');
  writeFileSync(join(chat, '.hidden', 'x.md'), 'no');
  writeFileSync(join(box.project, 'guide.md'), '# Guide\n\nHello');
  const P = 'pr-aaaaaaaaaaaa';
  const { creations, make, logs } = index(box, [
    { id: 'ws-1', cwd: box.project, project: P, events: [...edit('1', join(box.project, 'guide.md'), { name: 'Write', output: 'File created successfully' }), ...edit('2', join(box.project, 'a.mjs')), ...edit('3', join(box.project, 'b.mjs')), ...edit('4', join(box.root, 'elsewhere.md'))] },
    { id: 'ws-2', cwd: box.project, project: P, events: edit('1', join(box.project, 'guide.md'), { at: '2026-12-22T11:00:00.000Z' }) },
    { id: 'ws-3', cwd: chat, scratch: true, project: null },
  ]);
  const all = await creations.list();
  assert.deepEqual(all.counts, { document: 2, code: 1 });
  assert.equal(all.outside, 1, 'a file outside the folder of its session is counted, not shown');
  const guide = all.creations.find((c) => c.name === 'guide.md');
  assert.deepEqual([guide.isNew, guide.sessions.map((s) => s.id), guide.excerpt], [true, ['ws-2', 'ws-1'], '# Guide\n\nHello']);
  assert.deepEqual(all.creations.find((c) => c.kind === 'code').files.map((f) => f.rel), ['a.mjs', 'b.mjs']);
  assert.doesNotMatch(JSON.stringify(all), new RegExp(JSON.stringify(box.root).slice(1, -1).replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')), 'no full path leaves the server');
  assert.deepEqual((await creations.list({ project: 'none' })).creations.map((c) => c.name), ['plan.md']);
  assert.deepEqual((await creations.list({ session: 'ws-1' })).total, 2);
  assert.deepEqual((await creations.list({ kind: 'document', limit: 1 })).creations.length, 1);
  rmSync(join(logs, 'ws-1.jsonl'));
  assert.equal((await make().list()).total, 3, 'read again from what was kept, not from the log');
  creations.forget('ws-1');
  assert.doesNotMatch(readFileSync(creations.cachePath, 'utf8'), /ws-1/);
});

test('creations: a preview masks secrets, says what is missing, and never follows a link out of the folder', async (t) => {
  const box = sandbox(t);
  const at = (name) => join(box.project, name);
  writeFileSync(at('keys.md'), `# Keys\n\ntoken: ${SECRET}\n`);
  writeFileSync(at('t.csv'), 'a,b\n1,2\n');
  writeFileSync(at('p.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1]));
  writeFileSync(at('d.pdf'), '%PDF');
  writeFileSync(at('swap.md'), 'mine');
  writeFileSync(join(box.root, 'private.md'), 'not yours');
  const names = ['keys.md', 't.csv', 'p.png', 'd.pdf', 'swap.md', 'gone.md'];
  const { creations } = index(box, [{ id: 'ws-1', cwd: box.project, project: null, events: names.flatMap((name, i) => edit(String(i), at(name))) }]);
  const list = (await creations.list()).creations;
  const read = (name) => creations.read(list.find((c) => c.name === name).id);
  const keys = await read('keys.md');
  assert.deepEqual([keys.content.as, keys.content.masked], ['markdown', 1]);
  assert.ok(!JSON.stringify([keys, list]).includes(SECRET));
  assert.equal((await read('t.csv')).content.as, 'table');
  assert.match((await read('p.png')).content.data, /^data:image\/png;base64,/);
  assert.equal((await read('d.pdf')).content.why, 'format');
  assert.equal((await read('gone.md')).content.why, 'missing');
  assert.equal(await creations.read('cr-0000000000000000'), null);
  if (process.platform !== 'win32') {
    rmSync(at('swap.md'));
    symlinkSync(join(box.root, 'private.md'), at('swap.md'));
    const swapped = await read('swap.md');
    assert.equal(swapped.content.why, 'missing', 'a file swapped for a link after the listing is not read');
    assert.ok(!JSON.stringify(swapped).includes('not yours'), 'nor its first lines');
    assert.equal((await creations.file(list.find((c) => c.name === 'swap.md').id)).path, null);
  }
});

// ---- HTTP ----

const call = (port, method, path, body, token) => new Promise((done, fail) => {
  const req = httpRequest({ host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, 'content-type': 'application/json', ...(token ? { 'x-cairn-token': token } : {}) } }, (res) => {
    let text = '';
    res.on('data', (chunk) => { text += chunk; });
    res.on('end', () => { let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } done({ status: res.statusCode, json }); });
  });
  req.on('error', fail);
  req.end(body === undefined ? undefined : JSON.stringify(body));
});

test('hub workspace API: projects and creations need the token, take ids and never paths, and open through one seam', async (t) => {
  const box = sandbox(t);
  const ui = join(box.root, 'ui');
  mkdirSync(ui);
  writeFileSync(join(ui, 'index.html'), '<!doctype html><html><head></head><body></body></html>');
  const m = new WorkspaceManager({ cairnHome: box.cairnHome, userHome: box.userHome, resolve: fakeResolve });
  const opened = [];
  const none = (name) => join(box.root, name);
  const hub = createHub({ home: box.cairnHome, vault: null, roots: { copilot: none('x'), kiro: none('y'), vscode: none('z') }, uiDir: ui, ledgerPath: join(box.cairnHome, 'usage', 'ledger.jsonl'),
    workspace: { manager: m, toolsSeam: async () => [], openSeam: (path, how) => { opened.push([path, how]); } } });
  const { port } = await hub.listen(0);
  box.before.push(async () => { await m.close(); await hub.close(); });
  const get = (path) => call(port, 'GET', path, undefined, hub.token);
  const post = (path, body) => call(port, 'POST', path, body, hub.token);

  assert.equal((await call(port, 'GET', '/api/workspace/creations')).status, 403);
  assert.equal((await call(port, 'POST', '/api/workspace/projects', { folder: box.project })).status, 403);
  const added = await post('/api/workspace/projects', { folder: box.project, name: 'Notes' });
  assert.equal(added.status, 201);
  const { id } = added.json.data.project;
  assert.deepEqual((await get('/api/workspace')).json.data.projects.map((p) => p.name), ['Notes']);
  assert.equal((await post(`/api/workspace/projects/${id}/edit`, { color: 'tarn' })).json.data.project.color, 'tarn');
  assert.equal((await post('/api/workspace/projects/pr-000000000000/edit', { name: 'x' })).status, 404);
  for (const query of ['project=../x', 'session=nope', 'kind=virus', 'limit=0', 'limit=abc']) assert.equal((await get(`/api/workspace/creations?${query}`)).status, 400, query);
  assert.equal((await get('/api/workspace/creations/..%2F..%2Fetc%2Fpasswd')).status, 404);

  const started = m.start({ tool: 'claude-code', cwd: null, text: 'hello there' });
  await until(() => m.get(started.id), (g) => g.summary.status === 'ready', 'ready');
  writeFileSync(join(m.get(started.id).state.cwd, 'answer.md'), '# Answer\n');
  const list = (await get('/api/workspace/creations?project=none')).json.data;
  assert.deepEqual(list.creations.map((c) => c.name), ['answer.md']);
  const one = `/api/workspace/creations/${list.creations[0].id}`;
  assert.equal((await get(one)).json.data.content.text, '# Answer\n');
  assert.equal((await post(`${one}/open`, { open: 'run' })).status, 400);
  assert.deepEqual(opened, []);
  assert.equal((await post(`${one}/open`, { open: 'folder' })).status, 200);
  assert.deepEqual(opened.map(([path, how]) => [path.endsWith('answer.md'), how]), [[true, 'folder']]);
  assert.equal((await post(`/api/workspace/projects/${id}/remove`, {})).status, 200);
  assert.deepEqual((await get('/api/workspace')).json.data.projects, []);
});

test('open a creation: the system\'s own opener, never a shell', () => {
  const plan = pathOpenPlan('/p/a b.md', 'file', 'darwin');
  assert.deepEqual(plan.args, ['/p/a b.md']);
  assert.deepEqual(pathOpenPlan('/p/a b.md', 'folder', 'linux').args, ['/p']);
});

// ---- the screens' models ----

const S = (id, extra = {}) => ({ id, title: id, tool: 'kiro', cwd: '/w/a', status: 'ready', live: true, project: 'pr-aaaaaaaaaaaa', updatedAt: `2026-12-22T10:00:0${id.length}Z`, ...extra });

test('workspace address: a session, a project or a wide view, never confused', () => {
  assert.deepEqual(workspaceView('ws-1-abc'), { view: 'session', session: 'ws-1-abc' });
  assert.deepEqual(workspaceView('pr-0123456789ab'), { view: 'project', project: 'pr-0123456789ab' });
  assert.deepEqual(['all', 'creations', undefined, 'new'].map((p) => workspaceView(p).view), ['all', 'creations', 'home', 'home']);
});

test('all sessions: what needs you first, earlier ones apart, empty projects shown, search across all', () => {
  const projects = [{ id: 'pr-aaaaaaaaaaaa', name: 'A', folder: '/w/a' }, { id: 'pr-bbbbbbbbbbbb', name: 'B', folder: '/w/b' }];
  const sessions = [S('one'), S('ask', { status: 'needs-you' }), S('old', { status: 'needs-you', live: false }), S('chat', { project: null, scratch: true, status: 'stopped', live: false })];
  const model = overviewModel(sessions, projects);
  assert.deepEqual(model.groups.map((g) => [g.id, g.active.map((s) => s.id), g.earlier.map((s) => s.id)]), [['pr-aaaaaaaaaaaa', ['ask', 'one'], ['old']], ['pr-bbbbbbbbbbbb', [], []], ['none', [], ['chat']]]);
  assert.equal(isActive(sessions[2]), false, 'a question whose tool is gone cannot be answered');
  assert.deepEqual(overviewModel(sessions, projects, { groupBy: 'state' }).groups.map((g) => g.id), ['needs', 'ready', 'earlier']);
  assert.deepEqual(overviewModel(sessions, projects, { query: 'chat' }).groups.map((g) => g.id), ['none']);
  assert.equal(nowLine({ status: 'working', doing: 'Running npm test' }), 'Running npm test');
  assert.deepEqual(linkLine({ from: { id: 'ws-0', tool: 'copilot' } }), { text: 'Carried on from Copilot CLI', id: 'ws-0' });
  assert.equal(trustedUntil({ trustUntil: '2026-12-22T10:00:00Z' }, new Date('2026-12-22T10:00:01Z')), null);
  const listed = groupSessionsBy(sessions, 'folder', [], projects);
  assert.deepEqual(listed.map((g) => [g.label, g.project?.id ?? null]), [['Needs you', null], ['Chats', null], ['A', 'pr-aaaaaaaaaaaa']]);
});

test('questions: an answered one keeps its place, new ones join at the end, and only a sweep takes one off', () => {
  const ask = (requestId, at) => ({ requestId, at, title: requestId, options: [] });
  const sessions = [S('one', { asks: [ask('b', '2'), ask('c', '3')] }), S('two', { asks: [ask('a', '1')], project: null })];
  assert.deepEqual(openQuestions(sessions).map((q) => q.key), ['two:a', 'one:b', 'one:c']);
  assert.deepEqual(openQuestions(sessions, { project: null }).map((q) => q.key), ['two:a']);
  let kept = keepQuestions([], openQuestions(sessions));
  const answers = new Map([['two:a', 'Allow']]);
  kept = keepQuestions(kept, openQuestions(sessions), { answers });
  assert.deepEqual(kept.map((q) => [q.key, q.state]), [['two:a', 'answered'], ['one:b', 'open'], ['one:c', 'open']]);
  const later = openQuestions([S('one', { asks: [ask('c', '3'), ask('z', '0')] })]);
  kept = keepQuestions(kept, later, { answers });
  assert.deepEqual(kept.map((q) => [q.key, q.state]), [['two:a', 'answered'], ['one:b', 'withdrawn'], ['one:c', 'open'], ['one:z', 'open']], 'nothing moved');
  kept = keepQuestions(kept, later, { answers, sweep: true });
  assert.deepEqual(kept.map((q) => q.key), ['one:c', 'one:z']);
  assert.deepEqual(keepQuestions([], openQuestions(sessions), { answers }).map((q) => q.key), ['one:b', 'one:c'], 'an answer on its way is not asked twice');
});

test('creations: titles, thumbnails and tables read from the text', () => {
  assert.equal(creationTitle({ kind: 'document', name: 'export-plan.md', excerpt: 'intro\n# The *plan*\n' }), 'The plan');
  assert.equal(creationTitle({ kind: 'table', name: 'fuel_2026.csv', excerpt: '# not a heading' }), 'Fuel 2026');
  assert.deepEqual(excerptLines('---\nid: x\n---\n# T\n\n- **one**\n---\n').map((l) => l.text), ['T', 'one']);
  assert.deepEqual(parseTable('a,b\n"x, ""y""",2\n'), { head: ['a', 'b'], rows: [['x, "y"', '2']], more: false });
  assert.deepEqual(parseTable('a;b\n1,5;2').rows, [['1,5', '2']], 'semicolons, as many spreadsheets write');
  assert.equal(parseTable('a\n1\n2\n3', ',', 2).more, true);
  assert.deepEqual(creationFilters({ document: 2 }), [], 'one kind needs no filter');
  assert.deepEqual(creationFilters({ document: 2, code: 1 }).map((f) => f.count), [3, 2, 1]);
});

test('creations: a file made on a separate copy is shown from the folder once it was brought back and the copy removed', async (t) => {
  const box = sandbox(t);
  const copy = join(box.root, 'copy');
  mkdirSync(join(copy, 'docs'), { recursive: true });
  writeFileSync(join(copy, 'docs', 'guide.md'), '# Guide\n\nOn the copy');
  writeFileSync(join(copy, 'lost.md'), 'never brought back');
  const { creations } = index(box, [
    { id: 'ws-1', cwd: copy, place: 'copy', source: box.project, project: 'pr-aaaaaaaaaaaa',
      events: [...edit('1', join(copy, 'docs', 'guide.md'), { name: 'Write', output: 'File created successfully' }), ...edit('2', join(copy, 'lost.md')), ...edit('3', join(copy, 'a.mjs'))] },
  ]);
  let guide = (await creations.list()).creations.find((c) => c.name === 'guide.md');
  assert.equal(guide.missing, false);
  assert.match(guide.excerpt, /On the copy/, 'while the copy is there, the file is the copy\'s');

  // Brought back (same place in the person's folder), then the copy is removed.
  mkdirSync(join(box.project, 'docs'), { recursive: true });
  writeFileSync(join(box.project, 'docs', 'guide.md'), '# Guide\n\nIn my folder');
  writeFileSync(join(box.project, 'a.mjs'), 'export {};\n');
  rmSync(copy, { recursive: true, force: true });
  const after = await creations.list();
  guide = after.creations.find((c) => c.name === 'guide.md');
  assert.equal(guide.missing, false);
  assert.equal(guide.rel, 'docs/guide.md');
  assert.match(guide.excerpt, /In my folder/);
  assert.equal((await creations.read(guide.id)).content.as, 'markdown');
  assert.equal(after.creations.find((c) => c.name === 'lost.md').missing, true, 'what was not brought back is said missing, never looked for elsewhere');
  assert.deepEqual(after.creations.find((c) => c.kind === 'code').files.map((f) => f.rel), ['a.mjs']);
});

test('overview: says when the coordinator answered in the Workspace, and not before', async (t) => {
  const row = (over) => ({ agentName: 'cairn:coordinator', turns: 1, last: 'Hello.', signedOut: false, ...over });
  for (const agentName of ['cairn:coordinator', 'cairn-coordinator', 'coordinator']) assert.equal(coordinatorAnswered([row({ agentName })]), true, agentName);
  for (const [why, over] of [['no agent', { agentName: null }], ['another agent', { agentName: 'cairn:planner' }], ['no answer yet', { last: null }], ['a refused sign-in', { signedOut: true }], ['no turn', { turns: 0 }]]) assert.equal(coordinatorAnswered([row(over)]), false, why);
  assert.equal(coordinatorAnswered([]), false);

  const box = sandbox(t);
  const m = manager(box);
  const none = (name) => join(box.root, name);
  const ui = join(box.root, 'ui');
  mkdirSync(ui);
  writeFileSync(join(ui, 'index.html'), '<!doctype html><html><head></head><body></body></html>');
  const hub = createHub({ home: box.cairnHome, vault: null, roots: { copilot: none('x'), kiro: none('y'), vscode: none('z') }, uiDir: ui, ledgerPath: join(box.cairnHome, 'usage', 'ledger.jsonl'), workspace: { manager: m, toolsSeam: async () => [] } });
  const { port } = await hub.listen(0);
  box.before.push(() => hub.close());
  const answered = async () => (await call(port, 'GET', '/api/overview', undefined, hub.token)).json.data.coordinatorAnswered;
  assert.equal(await answered(), false);
  const { id } = m.start({ tool: 'claude-code', cwd: null, text: 'hello there', agent: 'cairn:coordinator' });
  await until(() => m.get(id), (g) => g.summary.status === 'ready' && g.summary.last, 'an answer');
  assert.equal(await answered(), true);
});
