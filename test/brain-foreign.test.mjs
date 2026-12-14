// Foreign brains (not Cairn-native) and brains cloned from git: registered read-only, searched with
// best-effort parsing, fail closed on privacy, never written to, flagged everywhere they show.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';

import { loadBrains, resolveRegisteredBrain, upsertBrain } from '../core/brain/brains.mjs';
import { brainDoctor } from '../core/brain/doctor.mjs';
import { detectBrainFormat, foreignProfile } from '../core/brain/foreign.mjs';
import { cloneBrain, parseBrainRepo, updateBrainClone } from '../core/brain/git-import.mjs';
import { buildRoutedPack } from '../core/brain/pack.mjs';
import { getBrainNote, searchBrain } from '../core/brain/retrieval.mjs';
import { applyBrainAdd, brainAddPlan, brainsView } from '../core/hub/brains.mjs';
import { scanBrain } from '../core/hub/brain.mjs';
import { callBrainTool } from '../core/mcp/tools.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = join(root, 'cli', 'bin', 'cairn.mjs');
const fixture = fileURLToPath(new URL('./fixtures/eval-vault-multilingual', import.meta.url));

// A team wiki in another knowledge format: an index page, ingestion pages pointing at sources, concept
// pages with their own front matter (no Cairn type, no summary, no privacy labels), and one page that
// marks itself restricted.
function wiki(dir) {
  const page = (path, text) => {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  page('index.md', '---\nokf_version: "0.2"\n---\n# Knowledge bundle\n\n- [Release train](concepts/release-train.md)\n');
  page('ingestion/release-notes.md', '---\nkind: ingestion\nsource: https://example.invalid/releases\nschedule: weekly\n---\n# Release notes ingestion\n\nThe script pulls the release notes every week into concepts.\n');
  page('concepts/release-train.md', '---\ntype: Concept\ndescription: How the pod ships a release train every two weeks.\ntags: [release, deployment]\n---\n# Release train\n\nEvery second Tuesday the pod cuts a release branch, runs the canary, then promotes.\n');
  page('concepts/on-call.md', '# On-call rota\n\nThe on-call engineer owns the rollback decision during an incident.\n');
  page('concepts/salaries.md', '---\nclassification: restricted\nprivacy: red\n---\n# Salaries\n\nRelease bonus grid.\n');
  page('.github/notes.md', '# Not a page\n');
  return dir;
}

function listing(dir) {
  const out = [];
  const walk = (current, prefix) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      out.push(rel);
      if (entry.isDirectory()) walk(join(current, entry.name), rel);
    }
  };
  walk(dir, '');
  return out.sort();
}

function world(t) {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-foreign-'));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const vault = join(sandbox, 'own');
  cpSync(fixture, vault, { recursive: true });
  const pod = wiki(join(sandbox, 'pod-wiki'));
  const home = join(sandbox, '.cairn');
  mkdirSync(home, { recursive: true });
  const run = (...args) => spawnSync(process.execPath, [cli, 'brain', ...args], {
    cwd: root, encoding: 'utf8', env: { ...process.env, CAIRN_BRAIN: vault, CAIRN_HOME: home, CAIRN_USAGE_DIR: join(home, 'usage') },
  });
  return { sandbox, vault, pod, home, run };
}

test('foreign brains: a folder that does not follow Cairn is detected, an empty one is not', (t) => {
  const { sandbox, vault, pod } = world(t);
  assert.equal(detectBrainFormat(pod).format, 'foreign');
  assert.equal(detectBrainFormat(vault).format, 'cairn');
  const empty = join(sandbox, 'empty');
  mkdirSync(empty);
  assert.equal(detectBrainFormat(empty).format, 'cairn', 'a folder without notes is a brain to start');
});

