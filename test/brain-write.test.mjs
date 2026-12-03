import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { parseNote } from '../core/brain/frontmatter.mjs';

const cli = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));

function makeVault() {
  const vault = mkdtempSync(join(tmpdir(), 'cairn-brain-write-'));
  mkdirSync(join(vault, '_brain'), { recursive: true });
  writeFileSync(join(vault, '_brain', 'config.json'), JSON.stringify({
    vault_id: 'fixture-vault',
    owner: 'fixture-owner',
    schema_version: 2,
  }));
  return vault;
}

function run(vault, ...args) {
  return spawnSync(process.execPath, [cli, 'brain', ...args], {
    encoding: 'utf8',
    env: { ...process.env, CAIRN_BRAIN: vault },
  });
}

function snapshot(vault) {
  const files = new Map();
  function walk(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk(path);
      else files.set(path.slice(vault.length + 1), readFileSync(path));
    }
  }
  walk(vault);
  return files;
}

test('brain new places and validates a note, then writes both time-layer logs', () => {
  const vault = makeVault();
  try {
    const result = run(vault, 'new',
      '--type', 'procedure',
      '--title', 'Safe deploy process',
      '--summary', 'A repeatable deployment process for safely validating and rolling back changes.',
      '--source', '[[Release procedure source]]',
      '--topic', 'Operations');
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Created Procedures\/Safe deploy process\.md \[[0-9a-f]{8}\]/);

    const note = readFileSync(join(vault, 'Procedures', 'Safe deploy process.md'), 'utf8');
    const parsed = parseNote(note);
    assert.equal(parsed.props.owner, 'fixture-owner');
    assert.equal(parsed.props.origin, 'fixture-vault');
    assert.equal(parsed.props.visibility, 'personal');
    assert.equal(parsed.props.classification, 'restricted');
    assert.equal(parsed.props.privacy, 'red');
    assert.deepEqual(parsed.props.topics, ['[[Operations]]']);
    assert.deepEqual(parsed.props.sources, ['[[Release procedure source]]']);
    assert.match(readFileSync(join(vault, 'log.md'), 'utf8'), /new \| \[\[Safe deploy process\]\]/);
    const journal = readdirSync(join(vault, 'Journal'));
    assert.equal(journal.length, 1);
    assert.match(readFileSync(join(vault, 'Journal', journal[0]), 'utf8'), /Safe deploy process/);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test('brain new refuses exact and near duplicates unless forced', () => {
  const vault = makeVault();
  try {
    const args = [
      'new', '--type', 'concept', '--title', 'Azure SQL connectivity',
      '--summary', 'How Azure SQL connectivity is established for application services.',
      '--source', 'https://example.test/connectivity',
    ];
    assert.equal(run(vault, ...args).status, 0);
    const duplicate = run(vault, 'new', '--type', 'concept', '--title', 'Azure SQL connection',
      '--summary', 'How Azure SQL connectivity works for application services.',
      '--source', 'https://example.test/second');
    assert.notEqual(duplicate.status, 0);
    assert.match(duplicate.stderr, /Possible duplicate/);
    assert.equal(readdirSync(join(vault, 'Knowledge')).length, 1);
    assert.equal(run(vault, ...args, '--force').status, 0);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test('secret refusal never writes and never includes the supplied value', () => {
  const vault = makeVault();
  try {
    const secret = 'ghp_abcdefghijklmnopqrstuvwxyz1234567890';
    const before = snapshot(vault);
    const result = run(vault, 'new', '--type', 'reference', '--title', 'Credentials',
      '--summary', 'A reference explaining where automation credentials are managed safely.',
      '--source', secret);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Refused: content looks like a GitHub token/);
    assert.doesNotMatch(`${result.stdout}${result.stderr}`, new RegExp(secret));
    assert.deepEqual(snapshot(vault), before);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test('brain updates reject explicit notes under _brain', () => {
  const vault = makeVault();
  try {
    writeFileSync(join(vault, '_brain', 'Private.md'), '# Private\n');
    const result = run(vault, 'append', '_brain/Private.md', '--text', 'Nope');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Note not found/);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test('classification labels default closed and explicit valid labels are retained', () => {
  const vault = makeVault();
  try {
    const closed = run(vault, 'new', '--type', 'concept', '--title', 'Closed labels',
      '--summary', 'A concept record used to verify that write paths default to closed labels.',
      '--source', 'https://example.test/closed');
    assert.equal(closed.status, 0, closed.stderr);
    const open = run(vault, 'new', '--type', 'concept', '--title', 'Public labels',
      '--summary', 'A concept record used to verify explicitly public sensitivity labels.',
      '--source', 'https://example.test/public', '--classification', 'public',
      '--visibility', 'department');
    assert.equal(open.status, 0, open.stderr);
    const closedProps = parseNote(readFileSync(join(vault, 'Knowledge', 'Closed labels.md'), 'utf8')).props;
    const openProps = parseNote(readFileSync(join(vault, 'Knowledge', 'Public labels.md'), 'utf8')).props;
    assert.deepEqual(
      [closedProps.classification, closedProps.privacy, closedProps.visibility],
      ['restricted', 'red', 'personal'],
    );
    assert.deepEqual(
      [openProps.classification, openProps.privacy, openProps.visibility],
      ['public', 'green', 'department'],
    );
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test('set, append, and link update properties and preserve BOM and CRLF', () => {
  const vault = makeVault();
  try {
    mkdirSync(join(vault, 'Knowledge'), { recursive: true });
    mkdirSync(join(vault, 'Maps'), { recursive: true });
    const notePath = join(vault, 'Knowledge', 'Target.md');
    writeFileSync(notePath, '\uFEFF' + [
      '---',
      'id: 018f1234-1234-7000-8000-123456789abc',
      'type: concept',
      'summary: A concept note long enough to pass the schema validation requirements.',
      'owner: fixture-owner',
      'origin: fixture-vault',
      'visibility: personal',
      'classification: restricted',
      'privacy: red',
      'sources: [https://example.test/source]',
      '---',
      '',
      '# Target',
      '',
      '## Details',
      '',
      'Initial detail.',
      '',
    ].join('\r\n'));
    writeFileSync(join(vault, 'Maps', 'Operations.md'), [
      '---',
      'id: 018f1234-1234-7000-8000-123456789abd',
      'type: topic',
      'summary: A map of notes concerning repeatable operations and reliable support.',
      'owner: fixture-owner',
      'origin: fixture-vault',
      'visibility: personal',
      'classification: restricted',
      'privacy: red',
      '---',
      '',
      '# Operations',
      '',
      '## Overview',
      '',
    ].join('\n'));

    assert.equal(run(vault, 'set', 'Target', 'confidence=high').status, 0);
    assert.equal(run(vault, 'append', 'Target', '--section', 'Details',
      '--text', 'A second detail.').status, 0);
    assert.equal(run(vault, 'link', 'Target', 'Operations').status, 0);

    const bytes = readFileSync(notePath);
    assert.equal(bytes.subarray(0, 3).toString('hex'), 'efbbbf');
    const text = bytes.toString('utf8');
    assert.equal(text.includes('\r\n'), true);
    assert.equal(text.replace(/\r\n/g, '').includes('\n'), false);
    const props = parseNote(text).props;
    assert.equal(props.confidence, 'high');
    assert.deepEqual(props.topics, ['[[Operations]]']);
    assert.match(text, /Initial detail\.\r\nA second detail\./);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test('invalid updates leave all files byte-identical and no temp files remain', () => {
  const vault = makeVault();
  try {
    assert.equal(run(vault, 'new', '--type', 'reference', '--title', 'Atomic',
      '--summary', 'A reference note used to verify atomic validation before any file replacement.',
      '--source', 'https://example.test/atomic').status, 0);
    const before = snapshot(vault);
    const result = run(vault, 'set', 'Atomic', 'summary=short');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /INVALID_SUMMARY_LENGTH/);
    assert.deepEqual(snapshot(vault), before);
    assert.equal([...snapshot(vault).keys()].some((path) => path.endsWith('.tmp')), false);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});
