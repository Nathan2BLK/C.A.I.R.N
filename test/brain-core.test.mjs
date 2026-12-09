import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { DEFAULT_ROLES, findVault, loadVaultConfig } from '../core/brain/config.mjs';
import { parseNote, serializeNote } from '../core/brain/frontmatter.mjs';
import { displayId, isUuidv7, uuidv7 } from '../core/brain/id.mjs';
import { validateNote } from '../core/brain/validate.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const fixtures = fileURLToPath(new URL('./fixtures', import.meta.url));
const cli = join(root, 'cli', 'bin', 'cairn.mjs');
const validProps = parseNote(readFileSync(join(fixtures, 'vault-v2', 'Knowledge', 'Valid.md'), 'utf8')).props;

function fixtureHash(directory) {
  const hash = createHash('sha256');
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) walk(path);
      else {
        hash.update(path.slice(directory.length));
        hash.update(readFileSync(path));
      }
    }
  };
  walk(directory);
  return hash.digest('hex');
}

function runBrain(vault, ...args) {
  return spawnSync(process.execPath, [cli, 'brain', ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, CAIRN_BRAIN: vault },
  });
}

test('frontmatter round-trips BOM and CRLF input', () => {
  const input = '\uFEFF---\r\nid: abc\r\ntags: [one, "two, three"]\r\naliases:\r\n  - Alias\r\n---\r\n\r\n# Body\r\n';
  const parsed = parseNote(input);
  assert.equal(parsed.hasFm, true);
  assert.deepEqual(parsed.props.tags, ['one', 'two, three']);
  const reparsed = parseNote(serializeNote(parsed.props, parsed.body));
  assert.deepEqual(reparsed.props, parsed.props);
  assert.equal(reparsed.body, '# Body\n');
});

test('UUIDv7 has version and variant bits, orders, and has a short display id', () => {
  const first = uuidv7(1_700_000_000_000);
  const second = uuidv7(1_700_000_000_001);
  assert.equal(isUuidv7(first), true);
  assert.equal(first[14], '7');
  assert.match(first[19], /[89ab]/);
  assert.ok(first < second);
  assert.equal(displayId(first), first.slice(-8));
});

