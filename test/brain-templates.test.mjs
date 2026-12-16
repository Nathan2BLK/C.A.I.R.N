import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { classificationGate } from '../cli/commands/brain-exchange.mjs';
import { shellWord } from '../cli/commands/init.mjs';
import { normalizeCard, readCard } from '../core/brain/cards.mjs';
import { DEFAULT_ROLES, loadVaultConfig } from '../core/brain/config.mjs';
import { parseNote } from '../core/brain/frontmatter.mjs';
import { lintVaultNotes } from '../core/brain/lint.mjs';
import { generateTypes, LAYER_COLOURS, PALETTE } from '../core/brain/obsidian/generate.mjs';
import { lintSnippet } from '../core/brain/obsidian/lint.mjs';
import { getBrainNote, CROSS_BRAIN_AUDIENCE, searchBrain } from '../core/brain/retrieval.mjs';
import { routeQuestion } from '../core/brain/route.mjs';
import { CARD_SCHEMA } from '../core/brain/templates/card.mjs';
import { composeTemplate } from '../core/brain/templates/compose.mjs';
import { generateExplorerCss, LIGHT_PALETTE } from '../core/brain/templates/explorer.mjs';
import { checkManifest, isPortableName, isSafeRelativePath, TEMPLATE_SCHEMA } from '../core/brain/templates/manifest.mjs';
import { shippedTemplateIds, TEMPLATES_ROOT } from '../core/brain/templates/registry.mjs';
import { scaffoldTemplate } from '../core/brain/templates/scaffold.mjs';
import { validateTemplate } from '../core/brain/templates/validate.mjs';
import { loadVaultTemplate, loadVaultZones } from '../core/brain/templates/zones.mjs';
import { NOTE_TYPES } from '../core/brain/validate.mjs';
import { listNotes } from '../core/brain/vault.mjs';
import { createBrainNote } from '../core/brain/write.mjs';
import { scanDirectory } from '../core/security/scan.mjs';
import { collectTerms, listRepoFiles, REPO_ROOT, scanLeaks } from '../core/spec/leak-guard.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = join(root, 'cli', 'bin', 'cairn.mjs');
const vaultTemplate = join(root, 'vault-template');
// The Cairn home of a call that names none: a throwaway folder, never the repository or ~/.cairn.
const unsetHome = mkdtempSync(join(tmpdir(), 'cairn-test-home-'));
process.on('exit', () => rmSync(unsetHome, { recursive: true, force: true }));
const LIFE_ZONES = ['Admin', 'Health', 'Finances', 'Housing', 'Vehicles', 'Family', 'Projects', 'Career', 'Leisure'];
const RESTRICTED_ZONES = ['Health', 'Finances', 'Family'];
const PRODUCT_ZONES = ['Product', 'Architecture', 'Components', 'Decisions', 'Roadmap', 'Releases', 'Research', 'Gotchas', 'Procedures', 'Glossary', 'Governance'];

function run(args, options = {}) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd: options.cwd ?? root,
    encoding: 'utf8',
    // Never '' for CAIRN_HOME: a blank one made the cwd (this repository) the home of the brain registry copies.
    env: { ...process.env, CAIRN_BRAIN: '', CAIRN_HOME: options.home ?? unsetHome, ...options.env },
  });
}

const walk = (directory) => readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
  const path = join(directory, entry.name);
  return entry.isDirectory() ? walk(path) : [path];
});
const tree = (directory) => walk(directory).map((file) => relative(directory, file).replaceAll('\\', '/')).sort();
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

function sandbox(name, body) {
  const directory = mkdtempSync(join(tmpdir(), `cairn-tpl-${name}-`));
  try { return body(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

async function asyncSandbox(name, body) {
  const directory = mkdtempSync(join(tmpdir(), `cairn-tpl-${name}-`));
  try { return await body(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

// A minimal template folder that validates: it extends base and adds one zone with an index note.
function writeTemplate(directory, { manifest = {}, files = {} } = {}) {
  mkdirSync(join(directory, 'files', 'Notes'), { recursive: true });
  writeFileSync(join(directory, 'template.json'), JSON.stringify({
    schema: TEMPLATE_SCHEMA,
    id: 'sample',
    title: 'Sample brain',
    description: 'A sample brain template used by the tests.',
    version: '0.1.0',
    extends: 'base',
    zones: [{ folder: 'Notes', title: 'Notes', purpose: 'Sample notes.', colour: 'pink', vocabulary: ['sample'] }],
    ...manifest,
  }, null, 2));
  writeFileSync(join(directory, 'files', 'Notes', 'Notes.md'), `---
id: 01900000-0000-7000-8000-000000000901
type: topic
summary: Index of the sample Notes zone used by the brain template tests.
owner: "{{owner}}"
origin: test
visibility: personal
classification: internal
privacy: orange
---

# Notes
`);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(directory, 'files', path, '..'), { recursive: true });
    writeFileSync(join(directory, 'files', path), text);
  }
  return directory;
}
const codes = (report) => [...new Set(report.findings.map((finding) => finding.code))];

test('brain templates: a plain cairn init is byte-identical to vault-template with the owner and vault id filled in', () => {
  sandbox('default', (directory) => {
    const vault = join(directory, 'my brain');
    const owner = 'Ada "L" Lovelace';
    const result = run(['init', '--vault', vault, '--owner', owner]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, `Initialized Cairn vault at ${vault}\nNext steps:\n  cairn config set vault ${shellWord(vault)}\n  cairn install --dry-run\n`);

    // What init has always produced, computed here from vault-template alone.
    const expected = new Map();
    for (const path of tree(vaultTemplate)) {
      let bytes = readFileSync(join(vaultTemplate, path));
      if (path === '_brain/config.json') {
        bytes = Buffer.from(bytes.toString('utf8').replaceAll('{{owner}}', JSON.stringify(owner).slice(1, -1)).replaceAll('{{vault_id}}', 'my brain'));
      } else if (path.endsWith('.md')) bytes = Buffer.from(bytes.toString('utf8').replaceAll('{{owner}}', owner));
      expected.set(path, sha(bytes));
    }
    expected.set('.obsidian/workspace.json', sha(readFileSync(join(vaultTemplate, '_brain', 'obsidian', 'workspace.default.json'))));

    assert.deepEqual(tree(vault), [...expected.keys()].sort(), 'same files, nothing added');
    for (const [path, hash] of expected) assert.equal(sha(readFileSync(join(vault, path))), hash, path);
    const treeHash = (entries) => sha(entries.map(([path, hash]) => `${path}\0${hash}`).join('\n'));
    assert.equal(
      treeHash(tree(vault).map((path) => [path, sha(readFileSync(join(vault, path)))])),
      treeHash([...expected].sort(([a], [b]) => (a < b ? -1 : 1))),
    );
    // Nothing template-related is recorded by a plain init.
    assert.ok(!existsSync(join(vault, '_brain', 'card.json')));
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(vault, '_brain', 'config.json'), 'utf8'))), ['vault_id', 'owner', 'schema_version', 'roles']);
    assert.equal(loadVaultTemplate(vault), null);
    assert.deepEqual(loadVaultZones(vault), []);
  });
});

