import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { main } from '../cli/bin/cairn.mjs';
import { addPack } from '../core/pack-source/add.mjs';
import { scaffoldPack } from '../core/pack-source/scaffold.mjs';
import { applyPackUpdates, checkPackUpdates, compareRemote, newestTag, parseLsRemote, readPackUpdates, syncPacks } from '../core/pack-source/updates.mjs';
import { readLock } from '../core/spec/lock.mjs';

const temporary = (t, name) => {
  const dir = mkdtempSync(join(tmpdir(), `cairn-${name}-`));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const homeFor = (t) => {
  const root = temporary(t, 'upd-home');
  const home = join(root, '.cairn');
  mkdirSync(home, { recursive: true });
  return home;
};
const editVersion = (dir, version) => {
  const path = join(dir, 'pack.json');
  const manifest = JSON.parse(readFileSync(path, 'utf8'));
  manifest.version = version;
  writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`);
};
const lockOf = (home) => readLock(join(home, 'packs.lock.json')).lock.packs;
const sha = (char) => char.repeat(40);

/**
 * A fake remote: refs name -> { commit, folder }. ls-remote lists them; fetch copies the folder of the
 * ref (or commit) asked for; rev-parse answers that ref's commit. `calls` records every git call.
 */
function fakeRemote(refs, { head = 'refs/heads/main' } = {}) {
  const calls = [];
  const fetched = new Map();
  const git = (args) => {
    calls.push(args);
    if (args.includes('ls-remote')) {
      const lines = [];
      if (refs[head]) lines.push(`${refs[head].commit}\tHEAD`);
      for (const [name, { commit }] of Object.entries(refs)) lines.push(`${commit}\t${name}`);
      return `${lines.join('\n')}\n`;
    }
    const target = args[args.indexOf('-C') + 1];
    if (args.includes('fetch')) {
      const wanted = args.at(-1);
      const match = wanted === 'HEAD' ? refs[head]
        : refs[`refs/tags/${wanted}`] ?? refs[`refs/heads/${wanted}`] ?? Object.values(refs).find(({ commit }) => commit === wanted);
      if (!match) throw Object.assign(new Error('git failed'), { stderr: `fatal: couldn't find remote ref ${wanted}` });
      cpSync(match.folder, target, { recursive: true });
      fetched.set(target, match.commit);
      return '';
    }
    if (args.includes('rev-parse')) return `${fetched.get(target)}\n`;
    return '';
  };
  return { git, calls };
}

// A pack folder at a given version (each in its own temp dir).
const packAt = (t, version, id = 'river-tools') => {
  const dir = scaffoldPack({ id, dir: join(temporary(t, `pack-${version}`), id), kinds: ['skills'] }).path;
  editVersion(dir, version);
  return dir;
};

async function quiet(args) {
  const out = [];
  const err = [];
  const { log, error } = console;
  console.log = (text) => out.push(String(text));
  console.error = (text) => err.push(String(text));
  try { return { code: await main(args), out: out.join('\n'), err: err.join('\n') }; } finally { console.log = log; console.error = error; }
}

test('parseLsRemote: heads, tags and HEAD; an annotated tag is read at its commit', () => {
  const remote = parseLsRemote([
    `${sha('a')}\tHEAD`, `${sha('a')}\trefs/heads/main`, `${sha('b')}\trefs/tags/v1.0.0`,
    `${sha('c')}\trefs/tags/v1.1.0`, `${sha('d')}\trefs/tags/v1.1.0^{}`, `${sha('e')}\trefs/pull/3/head`, 'garbage',
  ].join('\n'));
  assert.equal(remote.head, sha('a'));
  assert.equal(remote.heads.get('main'), sha('a'));
  assert.equal(remote.tags.get('v1.1.0'), sha('d'));
  assert.equal(remote.tags.size, 2);
});

