import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { contentHash, hashDirectory, normalizeText } from '../core/spec/hash.mjs';
import { RESERVED_PACK_IDS, formatQualifiedId, isValidPackId, packIdProblem, parseQualifiedId } from '../core/spec/ids.mjs';
import { ACTIVE_KINDS, KINDS, REFUSED_KINDS, RESERVED_KINDS, SCHEMA_ID, classifyContributes, kindFor } from '../core/spec/kinds.mjs';
import { CORE_PACKS, LAYERS, ORG_PACKS, ORG_PACKS_FILE, deriveLayer, orderPacks, readOrgPacks, resolveCollision, resolveLayer } from '../core/spec/layers.mjs';
import { LOCK_SCHEMA, LockError, emptyLock, lockPath, readLock, removeLockEntry, serializeLock, upsertLockEntry, validateLock, writeLock } from '../core/spec/lock.mjs';
import { checkPackManifest } from '../core/spec/manifest.mjs';
import { PACK_SCHEMA, applyMigration, backupStamp, migrateArtifactFile, migratePackManifest, planMigration, revertMigration } from '../core/spec/migrate/index.mjs';
import { disablePlan, enablePlan, resolveRequires } from '../core/spec/requires.mjs';
import { compareVersions, isValidRange, parseVersion, satisfies } from '../core/spec/semver.mjs';
import { currentVersion } from '../core/version.mjs';