test('brain templates: init --template work copies the same files and records the template, zones and card', () => {
  sandbox('work', (directory) => {
    const plain = join(directory, 'plain');
    const recorded = join(directory, 'recorded');
    assert.equal(run(['init', '--vault', plain, '--owner', 'Ada']).status, 0);
    const result = run(['init', '--vault', recorded, '--owner', 'Ada', '--template', 'work']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^Template: work 1\.0\.0 \(12 zones\)$/m);
    assert.deepEqual(tree(recorded), [...tree(plain), '_brain/card.json'].sort());
    for (const path of tree(plain)) {
      if (path === '_brain/config.json') continue;
      assert.equal(sha(readFileSync(join(recorded, path))), sha(readFileSync(join(plain, path))), path);
    }
    const config = JSON.parse(readFileSync(join(recorded, '_brain', 'config.json'), 'utf8'));
    assert.deepEqual(config.template, { id: 'work', version: '1.0.0' });
    assert.deepEqual(config.roles, { ...DEFAULT_ROLES });
    assert.equal(config.vault_id, 'recorded');
    // Existing readers pick the keys they know: the new ones do not reach them.
    // Readers that predate templates see the same config: the template and zone keys are not picked up.
    const { vault_id: id, owner, schema_version: schemaVersion, roles, ...others } = loadVaultConfig(recorded);
    assert.deepEqual({ id, owner, schemaVersion, roles }, { id: 'recorded', owner: 'Ada', schemaVersion: 2, roles: { ...DEFAULT_ROLES } });
    assert.equal('template' in others || 'zones' in others, false);
  });
});

test('brain templates: the work manifest describes vault-template (folders, roles, colours) without owning a copy', () => {
  const work = composeTemplate('work');
  assert.deepEqual(work.findings, []);
  assert.equal(work.verbatim, true, 'copied as it is');
  assert.ok(!existsSync(join(TEMPLATES_ROOT, 'work', 'files')), 'no duplicated files: the work files stay in vault-template/');
  assert.deepEqual([...work.files.keys()].sort(), tree(vaultTemplate));
  const folders = readdirSync(vaultTemplate, { withFileTypes: true }).filter((entry) => entry.isDirectory() && !['_brain', '.obsidian'].includes(entry.name)).map((entry) => entry.name).sort();
  assert.deepEqual(work.zones.map((zone) => zone.folder).sort(), folders);
  assert.deepEqual(work.zones.map((zone) => zone.folder).sort(), Object.values(DEFAULT_ROLES).sort());
  // One palette: the manifest names the same colour the explorer snippet and the graph already use.
  for (const [folder, colour] of Object.entries(LAYER_COLOURS)) {
    assert.equal(work.zones.find((zone) => zone.folder === folder).colour, colour, folder);
  }
});

test('brain templates: list, show and validate describe the shipped templates', () => {
  assert.deepEqual(shippedTemplateIds(), ['base', 'life', 'product', 'work']);
  const list = run(['brain', 'template', 'list', '--json']);
  assert.equal(list.status, 0, list.stderr);
  const { templates } = JSON.parse(list.stdout);
  assert.deepEqual(templates.map(({ id, zones, ownZones, extends: base }) => ({ id, zones, ownZones, base })), [
    { id: 'base', zones: 6, ownZones: 0, base: 'work' },
    { id: 'life', zones: 15, ownZones: 9, base: 'base' },
    { id: 'product', zones: 17, ownZones: 11, base: 'base' },
    { id: 'work', zones: 12, ownZones: 12, base: null },
  ]);
  for (const template of templates) assert.ok(template.title && template.description && template.files > 0, template.id);
  const text = run(['brain', 'template', 'list']);
  assert.match(text.stdout, /^life\s+Life brain\s+1\.0\.0\s+15\s+base\s+Cairn$/m);

  const show = run(['brain', 'template', 'show', 'life', '--json']);
  assert.equal(show.status, 0, show.stderr);
  const { template } = JSON.parse(show.stdout);
  assert.deepEqual(template.chain, ['work', 'base', 'life']);
  assert.equal(template.extends, 'base');
  assert.deepEqual(template.zones.filter((zone) => zone.from === 'life').map((zone) => zone.folder), LIFE_ZONES);
  assert.ok(!JSON.stringify(template).includes(root.replaceAll('\\', '\\\\').slice(0, -1)), 'no absolute path in the description');
  const shown = run(['brain', 'template', 'show', 'life']);
  assert.match(shown.stdout, /^Extends: base <- work$/m);
  assert.match(shown.stdout, /^Health\s+green\s+restricted\/orange\s/m);
  assert.match(shown.stdout, /^Zones: {3}15 \(9 of its own\)$/m);

  for (const id of shippedTemplateIds()) {
    const validated = run(['brain', 'template', 'validate', id, '--json']);
    assert.equal(validated.status, 0, `${id}: ${validated.stdout}`);
    assert.deepEqual(JSON.parse(validated.stdout).findings, [], id);
  }
  assert.match(run(['brain', 'template', 'validate', 'life']).stdout, /^Valid: life 1\.0\.0 \(15 zones, \d+ files\)\.$/m);
});

test('brain templates: CLI exit codes: 1 for usage and unknown templates, 2 for a refused template', () => {
  const unknownAction = run(['brain', 'template', 'frobnicate']);
  assert.equal(unknownAction.status, 1);
  assert.match(unknownAction.stderr, /Unknown brain template command: frobnicate/);
  assert.equal(run(['brain', 'template']).status, 1);
  const unknown = run(['brain', 'template', 'show', 'nope']);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /Unknown brain template: nope\. Available: base, life, product, work\./);
  assert.equal(run(['brain', 'template', 'validate']).status, 1);
  assert.equal(run(['brain', 'template', 'list', '--bogus']).status, 1);
  assert.equal(run(['brain', 'template', 'new', 'x', '--dir']).status, 1);
  sandbox('exit', (directory) => {
    const folder = writeTemplate(join(directory, 'bad'), { manifest: { version: 'one' } });
    const refused = run(['brain', 'template', 'validate', folder]);
    assert.equal(refused.status, 2);
    assert.match(refused.stdout, /MANIFEST_VERSION: version must be x\.y\.z\./);
    assert.match(refused.stdout, /the template is refused/);
    assert.equal(run(['brain', 'template', 'show', folder]).status, 2);
    const init = run(['init', '--template', folder, '--vault', join(directory, 'vault')]);
    assert.equal(init.status, 1);
    assert.match(init.stderr, /does not validate; nothing was created/);
    assert.match(init.stderr, /MANIFEST_VERSION/);
    assert.ok(!existsSync(join(directory, 'vault')), 'fail closed: no vault from a refused template');
    const missing = run(['init', '--template', 'nope', '--vault', join(directory, 'vault')]);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /Unknown brain template: nope\. Available: base, life, product, work\./);
    assert.equal(run(['init', '--template']).status, 1);
  });
});

