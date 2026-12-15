import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { measureBudget } from '../core/check/budget.mjs';
import { lintDefinitions } from '../core/lint/definitions.mjs';
import { validatePack } from '../core/pack-source/validate.mjs';
import { PackError, packArtifacts, packSelection, readPackRecords, resolvePackSet, usePacksRoot } from '../core/packs.mjs';
import {
  MAX_PRESET_BYTES, PRESET_SCHEMA, applyPreset, brainTemplateIds, checkPreset, findPreset, listPresets, planPreset, revertPreset,
} from '../core/presets.mjs';
import { kindFor } from '../core/spec/kinds.mjs';
import { copilotAdapter } from '../adapters/copilot/index.mjs';
import { claudeCodeAdapter } from '../adapters/claude-code/index.mjs';
import { kiroAdapter } from '../adapters/kiro/index.mjs';

const cli = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));
const REAL_PACKS = fileURLToPath(new URL('../packs/', import.meta.url));
const SHIPPED = ['core:developer', 'core:life', 'core:manager', 'core:ops', 'core:product', 'core:tech-lead'];

const temporary = (t, name) => {
  const dir = mkdtempSync(join(tmpdir(), `cairn-${name}-`));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const run = (args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: { ...process.env, CAIRN_BRAIN: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
// Every save stamps the config's schema id (test/compat-contract.test.mjs); these tests compare the rest.
const readConfig = (home) => {
  const { schema, ...config } = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'));
  return config;
};
const write = (path, value) => {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`);
};
const preset = (name, extra = {}) => ({ schema: PRESET_SCHEMA, name, title: 'Fixture', for: 'Testing presets.', version: '1.0.0', ...extra });
const records = () => readPackRecords({ external: false }).map((record) => (record.skip ? record : { ...record, artifacts: packArtifacts(record) }));
const check = (value, options = {}) => checkPreset({ text: typeof value === 'string' ? value : JSON.stringify(value), stem: value.name, pack: 'core', layer: 'core', records: records(), ...options });
const errors = (findings) => findings.filter(({ severity }) => severity === 'error').map(({ message }) => message);

// A packs root with Cairn's packs plus `fixture-presets`, a contribution pack whose presets the tests write.
function fixtureRoot(t, presets = {}) {
  const root = temporary(t, 'preset-packs');
  for (const entry of readdirSync(REAL_PACKS, { withFileTypes: true })) if (entry.isDirectory()) cpSync(join(REAL_PACKS, entry.name), join(root, entry.name), { recursive: true });
  const dir = join(root, 'fixture-presets');
  write(join(dir, 'pack.json'), { schema: 'cairn.pack/2', name: 'fixture-presets', version: '1.0.0', cairn: '>=0.1 <2', contributes: { presets: 'presets/' } });
  for (const [name, value] of Object.entries(presets)) write(join(dir, 'presets', `${name}.json`), value);
  const restore = usePacksRoot(root);
  t.after(restore);
  return root;
}

// ---------------------------------------------------------------- loader

test('presets: the kind is declared and read on demand by the CLI only', () => {
  const kind = kindFor('presets');
  assert.equal(kind.schema, PRESET_SCHEMA);
  assert.equal(kind.load, 'never');
  assert.equal(kind.rendered, false);
  assert.deepEqual(brainTemplateIds().filter((id) => ['base', 'life', 'work'].includes(id)), ['base', 'life', 'work']);
});

test('presets: the core pack ships six generic presets, every one valid, qualified ids and bare names both resolve', (t) => {
  const home = temporary(t, 'preset-home');
  const presets = listPresets({ home });
  assert.deepEqual(presets.map(({ id }) => id), SHIPPED);
  for (const entry of presets) {
    assert.deepEqual(entry.findings, [], entry.id);
    assert.ok(entry.preset.packs.enable.includes('core'), `${entry.id} names the base pack`);
    assert.ok(Buffer.byteLength(readFileSync(entry.path)) <= MAX_PRESET_BYTES);
  }
  assert.equal(findPreset('manager', { home }).id, 'core:manager');
  assert.equal(findPreset('core:life', { home }).preset.brain.template, 'life');
  assert.throws(() => findPreset('no-such', { home }), (error) => error instanceof PackError && error.code === 'preset-unknown');
  assert.throws(() => findPreset('dev:developer', { home }), PackError);
  const packs = Object.fromEntries(presets.map(({ name, preset: value }) => [name, value.packs.enable]));
  assert.ok(packs.manager.includes('manager') && packs.manager.includes('creative'));
  assert.ok(packs.life.includes('life') && packs.life.includes('brain-skill'));
  assert.ok(packs['tech-lead'].includes('creative') && packs['tech-lead'].includes('dev'));
});

test('presets: a name shipped by two packs must be qualified', (t) => {
  fixtureRoot(t, { developer: preset('developer', { packs: { enable: ['core'] } }) });
  const home = temporary(t, 'preset-home');
  assert.throws(() => findPreset('developer', { home }), (error) => error.code === 'preset-ambiguous' && /core:developer, fixture-presets:developer/.test(error.message));
  assert.equal(findPreset('fixture-presets:developer', { home }).pack, 'fixture-presets');
});

// ---------------------------------------------------------------- lint preset-ref

test('preset-ref: a valid preset has no findings; plan fields Cairn does not read yet are info', () => {
  assert.deepEqual(check(preset('ok', { packs: { enable: ['core', 'creative'] }, models: 'economy', brain: { template: 'work' }, agents: { highlight: ['presenter', 'coach'] } })), []);
  const later = check(preset('later', { hub: { layoutPreset: 'focus' }, templates: {}, 'x-note': 1 }));
  assert.deepEqual(later.map(({ rule, severity }) => [rule, severity]), [['preset-ref', 'info'], ['preset-ref', 'info']]);
  assert.match(check(preset('odd', { colour: 'blue' }))[0].message, /Unknown field "colour"/);
});

test('preset-ref: shape, references, requirements, disabling, size and secrets are errors', () => {
  assert.match(errors(check({ ...preset('bad'), schema: 'cairn.preset/2' }))[0], /"schema" must be "cairn.preset\/1"/);
  assert.match(errors(checkPreset({ text: JSON.stringify(preset('one')), stem: 'two', pack: 'core', layer: 'core', records: records() }))[0], /file is two.json/);
  assert.match(errors(check(preset('v', { version: 'one' })))[0], /semantic version/);
  assert.match(errors(check({ ...preset('t'), title: '' }))[0], /"title"/);
  assert.match(errors(check(preset('off', { packs: { enable: [], disable: ['core'] } })))[0], /never disables one \(and never core/);
  assert.match(errors(check(preset('ghost', { packs: { enable: ['no-such-pack'] } })))[0], /no-such-pack, which is not installed/);
  assert.match(errors(check(preset('m', { models: 'turbo' })))[0], /built-in model preset/);
  assert.match(errors(check(preset('b', { brain: { template: 'garden' } })))[0], /brain template/);
  assert.match(errors(check(preset('h', { packs: { enable: ['core'] }, agents: { highlight: ['presenter'] } })))[0], /presenter, which no pack of this preset defines/);
  assert.match(errors(check(`{"schema": "${PRESET_SCHEMA}", "name": "big", "title": "x", "for": "${'y'.repeat(MAX_PRESET_BYTES)}", "version": "1.0.0"}`))[0], /bytes; the limit is 8192/);
  const secret = errors(check(preset('s', { 'x-token': `ghp_${'a1'.repeat(20)}` })));
  assert.ok(secret.some((message) => /GitHub token/.test(message)), secret.join(' '));
  assert.match(errors(check('{ not json'))[0], /not valid JSON/);
});

test('preset-ref: requirements must be satisfiable and a core preset cannot enable a later layer', (t) => {
  const root = fixtureRoot(t);
  write(join(root, 'needy-pack', 'pack.json'), { schema: 'cairn.pack/2', name: 'needy-pack', version: '1.0.0', cairn: '>=0.1 <2', requires: { packs: { 'absent-pack': '>=1' } }, contributes: {} });
  const found = check(preset('needy', { packs: { enable: ['needy-pack'] } }));
  assert.ok(errors(found).some((message) => /requirements cannot be met: needy-pack requires absent-pack/.test(message)), errors(found).join(' '));
  assert.ok(errors(found).some((message) => /core preset cannot enable needy-pack from the later contribution layer/.test(message)));
});

test('preset-ref: cairn lint, cairn check and cairn pack validate report a broken preset', (t) => {
  const root = fixtureRoot(t, { broken: preset('broken', { packs: { enable: ['no-such-pack', 'creative'] }, models: 'turbo' }) });
  const lint = lintDefinitions({ root }).filter(({ rule }) => rule === 'preset-ref');
  assert.deepEqual(lint.map(({ severity, file }) => [severity, file]), [['error', 'fixture-presets/presets/broken.json'], ['error', 'fixture-presets/presets/broken.json']]);
  assert.deepEqual(lintDefinitions().filter(({ rule }) => rule === 'preset-ref'), [], 'the shipped presets are clean');
  const validated = validatePack(join(root, 'fixture-presets'));
  assert.equal(validated.ok, false);
  const presetFindings = validated.findings.filter(({ rule }) => rule === 'preset-ref');
  assert.deepEqual(presetFindings.map(({ severity, file }) => [severity, file]), [['warn', 'presets/broken.json'], ['error', 'presets/broken.json']], 'a pack that is not installed here may be added later: a warning');
  const cliLint = run(['lint', '--root', root, '--json']);
  assert.equal(cliLint.status, 1);
  assert.ok(JSON.parse(cliLint.stdout).findings.some(({ rule }) => rule === 'preset-ref'));
});

// ---------------------------------------------------------------- apply and revert

test('preset apply: a dry run writes nothing and shows the packs it would add', (t) => {
  const home = temporary(t, 'preset-home');
  const plan = planPreset('manager', { home });
  assert.deepEqual(plan.packs.added, ['creative', 'manager']);
  assert.equal(plan.config.preset.id, 'core:manager');
  assert.equal(existsSync(join(home, 'config.json')), false);
  const dry = run(['preset', 'apply', 'manager', '--home', home]);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /Would apply preset core:manager 0\.1\.0/);
  assert.match(dry.stdout, /Packs to add: creative, manager/);
  assert.match(dry.stdout, /Dry run: nothing written/);
  assert.equal(existsSync(join(home, 'config.json')), false, 'a non-TTY dry run never prompts and never writes');
  const json = JSON.parse(run(['preset', 'apply', 'life', '--json', '--home', home]).stdout);
  assert.equal(json.dryRun, true);
  assert.deepEqual(json.brain, { template: 'life', command: 'cairn init --template life' });
  assert.equal(json.config, undefined);
});

test('preset apply --apply adds packs through the pack enable plan, records the change set, and revert undoes exactly it', (t) => {
  const home = temporary(t, 'preset-home');
  write(join(home, 'config.json'), { vault: '/tmp/brain-fixture', packs: ['core', 'dev'] });
  const applied = run(['preset', 'apply', 'core:manager', '--apply', '--home', home]);
  assert.equal(applied.status, 0, applied.stderr);
  const config = readConfig(home);
  assert.deepEqual(config.packs, ['brain-skill', 'core', 'creative', 'dev', 'manager']);
  assert.deepEqual(config.preset, { id: 'core:manager', version: '0.1.0', changeSet: { packs: { added: ['brain-skill', 'creative', 'manager'], wereSet: true, before: ['core', 'dev'] } } });
  assert.equal(config.vault, '/tmp/brain-fixture', 'other keys are kept');
  // `cairn config list` reads a config that holds a preset.
  assert.equal(run(['config', 'list', '--home', home]).status, 0);
  const listed = JSON.parse(run(['preset', 'list', '--json', '--home', home]).stdout);
  assert.equal(listed.applied, 'core:manager');
  assert.equal(listed.presets.find(({ id }) => id === 'core:manager').applied, true);
  // Applying the same preset again is idempotent: nothing to do, exit 0, the config is unchanged (finding 27).
  const before = readFileSync(join(home, 'config.json'), 'utf8');
  const same = run(['preset', 'apply', 'core:manager', '--apply', '--home', home]);
  assert.equal(same.status, 0, same.stderr);
  assert.match(same.stdout, /already applied: nothing to do/);
  assert.equal(JSON.parse(run(['preset', 'apply', 'core:manager', '--apply', '--json', '--home', home]).stdout).alreadyApplied, true);
  assert.equal(readFileSync(join(home, 'config.json'), 'utf8'), before);
  // Applying a second preset is refused until the first is reverted.
  const second = run(['preset', 'apply', 'life', '--apply', '--home', home]);
  assert.equal(second.status, 1);
  assert.match(second.stderr, /Preset core:manager is applied. Run `cairn preset revert` first/);
  const dry = run(['preset', 'revert', '--dry-run', '--home', home]);
  assert.match(dry.stdout, /Would revert preset core:manager/);
  assert.deepEqual(readConfig(home).preset.id, 'core:manager', 'a dry revert writes nothing');
  const reverted = run(['preset', 'revert', '--home', home]);
  assert.equal(reverted.status, 0, reverted.stderr);
  assert.deepEqual(readConfig(home), { vault: '/tmp/brain-fixture', packs: ['core', 'dev'] }, 'exactly the config before');
  const again = run(['preset', 'revert', '--home', home]);
  assert.equal(again.status, 1);
  assert.match(again.stderr, /No preset is applied/);
});

test('preset apply on a default selection keeps the defaults implicit after revert, and refuses a pack the user still needs', (t) => {
  const home = temporary(t, 'preset-home');
  applyPreset('life', { home });
  assert.deepEqual(packSelection({ home }).names, ['core', 'brain-skill', 'dev', 'life']);
  revertPreset({ home });
  assert.deepEqual(readConfig(home), {}, 'the packs list was implicit before; it is again');
  // A pack enabled later that requires one the preset added blocks the revert (nothing is written).
  applyPreset('tech-lead', { home });
  const before = readConfig(home);
  before.packs.push('cairn-deck');
  write(join(home, 'config.json'), before);
  assert.throws(() => revertPreset({ home }), (error) => error instanceof PackError && /cannot disable creative: enabled pack cairn-deck requires it/.test(error.message));
  assert.deepEqual(readConfig(home), before);
});

test('preset apply sets a model preset and revert restores the models config it replaced', (t) => {
  fixtureRoot(t, { thrifty: preset('thrifty', { packs: { enable: ['core', 'creative'] }, models: 'economy' }) });
  const home = temporary(t, 'preset-home');
  const models = { tierOverrides: { qa: 'deep' }, modelMappings: { copilot: { light: 'small-model' } }, presets: {}, activePreset: null };
  write(join(home, 'config.json'), { models });
  const plan = applyPreset('thrifty', { home });
  assert.deepEqual(plan.models, { from: null, to: 'economy' });
  const config = readConfig(home);
  assert.equal(config.models.activePreset, 'economy');
  assert.equal(config.models.tierOverrides.qa, 'light');
  assert.deepEqual(config.models.modelMappings, models.modelMappings, 'tool mappings are kept');
  assert.deepEqual(config.preset.changeSet.models, { wereSet: true, before: models, after: 'economy' });
  const result = revertPreset({ home });
  assert.deepEqual(result.models, { from: 'economy', to: null });
  assert.deepEqual(readConfig(home), { models });
  // A model preset the user changed since is left alone.
  applyPreset('thrifty', { home });
  const changed = readConfig(home);
  changed.models.activePreset = 'max-quality';
  write(join(home, 'config.json'), changed);
  const kept = revertPreset({ home });
  assert.equal(kept.models, null);
  assert.match(kept.notes.join(' '), /model preset was changed/);
  assert.equal(readConfig(home).models.activePreset, 'max-quality');
});

test('preset apply refuses an invalid preset and writes nothing', (t) => {
  fixtureRoot(t, { broken: preset('broken', { packs: { enable: ['no-such-pack'] } }) });
  const home = temporary(t, 'preset-home');
  assert.throws(() => applyPreset('broken', { home }), (error) => error.code === 'preset-invalid' && /no-such-pack/.test(error.message));
  assert.equal(existsSync(join(home, 'config.json')), false);
});

test('preset CLI: list and show, text and --json, honour --home, reject unknown options', (t) => {
  const home = temporary(t, 'preset-home');
  const list = run(['preset', 'list', '--home', home]);
  assert.equal(list.status, 0, list.stderr);
  for (const id of SHIPPED) assert.match(list.stdout, new RegExp(id));
  const json = JSON.parse(run(['preset', 'list', '--json', '--home', home]).stdout);
  assert.deepEqual(json.presets.map(({ id }) => id), SHIPPED);
  assert.ok(json.presets.every(({ valid, applied }) => valid && !applied));
  const show = run(['preset', 'show', 'life', '--home', home]);
  assert.match(show.stdout, /core:life 0\.1\.0/);
  assert.match(show.stdout, /Brain template: life/);
  const shown = JSON.parse(run(['preset', 'show', 'core:developer', '--json', '--home', home]).stdout);
  assert.equal(shown.pack, 'core');
  assert.deepEqual(shown.preset.packs.enable, ['core', 'dev', 'brain-skill']);
  assert.equal(run(['preset', 'show', '--home', home]).status, 1);
  assert.equal(run(['preset', 'list', '--apply', '--home', home]).status, 1);
  assert.equal(run(['preset', 'frobnicate']).status, 1);
  assert.match(run(['help']).stdout, /cairn preset apply <id> \[--apply\]/);
});

// ---------------------------------------------------------------- matrix

test('preset matrix: every shipped preset applied on a fresh home passes cairn check --strict', (t) => {
  for (const id of SHIPPED) {
    const home = temporary(t, `preset-matrix-${id.split(':')[1]}`);
    const applied = run(['preset', 'apply', id, '--apply', '--home', home]);
    assert.equal(applied.status, 0, `${id}: ${applied.stderr}`);
    const checked = run(['check', '--strict', '--json', '--home', home]);
    const result = JSON.parse(checked.stdout);
    assert.equal(checked.status, 0, `${id}: ${result.findings.filter(({ severity }) => severity !== 'info').map(({ rule, message }) => `${rule}: ${message}`).join('; ')}`);
    for (const name of readConfig(home).preset.changeSet.packs.added) assert.ok(result.packs.includes(name), `${id} renders ${name}`);
    for (const harness of result.budget.harnesses) {
      assert.equal(harness.alwaysLoaded.status, 'ok', `${id} ${harness.harness}`);
      assert.ok(harness.packAdditions.every(({ status }) => status === 'ok'), `${id} ${harness.harness}`);
    }
  }
});

// ---------------------------------------------------------------- the manager and life packs

const packInfo = (id) => readPackRecords({ external: false }).find((record) => record.id === id);
const skillText = (id, name) => readFileSync(join(REAL_PACKS, id, 'skills', name, 'SKILL.md'), 'utf8');
const words = (text) => text.replace(/^---[\s\S]*?---/, '').split(/\s+/).filter(Boolean).length;

test('manager pack: opt-in core pack of skills only (no agent), with one MANAGE coordinator mode', async (t) => {
  const record = packInfo('manager');
  assert.equal(record.layer, 'core');
  assert.equal(record.manifest.defaultEnabled, false);
  assert.deepEqual(record.requires, { core: '>=0.1 <1' });
  const resolved = resolvePackSet(['core', 'manager']);
  assert.deepEqual(resolved.loaded, ['core', 'manager']);
  assert.deepEqual(resolved.agents.filter(({ pack }) => pack === 'manager'), [], 'skills only: no agent needs isolation, another tier or restricted tools');
  assert.deepEqual(resolved.skills.filter(({ pack }) => pack === 'manager').map(({ name }) => name), ['decision-memo', 'meeting-notes', 'one-on-one', 'status-report']);
  assert.deepEqual(resolved.modes.filter(({ pack }) => pack === 'manager').map(({ name }) => name), ['MANAGE']);
  for (const name of ['decision-memo', 'meeting-notes', 'one-on-one', 'status-report']) {
    const text = skillText('manager', name);
    assert.match(text, new RegExp(`^---\\nname: ${name}\\ndescription: .+ Use (when|before|right after) `), name);
    assert.ok(words(text) < 1500, `${name} is ${words(text)} words`);
  }
  assert.match(skillText('manager', 'status-report'), /## Wins[\s\S]*## Risks[\s\S]*## Asks/);
  assert.match(skillText('manager', 'meeting-notes'), /owner <name>, due <date>/);
  const home = temporary(t, 'manager-budget');
  const budget = await measureBudget({ home, packs: ['core', 'dev', 'brain-skill', 'creative', 'manager'], adapters: [copilotAdapter, kiroAdapter, claudeCodeAdapter] });
  for (const harness of budget.harnesses) {
    const addition = harness.packAdditions.find(({ pack }) => pack === 'manager');
    assert.ok(addition.words > 0 && addition.words <= 40, `${harness.harness}: the mode adds ${addition.words} words`);
    assert.equal(harness.alwaysLoaded.status, 'ok');
  }
});

test('life pack: opt-in core pack of skills only, needs the brain skill, keeps the life template restricted zones', () => {
  const record = packInfo('life');
  assert.equal(record.layer, 'core');
  assert.equal(record.manifest.defaultEnabled, false);
  assert.deepEqual(record.requires, { core: '>=0.1 <1', 'brain-skill': '>=0.1 <1' });
  assert.deepEqual(resolvePackSet(['core', 'life']).loaded, ['core'], 'without the brain skill the life pack does not load');
  const resolved = resolvePackSet(['core', 'brain-skill', 'life']);
  assert.ok(resolved.loaded.includes('life'));
  assert.deepEqual(resolved.agents.filter(({ pack }) => pack === 'life'), []);
  assert.deepEqual(resolved.modes.filter(({ pack }) => pack === 'life'), [], 'no always-loaded words');
  const names = ['life-capture', 'life-deadlines', 'life-review'];
  assert.deepEqual(resolved.skills.filter(({ pack }) => pack === 'life').map(({ name }) => name), names);
  for (const name of names) {
    const text = skillText('life', name);
    assert.ok(words(text) < 1500, `${name} is ${words(text)} words`);
    assert.match(text, /life` template/, `${name} names the life brain template`);
  }
  const capture = skillText('life', 'life-capture');
  for (const zone of ['Admin', 'Health', 'Finances', 'Housing', 'Vehicles', 'Family', 'Projects', 'Career', 'Leisure']) assert.match(capture, new RegExp(`\`${zone}/\``), zone);
  assert.match(capture, /cairn brain new --zone <Zone>/);
  assert.match(capture, /Never pass a lower `--privacy` or `--classification` than the zone's\s+default/);
  assert.match(capture, /Never write a password/);
  for (const name of names) assert.match(skillText('life', name), /`Health\/`, `Finances\/`,? (and |or )?`Family\/`/, `${name} keeps the restricted zones in the brain`);
});
