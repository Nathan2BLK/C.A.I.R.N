// The Packs and Create screens (features `packs`, `create`) and the livelier controls (`lively`): view models,
// the agent switch preview, the routes that wait for their feature, and the hub action behind the switch.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { ROUTES, routeShown } from '../hub/ui/lib/router.mjs';

import { setupModel, lockView, packContentsView } from '../hub/ui/lib/model-setup.mjs';
import { packsView, packFilter } from '../hub/ui/lib/model-packs.mjs';
import { previewModel, resultToast } from '../hub/ui/lib/model.mjs';

const install = JSON.parse(readFileSync(new URL('../hub/ui/mock/install.json', import.meta.url), 'utf8')).data;
const ui = (path) => readFileSync(new URL(`../hub/ui/${path}`, import.meta.url), 'utf8');

test('packs screen: Packs and Create wait for their feature on the rail, the palette and g keys', () => {
  const packs = ROUTES.find((r) => r.name === 'packs');
  const create = ROUTES.find((r) => r.name === 'create');
  assert.equal(packs.feature, 'packs');
  assert.equal(create.feature, 'create');
  const off = { list: [{ name: 'packs', on: false }, { name: 'create', on: false }] };
  const on = { list: [{ name: 'packs', on: true }, { name: 'create', on: true }] };
  assert.equal(routeShown(packs, off), false);
  assert.equal(routeShown(packs, on), true);
  assert.equal(routeShown(ROUTES.find((r) => r.name === 'team'), off), true, 'a route without a feature always shows');
  // Packs sits next to Brain in the main group; keys stay unique.
  const main = ROUTES.filter((r) => r.group === null).map((r) => r.name);
  assert.ok(main.indexOf('packs') === main.indexOf('brain') + 1);
  assert.equal(new Set(ROUTES.map((r) => r.key)).size, ROUTES.length);
});

test('packs screen: each pack gets counts, one stone per agent (dashed when off) and a layer tint', () => {
  const m = setupModel(install, { notes: [] });
  const v = packsView(m.packs);
  const org = v.packs.find((p) => p.name === 'example-org');
  assert.deepEqual(org.counts, { agents: 2, agentsOn: 1, skills: 1, modes: 0, mcp: 0 });
  assert.deepEqual(org.stones.map((s) => s.off), [false, true]);
  assert.equal(org.layerId, 'org');
  const brainSkill = v.packs.find((p) => p.name === 'brain-skill');
  assert.equal(brainSkill.stones.length, 1, 'a pack without agents gets one stone per skill');
  assert.equal(v.stats.length, 4);
  assert.equal(packFilter(v.packs, 'on').every((p) => p.enabled), true);
  assert.ok(v.filters.some((f) => f.value === 'updates'), 'the update filter shows when an update waits');
});

test('packs screen: an agent that cannot be turned off says why, in words', () => {
  assert.match(lockView({ kind: 'mode', names: ['IMPLEMENT', 'VALIDATE'] }).text, /modes IMPLEMENT, VALIDATE/);
  assert.match(lockView({ kind: 'core', names: [] }).text, /Cairn core/);
  assert.match(lockView({ kind: 'policy', names: [] }).text, /policy/);
  assert.equal(lockView(null), null);
  const c = packContentsView({ agents: [{ name: 'qa', tier: 'standard', lock: { kind: 'mode', names: ['VALIDATE'] } }, { name: 'x', off: true }] });
  assert.equal(c.agents[0].lock.kind, 'mode');
  assert.equal(c.agents[1].off, true);
  assert.equal(c.counts.agentsOn, 1);
});

test('packs screen: the agent switch previews the config line and the files, and toasts the result', () => {
  const p = previewModel('pack-agent', { plan: { pack: 'org', agent: 'wiki', enabled: false, enabledPack: true, install: { changed: [{ path: 'a\\b.md', action: 'delete' }] } } });
  assert.match(p.summary, /Turns off wiki in the org pack/);
  assert.equal(p.changes[0].path, '~/.cairn/config.json');
  assert.equal(p.changes[1].path, 'a/b.md');
  assert.equal(p.command, 'cairn pack agent org wiki off');
  assert.match(previewModel('pack-agent', { plan: { pack: 'org', agent: 'wiki', enabled: true, enabledPack: false } }).summary, /pack is off/);
  assert.match(resultToast('pack-agent', { result: { pack: 'org', agent: 'wiki', enabled: false, install: {} } }).title, /wiki is off/);
});

test('packs screen: lively effects hang on html.lively and stop with reduced motion', () => {
  const css = ui('styles/lively.css');
  const rules = css.replace(/\/\*[\s\S]*?\*\//g, '').split('}').map((r) => r.trim()).filter((r) => r.includes('{') && !r.startsWith('@'));
  const selectors = rules.map((r) => r.slice(0, r.indexOf('{')).trim()).filter((s) => !s.startsWith('from') && !s.startsWith('to') && !s.startsWith('@'));
  for (const s of selectors) assert.match(s, /^\.lively\b|^\s*\.lively/, `${s} hangs on .lively`);
  const js = ui('lib/lively.mjs');
  assert.match(js, /prefers-reduced-motion: reduce/);
  assert.match(js, /hover: hover/);
  assert.doesNotMatch(js, /setInterval|requestAnimationFrame\(\s*function loop/, 'nothing moves on a timer');
});