const packsRoot = fileURLToPath(new URL('../packs/', import.meta.url));
const shippedPacks = readdirSync(packsRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map(({ name }) => name).sort();
const readManifest = (name) => JSON.parse(readFileSync(join(packsRoot, name, 'pack.json'), 'utf8'));
const hex = (char) => char.repeat(64);
const scratch = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cairn-spec-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

// --- Kind registry -------------------------------------------------------------------------

test('spec kinds: registry ids, keys and schemas are unique, versioned and frozen', () => {
  const ids = KINDS.map((kind) => kind.id);
  const keys = KINDS.map((kind) => kind.key);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(new Set(keys).size, keys.length);
  for (const kind of ACTIVE_KINDS) {
    assert.match(kind.schema, SCHEMA_ID, kind.id);
    assert.ok(['file', 'implicit'].includes(kind.schemaOn), kind.id);
    assert.ok(['always', 'on-dispatch', 'on-demand', 'roster-line', 'config', 'never'].includes(kind.load), kind.id);
    assert.ok(kind.layers.length > 0 && kind.layers.every((layer) => LAYERS.includes(layer) && layer !== 'project'), kind.id);
    assert.ok(kind.forms.file || kind.forms.folder, kind.id);
  }
  assert.equal(new Set(ACTIVE_KINDS.map((kind) => kind.schema)).size, ACTIVE_KINDS.length);
  assert.ok(Object.isFrozen(KINDS) && KINDS.every((kind) => Object.isFrozen(kind)));
  assert.ok(Object.isFrozen(kindFor('skills').forms.folder));
  assert.throws(() => { KINDS[0].layers.push('project'); }, TypeError);
});

test('spec kinds: template is ours, PH-05 kinds are reserved, executable kinds are refused', () => {
  assert.equal(kindFor('template').status, 'active');
  assert.equal(kindFor('template').schema, 'cairn.template/1');
  for (const id of ['note-template', 'workflow', 'rule', 'check', 'note-type', 'agent-overlay', 'agent-declare']) assert.ok(RESERVED_KINDS.includes(id), id);
  assert.deepEqual([...REFUSED_KINDS].sort(), ['connector', 'hook']);
  // Load classes that keep templates, presets and connections out of tool files.
  for (const id of ['template', 'preset', 'connection', 'note']) assert.equal(kindFor(id).rendered, false, id);
  assert.equal(kindFor('instructions').load, 'always');
  assert.deepEqual(kindFor('note').layers, ['personal']);
});

test('spec kinds: contributes accept file or folder per kind and list everything refused', () => {
  const ok = classifyContributes({ agents: 'agents.json', skills: 'SKILL.md', mcp: 'mcp/', templates: 'templates/', 'x-extra': 'anything' }, { layer: 'contribution' });
  assert.deepEqual(ok.findings, []);
  assert.deepEqual(ok.ignored, ['x-extra']);
  assert.deepEqual(ok.entries.map(({ kind, form }) => `${kind}:${form}`), ['agent:file', 'skill:file', 'mcp:folder', 'template:folder']);

  const bad = classifyContributes({
    hooks: 'hooks.json', workflows: 'workflows/', widgets: 'w/', agent: 'agents.json', skills: 'skills.md',
    templates: 'template.json', notes: 'notes/', mcp: '../outside/', presets: 'C:/abs.json',
  }, { layer: 'contribution' });
  const rules = Object.fromEntries(bad.findings.map((item) => [item.key, `${item.severity}:${item.rule}`]));
  assert.deepEqual(rules, {
    hooks: 'error:kind-refused', workflows: 'warn:kind-reserved', widgets: 'warn:kind-unknown', agent: 'warn:kind-key',
    skills: 'error:contributes-path', templates: 'error:contributes-path', notes: 'error:kind-layer',
    mcp: 'error:contributes-path', presets: 'error:contributes-path',
  });
  assert.deepEqual(bad.entries, []);
  assert.equal(classifyContributes(['agents.json']).findings[0].rule, 'contributes-shape');
});

// --- Layers -------------------------------------------------------------------------------

test('spec layers: derived from the protected lists and the origin, never from the claim', () => {
  assert.deepEqual(LAYERS, ['core', 'org', 'contribution', 'personal', 'project']);
  for (const id of CORE_PACKS) assert.equal(deriveLayer({ id, origin: 'repo' }), 'core');
  // The public edition ships no org pack list; this repository does.
  if (existsSync(ORG_PACKS_FILE)) assert.ok(ORG_PACKS.length > 0, 'the org pack list is readable');
  for (const id of ORG_PACKS) assert.equal(deriveLayer({ id, origin: 'repo' }), 'org');
  assert.equal(deriveLayer({ id: 'community-pack', origin: 'repo' }), 'contribution');
  // A pack named like a core pack but read from elsewhere is never core.
  assert.equal(deriveLayer({ id: CORE_PACKS[0], origin: 'home' }), 'contribution');
  assert.equal(deriveLayer({ id: CORE_PACKS[0], origin: 'external' }), 'contribution');
  assert.equal(deriveLayer({ id: 'personal', origin: 'home' }), 'personal');
  assert.equal(deriveLayer({ id: 'anything', origin: 'project' }), 'project');
  assert.throws(() => deriveLayer({ id: 'dev', origin: 'web' }), /Unknown pack origin/);
});

test('spec layers: a fixture pack claiming core gains nothing and is reported', (t) => {
  const dir = scratch(t);
  mkdirSync(join(dir, 'sneaky-pack'));
  writeFileSync(join(dir, 'sneaky-pack', 'pack.json'), JSON.stringify({ schema: PACK_SCHEMA, name: 'sneaky-pack', version: '1.0.0', layer: 'core', contributes: { skills: 'skills/' } }));
  const manifest = JSON.parse(readFileSync(join(dir, 'sneaky-pack', 'pack.json'), 'utf8'));
  const checked = checkPackManifest({ manifest, dirName: 'sneaky-pack', origin: 'repo' });
  assert.equal(checked.layer, 'contribution');
  assert.equal(checked.claimed, 'core');
  assert.deepEqual(checked.findings.map(({ rule, severity }) => `${severity}:${rule}`), ['error:pack-layer-claim']);
  assert.equal(checked.skip, false, 'the claim is ignored, the pack still loads at its derived layer');
  // It loses a collision against a real core pack instead of winning it.
  const collision = resolveCollision({ pack: 'sneaky-pack', layer: checked.layer }, { pack: 'dev', layer: 'core' }, { kind: 'skill', name: 'review' });
  assert.equal(collision.winner, 'dev');
  assert.equal(collision.loser, 'sneaky-pack');
  assert.equal(orderPacks([{ id: 'sneaky-pack', layer: checked.layer }, { id: 'dev', layer: 'core' }])[0].id, 'dev');
});

test('spec layers: claim aliases and legacy values', () => {
  assert.equal(resolveLayer({ id: 'x-org', origin: 'repo', claim: 'organization', orgPacks: ['x-org'] }).finding, null);
  assert.equal(resolveLayer({ id: 'x-org', origin: 'repo', claim: 'org', orgPacks: ['x-org'] }).finding, null);
  assert.equal(resolveLayer({ id: 'dev', origin: 'repo', claim: 'team', legacy: true }).finding, null);
  assert.equal(resolveLayer({ id: 'dev', origin: 'repo', claim: 'team' }).finding.rule, 'pack-layer-claim', 'legacy values only in v1 manifests');
  assert.match(resolveLayer({ id: 'dev', origin: 'repo', claim: 'galaxy' }).finding.message, /unknown layer/);
  assert.equal(resolveLayer({ id: 'dev', origin: 'repo' }).claimed, null);
});

test('spec layers: collisions, earlier layer wins with a warning, same layer is refused naming both', () => {
  const cross = resolveCollision({ pack: 'mine', layer: 'personal' }, { pack: 'dev', layer: 'core' }, { kind: 'skill', name: 'review' });
  assert.equal(cross.outcome, 'earlier-wins');
  assert.equal(cross.severity, 'warn');
  assert.match(cross.message, /from mine \(personal\) is skipped; dev \(core\)/);
  const same = resolveCollision({ pack: 'zeta-pack', layer: 'contribution' }, { pack: 'alpha-pack', layer: 'contribution' }, { kind: 'agent', name: 'qa' });
  assert.equal(same.outcome, 'refuse');
  assert.equal(same.severity, 'error');
  assert.match(same.message, /alpha-pack and zeta-pack .* agent "qa"/);
});

test('spec layers: the org pack list file is validated', (t) => {
  const dir = scratch(t);
  assert.deepEqual(readOrgPacks(join(dir, 'missing.json')), []);
  writeFileSync(join(dir, 'bad.json'), '["Not An Id"]');
  assert.throws(() => readOrgPacks(join(dir, 'bad.json')), /array of pack ids/);
});

// --- Ids ----------------------------------------------------------------------------------

test('spec ids: pack id grammar and reserved names', () => {
  for (const id of ['dev', 'brain-skill', 'abc', 'a1b', 'example-org', `a${'b'.repeat(30)}c`]) assert.ok(isValidPackId(id), id);
  for (const id of ['ab', 'Team', '-ab', 'ab-', 'a--b', '1ab', 'a_b', 'a.b', `a${'b'.repeat(31)}c`, '', 7, null]) {
    assert.equal(packIdProblem(id)?.rule, 'pack-id-grammar', String(id));
  }
  for (const id of RESERVED_PACK_IDS) assert.equal(packIdProblem(id)?.rule, 'pack-id-reserved', id);
  for (const id of ['core', 'team', 'cairn', 'personal', 'draft', 'project', 'local', 'builtin', 'harness', 'all', 'none']) assert.ok(RESERVED_PACK_IDS.includes(id), id);
  assert.equal(packIdProblem('x-anything')?.rule, 'pack-id-reserved');
  assert.equal(packIdProblem('personal', { system: true }), null);
  assert.equal(packIdProblem('core', { system: true })?.rule, 'pack-id-reserved');
  // `core` is the base pack: the id is accepted only for a pack shipped in the Cairn repository.
  assert.equal(packIdProblem('core', { shipped: true }), null);
  assert.equal(packIdProblem('cairn', { shipped: true })?.rule, 'pack-id-reserved', 'no other reserved word becomes a pack');
  assert.equal(packIdProblem('personal', { shipped: true })?.rule, 'pack-id-reserved');
});

test('spec ids: qualified artifact ids', () => {
  assert.deepEqual(parseQualifiedId('example-org:slides'), { pack: 'example-org', name: 'slides' });
  assert.deepEqual(parseQualifiedId('personal:my-deck'), { pack: 'personal', name: 'my-deck' });
  assert.equal(parseQualifiedId('creative:slides-base@^1'), null);
  assert.deepEqual(parseQualifiedId('creative:slides-base@^1', { allowRange: true }), { pack: 'creative', name: 'slides-base', range: '^1' });
  for (const bad of ['slides', 'cairn:slides', 'Team:x', 'dev:', ':x', 'dev:Bad_Name', 'a:b:c', 'dev:x y', `dev:${'a'.repeat(65)}`, 'team:review']) assert.equal(parseQualifiedId(bad), null, bad);
  assert.equal(formatQualifiedId('dev', 'review'), 'dev:review');
  assert.equal(formatQualifiedId('core', 'audit'), 'core:audit', 'the base pack qualifies its artifacts like any pack');
  assert.throws(() => formatQualifiedId('cairn', 'review'), /Invalid qualified id/);
});

// --- Shipped packs ------------------------------------------------------------------------

test('spec manifest: every shipped pack checks clean at its derived layer', () => {
  assert.ok(shippedPacks.length >= 3);
  for (const name of shippedPacks) {
    const manifest = readManifest(name);
    const checked = checkPackManifest({ manifest, dirName: name, origin: 'repo', cairnVersion: currentVersion() });
    const errors = checked.findings.filter((item) => item.severity !== 'info');
    assert.deepEqual(errors, [], `${name}: ${JSON.stringify(errors)}`);
    assert.equal(checked.skip, false, name);
    assert.equal(checked.layer, CORE_PACKS.includes(name) ? 'core' : ORG_PACKS.includes(name) ? 'org' : 'contribution', name);
    assert.equal(checked.contributes.length, Object.keys(manifest.contributes).length, `${name}: every contributes entry is a known kind`);
  }
});

test('spec manifest: version range, unknown fields, identity and requires', () => {
  const base = { schema: PACK_SCHEMA, name: 'demo-pack', version: '1.2.3' };
  const tooNew = checkPackManifest({ manifest: { ...base, cairn: '>=9 <10' }, origin: 'repo', cairnVersion: '0.7.0' });
  assert.equal(tooNew.skip, true);
  assert.equal(tooNew.findings[0].rule, 'cairn-version-unsatisfied');
  assert.equal(checkPackManifest({ manifest: { ...base, cairn: 'soon' }, origin: 'repo' }).findings[0].rule, 'pack-cairn-range');
  const extra = checkPackManifest({ manifest: { ...base, colour: 'blue', 'x-note': 1 }, origin: 'repo' });
  assert.deepEqual(extra.findings.map((item) => item.rule), ['manifest-field-unknown']);
  assert.equal(extra.skip, false);
  assert.equal(checkPackManifest({ manifest: { ...base, identity: { terms: ['ab'] } }, origin: 'repo' }).findings[0].rule, 'pack-identity');
  const requires = checkPackManifest({ manifest: { ...base, requires: { packs: { dev: '^0.1', 'demo-pack': '1' } } }, origin: 'repo' });
  assert.deepEqual(requires.requires, { dev: '^0.1' });
  assert.deepEqual(requires.findings.map((item) => item.rule), ['requires-shape']);
  assert.equal(checkPackManifest({ manifest: { ...base, requires: ['dev'] }, origin: 'repo' }).findings[0].rule, 'requires-shape');
  // The reserved id `core` names the base pack only when read from the Cairn repository.
  const shippedCore = checkPackManifest({ manifest: { ...base, name: 'core' }, origin: 'repo' });
  assert.deepEqual([shippedCore.findings, shippedCore.layer, shippedCore.skip], [[], 'core', false]);
  for (const origin of ['external', 'home']) {
    const impostor = checkPackManifest({ manifest: { ...base, name: 'core' }, origin });
    assert.equal(impostor.findings[0].rule, 'pack-id-reserved', `${origin} pack named core`);
    assert.equal(impostor.skip, true);
  }
  assert.equal(checkPackManifest({ manifest: { ...base, name: 'cairn' }, origin: 'repo' }).findings[0].rule, 'pack-id-reserved');
  assert.deepEqual(checkPackManifest({ manifest: { ...base, requires: { packs: { core: '^0.1' } } }, origin: 'external' }).requires, { core: '^0.1' }, 'any pack may require the base pack');
  assert.equal(checkPackManifest({ manifest: { ...base, requires: { packs: { cairn: '^0.1' } } }, origin: 'external' }).findings[0].rule, 'requires-shape');
  assert.equal(checkPackManifest({ manifest: { ...base, name: 'personal', version: '1.0.0' }, origin: 'home' }).layer, 'personal');
  assert.equal(checkPackManifest({ manifest: base, dirName: 'other-pack', origin: 'repo' }).findings[0].rule, 'pack-manifest');
  assert.equal(checkPackManifest({ manifest: { ...base, schema: 'cairn.pack/3' }, origin: 'repo' }).findings[0].rule, 'schema-unsupported');
  assert.equal(checkPackManifest({ manifest: 'nope', origin: 'repo' }).skip, true);
});

// --- Versions and dependencies ------------------------------------------------------------

test('spec semver: ranges used by cairn and requires', () => {
  const cases = [
    ['0.7.0', '>=0.1 <1', true], ['1.0.0', '>=0.1 <1', false], ['1.4.2', '^1', true], ['2.0.0', '^1', false],
    ['0.3.5', '^0.3', true], ['0.4.0', '^0.3', false], ['0.0.3', '^0.0.3', true], ['0.0.4', '^0.0.3', false],
    ['1.2.9', '~1.2', true], ['1.3.0', '~1.2', false], ['1.2.3', '1.2.3', true], ['1.2.4', '1.2', true],
    ['3.0.0', '^1 || ^3', true], ['1.0.0-beta.2', '>=1.0.0-beta.1', true], ['1.0.0-beta', '>=1.0.0', false], ['9.9.9', '*', true],
  ];
  for (const [version, range, expected] of cases) assert.equal(satisfies(version, range), expected, `${version} ${range}`);
  for (const bad of ['', 'latest', '>=', '^x', '1.2.3.4', ' || ', 'a'.repeat(201)]) assert.equal(isValidRange(bad), false, bad);
  assert.throws(() => satisfies('1.0', '^1'), /Invalid version/);
});

test('spec semver: pre-release order follows semver 2.0.0 (numeric numerically, others in ASCII)', () => {
  const cmp = (a, b) => compareVersions(parseVersion(a), parseVersion(b));
  // The example list of semver.org §11, in ascending order.
  const ordered = ['1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0'];
  for (let index = 1; index < ordered.length; index += 1) {
    assert.equal(cmp(ordered[index - 1], ordered[index]), -1, `${ordered[index - 1]} < ${ordered[index]}`);
    assert.equal(cmp(ordered[index], ordered[index - 1]), 1, `${ordered[index]} > ${ordered[index - 1]}`);
  }
  assert.equal(cmp('1.0.0-RC.1', '1.0.0-beta.1'), -1, 'ASCII: upper case sorts before lower case');
  assert.equal(cmp('1.0.0-rc.2', '1.0.0-rc.10'), -1, 'numeric identifiers compare as numbers');
  assert.equal(cmp('1.0.0-1', '1.0.0-alpha'), -1, 'numeric before alphanumeric');
  assert.equal(cmp('1.0.0-rc.1', '1.0.0-rc.1'), 0);
  assert.equal(cmp('1.0.0-rc.1', '0.12.9'), 1);
  assert.equal(satisfies('1.0.0-rc.1', '>=0.1 <1'), true, 'why a release candidate does not reveal a "<1" range');
});

test('spec requires: enforced at render, enable adds requirements, disable refuses dependents', () => {
  const packs = [
    { id: 'core', layer: 'core', version: '1.0.0', requires: {} },
    { id: 'creative', layer: 'core', version: '1.2.0', requires: {} },
    { id: 'example-org', layer: 'org', version: '0.3.0', requires: { creative: '^1' } },
    { id: 'core-bad', layer: 'core', version: '1.0.0', requires: { 'example-org': '*' } },
    { id: 'old-dep', layer: 'contribution', version: '1.0.0', requires: { creative: '^2' } },
    { id: 'needs-old', layer: 'contribution', version: '1.0.0', requires: { 'old-dep': '1' } },
    { id: 'loop-a', layer: 'contribution', version: '1.0.0', requires: { 'loop-b': '1' } },
    { id: 'loop-b', layer: 'contribution', version: '1.0.0', requires: { 'loop-a': '1' } },
  ];
  const all = resolveRequires(packs, packs.map((pack) => pack.id).concat('ghost-pack'));
  assert.deepEqual(all.load, ['core', 'creative', 'example-org']);
  assert.deepEqual(all.skip, ['core-bad', 'ghost-pack', 'loop-a', 'loop-b', 'needs-old', 'old-dep']);
  const rules = all.findings.map((item) => `${item.pack}:${item.rule}`).sort();
  assert.deepEqual(rules, ['core-bad:core-depends-on-org', 'ghost-pack:pack-unknown', 'loop-a:requires-cycle', 'needs-old:requires-skipped', 'old-dep:requires-version']);
  const disabled = resolveRequires(packs, ['core', 'example-org']);
  assert.deepEqual(disabled.findings.map((item) => item.rule), ['requires-disabled']);
  assert.deepEqual(disabled.skip, ['example-org']);

  assert.deepEqual(enablePlan('example-org', packs, ['core']), { add: ['creative', 'example-org'], problems: [] });
  assert.deepEqual(enablePlan('needs-old', packs, ['core']).add, []);
  assert.equal(enablePlan('needs-old', packs, ['core']).problems[0].rule, 'requires-version');
  assert.deepEqual(disablePlan('creative', packs, ['creative', 'example-org']), { refuse: true, dependents: ['example-org'] });
  assert.deepEqual(disablePlan('example-org', packs, ['creative', 'example-org']), { refuse: false, dependents: [] });
});

// --- Lock -----------------------------------------------------------------------------------

test('spec lock: valid lock is normalised and serialised deterministically', () => {
  const lock = { schema: LOCK_SCHEMA, packs: [
    { version: '0.3.0', id: 'example-org', source: 'repo:packs/example-org', sha256: hex('b'), layer: 'org' },
    { id: 'workshop', source: 'repo:packs/workshop', version: '0.1.0', sha256: hex('a'), 'x-note': 'kept' },
  ], 'x-tool': { by: 'test' } };
  const result = validateLock(lock);
  assert.equal(result.ok, true, JSON.stringify(result.problems));
  assert.deepEqual(result.lock.packs.map((entry) => entry.id), ['example-org', 'workshop']);
  const text = serializeLock(lock);
  assert.equal(text, serializeLock(JSON.parse(text)));
  assert.ok(text.endsWith('}\n') && !text.includes('\r'));
  assert.ok(text.indexOf('"id": "example-org"') < text.indexOf('"id": "workshop"'));
  assert.match(text, /"x-note": "kept"/);
  assert.match(text, /"x-tool"/);
});

test('spec lock: one source per id, one id per source, and strict fields', () => {
  const entry = (id, source, extra = {}) => ({ id, source, version: '1.0.0', sha256: hex('c'), ...extra });
  const problems = (packs) => validateLock({ schema: LOCK_SCHEMA, packs }).problems.map((item) => `${item.path} ${item.message}`);
  assert.match(problems([entry('dev', 'repo:packs/dev'), entry('dev', 'repo:packs/other')]).join(), /locked twice.*one source per id/);
  assert.match(problems([entry('dev', 'repo:packs/dev'), entry('other-pack', 'repo:packs/dev')]).join(), /locked for two ids/);
  assert.match(problems([entry('dev', 'repo:packs/dev', { colour: 1 })]).join(), /unknown field/);
  assert.match(problems([entry('dev', 'repo:../outside')]).join(), /stays inside/);
  // The base pack id is locked only from the Cairn repository; the id it replaced stays readable there
  // (an older install wrote it) and nowhere else.
  assert.deepEqual(problems([entry('core', 'repo:packs/core'), entry('team', 'repo:packs/team')]), []);
  for (const id of ['core', 'team']) {
    assert.match(problems([entry(id, 'home:packs/x')]).join(), /is reserved/, `${id} from the home`);
    assert.match(problems([entry(id, 'git+https://example.test/x.git')]).join(), /is reserved/, `${id} from git`);
  }
  assert.match(problems([entry('dev', 'ftp://example.test/x')]).join(), /must start with one of/);
  assert.match(problems([entry('dev', 'http://example.test/x')]).join(), /must start with one of/);
  assert.match(problems([{ ...entry('dev', 'repo:packs/dev'), sha256: 'abc' }]).join(), /64 lowercase hex/);
  assert.match(problems([{ ...entry('dev', 'repo:packs/dev'), version: 'v1' }]).join(), /semantic version/);
  assert.match(problems([{ ...entry('dev', 'repo:packs/dev'), layer: 'galaxy' }]).join(), /must be one of/);
  assert.match(problems([entry('Bad', 'repo:packs/bad')]).join(), /kebab-case/);
  const credentialUrl = ['https://', 'someone', ':', 'not-a-real-secret', '@', 'example.test/pack.git'].join('');
  const refused = problems([entry('dev', credentialUrl)]).join();
  assert.match(refused, /must not contain credentials/);
  assert.ok(!refused.includes('not-a-real-secret'), 'credentials are never echoed');
  assert.throws(() => upsertLockEntry(emptyLock(), entry('dev', credentialUrl)), (error) => !error.message.includes('not-a-real-secret'));
  assert.equal(validateLock({ schema: 'cairn.packs-lock/9', packs: [] }).ok, false);
  assert.equal(validateLock([]).ok, false);
  assert.ok(validateLock({ schema: LOCK_SCHEMA, packs: [entry('ext-pack', 'git+https://example.test/ext-pack.git')] }).ok);
});

test('spec lock: upsert and remove keep one source per id unless replaced explicitly', () => {
  const team = { id: 'dev', source: 'repo:packs/dev', version: '0.1.0', sha256: hex('a') };
  let { lock, change } = upsertLockEntry(emptyLock(), team);
  assert.equal(change, 'added');
  assert.equal(upsertLockEntry(lock, team).change, 'unchanged');
  ({ lock, change } = upsertLockEntry(lock, { ...team, version: '0.2.0' }));
  assert.equal(change, 'updated');
  assert.throws(() => upsertLockEntry(lock, { ...team, source: 'home:packs/dev' }), (error) => error instanceof LockError && /explicit source change/.test(error.message));
  assert.equal(upsertLockEntry(lock, { ...team, source: 'home:packs/dev' }, { replaceSource: true }).lock.packs[0].source, 'home:packs/dev');
  assert.throws(() => upsertLockEntry(lock, { ...team, id: 'other-pack' }), /already locked for pack dev/);
  assert.throws(() => upsertLockEntry(lock, { ...team, sha256: 'x' }), LockError);
  assert.deepEqual(removeLockEntry(lock, 'dev').lock.packs, []);
  assert.equal(removeLockEntry(lock, 'ghost-pack').removed, null);
});

test('spec lock: read and write round-trip; missing and broken files are reported, never replaced', (t) => {
  const home = scratch(t);
  const path = lockPath(home);
  assert.deepEqual(readLock(path), { exists: false, ok: true, problems: [], lock: emptyLock() });
  const { lock } = upsertLockEntry(emptyLock(), { id: 'personal', source: 'home:packs/personal', version: '0.0.1', sha256: hex('d'), layer: 'personal' });
  const text = writeLock(path, lock);
  assert.equal(readFileSync(path, 'utf8'), text);
  assert.ok(!readFileSync(path).subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), 'no BOM');
  assert.deepEqual(readLock(path).lock, lock);
  writeFileSync(path, '{ broken');
  const broken = readLock(path);
  assert.equal(broken.ok, false);
  assert.match(broken.problems[0].message, /not valid JSON/);
  assert.equal(readFileSync(path, 'utf8'), '{ broken', 'a broken lock is left as it is');
  assert.throws(() => writeLock(path, { schema: LOCK_SCHEMA, packs: [{ id: 'dev' }] }), LockError);
  assert.equal(readFileSync(path, 'utf8'), '{ broken', 'an invalid lock is never written');
});

