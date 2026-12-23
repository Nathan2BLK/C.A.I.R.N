// core/config/models.mjs: per-agent tier overrides, per-tool model mappings and economic presets.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  BUILTIN_PRESETS, MODEL_TOOLS, TIERS, allPresets, defaultModelsConfig, effectiveModel, effectiveTier,
  agentModel, availableModels, mergeModelsPatch, modelCandidates, readModelsConfig, resolveModel, validateModelsConfig, writeModelsConfig,
} from '../core/config/models.mjs';

function tmpHome() {
  return mkdtempSync(join(tmpdir(), 'cairn-models-'));
}

test('models: defaults are empty (no override unless the user set one)', () => {
  assert.deepEqual(defaultModelsConfig(), { tierOverrides: {}, modelMappings: {}, agentModels: {}, available: {}, presets: {}, activePreset: null, tierSet: null });
  assert.deepEqual(validateModelsConfig(undefined), defaultModelsConfig());
  assert.deepEqual(validateModelsConfig(null), defaultModelsConfig());
});

test('models: TIERS matches the shipped tier vocabulary and MODEL_TOOLS are the adapters that render a model key', () => {
  assert.deepEqual([...TIERS], ['light', 'standard', 'deep']);
  assert.deepEqual([...MODEL_TOOLS], ['copilot', 'kiro', 'claude-code', 'codex']);
});

test('models: validateModelsConfig refuses a bad shape', () => {
  assert.throws(() => validateModelsConfig({ tierOverrides: { dev: 'fast' } }), /must be one of/);
  assert.throws(() => validateModelsConfig({ unknown: 1 }), /unknown key/);
  assert.throws(() => validateModelsConfig({ modelMappings: { copilot: { light: '' } } }), /non-empty string/);
  assert.throws(() => validateModelsConfig({ modelMappings: { copilot: { light: 'x'.repeat(201) } } }), /at most 200/);
  assert.throws(() => validateModelsConfig({ activePreset: 'nope' }), /neither a built-in nor a saved preset/);
  assert.doesNotThrow(() => validateModelsConfig({ tierOverrides: { developer: 'deep' }, modelMappings: { copilot: { deep: 'gpt-5' } }, activePreset: null }));
});

test('models: an unset model mapping (null) is dropped, never stored as a value', () => {
  const v = validateModelsConfig({ modelMappings: { copilot: { light: 'fast-model', standard: null } } });
  assert.deepEqual(v.modelMappings, { copilot: { light: 'fast-model' } });
});

test('models: effectiveTier prefers the override, falls back to the pack default', () => {
  const cfg = validateModelsConfig({ tierOverrides: { developer: 'deep' } });
  assert.equal(effectiveTier('developer', 'standard', cfg), 'deep');
  assert.equal(effectiveTier('qa', 'standard', cfg), 'standard');
  assert.equal(effectiveTier('qa', null, cfg), null);
});

test('models: effectiveModel is null (inherit the tool default) unless the user mapped that tier', () => {
  const cfg = validateModelsConfig({ modelMappings: { copilot: { deep: 'gpt-5' } } });
  assert.equal(effectiveModel('copilot', 'deep', cfg), 'gpt-5');
  assert.equal(effectiveModel('copilot', 'light', cfg), null);
  assert.equal(effectiveModel('kiro', 'deep', cfg), null);
  assert.equal(effectiveModel('copilot', null, cfg), null);
});

test('models: built-in presets are tier maps over known tiers only', () => {
  for (const [name, overrides] of Object.entries(BUILTIN_PRESETS)) {
    assert.doesNotThrow(() => validateModelsConfig({ tierOverrides: overrides, activePreset: name }), name);
  }
});

test('models: mergeModelsPatch sets a tier, clears one with null, and drops activePreset on a manual edit', () => {
  let cfg = mergeModelsPatch(defaultModelsConfig(), { preset: 'economy' });
  assert.equal(cfg.activePreset, 'economy');
  assert.deepEqual(cfg.tierOverrides, BUILTIN_PRESETS.economy);

  cfg = mergeModelsPatch(cfg, { tierOverrides: { developer: 'deep' } });
  assert.equal(cfg.activePreset, null, 'a manual tier edit no longer matches the preset exactly');
  assert.equal(cfg.tierOverrides.developer, 'deep');
  assert.equal(cfg.tierOverrides.qa, 'light', 'other preset overrides are kept');

  cfg = mergeModelsPatch(cfg, { tierOverrides: { developer: null } });
  assert.ok(!('developer' in cfg.tierOverrides), 'null clears the override back to the pack default');
});

