// The harder half of the "collab" tests (see collab-brains.test.mjs): settings, a long time offline, a refusal
// or an edit in the middle of a merge, and several people pushing at the same moment.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { unsettledNotes } from '../core/brain/doctor.mjs';
import { buildMerge } from '../core/brain/merge-brain.mjs';
import { applyPull, applyPush, describeMerge, pullPlan, pushPlan, syncSummary } from '../core/brain/sync.mjs';
import { appendBrainNote, setBrainNote } from '../core/brain/write.mjs';
import { syncModel } from '../hub/ui/lib/model-brain.mjs';
import { resultToast } from '../hub/ui/lib/model.mjs';
import { files, git, GOTCHA, push, read, settled, team, write } from './support/collab.mjs';

test('C9 settings of the brain: two people change two settings', (t) => {
  const { ana, bo } = team(t);
  const file = '_brain/config.json';
  const change = (brain, patch) => writeFileSync(join(brain.path, file), `${JSON.stringify(patch(JSON.parse(read(brain, file))), null, 2)}\n`);
  change(ana, (config) => ({ ...config, display_name: 'The team' }));
  change(bo, (config) => ({ ...config, retrieval: { budget: 3000 } }));
  push(ana);
  push(bo);
  settled(ana, bo);
  const config = JSON.parse(read(ana, file));
  assert.equal(config.display_name, 'The team');
  assert.equal(config.retrieval.budget, 3000);
  assert.equal(config.vault_id, 'team-brain');
});

test('C12 a week offline, with days of work on both sides, comes back in one go', (t) => {
  const { ana, bo } = team(t);
  const words = ['otter', 'falcon', 'glacier', 'harbour', 'lantern', 'meadow'];
  for (const [index, word] of words.entries()) {
    const now = new Date(2026, 11, 10 + index, 10);
    for (const brain of [ana, bo]) {
      const who = brain === ana ? 'Ana' : 'Bo';
      write(brain, `${word} ${who}`, `Day ${index} offline: ${`${word} `.repeat(6)}as seen by ${who}.`, { force: true }, now);
      appendBrainNote(brain.path, 'Shared gotcha', { section: 'Fix', text: `- ${word} by ${who}` });
      if (brain === ana) push(ana);
      else { git(bo.path, 'add', '-A'); git(bo.path, 'commit', '--quiet', '-m', `offline ${index}`); }
    }
  }
  const { merge } = push(bo);
  assert.deepEqual(merge.conflicts, []);
  settled(ana, bo);
  for (const word of words) for (const who of ['Ana', 'Bo']) {
    assert.ok(existsSync(join(ana.path, `Knowledge/${word} ${who}.md`)));
    assert.match(read(ana, GOTCHA), new RegExp(`- ${word} by ${who}`));
  }
});

test('a pull merges too; changes not saved are never touched, and a brain that is behind can now be pushed', (t) => {
  const { ana, bo } = team(t);
  write(ana, 'From Ana', 'A note by Ana that Bo does not have when Bo starts to write.');
  push(ana);
  write(bo, 'From Bo', 'A note by Bo that is not saved yet when the remote moves on.');
  git(bo.path, 'fetch', '--quiet');
  assert.match(pullPlan(bo).blocked, /not saved yet/);
  const plan = pushPlan(bo);
  assert.equal(plan.blocked, null);
  assert.ok(plan.notes.some((line) => /merges note by note/.test(line)));
  git(bo.path, 'add', '-A');
  git(bo.path, 'commit', '--quiet', '-m', 'by hand');
  const pulled = applyPull(bo);
  assert.equal(pulled.pulled, 1);
  assert.equal(pulled.merge.merged.length, 2);
  assert.equal(syncSummary(pulled.state), 'ahead');
  push(bo);
  settled(ana, bo);
});

test('a refusal, or a stop at any moment, leaves the brain exactly as it was', (t) => {
  const { ana, bo, sandbox } = team(t);
  // One side makes a file where the other makes a folder: Cairn does not guess.
  writeFileSync(join(ana.path, 'Projects'), 'a file\n');
  push(ana);
  mkdirSync(join(bo.path, 'Projects'));
  writeFileSync(join(bo.path, 'Projects', 'plan.txt'), 'a plan\n');
  git(bo.path, 'add', '-A');
  git(bo.path, 'commit', '--quiet', '-m', 'a folder');
  const before = { head: git(bo.path, 'rev-parse', 'HEAD'), files: files(bo.path) };
  const untouched = () => {
    assert.equal(git(bo.path, 'rev-parse', 'HEAD'), before.head);
    assert.equal(git(bo.path, 'status', '--porcelain'), '');
    assert.deepEqual(files(bo.path), before.files);
    assert.deepEqual(readdirSync(join(bo.path, '.git')).filter((name) => /MERGE_|cairn-merge/.test(name)), []);
  };
  assert.throws(() => applyPull(bo), /name of a folder on the other/);
  untouched();
  assert.throws(() => applyPush(bo), /name of a folder on the other/);
  untouched();

  // Two brains made apart have nothing in common.
  const other = join(sandbox, 'other');
  execFileSync('git', ['init', '--quiet', '-b', 'main', other]);
  git(other, '-c', 'user.name=X', '-c', 'user.email=x@example.invalid', 'commit', '--quiet', '--allow-empty', '-m', 'alone');
  git(bo.path, 'fetch', '--quiet', other, 'main:refs/heads/other');
  assert.throws(() => buildMerge(bo.path, 'other'), /nothing in common/);
  untouched();
});

