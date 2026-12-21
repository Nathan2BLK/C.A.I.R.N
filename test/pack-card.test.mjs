import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { FEATURES, featureOn } from '../core/features.mjs';
import { buildPackCard, hostOf, programOf, readDeclaredCard } from '../core/pack-source/card.mjs';
import { formatNeeds, needsReport } from '../core/pack-source/needs.mjs';
import { scaffoldPack } from '../core/pack-source/scaffold.mjs';
import { validatePack } from '../core/pack-source/validate.mjs';

const temporary = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cairn-card-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const server = (name, extra) => ({ name, purpose: `Server ${name} for tests.`, managed: true, transport: 'stdio', configure: 'Run `cairn install --apply`.', harnesses: ['copilot'], ...extra });
function pack(t, { servers = [], card, engines } = {}) {
  const path = scaffoldPack({ id: 'river-tools', dir: join(temporary(t), 'river-tools'), kinds: ['skills'] }).path;
  const manifest = JSON.parse(readFileSync(join(path, 'pack.json'), 'utf8'));
  if (servers.length) {
    mkdirSync(join(path, 'mcp'));
    for (const item of servers) writeFileSync(join(path, 'mcp', `${item.name}.json`), JSON.stringify(item));
    manifest.contributes = { ...manifest.contributes, mcp: 'mcp/' };
  }
  if (engines) manifest.requires = { engines };
  writeFileSync(join(path, 'pack.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  if (card !== undefined) writeFileSync(join(path, 'card.json'), typeof card === 'string' ? card : JSON.stringify(card));
  return path;
}
const on = () => { process.env.CAIRN_FEATURES = 'pack-card'; };
const off = () => { delete process.env.CAIRN_FEATURES; };

test('the card is a feature that is off until its release', (t) => {
  off();
  assert.equal(FEATURES['pack-card'].target, '1.2.0');
  assert.equal(featureOn('pack-card'), false);
  const report = validatePack(pack(t));
  assert.equal(report.pack.card, undefined);
});

test('the measured half reads the pack without running it', (t) => {
  on(); t.after(off);
  const dir = pack(t, { servers: [server('files', { command: 'npx', args: ['-y', 'some-server'] }), server('remote', { managed: false, transport: 'http', url: 'https://tools.example.com/mcp' })], engines: { pandoc: '>=3' } });
  const { card } = validatePack(dir).pack;
  assert.equal(card.schema, 'cairn.pack-card/1');
  assert.equal(card.pack.id, 'river-tools');
  assert.deepEqual([card.measured.counts.mcp, card.measured.counts.managedMcp], [2, 1]);
  assert.deepEqual(card.measured.hosts, ['tools.example.com']);
  const ids = card.measured.needs.map(({ kind, id }) => `${kind}:${id}`);
  assert.deepEqual(ids, ['engine:pandoc', 'program:node', 'service:tools.example.com']);
  assert.equal(card.measured.needs.find(({ id }) => id === 'node').from[0], 'MCP server files');
  assert.match(card.measured.sha256, /^[0-9a-f]{64}$/);
});

test('a declaration the measure contradicts is a warning, a good one is not', (t) => {
  on(); t.after(off);
  const servers = [server('remote', { managed: false, transport: 'http', url: 'https://tools.example.com/mcp' })];
  const lie = validatePack(pack(t, { servers, card: { schema: 'cairn.pack-card-declared/1', network: 'none' } }));
  assert.ok(lie.findings.some(({ rule, severity }) => rule === 'card-network-mismatch' && severity === 'warn'));
  const honest = validatePack(pack(t, { servers, card: { network: ['example.com'], technologies: [{ id: 'tools.example.com', name: 'Example tools', kind: 'service', why: 'The server it calls.' }] } }));
  assert.ok(!honest.findings.some(({ rule }) => rule.startsWith('card-') && rule !== 'card-undeclared'));
  assert.equal(honest.pack.card.measured.needs.find(({ id }) => id === 'tools.example.com').why, 'The server it calls.');
});

test('declared technologies Cairn cannot see join the needs, with why and where from', (t) => {
  on(); t.after(off);
  const { card } = validatePack(pack(t, { card: { technologies: [{ id: 'team-chat', name: 'Team chat', kind: 'app', why: 'Posts the summary.', url: 'https://chat.example.com/download', optional: true }] } })).pack;
  const need = card.measured.needs.find(({ id }) => id === 'team-chat');
  assert.deepEqual([need.kind, need.optional, need.why, need.from], ['app', true, 'Posts the summary.', ['card.json']]);
});

test('a broken card.json never breaks the card', (t) => {
  on(); t.after(off);
  for (const bad of ['{ not json', '[]', JSON.stringify({ technologies: 'x', network: 3, data: 'secret', extra: 1 }), JSON.stringify({ technologies: [{ id: 'Bad Id', name: 'x' }, { id: 'ok', name: 'Ok', kind: 'weird', url: 'http://insecure.example' }] })]) {
    const report = validatePack(pack(t, { card: bad }));
    assert.ok(report.pack.card, bad);
    assert.ok(report.findings.some(({ rule }) => rule === 'card-shape'), bad);
  }
  const big = readDeclaredCard(pack(t, { card: ` ${' '.repeat(20000)}{}` }));
  assert.equal(big.declared, null);
});

test('buildPackCard is total: missing parts become problems, not exceptions', () => {
  const { card } = buildPackCard('/nonexistent', { artifacts: { agents: [{ roster: null }], modes: [{ route: 3, rules: 'x' }], servers: [{}] } });
  assert.equal(card.measured.counts.agents, 1);
  assert.ok(Array.isArray(card.problems));
});

test('helpers read hosts and launchers', () => {
  assert.equal(hostOf('https://A.Example.com/x'), 'a.example.com');
  assert.equal(hostOf('file:///etc/passwd'), null);
  assert.equal(hostOf('not a url'), null);
  assert.deepEqual(programOf('C:\\Tools\\uvx.exe tool'), { id: 'uv', name: 'uv (uvx)' });
  assert.equal(programOf(''), null);
});

test('needs are checked only on request and a missing engine gets a proposal that runs nothing', (t) => {
  on(); t.after(off);
  const { card } = validatePack(pack(t, { engines: { pandoc: '>=3' } })).pack;
  const unchecked = needsReport(card);
  assert.equal(unchecked.needs[0].status, 'unchecked');
  assert.match(formatNeeds(unchecked).join('\n'), /pack card <pack> --check/);
  const checked = needsReport(card, { check: true, platform: 'linux', detect: (id) => ({ id, known: true, found: false }) });
  assert.equal(checked.needs[0].status, 'missing');
  assert.equal(checked.offers.length + checked.unavailable.length, 1);
  // A probe that throws never reaches the caller: the report is still produced.
  assert.doesNotThrow(() => needsReport(card, { check: true, detect: () => { throw new Error('probe failed'); } }));
});

test('cairn pack card answers for a folder, as JSON and as text, and says no when the feature is off', async (t) => {
  const { main } = await import('../cli/bin/cairn.mjs');
  const dir = pack(t, { servers: [server('files', { command: 'npx', args: ['-y', 'some-server'] })], card: { summary: 'Tools for rivers.', technologies: [{ id: 'team-chat', name: 'Team chat', kind: 'app', why: 'Posts the summary.' }] } });
  const run = async (args) => {
    const out = [];
    const err = [];
    const log = console.log;
    const error = console.error;
    console.log = (...a) => out.push(a.join(' '));
    console.error = (...a) => err.push(a.join(' '));
    try { return { code: await main(['pack', 'card', ...args]), out: out.join('\n'), err: err.join('\n') }; } finally { console.log = log; console.error = error; }
  };
  off();
  const closed = await run([dir]);
  assert.equal(closed.code, 1);
  assert.match(closed.err, /Pack cards and review arrives in Cairn 1\.2\.0/);
  on(); t.after(off);
  const json = await run([dir, '--json']);
  assert.equal(json.code, 0);
  const parsed = JSON.parse(json.out);
  assert.equal(parsed.schema, 'cairn.pack-card/1');
  assert.ok(parsed.needs.some(({ id }) => id === 'team-chat'));
  const text = await run([dir]);
  assert.match(text.out, /Tools for rivers\./);
  assert.match(text.out, /Team chat .*not checked/);
  assert.match(text.out, /Posts the summary\./);
  const missing = await run(['/nonexistent-pack']);
  assert.equal(missing.code, 1);
});