test('models: mergeModelsPatch merges modelMappings per tool and tier, and null unsets just that tier', () => {
  let cfg = mergeModelsPatch(defaultModelsConfig(), { modelMappings: { copilot: { light: 'a', deep: 'b' } } });
  assert.deepEqual(cfg.modelMappings.copilot, { light: 'a', deep: 'b' });
  cfg = mergeModelsPatch(cfg, { modelMappings: { copilot: { light: null }, kiro: { deep: 'c' } } });
  assert.deepEqual(cfg.modelMappings.copilot, { deep: 'b' });
  assert.deepEqual(cfg.modelMappings.kiro, { deep: 'c' });
});

test('models: mergeModelsPatch refuses an unknown preset', () => {
  assert.throws(() => mergeModelsPatch(defaultModelsConfig(), { preset: 'nope' }), /unknown preset/);
});

test('models: mergeModelsPatch applies a preset and layers tierOverrides/modelMappings from the same patch (nothing silently dropped)', () => {
  const cfg = mergeModelsPatch(defaultModelsConfig(), {
    preset: 'economy',
    tierOverrides: { developer: 'standard' },
    modelMappings: { copilot: { light: 'fast-model' } },
  });
  assert.equal(cfg.tierOverrides.developer, 'standard', 'the explicit edit on top of the preset is kept');
  assert.equal(cfg.tierOverrides.qa, 'light', 'the rest of the preset is kept');
  assert.deepEqual(cfg.modelMappings.copilot, { light: 'fast-model' }, 'modelMappings is not dropped when preset is also present');
  assert.equal(cfg.activePreset, null, 'a layered manual edit no longer matches the preset exactly');
});

test('models: mergeModelsPatch applies a preset with modelMappings only (no explicit tierOverrides) and keeps activePreset', () => {
  const cfg = mergeModelsPatch(defaultModelsConfig(), { preset: 'economy', modelMappings: { kiro: { deep: 'm' } } });
  assert.equal(cfg.activePreset, 'economy');
  assert.deepEqual(cfg.tierOverrides, BUILTIN_PRESETS.economy);
  assert.deepEqual(cfg.modelMappings.kiro, { deep: 'm' });
});

test('models: savePreset saves the current tierOverrides (or explicit overrides) under a name; deletePreset removes a saved preset', () => {
  let cfg = mergeModelsPatch(defaultModelsConfig(), { tierOverrides: { developer: 'deep' }, savePreset: { name: 'my-mix' } });
  assert.deepEqual(cfg.presets['my-mix'], { developer: 'deep' });
  assert.deepEqual(allPresets(cfg)['my-mix'], { developer: 'deep' });

  cfg = mergeModelsPatch(cfg, { preset: 'my-mix' });
  assert.equal(cfg.activePreset, 'my-mix');

  cfg = mergeModelsPatch(cfg, { savePreset: { name: 'explicit', overrides: { qa: 'light' } } });
  assert.deepEqual(cfg.presets.explicit, { qa: 'light' });

  const deleted = mergeModelsPatch(cfg, { deletePreset: 'my-mix' });
  assert.ok(!('my-mix' in deleted.presets));
  assert.equal(deleted.activePreset, null, 'deleting the active preset clears activePreset');
});

test('models: deletePreset refuses a built-in that has no saved override', () => {
  assert.throws(() => mergeModelsPatch(defaultModelsConfig(), { deletePreset: 'economy' }), /built-in preset and cannot be deleted/);
  assert.throws(() => mergeModelsPatch(defaultModelsConfig(), { deletePreset: 'nonsense' }), /unknown preset/);
});

