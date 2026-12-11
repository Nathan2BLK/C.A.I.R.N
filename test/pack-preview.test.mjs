import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { packContents, readPackFolder, readPackRecords } from '../core/packs.mjs';
import { packContentsView, setupModel } from '../hub/ui/lib/model-setup.mjs';

const shipped = () => new Map(readPackRecords({ external: false }).map((record) => [record.id, record]));

test('pack contents: a shipped pack lists its agents, skills, modes and needs before it is turned on', () => {
  const packs = shipped();
  const dev = packContents(packs.get('dev'));
  assert.deepEqual(dev.agents.map(({ name }) => name), ['planner', 'developer', 'qa', 'committer', 'docs-keeper']);
  assert.ok(dev.agents.every(({ tier, description }) => tier && description), 'each agent has its tier and what it does');
  assert.ok(dev.skills.some(({ name }) => name === 'review'));
  assert.ok(dev.skills.every(({ description }) => description.length > 0 && description.length <= 240), 'skill descriptions are one short line');
  assert.ok(dev.modes.some(({ name }) => name === 'IMPLEMENT'));
  assert.deepEqual(dev.requires.packs.map(({ name }) => name), ['core']);
  const manager = packContents(packs.get('manager'));
  assert.equal(manager.agents.length, 0);
  assert.deepEqual(manager.skills.map(({ name }) => name), ['decision-memo', 'meeting-notes', 'one-on-one', 'status-report']);
  assert.deepEqual(manager.modes.map(({ name }) => name), ['MANAGE']);
  const life = packContents(packs.get('life'));
  assert.deepEqual(life.requires.packs.map(({ name }) => name), ['core', 'brain-skill']);
  const core = packContents(packs.get('core'));
  assert.equal(core.instructions, true);
  assert.ok(core.presets.length > 0);
  const brain = packContents(packs.get('brain-skill'));
  assert.deepEqual(brain.mcp.map(({ name }) => name), ['cairn']);
  const deck = packContents(packs.get('cairn-deck'));
  assert.equal(deck.branding, 'Cairn');
  assert.ok(deck.requires.engines.some(({ name, optional }) => name === 'slidev' && !optional));
  for (const [id, record] of packs) assert.deepEqual(packContents(record).problems, [], `${id} reads cleanly`);
});

test('pack contents: folded skill descriptions, a skipped pack, and no record', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cairn-pack-preview-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'pack.json'), JSON.stringify({ schema: 'cairn.pack/2', name: 'demo', version: '0.1.0', cairn: '>=0.1 <1', contributes: { skills: 'skills/' } }));
  mkdirSync(join(dir, 'skills', 'fold'), { recursive: true });
  writeFileSync(join(dir, 'skills', 'fold', 'SKILL.md'), '---\r\nname: fold\r\ndescription: >\r\n  First line\r\n  second line.\r\n---\r\n# Fold\r\n');
  const record = readPackFolder(dir, { id: 'demo' });
  assert.deepEqual(packContents(record).skills, [{ name: 'fold', description: 'First line second line.' }]);
  writeFileSync(join(dir, 'pack.json'), '{ not json');
  const broken = packContents(readPackFolder(dir, { id: 'demo' }));
  assert.equal(broken.skills.length, 0);
  assert.ok(broken.problems.length > 0, 'a pack that does not load says why');
  assert.deepEqual(packContents(undefined).agents, []);
});

test('pack drop-down view: groups, summary line, older servers without contents', () => {
  const view = packContentsView(packContents(shipped().get('dev')));
  assert.deepEqual(view.groups.map(({ id }) => id), ['agents', 'skills', 'modes', 'needs']);
  assert.equal(view.summary, '5 agents, 4 skills, 4 modes');
  assert.equal(view.groups[0].items[0].badge, 'Deep');
  assert.equal(view.groups.find(({ id }) => id === 'needs').items[0].text, 'Cairn core', 'needed packs use their plain title');
  assert.equal(packContentsView(undefined), null, 'no drop-down when the server sent no contents');
  const deck = packContentsView(packContents(shipped().get('cairn-deck')));
  assert.equal(deck.summary, 'a branding');
  assert.equal(deck.empty, false);
  assert.match(deck.groups.find(({ id }) => id === 'needs').items.map(({ text }) => text).join(' '), /slidev/);
  const m = setupModel(JSON.parse(readFileSync(new URL('../hub/ui/mock/install.json', import.meta.url), 'utf8')).data);
  const manager = m.packs.find(({ name }) => name === 'manager');
  assert.equal(manager.enabled, false);
  assert.equal(manager.contents.summary, '4 skills, 1 mode', 'the sample data shows an off pack with its contents');
  assert.equal(m.packs.find(({ name }) => name === 'personal').contents, null);
});
