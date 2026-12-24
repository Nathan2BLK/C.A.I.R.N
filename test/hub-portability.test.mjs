// Control › Portability: the view model over the report of `cairn portability`, the route it reads, and what
// the panel promises: it starts no tool.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { CHECK_COMMAND, portabilityModel } from '../hub/ui/lib/model-portability.mjs';
import { createHub } from '../core/hub/server.mjs';

const read = (path) => readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), 'utf8');
const sample = () => JSON.parse(read('hub/ui/mock/portability.json')).data;
const only = (report, ...ids) => ({ ...report, tools: report.tools.filter(({ id }) => ids.includes(id)) });

test('portability panel: one row per promise with a cell per tool, and each gap with its reason', () => {
  const report = sample();
  const m = portabilityModel(report);
  assert.equal(m.rows.length, report.tools[0].promises.length);
  for (const row of m.rows) assert.deepEqual(row.cells.map(({ tool }) => tool), report.tools.map(({ id }) => id));
  const codex = m.tools.find(({ id }) => id === 'codex');
  const roleTools = codex.gaps.find(({ id }) => id === 'role-tools');
  assert.equal(roleTools.word, 'Asked');
  assert.match(roleTools.note, /told not to edit/, 'the reason is on the page, not only in a hover text');
  const cell = (tool, id) => m.rows.find((row) => row.id === id).cells.find((item) => item.tool === tool);
  assert.deepEqual([cell('codex', 'rules').tone, cell('kiro', 'rules').tone, cell('copilot', 'rules').tone], ['ok', 'neutral', 'neutral'], 'green only for what was seen in the program that is here now');
  for (const tool of m.tools) assert.equal(tool.gaps.length, tool.counts.asked + tool.counts.missing);
});

test('portability panel: what needs the person, the worst first', () => {
  const report = only(sample(), 'codex', 'copilot');
  assert.equal(portabilityModel(only(report, 'codex')).signal, null, 'a gap the tool documents is not an alarm');
  const changed = portabilityModel(report);
  assert.equal(changed.signal.tone, 'attention');
  assert.match(changed.signal.text, /^Copilot CLI changed since/);
  assert.equal(changed.tools[1].check.command, `${CHECK_COMMAND} copilot`);
  report.tools[0].warnings = ['CODEX_HOME is set elsewhere.'];
  assert.equal(portabilityModel(report).signal.tone, 'warn');
  Object.assign(report.tools[1].promises[0], { level: 'missing', broken: true, expected: 'applied' });
  const broken = portabilityModel(report);
  assert.equal(broken.signal.tone, 'error');
  assert.match(broken.signal.text, /^Copilot CLI no longer applies a promise/);
  assert.equal(broken.rows[0].cells[1].word, 'Broken');
  assert.equal(broken.tools[1].gaps[0].broken, true);
});

test('portability panel: a tool without the team is counted and does not ring, an absent one is only named', () => {
  const report = only(sample(), 'claude-code', 'codex', 'kiro');
  Object.assign(report.tools[1], { installed: false, warnings: ['The team is not installed here yet. Run `cairn install --apply`.'] });
  report.tools[2].present = false;
  const m = portabilityModel(report);
  assert.deepEqual([m.ready, m.tools.length, m.absent, m.signal], [1, 2, ['Kiro'], null]);
  assert.equal(m.headline, 'Your team is in 1 of 2 tools');
  Object.assign(report.tools[2], { ignored: true });
  assert.deepEqual([portabilityModel(report).absent, portabilityModel(report).leftAlone], [[], ['Kiro']]);
  const none = portabilityModel({ tools: [] });
  assert.deepEqual([none.headline, none.rows.length, none.signal], ['No AI tool found on this computer', 0, null]);
  assert.equal(portabilityModel(null).tools.length, 0);
});

test('portability route: the report behind the token, and no route or screen starts a check', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'cairn-port-hub-'));
  const home = join(root, '.cairn');
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'config.json'), JSON.stringify({ packs: [] }));
  const none = join(root, 'none');
  const hub = createHub({ home, roots: { copilot: none, kiro: none, claudeCode: none, vscode: none }, ledgerPath: join(root, 'ledger.jsonl') });
  t.after(async () => { await hub.close(); rmSync(root, { recursive: true, force: true }); });
  const { port } = await hub.listen(0);
  const get = (headers = {}) => fetch(`http://127.0.0.1:${port}/api/portability`, { headers });
  assert.equal((await get()).status, 403);
  const answer = await get({ 'x-cairn-token': hub.token });
  assert.equal(answer.status, 200);
  const { data } = await answer.json();
  assert.equal(data.schema, 'cairn.portability/1');
  assert.ok(data.tools.every((tool) => typeof tool.installed === 'boolean' && tool.promises.length));
  assert.deepEqual(hub.routes.filter(({ path }) => /portability/.test(path)).map(({ method, path }) => `${method} ${path}`), ['GET /api/portability']);
  for (const file of ['core/hub/server.mjs', 'core/hub/actions.mjs', 'hub/ui/panels/portability.mjs']) assert.doesNotMatch(read(file), /checkTool|runPortability/, file);
});