test('models: a built-in name can be "deleted" only to remove the user\'s own override of it (the built-in itself stays available)', () => {
  let cfg = validateModelsConfig({ presets: { economy: { coordinator: 'light' } } });
  cfg = mergeModelsPatch(cfg, { deletePreset: 'economy' });
  assert.ok(!('economy' in cfg.presets));
  assert.deepEqual(allPresets(cfg).economy, BUILTIN_PRESETS.economy, 'the built-in itself remains');
});

test('models: U+2028/U+2029 (line/paragraph separator) are refused in a model id, like control characters', () => {
  assert.throws(() => validateModelsConfig({ modelMappings: { copilot: { light: 'bad\u2028id' } } }), /no control or line\/paragraph separator/);
  assert.throws(() => validateModelsConfig({ modelMappings: { copilot: { light: 'bad\u2029id' } } }), /no control or line\/paragraph separator/);
  assert.throws(() => validateModelsConfig({ modelMappings: { copilot: { light: 'bad\nid' } } }), /no control or line\/paragraph separator/);
});

test('models: allPresets lets a saved preset of the same name replace a built-in', () => {
  const cfg = validateModelsConfig({ presets: { economy: { coordinator: 'light' } } });
  assert.deepEqual(allPresets(cfg).economy, { coordinator: 'light' });
  assert.deepEqual(allPresets(defaultModelsConfig())['max-quality'], BUILTIN_PRESETS['max-quality']);
});

