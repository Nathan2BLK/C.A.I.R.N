// The day's short list (core/brain/tend.mjs): at most three notes per person, shared out between the people of a
// brain so that nobody gets the same one, changing each day. The team is real: one git clone per person.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { brainPeople, shareOut, tendBrain } from '../core/brain/tend.mjs';
import { setBrainNote } from '../core/brain/write.mjs';
import { tendModel } from '../hub/ui/lib/model-tend.mjs';
import { previewModel } from '../hub/ui/lib/model.mjs';
import { git, push, read, team, write } from './support/collab.mjs';

const NOW = new Date('2026-12-23T12:00:00Z');
const root = fileURLToPath(new URL('..', import.meta.url));
const finding = (path, rule = 'stale', severity = 'warn', more = {}) => ({ path, rule, severity, why: `why ${path}`, action: 'do', command: `cairn brain set "${path}" verified=x`, ...more });
const many = (n, rule, severity) => Array.from({ length: n }, (_, i) => finding(`N/${rule}-${i}.md`, rule, severity));

test('sharing out: three each, nobody gets the same note, and every note has an owner', () => {
  const people = ['Ada', 'Bo', 'Cy'];
  const all = many(90);
  const lists = people.map((me) => shareOut(all, { people, me, date: '2026-12-23' }));
  assert.deepEqual(lists.map((l) => l.items.length), [3, 3, 3]);
  const mine = lists.map((l) => l.mine);
  assert.equal(mine[0] + mine[1] + mine[2], 90);
  assert.ok(mine.every((n) => n > 15), `fair enough: ${mine}`);
  assert.equal(new Set(lists.flatMap((l) => l.items.map((i) => i.path))).size, 9);
  assert.deepEqual(shareOut([...all].reverse(), { people: ['Cy', 'Ada', 'Bo'], me: 'Ada', date: '2026-12-23' }), lists[0], 'the same on every computer');
});

test('sharing out: another draw each day, another share each week, one person alone gets everything', () => {
  const all = many(60);
  const list = (date, people = ['Ada'], me = 'Ada') => shareOut(all, { people, me, date });
  assert.equal(list('2026-12-23').mine, 60);
  assert.notDeepEqual(list('2026-12-23').items, list('2026-12-24').items);
  const share = (date) => all.filter((f) => shareOut([f], { people: ['Ada', 'Bo'], me: 'Ada', date }).mine).map((f) => f.path);
  assert.deepEqual(share('2026-12-21'), share('2026-12-27'), 'Monday to Sunday: the same share');
  assert.notDeepEqual(share('2026-12-27'), share('2026-12-28'));
});

test('sharing out: a wrong fact before a chore, a chore before a hint; one line per note', () => {
  const all = [...many(5, 'orphan', 'info'), ...many(2, 'broken-link', 'warn'), finding('W.md', 'superseded-linked'), finding('W.md', 'orphan', 'info')];
  const { items } = shareOut(all, { people: ['Ada'], me: 'Ada', date: '2026-12-23' });
  assert.deepEqual(items.map((i) => i.rule), ['superseded-linked', 'broken-link', 'broken-link']);
  assert.equal(items[0].others, 1, 'what else the garden says of that note is counted');
  const checkable = shareOut([finding('S.md', 'stale'), finding('B.md', 'broken-link')], { people: ['Ada'], me: 'Ada', date: '2026-12-23' }).items;
  assert.deepEqual(Object.fromEntries(checkable.map((i) => [i.rule, i.canCheck])), { stale: true, 'broken-link': false }, 'reading a note again settles its age, not a broken link');
});

test('people: who wrote in a shared brain lately, one line per person, no robot; a brain of one asks nobody', (t) => {
  const { ana, bo } = team(t);
  write(ana, 'From Ana', 'What Ana knows about the gateway and its retries, for the team.');
  push(ana, 'ana');
  assert.deepEqual(brainPeople(ana.path, { now: new Date() }).people, ['Ana'], 'solo until the brain says it is shared');
  const config = join(ana.path, '_brain', 'config.json');
  writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(config, 'utf8')), collaboration: 'shared' }));
  git(ana.path, 'commit', '-aqm', 'shared');
  let n = 0;
  const commitAs = (name, email, message) => { writeFileSync(join(ana.path, 'Knowledge', 'counter.txt'), String(n += 1)); git(ana.path, 'add', '-A'); git(ana.path, '-c', name, '-c', email, 'commit', '-qm', message); };
  commitAs('user.name=Ana', 'user.email=ana@home.invalid', 'the same person, another address');
  commitAs('user.name=helper[bot]', 'user.email=bot@example.invalid', 'robot');
  commitAs('user.name=Zo\u202ee', 'user.email=zoe@example.invalid', 'an odd name');
  const seen = brainPeople(ana.path, { now: new Date() });
  assert.equal(seen.me, 'Ana');
  assert.deepEqual(seen.people, ['Ana', 'First', 'Zoe']);
  assert.deepEqual(brainPeople(ana.path, { now: new Date(Date.now() + 90 * 86_400_000) }).people, ['Ana'], 'someone who has not written for two months gets no share');
  assert.equal(brainPeople(bo.path, { now: new Date() }).me, 'Bo', 'someone who wrote nothing yet still counts');
});

