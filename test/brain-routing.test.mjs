import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { loadBrains, upsertBrain } from '../core/brain/brains.mjs';
import {
  brainState, cardTerms, normalizeCard, readCard, suggestCard, writeCard,
} from '../core/brain/cards.mjs';
import { brainDoctor } from '../core/brain/doctor.mjs';
import { BrainUnavailableError, buildRoutedPack } from '../core/brain/pack.mjs';
import { describeMissing, routeQuestion } from '../core/brain/route.mjs';
import { estimateTokens } from '../core/brain/text.mjs';
import { callBrainTool } from '../core/mcp/tools.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const fixture = fileURLToPath(new URL('./fixtures/eval-vault-multilingual', import.meta.url));
const cli = join(root, 'cli', 'bin', 'cairn.mjs');

function note(vault, path, props, body) {
  const file = join(vault, path);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, `---\n${Object.entries(props).map(([key, value]) => `${key}: ${value}`).join('\n')}\n---\n${body}\n`);
}

function brain(sandbox, name, card, notes) {
  const path = join(sandbox, name);
  mkdirSync(join(path, '_brain'), { recursive: true });
  writeFileSync(join(path, '_brain', 'config.json'), JSON.stringify({ schema_version: 2, vault_id: name, owner: 'test' }));
  if (card) writeFileSync(join(path, '_brain', 'card.json'), JSON.stringify(card));
  for (const [file, props, body] of notes) note(path, file, { classification: 'internal', privacy: 'green', ...props }, body);
  return path;
}

// The owner's vault (the multilingual fixture: everyday life, French and English) plus three other brains:
// a finance brain that is sensitive, a team brain, and one that is not on this machine.
function world() {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-routing-'));
  const vault = join(sandbox, 'own');
  cpSync(fixture, vault, { recursive: true });
  writeCard(vault, { scope: 'Everyday life: home, health, vehicles, family.', topics: ['logement', 'santé', 'véhicules'], vocabulary: ['chaudière', 'vaccin', 'voiture', 'assurance'], languages: ['fr', 'en'] });
  const finance = brain(sandbox, 'finance', {
    scope: 'Comptes, impôts et placements du foyer.', topics: ['finances'], vocabulary: ['impôts', 'facture', 'placement', 'banque', 'budget'], languages: ['fr'], privacyCeiling: 'red', encryption: 'git-crypt',
  }, [
    ['Placements.md', { id: 'fin-1', type: 'reference', summary: 'Répartition des placements du foyer entre livrets et assurance vie.' }, '# Placements\n\nLe budget des placements est revu chaque trimestre avec la banque.'],
    ['Comptes.md', { id: 'fin-2', type: 'reference', summary: 'Liste des comptes bancaires et de leurs numéros.', privacy: 'red', classification: 'restricted' }, '# Comptes\n\nNuméros de comptes de la banque.'],
  ]);
  const team = brain(sandbox, 'team', {
    scope: 'Team engineering practices.', topics: ['engineering'], vocabulary: ['deployment', 'incident', 'rollback', 'release'], languages: ['en'],
  }, [
    ['Rollback.md', { id: 'team-1', type: 'procedure', summary: 'How the team rolls back a failed deployment in production.' }, '# Rollback\n\nRevert the release, then run the incident review.'],
  ]);
  upsertBrain({ id: 'finance', kind: 'own', access: 'read', path: finance, location: 'encrypted-git', encryption: 'git-crypt', policy: 'confirm', privacyCeiling: 'red', card: readCard(finance).card }, vault);
  upsertBrain({ id: 'team', kind: 'team', access: 'read', path: team, location: 'git', repo: 'https://example.invalid/team/brain.git', card: readCard(team).card }, vault);
  upsertBrain({
    id: 'archive', kind: 'own', access: 'read', path: join(sandbox, 'not-here'), location: 'git', policy: 'auto',
    card: { scope: 'Old projects.', topics: ['archives'], vocabulary: ['genealogie', 'archives'], languages: ['fr'] },
  }, vault);
  return { sandbox, vault, finance, team, done: () => rmSync(sandbox, { recursive: true, force: true }) };
}

const ids = (list) => list.map(({ id }) => id);