test('a file edited while Cairn merges is not overwritten', (t) => {
  const { ana, bo } = team(t);
  appendBrainNote(ana.path, 'Shared gotcha', { section: 'Fix', text: 'By Ana.' });
  push(ana);
  write(bo, 'Bo alone', 'Another note, so that both sides have something of their own.');
  git(bo.path, 'add', '-A');
  git(bo.path, 'commit', '--quiet', '-m', 'mine');
  git(bo.path, 'fetch', '--quiet');
  const merge = buildMerge(bo.path, '@{upstream}');
  const typed = `${read(bo, GOTCHA)}\nTyped in an editor right now.\n`;
  writeFileSync(join(bo.path, GOTCHA), typed);
  assert.throws(() => git(bo.path, 'merge', '--ff-only', merge.commit));
  assert.equal(read(bo, GOTCHA), typed);
});

test('five people push at the same moment, twice: every note arrives, nobody forces anything', async (t) => {
  const names = ['ana', 'bo', 'cleo', 'dan', 'eve'];
  const people = team(t, names);
  const brains = names.map((name) => people[name]);
  const words = { ana: 'amber', bo: 'basalt', cleo: 'copper', dan: 'dolomite', eve: 'emerald' };
  const script = join(people.sandbox, 'push.mjs');
  writeFileSync(script, `
import { applyPush } from ${JSON.stringify(pathToFileURL(join(import.meta.dirname, '../core/brain/sync.mjs')).href)};
for (let tries = 1; ; tries += 1) {
  try { applyPush({ id: 'team', kind: 'team', access: 'write', path: process.argv[2] }); break; }
  catch (error) { if (tries === 8) { console.error(error.message); process.exit(1); } await new Promise((done) => setTimeout(done, 50 * tries)); }
}`);
  for (const round of ['one', 'two']) {
    for (const name of names) {
      write(people[name], `${words[name]} ${round}`, `What ${name} learned about ${words[name]} in round ${round} of the day.`, { force: true });
      appendBrainNote(people[name].path, 'Shared gotcha', { section: 'Fix', text: `- ${words[name]} ${round}` });
    }
    const errors = await Promise.all(brains.map((brain) => new Promise((done) => {
      const child = spawn(process.execPath, [script, brain.path], { stdio: ['ignore', 'ignore', 'pipe'] });
      let text = '';
      child.stderr.on('data', (chunk) => { text += chunk; });
      child.on('close', (code) => done(code ? text || `exit ${code}` : null));
    })));
    assert.deepEqual(errors.filter(Boolean), []);
  }
  settled(...brains);
  for (const name of names) for (const round of ['one', 'two']) {
    assert.ok(existsSync(join(people.ana.path, `Knowledge/${words[name]} ${round}.md`)));
    for (const file of [GOTCHA, 'log.md']) assert.match(read(people.ana, file), new RegExp(`${words[name]} ${round}`));
  }
});