test('findVault prefers the environment and walks upward, otherwise null', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-vault-'));
  try {
    const nested = join(sandbox, 'vault', 'one', 'two');
    mkdirSync(join(sandbox, 'vault', '_brain'), { recursive: true });
    mkdirSync(nested, { recursive: true });
    writeFileSync(join(sandbox, 'vault', '_brain', 'config.json'), '{}');
    // A user config that names a vault must not leak into the lookup: CAIRN_HOME points at a folder with none.
    const hermetic = { CAIRN_HOME: join(sandbox, 'no-config') };
    assert.equal(findVault(nested, hermetic), join(sandbox, 'vault'));
    assert.equal(findVault(nested, { ...hermetic, CAIRN_BRAIN: nested }), nested);
    assert.equal(findVault(join(sandbox, 'missing'), hermetic), null);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('vault config uses defaults but rejects removal of a required role', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-config-'));
  try {
    assert.deepEqual(loadVaultConfig(sandbox).roles, DEFAULT_ROLES);
    mkdirSync(join(sandbox, '_brain'));
    const roles = { ...DEFAULT_ROLES };
    delete roles.people;
    writeFileSync(join(sandbox, '_brain', 'config.json'), JSON.stringify({ roles }));
    assert.throws(() => loadVaultConfig(sandbox), /removes required role.*people/i);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('validator reports required, enum, summary, and v1 type failures', () => {
  const missing = validateNote({ ...validProps, id: undefined });
  assert.ok(missing.some((finding) => finding.code === 'MISSING_REQUIRED' && finding.field === 'id'));
  assert.ok(validateNote({ ...validProps, visibility: 'public' }).some((finding) => finding.code === 'INVALID_ENUM'));
  assert.ok(validateNote({ ...validProps, summary: 'short' }).some((finding) =>
    finding.code === 'INVALID_SUMMARY_LENGTH'));
  assert.ok(validateNote({ ...validProps, type: 'ticket' }).some((finding) =>
    finding.code === 'INVALID_ENUM' && finding.field === 'type'));
});

test('brain lint --json accepts v2 and returns stable v1 codes without editing fixtures', () => {
  const fixtureRoot = resolve(fixtures);
  const before = fixtureHash(fixtureRoot);
  try {
    const clean = runBrain(join(fixtures, 'vault-v2'), 'lint', '--json');
    assert.equal(clean.status, 0, clean.stderr);
    assert.deepEqual(JSON.parse(clean.stdout), { schemaVersion: 1, findings: [] });

    const legacy = runBrain(join(fixtures, 'vault-v1'), 'lint', '--json');
    assert.equal(legacy.status, 2, legacy.stderr);
    const report = JSON.parse(legacy.stdout);
    assert.equal(report.schemaVersion, 1);
    assert.deepEqual(
      [...new Set(report.findings.map(({ code }) => code))],
      ['VAULT_NOT_V2', 'MISSING_REQUIRED', 'INVALID_ENUM'],
    );
  } finally {
    assert.equal(fixtureHash(fixtureRoot), before);
  }
});

test('brain lint --json reports invalid summary length in a v1 vault', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-short-summary-'));
  try {
    mkdirSync(join(sandbox, 'Knowledge'), { recursive: true });
    writeFileSync(join(sandbox, 'Knowledge', 'Short.md'), `---
type: concept
summary: Too short
---

# Short
`);
    const result = runBrain(sandbox, 'lint', '--json');
    assert.equal(result.status, 2, result.stderr);
    const findings = JSON.parse(result.stdout).findings;
    assert.ok(findings.some(({ code, path, field }) =>
      code === 'INVALID_SUMMARY_LENGTH' && path === 'Knowledge/Short.md' && field === 'summary'));
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('brain lint exempts raw-layer files by default but can include them', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-raw-lint-'));
  try {
    mkdirSync(join(sandbox, 'Tickets', 'ABC-1 - ticket'), { recursive: true });
    mkdirSync(join(sandbox, 'Workstreams', 'study'), { recursive: true });
    writeFileSync(join(sandbox, 'Tickets', 'ABC-1 - ticket', 'ABC-1.md'),
      '---\ntype: ticket\nsummary: A hub that lint should continue to validate.\n---\n');
    writeFileSync(join(sandbox, 'Workstreams', 'study', 'Capture.md'),
      '---\nsummary: Raw workstream capture has deliberately invalid front matter.\n---\n');
    const defaultLint = runBrain(sandbox, 'lint', '--json');
    const findings = JSON.parse(defaultLint.stdout).findings;
    assert.ok(!findings.some(({ path }) => path === 'Workstreams/study/Capture.md'));
    assert.ok(findings.some(({ path }) => path === 'Tickets/ABC-1 - ticket/ABC-1.md'));

    const includeRaw = runBrain(sandbox, 'lint', '--include-raw', '--json');
    assert.ok(JSON.parse(includeRaw.stdout).findings.some(({ path }) =>
      path === 'Workstreams/study/Capture.md'));
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('workstream hub notes are indexed like ticket hubs, their working docs stay raw', async () => {
  const { isRawLayerFile } = await import('../core/brain/vault.mjs');
  assert.equal(isRawLayerFile('Workstreams/Study/Study.md', { type: 'workstream' }), false);
  assert.equal(isRawLayerFile('Workstreams/Study/docs/Plan.md', { type: 'workstream' }), true);
  assert.equal(isRawLayerFile('Workstreams/Study/Notes.md', { type: 'workstream' }), true);
  assert.equal(isRawLayerFile('Workstreams/Study/Study.md', {}), true);
});

test('every vault-contract note type is indexable at its documented location', async () => {
  const { isEligibleNote } = await import('../core/brain/retrieval.mjs');
  // Mirrors the "Note types" table of the vault contract; a new exclusion rule must keep these indexable.
  const canonical = {
    ticket: ['Tickets/ABC-1 - Title/ABC-1.md', 'Tickets/ABC-1 - Epic/ABC-2 - Story/ABC-2.md'],
    workstream: ['Workstreams/Sheriff/Sheriff.md'],
    decision: ['Knowledge/Use SQL.md'],
    gotcha: ['Knowledge/DNS cache.md'],
    concept: ['Knowledge/Failover.md'],
    reference: ['Knowledge/Endpoints.md'],
    procedure: ['Procedures/Restore.md'],
    system: ['Systems/Cairn.md'],
    team: ['Teams/Data.md'],
    person: ['People/Ann.md'],
    topic: ['Maps/Azure SQL.md'],
    source: ['Sources/Confluence/Page.md'],
  };
  for (const [type, paths] of Object.entries(canonical)) {
    for (const path of paths) assert.equal(isEligibleNote(path, { type }), true, `${type} at ${path}`);
  }
});
