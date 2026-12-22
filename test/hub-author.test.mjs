// Team › Create: GET /api/author and the author-* actions share core/author with `cairn new`;
// the hub writes only the personal pack and workshop packs, and saves warnings only on purpose.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import { createHub } from '../core/hub/server.mjs';
import { aiPrompt, coachAsk, draftToSend, findingsByField, improvePrompt, shownValue, suggestKind } from '../hub/ui/lib/model-author.mjs';

// These tests exercise features that ship switched off (core/features.mjs): run them switched on.
process.env.CAIRN_FEATURES = 'all';

function request(port, { method = 'GET', path = '/', headers = {}, body } = {}) {
  return new Promise((resolvePromise, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => { const text = Buffer.concat(chunks).toString('utf8'); let json = null; try { json = JSON.parse(text); } catch { json = null; } resolvePromise({ status: res.statusCode, json }); });
    });
    req.on('error', reject);
    if (body !== undefined) req.write(JSON.stringify(body));
    req.end();
  });
}

let root; let home; let hub; let get; let post;
before(async () => {
  root = mkdtempSync(join(tmpdir(), 'cairn-hub-author-'));
  home = join(root, 'home');
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'config.json'), JSON.stringify({ packs: ['core', 'dev'] }));
  const ui = join(root, 'ui');
  mkdirSync(ui);
  writeFileSync(join(ui, 'index.html'), '<!doctype html><html><head><title>UI</title></head><body></body></html>');
  hub = createHub({ home, vault: null, roots: { copilot: join(root, 'no-copilot'), kiro: join(root, 'no-kiro'), vscode: join(root, 'no-vscode') }, uiDir: ui });
  await hub.warm();
  const { port } = await hub.listen(0);
  get = (path) => request(port, { path });
  post = (name, body, token = hub.token) => request(port, { method: 'POST', path: `/api/actions/${name}`, body, headers: { 'content-type': 'application/json', ...(token ? { 'x-cairn-token': token } : {}) } });
});
after(async () => { await hub?.close(); rmSync(root, { recursive: true, force: true }); });

const agent = {
  name: 'sql-reviewer',
  description: 'Review SQL queries for unsafe or slow statements without running them. Use when a query will run on shared data.',
  roster: 'reviews SQL before it runs, no edits. Use when a query will run on shared data.',
  tier: 'standard', tools: ['read', 'search'],
  purpose: 'You review SQL. You never run or edit it.',
  workflow: ['Read the query', 'Check for unbounded deletes and updates'],
  output: ['Findings with the line', 'VERDICT: SAFE or CHANGES NEEDED'],
};

test('hub author: the catalog, live checks and an agent saved into the workshop pack', async () => {
  const view = await get('/api/author');
  assert.equal(view.status, 200);
  assert.deepEqual(view.json.data.kinds.map((k) => k.id), ['skill', 'agent', 'mode', 'rule', 'brain-template', 'pack']);
  assert.equal(view.json.data.limits.rosterWords, 20);

  const missing = await post('author-check', { kind: 'agent', draft: { name: 'Bad Name' }, target: { kind: 'pack', pack: 'my-team' } });
  assert.equal(missing.status, 200);
  assert.equal(missing.json.data.ok, false);
  assert.ok(missing.json.data.findings.some((f) => f.field === 'name' && f.severity === 'error'));
  assert.ok(missing.json.data.findings.some((f) => f.rule === 'required' && f.field === 'tools'));

  const good = await post('author-check', { kind: 'agent', draft: agent, target: { kind: 'pack', pack: 'my-team' } });
  assert.equal(good.json.data.ok, true, JSON.stringify(good.json.data.findings));
  assert.equal(good.json.data.clean, true);
  assert.equal(good.json.data.file.file, 'agents.json');
  assert.ok(good.json.data.impact.everyTurn.added > 0);

  const preview = await post('author-save', { kind: 'agent', draft: agent, target: { kind: 'pack', pack: 'my-team' }, preview: true });
  assert.equal(preview.json.data.preview, true);
  assert.equal(existsSync(join(home, 'workshop', 'my-team')), false, 'a preview writes nothing');

  const saved = await post('author-save', { kind: 'agent', draft: agent, target: { kind: 'pack', pack: 'my-team' } });
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  assert.equal(saved.json.data.published.pack, 'my-team', JSON.stringify(saved.json.data.target));
  const written = JSON.parse(readFileSync(join(home, 'workshop', 'my-team', 'agents.json'), 'utf8'));
  assert.equal(written.agents[0].roster, agent.roster);

  const loaded = await post('author-load', { kind: 'agent', name: 'sql-reviewer', target: { kind: 'pack', pack: 'my-team' } });
  assert.deepEqual(loaded.json.data.draft.workflow, agent.workflow);

  const mine = await get('/api/author');
  assert.deepEqual(mine.json.data.creations.packs[0].items.map((i) => i.name), ['sql-reviewer']);

  const removed = await post('author-remove', { kind: 'agent', name: 'sql-reviewer', target: { kind: 'pack', pack: 'my-team' } });
  assert.equal(removed.status, 200, JSON.stringify(removed.json));
  const left = join(home, 'workshop', 'my-team', 'agents.json');
  assert.ok(!existsSync(left) || JSON.parse(readFileSync(left, 'utf8')).agents.length === 0, 'the agent is gone');
  assert.deepEqual((await get('/api/author')).json.data.creations.packs[0].items, []);
});

