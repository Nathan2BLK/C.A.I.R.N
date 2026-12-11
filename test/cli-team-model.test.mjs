// `cairn team model`: list/set-tier/set-model/preset stage a change in config.json; apply renders it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const cli = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));

function run(home, ...args) {
  return spawnSync(process.execPath, [cli, ...args, '--home', home], { encoding: 'utf8' });
}

function tmpHome() {
  const home = mkdtempSync(join(tmpdir(), 'cairn-team-cli-'));
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'config.json'), JSON.stringify({ packs: ['core', 'dev'] }));
  return home;
}

test('cairn team model list starts with no overrides and lists built-in presets', () => {
  const home = tmpHome();
  try {
    const result = run(home, 'team', 'model', 'list');
    assert.equal(result.status, 0, result.stderr);
    const models = JSON.parse(result.stdout);
    assert.deepEqual(models.tierOverrides, {});
    assert.ok(models.presets.economy);
    assert.deepEqual(models.tiers, ['light', 'standard', 'deep']);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('cairn team model set-tier / set-model stage config.json; apply renders the model key', () => {
  const home = tmpHome();
  try {
    assert.equal(run(home, 'team', 'model', 'set-tier', 'developer', 'deep').status, 0);
    assert.equal(run(home, 'team', 'model', 'set-model', 'copilot', 'deep', 'gpt-5-example').status, 0);
    const config = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'));
    assert.equal(config.models.tierOverrides.developer, 'deep');
    assert.equal(config.models.modelMappings.copilot.deep, 'gpt-5-example');

    const apply = run(home, 'team', 'model', 'apply');
    assert.equal(apply.status, 0, apply.stderr);
    const devFile = readFileSync(join(home, 'rendered', 'copilot', 'agents', 'developer.agent.md'), 'utf8');
    assert.match(devFile, /^model: "gpt-5-example"$/m);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('cairn team model preset applies a built-in preset; set-tier clear removes the override', () => {
  const home = tmpHome();
  try {
    assert.equal(run(home, 'team', 'model', 'preset', 'economy').status, 0);
    let config = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'));
    assert.equal(config.models.activePreset, 'economy');
    assert.equal(config.models.tierOverrides.developer, 'light');

    assert.equal(run(home, 'team', 'model', 'set-tier', 'developer', 'clear').status, 0);
    config = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'));
    assert.ok(!('developer' in config.models.tierOverrides));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('cairn team model save-preset / delete-preset: custom presets persist; built-ins cannot be deleted', () => {
  const home = tmpHome();
  try {
    assert.equal(run(home, 'team', 'model', 'set-tier', 'developer', 'deep').status, 0);
    assert.equal(run(home, 'team', 'model', 'save-preset', 'my-mix').status, 0);
    let config = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'));
    assert.deepEqual(config.models.presets['my-mix'], { developer: 'deep' });

    assert.equal(run(home, 'team', 'model', 'save-preset', 'explicit', 'qa=light', 'coach=deep').status, 0);
    config = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'));
    assert.deepEqual(config.models.presets.explicit, { qa: 'light', coach: 'deep' });

    assert.equal(run(home, 'team', 'model', 'delete-preset', 'my-mix').status, 0);
    config = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'));
    assert.ok(!('my-mix' in config.models.presets));

    const builtin = run(home, 'team', 'model', 'delete-preset', 'economy');
    assert.equal(builtin.status, 1);
    assert.match(builtin.stderr, /built-in preset and cannot be deleted/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('cairn team model refuses a bad tier and an unknown preset', () => {
  const home = tmpHome();
  try {
    const badTier = run(home, 'team', 'model', 'set-tier', 'developer', 'fast');
    assert.equal(badTier.status, 1);
    assert.match(badTier.stderr, /tier must be/);
    const badPreset = run(home, 'team', 'model', 'preset', 'nonsense');
    assert.equal(badPreset.status, 1);
    assert.match(badPreset.stderr, /unknown preset/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('cairn team model set-model takes fallbacks, set-available filters them, set-agent-model overrides one agent', () => {
  const home = tmpHome();
  try {
    assert.equal(run(home, 'team', 'model', 'set-model', 'kiro', 'deep', 'strong-x,medium-x').status, 0);
    assert.equal(run(home, 'team', 'model', 'set-available', 'kiro', 'medium-x=1.3x', 'small-x').status, 0);
    assert.equal(run(home, 'team', 'model', 'set-agent-model', 'coach', 'kiro', 'small-x').status, 0);
    const config = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'));
    assert.deepEqual(config.models.modelMappings.kiro.deep, ['strong-x', 'medium-x']);
    assert.deepEqual(config.models.available.kiro, [{ id: 'medium-x', cost: '1.3x' }, 'small-x']);
    assert.deepEqual(config.models.agentModels, { coach: { kiro: 'small-x' } });

    assert.equal(run(home, 'team', 'model', 'apply').status, 0);
    const kiroAgent = (name) => JSON.parse(readFileSync(join(home, 'rendered', 'kiro', 'agents', `cairn-${name}.json`), 'utf8'));
    assert.equal(kiroAgent('planner').model, 'medium-x');
    assert.equal(kiroAgent('coach').model, 'small-x');

    assert.equal(run(home, 'team', 'model', 'set-agent-model', 'coach', 'kiro', 'clear').status, 0);
    assert.equal(run(home, 'team', 'model', 'set-available', 'kiro', 'clear').status, 0);
    const cleared = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'));
    assert.deepEqual([cleared.models.agentModels, cleared.models.available], [{}, {}]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
