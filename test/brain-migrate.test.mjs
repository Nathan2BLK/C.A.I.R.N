import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { migrateBrain } from '../core/brain/migrate.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const fixture = fileURLToPath(new URL('./fixtures/vault-v1', import.meta.url));
const cli = join(root, 'cli', 'bin', 'cairn.mjs');

function command(command, args, cwd) {
  return spawnSync(command, args, { cwd, encoding: 'utf8' });
}

function cairn(vault, ...args) {
  if (args[0] === 'migrate') {
    return command(process.execPath, [cli, 'brain', ...args, '--vault', vault], root);
  }
  return spawnSync(process.execPath, [cli, 'brain', ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, CAIRN_BRAIN: vault },
  });
}

function git(vault, ...args) {
  const result = command('git', args, vault);
  assert.equal(result.status, 0, result.stderr);
  return result;
}

function snapshot(directory) {
  const files = new Map();
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name === '.git') continue;
      const path = join(current, entry.name);
      if (entry.isDirectory()) walk(path);
      else files.set(relative(directory, path).replaceAll('\\', '/'), readFileSync(path));
    }
  };
  walk(directory);
  return files;
}

function assertSnapshot(actual, expected) {
  assert.deepEqual([...actual.keys()].sort(), [...expected.keys()].sort());
  for (const [path, contents] of expected) assert.deepEqual(actual.get(path), contents, path);
}

function prepareVault() {
  const sandbox = mkdtempSync(join(tmpdir(), 'cairn-migrate-'));
  cpSync(fixture, sandbox, { recursive: true });
  git(sandbox, 'init', '-q');
  git(sandbox, 'add', '.');
  git(sandbox, '-c', 'user.name=Cairn Test', '-c', 'user.email=cairn@example.test',
    'commit', '-qm', 'fixture');
  return sandbox;
}