test('newestTag and compareRemote: how each kind of pin follows its source', () => {
  const tags = new Map([['v0.1.0', sha('1')], ['v0.2.0', sha('2')], ['v1.0.0-rc.1', sha('3')], ['latest', sha('4')], ['0.1.5', sha('5')]]);
  assert.equal(newestTag(tags).ref, 'v0.2.0');
  assert.equal(newestTag(tags, { pre: true }).ref, 'v1.0.0-rc.1');
  const remote = { head: sha('9'), heads: new Map([['main', sha('9')]]), tags };
  const entry = { id: 'p', source: 'git+https://x.example/p.git', version: '0.1.0', sha256: 'f'.repeat(64) };

  const tagged = compareRemote({ ...entry, ref: 'v0.1.0', commit: sha('1') }, remote);
  assert.deepEqual([tagged.track, tagged.update, tagged.latest.ref, tagged.major], ['version-tag', true, 'v0.2.0', undefined]);
  assert.equal(compareRemote({ ...entry, ref: 'v0.2.0', commit: sha('2') }, remote).update, false);
  const major = compareRemote({ ...entry, ref: 'v0.2.0', commit: sha('2') }, { ...remote, tags: new Map([...tags, ['v1.0.0', sha('6')]]) });
  assert.deepEqual([major.update, major.major, major.latest.ref], [true, true, 'v1.0.0']);

  assert.deepEqual([compareRemote({ ...entry, ref: 'main', commit: sha('8') }, remote).track, compareRemote({ ...entry, ref: 'main', commit: sha('8') }, remote).update], ['branch', true]);
  assert.equal(compareRemote({ ...entry, ref: 'main', commit: sha('9') }, remote).update, false);
  assert.equal(compareRemote({ ...entry, commit: sha('8') }, remote).track, 'default');
  assert.equal(compareRemote({ ...entry, ref: 'latest', commit: sha('0') }, remote).track, 'tag');
  const fixed = compareRemote({ ...entry, ref: sha('1'), commit: sha('1') }, remote);
  assert.deepEqual([fixed.track, fixed.update, fixed.newestTag], ['commit', false, 'v0.2.0']);
  assert.equal(compareRemote({ ...entry, ref: 'gone' }, remote).error.kind, 'ref');
});

test('check, then update --all: a version-tag pack moves to the newest tag, checked and pinned again', (t) => {
  const home = homeFor(t);
  const v1 = packAt(t, '0.1.0');
  const v2 = packAt(t, '0.2.0');
  const remote = fakeRemote({
    'refs/heads/main': { commit: sha('c'), folder: v2 },
    'refs/tags/v0.1.0': { commit: sha('a'), folder: v1 },
    'refs/tags/v0.2.0': { commit: sha('b'), folder: v2 },
  });
  addPack({ home, source: 'https://git.example.com/team/river-tools.git', ref: 'v0.1.0', git: remote.git });
  const before = readFileSync(join(home, 'packs.lock.json'), 'utf8');

  const check = checkPackUpdates({ home, git: remote.git, now: () => new Date('2026-12-11T20:00:00Z') });
  assert.equal(check.available, 1);
  assert.deepEqual([check.packs[0].latest.ref, check.packs[0].latest.commit], ['v0.2.0', sha('b')]);
  assert.equal(readFileSync(join(home, 'packs.lock.json'), 'utf8'), before, 'a check changes no pin');
  assert.equal(readPackUpdates({ home }).checkedAt, '2026-12-11T20:00:00.000Z');
  const lsRemote = remote.calls.find((args) => args.includes('ls-remote'));
  assert.ok(lsRemote.includes('protocol.ext.allow=never') && lsRemote.includes('https://git.example.com/team/river-tools.git'));

  const preview = applyPackUpdates({ home, git: remote.git, dryRun: true });
  assert.equal(preview.updated[0].to.version, '0.2.0');
  assert.equal(lockOf(home)[0].version, '0.1.0', 'a dry run changes nothing');

  const applied = applyPackUpdates({ home, git: remote.git });
  assert.deepEqual(applied.updated.map(({ id, changed, to }) => [id, changed, to.ref]), [['river-tools', true, 'v0.2.0']]);
  assert.deepEqual(applied.next, ['cairn install --apply']);
  assert.deepEqual([lockOf(home)[0].ref, lockOf(home)[0].commit, lockOf(home)[0].version], ['v0.2.0', sha('b'), '0.2.0']);
  assert.equal(readPackUpdates({ home }).available, 0, 'the cache says up to date after the update');
  assert.equal(checkPackUpdates({ home, git: remote.git }).available, 0);
});