test('foreign brains: registered read-only and closed, opened once declared, never written to', (t) => {
  const { vault, pod, run } = world(t);
  const before = listing(pod);

  const added = run('add', 'pod', '--path', pod, '--kind', 'pod');
  assert.equal(added.status, 0, added.stderr);
  assert.match(added.stdout, /foreign brain\. Not Cairn-native/);
  assert.match(added.stdout, /no agent reads them yet/);
  const entry = loadBrains(vault).brains.find((brain) => brain.id === 'pod');
  assert.equal(entry.format, 'foreign');
  assert.equal(entry.access, 'read');
  assert.ok(entry.card.vocabulary.length || entry.card.topics.length, 'a card is suggested from its pages and kept in the registry');
  assert.match(entry.card.scope, /not Cairn-native/);
  assert.match(run('list').stdout, /pod \[pod, read\].*foreign: not Cairn-native, limited support/);

  // Fail closed: nothing reaches an agent while privacy and classification are undeclared.
  assert.equal(JSON.parse(run('search', 'release train', '--brain', 'pod', '--json').stdout).length, 0);

  assert.equal(run('add', 'pod', '--privacy-ceiling', 'orange', '--classification', 'internal').status, 0);
  const found = JSON.parse(run('search', 'release train', '--brain', 'pod', '--json').stdout);
  assert.equal(found[0].path, 'concepts/release-train.md');
  assert.equal(found[0].type, 'Concept');
  assert.equal(found[0].summary, 'How the pod ships a release train every two weeks.');
  const untyped = JSON.parse(run('search', 'rollback incident', '--brain', 'pod', '--json').stdout);
  assert.equal(untyped[0].path, 'concepts/on-call.md', 'a page without front matter is still found');
  assert.equal(untyped[0].type, 'page');
  // A page's own stricter label wins over the brain's default.
  assert.ok(!JSON.parse(run('search', 'salaries bonus', '--brain', 'pod', '--json').stdout).some((hit) => /salaries/.test(hit.path)));
  // Hidden folders are not pages.
  assert.ok(!JSON.parse(run('search', 'not a page', '--brain', 'pod', '--json').stdout).some((hit) => hit.path.startsWith('.github')));

  const got = JSON.parse(run('get', 'release-train', '--brain', 'pod', '--outline', '--json').stdout);
  assert.equal(got.title, 'Release train');
  const ask = JSON.parse(run('ask', 'how does the pod ship a release train', '--brain', 'pod', '--json').stdout);
  assert.ok(ask.results.some((result) => result.path === 'concepts/release-train.md'));

  assert.deepEqual(listing(pod), before, 'Cairn wrote nothing into the foreign brain (no card, no index, no cache)');

  // Never writable, whatever is asked.
  assert.notEqual(run('add', 'pod', '--access', 'write').status, 0);
  assert.throws(() => resolveRegisteredBrain(vault, 'pod', { write: true }), /not Cairn-native|does not grant write/);
  assert.throws(() => upsertBrain({ id: 'x', kind: 'team', access: 'write', path: pod, format: 'foreign' }, vault), /read-only/);
});