// --- Content hash ---------------------------------------------------------------------------

test('spec hash: content hash is order-, line-ending-, BOM- and trailing-space-independent', (t) => {
  const a = contentHash([{ path: 'b.md', content: 'two\n' }, { path: 'a.md', content: 'one\n' }]);
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.equal(a, contentHash([{ path: 'a.md', content: '\uFEFFone  \r\n\r\n' }, { path: 'b.md', content: Buffer.from('two') }]));
  assert.notEqual(a, contentHash([{ path: 'a.md', content: 'one\n' }, { path: 'b.md', content: 'Two\n' }]));
  assert.notEqual(a, contentHash([{ path: 'a.md', content: 'one\n' }, { path: 'c.md', content: 'two\n' }]));
  assert.equal(normalizeText('x \t\r\ny\n\n\n'), 'x\ny\n');
  const binary = Buffer.from([0, 1, 2, 13, 10]);
  assert.notEqual(contentHash([{ path: 'b.bin', content: binary }]), contentHash([{ path: 'b.bin', content: Buffer.from([0, 1, 2, 10]) }]));
  assert.throws(() => contentHash([{ path: 'a', content: '' }, { path: 'a', content: '' }]), /Duplicate/);
  assert.throws(() => contentHash([{ path: 'a\\b', content: '' }]), /Invalid hashed path/);

  const dir = scratch(t);
  mkdirSync(join(dir, 'skills', 'x'), { recursive: true });
  mkdirSync(join(dir, 'node_modules'));
  writeFileSync(join(dir, 'pack.json'), '{}\r\n');
  writeFileSync(join(dir, 'skills', 'x', 'SKILL.md'), 'hello');
  const hashed = hashDirectory(dir);
  assert.deepEqual(hashed.files, ['pack.json', 'skills/x/SKILL.md']);
  assert.deepEqual(hashed.skipped, [{ path: 'node_modules', reason: 'ignored directory' }]);
  assert.equal(hashed.sha256, contentHash([{ path: 'pack.json', content: '{}' }, { path: 'skills/x/SKILL.md', content: 'hello\n' }]));
});

