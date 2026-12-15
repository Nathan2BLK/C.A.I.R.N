import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import {
  ALLOWLIST_FILE, REPO_ROOT, areaOf, collectTerms, findTerms, formatLeakReport, globMatch, listRepoFiles,
  readAllowlist, runLeakGuard, scanLeaks, validateAllowlist,
} from '../core/spec/leak-guard.mjs';
import { ORG_PACKS } from '../core/spec/layers.mjs';

// Fixture organisation: fictional names only.
const ORG = ['acme-corp'];

function fixtureRepo(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'cairn-leak-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

const allowlist = (entries) => `${JSON.stringify({ schema: 'cairn.leak-allowlist/1', entries }, null, 2)}\n`;

const FIXTURE = {
  'packs/acme-corp/pack.json': JSON.stringify({ name: 'acme-corp', version: '1.0.0', identity: { terms: ['Globex', 'roadrunner-gateway', 'ab'] } }),
  'packs/acme-corp/skills/x/SKILL.md': 'Acme Corp and Globex live here, by design.\n',
  'packs/generic/SKILL.md': 'A generic skill that mentions globex.\n',
  'core/thing.mjs': "const root = 'packs/ACME-CORP/';\n// clean line\n",
  'docs/guide.md': 'Line one names Globex.\nLine two names globex again.\n',
  'docs/acme-corp.md': 'File named after the organisation.\n',
  'test/thing.test.mjs': "assert.ok('roadrunner-gateway');\n",
  'README.md': 'Nothing to see.\n',
  'assets/logo.bin': Buffer.from([0, 1, 2, 3]),
};

test('leak guard: terms come from org pack ids and identity.terms, lowercased, never from this module', (t) => {
  const root = fixtureRepo(t, FIXTURE);
  const { terms, notes } = collectTerms({ packsRoot: join(root, 'packs'), orgPacks: ORG, extra: ['Extra-Term'], env: {} });
  assert.deepEqual(terms.map(({ term, source }) => `${term}:${source}`), ['acme-corp:id', 'extra-term:extra', 'globex:identity', 'roadrunner-gateway:identity']);
  assert.match(notes.join(), /"ab" from acme-corp is shorter than 3/);
  const missing = collectTerms({ packsRoot: join(root, 'packs'), orgPacks: ['gone-org'], env: {} });
  assert.deepEqual(missing.terms.map(({ term }) => term), ['gone-org']);
  assert.match(missing.notes.join(), /no pack\.json here/);
});

test('leak guard: fixture terms are detected per area, org packs and binaries are listed as not scanned', (t) => {
  const root = fixtureRepo(t, FIXTURE);
  const report = runLeakGuard({ root, orgPacks: ORG, env: {} });
  assert.equal(report.source, 'walk (not a git work tree)');
  const found = report.findings.map(({ path, line, term }) => `${path}:${line}:${term}`);
  assert.deepEqual(found, [
    'core/thing.mjs:1:acme-corp',
    'docs/acme-corp.md:0:acme-corp',
    'docs/guide.md:1:globex',
    'docs/guide.md:2:globex',
    'packs/generic/SKILL.md:1:globex',
    'test/thing.test.mjs:1:roadrunner-gateway',
  ]);
  assert.deepEqual(report.byArea, { 'core-code': 1, 'generic-pack': 1, 'generic-docs': 3, tests: 1 });
  assert.deepEqual(report.excluded, [{ path: 'packs/acme-corp/', reason: 'organisation pack', files: 2 }]);
  assert.deepEqual(report.skipped, [{ path: 'assets/logo.bin', reason: 'binary' }]);
  assert.equal(report.findings[0].excerpt, "const root = 'packs/ACME-CORP/';");
  const text = formatLeakReport(report);
  assert.match(text, /Leak guard: 6 finding\(s\)/);
  assert.match(text, /Not scanned: packs\/acme-corp\/ \(organisation pack, 2 file\(s\)\)/);
  assert.match(text, /Skipped: assets\/logo\.bin \(binary\)/);
});

test('leak guard: the allowlist is honoured, capped by max, and stale entries are reported', (t) => {
  const root = fixtureRepo(t, {
    ...FIXTURE,
    [ALLOWLIST_FILE]: allowlist([
      { path: 'docs/guide.md', term: 'Globex', reason: 'Example of an allowed mention.', cut: 'rewrite', max: 1 },
      { path: 'core/*.mjs', term: '*', reason: 'Glob entry covering every term.', cut: 'delete' },
      { path: 'docs/gone.md', term: 'globex', reason: 'Points at a file that does not exist.', cut: 'rewrite' },
      { path: 'README.md', term: 'globex', reason: 'File exists but has no occurrence.', cut: 'rewrite' },
    ]),
  });
  const report = runLeakGuard({ root, orgPacks: ORG, env: {} });
  assert.deepEqual(report.allowlistProblems, []);
  assert.deepEqual(report.allowed.map(({ path, line, cut }) => `${path}:${line}:${cut}`), ['core/thing.mjs:1:delete', 'docs/guide.md:1:rewrite']);
  const guide = report.findings.filter(({ path }) => path === 'docs/guide.md');
  assert.deepEqual(guide.map(({ line, overAllowlistMax }) => `${line}:${overAllowlistMax}`), ['2:true'], 'the second mention exceeds max');
  assert.deepEqual(report.stale.map(({ entry, reason }) => `${entry.path}:${reason}`), ['docs/gone.md:no such file', 'README.md:no occurrence left; remove the entry']);
  assert.deepEqual(report.cut, { rewrite: ['docs/guide.md'], delete: ['core/thing.mjs'] });
  assert.ok(!report.findings.some(({ path }) => path === ALLOWLIST_FILE), 'the allowlist itself is not scanned');
  assert.deepEqual(report.excluded.find(({ path }) => path === ALLOWLIST_FILE), { path: ALLOWLIST_FILE, reason: 'the allowlist names the terms it allows' });
});

test('leak guard: an invalid allowlist allows nothing and says why', (t) => {
  const root = fixtureRepo(t, { ...FIXTURE, [ALLOWLIST_FILE]: allowlist([{ path: 'docs/guide.md', term: 'globex', reason: 'short', cut: 'later' }]) });
  const report = runLeakGuard({ root, orgPacks: ORG, env: {} });
  assert.deepEqual(report.allowed, []);
  assert.deepEqual(report.allowlistProblems.map(({ path }) => path), ['$.entries[0].reason', '$.entries[0].cut']);
  const problems = (entries) => validateAllowlist({ schema: 'cairn.leak-allowlist/1', entries }).problems.map(({ message }) => message).join();
  const good = { path: 'a.md', term: 'globex', reason: 'A reason long enough.', cut: 'rewrite' };
  assert.equal(problems([good]), '');
  assert.match(problems([good, { ...good, term: 'GLOBEX' }]), /duplicates/);
  assert.match(problems([{ ...good, line: 3 }]), /unknown field/);
  assert.match(problems([{ ...good, path: '../a.md' }]), /relative/);
  assert.match(problems([{ ...good, max: 0 }]), /positive integer/);
  assert.match(problems([{ ...good, term: 'ab' }]), /term/);
  assert.equal(validateAllowlist({ schema: 'other', entries: [] }).ok, false);
});

test('leak guard: matching is case-insensitive, overlaps count once, globs are simple', () => {
  assert.deepEqual(findTerms('ACMEworks and acme\nnone', ['acme', 'acmeworks']), [
    { line: 1, column: 1, term: 'acmeworks' }, { line: 1, column: 15, term: 'acme' },
  ]);
  assert.deepEqual(findTerms('acmeacme', ['acme']).map(({ column }) => column), [1, 5]);
  assert.ok(globMatch('docs/**', 'docs/a/b.md'));
  assert.ok(globMatch('core/*.mjs', 'core/a.mjs'));
  assert.ok(!globMatch('core/*.mjs', 'core/sub/a.mjs'));
  assert.ok(!globMatch('a.md', 'a-md'), 'dots are literal');
  assert.equal(areaOf('packs/acme-corp/x', { orgPacks: ORG }), 'org-pack');
  assert.equal(areaOf('hub/ui/CONTRIBUTING-UI.md', { orgPacks: ORG }), 'generic-docs');
  assert.equal(areaOf('vault-template/x.json', { orgPacks: ORG }), 'generic-docs');
  assert.equal(areaOf('ci/runner/start.ps1', { orgPacks: ORG }), 'core-code');
});

test('leak guard: a line that looks like a secret is never echoed in the excerpt', (t) => {
  const token = ['gh', 'p_', 'A'.repeat(36)].join('');
  const root = fixtureRepo(t, { 'core/x.mjs': `const acme_corp = 1; // acme-corp ${token}\n` });
  const report = scanLeaks({ root, files: ['core/x.mjs'], terms: ['acme-corp'], orgPacks: ORG });
  assert.equal(report.findings.length, 1);
  assert.match(report.findings[0].excerpt, /excerpt withheld/);
  assert.ok(!JSON.stringify(report).includes(token));
});

test('leak guard: git work trees list tracked and untracked files, not ignored ones', (t) => {
  const root = fixtureRepo(t, { ...FIXTURE, '.gitignore': 'ignored/\n', 'ignored/x.md': 'globex\n' });
  const env = { ...process.env };
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete env[name];
  execFileSync('git', ['init', '-q'], { cwd: root, env, stdio: 'ignore' });
  execFileSync('git', ['-c', 'core.autocrlf=false', 'add', 'docs'], { cwd: root, env, stdio: 'ignore' });
  const { source, files } = listRepoFiles(root);
  assert.equal(source, 'git');
  assert.ok(files.includes('docs/guide.md') && files.includes('core/thing.mjs'));
  assert.ok(!files.includes('ignored/x.md'));
});

test('leak guard: the shipped allowlist is valid and the spec itself names no organisation', () => {
  const shipped = readAllowlist();
  assert.equal(shipped.exists, true);
  assert.deepEqual(shipped.problems, []);
  const { terms } = collectTerms();
  // The public edition has no organisation pack, so no term; this repository has at least one.
  assert.equal(terms.filter(({ source }) => source !== 'env').length > 0, ORG_PACKS.length > 0);
  const own = listRepoFiles(REPO_ROOT).files.filter((path) => path.startsWith('core/spec/') || path === 'docs/SPEC.md'
    || path === 'test/spec.test.mjs' || path === 'test/leak-guard.test.mjs');
  assert.ok(own.includes('core/spec/leak-guard.mjs') && own.includes('docs/SPEC.md'));
  const report = scanLeaks({ root: REPO_ROOT, files: own, terms, allowlist: shipped.entries });
  assert.deepEqual(report.findings, []);
  assert.deepEqual(report.allowed.map(({ path }) => path), ORG_PACKS.length ? ['core/spec/org-packs.json'] : [], 'only the protected org list, cut "delete"');
  assert.match(readFileSync(new URL('../.github/CODEOWNERS', import.meta.url), 'utf8'), /^\/leak-allowlist\.json /m);
});

test('leak guard: this repository names no organisation term outside its organisation packs (blocking)', () => {
  const report = runLeakGuard();
  const where = report.findings.slice(0, 10).map(({ path, line, term }) => `${path}:${line} ${term}`).join('\n');
  assert.deepEqual(report.findings.length, 0, `run \`cairn lint --leak-guard\`; first findings:\n${where}`);
  assert.deepEqual(report.stale, [], 'remove stale allowlist entries');
  assert.deepEqual(report.allowlistProblems, []);
});

/* ---------- organisation terms from the environment (a CI secret, never in the repository) ---------- */

// Built at run time, so this file never holds the fake term itself.
const FAKE = ['zeph', 'yr', 'quill'].join('');
const FAKE_TWO = ['north', 'wind', '-labs'].join('');

test('leak guard: CAIRN_LEAK_TERMS and CAIRN_LEAK_TERMS_FILE add terms; they are labelled, never printed', async (t) => {
  const { envLeakTerms, maskEnvTerms, termLabel } = await import('../core/spec/leak-guard.mjs');
  const root = fixtureRepo(t, { 'terms.txt': `# organisation terms\n${FAKE_TWO}\nab\n` });
  const env = { CAIRN_LEAK_TERMS: ` ${FAKE.toUpperCase()} ,, `, CAIRN_LEAK_TERMS_FILE: join(root, 'terms.txt') };
  const read = envLeakTerms(env);
  assert.deepEqual(read.terms, [FAKE, FAKE_TWO]);
  assert.match(read.notes.join(' '), /1 term\(s\) of CAIRN_LEAK_TERMS are shorter than 3/);
  assert.ok(!read.notes.join(' ').includes(FAKE));
  assert.equal(termLabel(FAKE, env), 'CAIRN_LEAK_TERMS #1');
  assert.equal(maskEnvTerms(`by ${FAKE.toUpperCase()} Inc`, env), `by ${'*'.repeat(FAKE.length)} Inc`);
  assert.deepEqual(envLeakTerms({ CAIRN_LEAK_TERMS_FILE: join(root, 'missing.txt') }).terms, []);
  assert.match(envLeakTerms({ CAIRN_LEAK_TERMS_FILE: join(root, 'missing.txt') }).notes[0], /cannot be read \(ENOENT\)/);
  const terms = collectTerms({ packsRoot: join(root, 'packs'), orgPacks: [], env }).terms;
  assert.deepEqual(terms.map(({ source }) => source), ['env', 'env']);
});

test('leak guard: a fake organisation term from the environment fires in the guard, the public cut check and security scan', (t) => {
  const root = fixtureRepo(t, {
    'docs/guide.md': `Line one.\nWe built this at ${FAKE} last year.\n`,
    'README.md': 'Nothing to see.\n',
  });
  const previous = process.env.CAIRN_LEAK_TERMS;
  process.env.CAIRN_LEAK_TERMS = FAKE;
  t.after(() => { if (previous === undefined) delete process.env.CAIRN_LEAK_TERMS; else process.env.CAIRN_LEAK_TERMS = previous; });
  // The guard (what `cairn lint --leak-guard` and scripts/public-cut.mjs run).
  const report = runLeakGuard({ root, orgPacks: [] });
  assert.equal(report.findings.length, 1);
  assert.equal(report.findings[0].path, 'docs/guide.md');
  assert.equal(report.findings[0].line, 2);
  assert.equal(report.findings[0].term, 'CAIRN_LEAK_TERMS #1');
  assert.ok(!JSON.stringify(report).includes(FAKE), 'the term is never in the report');
  assert.ok(!formatLeakReport(report).includes(FAKE));
  // Without the variable, nothing fires.
  delete process.env.CAIRN_LEAK_TERMS;
  assert.equal(runLeakGuard({ root, orgPacks: [] }).findings.length, 0);

  // security scan: exit 2 with an organisation-term finding, the term not printed.
  const cli = join(REPO_ROOT, 'cli', 'bin', 'cairn.mjs');
  const scan = (env) => spawnSyncNode([cli, 'security', 'scan', '--path', root, '--json'], { ...process.env, ...env });
  const hit = scan({ CAIRN_LEAK_TERMS: `other-term,${FAKE}` });
  assert.equal(hit.status, 2, hit.stderr);
  assert.ok(!hit.stdout.includes(FAKE) && !hit.stderr.includes(FAKE));
  const findings = JSON.parse(hit.stdout).findings;
  assert.deepEqual(findings, [{ file: 'docs/guide.md', line: 2, category: 'organisation-term', term: 'CAIRN_LEAK_TERMS #2' }]);
  const clean = scan({ CAIRN_LEAK_TERMS: '' });
  assert.equal(clean.status, 0, clean.stdout);
  // An allowlist entry of a Cairn checkout applies.
  writeFileSync(join(root, ALLOWLIST_FILE), allowlist([{ path: 'docs/guide.md', term: FAKE, reason: 'fixture: allowed on purpose', cut: 'rewrite' }]));
  assert.equal(scan({ CAIRN_LEAK_TERMS: FAKE }).status, 0);
});

function spawnSyncNode(args, env) {
  return spawnSync(process.execPath, args, { encoding: 'utf8', env });
}
