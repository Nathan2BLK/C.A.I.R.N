// One part of a pack, opened (core/pack-item.mjs, GET /api/packs/item): every part the Packs page lists opens, a part
// that does not exist is refused, and the sample data opens the same rows.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { packContents, readPackFolder, readPackRecords } from '../core/packs.mjs';
import { PACK_ITEM_KINDS, packItem } from '../core/pack-item.mjs';
import { createHub } from '../core/hub/server.mjs';
import { packContentsView } from '../hub/ui/lib/model-setup.mjs';

const home = mkdtempSync(join(tmpdir(), 'cairn-pack-item-'));
test.after(() => rmSync(home, { recursive: true, force: true }));
const shipped = () => readPackRecords({ home }).filter((record) => !record.skip);
const rows = (contents) => packContentsView(contents).groups.flatMap((g) => g.items).filter((item) => item.open);

test('pack item: every row of every shipped pack opens on something', () => {
  for (const record of shipped()) {
    for (const { name, open } of rows(packContents(record))) {
      assert.ok(PACK_ITEM_KINDS.includes(open.kind));
      assert.ok(packItem(record, open.kind, open.name), `${record.id}: ${open.kind} ${name}`);
    }
  }
  const by = new Map(shipped().map((r) => [r.id, r]));
  assert.match(packItem(by.get('core'), 'agent', 'researcher').text, /primary sources/);
  const skill = packItem(by.get('dev'), 'skill', 'review');
  assert.ok(skill.text.length > 100);
  assert.doesNotMatch(skill.text, /^---/, 'the frontmatter is left out');
  assert.deepEqual(packItem(by.get('dev'), 'mode', 'IMPLEMENT').steps.map((s) => s.role), ['planner', 'developer', 'qa']);
  assert.deepEqual(packItem(by.get('brain-skill'), 'mcp', 'cairn').command, ['cairn', 'mcp', 'serve']);
  assert.ok(packItem(by.get('cairn-deck'), 'branding', '').colors.every((c) => /^#/.test(c.value)));
});

test('pack item: files beside a skill are listed, a long text is cut, an unknown part is null', () => {
  const dir = join(home, 'demo');
  mkdirSync(join(dir, 'skills', 'tides', 'references'), { recursive: true });
  writeFileSync(join(dir, 'pack.json'), JSON.stringify({ schema: 'cairn.pack/2', name: 'demo', version: '1.0.0', layer: 'community', contributes: { skills: 'skills/' } }));
  writeFileSync(join(dir, 'skills', 'tides', 'SKILL.md'), `---\nname: tides\ndescription: Read a tide table.\n---\n\n${'word '.repeat(20000)}`);
  writeFileSync(join(dir, 'skills', 'tides', 'references', 'table.md'), 'x');
  const record = readPackFolder(dir, { id: 'demo' });
  const item = packItem(record, 'skill', 'tides');
  assert.deepEqual(item.files, ['references/table.md']);
  assert.equal(item.cut, true);
  assert.equal(packItem(record, 'skill', '../tides'), null, 'a name is looked up, never used as a path');
  assert.equal(packItem(record, 'nope', 'tides'), null);
  assert.equal(packItem(record, 'constructor', 'tides'), null);
});

test('GET /api/packs/item answers with the token and refuses what is not there', async (t) => {
  const hubHome = join(home, '.cairn');
  mkdirSync(hubHome, { recursive: true });
  writeFileSync(join(hubHome, 'config.json'), JSON.stringify({ packs: ['core'] }));
  const none = join(home, 'none');
  const hub = createHub({ home: hubHome, roots: { copilot: none, kiro: none, claudeCode: none, vscode: none }, ledgerPath: join(home, 'ledger.jsonl') });
  const { port } = await hub.listen(0);
  t.after(() => hub.close());
  const get = (query) => new Promise((done, fail) => {
    request({ host: '127.0.0.1', port, path: `/api/packs/item?${query}`, headers: { 'x-cairn-token': hub.token } }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => done({ status: res.statusCode, json: JSON.parse(body) }));
    }).on('error', fail).end();
  });
  const ok = await get('pack=dev&kind=agent&name=qa');
  assert.equal(ok.status, 200, 'a pack that is off can be read too');
  assert.equal(ok.json.data.name, 'qa');
  assert.equal((await get('pack=dev&kind=agent&name=nobody')).status, 404);
  assert.equal((await get('pack=nope&kind=agent&name=qa')).status, 404);
  assert.equal((await get('pack=dev&kind=secret&name=qa')).status, 400);
});

test('pack item: every row of the sample packs has sample text', () => {
  const mock = (name) => JSON.parse(readFileSync(new URL(`../hub/ui/mock/${name}.json`, import.meta.url), 'utf8')).data;
  const { items } = mock('packs-item');
  for (const pack of mock('install').packs.available) {
    for (const { open } of rows(pack.contents)) assert.ok(items[`${pack.name}/${open.kind}/${open.name || open.kind}`], `${pack.name} ${open.kind} ${open.name}`);
  }
});