// --- Migration ------------------------------------------------------------------------------

test('spec migrate: cairn.pack/1 to /2 is pure, idempotent and keeps everything else', () => {
  const v1 = { name: 'demo-pack', version: '0.1.0', cairn: '>=0.1 <1', layer: 'organization', defaultEnabled: false, contributes: { agents: 'agents.json' } };
  const frozen = JSON.stringify(v1);
  const up = migratePackManifest(v1);
  assert.equal(JSON.stringify(v1), frozen, 'input untouched');
  assert.deepEqual(up.manifest, { schema: PACK_SCHEMA, ...v1, layer: 'org' });
  assert.equal(Object.keys(up.manifest)[0], 'schema');
  assert.deepEqual([up.from, up.to], [1, 2]);
  assert.deepEqual(up.changes, ['schema: added "cairn.pack/2"', 'layer: "organization" -> "org"']);
  assert.deepEqual(migratePackManifest(up.manifest), { ok: true, manifest: up.manifest, from: 2, to: 2, changes: [] });
  assert.equal(migratePackManifest({ ...v1, layer: 'team' }).manifest.layer, 'core');
  const odd = migratePackManifest({ ...v1, layer: 'galaxy', spec: 1 });
  assert.equal(odd.manifest.layer, 'galaxy');
  assert.equal(odd.manifest.spec, undefined);
  assert.ok(odd.changes.some((line) => /spec: removed/.test(line)) && odd.changes.some((line) => /kept/.test(line)));
  assert.equal(migratePackManifest({ ...v1, schema: 'cairn.pack/3' }).rule, 'schema-unsupported');
  assert.equal(migratePackManifest({ ...v1, schema: 'other/1' }).rule, 'schema-invalid');
});