test('foreign brains: MCP and routing read them like any other brain, under the same gates', async (t) => {
  const { vault, pod } = world(t);
  upsertBrain({
    id: 'pod', kind: 'pod', access: 'read', path: pod, format: 'foreign', privacyCeiling: 'orange', classification: 'internal',
    card: { scope: 'Pod wiki (not Cairn-native).', topics: ['release'], vocabulary: ['canary', 'release', 'rollback'], languages: ['en'] },
  }, vault);
  const search = await callBrainTool(vault, 'brain_search', { query: 'canary release', brain: 'pod' });
  assert.equal(search.results[0].path, 'concepts/release-train.md');
  assert.equal(search.foreign, undefined, 'answers keep their shape');
  const context = await callBrainTool(vault, 'brain_context', { brain: 'pod' });
  assert.ok(JSON.stringify(context).includes('Concept'));
  await assert.rejects(callBrainTool(vault, 'brain_get', { note: 'salaries', brain: 'pod' }), /Note not found/);
  await assert.rejects(callBrainTool(vault, 'brain_new', { brain: 'pod', title: 'x', type: 'reference', summary: 'x' }), /not Cairn-native|write|Invalid/);

  const { pack, route } = await buildRoutedPack(vault, 'canary before the release', { mcp: true });
  assert.ok(route.selected.some(({ id }) => id === 'pod'), 'its registry card routes questions to it');
  assert.ok(pack.results.some((result) => result.brain === 'pod' && result.path === 'concepts/release-train.md'));

  const doctor = await brainDoctor(vault);
  assert.ok(doctor.findings.some(({ rule, brain }) => rule === 'foreign-brain' && brain === 'pod'));
  assert.ok(!doctor.findings.some(({ rule, brain }) => rule === 'foreign-closed' && brain === 'pod'));
  assert.equal(doctor.brains.find(({ id }) => id === 'pod').format, 'foreign');
  assert.equal(doctor.brains.find(({ id }) => id === 'pod').notes, 5);

  // Direct API: a page is read with best-effort properties; the declared defaults are a floor.
  const profile = foreignProfile(loadBrains(vault).brains[0]);
  assert.deepEqual(profile, { privacy: 'orange', classification: 'internal' });
  const hits = await searchBrain(pod, 'release notes ingestion', { foreign: profile, mcp: true, audience: 'internal' });
  assert.equal(hits[0].path, 'ingestion/release-notes.md');
  assert.equal(getBrainNote(pod, 'ingestion/release-notes', 'summary', '', { foreign: profile }).type, 'page');
  const scan = scanBrain(pod, { audience: 'internal', foreign: profile });
  assert.equal(scan.notes.length, 4);
  assert.equal(scan.vault.foreign, true);
  assert.equal(existsSync(join(pod, '_brain')), false);
});

test('foreign brains: closed until declared, reported by the doctor', async (t) => {
  const { vault, pod } = world(t);
  upsertBrain({ id: 'pod', kind: 'pod', access: 'read', path: pod, format: 'foreign' }, vault);
  const doctor = await brainDoctor(vault);
  assert.ok(doctor.findings.some(({ rule, brain }) => rule === 'foreign-closed' && brain === 'pod'));
  const search = await callBrainTool(vault, 'brain_search', { query: 'release train', brain: 'pod' });
  assert.equal(search.results.length, 0);
});

// A repository Cairn can clone: real git, with the https address mapped to a local file:// one.
function repository(t, sandbox) {
  const source = join(sandbox, 'remote');
  wiki(source);
  const git = (...args) => execFileSync('git', ['-C', source, ...args], { stdio: 'ignore' });
  execFileSync('git', ['init', '--quiet', source], { stdio: 'ignore' });
  git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'add', '-A');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '--quiet', '-m', 'one');
  git('tag', 'v1');
  const url = 'https://example.invalid/team/pod-wiki.git';
  const local = pathToFileURL(source).href;
  const seam = (args, options = {}) => execFileSync('git', args.map((arg) => (arg === url ? local : arg)), { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options });
  const commit = (file, text) => {
    writeFileSync(join(source, file), text);
    git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'add', '-A');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '--quiet', '-m', 'more');
  };
  return { url, seam, commit };
}

