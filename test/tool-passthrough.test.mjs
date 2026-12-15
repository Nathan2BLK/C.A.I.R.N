// Tool passthrough: native options Cairn does not model, per tool and per agent, survive every
// re-render; keys Cairn owns are refused and listed, never dropped silently.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { claudeCodeAdapter } from '../adapters/claude-code/index.mjs';
import { copilotAdapter } from '../adapters/copilot/index.mjs';
import { kiroAdapter } from '../adapters/kiro/index.mjs';
import { checkDeterminism } from '../core/check/check.mjs';
import { loadConfig, validateConfig } from '../core/config.mjs';
import { agentPassthrough, passthroughReport, validatePassthrough } from '../core/config/passthrough.mjs';

const cli = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));
const PACKS = ['core', 'dev'];

const PASSTHROUGH = {
  'claude-code': { agents: { '*': { color: 'blue', name: 'renamed' }, qa: { effort: 'high', maxTurns: 40 } } },
  copilot: { agents: { coordinator: { 'argument-hint': 'What to do', tools: ['read'] } } },
  vscode: { agents: { '*': { target: 'vscode' }, coordinator: { 'argument-hint': 'Other hint' } } },
  kiro: { agents: { '*': { includePowers: true, keyboardShortcut: 'ctrl+shift+c', permissions: {} }, qa: { excludedTools: ['knowledge'], toolsSettings: { shell: { autoAllowReadonly: true } } } } },
};

function fakeHome(passthrough = PASSTHROUGH) {
  const user = mkdtempSync(join(tmpdir(), 'cairn-passthrough-'));
  const home = join(user, '.cairn');
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'config.json'), JSON.stringify({ packs: PACKS, passthrough }));
  return { user, home };
}

const run = (home, ...args) => spawnSync(process.execPath, [cli, ...args, '--home', home], { encoding: 'utf8' });
const frontmatter = (text) => text.split('---')[1];

test('passthrough schema: tools, agents, allow and values are validated; config.json accepts the key', () => {
  assert.equal(validatePassthrough(PASSTHROUGH), true);
  assert.throws(() => validatePassthrough({ cursor: { agents: {} } }), /unknown tool "cursor"/);
  assert.throws(() => validatePassthrough({ kiro: { agent: {} } }), /unknown key "agent"/);
  assert.throws(() => validatePassthrough({ kiro: { allow: ['tools'] } }), /allow must be a list of model/);
  assert.throws(() => validatePassthrough({ kiro: { agents: { 'Bad Name': {} } } }), /not a role name/);
  assert.throws(() => validatePassthrough({ kiro: { agents: { qa: { 'a b': 1 } } } }), /not a valid option name/);
  assert.throws(() => validatePassthrough({ kiro: { agents: { qa: { x: { ['__proto__']: 1 } } } } }), /reserved key/);
  assert.equal(validateConfig({ passthrough: PASSTHROUGH }), true);
  assert.throws(() => validateConfig({ passthrough: { kiro: 1 } }), /Config key passthrough: kiro must be an object/);
  const { user, home } = fakeHome();
  try {
    assert.deepEqual(loadConfig({ home }).passthrough, PASSTHROUGH);
  } finally {
    rmSync(user, { recursive: true, force: true });
  }
});

test('a role entry wins over *, owned keys are refused, model needs allow', () => {
  const result = agentPassthrough(PASSTHROUGH, ['claude-code'], 'qa');
  assert.deepEqual(result.set, { color: 'blue', effort: 'high', maxTurns: 40 });
  assert.deepEqual(result.refused.map(({ agent, key }) => `${agent}.${key}`), ['*.name']);
  const model = { kiro: { agents: { '*': { model: 'x' } } } };
  assert.equal(agentPassthrough(model, ['kiro'], 'qa').refused[0].key, 'model');
  assert.deepEqual(agentPassthrough({ kiro: { ...model.kiro, allow: ['model'] } }, ['kiro'], 'qa').set, { model: 'x' });
  const marker = agentPassthrough({ kiro: { agents: { qa: { welcomeMessage: 'cairn:managed-file' } } } }, ['kiro'], 'qa');
  assert.match(marker.refused[0].reason, /Cairn marker/);
});

test('Claude Code: frontmatter carries the passthrough keys after Cairn\'s own, name stays Cairn\'s', async () => {
  const { user, home } = fakeHome();
  try {
    const entries = await claudeCodeAdapter.render({ home, packs: new Set(PACKS) });
    const qa = entries.find(({ path }) => path.endsWith(join('agents', 'qa.md')) && path.includes('.claude'));
    const head = frontmatter(qa.content);
    assert.match(head, /^name: qa$/m);
    assert.match(head, /^color: "blue"$/m);
    assert.match(head, /^effort: "high"$/m);
    assert.match(head, /^maxTurns: 40$/m);
    assert.doesNotMatch(head, /renamed/);
    assert.equal(head.match(/^model:/gm)?.length ?? 0, 1);
  } finally {
    rmSync(user, { recursive: true, force: true });
  }
});