test('brain templates: composition applies the base first, then explicit omissions, then the template files', () => {
  const base = composeTemplate('base');
  assert.deepEqual(base.findings, []);
  assert.deepEqual(base.zones.map((zone) => zone.folder), ['Inbox', 'Maps', 'Sources', 'Journal', 'Templates', 'Attachments']);
  for (const gone of ['Work/.gitkeep', 'Knowledge/.gitkeep', 'Teams/.gitkeep', 'Maps/Work.base', 'Maps/People.base']) assert.ok(!base.files.has(gone), gone);
  for (const kept of ['AGENTS.md', '_brain/config.json', 'Templates/decision.md', 'Maps/Orphans.base', '.obsidian/graph.json']) assert.ok(base.files.has(kept), kept);
  // The base overrides Home and the bookmarks; everything else still comes from vault-template.
  assert.ok(base.files.get('Home.md').startsWith(join(TEMPLATES_ROOT, 'base')));
  assert.ok(base.files.get('AGENTS.md').startsWith(vaultTemplate));

  sandbox('compose', (directory) => {
    const folder = writeTemplate(join(directory, 'tpl'), {
      manifest: { omit: ['Sources', 'Maps/Sources.base'] },
      files: { 'home.md': readFileSync(join(TEMPLATES_ROOT, 'base', 'files', 'Home.md'), 'utf8').replaceAll(' | [[Maps/Sources.base|Sources]]', ''), 'Journal/extra.txt': 'added\n' },
    });
    // The base bookmarks point at the Sources view, so a template that omits it brings its own.
    mkdirSync(join(folder, 'files', '.obsidian'));
    writeFileSync(join(folder, 'files', '.obsidian', 'bookmarks.json'), '{"items":[]}\n');
    const composed = composeTemplate(folder);
    assert.deepEqual(composed.findings, []);
    assert.deepEqual(composed.omitted, ['Sources', 'Maps/Sources.base']);
    assert.ok(!composed.zones.some((zone) => zone.folder === 'Sources'), 'an omitted folder is no longer a zone');
    assert.ok(![...composed.files.keys()].some((path) => path.startsWith('Sources/') || path === 'Maps/Sources.base'));
    assert.deepEqual(composed.zones.map((zone) => `${zone.folder}:${zone.from}`), ['Notes:sample', 'Inbox:work', 'Maps:work', 'Journal:work', 'Templates:work', 'Attachments:work']);
    // An override written in another case replaces the base file: one Home on a case-insensitive disk.
    assert.ok(composed.files.has('home.md') && !composed.files.has('Home.md'));
    assert.ok(composed.files.has('Journal/extra.txt'));
    assert.equal(composed.verbatim, false);
    assert.deepEqual(validateTemplate(folder).findings, []);

    const vault = join(directory, 'vault');
    const init = run(['init', '--template', folder, '--vault', vault, '--owner', 'Bo']);
    assert.equal(init.status, 0, init.stderr);
    assert.ok(existsSync(join(vault, 'Notes', 'Notes.md')) && !existsSync(join(vault, 'Sources')) && !existsSync(join(vault, 'Work')));
    assert.match(readFileSync(join(vault, 'Notes', 'Notes.md'), 'utf8'), /^owner: "Bo"$/m);
    assert.deepEqual(loadVaultTemplate(vault), { id: 'sample', version: '0.1.0' });
  });
});

test('brain templates: omit must be explicit, known and never remove what makes a vault', () => {
  sandbox('omit', (directory) => {
    const report = (manifest, files) => validateTemplate(writeTemplate(mkdtempSync(join(directory, 't-')), { manifest, files }));
    assert.deepEqual(codes(report({ omit: ['Teams'] })), ['OMIT_UNKNOWN'], 'base has no Teams any more');
    assert.deepEqual(codes(report({ omit: ['_brain'] })), ['OMIT_PROTECTED']);
    assert.deepEqual(codes(report({ omit: ['AGENTS.md'] })), ['OMIT_PROTECTED']);
    assert.deepEqual(codes(report({ omit: ['_brain/config.json'] })), ['OMIT_PROTECTED']);
    // Omitting a folder that Home, the bookmarks or a Base still point at is caught on the composed vault.
    assert.deepEqual(codes(report({ omit: ['Maps/Orphans.base'] })).sort(), ['BOOKMARK_BROKEN', 'HOME_LINK_BROKEN']);
    assert.deepEqual(codes(report({ omit: ['Inbox'] })).sort(), ['BASE_FOLDER_MISSING', 'BOOKMARK_BROKEN']);
    assert.deepEqual(codes(report({ extends: undefined, omit: ['Work'] })).sort(), ['MANIFEST_OMIT']);
    // A folder copied without a zone, and a zone without a folder, are both refused.
    assert.deepEqual(codes(report({}, { 'Loose/readme.md': 'x\n' })), ['FOLDER_NOT_A_ZONE']);
    assert.deepEqual(codes(report({ zones: [{ folder: 'Empty', title: 'Empty', purpose: 'Nothing.', colour: 'pink' }] })).sort(), ['FOLDER_NOT_A_ZONE', 'ZONE_FOLDER_MISSING']);
  });
});