test('git brains: cloned into the Cairn home at a pinned commit, updated, never overwritten', (t) => {
  const { sandbox, vault, home } = world(t);
  const { url, seam, commit } = repository(t, sandbox);
  assert.equal(parseBrainRepo('git@example.invalid:team/x.git'), 'https://example.invalid/team/x.git', 'an SSH address is cloned over https');
  assert.throws(() => parseBrainRepo('http://example.invalid/team/x.git'), /https/);
  assert.throws(() => parseBrainRepo(['https://user', 'secret@example.invalid/x.git'].join(':')), /credentials/);
  assert.equal(parseBrainRepo(url), url);

  const cloned = cloneBrain({ id: 'pod', url, ref: 'v1', home, git: seam });
  assert.equal(cloned.path, join(home, 'brains', 'pod'));
  assert.match(cloned.commit, /^[0-9a-f]{40}$/);
  assert.ok(existsSync(join(cloned.path, 'concepts', 'release-train.md')));
  assert.throws(() => cloneBrain({ id: 'pod', url, home, git: seam }), /already exists/);

  upsertBrain({ id: 'pod', kind: 'pod', access: 'read', path: cloned.path, location: 'git', repo: url, managed: true, ref: 'v1', commit: cloned.commit, format: 'foreign' }, vault);
  const brain = loadBrains(vault).brains[0];
  assert.equal(updateBrainClone({ brain, git: seam }).changed, false, 'the pinned tag has not moved');
  commit('concepts/new.md', '# New page\n');
  const moved = updateBrainClone({ brain, ref: 'HEAD', git: seam });
  assert.equal(moved.changed, true);
  assert.ok(existsSync(join(cloned.path, 'concepts', 'new.md')));

  writeFileSync(join(cloned.path, 'concepts', 'new.md'), 'edited by hand');
  assert.throws(() => updateBrainClone({ brain, git: seam }), /files were changed/);
  assert.throws(() => updateBrainClone({ brain: { ...brain, managed: false }, git: seam }), /not cloned by Cairn/);
});

test('hub: add a brain from a git repository or a foreign folder, preview first, read-only', async (t) => {
  const { sandbox, vault, pod, home } = world(t);
  const { url, seam } = repository(t, sandbox);

  const plan = brainAddPlan({ id: 'pod', source: 'git', url, ref: 'v1', kind: 'pod' }, { vault, home });
  assert.equal(plan.mode, 'clone');
  assert.equal(plan.format, 'auto');
  assert.equal(plan.path, join(home, 'brains', 'pod'));
  assert.match(plan.command, /cairn brain brains add pod --git https:\/\/example\.invalid\/team\/pod-wiki\.git --ref v1/);
  assert.equal(existsSync(plan.path), false, 'a preview clones nothing');
  assert.equal(brainAddPlan({ id: 'w', source: 'git', url, access: 'write' }, { vault, home, userHome: sandbox }).mode, 'clone-edit', 'access write makes a clone you edit, outside the Cairn home');
  assert.throws(() => brainAddPlan({ id: 'w', source: 'git', url: 'http://example.invalid/x.git' }, { vault, home }), /https/);

  const { result, notes } = await applyBrainAdd(plan, { vault, home, git: seam });
  assert.equal(result.cloned, true);
  assert.equal(result.format, 'foreign');
  assert.ok(notes.some((note) => /foreign brain/.test(note)));
  const entry = loadBrains(vault).brains.find(({ id }) => id === 'pod');
  assert.equal(entry.managed, true);
  assert.equal(entry.privacyCeiling, 'red', 'fail closed until declared');
  assert.equal(entry.classification, 'confidential');
  assert.equal(entry.commit, result.commit);

  const folder = brainAddPlan({ id: 'wiki', path: pod, privacyCeiling: 'orange', classification: 'internal' }, { vault, home });
  assert.equal(folder.folderKind, 'foreign');
  assert.equal(folder.entry.format, 'foreign');
  assert.equal(folder.entry.access, 'read');
  assert.match(folder.command, /--format foreign --classification internal/);
  assert.throws(() => brainAddPlan({ id: 'wiki', path: pod, access: 'write' }, { vault, home }), /read-only/);
  assert.throws(() => brainAddPlan({ id: 'wiki', path: pod, format: 'cairn' }, { vault, home }), /format foreign/);
  await applyBrainAdd(folder, { vault, home });
  const view = brainsView(vault, null).find(({ id }) => id === 'wiki');
  assert.equal(view.foreign, true);
  assert.match(view.foreignNotice, /Not Cairn-native/);
  assert.equal(view.classification, 'internal');
});