test('tendBrain: nothing written, private notes left out when asked, and each name stays on this computer', (t) => {
  const vault = mkdtempSync(join(tmpdir(), 'cairn-tend-'));
  t.after(() => rmSync(vault, { recursive: true, force: true }));
  mkdirSync(join(vault, 'K'));
  const note = (name, props = '') => writeFileSync(join(vault, 'K', `${name}.md`), `---\nid: ${name}\ntype: procedure\ntitle: ${name}\nsummary: How to handle ${name} step by step with every check in order.\nupdated: 2024-01-01\n${props}---\n# ${name}\n`);
  note('alpha'); note('beta', 'privacy: red\n');
  const all = tendBrain(vault, { now: NOW });
  assert.deepEqual(all.items.map((i) => i.path).sort(), ['K/alpha.md', 'K/beta.md']);
  assert.equal(all.date, '2026-12-23');
  assert.equal(all.people, 1);
  assert.equal(all.items[0].title, all.items[0].path.slice(2, -3));
  const shown = tendBrain(vault, { now: NOW, showPrivate: false });
  assert.deepEqual(shown.items.map((i) => i.path), ['K/alpha.md']);
  assert.equal(shown.hidden, 1);
  writeFileSync(join(vault, 'K', 'gamma.md'), '---\nid: g\ntype: topic\ntitle: gamma\nsummary: The map of everything about the gateway, billing and ledger work.\n---\n[[delta]] is what to read\n');
  note('delta', 'privacy: red\nstatus: superseded\n');
  assert.ok(JSON.stringify(tendBrain(vault, { now: NOW })).includes('delta'));
  assert.ok(!JSON.stringify(tendBrain(vault, { now: NOW, showPrivate: false })).includes('delta'), 'a private note is not named by another line either');
});

test('cairn brain tend: the list in words and in JSON; a wrong option is refused', (t) => {
  const { ana } = team(t);
  const run = (...args) => spawnSync(process.execPath, [join(root, 'cli', 'bin', 'cairn.mjs'), 'brain', 'tend', ...args], { encoding: 'utf8', env: { ...process.env, CAIRN_BRAIN: ana.path, CAIRN_HOME: join(ana.path, '..', 'home') } });
  const text = run();
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /^Today in your brain/);
  const json = JSON.parse(run('--json').stdout);
  assert.ok(Array.isArray(json.items) && json.items.length <= 3);
  assert.equal(run('--nope').status, 1);
  assert.equal(read(ana, '_brain/config.json').includes('tend'), false);
});

