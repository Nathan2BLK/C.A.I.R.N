// `cairn pack search` and the pack index: the schema refuses a broken index whole, search is
// accent-insensitive over title, description and tags, shipped and installable packs get the exact
// command, and the network is used only for an https URL given with --index.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  PACK_INDEX_SCHEMA, loadPackIndex, packCommand, packIndexProblems, searchPackIndex, shippedPackIds,
} from '../core/pack-source/pack-index.mjs';

const CLI = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));
const run = (args, cwd) => spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8' });
const temporary = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cairn-pack-index-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const entry = (extra = {}) => ({
  id: 'reseau', title: 'Réseau et sécurité', description: 'Outils pour le réseau.', repository: 'https://example.org/team/reseau',
  tags: ['network', 'Sécurité'], cairn: '>=0.11 <2', maintainer: 'Example team', ...extra,
});
const fixture = (packs) => ({ schema: PACK_INDEX_SCHEMA, packs });

test('the schema refuses missing fields, unknown fields, http repositories, bad ranges and duplicates', () => {
  assert.deepEqual(packIndexProblems(fixture([entry()])), []);
  const bad = packIndexProblems(fixture([
    entry({ repository: 'http://example.org/x' }),
    entry({ id: 'reseau', cairn: 'soon' }),
    { ...entry({ id: 'other', extra: 1 }), maintainer: undefined },
    // Built from parts so the secret scan does not take the fixture for a real login.
    entry({ id: 'withlogin', repository: Object.assign(new URL('https://example.org/x'), { username: 'me', password: 'pw' }).href }),
    entry({ id: 'path', path: '../outside' }),
  ]));
  const text = bad.join('\n');
  assert.match(text, /packs\[0\] \(reseau\): repository must be an https URL/);
  assert.match(text, /packs\[1\] \(reseau\): id is listed twice/);
  assert.match(text, /packs\[1\] \(reseau\): cairn must be a version range/);
  assert.match(text, /packs\[2\] \(other\): unknown field "extra"/);
  assert.match(text, /packs\[2\] \(other\): maintainer is missing/);
  assert.match(text, /packs\[3\] \(withlogin\): repository must be an https URL without a login/);
  assert.match(text, /packs\[4\] \(path\): path must be a relative folder/);
  assert.match(packIndexProblems({ schema: 'cairn.pack-index/2', packs: [] }).join('\n'), /schema must be "cairn.pack-index\/1"/);
});

test('search is accent- and case-insensitive, every term must match, tags rank first', () => {
  const index = fixture([entry(), entry({ id: 'deck', title: 'Decks', description: 'Slides about the reseau.', tags: ['slides'] })]);
  assert.deepEqual(searchPackIndex(index, ['RESEAU']).map(({ id }) => id), ['reseau', 'deck'], 'id/tag hit ranks above a description hit');
  assert.deepEqual(searchPackIndex(index, ['securite']).map(({ id }) => id), ['reseau']);
  assert.deepEqual(searchPackIndex(index, ['réseau slides']).map(({ id }) => id), ['deck']);
  assert.deepEqual(searchPackIndex(index, ['nothing']).map(({ id }) => id), []);
  assert.equal(searchPackIndex(index, []).length, 2, 'no term lists every pack');
});

test('shipped packs get pack enable, installable ones the exact pack add command', () => {
  const index = fixture([entry({ ref: 'v1.2.0' }), entry({ id: 'core', shipped: true }), entry({ id: 'gone', shipped: true })]);
  const byId = Object.fromEntries(searchPackIndex(index, [], { shipped: new Set(['core']) }).map((item) => [item.id, item]));
  assert.equal(byId.reseau.status, 'installable');
  assert.equal(byId.reseau.command, 'cairn pack add https://example.org/team/reseau.git --ref v1.2.0');
  assert.equal(byId.core.status, 'shipped');
  assert.equal(byId.core.command, 'cairn pack enable core');
  assert.equal(byId.gone.status, 'shipped-elsewhere', 'an entry marked shipped that this Cairn does not ship says so');
  assert.equal(packCommand(entry({ repository: 'https://example.org/a b' })), 'cairn pack add "https://example.org/a b.git"');
});

test('the network is used only for an explicit https URL; http and broken remote indexes are refused', async () => {
  let calls = 0;
  const fake = (body, status = 200) => async (url, init) => {
    calls += 1;
    assert.equal(init.redirect, 'error');
    return { ok: status === 200, status, text: async () => body };
  };
  const local = await loadPackIndex(undefined, { fetchImpl: fake('{}') });
  assert.equal(local.remote, false);
  assert.equal(calls, 0, 'the default index is read from disk');
  await assert.rejects(loadPackIndex('http://example.org/index.json', { fetchImpl: fake('{}') }), /not an https URL/);
  assert.equal(calls, 0);
  const remote = await loadPackIndex('https://example.org/index.json', { fetchImpl: fake(JSON.stringify(fixture([entry()]))) });
  assert.equal(remote.remote, true);
  assert.equal(calls, 1);
  await assert.rejects(loadPackIndex('https://example.org/index.json', { fetchImpl: fake(JSON.stringify({ schema: 'x', packs: [] })) }), /Refused: .* does not meet cairn.pack-index\/1/);
  await assert.rejects(loadPackIndex('https://example.org/index.json', { fetchImpl: fake('', 404) }), /HTTP 404/);
});

test('cairn pack search: shipped packs from the default index, a file index, and a refused index', (t) => {
  const dir = temporary(t);
  const shipped = run(['pack', 'search', 'présentation', '--json'], dir);
  assert.equal(shipped.status, 0, shipped.stderr);
  const result = JSON.parse(shipped.stdout);
  assert.ok(result.packs.length > 0);
  for (const pack of result.packs) {
    assert.equal(pack.status, 'shipped');
    assert.equal(pack.command, `cairn pack enable ${pack.id}`);
    assert.ok(shippedPackIds().has(pack.id));
  }
  const file = join(dir, 'index.json');
  writeFileSync(file, JSON.stringify(fixture([entry()])));
  const text = run(['pack', 'search', 'reseau', '--index', file], dir);
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /reseau {2}Réseau et sécurité {2}\[installable\]/);
  assert.match(text.stdout, /cairn pack add https:\/\/example\.org\/team\/reseau\.git/);
  writeFileSync(file, JSON.stringify(fixture([entry({ repository: 'git@example.org:x.git' })])));
  const refused = run(['pack', 'search', '--index', file], dir);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /Refused: the pack index .* does not meet cairn.pack-index\/1/);
  assert.equal(refused.stdout, '', 'no entry of a refused index is shown');
});
