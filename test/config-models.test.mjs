// core/config/models.mjs: per-agent tier overrides, per-tool model mappings and economic presets.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  BUILTIN_PRESETS, MODEL_TOOLS, TIERS, allPresets, defaultModelsConfig, effectiveModel, effectiveTier,
  mergeModelsPatch, readModelsConfig, validateModelsConfig, writeModelsConfig,
} from '../core/config/models.mjs';

function tmpHome() {
  return mkdtempSync(join(tmpdir(), 'cairn-models-'));
}

test('models: defaults are empty (no override unless the user set one)', () => {
  assert.deepEqual(defaultModelsConfig(), { tierOverrides: {}, modelMappings: {}, presets: {}, activePreset: null });
  assert.deepEqual(validateModelsConfig(undefined), defaultModelsConfig());
  assert.deepEqual(validateModelsConfig(null), defaultModelsConfig());
});

test('models: TIERS matches the shipped tier vocabulary and MODEL_TOOLS are the adapters that render a model key', () => {
  assert.deepEqual([...TIERS], ['light', 'standard', 'deep']);
  assert.deepEqual([...MODEL_TOOLS], ['copilot', 'kiro']);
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