test('hub author: warnings save only on purpose, and only the personal pack and workshop packs are targets', async () => {
  const skill = { name: 'release-check', description: 'Run the release checklist.', steps: ['Read the changelog'], done: ['Every item is checked'] };
  const check = await post('author-check', { kind: 'skill', draft: skill, target: { kind: 'personal' } });
  assert.equal(check.json.data.ok, true);
  assert.equal(check.json.data.clean, false, 'a description without "Use when" is a practice warning');
  const refused = await post('author-save', { kind: 'skill', draft: skill, target: { kind: 'personal' } });
  assert.equal(refused.status, 409);
  assert.equal(refused.json.error.code, 'author_not_clean');
  assert.equal(existsSync(join(home, 'packs', 'personal', 'skills', 'release-check')), false);
  const forced = await post('author-save', { kind: 'skill', draft: skill, target: { kind: 'personal' }, force: true });
  assert.equal(forced.status, 200);
  assert.ok(existsSync(join(home, 'packs', 'personal', 'skills', 'release-check', 'SKILL.md')));

  const folder = await post('author-check', { kind: 'skill', draft: skill, target: { kind: 'folder', dir: root } });
  assert.equal(folder.status, 400);
  const field = await post('author-check', { kind: 'skill', draft: { ...skill, evil: 'x' } });
  assert.equal(field.status, 400);
  const personalAgent = await post('author-check', { kind: 'agent', draft: agent, target: { kind: 'personal' } });
  assert.ok(personalAgent.json.data.findings.some((f) => f.severity === 'error'), 'agents never go in the personal pack');
  const noToken = await post('author-check', { kind: 'rule', draft: { text: 'x' } }, null);
  assert.equal(noToken.status, 403);
});

test('hub author: a pack is made with its card, opened again and changed', async () => {
  const draft = { id: 'shared-kit', title: 'Shared kit', description: 'What we share.', audience: 'My team.', data: 'internal', network: ['none'], technologies: ['Node.js [program]: runs the checks'] };
  const check = await post('author-check', { kind: 'pack', draft });
  assert.ok(check.json.data.card.rows.some(({ label, value }) => label === 'For' && value === 'My team.'), JSON.stringify(check.json));
  assert.equal((await post('author-save', { kind: 'pack', draft })).status, 200);
  const target = { kind: 'pack', pack: 'shared-kit' };
  const loaded = await post('author-load', { kind: 'pack', name: 'shared-kit', target });
  assert.deepEqual(loaded.json.data.draft, draft);
  const changed = await post('author-save', { kind: 'pack', editing: 'shared-kit', target, draft: { ...draft, audience: 'Everyone.' } });
  assert.equal(changed.json.data.check.card.rows[0].value, 'Everyone.', JSON.stringify(changed.json));
  assert.equal((await post('author-load', { kind: 'pack', name: 'core', target })).status, 404);
});

test('hub author model: drafts sent from the form, findings by field, and the words handed to the coach', () => {
  const fields = [{ id: 'name', type: 'text' }, { id: 'steps', type: 'list' }, { id: 'tools', type: 'choices' }, { id: 'userOnly', type: 'boolean' }, { id: 'body', type: 'long' }];
  assert.deepEqual(draftToSend('skill', { name: ' x ', steps: 'a\n\n b ', tools: [], userOnly: false, body: '  ' }, fields), { name: 'x', steps: ['a', 'b'] });
  assert.equal(shownValue(fields[1], ['a', 'b']), 'a\nb');
  assert.equal(shownValue({ type: 'text' }, false), '');
  const map = findingsByField([{ field: 'name', severity: 'error', message: 'first' }, { field: 'name', severity: 'warn', message: 'second' }, { severity: 'warn' }]);
  assert.equal(map.get('name').message, 'first');
  assert.equal(map.size, 1);
  assert.match(aiPrompt('a SQL reviewer', 'agent'), /coach to create an agent .* create skill.*: a SQL reviewer$/);
  assert.match(aiPrompt(''), /agent, skill, mode, rule, brain template or pack, or a new brain, .*checks\.$/);
  assert.match(aiPrompt('household money', 'brain-template'), /create a brain template for/);
  assert.match(aiPrompt('', 'brain'), /create a new brain from a brain template for/);
  assert.equal(coachAsk(aiPrompt('notes on my project', 'brain')), 'notes on my project', 'the page shows the person\'s words only');
  assert.match(improvePrompt({ kind: 'agent', name: 'sql', target: { kind: 'pack', pack: 'kit' } }, 'shorter'), /my agent "sql" of my pack "kit" with .*: shorter$/);
  assert.match(improvePrompt({ kind: 'pack', name: 'kit', target: { kind: 'pack', pack: 'kit' } }), /my pack "kit" with/);
});

test('hub author model: the first guess reads English and French', () => {
  const guess = (said) => suggestKind(said)?.kind ?? null;
  assert.deepEqual(['Someone who reviews my SQL', 'Quelqu’un qui relit mon SQL', 'Réponds toujours en français', 'Une checklist avant chaque release', 'Un modèle de brain pour mes clients',
    'Un nouveau brain pour mon projet', 'A brain for my side project', 'Partager mes agents avec mon équipe', 'oui'].map(guess),
  ['agent', 'agent', 'rule', 'skill', 'brain-template', 'brain', 'brain', 'pack', null]);
  assert.equal(suggestKind('A brain for my side project', [{ id: 'agent' }]), null, 'only what can be made here');
});