test('brain templates: every invalid manifest is refused with a finding that names the problem', () => {
  const valid = {
    schema: TEMPLATE_SCHEMA, id: 'sample', title: 'Sample', description: 'A sample.', version: '1.0.0',
    zones: [{ folder: 'Notes', title: 'Notes', purpose: 'Sample notes.', colour: 'pink' }],
  };
  assert.deepEqual(checkManifest(valid), []);
  const zone = (change) => ({ zones: [{ ...valid.zones[0], ...change }] });
  const cases = [
    [{ schema: 'cairn.brain-template/2' }, 'MANIFEST_SCHEMA'],
    [{ id: 'Sample' }, 'MANIFEST_ID'],
    [{ id: '../up' }, 'MANIFEST_ID'],
    [{ title: '' }, 'MANIFEST_TITLE'],
    [{ description: 'two\nlines' }, 'MANIFEST_DESCRIPTION'],
    [{ version: '1.0' }, 'MANIFEST_VERSION'],
    [{ scope: 42 }, 'MANIFEST_SCOPE'],
    [{ extends: 'Work' }, 'MANIFEST_EXTENDS'],
    [{ extends: 'sample' }, 'MANIFEST_EXTENDS'],
    [{ zones: 'Notes' }, 'MANIFEST_ZONES'],
    [{ zones: [] }, 'MANIFEST_ZONES'],
    [{ hooks: ['run.sh'] }, 'UNKNOWN_FIELD'],
    [{ extends: 'base', omit: 'Work' }, 'MANIFEST_OMIT'],
    [{ extends: 'base', omit: ['../outside'] }, 'PATH_ESCAPE'],
    [{ extends: 'base', omit: ['/etc'] }, 'PATH_ESCAPE'],
    [{ extends: 'base', omit: ['C:/Users'] }, 'PATH_ESCAPE'],
    [{ extends: 'base', omit: ['Maps\\Work.base'] }, 'PATH_ESCAPE'],
    [{ zones: ['Notes'] }, 'ZONE_SHAPE'],
    [zone({ folder: 'a/b' }), 'ZONE_FOLDER'],
    [zone({ folder: '..' }), 'ZONE_FOLDER'],
    [zone({ folder: '_brain' }), 'ZONE_FOLDER'],
    [zone({ folder: '.obsidian' }), 'ZONE_FOLDER'],
    [zone({ folder: 'CON' }), 'ZONE_FOLDER'],
    [zone({ folder: 'What?' }), 'ZONE_FOLDER'],
    [zone({ folder: 'Trailing.' }), 'ZONE_FOLDER'],
    [{ zones: [valid.zones[0], { ...valid.zones[0], folder: 'notes' }] }, 'ZONE_DUPLICATE'],
    [zone({ title: '' }), 'ZONE_TITLE'],
    [zone({ purpose: 'x'.repeat(201) }), 'ZONE_PURPOSE'],
    [zone({ colour: 'chartreuse' }), 'ZONE_COLOUR'],
    [zone({ colour: 'constructor' }), 'ZONE_COLOUR'],
    [zone({ defaults: { privacy: 'black' } }), 'ZONE_DEFAULTS'],
    [zone({ defaults: { classification: 'secret' } }), 'ZONE_DEFAULTS'],
    [zone({ defaults: { visibility: 'team' } }), 'ZONE_DEFAULTS'],
    [zone({ types: ['asset'] }), 'ZONE_TYPES'],
    [zone({ vocabulary: 'car' }), 'ZONE_VOCABULARY'],
    [zone({ roles: ['finance'] }), 'ZONE_ROLES'],
    [{ zones: [{ ...valid.zones[0], roles: ['work'] }, { ...valid.zones[0], folder: 'Other', roles: ['work'] }] }, 'ZONE_ROLES'],
    [zone({ script: 'x' }), 'UNKNOWN_FIELD'],
  ];
  for (const [change, code] of cases) {
    const findings = checkManifest({ ...valid, ...change });
    assert.deepEqual([...new Set(findings.map((finding) => finding.code))], [code], JSON.stringify(change));
    for (const finding of findings) assert.ok(finding.severity === 'error' && finding.message.length > 10, code);
  }
  assert.deepEqual(checkManifest([]).map(({ code }) => code), ['MANIFEST_SHAPE']);
  for (const type of NOTE_TYPES) assert.deepEqual(checkManifest({ ...valid, ...zone({ types: [type] }) }), [], type);

  for (const name of ['Health', 'Needs attention.base', '.gitkeep']) assert.ok(isPortableName(name), name);
  for (const name of ['', '.', '..', 'a/b', 'a\\b', 'nul', 'COM1.txt', 'x:y', 'x ', 'x.', ' x', 'a*b']) assert.ok(!isPortableName(name), name);
  assert.ok(isSafeRelativePath('Maps/Work.base'));
  for (const path of ['../x', 'a/../b', '/a', 'a//b', 'C:\\a', '']) assert.ok(!isSafeRelativePath(path), path);

  sandbox('manifest', (directory) => {
    const unreadable = writeTemplate(join(directory, 'unreadable'));
    writeFileSync(join(unreadable, 'template.json'), '{ not json');
    assert.deepEqual(codes(validateTemplate(unreadable)), ['MANIFEST_UNREADABLE']);
    assert.deepEqual(codes(validateTemplate(writeTemplate(join(directory, 'taken'), { manifest: { id: 'life' } }))), ['TEMPLATE_ID_TAKEN']);
    assert.deepEqual(codes(validateTemplate(writeTemplate(join(directory, 'orphan'), { manifest: { extends: 'nowhere' } }))), ['EXTENDS_UNKNOWN']);
  });
});

test('brain templates: links, escaping paths, code, plugins and secrets in a template folder are refused', (t) => {
  sandbox('unsafe', (directory) => {
    const outside = join(directory, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'secret.md'), 'outside the template\n');
    const report = (files) => validateTemplate(writeTemplate(mkdtempSync(join(directory, 't-')), { files }));

    assert.deepEqual(codes(report({ 'Notes/run.js': 'process.exit(0)\n' })), ['FORBIDDEN_FILE']);
    assert.deepEqual(codes(report({ 'Notes/setup.ps1': 'Write-Host hi\n' })), ['FORBIDDEN_FILE']);
    assert.deepEqual(codes(report({ '.obsidian/plugins/x/data.json': '{}\n' })), ['FORBIDDEN_FILE']);
    assert.deepEqual(codes(report({ '.obsidian/community-plugins.json': '[]\n' })), ['FORBIDDEN_FILE']);
    assert.deepEqual(codes(report({ 'Notes/big.md': 'x'.repeat(1024 * 1024 + 1) })), ['FILE_TOO_LARGE']);
    // Built from parts so this test file itself stays clean for the secret scan.
    const token = ['gh', 'p_', 'a1B2c3D4e5'.repeat(4)].join('');
    const secret = report({ 'Notes/leak.md': `token in a note ${token}\n` });
    assert.deepEqual(codes(secret), ['SECRET']);
    assert.ok(!JSON.stringify(secret).includes(token), 'a finding never repeats the secret');
    // A note that fails the brain lint, a bare legacy command and a duplicate id are caught on the composed vault.
    assert.deepEqual(codes(report({ 'Notes/untyped.md': '---\ntype: recipe\n---\n# x\n' })).sort(), ['LINT_INVALID_ENUM', 'LINT_MISSING_REQUIRED']);
    assert.deepEqual(codes(report({ 'AGENTS.md': '# Agent contract\n\nRun `brain search x`.\n' })).sort(), ['CONTRACT_ACCESS', 'CONTRACT_BARE_BRAIN_COMMAND', 'CONTRACT_RECALL', 'LINT_MISSING_REQUIRED']);
    const first = readFileSync(join(writeTemplate(join(directory, 'copy')), 'files', 'Notes', 'Notes.md'), 'utf8');
    assert.deepEqual(codes(report({ 'Notes/Twin.md': first })), ['DUPLICATE_NOTE_ID']);

    const linked = writeTemplate(join(directory, 'linked'));
    const filesLinked = writeTemplate(join(directory, 'files-linked'));
    rmSync(join(filesLinked, 'files'), { recursive: true });
    try {
      symlinkSync(join(outside, 'secret.md'), join(linked, 'files', 'Notes', 'link.md'));
      symlinkSync(outside, join(linked, 'files', 'Linked'), 'junction');
      symlinkSync(outside, join(filesLinked, 'files'), 'junction');
    } catch (cause) {
      t.diagnostic(`links cannot be created here (${cause.code}); the link cases are skipped`);
      return;
    }
    const linkReport = validateTemplate(linked);
    assert.deepEqual(codes(linkReport), ['SYMLINK']);
    assert.deepEqual(linkReport.findings.map((finding) => finding.path).sort(), ['Linked', 'Notes/link.md']);
    assert.deepEqual(codes(validateTemplate(filesLinked)), ['SYMLINK']);
    const init = run(['init', '--template', linked, '--vault', join(directory, 'vault')]);
    assert.equal(init.status, 1);
    assert.ok(!existsSync(join(directory, 'vault')), 'nothing is copied through a link');
  });
});

