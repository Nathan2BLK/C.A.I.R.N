// A pack can bring its own brain: installing the pack registers it read-only (kind pack), updating the pack
// updates it, removing the pack removes it. A brain the person registered themselves (same vault_id) wins.
// Also: brains whose card has no zones show their folders, and a kind Cairn does not know can be changed.
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { loadBrains, saveBrains, upsertBrain } from '../core/brain/brains.mjs';
import { readCard, suggestCard } from '../core/brain/cards.mjs';
import { packBrains, packBrainsPlan, syncPackBrains } from '../core/brain/pack-brains.mjs';
import { knownBrains, routeQuestion } from '../core/brain/route.mjs';
import { composeTemplate } from '../core/brain/templates/compose.mjs';
import { materializeTemplate } from '../core/brain/templates/materialize.mjs';
import { addPack, removePack, updatePack } from '../core/pack-source/add.mjs';
import { scaffoldPack } from '../core/pack-source/scaffold.mjs';
import { validatePack } from '../core/pack-source/validate.mjs';
import { classifyContributes } from '../core/spec/kinds.mjs';
import { applyBrainSettings, brainRemovePlan, brainSettingsPlan, brainsView } from '../core/hub/brains.mjs';
import { brainsModel, settingsChanges, settingsForm, strataModel } from '../hub/ui/lib/model-brain.mjs';