test('spec migrate: every shipped pack round-trips to /2 and checks the same', () => {
  for (const name of shippedPacks) {
    const manifest = readManifest(name);
    const up = migratePackManifest(manifest);
    assert.equal(up.ok, true, name);
    const before = checkPackManifest({ manifest, dirName: name, origin: 'repo' });
    const after = checkPackManifest({ manifest: up.manifest, dirName: name, origin: 'repo' });
    assert.equal(after.layer, before.layer, name);
    assert.deepEqual(after.contributes, before.contributes, name);
    assert.deepEqual(after.manifest, before.manifest, `${name}: in-memory read of /1 equals the written /2`);
    assert.deepEqual(after.findings.filter((item) => item.severity !== 'info'), [], name);
  }
});

test('spec migrate: artifact files get the registry schema id', () => {
  const agents = migrateArtifactFile('agent', { schemaVersion: 1, agents: [] });
  assert.deepEqual(agents.value, { schema: 'cairn.agents/1', agents: [] });
  assert.deepEqual(migrateArtifactFile('agent', agents.value).changes, []);
  assert.deepEqual(migrateArtifactFile('builtins', { allow: [] }).value, { schema: 'cairn.builtins/1', allow: [] });
  assert.equal(migrateArtifactFile('agent', { schemaVersion: 2, agents: [] }).rule, 'schema-unsupported');
  assert.equal(migrateArtifactFile('agent', { schema: 'cairn.agents/2' }).rule, 'schema-unsupported');
  assert.equal(migrateArtifactFile('agent', { schema: 'cairn.skill/1' }).rule, 'schema-invalid');
  assert.throws(() => migrateArtifactFile('skill', {}), /no file schema/);
});