test('cards: normalized, invalid fields named, and a suggestion is derived from the brain without a model', () => {
  const { card, problems } = normalizeCard({ scope: 42, topics: ['a', 'a', ' '], vocabulary: 'x', privacyCeiling: 'purple', encryption: 'rot13', extra: true });
  assert.deepEqual([card.scope, card.topics, card.vocabulary, card.privacyCeiling, card.encryption], ['', ['a'], [], 'orange', 'none']);
  assert.equal(problems.length, 5);
  assert.throws(() => writeCard(tmpdir(), { privacyCeiling: 'purple' }), /Invalid brain card/);
  assert.deepEqual([...cardTerms({ scope: 'les impôts', topics: ['Finances'], vocabulary: ['Factures'] })], [['impot', 1], ['financ', 2], ['factur', 3]]);

  const { notes, card: suggested } = suggestCard(fixture);
  assert.equal(notes, 28);
  assert.deepEqual(suggestCard(fixture).card, suggested, 'the same brain always gives the same suggestion');
  assert.ok(suggested.topics.includes('finances') && suggested.topics.includes('administratif'));
  assert.ok(['fr', 'en', 'zh'].every((code) => suggested.languages.includes(code)), suggested.languages.join());
  assert.ok(suggested.vocabulary.length >= 5 && suggested.vocabulary.length <= 40);
  assert.deepEqual(normalizeCard(suggested).problems, []);
});

test('routing: policy, then card vocabulary, then personal first; every brain left out has a reason', () => {
  const { vault, done } = world();
  try {
    const boiler = routeQuestion(vault, 'la chaudière ne démarre plus');
    assert.deepEqual(ids(boiler.selected), ['own']);
    assert.match(boiler.skipped.find(({ id }) => id === 'team').reason, /no word of the question/);

    const deploy = routeQuestion(vault, 'rollback after a failed deployment');
    assert.deepEqual(ids(deploy.selected), ['team'], 'own is not opened when another card matches and its own does not');

    const taxes = routeQuestion(vault, 'facture pour les impôts');
    assert.deepEqual(ids(taxes.selected), ['own'], 'nothing auto matched: personal brain first');
    assert.deepEqual(ids(taxes.confirm), ['finance'], 'a confirm brain is proposed, never opened by itself');
    assert.equal(taxes.ok, true);

    const named = routeQuestion(vault, 'facture pour les impôts', { named: ['finance'] });
    assert.deepEqual(ids(named.selected), ['finance']);
    assert.match(named.skipped.find(({ id }) => id === 'own').reason, /not among the brains asked for/);

    const nothing = routeQuestion(vault, 'recette de la tarte aux pommes');
    assert.deepEqual([ids(nothing.selected), nothing.selected[0].why], [['own'], 'no card matched: personal brain first']);

    const offline = routeQuestion(vault, 'généalogie archives');
    assert.deepEqual(ids(offline.unreachable), ['archive']);
    assert.equal(offline.unreachable[0].state, 'missing');
    assert.equal(offline.ok, true, 'an offline brain nobody required does not stop the answer, but it is reported');
    assert.deepEqual(ids(offline.selected), ['own']);

    const both = routeQuestion(vault, 'assurance voiture deployment');
    assert.deepEqual(ids(both.selected), ['own', 'team'], 'best card match first');
    const capped = routeQuestion(vault, 'assurance voiture deployment', { max: 1 });
    assert.deepEqual(ids(capped.selected), ['own']);
    assert.match(capped.skipped.find(({ id }) => id === 'team').reason, /--max/);

    for (const route of [boiler, deploy, taxes, named, nothing, offline, both]) {
      const seen = [...route.selected, ...route.confirm, ...route.unreachable, ...route.skipped].map(({ id }) => id).sort();
      assert.deepEqual(seen, ['archive', 'finance', 'own', 'team'], 'each brain is in exactly one list');
    }
  } finally {
    done();
  }
});

test('routing fails closed: explicit brains and, for a model, privacy-red brains open only by name', () => {
  const { vault, finance, done } = world();
  try {
    upsertBrain({ ...loadBrains(vault).brains.find(({ id }) => id === 'finance'), policy: 'auto' }, vault);
    assert.deepEqual(ids(routeQuestion(vault, 'budget banque').selected), ['finance'], 'the owner at the CLI follows the policy as written');
    const model = routeQuestion(vault, 'budget banque', { surface: 'mcp' });
    assert.deepEqual(ids(model.selected), ['own']);
    assert.match(model.skipped.find(({ id }) => id === 'finance').reason, /privacy-red/);
    assert.deepEqual(ids(routeQuestion(vault, 'budget banque', { surface: 'mcp', named: ['finance'] }).selected), ['finance']);

    upsertBrain({ ...loadBrains(vault).brains.find(({ id }) => id === 'finance'), policy: 'explicit' }, vault);
    const explicit = routeQuestion(vault, 'budget banque');
    assert.match(explicit.skipped.find(({ id }) => id === 'finance').reason, /policy explicit/);
    assert.ok(finance);
  } finally {
    done();
  }
});

