// Brains that come and go: Cairn must keep working, say what is wrong and offer a way on, never lose a
// brain from its list. The cases Nate listed for 1.0: the main vault unplugged then plugged back, another
// brain made the main vault (and back), a brain folder moved or renamed, a registry broken by hand, a
// colleague's brain in another format adopted in place, folders replaced by files, links that loop.
import assert from 'node:assert/strict';
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  applyCarry, carryPlan, loadBrains, mirrorRegistry, readMirror, registryMirrorDir, upsertBrain,
} from '../core/brain/brains.mjs';
import { applyAdopt, adoptPlan } from '../core/brain/adopt.mjs';
import { detectBrainFormat } from '../core/brain/foreign.mjs';
import { failingFindings, lintVaultNotes } from '../core/brain/lint.mjs';
import { findMovedBrain, movedBrains, relinkBrain, relinkMovedBrains, repoKey } from '../core/brain/relocate.mjs';
import { knownBrains, routeQuestion } from '../core/brain/route.mjs';
import { searchBrain } from '../core/brain/retrieval.mjs';
import { composeTemplate } from '../core/brain/templates/compose.mjs';
import { materializeTemplate } from '../core/brain/templates/materialize.mjs';
import { createHub } from '../core/hub/server.mjs';
import { writeVaultConfig } from '../core/hub/vault.mjs';