test('brain templates: new scaffolds a template that validates, and never writes into a folder that holds something', () => {
  sandbox('new', (directory) => {
    const created = run(['brain', 'template', 'new', 'finance', '--zones', 'Accounts, Taxes'], { cwd: directory });
    assert.equal(created.status, 0, created.stderr);
    const folder = join(directory, 'finance');
    assert.deepEqual(tree(folder), ['files/Accounts/Accounts.md', 'files/Taxes/Taxes.md', 'template.json']);
    const manifest = JSON.parse(readFileSync(join(folder, 'template.json'), 'utf8'));
    assert.equal(manifest.extends, 'base');
    assert.deepEqual(manifest.zones.map((zone) => zone.folder), ['Accounts', 'Taxes']);
    assert.notEqual(manifest.zones[0].colour, manifest.zones[1].colour);
    assert.equal(run(['brain', 'template', 'validate', folder]).status, 0);

    const again = run(['brain', 'template', 'new', 'finance'], { cwd: directory });
    assert.equal(again.status, 1);
    assert.match(again.stderr, /Refusing to write into non-empty directory/);
    assert.deepEqual(tree(folder), ['files/Accounts/Accounts.md', 'files/Taxes/Taxes.md', 'template.json'], 'left as it was');

    const other = join(directory, 'elsewhere');
    const json = run(['brain', 'template', 'new', 'team-brain', '--dir', other, '--extends', 'work', '--json']);
    assert.equal(json.status, 0, json.stderr);
    assert.equal(JSON.parse(json.stdout).template.zones.length, 12);
    assert.equal(run(['brain', 'template', 'new', 'onlife', '--dir', join(directory, 'onlife'), '--extends', 'life', '--zones', 'Pets']).status, 0);

    for (const [args, message] of [
      [['Bad Id'], /lowercase letters/],
      [['life'], /shipped with Cairn/],
      [['x', '--extends', 'nope'], /--extends must be one of base, life, product, work/],
      [['x', '--zones', 'Inbox'], /already exists in the base template/],
      [['x', '--zones', 'A,a'], /listed twice/],
      [['x', '--zones', 'a/b'], /not a folder name/],
      [['x', '--zones', '../up'], /not a folder name/],
    ]) {
      const refused = run(['brain', 'template', 'new', ...args, '--dir', join(directory, 'refused')]);
      assert.equal(refused.status, 1, args.join(' '));
      assert.match(refused.stderr, message);
      assert.ok(!existsSync(join(directory, 'refused')), `${args.join(' ')}: nothing left behind`);
    }
    assert.throws(() => scaffoldTemplate({ id: 'x', dir: folder, cwd: directory }), /non-empty/);
  });
});