test('random work on both sides (new, edited, moved, deleted files): what was written is in the merge', (t) => {
  const { ana } = team(t, ['ana']);
  // Few enough runs for a slow computer; COLLAB_RUNS=300 looks further.
  const runs = Number(process.env.COLLAB_RUNS ?? 8);
  const start = git(ana.path, 'rev-parse', 'HEAD');
  let refused = 0;
  for (let seed = 1; seed <= runs; seed += 1) {
    let state = seed * 7919;
    const next = (count) => { state = (state * 1103515245 + 12345) % 2147483648; return Math.floor((state / 2147483648) * count); };
    let word = 0;
    const names = ['a.md', 'b.md', 'c.txt', 'sub/d.md', 'sub/e.json', 'log.md'];
    const text = (name, who) => { word += 1; return name.endsWith('.json') ? `${JSON.stringify({ [`${who}${word}x`]: word })}\n` : `# ${name}\n\nabout ${who}${word}x\n\nthe end of the file\n`; };
    const save = (brain, tree, label) => {
      for (const name of files(brain.path)) if (!tree.has(name)) rmSync(join(brain.path, name));
      for (const [name, value] of tree) { mkdirSync(dirname(join(brain.path, name)), { recursive: true }); writeFileSync(join(brain.path, name), value); }
      git(brain.path, 'add', '-A');
      git(brain.path, 'commit', '--quiet', '--allow-empty', '-m', label);
      return git(brain.path, 'rev-parse', 'HEAD');
    };
    git(ana.path, 'checkout', '--quiet', '-f', '--detach', start);
    const base = new Map(names.filter(() => next(4)).map((name) => [name, text(name, 'base')]));
    const from = save(ana, base, 'base');
    const work = (who) => {
      const tree = new Map(base);
      for (let count = 1 + next(4); count > 0; count -= 1) {
        const name = names[next(names.length)];
        const act = next(5);
        if (act === 0) tree.delete(name);
        else if (act === 1 && tree.has(name)) { const moved = name.replace(/(\w+)\./, `$1-${next(2)}.`); tree.set(moved, tree.get(name)); tree.delete(name); }
        else if (tree.has(name) && !name.endsWith('.json')) { word += 1; tree.set(name, `${tree.get(name)}\nmore ${who}${word}x\n`); }
        else tree.set(name, text(name, who));
      }
      return tree;
    };
    const [mine, theirs] = [work('mine'), work('theirs')];
    const theirHead = save(ana, theirs, 'theirs');
    git(ana.path, 'checkout', '--quiet', '-f', '--detach', from);
    const head = save(ana, mine, 'mine');
    let merge;
    try { merge = buildMerge(ana.path, theirHead); } catch (error) { assert.equal(error.code, 'merge_refused', `seed ${seed}: ${error.message}`); refused += 1; continue; }
    const all = git(ana.path, 'ls-tree', '-r', '--name-only', merge.commit).split('\n').map((name) => git(ana.path, 'show', `${merge.commit}:${name}`)).join('\n');
    for (const tree of [mine, theirs]) {
      for (const written of [...tree.values()].join('\n').match(/\b(?:mine|theirs)\d+x/g) ?? []) assert.ok(all.includes(written), `seed ${seed}: lost ${written}`);
    }
    assert.equal(git(ana.path, 'rev-parse', 'HEAD'), head, 'building the merge moves nothing');
    assert.equal(git(ana.path, 'status', '--porcelain'), '');
  }
  assert.ok(refused <= runs / 4, `${refused} of ${runs} refused`);
});

test('the doctor names every note that holds two versions, whoever left them there', (t) => {
  const { ana, bo } = team(t);
  const fix = (brain, text) => writeFileSync(join(brain.path, GOTCHA), read(brain, GOTCHA).replace('## Fix\n', `## Fix\n\n${text}\n`).replace('## Cause\n', `## Cause\n\n${text}\n`));
  writeFileSync(join(ana.path, 'Knowledge/By hand.md'), '# By hand\n\n<<<<<<< HEAD\none\n=======\ntwo\n>>>>>>> other\n');
  writeFileSync(join(ana.path, 'Knowledge/Shared gotcha.sync-conflict-20261223-101010-ABCDEFG.md'), 'a copy\n');
  assert.deepEqual(unsettledNotes(ana.path).map(({ path, kind }) => [path, kind]).sort(), [
    ['Knowledge/By hand.md', 'git-markers'], ['Knowledge/Shared gotcha.sync-conflict-20261223-101010-ABCDEFG.md', 'sync-copy'],
  ]);
  assert.deepEqual(unsettledNotes(bo.path), []);
  setBrainNote(bo.path, 'Shared gotcha', ['summary=The summary as Bo sees it, long enough to be a good one.']);
  setBrainNote(ana.path, 'Shared gotcha', ['summary=The summary as Ana sees it, long enough to be a good one.']);
  fix(ana, 'x');
  push(ana);
  const said = describeMerge(push(bo).merge);
  assert.match(said[0], /^To settle: .*Shared gotcha\.md\. Both versions are in the note/);
  assert.match(said.at(-1), /^The version before is still in the history \([0-9a-f]{12}\)\.$/);
  assert.ok(unsettledNotes(bo.path).some(({ path, kind }) => path === GOTCHA && kind === 'both-versions'));
});

test('hub words: a diverged brain can be pulled or pushed, and the result says what to look at', () => {
  const state = { isRepo: true, summary: 'diverged', remote: 'https://example.invalid/b.git', remoteName: 'origin', branch: 'main', upstream: 'origin/main', ahead: 1, behind: 2, changeCount: 0, canPush: true, canPull: true };
  const model = syncModel(state);
  assert.deepEqual([model.canPush, model.canPull, model.tone], [true, true, 'warn']);
  assert.doesNotMatch(model.text, /terminal/);
  assert.equal(syncModel({ ...state, summary: 'behind', ahead: 0 }).canPush, false);
  const merge = { before: 'abc', files: 1, merged: ['a.md'], conflicts: [{ path: 'a.md', count: 1 }], clashes: [], copies: [], kept: [] };
  const toast = resultToast('brain-sync', { result: { id: 'team', pulled: 2, merge } });
  assert.equal(toast.tone, 'warn');
  assert.match(toast.body, /a\.md: both versions are in the note, under Conflict/);
  assert.equal(resultToast('brain-sync', { result: { id: 'team', pulled: 2, merge: { ...merge, conflicts: [] } } }).tone, 'ok');
});