test('hub: GET /api/brain/tend, then "Still true" records the check after a preview; private and read-only notes are refused', async (t) => {
  const { createHub } = await import('../core/hub/server.mjs');
  const { request } = await import('node:http');
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-tend-hub-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const home = join(sandbox, '.cairn');
  const vault = join(sandbox, 'brain');
  const ui = join(sandbox, 'ui');
  for (const folder of [home, ui, join(vault, '_brain'), join(vault, 'K')]) mkdirSync(folder, { recursive: true });
  writeFileSync(join(ui, 'index.html'), '<!doctype html><html><head></head><body></body></html>');
  writeFileSync(join(vault, '_brain', 'config.json'), '{"vault_id":"life","owner":"t","schema_version":2}');
  const id = '01936f5e-7d3a-7c1e-9a51-0123456789a';
  const note = (name, n, props = '') => writeFileSync(join(vault, 'K', `${name}.md`), `---\nid: ${id}${n}\ntype: procedure\ntitle: ${name}\nsummary: How to handle ${name} step by step with every check in order.\nowner: t\norigin: life\nprivacy: green\nclassification: internal\nvisibility: personal\nsources: [a test]\ncreated: 2024-01-01\nupdated: 2024-01-01\n${props}---\n# ${name}\n\nSteps.\n`);
  note('alpha', 1);
  note('secret', 2);
  writeFileSync(join(vault, 'K', 'secret.md'), readFileSync(join(vault, 'K', 'secret.md'), 'utf8').replace('privacy: green', 'privacy: red'));
  const roots = { copilot: join(sandbox, 'no-copilot'), kiro: join(sandbox, 'no-kiro'), vscode: join(sandbox, 'no-vscode') };
  const hub = createHub({ home, vault, roots, uiDir: ui, ledgerPath: join(home, 'usage', 'ledger.jsonl'), now: () => NOW });
  await hub.warm();
  const { port } = await hub.listen(0);
  const call = (method, path, body, token = hub.token) => new Promise((done, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, 'content-type': 'application/json', ...(token ? { 'x-cairn-token': token } : {}) } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => done({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
  const checked = (body) => call('POST', '/api/actions/brain-note-checked', body);
  try {
    assert.equal((await call('GET', '/api/brain/tend', undefined, null)).status, 403);
    const list = await call('GET', '/api/brain/tend');
    assert.equal(list.status, 200, JSON.stringify(list.json));
    assert.deepEqual(list.json.data.items.map((i) => [i.path, i.canCheck]), [['K/alpha.md', true]]);
    assert.equal(list.json.data.canWrite, true);
    assert.ok(!JSON.stringify(list.json).includes('secret'));
    const before = readFileSync(join(vault, 'K', 'alpha.md'), 'utf8');
    const preview = await checked({ path: 'K/alpha.md', preview: true });
    assert.equal(preview.status, 200, JSON.stringify(preview.json));
    assert.match(preview.json.data.command, /cairn brain set "K\/alpha\.md" verified=/);
    assert.equal(readFileSync(join(vault, 'K', 'alpha.md'), 'utf8'), before, 'a preview writes nothing');
    const done = await checked({ path: 'K/alpha.md' });
    assert.equal(done.status, 200, JSON.stringify(done.json));
    assert.match(readFileSync(join(vault, 'K', 'alpha.md'), 'utf8'), /\nverified: 2026-12-23\n/);
    assert.ok(!(await call('GET', '/api/brain/tend')).json.data.items.some((i) => i.canCheck), 'read again: nothing left to check');
    // A note written by hand without a source: a date can still be recorded, and nothing else moves.
    note('beta', 3);
    const beta = join(vault, 'K', 'beta.md');
    writeFileSync(beta, readFileSync(beta, 'utf8').replace('sources: [a test]\n', ''));
    await call('POST', '/api/refresh', {});
    const gap = await checked({ path: 'K/beta.md' });
    assert.equal(gap.status, 200, JSON.stringify(gap.json));
    assert.match(readFileSync(beta, 'utf8'), /\nverified: 2026-12-23\n/);
    assert.throws(() => setBrainNote(vault, 'K/beta.md', ['status=active']), /MISSING_SOURCES/, 'any other edit still asks for the source');
    assert.equal((await checked({ path: 'K/secret.md', preview: true })).status, 404, 'a private note is not even confirmed to exist');
    assert.equal((await checked({ path: '../brain/K/alpha.md' })).status, 404);
    assert.equal((await checked({ path: '_brain/config.json' })).status, 404);
    assert.equal((await checked({ path: 'alpha' })).status, 404, 'a path, never a name that could match another note');
    assert.equal((await checked({ path: 'K/alpha.md', date: '2030-01-01' })).status, 400);
  } finally { await hub.close(); }
});

test('screen: the day in one line, a button only where reading again settles it, nothing at all when there is nothing', () => {
  const item = (more) => ({ path: 'K/a.md', title: 'A', rule: 'stale', severity: 'warn', why: 'Old.', action: 'Read it.', command: 'c', canCheck: true, others: 0, ...more });
  const env = (more) => ({ data: { items: [item(), item({ path: 'K/b.md', rule: 'broken-link', canCheck: false, others: 2, severity: 'info' })], mine: 7, total: 20, people: 3, canWrite: true, ...more } });
  const m = tendModel(env());
  assert.equal(m.line, '2 notes for you today, of the 7 in your share. The team shares 20 between 3 people, and nobody gets the same one.');
  assert.deepEqual(m.rows.map((r) => [r.kind, r.canCheck, r.more]), [['check', true, null], ['info', false, 'and 2 other things on this note']]);
  assert.equal(tendModel(env({ people: 1 })).line, '2 notes to look at today, of 7. Tomorrow brings others.');
  assert.deepEqual(tendModel(env({ canWrite: false })).rows.map((r) => r.canCheck), [false, false]);
  assert.equal(tendModel(env({ items: [] })), null);
  assert.equal(tendModel(null), null);
  const p = previewModel('brain-note-checked', { preview: true, plan: { path: 'K/a.md', title: 'A', set: 'verified=2026-12-23' }, command: 'c', writes: ['K/a.md'] });
  assert.match(p.summary, /A.*still true/);
  assert.equal(p.changes[0].path, 'K/a.md');
});