test('brain templates: init --template life creates nine zones, passes the lint and the secret scan, and keeps --owner and --git', () => {
  sandbox('life', (directory) => {
    const vault = join(directory, 'life');
    const init = run(['init', '--template', 'life', '--vault', vault, '--owner', 'Ada', '--git']);
    assert.equal(init.status, 0, init.stderr);
    assert.match(init.stdout, /^Template: life 1\.0\.0 \(15 zones\)$/m);
    assert.ok(existsSync(join(vault, '.git')), '--git');
    for (const zone of LIFE_ZONES) {
      const index = readFileSync(join(vault, zone, `${zone}.md`), 'utf8');
      assert.match(index, /^## What goes here$/m, zone);
      assert.match(index, /^## What does not$/m, zone);
      assert.ok(index.includes(`![[Maps/Zones.base#${zone}]]`), `${zone} lists its notes`);
      assert.match(index, /^owner: "Ada"$/m);
    }
    for (const gone of ['Work', 'Knowledge', 'Procedures', 'Systems', 'Teams', 'People']) assert.ok(!existsSync(join(vault, gone)), gone);
    for (const kept of ['Inbox', 'Journal', 'Maps', 'Sources', 'Templates', 'Attachments', '_brain', '.obsidian']) assert.ok(existsSync(join(vault, kept)), kept);
    assert.ok(existsSync(join(vault, '.obsidian', 'workspace.json')), 'Home opens at startup');

    const lint = run(['brain', 'lint', '--json'], { env: { CAIRN_BRAIN: vault } });
    assert.equal(lint.status, 0, lint.stdout);
    assert.deepEqual(JSON.parse(lint.stdout).findings, []);
    assert.deepEqual(scanDirectory(vault).findings, []);
    const scan = run(['security', 'scan', '--path', vault]);
    assert.equal(scan.status, 0, scan.stdout);

    // Config: the template, the zones and the type roles; older readers see a normal v2 config.
    const config = JSON.parse(readFileSync(join(vault, '_brain', 'config.json'), 'utf8'));
    assert.deepEqual(config.template, { id: 'life', version: '1.0.0' });
    assert.deepEqual(config.zones.slice(0, 9).map((zone) => zone.folder), LIFE_ZONES);
    assert.deepEqual(config.roles, {
      ...DEFAULT_ROLES, work: 'Projects', knowledge: 'Admin', procedures: 'Admin', teams: 'Admin', systems: 'Housing', people: 'Family',
    });
    for (const folder of Object.values(config.roles)) assert.ok(existsSync(join(vault, folder)), `role folder ${folder}`);
    assert.equal(loadVaultConfig(vault).schema_version, 2);
    assert.equal(run(['brain', 'info', '--json'], { env: { CAIRN_BRAIN: vault } }).status, 0);

    // The card: scope, routable zones with vocabulary, and the privacy ceiling.
    const card = JSON.parse(readFileSync(join(vault, '_brain', 'card.json'), 'utf8'));
    assert.equal(card.schema, CARD_SCHEMA);
    assert.deepEqual(normalizeCard(card).problems, [], 'the router reads the template card without dropping a field');
    assert.deepEqual(card.template, config.template);
    assert.match(card.scope, /never leave this brain/);
    assert.equal(card.privacyCeiling, 'orange', 'the strictest zone privacy');
    assert.deepEqual(card.topics, card.zones.map((zone) => zone.title));
    assert.ok(card.vocabulary.length > 0 && card.vocabulary.length <= 80);
    for (const zone of card.zones) assert.ok(zone.vocabulary.some((word) => card.vocabulary.includes(word)), `${zone.folder} is represented in the card vocabulary`);
    assert.deepEqual(card.zones.map((zone) => zone.folder), [...LIFE_ZONES, 'Inbox', 'Maps', 'Sources', 'Journal']);
    for (const zone of card.zones) assert.ok(zone.purpose && zone.vocabulary.length > 0, zone.folder);
    assert.deepEqual(card.zones.filter((zone) => zone.defaults).map((zone) => zone.folder), RESTRICTED_ZONES);
    const words = card.zones.flatMap((zone) => zone.vocabulary);
    assert.equal(new Set(words).size, words.length, 'a routing word names one zone only');

    // Obsidian: the explorer colours come from the zone table; the work snippet is not reused.
    const css = readFileSync(join(vault, '.obsidian', 'snippets', 'cairn-explorer.css'), 'utf8');
    assert.equal(css, generateExplorerCss(composeTemplate('life').zones));
    assert.deepEqual(lintSnippet('cairn-explorer.css', css).findings, []);
    assert.ok(css.includes('.nav-folder-title[data-path="Health"] { --cairn-folder: var(--cairn-health); }'));
    assert.ok(css.includes(`--cairn-health: #${PALETTE.green.toLowerCase()};`) && css.includes(`--cairn-health: #${LIGHT_PALETTE.green.toLowerCase()};`));
    assert.ok(!css.includes('data-path="Teams"'));
    const types = JSON.parse(readFileSync(join(vault, '.obsidian', 'types.json'), 'utf8'));
    assert.deepEqual(types, { types: { ...generateTypes().types, due: 'date' } }, 'the generated property types plus the deadline date');
    assert.equal(readFileSync(join(vault, '.obsidian', 'graph.json'), 'utf8'), readFileSync(join(vaultTemplate, '.obsidian', 'graph.json'), 'utf8'), 'same graph palette as the work template');

    // Home: a life dashboard whose embeds and links exist (the validation checks them too).
    const home = readFileSync(join(vault, 'Home.md'), 'utf8');
    assert.match(home, /^cssclasses:\n {2}- brain-home$/m);
    assert.deepEqual([...home.matchAll(/!\[\[([^\]]+)\]\]/g)].map((match) => match[1]), [
      'Maps/Deadlines.base#Overdue', 'Maps/Deadlines.base#Upcoming', 'Maps/Projects.base#Open projects',
      'Maps/Needs attention.base#Needs attention', 'Maps/Orphans.base#Orphans', 'Maps/Zones.base#Recent',
    ]);
    for (const zone of LIFE_ZONES) assert.ok(home.includes(`[[${zone}/${zone}|`), `Home links the ${zone} index`);
    assert.doesNotMatch(home, /[^\x00-\x7f]/);
    const known = new Set(Object.keys(types.types));
    for (const base of readdirSync(join(vault, 'Maps')).filter((file) => file.endsWith('.base'))) {
      const text = readFileSync(join(vault, 'Maps', base), 'utf8');
      for (const [, type] of text.matchAll(/\btype == "([^"]+)"/g)) assert.ok(NOTE_TYPES.includes(type), `${base}: ${type}`);
      for (const [, name] of text.matchAll(/^\s+(?:- |property: )([a-z_][a-z0-9_.]*)\s*$/gm)) {
        assert.ok(name.startsWith('file.') || known.has(name) || ['ASC', 'DESC'].includes(name), `${base}: property ${name}`);
      }
      for (const view of text.split(/^ {2}- type: /m).slice(1)) assert.match(view, /\n {4}(sort|groupBy):/, `${base}: sorted or grouped`);
    }
  });
});

test('brain templates: life is generic, in English and free of organisation terms', () => {
  const { terms } = collectTerms();
  const files = listRepoFiles(REPO_ROOT).files.filter((file) => file.startsWith('brain-templates/'));
  assert.ok(files.length > 20, 'the shipped templates are scanned');
  assert.deepEqual(scanLeaks({ root: REPO_ROOT, files, terms }).findings, []);
  const life = join(TEMPLATES_ROOT, 'life', 'files');
  const notes = walk(life).filter((file) => file.endsWith('.md'));
  assert.ok(notes.length >= 16 && notes.length <= 9 * 4 + 2, 'an index per zone and at most three examples each');
  for (const zone of LIFE_ZONES) assert.ok(readdirSync(join(life, zone)).length <= 4, `${zone}: index plus at most three examples`);
  for (const file of notes) {
    const text = readFileSync(file, 'utf8');
    assert.doesNotMatch(text, /[^\x00-\x7f]/, relative(life, file));
    if (/\/(Admin|Health|Finances|Housing|Vehicles|Family|Projects|Career|Leisure)\/(?!\1\.md)/.test(file.replaceAll('\\', '/'))) {
      assert.match(text, /^tags:\n {2}- example$/m, `${relative(life, file)} is marked as an example`);
      assert.match(text, /Placeholder content/);
    }
  }
});

test('brain templates: the restricted zones of life default to restricted and orange: the owner\'s agents read them, they never leave the brain', async () => {
  const life = composeTemplate('life');
  assert.deepEqual(life.zones.filter((zone) => zone.defaults).map((zone) => zone.folder), RESTRICTED_ZONES);
  for (const zone of life.zones.filter((entry) => entry.defaults)) assert.deepEqual(zone.defaults, { classification: 'restricted', privacy: 'orange' });

  const contract = readFileSync(join(TEMPLATES_ROOT, 'life', 'files', 'AGENTS.md'), 'utf8');
  const rule = contract.split(/\n\s*\n/).find((paragraph) => paragraph.startsWith('Restricted zones:')).replace(/\s+/g, ' ');
  for (const zone of RESTRICTED_ZONES) assert.ok(rule.includes(`\`${zone}/\``), zone);
  assert.ok(rule.includes('never leave this brain'));
  assert.ok(rule.includes('`classification: restricted`') && rule.includes('`privacy: orange`'), 'the same labels the schema already enforces');
  assert.match(rule, /no read from another brain returns them/);
  assert.match(rule, /web search/);
  assert.match(rule, /Never lower these labels/);
  assert.match(contract.replace(/\s+/g, ' '), /Never publish or widen visibility without explicit approval\./, 'the existing fail-closed terms are kept');

  await asyncSandbox('restricted', async (directory) => {
    const vault = join(directory, 'life');
    assert.equal(run(['init', '--template', 'life', '--vault', vault, '--owner', 'Ada']).status, 0);
    // Every shipped note of a restricted zone carries the zone labels.
    for (const zone of RESTRICTED_ZONES) {
      const notes = walk(join(vault, zone)).filter((file) => file.endsWith('.md'));
      assert.ok(notes.length >= 1, zone);
      for (const file of notes) {
        const { props } = parseNote(readFileSync(file, 'utf8'));
        assert.deepEqual([props.classification, props.privacy], ['restricted', 'orange'], relative(vault, file));
      }
    }
    assert.deepEqual(loadVaultZones(vault).filter((zone) => zone.privacy).map((zone) => zone.folder), RESTRICTED_ZONES);

    const note = (options) => createBrainNote(vault, { source: ['test'], ...options });
    const labels = (rel) => { const { props } = parseNote(readFileSync(join(vault, rel), 'utf8')); return [props.classification, props.privacy]; };
    // --zone files the note in the zone, with the zone's labels.
    const health = note({ type: 'reference', zone: 'health', title: 'Vaccination record', summary: 'Placeholder vaccination record listing each vaccine with its date and next booster.' });
    assert.equal(health.rel, 'Health/Vaccination record.md');
    assert.deepEqual(labels(health.rel), ['restricted', 'orange']);
    // Without --zone a note goes to the folder of its type role, and still takes that zone's labels.
    const person = note({ type: 'person', title: 'Sample Relative', summary: 'Placeholder person note for a relative with a role and dates worth remembering.' });
    assert.equal(person.rel, 'Family/Sample Relative.md');
    assert.deepEqual(labels(person.rel), ['restricted', 'orange']);
    const project = note({ type: 'workstream', title: 'Garden shed', summary: 'Placeholder personal project with an objective, a state and its next steps.' });
    assert.equal(project.rel, 'Projects/Garden shed.md');
    assert.deepEqual(labels(project.rel), ['restricted', 'orange'], 'a zone without defaults keeps the note defaults');
    const trip = note({ type: 'reference', zone: 'Leisure', classification: 'internal', title: 'Coast walk', summary: 'Placeholder trip note with what was planned and what was worth remembering.' });
    assert.deepEqual(labels(trip.rel), ['internal', 'orange']);
    // An explicit label is accepted when it is at least the zone's; a weaker one is refused, nothing is written.
    const explicit = note({ type: 'reference', zone: 'Finances', classification: 'restricted', title: 'Budget rules', summary: 'Placeholder budget rules with the monthly envelopes and what each one covers.' });
    assert.deepEqual(labels(explicit.rel), ['restricted', 'orange'], 'privacy stays the zone default unless it is given too');
    for (const weaker of [{ classification: 'confidential' }, { classification: 'internal' }, { privacy: 'green' }, { classification: 'public', privacy: 'green' }]) {
      assert.throws(() => note({ type: 'reference', zone: 'Finances', ...weaker, title: 'Loan summary', summary: 'Placeholder loan summary with the lender, the rate and the end date of the loan.' }), /Zone Finances requires at least classification restricted and privacy orange/, JSON.stringify(weaker));
    }
    assert.ok(!existsSync(join(vault, 'Finances', 'Loan summary.md')));
    assert.throws(() => note({ type: 'reference', zone: 'Nope', title: 'Lost note', summary: 'Placeholder note that names a zone this vault does not have at all.' }), /Unknown zone 'Nope'\. Zones: Admin, Health,/);
    const viaCli = run(['brain', 'new', '--type', 'reference', '--zone', 'Health', '--title', 'Allergy list', '--summary', 'Placeholder allergy list with each allergen and the reaction it causes.', '--source', 'test'], { env: { CAIRN_BRAIN: vault } });
    assert.equal(viaCli.status, 0, viaCli.stderr);
    assert.deepEqual(labels('Health/Allergy list.md'), ['restricted', 'orange']);

    // The owner and the owner's own agents (MCP on the owner's brain) read them.
    const all = await searchBrain(vault, 'vaccination', { readOnly: true });
    assert.ok(all.some((result) => result.path === health.rel), 'the owner finds the note in a terminal');
    const ownAgent = await searchBrain(vault, 'vaccination', { readOnly: true, mcp: true });
    assert.ok(ownAgent.some((result) => result.path === health.rel), 'the owner\'s agent reads it over MCP');
    assert.ok(getBrainNote(vault, health.rel, 'summary', '', { mcp: true }));
    // Orange and restricted still never cross: no read from another brain, no export, no share.
    for (const audience of ['public', 'internal']) {
      assert.equal(classificationGate({ path: health.rel, ...parseNote(readFileSync(join(vault, health.rel), 'utf8')) }, audience), 'restricted', `export and share to ${audience} skip it`);
    }
    for (const options of [{ audience: CROSS_BRAIN_AUDIENCE }, { mcp: true, audience: CROSS_BRAIN_AUDIENCE }]) {
      for (const query of ['vaccination', 'relative', 'budget', 'health', 'finances', 'family']) {
        const results = await searchBrain(vault, query, { readOnly: true, ...options });
        assert.deepEqual(results.filter((result) => RESTRICTED_ZONES.some((zone) => result.path.startsWith(`${zone}/`))), [], `${query} ${JSON.stringify(options)}`);
      }
      assert.throws(() => getBrainNote(vault, health.rel, 'summary', '', options), /Note not found/);
    }
    assert.deepEqual(lintVaultNotes(vault), [], 'the notes created above pass the lint');

    // Weakening a label inside a restricted zone is a lint finding (it could then cross brains).
    const file = join(vault, health.rel);
    writeFileSync(file, readFileSync(file, 'utf8').replace('classification: restricted', 'classification: internal').replace('privacy: orange', 'privacy: green'));
    const lint = run(['brain', 'lint', '--json'], { env: { CAIRN_BRAIN: vault } });
    assert.equal(lint.status, 2);
    assert.deepEqual(JSON.parse(lint.stdout).findings, [
      { code: 'ZONE_LABEL_WEAKER', severity: 'error', field: 'classification', path: health.rel },
      { code: 'ZONE_LABEL_WEAKER', severity: 'error', field: 'privacy', path: health.rel },
    ]);
  });
});

test('brain templates: a vault without zones ignores them: --zone is refused and note defaults are unchanged', () => {
  sandbox('nozones', (directory) => {
    const vault = join(directory, 'plain');
    assert.equal(run(['init', '--vault', vault, '--owner', 'Ada']).status, 0);
    const created = createBrainNote(vault, { type: 'person', title: 'Sample Colleague', summary: 'Placeholder person note for a colleague with a role and areas of expertise.' });
    assert.equal(created.rel, 'People/Sample Colleague.md');
    const { props } = parseNote(readFileSync(join(vault, created.rel), 'utf8'));
    assert.deepEqual([props.classification, props.privacy], ['restricted', 'orange']);
    assert.throws(() => createBrainNote(vault, { type: 'person', zone: 'People', title: 'Other Colleague', summary: 'Placeholder person note for another colleague with a role and expertise.' }), /declares no zones/);
    // A config whose zones key is damaged is read as "no zones", never as an error for the other readers.
    const configFile = join(vault, '_brain', 'config.json');
    writeFileSync(configFile, JSON.stringify({ ...JSON.parse(readFileSync(configFile, 'utf8')), zones: 'Health', template: 7 }));
    assert.deepEqual(loadVaultZones(vault), []);
    assert.equal(loadVaultTemplate(vault), null);
    assert.ok([...listNotes(vault)].length > 0);
    assert.deepEqual(lintVaultNotes(vault), []);
  });
});

test('a life brain created from its template routes as orange: over MCP it is proposed by its vocabulary, and its restricted zones stay out of other brains', async () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-life-route-'));
  try {
    const own = join(sandbox, 'own');
    const life = join(sandbox, 'life');
    assert.equal(run(['init', '--vault', own, '--owner', 'Ada', '--template', 'work']).status, 0);
    assert.equal(run(['init', '--vault', life, '--owner', 'Ada', '--template', 'life']).status, 0);
    // Its own CAIRN_HOME: adding a brain keeps a copy of the list there, never in the repository or ~/.cairn.
    const added = run(['brain', 'brains', 'add', 'life', '--kind', 'own', '--path', life, '--access', 'read'], { home: join(sandbox, 'home'), env: { CAIRN_BRAIN: own } });
    assert.equal(added.status, 0, added.stderr);
    assert.equal(readCard(life).card.privacyCeiling, 'orange');
    const health = readCard(life).card.zones.find((zone) => zone.folder === 'Health').vocabulary[0];
    assert.ok(routeQuestion(own, health, { surface: 'mcp' }).selected.some(({ id }) => id === 'life'), 'no longer explicit-only over MCP');
    assert.ok(routeQuestion(own, health).selected.some(({ id }) => id === 'life'), 'the owner at the CLI reaches it by its vocabulary');
    // Read as another brain, the restricted zones still return nothing.
    const note = createBrainNote(life, { source: ['test'], type: 'reference', zone: 'Health', title: 'Vaccination record', summary: 'Placeholder vaccination record listing each vaccine with its date and next booster.' });
    for (const options of [{ audience: CROSS_BRAIN_AUDIENCE }, { mcp: true, audience: CROSS_BRAIN_AUDIENCE }]) {
      const results = await searchBrain(life, 'vaccination', { readOnly: true, ...options });
      assert.ok(!results.some(({ path }) => path === note.rel), JSON.stringify(options));
    }
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('brain templates: init --template product creates eleven product zones that lint clean, route by their vocabulary and file each record type where it belongs', () => {
  sandbox('product', (directory) => {
    const vault = join(directory, 'product');
    const init = run(['init', '--template', 'product', '--vault', vault, '--owner', 'Ada', '--git']);
    assert.equal(init.status, 0, init.stderr);
    assert.match(init.stdout, /^Template: product 1\.0\.0 \(17 zones\)$/m);
    for (const zone of PRODUCT_ZONES) {
      const index = readFileSync(join(vault, zone, `${zone}.md`), 'utf8');
      for (const heading of ['What goes here', 'What does not', 'Writing it well', 'Notes']) assert.match(index, new RegExp(`^## ${heading}$`, 'm'), `${zone}: ${heading}`);
      assert.ok(index.includes(`![[Maps/Zones.base#${zone}]]`), `${zone} lists its notes`);
      assert.match(index, /^owner: "Ada"$/m);
    }
    for (const gone of ['Work', 'Knowledge', 'Systems', 'Teams', 'People']) assert.ok(!existsSync(join(vault, gone)), gone);

    const lint = run(['brain', 'lint', '--json'], { env: { CAIRN_BRAIN: vault } });
    assert.equal(lint.status, 0, lint.stdout);
    assert.deepEqual(JSON.parse(lint.stdout).findings, []);
    assert.deepEqual(scanDirectory(vault).findings, []);

    // Roles: a decision, a component, a milestone, a runbook and a maintainer land in their zone by default.
    const config = JSON.parse(readFileSync(join(vault, '_brain', 'config.json'), 'utf8'));
    assert.deepEqual(config.template, { id: 'product', version: '1.0.0' });
    assert.deepEqual(config.roles, {
      ...DEFAULT_ROLES, work: 'Roadmap', knowledge: 'Decisions', procedures: 'Procedures', systems: 'Components', people: 'Governance', teams: 'Governance',
    });
    assert.ok(config.zones.every((zone) => zone.classification === undefined), 'no zone lowers or raises the note defaults');

    // The card: every zone is routable, a routing word names one zone only, the ceiling is the note default.
    const card = JSON.parse(readFileSync(join(vault, '_brain', 'card.json'), 'utf8'));
    assert.deepEqual(normalizeCard(card).problems, []);
    assert.equal(card.privacyCeiling, 'orange');
    assert.deepEqual(card.zones.map((zone) => zone.folder), [...PRODUCT_ZONES, 'Inbox', 'Maps', 'Sources', 'Journal']);
    for (const zone of card.zones) assert.ok(zone.vocabulary.some((word) => card.vocabulary.includes(word)), `${zone.folder} is represented in the card vocabulary`);
    const words = card.zones.flatMap((zone) => zone.vocabulary);
    assert.equal(new Set(words.map((word) => word.toLowerCase())).size, words.length, 'a routing word names one zone only');

    // Obsidian: release and roadmap properties are typed; every Base names known properties and note types.
    const types = JSON.parse(readFileSync(join(vault, '.obsidian', 'types.json'), 'utf8'));
    assert.deepEqual(types, { types: { ...generateTypes().types, due: 'date', version: 'text', released: 'date' } });
    const known = new Set(Object.keys(types.types));
    for (const base of readdirSync(join(vault, 'Maps')).filter((file) => file.endsWith('.base'))) {
      const text = readFileSync(join(vault, 'Maps', base), 'utf8');
      for (const [, type] of text.matchAll(/\btype == "([^"]+)"/g)) assert.ok(NOTE_TYPES.includes(type), `${base}: ${type}`);
      for (const [, name] of text.matchAll(/^\s+(?:- |property: )([a-z_][a-z0-9_.]*)\s*$/gm)) {
        assert.ok(name.startsWith('file.') || known.has(name) || ['ASC', 'DESC'].includes(name), `${base}: property ${name}`);
      }
      for (const view of text.split(/^ {2}- type: /m).slice(1)) assert.match(view, /\n {4}(sort|groupBy):/, `${base}: sorted or grouped`);
    }
    const home = readFileSync(join(vault, 'Home.md'), 'utf8');
    for (const zone of PRODUCT_ZONES) assert.ok(home.includes(`[[${zone}/${zone}|`), `Home links the ${zone} index`);
    assert.doesNotMatch(home, /[^\x00-\x7f]/);

    // The example release is found by the Releases Base filter, and a decision filed without a zone lands in Decisions.
    const release = parseNote(readFileSync(join(vault, 'Releases', 'Example release 0.1.0.md'), 'utf8')).props;
    assert.equal(release.kind, 'release');
    assert.equal(release.version, '0.1.0');
    const note = createBrainNote(vault, { source: ['test'], type: 'decision', title: 'Use one record per decision', summary: 'Every product decision is one note with context, options, choice and consequences, superseded and never rewritten.' });
    assert.match(note.rel.replaceAll('\\', '/'), /^Decisions\//);
  });
});

test('brain templates: the product contract carries the recording rules and keeps third-party confidential content out', () => {
  const contract = readFileSync(join(TEMPLATES_ROOT, 'product', 'files', 'AGENTS.md'), 'utf8').replace(/\s+/g, ' ');
  for (const rule of ['Search before writing', 'Never rewrite an active decision', '`supersedes`', '`kind: release`', 'symptom, cause and verified fix', 'cairn brain log', 'Private packs and their content stay in their own repositories']) {
    assert.ok(contract.includes(rule), rule);
  }
  for (const zone of PRODUCT_ZONES) assert.ok(contract.includes(`\`${zone}/\``), zone);
  const files = walk(join(TEMPLATES_ROOT, 'product', 'files')).filter((file) => file.endsWith('.md'));
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    assert.doesNotMatch(text, /[^\x00-\x7f]/, relative(TEMPLATES_ROOT, file));
    const zone = relative(join(TEMPLATES_ROOT, 'product', 'files'), file).replaceAll('\\', '/').split('/');
    if (zone.length === 2 && PRODUCT_ZONES.includes(zone[0]) && zone[1] !== `${zone[0]}.md`) {
      assert.match(text, /^tags:\n {2}- example$/m, `${zone.join('/')} is marked as an example`);
      assert.match(text, /Placeholder content/);
    }
  }
});
