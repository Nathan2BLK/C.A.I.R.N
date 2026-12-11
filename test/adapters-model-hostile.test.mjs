// Hostile model ids through both adapters: quotes, a backslash, a bare `---` and a newline must
// either render safely (single-line Copilot frontmatter, valid Kiro JSON, exact round-trip) or be
// refused outright by core/config/models.mjs (a literal newline never reaches an adapter).
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { copilotAdapter } from '../adapters/copilot/index.mjs';
import { kiroAdapter } from '../adapters/kiro/index.mjs';
import { validateModelsConfig } from '../core/config/models.mjs';

function temporary() {
  return mkdtempSync(join(tmpdir(), 'cairn-hostile-model-'));
}

const HOSTILE = {
  quotes: 'model "with quotes"',
  backslash: 'model\\with\\backslash',
  dashes: '---',
};

function modelsFor(mapping) {
  return validateModelsConfig({ modelMappings: { copilot: mapping, kiro: mapping } });
}

test('copilot frontmatter: a hostile model id stays on one line and round-trips through JSON.parse of the quoted value', async () => {
  const root = temporary();
  try {
    const home = join(root, '.cairn');
    const packs = new Set(['core', 'dev']);
    const models = modelsFor({ light: HOSTILE.quotes, standard: HOSTILE.backslash, deep: HOSTILE.dashes });
    const entries = await copilotAdapter.render({ home, packs, models });
    const byTier = { light: 'committer', standard: 'developer', deep: 'planner' }; // packs/dev/agents.json tiers
    for (const [tier, agentName] of Object.entries(byTier)) {
      const entry = entries.find((e) => e.path.endsWith(`${agentName}.agent.md`));
      assert.ok(entry, `no rendered file for ${agentName}`);
      const lines = entry.content.split('\n');
      const modelLines = lines.filter((l) => l.startsWith('model: '));
      assert.equal(modelLines.length, 1, `exactly one model: line for ${agentName}`);
      const modelLine = modelLines[0];
      assert.doesNotMatch(modelLine, /\n/, 'the frontmatter model line never contains a literal newline');
      const quoted = modelLine.slice('model: '.length);
      assert.equal(JSON.parse(quoted), HOSTILE[tier === 'light' ? 'quotes' : tier === 'standard' ? 'backslash' : 'dashes']);
      // The frontmatter block itself must still parse as one well-formed block (exactly one '---' pair).
      const fence = lines.filter((l) => l === '---');
      assert.equal(fence.length, 2, 'the hostile id does not add or remove a frontmatter fence');
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('kiro agent JSON: a hostile model id round-trips exactly through JSON.parse (the coordinator only)', async () => {
  const root = temporary();
  try {
    const home = join(root, '.cairn');
    const packs = new Set(['core', 'dev']);
    const models = modelsFor({ standard: HOSTILE.quotes }); // the coordinator ships tier "standard"
    const entries = await kiroAdapter.render({ home, packs, models });
    const entry = entries.find((e) => e.path.endsWith(join('agents', 'cairn-coordinator.json')));
    assert.ok(entry, 'no rendered coordinator agent file');
    const parsed = JSON.parse(entry.content); // throws if the hostile id broke the JSON
    assert.equal(parsed.model, HOSTILE.quotes);
    assert.equal(entry.content.trim().split('\n').length > 1, true, 'still pretty-printed JSON, not mangled onto one broken line');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('kiro: a model mapped only for a tier the coordinator does not use never reaches its JSON (no slot for other roles)', async () => {
  const root = temporary();
  try {
    const home = join(root, '.cairn');
    const packs = new Set(['core', 'dev']);
    const models = modelsFor({ light: HOSTILE.backslash }); // committer's tier, not the coordinator's
    const entries = await kiroAdapter.render({ home, packs, models });
    const entry = entries.find((e) => e.path.endsWith(join('agents', 'cairn-coordinator.json')));
    const parsed = JSON.parse(entry.content);
    assert.equal(parsed.model, undefined, 'no model key when this tool has no mapping for the coordinator\'s own tier');
    // Kiro renders no separate agent file for any other role: a committer-only mapping has nowhere to go.
    assert.ok(!entries.some((e) => /cairn-committer\.json$/.test(e.path)));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a literal newline in a model id is refused before it ever reaches an adapter', () => {
  assert.throws(() => modelsFor({ light: 'bad\nid' }), /no control or line\/paragraph separator/);
  assert.throws(() => modelsFor({ light: 'bad\u2028id' }), /no control or line\/paragraph separator/);
});