test('spec migrate: write keeps a byte-exact backup, refuses races and reverts exactly', (t) => {
  const dir = scratch(t);
  const path = join(dir, 'pack.json');
  const original = '\uFEFF{\r\n  "name": "demo-pack",\r\n  "version": "0.1.0",\r\n  "layer": "skill"\r\n}\r\n';
  writeFileSync(path, original);
  const stamp = backupStamp(new Date('2026-12-08T13:39:06.539Z'));
  assert.equal(stamp, '20261208T133906Z');
  const plan = planMigration({ path, text: readFileSync(path, 'utf8'), stamp });
  assert.equal(plan.changed, true);
  assert.equal(plan.backupPath, join(dir, `pack.json.backup-${stamp}`));
  assert.equal(existsSync(plan.backupPath), false, 'planning writes nothing');
  assert.deepEqual(applyMigration(plan), { written: true, backupPath: plan.backupPath });
  assert.equal(readFileSync(plan.backupPath, 'utf8'), original);
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { schema: PACK_SCHEMA, name: 'demo-pack', version: '0.1.0', layer: 'core' });
  assert.throws(() => applyMigration(plan), /changed since the migration was planned/);
  const again = planMigration({ path, text: readFileSync(path, 'utf8'), stamp });
  assert.equal(again.changed, false);
  assert.deepEqual(applyMigration(again), { written: false, backupPath: null });
  assert.deepEqual(revertMigration(plan), { restored: true });
  assert.equal(readFileSync(path, 'utf8'), original);
  assert.throws(() => revertMigration(plan), /changed since the migration/);
  // The backup is never overwritten.
  const second = planMigration({ path, text: readFileSync(path, 'utf8'), stamp });
  assert.throws(() => applyMigration(second), /EEXIST/);
  assert.equal(readFileSync(path, 'utf8'), original, 'nothing written when the backup cannot be');
  assert.equal(planMigration({ path, text: '{ nope', stamp }).rule, 'schema-invalid');
  assert.throws(() => planMigration({ path, text: '{}', stamp: 'now' }), /needs a stamp/);
});