test('required brains: an automation stops with the brain to fix instead of answering without it', async () => {
  const { vault, done } = world();
  try {
    const ready = routeQuestion(vault, '', { required: ['finance', 'team'] });
    assert.equal(ready.ok, true);
    assert.deepEqual(ids(ready.selected).sort(), ['finance', 'team'], 'requiring a brain is naming it: confirm is satisfied');

    const missing = routeQuestion(vault, 'clôture de fin de mois', { required: ['finance', 'archive', 'ghost'] });
    assert.equal(missing.ok, false);
    assert.deepEqual(missing.missingRequired.map(({ id, state }) => [id, state]), [['ghost', 'unregistered'], ['archive', 'missing']]);
    const lines = describeMissing(missing);
    assert.match(lines[1], /^Required brain archive cannot be read: its git clone is not on this machine\. To fix: clone the repository here/);

    await assert.rejects(buildRoutedPack(vault, 'clôture de fin de mois', { require: ['archive'] }), (error) => {
      assert.ok(error instanceof BrainUnavailableError);
      assert.equal(error.code, 'CAIRN_BRAIN_UNAVAILABLE');
      assert.ok(!error.message.includes(vault), 'no filesystem path in the message');
      return true;
    });
    await assert.rejects(callBrainTool(vault, 'brain_ask', { query: 'budget', require: ['archive'] }), /Required brain archive cannot be read/);
  } finally {
    done();
  }
});