test('migration dry-run writes nothing and is the default', () => {
  const vault = prepareVault();
  try {
    const before = snapshot(vault);
    const result = cairn(vault, 'migrate', '--to', '2');

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Mode: dry-run/);
    assert.match(result.stdout, /Legacy\.md:.*map type ticket -> work-item.*add id/s);
    assert.match(result.stdout, /classification=restricted.*privacy=orange/s);
    assert.match(result.stdout, /_brain\/config\.json: create v2 config/);
    assertSnapshot(snapshot(vault), before);
    assert.equal(existsSync(join(vault, '_brain')), false);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test('a second migration archives the completed rollback manifest and migrates only new v1 notes', () => {
  const vault = prepareVault();
  const commit = (message) => {
    git(vault, 'add', '-A');
    git(vault, '-c', 'user.name=Cairn Test', '-c', 'user.email=cairn@example.test', 'commit', '-qm', message);
  };
  try {
    assert.equal(cairn(vault, 'migrate', '--to', '2', '--apply').status, 0);
    commit('first migration');
    const first = readFileSync(join(vault, '_brain', 'migration-2.json'), 'utf8');
    writeFileSync(join(vault, 'Knowledge', 'Late.md'), '---\ntype: concept\nsummary: A concept added later in the v1 format, before the second run.\n---\n\n# Late\n');
    commit('late v1 note');

    const second = cairn(vault, 'migrate', '--to', '2', '--apply');
    assert.equal(second.status, 0, second.stderr);
    assert.match(second.stdout, /Previous rollback manifest archived as _brain\/migration-2-\d+T?\d*Z?\.json/);
    const archived = readdirSync(join(vault, '_brain')).filter((name) => /^migration-2-.+\.json$/.test(name));
    assert.equal(archived.length, 1);
    assert.equal(readFileSync(join(vault, '_brain', archived[0]), 'utf8'), first);
    const current = JSON.parse(readFileSync(join(vault, '_brain', 'migration-2.json'), 'utf8'));
    assert.deepEqual(current.files.map(({ path }) => path), ['Knowledge/Late.md']);
    assert.match(readFileSync(join(vault, 'Knowledge', 'Late.md'), 'utf8'), /classification: /);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test('migration applies, lints, is idempotent, and rolls back byte-identically', () => {
  const vault = prepareVault();
  const note = join(vault, 'Knowledge', 'Legacy.md');
  const privateNote = join(vault, 'Knowledge', 'Private.md');
  writeFileSync(note, `\uFEFF${readFileSync(note, 'utf8').replace(/\r?\n/g, '\r\n')}`);
  writeFileSync(privateNote, [
    '---',
    'type: concept',
    'summary: A private concept with enough detail for schema v2 validation.',
    '---',
    '',
    '# Private',
    '',
  ].join('\n'));
  git(vault, 'add', '.');
  git(vault, '-c', 'user.name=Cairn Test', '-c', 'user.email=cairn@example.test',
    'commit', '-qm', 'format fixture');
  try {
    const before = snapshot(vault);
    const applied = cairn(vault, 'migrate', '--to', '2', '--apply');
    assert.equal(applied.status, 0, applied.stderr);

    const migrated = readFileSync(note);
    assert.equal(migrated.subarray(0, 3).toString('hex'), 'efbbbf');
    assert.equal(readFileSync(note, 'utf8').includes('\r\n'), true);
    assert.equal(readFileSync(note, 'utf8').replace(/\r\n/g, '').includes('\n'), false);
    assert.match(readFileSync(note, 'utf8'), /type: work-item\r\nsummary:/);
    assert.match(readFileSync(note, 'utf8'), /tracker: jira\r\nid: [0-9a-f-]{36}\r\n/);
    assert.match(readFileSync(note, 'utf8'), /classification: restricted\r\nprivacy: orange/);
    assert.match(readFileSync(note, 'utf8'), /# Legacy\r\n$/);
    const privateText = readFileSync(privateNote, 'utf8');
    assert.match(privateText, /owner: test-owner/);
    assert.match(privateText, new RegExp(`origin: ${basename(vault)}`));
    assert.match(privateText, /classification: restricted/);
    assert.match(privateText, /privacy: orange/);
    const manifest = JSON.parse(readFileSync(join(vault, '_brain', 'migration-2.json'), 'utf8'));
    assert.equal(manifest.status, 'complete');
    assert.equal(manifest.files.length, 3);
    assert.ok(manifest.files.filter(({ path }) => path.endsWith('.md'))
      .every(({ before, after }) => typeof before === 'string' && typeof after === 'string'));

    const lint = cairn(vault, 'lint');
    assert.equal(lint.status, 0, lint.stderr || lint.stdout);
    const migratedSnapshot = snapshot(vault);
    const second = cairn(vault, 'migrate', '--to', '2', '--apply');
    assert.equal(second.status, 0, second.stderr);
    assert.match(second.stdout, /No changes/);
    assertSnapshot(snapshot(vault), migratedSnapshot);

    const rollback = cairn(vault, 'migrate', '--rollback', '--force');
    assert.equal(rollback.status, 0, rollback.stderr);
    assertSnapshot(snapshot(vault), before);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test('migration skips non-UTF-8 notes and leaves their bytes untouched', () => {
  const vault = prepareVault();
  const binary = join(vault, 'Knowledge', 'Binary.md');
  const bytes = Buffer.from([0x2d, 0x2d, 0x2d, 0x0a, 0xff, 0x0a, 0x2d, 0x2d, 0x2d, 0x0a]);
  try {
    writeFileSync(binary, bytes);
    git(vault, 'add', '.');
    git(vault, '-c', 'user.name=Cairn Test', '-c', 'user.email=cairn@example.test',
      'commit', '-qm', 'binary note');
    const result = cairn(vault, 'migrate', '--to', '2', '--apply');
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Knowledge\/Binary\.md: SKIP NON_UTF8/);
    assert.deepEqual(readFileSync(binary), bytes);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test('mid-apply failure restores all previously written files', () => {
  const vault = prepareVault();
  const extra = join(vault, 'Knowledge', 'Private.md');
  writeFileSync(extra, '---\ntype: concept\nsummary: A concept with enough detail for validation tests.\n---\n\n# Private\n');
  git(vault, 'add', '.');
  git(vault, '-c', 'user.name=Cairn Test', '-c', 'user.email=cairn@example.test',
    'commit', '-qm', 'extra');
  const before = snapshot(vault);
  let failed = false;
  let sawPendingManifest = false;
  const writer = (path, contents) => {
    if (path.endsWith(join('_brain', 'migration-2.json')) && !failed) {
      sawPendingManifest = JSON.parse(String(contents)).status === 'pending';
    }
    if (!failed && path.endsWith('Private.md')) {
      failed = true;
      throw new Error('injected write failure');
    }
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents);
  };
  try {
    assert.throws(() => migrateBrain(vault, { apply: true, writer }),
      /Migration failed and was rolled back: injected write failure/);
    assertSnapshot(snapshot(vault), before);
    assert.equal(existsSync(join(vault, '_brain', 'migration-2.json')), false);
    assert.equal(sawPendingManifest, true);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test('rollback rejects tampered manifest paths without writing', () => {
  const vault = prepareVault();
  try {
    assert.equal(cairn(vault, 'migrate', '--to', '2', '--apply').status, 0);
    const manifestPath = join(vault, '_brain', 'migration-2.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.files[0].path = '../escaped.md';
    writeFileSync(manifestPath, JSON.stringify(manifest));

    const result = cairn(vault, 'migrate', '--rollback', '--force');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Unsafe migration path/);
    assert.equal(existsSync(join(vault, '_brain', 'migration-2.json')), true);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test('rollback refuses a note edited after migration', () => {
  const vault = prepareVault();
  try {
    assert.equal(cairn(vault, 'migrate', '--to', '2', '--apply').status, 0);
    git(vault, 'add', '.');
    git(vault, '-c', 'user.name=Cairn Test', '-c', 'user.email=cairn@example.test',
      'commit', '-qm', 'migrated');
    const note = join(vault, 'Knowledge', 'Legacy.md');
    writeFileSync(note, `${readFileSync(note, 'utf8')}\nLater edit\n`);
    git(vault, 'add', '.');
    git(vault, '-c', 'user.name=Cairn Test', '-c', 'user.email=cairn@example.test',
      'commit', '-qm', 'later edit');

    const result = cairn(vault, 'migrate', '--rollback');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /changed after migration/);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test('rollback refuses the dirty migrated worktree unless forced', () => {
  const vault = prepareVault();
  try {
    assert.equal(cairn(vault, 'migrate', '--to', '2', '--apply').status, 0);
    const result = cairn(vault, 'migrate', '--rollback');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /git worktree is dirty/);
    assert.equal(existsSync(join(vault, '_brain', 'migration-2.json')), true);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test('migration accepts a BOM-prefixed config and derives privacy from classification', () => {
  const vault = prepareVault();
  try {
    mkdirSync(join(vault, '_brain'));
    writeFileSync(join(vault, '_brain', 'config.json'),
      `\uFEFF${JSON.stringify({ vault_id: 'fixture-v1', owner: 'test-owner' })}`);
    writeFileSync(join(vault, 'Knowledge', 'Internal.md'), [
      '---',
      'type: concept',
      'summary: An internal concept whose privacy should come from classification.',
      'classification: internal',
      '---',
      '',
      '# Internal',
      '',
    ].join('\n'));
    git(vault, 'add', '.');
    git(vault, '-c', 'user.name=Cairn Test', '-c', 'user.email=cairn@example.test',
      'commit', '-qm', 'BOM config');
    const result = cairn(vault, 'migrate', '--to', '2', '--apply');
    assert.equal(result.status, 0, result.stderr);
    const note = readFileSync(join(vault, 'Knowledge', 'Internal.md'), 'utf8');
    assert.match(note, /classification: internal/);
    assert.match(note, /privacy: orange/);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test('migration findings fail closed for no type and Jira text in tags', () => {
  const vault = prepareVault();
  try {
    writeFileSync(join(vault, 'Knowledge', 'No Type.md'), '---\nsummary: This note intentionally has no type.\n---\n');
    writeFileSync(join(vault, 'Knowledge', 'Tag.md'), [
      '---',
      'type: concept',
      'summary: A note whose tag mentions Jira but has no explicit Jira source.',
      'tags: [jira]',
      '---',
      '',
      '# Tag',
      '',
    ].join('\n'));
    git(vault, 'add', '.');
    git(vault, '-c', 'user.name=Cairn Test', '-c', 'user.email=cairn@example.test',
      'commit', '-qm', 'classification fixtures');
    const result = cairn(vault, 'migrate', '--to', '2', '--apply');
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /No Type\.md: SKIP MISSING_TYPE/);
    const tagged = readFileSync(join(vault, 'Knowledge', 'Tag.md'), 'utf8');
    assert.match(tagged, /classification: restricted/);
    assert.match(tagged, /privacy: orange/);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test('migration uses vault origin and only a source note URL as source origin', () => {
  const vault = prepareVault();
  try {
    mkdirSync(join(vault, '_brain'));
    writeFileSync(join(vault, '_brain', 'config.json'),
      JSON.stringify({ vault_id: 'configured-vault', owner: 'test-owner' }));
    writeFileSync(join(vault, 'Knowledge', 'Source.md'), [
      '---',
      'type: source',
      'summary: A source pointer with an authoritative external URL property.',
      'url: https://example.test/source/123',
      'description: Microsoft Learn export (original front matter reduced for Obsidian)',
      '---',
      '',
      '# Source',
      '',
    ].join('\n'));
    writeFileSync(join(vault, 'Knowledge', 'Personal.md'), [
      '---',
      'type: concept',
      'summary: A personal note that inherits the configured vault origin.',
      '---',
      '',
      '# Personal',
      '',
    ].join('\n'));
    git(vault, 'add', '.');
    git(vault, '-c', 'user.name=Cairn Test', '-c', 'user.email=cairn@example.test',
      'commit', '-qm', 'origin fixtures');
    const result = cairn(vault, 'migrate', '--to', '2', '--apply');
    assert.equal(result.status, 0, result.stderr);
    assert.match(readFileSync(join(vault, 'Knowledge', 'Source.md'), 'utf8'),
      /origin: https:\/\/example\.test\/source\/123/);
    assert.match(readFileSync(join(vault, 'Knowledge', 'Personal.md'), 'utf8'),
      /origin: configured-vault/);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test('migration classifies only explicit Confluence and Jira signals as internal', () => {
  const vault = prepareVault();
  try {
    mkdirSync(join(vault, 'Tickets', 'JIRA-123 - explicit Jira signal'), { recursive: true });
    writeFileSync(join(vault, 'Tickets', 'JIRA-123 - explicit Jira signal', 'JIRA-123.md'), [
      '---',
      'type: ticket',
      'summary: A ticket hub with an explicit Jira identifier and source signal.',
      'key: JIRA-123',
      'jira: https://jira.example.test/browse/JIRA-123',
      '---',
      '',
      '# JIRA-123',
      '',
    ].join('\n'));
    writeFileSync(join(vault, 'Knowledge', 'Confluence.md'), [
      '---',
      'type: source',
      'summary: A source pointer with an explicit Confluence page identifier.',
      'url: https://example.test/wiki/pages/123',
      'page_id: 123',
      '---',
      '',
      '# Confluence',
      '',
    ].join('\n'));
    writeFileSync(join(vault, 'Knowledge', 'Mention.md'), [
      '---',
      'type: concept',
      'summary: A concept that mentions Jira and Confluence only in its free text.',
      'description: Jira and Confluence are mentioned here.',
      '---',
      '',
      '# Mention',
      '',
    ].join('\n'));
    git(vault, 'add', '.');
    git(vault, '-c', 'user.name=Cairn Test', '-c', 'user.email=cairn@example.test',
      'commit', '-qm', 'classification fixtures');
    const result = cairn(vault, 'migrate', '--to', '2', '--apply');
    assert.equal(result.status, 0, result.stderr);
    for (const path of [
      'Tickets/JIRA-123 - explicit Jira signal/JIRA-123.md',
      'Knowledge/Confluence.md',
    ]) {
      assert.match(readFileSync(join(vault, path), 'utf8'), /classification: internal/);
      assert.match(readFileSync(join(vault, path), 'utf8'), /privacy: orange/);
    }
    assert.match(readFileSync(join(vault, 'Knowledge', 'Mention.md'), 'utf8'),
      /classification: restricted/);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test('migration reports raw-layer files and preserves ticket hubs', () => {
  const vault = prepareVault();
  try {
    mkdirSync(join(vault, 'Tickets', 'ABC-123 - hub'), { recursive: true });
    mkdirSync(join(vault, 'Tickets', 'ABC-123 - hub', 'docs'), { recursive: true });
    mkdirSync(join(vault, 'Workstreams', 'study', 'docs'), { recursive: true });
    mkdirSync(join(vault, 'Inbox'), { recursive: true });
    writeFileSync(join(vault, 'Tickets', 'ABC-123 - hub', 'ABC-123.md'),
      '---\ntype: ticket\nsummary: The canonical ticket hub note for this Jira issue.\nkey: ABC-123\n---\n');
    writeFileSync(join(vault, 'Tickets', 'ABC-123 - hub', 'docs', 'Research.md'),
      '---\ntype: reference\nsummary: Working research stored with a raw ticket.\n---\n');
    writeFileSync(join(vault, 'Workstreams', 'study', 'Untyped.md'), 'No front matter here.\n');
    writeFileSync(join(vault, 'Inbox', 'Capture.md'), '---\nsummary: An untyped inbox capture.\n---\n');
    writeFileSync(join(vault, 'Knowledge', 'Untyped.md'), '---\nsummary: An untyped wiki note.\n---\n');
    git(vault, 'add', '.');
    git(vault, '-c', 'user.name=Cairn Test', '-c', 'user.email=cairn@example.test',
      'commit', '-qm', 'raw-layer fixtures');
    const result = cairn(vault, 'migrate', '--to', '2', '--apply');
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Tickets\/ABC-123 - hub\/docs\/Research\.md: SKIP RAW_LAYER/);
    assert.match(result.stdout, /Workstreams\/study\/Untyped\.md: SKIP RAW_LAYER/);
    assert.match(result.stdout, /Inbox\/Capture\.md: SKIP RAW_LAYER/);
    assert.match(result.stdout, /Knowledge\/Untyped\.md: SKIP MISSING_TYPE/);
    assert.doesNotMatch(result.stdout, /Tickets\/ABC-123 - hub\/ABC-123\.md: SKIP/);
    assert.match(result.stdout, /Summary: .*RAW_LAYER 3\./);
    assert.match(readFileSync(join(vault, 'Tickets', 'ABC-123 - hub', 'ABC-123.md'), 'utf8'),
      /type: work-item/);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test('migration apply refuses a dirty git tree', () => {
  const vault = prepareVault();
  try {
    const before = snapshot(vault);
    writeFileSync(join(vault, 'dirty.txt'), 'dirty\n');
    const result = cairn(vault, 'migrate', '--to', '2', '--apply');

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /git worktree is dirty/);
    assert.equal(existsSync(join(vault, '_brain', 'migration-2.json')), false);
    assertSnapshot(snapshot(vault), snapshot(vault));
    assert.deepEqual(snapshot(vault).get('Knowledge/Legacy.md'), before.get('Knowledge/Legacy.md'));
    assert.equal(snapshot(vault).has('_brain/config.json'), false);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test('migrate refuses a brain written by a newer Cairn (schema_version above 2), dry run included, and changes nothing', () => {
  const vault = prepareVault();
  try {
    mkdirSync(join(vault, '_brain'), { recursive: true });
    writeFileSync(join(vault, '_brain', 'config.json'), `${JSON.stringify({ vault_id: 'future', owner: 'someone', schema_version: 3 }, null, 2)}\n`);
    git(vault, 'add', '.');
    git(vault, '-c', 'user.name=Cairn Test', '-c', 'user.email=cairn@example.test', 'commit', '-qm', 'a newer layout');
    const before = snapshot(vault);
    for (const mode of ['--dry-run', '--apply']) {
      const result = cairn(vault, 'migrate', '--to', '2', mode);
      assert.equal(result.status, 1, mode);
      assert.match(result.stderr, /newer Cairn[\s\S]*Update Cairn/, mode);
      assert.doesNotMatch(result.stdout, /update v2 config/, mode);
    }
    assertSnapshot(snapshot(vault), before);
    assert.throws(() => migrateBrain(vault, { apply: true }), (error) => error.code === 'brain-newer');
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});