test('check: a repository that cannot be read is reported on its row, the others are still checked', (t) => {
  const home = homeFor(t);
  const remote = fakeRemote({ 'refs/heads/main': { commit: sha('a'), folder: packAt(t, '0.1.0') } });
  addPack({ home, source: 'https://git.example.com/team/river-tools.git', git: remote.git });
  addPack({ home, source: 'https://git.example.com/team/lake-tools.git', git: fakeRemote({ 'refs/heads/main': { commit: sha('d'), folder: packAt(t, '0.1.0', 'lake-tools') } }).git });
  const flaky = (args, options) => {
    if (args.includes('ls-remote') && args.at(-1).includes('lake-tools')) {
      throw Object.assign(new Error('git failed'), { stderr: `fatal: Authentication failed for 'https://${'tok3n'}@git.example.com/team/lake-tools.git/'` });
    }
    return remote.git(args, options);
  };
  const check = checkPackUpdates({ home, git: flaky });
  const lake = check.packs.find((row) => row.id === 'lake-tools');
  assert.equal(lake.error.kind, 'auth');
  assert.ok(!JSON.stringify(check).includes('tok3n'));
  assert.equal(check.packs.find((row) => row.id === 'river-tools').update, false);
  assert.equal(check.failed, 1);
  // Checking one pack keeps the other rows of the last check.
  const one = checkPackUpdates({ home, ids: ['river-tools'], git: remote.git });
  assert.deepEqual(one.packs.map((row) => row.id), ['lake-tools', 'river-tools']);
  assert.throws(() => checkPackUpdates({ home, ids: ['nope'], git: remote.git }), /not a pack added from a git repository/);
});

test('sync: a pinned pack missing or changed on disk is put back at its pinned content; a moved tag is refused', (t) => {
  const home = homeFor(t);
  const v1 = packAt(t, '0.1.0');
  const refs = { 'refs/heads/main': { commit: sha('a'), folder: v1 }, 'refs/tags/v0.1.0': { commit: sha('a'), folder: v1 } };
  const remote = fakeRemote(refs);
  addPack({ home, source: 'https://git.example.com/team/river-tools.git', ref: 'v0.1.0', git: remote.git });
  assert.deepEqual(syncPacks({ home, git: remote.git }).packs, [{ id: 'river-tools', state: 'ok' }]);

  const dir = join(home, 'packs', 'river-tools');
  rmSync(dir, { recursive: true, force: true });
  assert.equal(syncPacks({ home, git: remote.git, dryRun: true }).packs[0].state, 'would-restore');
  assert.equal(existsSync(dir), false);
  const restored = syncPacks({ home, git: remote.git });
  assert.deepEqual([restored.packs[0].state, restored.packs[0].was, restored.restored], ['restored', 'missing', 1]);
  assert.ok(existsSync(join(dir, 'pack.json')));

  writeFileSync(join(dir, 'README.md'), 'edited by hand\n');
  assert.deepEqual([syncPacks({ home, git: remote.git }).packs[0].state, readFileSync(join(dir, 'README.md'), 'utf8') === 'edited by hand\n'], ['restored', false]);

  // The tag now points to other content and the pinned commit is gone: the pin is not silently moved.
  const moved = packAt(t, '0.1.1');
  const other = fakeRemote({ 'refs/tags/v0.1.0': { commit: sha('e'), folder: moved } });
  rmSync(dir, { recursive: true, force: true });
  const refused = syncPacks({ home, git: other.git });
  assert.equal(refused.packs[0].state, 'failed');
  assert.match(refused.packs[0].message, /cairn pack update river-tools/);
  assert.equal(existsSync(dir), false);
});

test('cli: pack outdated, update --all and sync', async (t) => {
  const home = homeFor(t);
  const noPacks = await quiet(['pack', 'outdated', '--home', home]);
  assert.equal(noPacks.code, 0);
  assert.match(noPacks.out, /No pack added from a git repository/);
  assert.equal((await quiet(['pack', 'sync', 'x', '--home', home])).code, 1);
  assert.equal((await quiet(['pack', 'update', '--all', '--ref', 'v1', '--home', home])).code, 1);
  assert.equal((await quiet(['pack', 'outdated', '--dry-run', '--home', home])).code, 1, '--dry-run does not apply to outdated');
  const sync = await quiet(['pack', 'sync', '--home', home]);
  assert.equal(sync.code, 0);
  assert.equal(JSON.parse(sync.out).restored, 0);
  const all = await quiet(['pack', 'update', '--all', '--dry-run', '--home', home]);
  assert.equal(all.code, 0);
  assert.deepEqual(JSON.parse(all.out).updated, []);
});