test('brain state: missing, locked (git-crypt or sops) and remote brains are told apart', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-state-'));
  try {
    const locked = join(sandbox, 'locked');
    mkdirSync(locked);
    writeFileSync(join(locked, 'Note.md'), Buffer.concat([Buffer.from([0]), Buffer.from('GITCRYPT'), Buffer.from([0, 1, 2, 3])]));
    assert.equal(brainState({ path: locked, location: 'encrypted-git' }).state, 'locked');
    const sops = join(sandbox, 'sops');
    mkdirSync(sops);
    writeFileSync(join(sops, 'Note.md'), '{\n  "data": "ENC[AES256_GCM,data:abc,type:str]"\n}');
    assert.equal(brainState({ path: sops }).state, 'locked');
    const open = join(sandbox, 'open');
    mkdirSync(open);
    writeFileSync(join(open, 'Note.md'), '---\ntype: concept\n---\n# Clear text');
    assert.deepEqual(brainState({ path: open }), { state: 'ok', reachable: true });
    assert.equal(brainState({ path: join(sandbox, 'nope') }).state, 'missing');
    assert.equal(brainState({ url: 'https://example.invalid/brain' }).state, 'remote');
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('routed pack: several brains, one budget, other brains read under the cross-brain ceiling', async () => {
  const { vault, done } = world();
  try {
    const { pack, read } = await buildRoutedPack(vault, 'budget banque placements', { brains: ['finance', 'own'], budget: 600 });
    assert.deepEqual(pack.brains, ['finance', 'own']);
    assert.ok(pack.tokens <= 600 && estimateTokens(JSON.stringify(pack)) <= 604);
    assert.ok(pack.results.every((result) => ['finance', 'own'].includes(result.brain)));
    assert.ok(pack.results.some(({ brain: id, path }) => id === 'finance' && path === 'Placements.md'));
    assert.ok(pack.results.some(({ brain: id }) => id === 'own'), 'both brains share the one budget');
    assert.ok(!pack.results.some(({ path }) => path === 'Comptes.md'), 'a restricted, privacy-red note never crosses from another brain');
    assert.ok(!JSON.stringify(pack).includes('Numéros de comptes'));
    assert.equal(read.find(({ id }) => id === 'finance').index, null, 'another brain is read without writing an index into it');
    assert.throws(() => readFileSync(join(vault, '..', 'finance', '_brain', 'cache', 'index.sqlite')));

    const auto = (await buildRoutedPack(vault, 'facture pour les impôts')).pack;
    assert.deepEqual([auto.brains, auto.needsConfirmation], [['own'], ['finance']]);
    const offline = (await buildRoutedPack(vault, 'généalogie archives')).pack;
    assert.deepEqual(offline.unreachable.map(({ id }) => id), ['archive']);
    assert.equal(offline.results[0].path, 'Projets/Genealogie.md');

    const mcp = await callBrainTool(vault, 'brain_ask', { query: 'rollback after a failed deployment', route: true });
    assert.deepEqual(mcp.brains, ['team']);
    assert.equal(mcp.results[0].path, 'Rollback.md');
    await assert.rejects(callBrainTool(vault, 'brain_ask', { query: 'x', route: true, brain: 'team' }), /Invalid argument/);
    await assert.rejects(callBrainTool(vault, 'brain_ask', { query: 'x', require: ['../etc'] }), /Invalid argument: require/);
  } finally {
    done();
  }
});

test('brain doctor: reports unreachable brains, missing cards, notes above the ceiling and unsafe locations', async () => {
  const { sandbox, vault, finance, team, done } = world();
  try {
    note(vault, 'Finances/Trop prive.md', { id: 'too-private', type: 'reference', summary: 'Une note rouge dans un brain plafonné à orange pour le test.', privacy: 'red' }, '# Trop privé');
    const bare = brain(sandbox, 'bare', null, [['A.md', { id: 'a', type: 'concept', summary: 'A brain without any card at all, to be reported.' }, '# A']]);
    upsertBrain({ id: 'bare', kind: 'pod', access: 'read', path: bare }, vault);
    upsertBrain({ id: 'leaky', kind: 'own', access: 'read', path: team, location: 'git', privacyCeiling: 'red' }, vault);
    writeFileSync(join(vault, '_brain', 'config.json'), JSON.stringify({ schema_version: 2, vault_id: 'own', retrieval: { trigram: 'maybe', providers: ['nowhere'] } }));
    writeFileSync(join(vault, '_brain', 'glossary.json'), '{');

    const report = await brainDoctor(vault, { providerOptions: { home: join(sandbox, 'home') } });
    const rules = (rule) => report.findings.filter((item) => item.rule === rule);
    assert.equal(report.ok, false);
    assert.deepEqual(rules('privacy-above-ceiling').map(({ brain: id, severity, paths }) => [id, severity, paths]), [['own', 'error', ['Finances/Trop prive.md']]]);
    assert.deepEqual(rules('brain-unreachable').map(({ brain: id }) => id), ['archive']);
    assert.deepEqual(rules('card-missing').map(({ brain: id, severity }) => [id, severity]), [['bare', 'warn']]);
    assert.deepEqual(rules('red-unencrypted').map(({ brain: id }) => id), ['leaky']);
    assert.deepEqual(rules('red-needs-name').map(({ brain: id }) => id), ['leaky']);
    assert.equal(rules('retrieval-setting').length, 1);
    assert.equal(rules('glossary').length, 1);
    assert.deepEqual(rules('index-provider').map(({ provider }) => provider), ['nowhere']);
    assert.equal(rules('index-missing').length, 1, 'the doctor does not build an index');
    assert.deepEqual([report.routing.modelTokens, report.routing.brains, report.routing.withCard], [0, 6, 5]);
    assert.ok(report.routing.cardTokens > 0 && report.routing.cardTokens < 1000);
    assert.equal(report.brains.find(({ id }) => id === 'finance').notes, 2);
    assert.ok(!JSON.stringify(report.findings).includes(sandbox), 'findings never carry an absolute path');

    writeCard(finance, { ...readCard(finance).card, vocabulary: ['changed'] });
    const stale = await brainDoctor(vault, { providerOptions: { home: join(sandbox, 'home') } });
    assert.ok(stale.findings.some((item) => item.rule === 'card-copy-stale' && item.brain === 'finance'));
  } finally {
    done();
  }
});

test('a card with privacyCeiling "restricted": doctor, card and the hub view give the problem and the exact fix', async () => {
  const { sandbox, vault, team, done } = world();
  const home = join(sandbox, 'home');
  const run = (...args) => spawnSync(process.execPath, [cli, 'brain', ...args], {
    cwd: root, encoding: 'utf8', env: { ...process.env, CAIRN_BRAIN: vault, CAIRN_HOME: home, CAIRN_USAGE_DIR: join(home, 'usage') },
  });
  try {
    writeFileSync(join(team, '_brain', 'card.json'), JSON.stringify({ ...readCard(team).card, privacyCeiling: 'restricted', stray: 1 }));
    writeCard(vault, { ...readCard(vault).card });
    const doctor = run('doctor');
    assert.equal(doctor.status, 0, doctor.stdout + doctor.stderr);
    const lines = doctor.stdout.split('\n');
    const at = lines.findIndex((line) => /warn\s+card-invalid\s+Brain team: privacyCeiling "restricted" is not green, orange or red\./.test(line));
    assert.ok(at >= 0, doctor.stdout);
    assert.match(lines[at], /"restricted" is a note classification, not a privacy level\. The most private level is red\. Set it to green, orange or red \(for "restricted": red\); until then orange is used\.$/);
    assert.equal(lines[at + 1].trim(), 'fix: edit _brain/card.json in the brain, then run cairn brain card sync');
    assert.match(doctor.stdout, /Brain team: stray is not a card field; it is ignored\.\n\s+fix: /, 'every problem is a sentence and has its fix');
    assert.doesNotMatch(doctor.stdout, /\.\.\s*$/m, 'no problem ends with two full stops');
    const json = JSON.parse(run('doctor', '--json').stdout).findings.filter((item) => item.rule === 'card-invalid');
    assert.equal(json.length, 2);
    assert.ok(json.every((item) => item.brain === 'team' && item.fix.includes('cairn brain card sync')));

    const card = run('card', '--brain', 'team');
    assert.equal(card.status, 0, card.stderr);
    assert.match(card.stdout, /Problem: privacyCeiling "restricted" is not green, orange or red\. "restricted" is a note classification/);
    assert.match(card.stdout, /Fix: edit _brain\/card\.json in the brain, then run cairn brain card sync\.\n$/);

    const { brainsView } = await import('../core/hub/brains.mjs');
    const view = brainsView(vault, null);
    assert.equal(view.find(({ id }) => id === 'team').cardFix, 'edit _brain/card.json in the brain, then run cairn brain card sync');
    assert.equal(view.find(({ id }) => id === 'finance').cardFix, null, 'a brain with a good card has no fix to show');
  } finally {
    done();
  }
});

test('CLI: card, add with card fields, route, require, routed ask and doctor', () => {
  const { sandbox, vault, team, done } = world();
  const home = join(sandbox, 'home');
  const run = (...args) => spawnSync(process.execPath, [cli, 'brain', ...args], {
    cwd: root, encoding: 'utf8', env: { ...process.env, CAIRN_BRAIN: vault, CAIRN_HOME: home, CAIRN_USAGE_DIR: join(home, 'usage') },
  });
  try {
    assert.match(run('card').stdout, /own \(card from the brain itself\)/);
    assert.match(run('card', '--suggest', '--write').stderr, /already has _brain\/card\.json/);
    assert.equal(JSON.parse(run('card', '--brain', 'team', '--suggest', '--json').stdout).written, false);
    assert.match(run('card', '--brain', 'team', '--suggest', '--write').stderr, /written by the owner of the brain/);

    const listed = run('list').stdout;
    assert.match(listed, /finance \[own, read\].*\{encrypted-git, git-crypt, policy confirm, up to red\}/);
    assert.match(listed, /archive \[own, read\].*\(missing\) \{git\}/);
    assert.match(run('add', 'x', '--kind', 'own', '--path', team, '--access', 'read', '--location', 'encrypted-git').stderr, /needs --encryption/);
    assert.match(run('add', 'x', '--kind', 'own', '--path', team, '--access', 'read', '--policy', 'sometimes').stderr, /--policy must be one of auto, confirm, explicit/);
    // Updating one field keeps the others, and the brain's own card is copied into the registry.
    assert.equal(run('add', 'team', '--policy', 'confirm').status, 0);
    const stored = loadBrains(vault).brains.find(({ id }) => id === 'team');
    assert.deepEqual([stored.policy, stored.location, stored.kind, stored.card.vocabulary.length], ['confirm', 'git', 'team', 4]);
    assert.equal(run('add', 'team', '--policy', 'auto').status, 0);
    writeCard(team, { ...readCard(team).card, vocabulary: ['deployment', 'incident', 'rollback', 'release', 'hotfix'] });
    assert.match(run('card', 'sync').stdout, /team: copied[\s\S]*archive: unreachable, copy kept|archive: unreachable, copy kept[\s\S]*team: copied/);
    assert.equal(loadBrains(vault).brains.find(({ id }) => id === 'team').card.vocabulary.length, 5);

    const routed = run('route', 'facture pour les impôts');
    assert.equal(routed.status, 0, routed.stderr);
    assert.match(routed.stdout, /open     own[\s\S]*confirm  finance[\s\S]*No model was called/);
    assert.deepEqual(JSON.parse(run('route', 'hotfix', '--json').stdout).selected.map(({ id }) => id), ['team']);
    assert.ok(!run('route', 'hotfix', '--json').stdout.includes(sandbox), 'the printed route has no filesystem path');

    assert.equal(run('require', 'finance', 'team').status, 0);
    const blocked = run('require', 'finance,archive');
    assert.equal(blocked.status, 3);
    assert.match(blocked.stderr, /Required brain archive cannot be read[\s\S]*Stopping here on purpose/);
    writeFileSync(join(sandbox, 'automation.json'), JSON.stringify({ name: 'month-end', requires: { brains: ['finance', 'ghost'] } }));
    const declared = run('require', '--from', join(sandbox, 'automation.json'), '--json');
    assert.equal(declared.status, 3);
    assert.deepEqual(JSON.parse(declared.stdout).missing.map(({ id }) => id), ['ghost']);
    assert.equal(run('require', '--from', join(sandbox, 'nope.json')).status, 1);

    const asked = run('ask', 'rollback hotfix deployment', '--route', '--json');
    assert.equal(asked.status, 0, asked.stderr);
    assert.deepEqual(JSON.parse(asked.stdout).brains, ['team']);
    const text = run('ask', 'facture pour les impôts', '--route');
    assert.match(text.stdout, /^Brains read: own\./);
    assert.match(text.stdout, /Not read, waiting for your yes: finance/);
    const stopped = run('ask', 'clôture', '--require', 'archive');
    assert.equal(stopped.status, 3);
    assert.match(stopped.stderr, /Nothing was searched/);
    assert.match(run('ask', 'x', '--route', '--brain', 'team').stderr, /not both/);
    const ledger = readFileSync(join(home, 'usage', 'retrieval.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    assert.deepEqual(ledger.map(({ brain: id }) => id), ['team', 'own']);
    // Routed answers record the size of the notes they came from, read in each brain's own folder.
    assert.ok(ledger.every((row) => row.source_notes >= 1 && row.source_tokens > 0 && !row.source_missing), JSON.stringify(ledger));

    const doctor = run('doctor');
    assert.equal(doctor.status, 0, doctor.stdout + doctor.stderr);
    assert.match(doctor.stdout, /finance \[own, read\] encrypted-git, git-crypt; policy confirm; may hold up to red; ok, 2 note\(s\); card: 5 word\(s\), 1 topic\(s\), fr/);
    assert.match(doctor.stdout, /choosing a brain costs 0 model tokens/);
    assert.match(doctor.stdout, /warn  brain-unreachable  Brain archive cannot be read/);
    note(vault, 'Finances/Trop prive.md', { id: 'too-private', type: 'reference', summary: 'Une note rouge dans un brain plafonné à orange pour le test.', privacy: 'red' }, '# Trop privé');
    assert.equal(run('doctor', '--json').status, 2);
    assert.match(run('doctor', '--fix').stderr, /Unknown brain doctor option/);
  } finally {
    done();
  }
});

test('a registry written before brain cards still loads and routes as before', () => {
  const { sandbox, vault, team, done } = world();
  try {
    writeFileSync(join(vault, '_brain', 'brains.json'), JSON.stringify({ schemaVersion: 1, brains: [{ id: 'team', kind: 'team', access: 'read', path: team }] }));
    rmSync(join(vault, '_brain', 'card.json'));
    const route = routeQuestion(vault, 'rollback deployment');
    assert.deepEqual(ids(route.selected), ['team'], 'the card is read from the brain itself');
    assert.deepEqual(ids(routeQuestion(vault, 'anything else').selected), ['own']);
    assert.ok(sandbox);
  } finally {
    done();
  }
});
