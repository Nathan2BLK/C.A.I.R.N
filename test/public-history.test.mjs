// The public history rebuild (scripts/rebuild-public-history.mjs): its version list matches the
// changelog, and the cleaning drops, rewrites and adds files before the leak guard looks.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { cleanSnapshot, fakeAwareSecretScan, loadRules } from '../scripts/rebuild-public-history.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

test('public history: every version has its changelog date and a commit', () => {
  const { history } = loadRules();
  const changelog = readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8');
  assert.match(history.author, /^.+ <\d+\+[A-Za-z0-9-]+@users\.noreply\.github\.com>$/, 'a no-reply author address');
  for (const { version, date, commit } of history.versions) {
    assert.ok(changelog.includes(`## [${version}] - ${date}`), `${version} ${date} is in CHANGELOG.md`);
    assert.match(commit, /^[0-9a-f]{7,40}$/);
  }
  for (const name of history.add) assert.ok(existsSync(join(ROOT, name)), name);
});

test('public history: a snapshot is dropped, rewritten and checked against the terms', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cairn-history-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'packs', 'acme'), { recursive: true });
  mkdirSync(join(dir, 'docs-site', 'dist'), { recursive: true });
  writeFileSync(join(dir, 'packs', 'acme', 'pack.json'), '{}');
  writeFileSync(join(dir, 'docs-site', 'dist', 'index.html'), 'Acme');
  writeFileSync(join(dir, 'README.md'), 'Built at Acme Corp for acme-tools.\n');
  writeFileSync(join(dir, 'other.md'), 'Still names acme.\n');
  const rules = { dropPaths: ['docs-site/dist/**', 'packs/acme/**'], replace: [['Acme Corp', 'Example Org'], ['acme-tools', 'example-tools']], terms: ['acme'], add: ['LICENSE'], root: ROOT };
  const findings = cleanSnapshot(dir, rules);
  assert.equal(existsSync(join(dir, 'packs', 'acme', 'pack.json')), false);
  assert.equal(existsSync(join(dir, 'docs-site', 'dist', 'index.html')), false);
  assert.equal(readFileSync(join(dir, 'README.md'), 'utf8'), 'Built at Example Org for example-tools.\n');
  assert.ok(existsSync(join(dir, 'LICENSE')));
  assert.deepEqual(findings.map(({ path, term }) => `${path} ${term}`), ['other.md acme'], 'what the rules miss is reported');
});

test('public history: obviously fake fixture tokens pass, other secret-like lines do not', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cairn-history-secrets-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const prefix = ['gh', 'p_'].join('');
  writeFileSync(join(dir, 'fake.mjs'), `const secret = '${prefix}abcdefghijklmnopqrstuvwxyz1234567890';\n`);
  assert.deepEqual(fakeAwareSecretScan(dir), []);
  writeFileSync(join(dir, 'real.mjs'), `const secret = '${prefix}Zq8Lm3Rt7Vw2Xy9Bn4Kc6Hd1Fg5Js0Pa8Qe';\n`);
  assert.deepEqual(fakeAwareSecretScan(dir).map(({ file }) => file), ['real.mjs']);
});