test('Copilot and VS Code: both land in the Copilot agent files; tools refused; a conflicting value is refused', async () => {
  const { user, home } = fakeHome();
  try {
    const entries = await copilotAdapter.render({ home, packs: new Set(PACKS) });
    const coordinator = entries.find(({ path }) => path.endsWith('coordinator.agent.md') && path.includes('.copilot'));
    const head = frontmatter(coordinator.content);
    assert.match(head, /^argument-hint: "What to do"$/m);
    assert.match(head, /^target: "vscode"$/m);
    assert.equal(head.match(/^tools:/gm).length, 1);
    assert.doesNotMatch(head, /^tools: \["read"\]/m);
    const report = passthroughReport(PASSTHROUGH, ['coordinator', 'qa']);
    assert.ok(report.refused.some(({ tool, key }) => tool === 'copilot' && key === 'tools'));
    assert.ok(report.refused.some(({ tool, key, reason }) => tool === 'vscode' && key === 'argument-hint' && /conflicts/.test(reason)));
  } finally {
    rmSync(user, { recursive: true, force: true });
  }
});

test('Kiro: JSON fields are added, permissions stay Cairn\'s, model allowed replaces Cairn\'s', async () => {
  const { user, home } = fakeHome({ kiro: { allow: ['model'], agents: { ...PASSTHROUGH.kiro.agents, qa: { ...PASSTHROUGH.kiro.agents.qa, model: 'my-model' } } } });
  try {
    const entries = await kiroAdapter.render({ home, packs: new Set(PACKS) });
    const qa = JSON.parse(entries.find(({ path }) => path.endsWith('cairn-qa.json') && path.includes('.kiro')).content);
    assert.equal(qa.includePowers, true);
    assert.deepEqual(qa.excludedTools, ['knowledge']);
    // Kiro CLI 2.x fields that V3 ignores, or that make V3 skip the profile, are refused, never written.
    assert.equal(qa.keyboardShortcut, undefined);
    assert.equal(qa.toolsSettings, undefined);
    assert.equal(qa.model, 'my-model');
    assert.equal(qa.permissions.rules[0].effect, 'deny');
    assert.equal(qa.name, 'cairn-qa');
  } finally {
    rmSync(user, { recursive: true, force: true });
  }
});

test('cairn install: dry run lists applied and refused keys; options survive re-render; second run changes nothing', () => {
  const passthrough = { ...PASSTHROUGH, kiro: { agents: { ...PASSTHROUGH.kiro.agents, ghost: { a: 1 } } } };
  const { user, home } = fakeHome(passthrough);
  try {
    const dry = run(home, 'install', '--dry-run');
    assert.equal(dry.status, 0, dry.stderr);
    const plan = JSON.parse(dry.stdout);
    assert.ok(plan.passthrough.applied.some(({ file, agent, keys }) => file === 'claude-code' && agent === 'qa' && keys.includes('effort')));
    const refused = plan.passthrough.refused.map(({ tool, agent, key }) => `${tool}.${agent}.${key}`);
    for (const key of ['claude-code.*.name', 'copilot.coordinator.tools', 'kiro.*.permissions', 'kiro.*.keyboardShortcut', 'kiro.qa.toolsSettings', 'vscode.coordinator.argument-hint']) {
      assert.ok(refused.includes(key), `${key} refused`);
    }
    // A `*` refusal is listed once, not once per agent.
    assert.equal(refused.filter((key) => key === 'claude-code.*.name').length, 1);
    assert.deepEqual(plan.passthrough.unknownAgents, [{ tool: 'kiro', agent: 'ghost' }]);
    assert.ok(plan.warnings.some(({ rule }) => rule === 'passthrough-refused'));
    assert.ok(plan.warnings.some(({ rule }) => rule === 'passthrough-unknown-agent'));

    assert.equal(run(home, 'install', '--apply').status, 0);
    const qa = join(user, '.claude', 'skills', 'cairn', 'agents', 'qa.md');
    assert.ok(existsSync(qa));
    assert.match(readFileSync(qa, 'utf8'), /^effort: "high"$/m);
    // Re-render: an unrelated config change keeps the options; a second apply changes nothing.
    const config = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'));
    writeFileSync(join(home, 'config.json'), JSON.stringify({ ...config, models: { tierOverrides: { qa: 'deep' } } }));
    assert.equal(run(home, 'install', '--apply').status, 0);
    assert.match(readFileSync(qa, 'utf8'), /^effort: "high"$/m);
    assert.match(readFileSync(join(user, '.kiro', 'agents', 'cairn-qa.json'), 'utf8'), /"includePowers": true/);
    assert.deepEqual(JSON.parse(run(home, 'install', '--dry-run').stdout).changed, []);
  } finally {
    rmSync(user, { recursive: true, force: true });
  }
});

test('render determinism holds with passthrough options', async () => {
  const passthrough = { kiro: { agents: { '*': { b: 2, a: 1 } } }, 'claude-code': { agents: { '*': { z: 1, color: 'red' } } } };
  const adapters = [claudeCodeAdapter, kiroAdapter, copilotAdapter].map((adapter) => ({
    id: adapter.id,
    render: (options) => adapter.render({ ...options, passthrough }),
  }));
  const result = await checkDeterminism({ adapters, packs: PACKS });
  assert.deepEqual(result.differing, []);
  assert.deepEqual(result.findings, []);
  // Keys are written sorted, whatever their order in config.json.
  const { user, home } = fakeHome(passthrough);
  try {
    const kiro = await kiroAdapter.render({ home, packs: new Set(PACKS) });
    const keys = Object.keys(JSON.parse(kiro.find(({ path }) => path.endsWith('cairn-qa.json') && path.includes('.kiro')).content));
    assert.ok(keys.indexOf('a') < keys.indexOf('b'));
  } finally {
    rmSync(user, { recursive: true, force: true });
  }
});