function sandbox(t) {
  const root = mkdtempSync(join(tmpdir(), 'cairn-pack-brains-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home', '.cairn');
  mkdirSync(home, { recursive: true });
  const before = process.env.CAIRN_HOME;
  process.env.CAIRN_HOME = home;
  t.after(() => { if (before === undefined) delete process.env.CAIRN_HOME; else process.env.CAIRN_HOME = before; });
  const main = join(root, 'main');
  materializeTemplate(composeTemplate('base'), main, { owner: 'tester' });
  return { root, home, main };
}

const note = (dir, folder, name, extra = '') => {
  mkdirSync(join(dir, folder), { recursive: true });
  const id = `0190${String(Math.floor(Math.random() * 1e8)).padStart(4, '0').slice(0, 4)}-0000-7000-8000-${String(Math.floor(Math.random() * 1e12)).padStart(12, '0')}`;
  writeFileSync(join(dir, folder, `${name}.md`), `---\nid: ${id}\ntype: reference\nsummary: Gateway sign-in steps for the pack's tools, kept current with each pack release.\nowner: tester\nprivacy: green\nclassification: internal\n${extra}---\n\n# ${name}\n\nGateway sign-in procedure.\n`);
};

// A pack whose folder `brain/` is a small Cairn brain (vault_id `gateway-knowledge`).
function packWithBrain(root, id = 'gateway', { vaultId = 'gateway-knowledge' } = {}) {
  const dir = scaffoldPack({ id, dir: join(root, 'src', id), kinds: ['skills'] }).path;
  const brain = join(dir, 'brain');
  materializeTemplate(composeTemplate('base'), brain, { owner: 'pack-team' });
  const config = JSON.parse(readFileSync(join(brain, '_brain', 'config.json'), 'utf8'));
  writeFileSync(join(brain, '_brain', 'config.json'), `${JSON.stringify({ ...config, vault_id: vaultId }, null, 2)}\n`);
  writeFileSync(join(brain, '_brain', 'card.json'), `${JSON.stringify({ schema: 'cairn.brain-card/1', scope: 'How to sign in to the gateway the pack talks to.', topics: ['Gateway'], vocabulary: ['gateway', 'sign-in'] }, null, 2)}\n`);
  note(brain, 'Procedures', 'Gateway sign-in');
  const manifest = JSON.parse(readFileSync(join(dir, 'pack.json'), 'utf8'));
  writeFileSync(join(dir, 'pack.json'), `${JSON.stringify({ ...manifest, contributes: { ...manifest.contributes, brain: 'brain/' } }, null, 2)}\n`);
  return dir;
}

test('the brain kind: a pack contributes one brain folder; a folder without _brain/config.json fails the contract', (t) => {
  const { entries, findings } = classifyContributes({ brain: 'brain/' }, { layer: 'contribution' });
  assert.deepEqual(findings, []);
  assert.equal(entries[0].kind, 'brain');
  assert.ok(classifyContributes({ brain: 'brain.json' }, { layer: 'contribution' }).findings.length, 'a file is refused');
  const { root } = sandbox(t);
  const dir = packWithBrain(root);
  assert.equal(validatePack(dir).ok, true, JSON.stringify(validatePack(dir).findings));
  rmSync(join(dir, 'brain', '_brain', 'config.json'));
  const report = validatePack(dir);
  assert.equal(report.ok, false);
  assert.ok(report.findings.some(({ rule }) => rule === 'pack-brain'));
});

test('installing a pack registers its brain read-only; updating keeps it; removing the pack removes it', (t) => {
  const { root, home, main } = sandbox(t);
  const source = packWithBrain(root);
  addPack({ home, source });
  assert.equal(packBrains({ home }).length, 1);
  const plan = syncPackBrains(main, { home });
  assert.deepEqual(plan.add.map(({ id }) => id), ['pack-gateway']);
  const entry = loadBrains(main).brains.find(({ id }) => id === 'pack-gateway');
  assert.equal(entry.kind, 'pack');
  assert.equal(entry.pack, 'gateway');
  assert.equal(entry.access, 'read');
  assert.equal(entry.managed, true);
  assert.equal(entry.vaultId, 'gateway-knowledge');
  const known = knownBrains(main).find(({ id }) => id === 'pack-gateway');
  assert.equal(known.state.reachable, true);
  assert.ok(routeQuestion(main, 'gateway sign-in').selected.some(({ id }) => id === 'pack-gateway'), 'its card routes questions to it');
  assert.equal(syncPackBrains(main, { home }).changed, false, 'a second sync changes nothing');

  // The person's choice of policy survives an update of the pack.
  const registry = loadBrains(main);
  registry.brains = registry.brains.map((brain) => (brain.id === 'pack-gateway' ? { ...brain, policy: 'explicit' } : brain));
  saveBrains(registry, main);
  note(join(source, 'brain'), 'Procedures', 'Token refresh');
  updatePack({ home, id: 'gateway', source });
  syncPackBrains(main, { home });
  assert.equal(loadBrains(main).brains.find(({ id }) => id === 'pack-gateway').policy, 'explicit');

  // Not removable by hand: it leaves with its pack.
  assert.throws(() => brainRemovePlan('pack-gateway', { vault: main, activeId: null }), /comes with the pack gateway/);
  assert.throws(() => brainSettingsPlan({ id: 'pack-gateway', kind: 'team' }, { vault: main }), /keeps the kind pack/);
  assert.throws(() => brainSettingsPlan({ id: 'pack-gateway', access: 'write' }, { vault: main }), /read-only/);

  removePack({ home, id: 'gateway' });
  const after = syncPackBrains(main, { home });
  assert.deepEqual(after.remove.map(({ id }) => id), ['pack-gateway']);
  assert.equal(loadBrains(main).brains.some(({ id }) => id === 'pack-gateway'), false);
});

test('a brain the person registered themselves (same vault_id) wins over the copy a pack brings', (t) => {
  const { root, home, main } = sandbox(t);
  const source = packWithBrain(root);
  const workingCopy = join(root, 'working-copy');
  cpSync(join(source, 'brain'), workingCopy, { recursive: true });
  // Written by an agent, with a kind word Cairn does not define.
  const registry = loadBrains(main);
  registry.brains.push({ id: 'gateway-dev', kind: 'sibling', access: 'write', path: workingCopy, vaultId: 'gateway-knowledge' });
  saveBrains(registry, main);
  addPack({ home, source });
  const plan = packBrainsPlan(main, { home });
  assert.deepEqual(plan.add, []);
  assert.deepEqual(plan.shadowed, [{ pack: 'gateway', by: 'gateway-dev' }]);

  // The unknown kind is shown as such and can be changed to one Cairn knows.
  const rows = brainsModel({ data: { brains: brainsView(main, null), connected: true } }).brains;
  const row = rows.find(({ id }) => id === 'gateway-dev');
  const form = settingsForm({ ...row, editable: { card: true, registry: true } });
  assert.equal(form.unknownKind, 'sibling');
  const changes = settingsChanges(form, { ...form.values, kind: 'own' });
  assert.deepEqual(changes, { kind: 'own' });
  applyBrainSettings(brainSettingsPlan({ id: 'gateway-dev', ...changes }, { vault: main }), { vault: main });
  assert.equal(loadBrains(main).brains.find(({ id }) => id === 'gateway-dev').kind, 'own');
  assert.throws(() => brainSettingsPlan({ id: 'gateway-dev', kind: 'sibling' }, { vault: main }), /kind/);
});

test('a card without zones: the Brains screen draws its folders, and Cairn suggests zones from them', (t) => {
  const { root, main } = sandbox(t);
  const other = join(root, 'notes');
  materializeTemplate(composeTemplate('base'), other, { owner: 'tester' });
  for (const name of ['One', 'Two', 'Three']) note(other, 'Platform', name);
  for (const name of ['Four', 'Five']) note(other, 'Tickets-archive', name);
  writeFileSync(join(other, '_brain', 'card.json'), `${JSON.stringify({ schema: 'cairn.brain-card/1', scope: 'Work notes.', topics: [], vocabulary: [] }, null, 2)}\n`);
  upsertBrain({ id: 'notes', kind: 'own', access: 'write', path: other }, main);
  const row = brainsModel({ data: { brains: brainsView(main, null), connected: true } }).brains.find(({ id }) => id === 'notes');
  assert.equal(row.zones.length, 0);
  const strata = strataModel(row);
  assert.equal(strata.source, 'folders');
  assert.ok(strata.bands.some(({ label }) => label === 'Platform'));

  const { card } = suggestCard(other);
  const platform = card.zones.find(({ folder }) => folder === 'Platform');
  assert.ok(platform, JSON.stringify(card.zones));
  assert.deepEqual(platform.types, ['reference']);
  assert.equal(platform.defaults.privacy, 'green');
  assert.ok(!card.zones.some(({ folder }) => /^templates$/i.test(folder)));
  assert.equal(readCard(other).problems.length, 0);
});

test('cairn brain card --zones writes zones into a card that has none, keeping the rest', async (t) => {
  const { spawnSync } = await import('node:child_process');
  const { root, home } = sandbox(t);
  const vault = join(root, 'zoned');
  materializeTemplate(composeTemplate('base'), vault, { owner: 'tester' });
  for (const name of ['One', 'Two']) note(vault, 'Platform', name);
  writeFileSync(join(vault, '_brain', 'card.json'), `${JSON.stringify({ schema: 'cairn.brain-card/1', scope: 'Work notes kept by hand.', topics: ['Platform'], vocabulary: ['platform'], owner: 'agent' }, null, 2)}\n`);
  const run = (args) => spawnSync(process.execPath, [join(process.cwd(), 'cli', 'bin', 'cairn.mjs'), ...args], { cwd: vault, encoding: 'utf8', env: { ...process.env, CAIRN_HOME: home, CAIRN_BRAIN: vault } });
  const preview = run(['brain', 'card', '--zones']);
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /Platform/);
  assert.match(preview.stdout, /leaves out fields that are not card fields: owner/);
  const written = run(['brain', 'card', '--zones', '--write']);
  assert.equal(written.status, 0, written.stderr);
  const { card, problems } = readCard(vault);
  assert.deepEqual(problems, []);
  assert.equal(card.scope, 'Work notes kept by hand.');
  assert.ok(card.zones.some(({ folder }) => folder === 'Platform'));
  assert.notEqual(run(['brain', 'card', '--zones']).status, 0, 'a card with zones is not overwritten');
});