function sandbox(t) {
  const root = mkdtempSync(join(tmpdir(), 'cairn-brain-resilience-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home', '.cairn');
  mkdirSync(home, { recursive: true });
  const env = { ...process.env, CAIRN_HOME: home };
  // Code that reads process.env (the hub, saveBrains without an env) uses this sandbox too.
  const before = process.env.CAIRN_HOME;
  process.env.CAIRN_HOME = home;
  t.after(() => { if (before === undefined) delete process.env.CAIRN_HOME; else process.env.CAIRN_HOME = before; });
  return { root, home, env };
}

const brain = (root, name, template = 'base') => {
  const path = join(root, name);
  materializeTemplate(composeTemplate(template), path, { owner: 'tester' });
  return path;
};
const ids = (list) => list.map(({ id }) => id).sort();

test('the main vault unplugged: the other brains still show, from this computer’s copy of the list, and routing says so', (t) => {
  const { root, env } = sandbox(t);
  const main = brain(root, 'main');
  const life = brain(root, 'life', 'life');
  upsertBrain({ id: 'life', kind: 'own', access: 'write', path: life }, main);
  assert.ok(readMirror(main, { env }), 'a copy of the list is kept at every save');

  renameSync(main, join(root, 'main-away'));
  const known = knownBrains(main, { env });
  assert.deepEqual(known.map(({ id }) => id), ['own', 'life']);
  assert.equal(known[0].state.state, 'missing');
  assert.equal(known[0].registry.source, 'copy');
  assert.equal(known[1].state.reachable, true, 'life is still readable');

  // A question about nothing in particular used to fall back on the main vault: now it says it is not here.
  const route = routeQuestion(main, 'random words', {});
  assert.deepEqual(route.selected, []);
  assert.equal(route.unreachable[0].id, 'own');
  // A question life answers still goes to life.
  const health = routeQuestion(main, 'doctor appointment', {});
  assert.ok(health.selected.some(({ id }) => id === 'life') || health.confirm.some(({ id }) => id === 'life'), JSON.stringify(health));

  renameSync(join(root, 'main-away'), main);
  assert.equal(knownBrains(main, { env })[0].state.state, 'ok', 'plugged back: as before');
});

test('a brains.json broken by hand: the list still opens (from the copy), the problem is named, nothing is overwritten', (t) => {
  const { root, env } = sandbox(t);
  const main = brain(root, 'main');
  const team = brain(root, 'team');
  upsertBrain({ id: 'team', kind: 'team', access: 'read', path: team }, main);
  writeFileSync(join(main, '_brain', 'brains.json'), '{ "schemaVersion": 1, "brains": [ oops');
  const known = knownBrains(main, { env });
  assert.deepEqual(known.map(({ id }) => id), ['own', 'team']);
  assert.match(known[0].registry.problem, /Cannot read brains registry/);
  assert.equal(known[0].registry.source, 'copy');
  assert.throws(() => upsertBrain({ id: 'x', kind: 'own', access: 'read', path: team }, main), /Cannot read brains registry/, 'a write never replaces a file it cannot read');
  assert.match(readFileSync(join(main, '_brain', 'brains.json'), 'utf8'), /oops/);
});

test('another brain becomes the main vault, and back: the list follows, nothing is lost or doubled', (t) => {
  const { root, home, env } = sandbox(t);
  const main = brain(root, 'main');
  const life = brain(root, 'life', 'life');
  const team = brain(root, 'team');
  upsertBrain({ id: 'life', kind: 'own', access: 'write', path: life }, main);
  upsertBrain({ id: 'team', kind: 'team', access: 'read', path: team, policy: 'confirm' }, main);
  writeFileSync(join(home, 'config.json'), JSON.stringify({ vault: main, activeBrain: 'life' }));

  const plan = carryPlan({ from: main, to: life, env });
  assert.deepEqual(plan.dropped, ['life'], 'life is the main vault now, not a brain of the list');
  assert.deepEqual(ids(plan.carry), ['main', 'team']);
  assert.equal(plan.previous.path, main);

  const result = writeVaultConfig(life, { home, env });
  assert.equal(result.before, main);
  const config = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'));
  assert.equal(config.vault, life);
  assert.equal(config.activeBrain, null, 'the brain shown was life, which is the main vault now');
  const moved = loadBrains(life).brains;
  assert.deepEqual(ids(moved), ['main', 'team']);
  assert.equal(moved.find(({ id }) => id === 'team').policy, 'confirm', 'a brain keeps its settings');

  // And back: life joins the list again, team is not doubled, the old line for main is dropped.
  writeVaultConfig(main, { home, env });
  const back = loadBrains(main).brains;
  assert.deepEqual(ids(back), ['life', 'team']);
  assert.equal(back.filter(({ id }) => id === 'team').length, 1);
});

test('switching while the old main vault is unplugged carries the list from the copy', (t) => {
  const { root, home, env } = sandbox(t);
  const main = brain(root, 'main');
  const life = brain(root, 'life', 'life');
  const team = brain(root, 'team');
  upsertBrain({ id: 'life', kind: 'own', access: 'write', path: life }, main);
  upsertBrain({ id: 'team', kind: 'team', access: 'read', path: team }, main);
  writeFileSync(join(home, 'config.json'), JSON.stringify({ vault: main }));
  rmSync(main, { recursive: true, force: true });
  const plan = carryPlan({ from: main, to: life, env });
  assert.equal(plan.source, 'copy');
  applyCarry(plan, life, { env });
  const listed = loadBrains(life).brains;
  assert.deepEqual(ids(listed), ['main', 'team']);
  assert.equal(listed.find(({ id }) => id === 'main').path, main, 'the old main vault stays listed, missing until it returns');
});

test('a clash of ids when carrying gets a suffix; a brain already listed by path is not added twice', (t) => {
  const { root, env } = sandbox(t);
  const main = brain(root, 'main');
  const other = brain(root, 'other');
  const teamA = brain(root, 'team-a');
  const teamB = brain(root, 'team-b');
  upsertBrain({ id: 'team', kind: 'team', access: 'read', path: teamA }, main);
  upsertBrain({ id: 'shared', kind: 'team', access: 'read', path: teamB }, main);
  upsertBrain({ id: 'team', kind: 'team', access: 'read', path: teamB }, other);
  const plan = carryPlan({ from: main, to: other, env });
  assert.deepEqual(plan.kept, ['team'], 'team-b is already listed in other (as team)');
  assert.deepEqual(ids(plan.carry), ['main', 'team-2']);
});

test('a moved brain is found again by its vault id, linked on its own when sure, offered when not', (t) => {
  const { root } = sandbox(t);
  const main = brain(root, 'main');
  const parent = join(root, 'Brains');
  mkdirSync(parent);
  const life = brain(parent, 'life', 'life');
  const notes = join(root, 'notes');
  mkdirSync(join(notes, 'docs'), { recursive: true });
  writeFileSync(join(notes, 'docs', 'a.md'), '# A\n');
  upsertBrain({ id: 'life', kind: 'own', access: 'write', path: life }, main);
  upsertBrain({ id: 'docs', kind: 'team', access: 'read', path: join(notes, 'docs') }, main);
  const lifeEntry = loadBrains(main).brains.find(({ id }) => id === 'life');
  assert.ok(lifeEntry.vaultId, 'the vault id is recorded when the brain is registered');

  // The parent folder renamed: life is found by its vault id (strong), docs by its name (weak).
  renameSync(parent, join(root, 'Brains 2026'));
  renameSync(notes, join(root, 'notes-old'));
  mkdirSync(join(root, 'elsewhere'));
  renameSync(join(root, 'notes-old', 'docs'), join(root, 'elsewhere', 'docs'));
  const moved = movedBrains(main, { roots: [join(root, 'Brains 2026'), join(root, 'elsewhere')] });
  const byId = Object.fromEntries(moved.map((m) => [m.id, m]));
  assert.deepEqual(byId.life.candidates.map(({ match, strong }) => [match, strong]), [['vault-id', true]]);
  assert.deepEqual(byId.docs.candidates.map(({ match, strong }) => [match, strong]), [['name', false]]);

  const done = relinkMovedBrains(main, { roots: [join(root, 'Brains 2026'), join(root, 'elsewhere')] });
  assert.deepEqual(done.relinked.map(({ id }) => id), ['life']);
  assert.deepEqual(done.offered.map(({ id }) => id), ['docs'], 'a name alone is never linked without asking');
  assert.equal(loadBrains(main).brains.find(({ id }) => id === 'life').path, join(root, 'Brains 2026', 'life'));
  assert.equal(existsSync(join(root, 'Brains 2026', 'life', '_brain', 'card.json')), true, 'no file of the brain changed');
});

test('relinking never takes another brain’s folder, the main vault, or a folder with another vault id', (t) => {
  const { root } = sandbox(t);
  const main = brain(root, 'main');
  const life = brain(root, 'life', 'life');
  const team = brain(root, 'team');
  upsertBrain({ id: 'life', kind: 'own', access: 'write', path: life }, main);
  upsertBrain({ id: 'team', kind: 'team', access: 'read', path: team }, main);
  rmSync(life, { recursive: true, force: true });
  assert.throws(() => relinkBrain(main, 'life', team), /already registered as team/);
  assert.throws(() => relinkBrain(main, 'life', main), /main vault/);
  const impostor = brain(root, 'impostor');
  assert.throws(() => relinkBrain(main, 'life', impostor), /another brain/);
  // Two strong matches: never chosen on its own.
  const a = join(root, 'a');
  const b = join(root, 'b');
  for (const dir of [a, b]) {
    mkdirSync(join(dir, 'life', '_brain'), { recursive: true });
    writeFileSync(join(dir, 'life', '_brain', 'config.json'), JSON.stringify({ vault_id: loadBrains(main).brains.find(({ id }) => id === 'life').vaultId }));
  }
  const result = relinkMovedBrains(main, { roots: [a, b] });
  assert.deepEqual(result.relinked, []);
  assert.equal(result.offered[0].candidates.length, 2);
});

test('repoKey compares https, ssh and short spellings of one repository', () => {
  assert.equal(repoKey('https://github.com/Me/Brain.git'), 'github.com/me/brain');
  assert.equal(repoKey('git@github.com:me/brain'), 'github.com/me/brain');
  assert.equal(repoKey('ssh://git@github.com:22/me/brain.git'), 'github.com/me/brain');
  assert.equal(repoKey('me/brain'), 'github.com/me/brain');
  assert.equal(repoKey(''), null);
  assert.deepEqual(findMovedBrain({ path: '/nowhere/x', url: 'https://x' }), [], 'a URL-backed brain has no folder to find');
});

test("a colleague's brain in another format: read as foreign, then adopted in place without changing a note", async (t) => {
  const { root } = sandbox(t);
  const main = brain(root, 'main');
  const wiki = join(root, 'wiki');
  mkdirSync(join(wiki, 'pages'), { recursive: true });
  const page = '---\ntitle: Garage\ntags: [voiture]\n---\n# Garage\n\nThe garage on Main street repairs the car brakes.\n';
  writeFileSync(join(wiki, 'pages', 'garage.md'), page);
  writeFileSync(join(wiki, 'pages', 'plain.md'), '# Plain page\n\nNothing but text about brakes.\n');
  assert.equal(detectBrainFormat(wiki).format, 'foreign');

  assert.throws(() => adoptPlan(main), /already a Cairn brain/);
  const plan = adoptPlan(wiki, { id: 'wiki', owner: 'tester', privacy: 'orange', classification: 'internal' });
  assert.equal(plan.counts.legacy, 2);
  assert.equal(existsSync(join(wiki, '_brain')), false, 'a plan writes nothing');
  applyAdopt(plan);
  assert.deepEqual(readdirSync(join(wiki, '_brain')).sort(), ['card.json', 'config.json']);
  assert.equal(readFileSync(join(wiki, 'pages', 'garage.md'), 'utf8'), page, 'no note is rewritten');
  assert.equal(detectBrainFormat(wiki).format, 'cairn');

  // Older notes are tolerated (one warning each), searchable, with the declared floor.
  let findings = lintVaultNotes(wiki);
  assert.deepEqual(findings.map(({ code }) => code), ['LEGACY_NOTE', 'LEGACY_NOTE']);
  assert.deepEqual(failingFindings(findings), []);
  const found = await searchBrain(wiki, 'brakes', { readOnly: true });
  const hits = found.map((hit) => hit.path);
  assert.ok(hits.includes('pages/garage.md') && hits.includes('pages/plain.md'), JSON.stringify(found));
  // The same through the index Cairn now keeps in the brain.
  const indexed = (await searchBrain(wiki, 'brakes')).map((hit) => hit.path);
  assert.ok(indexed.includes('pages/garage.md') && indexed.includes('pages/plain.md'), JSON.stringify(indexed));

  // A new note with a Cairn id is checked like in any brain.
  writeFileSync(join(wiki, 'pages', 'new.md'), '---\nid: 01890000-0000-7000-8000-000000000000\n---\n# New\n');
  findings = lintVaultNotes(wiki);
  assert.ok(failingFindings(findings).some(({ path, code }) => path === 'pages/new.md' && code === 'MISSING_REQUIRED'));
});

test('odd folders never break the list: a brain folder replaced by a file, a link that loops, spaces and accents', (t) => {
  const { root, env } = sandbox(t);
  const main = brain(root, 'main');
  const odd = brain(root, 'Cerveau d’été 2026');
  upsertBrain({ id: 'ete', kind: 'own', access: 'read', path: odd }, main);
  const gone = join(root, 'gone');
  mkdirSync(gone);
  upsertBrain({ id: 'gone', kind: 'own', access: 'read', path: gone }, main);
  rmSync(gone, { recursive: true });
  writeFileSync(gone, 'now a file');
  const loop = brain(root, 'loop');
  try { symlinkSync(loop, join(loop, 'self'), 'dir'); } catch { /* no symlinks on this system: the rest still runs */ }
  upsertBrain({ id: 'loop', kind: 'own', access: 'read', path: loop }, main);
  const known = knownBrains(main, { env });
  assert.deepEqual(ids(known), ['ete', 'gone', 'loop', 'own']);
  assert.equal(known.find(({ id }) => id === 'ete').state.reachable, true);
  assert.equal(routeQuestion(main, 'été', { named: ['loop'] }).ok, true);
});

test('copies of throwaway vaults that are gone are pruned; real ones are kept', (t) => {
  const { root, env } = sandbox(t);
  const dir = registryMirrorDir(env);
  const gone = join(root, 'tmp-vault');
  mkdirSync(gone);
  mirrorRegistry(gone, [], { env });
  rmSync(gone, { recursive: true });
  const kept = brain(root, 'kept');
  mirrorRegistry(kept, [], { env });
  const vaults = readdirSync(dir).map((name) => JSON.parse(readFileSync(join(dir, name), 'utf8')).vault);
  assert.deepEqual(vaults, [kept]);
});

function call(port, method, path, body, token) {
  return new Promise((resolvePromise, reject) => {
    const req = httpRequest({
      host: '127.0.0.1', port, method, path,
      headers: { host: `127.0.0.1:${port}`, 'content-type': 'application/json', ...(token ? { 'x-cairn-token': token } : {}) },
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolvePromise({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(JSON.stringify(body));
    req.end();
  });
}

async function hubFor(t, root, home, vault) {
  const ui = join(root, 'ui');
  mkdirSync(ui, { recursive: true });
  writeFileSync(join(ui, 'index.html'), '<!doctype html><html><head></head><body></body></html>');
  const roots = { copilot: join(root, 'no-copilot'), kiro: join(root, 'no-kiro'), vscode: join(root, 'no-vscode') };
  const hub = createHub({ home, vault, roots, uiDir: ui, ledgerPath: join(home, 'usage', 'ledger.jsonl') });
  await hub.warm();
  const { port } = await hub.listen(0);
  t.after(() => hub.close());
  return { hub, port, get: (path) => call(port, 'GET', path), post: (name, body) => call(port, 'POST', `/api/actions/${name}`, body, hub.token) };
}

test('hub: main vault missing, the Brains screen lists the others and one becomes the main vault', async (t) => {
  const { root, home } = sandbox(t);
  const main = brain(root, 'main');
  const life = brain(root, 'life', 'life');
  upsertBrain({ id: 'life', kind: 'own', access: 'write', path: life }, main);
  writeFileSync(join(home, 'config.json'), JSON.stringify({ vault: main }));
  renameSync(main, join(root, 'main-away'));

  const { get, post } = await hubFor(t, root, home, null);
  const listed = await get('/api/brain/brains');
  assert.equal(listed.status, 200);
  assert.equal(listed.json.data.mainMissing.path, main);
  assert.equal(listed.json.data.mainMissing.listFrom, 'copy');
  const lifeRow = listed.json.data.brains.find(({ id }) => id === 'life');
  assert.equal(lifeRow.canBeMain, true);

  const preview = await post('config-vault', { path: life, preview: true });
  assert.equal(preview.status, 200, JSON.stringify(preview.json));
  assert.deepEqual(preview.json.data.plan.carry.brains, ['main']);
  const applied = await post('config-vault', { path: life });
  assert.equal(applied.status, 200, JSON.stringify(applied.json));
  const after = await get('/api/brain/brains');
  assert.equal(after.json.data.mainMissing, undefined);
  assert.deepEqual(after.json.data.brains.map(({ id }) => id).sort(), ['main', 'own']);
  assert.equal(after.json.data.brains.find(({ id }) => id === 'main').state, 'missing');
});

test('hub: a moved brain is offered with "Link it there", a foreign brain is adopted, both previewed first', async (t) => {
  const { root, home } = sandbox(t);
  const main = brain(root, 'main');
  const docs = join(root, 'docs');
  mkdirSync(docs);
  writeFileSync(join(docs, 'a.md'), '# A\n\nabout brakes\n');
  upsertBrain({ id: 'docs', kind: 'team', access: 'read', path: docs, format: 'foreign' }, main);
  const { get, post } = await hubFor(t, root, home, main);

  // Adopt the foreign brain.
  const adoptPreview = await post('brain-adopt', { id: 'docs', privacyCeiling: 'orange', classification: 'internal', preview: true });
  assert.equal(adoptPreview.status, 200, JSON.stringify(adoptPreview.json));
  assert.equal(existsSync(join(docs, '_brain')), false);
  const adopted = await post('brain-adopt', { id: 'docs', privacyCeiling: 'orange', classification: 'internal' });
  assert.equal(adopted.status, 200, JSON.stringify(adopted.json));
  const entry = loadBrains(main).brains.find(({ id }) => id === 'docs');
  assert.equal(entry.format, undefined, 'no longer foreign');
  assert.equal(entry.privacyCeiling, 'orange');
  assert.equal((await post('brain-adopt', { id: 'docs', preview: true })).status, 400, 'adopting twice is refused');

  // Move it: the row offers where it went.
  mkdirSync(join(root, 'moved'));
  renameSync(docs, join(root, 'moved', 'docs'));
  const rows = await get('/api/brain/brains');
  const row = rows.json.data.brains.find(({ id }) => id === 'docs');
  assert.equal(row.state, 'missing');
  // Not in a known place yet: nothing offered. Give the new folder by hand.
  const relink = await post('brain-relink', { id: 'docs', path: join(root, 'moved', 'docs'), preview: true });
  assert.equal(relink.status, 200, JSON.stringify(relink.json));
  assert.equal(relink.json.data.plan.match, 'vault-id', 'adopted, it has a vault id now');
  const linked = await post('brain-relink', { id: 'docs', path: join(root, 'moved', 'docs') });
  assert.equal(linked.status, 200, JSON.stringify(linked.json));
  assert.equal(loadBrains(main).brains.find(({ id }) => id === 'docs').path, join(root, 'moved', 'docs'));
  assert.equal((await post('brain-relink', { id: 'docs', path: main })).status, 409, 'never onto the main vault');
});

test('templates are not notes: no "{{title}}" in the scan, recent activity or search', async (t) => {
  const { root } = sandbox(t);
  const main = brain(root, 'main');
  mkdirSync(join(main, 'Templates'), { recursive: true });
  writeFileSync(join(main, 'Templates', 'concept.md'), '---\nid: "{{id}}"\ntype: concept\ntitle: "{{title}}"\nsummary: "{{summary}}"\n---\n\n# {{title}}\n');
  // A copy of a template left outside Templates/ is still a template.
  mkdirSync(join(main, 'Concepts'), { recursive: true });
  writeFileSync(join(main, 'Concepts', 'draft.md'), '---\nid: "{{id}}"\ntype: concept\ntitle: "{{title}}"\n---\n\n# {{title}}\n');
  const { scanBrain } = await import('../core/hub/brain.mjs');
  const scan = scanBrain(main);
  assert.ok(!scan.notes.some((note) => /\{\{/.test(note.title) || note.path.startsWith('Templates/')), 'no template among notes');
  assert.ok(!(scan.recent ?? []).some((note) => /\{\{/.test(note.title)));
  const hits = await searchBrain(main, 'title', { readOnly: true });
  assert.ok(!hits.some((hit) => /\{\{|^Templates\//.test(`${hit.title ?? ''} ${hit.path ?? ''}`)));
});

test('an empty CAIRN_HOME keeps the copy of the list in ~/.cairn, never in the current folder', () => {
  assert.notEqual(registryMirrorDir({ CAIRN_HOME: '' }), join(process.cwd(), 'state', 'brains'));
  assert.match(registryMirrorDir({ CAIRN_HOME: '' }), /\.cairn[\\/]state[\\/]brains$/);
});