test('models: read/write round-trip through ~/.cairn/config.json, keeping other top-level keys', () => {
  const home = tmpHome();
  try {
    writeFileSync(join(home, 'config.json'), `${JSON.stringify({ vault: '/tmp/vault' }, null, 2)}\n`);
    assert.deepEqual(readModelsConfig({ home }), defaultModelsConfig());
    const written = writeModelsConfig({ tierOverrides: { developer: 'deep' } }, { home });
    assert.equal(written.tierOverrides.developer, 'deep');
    const onDisk = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'));
    assert.equal(onDisk.vault, '/tmp/vault', 'writing models keeps the other config keys');
    assert.deepEqual(readModelsConfig({ home }), written);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('models: a corrupt models key falls back to defaults instead of throwing (migration-safe)', () => {
  const home = tmpHome();
  try {
    writeFileSync(join(home, 'config.json'), `${JSON.stringify({ models: { tierOverrides: { dev: 'nonsense-tier' } } }, null, 2)}\n`);
    assert.deepEqual(readModelsConfig({ home }), defaultModelsConfig());
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('models: a tier takes an ordered list (first choice then fallbacks); one model stays a plain string', () => {
  const v = validateModelsConfig({ modelMappings: { kiro: { deep: ['a', ' b ', 'a'], light: ['c'], standard: [] } } });
  assert.deepEqual(v.modelMappings.kiro, { deep: ['a', 'b'], light: 'c' }, 'trimmed, repeats dropped, one-element list collapses, empty list unsets');
  assert.throws(() => validateModelsConfig({ modelMappings: { kiro: { deep: ['a', 'b', 'c', 'd', 'e', 'f'] } } }), /at most 5/);
  assert.throws(() => validateModelsConfig({ modelMappings: { kiro: { deep: ['a', ''] } } }), /deep\[1\] must be a non-empty string/);
  assert.deepEqual(modelCandidates('x'), ['x']);
  assert.deepEqual(modelCandidates(undefined), []);
});

test('models: available lists ids or { id, cost }, refuses unknown keys and long notes; agentModels hold one id per tool', () => {
  const v = validateModelsConfig({
    available: { kiro: ['a', { id: 'b', cost: '1.3x' }, { id: 'a', cost: '9x' }, { id: 'c', cost: '' }] },
    agentModels: { qa: { kiro: ' own ', copilot: null }, coach: {} },
  });
  assert.deepEqual(v.available.kiro, ['a', { id: 'b', cost: '1.3x' }, 'c']);
  assert.deepEqual(availableModels('kiro', v), [{ id: 'a', cost: null }, { id: 'b', cost: '1.3x' }, { id: 'c', cost: null }]);
  assert.equal(availableModels('copilot', v), null, 'nothing declared: no filtering');
  assert.deepEqual(v.agentModels, { qa: { kiro: 'own' } });
  assert.throws(() => validateModelsConfig({ available: { kiro: [{ id: 'a', price: 1 }] } }), /available\.kiro\[0\]\.price must be an object/);
  assert.throws(() => validateModelsConfig({ available: { kiro: [{ id: 'a', rate: 1 }] } }), /unknown key "rate"/);
  assert.throws(() => validateModelsConfig({ available: { kiro: [{ id: 'a', cost: 'x'.repeat(25) }] } }), /at most 24/);
  assert.throws(() => validateModelsConfig({ available: { kiro: 'a' } }), /must be a list/);
  assert.throws(() => validateModelsConfig({ agentModels: { qa: { kiro: ['a'] } } }), /agentModels\.qa\.kiro must be a non-empty string/);
});

test('models: resolveModel walks agent model, then the tier list against the offered models, then the tool default', () => {
  const models = validateModelsConfig({
    modelMappings: { kiro: { deep: ['a', 'b'] } },
    available: { kiro: ['b'] },
    agentModels: { qa: { kiro: 'own' } },
  });
  assert.deepEqual(resolveModel('kiro', 'planner', 'deep', models), { model: 'b', source: 'tier', tier: 'deep', candidates: ['a', 'b'], skipped: ['a'] });
  assert.equal(resolveModel('kiro', 'qa', 'deep', models).source, 'agent');
  assert.deepEqual(resolveModel('kiro', 'planner', 'light', models), { model: null, source: null, tier: 'light', candidates: [], skipped: [] });
  assert.equal(resolveModel('kiro', 'planner', 'deep', { ...models, available: { kiro: ['z'] } }).model, null, 'none offered: tool default');
  assert.equal(agentModel('kiro', 'planner', 'deep', models), 'b');
  assert.equal(effectiveModel('kiro', 'deep', models), 'b');
});

test('models: mergeModelsPatch sets and clears agent models and offered lists', () => {
  let cfg = mergeModelsPatch(defaultModelsConfig(), { agentModels: { qa: { kiro: 'x', copilot: 'y' } }, available: { kiro: ['x'] } });
  assert.deepEqual(cfg.agentModels, { qa: { kiro: 'x', copilot: 'y' } });
  cfg = mergeModelsPatch(cfg, { agentModels: { qa: { kiro: null } } });
  assert.deepEqual(cfg.agentModels, { qa: { copilot: 'y' } });
  cfg = mergeModelsPatch(cfg, { agentModels: { qa: null }, available: { kiro: null } });
  assert.deepEqual([cfg.agentModels, cfg.available], [{}, {}]);
  cfg = mergeModelsPatch(cfg, { modelMappings: { kiro: { deep: ['a', 'b'] } } });
  cfg = mergeModelsPatch(cfg, { modelMappings: { kiro: { deep: [] } } });
  assert.deepEqual(cfg.modelMappings, {}, 'an empty list clears the tier');
});

test('models: built-in presets cover every shipped role', () => {
  for (const name of ['economy', 'max-quality']) {
    for (const role of ['coordinator', 'planner', 'developer', 'qa', 'committer', 'docs-keeper', 'brain-keeper', 'coach', 'researcher', 'presenter', 'designer']) {
      assert.ok(TIERS.includes(BUILTIN_PRESETS[name][role]), `${name}.${role}`);
    }
  }
});

test('models: `*` in a preset or tierOverrides reaches every agent it does not name', () => {
  const cfg = mergeModelsPatch(defaultModelsConfig(), { preset: 'economy' });
  assert.equal(cfg.tierOverrides['*'], 'light');
  assert.equal(effectiveTier('jira-expert', 'deep', cfg), 'light', 'a pack agent follows the built-in preset');
  assert.equal(effectiveTier('coordinator', 'deep', cfg), 'standard', 'a named agent wins over *');
  const max = mergeModelsPatch(defaultModelsConfig(), { preset: 'max-quality' });
  assert.equal(effectiveTier('drawio-diagrammer', 'light', max), 'deep');
  const saved = validateModelsConfig({ presets: { mine: { '*': 'standard', qa: 'deep' } } });
  assert.deepEqual(saved.presets.mine, { '*': 'standard', qa: 'deep' });
  assert.throws(() => validateModelsConfig({ tierOverrides: { '**': 'light' } }), /not a valid agent name/);
});
