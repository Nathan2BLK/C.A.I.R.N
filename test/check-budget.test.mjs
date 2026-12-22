import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { copilotAdapter } from '../adapters/copilot/index.mjs';
import { agentFileParts, claudeCodeAdapter } from '../adapters/claude-code/index.mjs';
import { kiroAdapter } from '../adapters/kiro/index.mjs';
import { runBudget, runCheck } from '../cli/commands/check.mjs';
import { BUDGETS, alwaysLoadedLimit, countWords, measureBudget } from '../core/check/budget.mjs';
import { main } from '../cli/bin/cairn.mjs';
import { useExamplePacks } from './support/example-packs.mjs';

// Organisation-pack behaviour is tested on the neutral fixture pack; the real one tests itself in its own folder.
useExamplePacks();

async function capture(action) {
  const lines = [];
  const original = console.log;
  console.log = (...parts) => lines.push(parts.join(' '));
  try {
    return { code: await action(), output: lines.join('\n') };
  } finally {
    console.log = original;
  }
}

function tempHome(packs) {
  const home = mkdtempSync(join(tmpdir(), 'cairn-check-home-'));
  if (packs) writeFileSync(join(home, 'config.json'), JSON.stringify({ packs }));
  return home;
}

const words = (count) => Array.from({ length: count }, (_, index) => `w${index}`).join(' ');

// Minimal harness: files keyed by their path below rendered/<id>/.
function fakeAdapter(id, files) {
  return {
    id,
    async render({ home, packs }) {
      return Object.entries(files(packs)).map(([file, content]) => ({
        path: join(home, 'rendered', id, file), name: `render:${file}`, content, operation: 'file',
      }));
    },
  };
}

const oversized = [
  fakeAdapter('copilot', (packs) => ({
    'copilot-instructions.md': words(BUDGETS.instructions + 100 + (packs.has('extra') ? 300 : 0)),
    'agents/coordinator.agent.md': words(BUDGETS.coordinator + 500),
    'agents/helper.agent.md': words(BUDGETS.agent + 1),
    'skills/big/SKILL.md': `---\nname: big\n---\n${words(BUDGETS.skill + 1)}`,
  })),
  fakeAdapter('kiro', () => ({ 'steering/cairn.md': `---\ninclusion: always\n---\n${words(10)}` })),
];

test('budget: real packs fit their budgets and every rendered artifact is listed', async () => {
  const home = tempHome();
  try {
    const { code, output } = await capture(() => runBudget(['--json', '--home', home]));
    assert.equal(code, 0);
    const result = JSON.parse(output);
    assert.deepEqual(result.harnesses.map(({ harness }) => harness), ['copilot', 'kiro', 'claude-code']);
    for (const [harness, adapter] of [[result.harnesses[0], copilotAdapter], [result.harnesses[1], kiroAdapter]]) {
      assert.ok(harness.alwaysLoaded.words > 0 && harness.alwaysLoaded.words <= BUDGETS.alwaysLoaded);
      assert.equal(harness.alwaysLoaded.words, harness.instructions.words + harness.coordinator.words);
      assert.equal(harness.instructions.files.length, 1);
      assert.equal(harness.coordinator.files.length, 1);
      const rendered = (await adapter.render({ home: join(home), packs: new Set(result.packs) }))
        .filter(({ path }) => path.startsWith(join(home, 'rendered', adapter.id)));
      assert.equal(harness.artifacts.length, rendered.length, `${adapter.id}: every rendered file is measured`);
    }
    assert.equal(result.findings.filter(({ severity }) => severity !== 'info').length, 0);
    assert.deepEqual(result.harnesses[1].unbudgetedAlwaysLoaded, [], 'Kiro role steering files load on demand only');
    const text = await capture(() => main(['budget', '--home', home]));
    assert.match(text.output, /copilot\n {2}always-loaded/);
    assert.match(text.output, /kiro\n {2}always-loaded/);
    assert.match(text.output, /claude-code\n {2}always-loaded[\s\S]*agent list[\s\S]*skill list/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('check: real packs pass --strict with lint, budget and determinism reported', async () => {
  const home = tempHome();
  try {
    const { code, output } = await capture(() => runCheck(['--strict', '--json', '--home', home]));
    assert.equal(code, 0, output);
    const result = JSON.parse(output);
    assert.equal(result.ok, true);
    // Lint reports deliberate choices as info (unrestricted example-org agents); nothing may warn.
    const lintFindings = result.findings.filter(({ check }) => check === 'lint');
    assert.equal(result.lint.count, lintFindings.length);
    assert.deepEqual(lintFindings.filter(({ severity }) => severity !== 'info'), []);
    assert.ok(result.determinism.files.length > 0);
    assert.deepEqual(result.determinism.differing, []);
    assert.ok(result.determinism.files.some((file) => file.startsWith('copilot/')));
    assert.ok(result.determinism.files.some((file) => file.startsWith('kiro/')));
    assert.equal((await capture(() => main(['check', '--bogus']))).code, 1);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('check: over-budget files warn, --strict fails, advisory limits stay info', async () => {
  const home = tempHome(['core', 'dev', 'extra']);
  try {
    const plain = await capture(() => runCheck(['--json', '--home', home], { adapters: oversized }));
    assert.equal(plain.code, 0);
    const findings = JSON.parse(plain.output).findings.filter(({ check }) => check === 'budget');
    const severity = Object.fromEntries(findings.map(({ rule, file, severity: level }) => [`${rule} ${file}`, level]));
    assert.equal(severity['budget-always-loaded copilot'], 'warn');
    assert.equal(severity['budget-instructions copilot:copilot-instructions.md'], 'warn');
    assert.equal(severity['budget-coordinator copilot:agents/coordinator.agent.md'], 'warn');
    assert.equal(severity['budget-agent copilot:agents/helper.agent.md'], 'warn');
    assert.equal(severity['budget-skill copilot:skills/big/SKILL.md'], 'info');
    assert.equal(severity['budget-pack-addition copilot:extra'], 'info');
    const strict = await capture(() => runCheck(['--strict', '--home', home], { adapters: oversized }));
    assert.equal(strict.code, 1);
    assert.match(strict.output, /budget-always-loaded/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('check: advisory-only findings do not fail --strict', async () => {
  const home = tempHome(['core', 'dev']);
  const adapters = [
    fakeAdapter('copilot', () => ({ 'skills/big/SKILL.md': `---\nname: big\n---\n${words(BUDGETS.skill + 1)}` })),
    fakeAdapter('kiro', () => ({})),
    fakeAdapter('claude-code', () => ({})),
  ];
  try {
    const result = await capture(() => runCheck(['--strict', '--json', '--home', home], { adapters }));
    assert.equal(result.code, 0);
    assert.deepEqual(JSON.parse(result.output).findings.filter(({ check }) => check !== 'lint').map(({ rule }) => rule), ['budget-skill']);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('check: a non-deterministic render and a failing harness are findings, not omissions', async () => {
  const home = tempHome(['core', 'dev']);
  let counter = 0;
  const adapters = [
    fakeAdapter('copilot', () => ({ 'stable.md': 'same', 'clock.md': `rendered ${counter += 1}` })),
    { id: 'kiro', async render() { throw new Error('boom'); } },
  ];
  try {
    const result = await capture(() => runCheck(['--strict', '--json', '--home', home], { adapters }));
    assert.equal(result.code, 1);
    const report = JSON.parse(result.output);
    assert.deepEqual(report.determinism.differing, ['copilot/.cairn/rendered/copilot/clock.md']);
    assert.ok(report.findings.some(({ rule, file }) => rule === 'render-determinism' && file.endsWith('clock.md')));
    assert.ok(report.findings.some(({ check, rule, file }) => check === 'budget' && rule === 'render-failed' && file === 'kiro'));
    assert.ok(report.findings.some(({ check, rule }) => check === 'determinism' && rule === 'render-failed'));
    assert.equal(report.budget.harnesses.find(({ harness }) => harness === 'kiro').error, 'boom');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('budget: with example-org enabled the generated roster stays within the coordinator and always-loaded budgets', async () => {
  const home = tempHome(['example-org', 'brain-skill', 'core', 'dev']);
  try {
    const { code, output } = await capture(() => runBudget(['--json', '--home', home]));
    assert.equal(code, 0);
    const result = JSON.parse(output);
    for (const harness of result.harnesses) {
      assert.ok(harness.coordinator.words <= BUDGETS.coordinator, `${harness.harness} coordinator ${harness.coordinator.words}`);
      assert.ok(harness.alwaysLoaded.words <= alwaysLoadedLimit(harness.harness), `${harness.harness} always-loaded ${harness.alwaysLoaded.words}`);
      const orgAddition = harness.packAdditions.find(({ pack }) => pack === 'example-org');
      assert.ok(orgAddition.words > 0, 'the example-org roster group is counted as a pack addition');
      assert.ok(orgAddition.words <= BUDGETS.packAddition, `${harness.harness} example-org adds ${orgAddition.words}`);
    }
    assert.deepEqual(result.findings.filter(({ rule }) => ['budget-coordinator', 'budget-always-loaded', 'budget-instructions', 'budget-pack-addition'].includes(rule)), []);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// Kiro shipped at exactly 1000 of 1000 words with every shipped pack on, so the first roster line of an
// outside pack put it over. An outside pack must fit next to all of ours, on every harness.
const PACK_HEADROOM = 60;
test(`budget: with every shipped pack on, the coordinator keeps ${PACK_HEADROOM} words free for an outside pack`, async () => {
  const shipped = readdirSync(new URL('../packs/', import.meta.url), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map(({ name }) => name);
  for (const pack of ['core', 'dev', 'creative', 'manager']) assert.ok(shipped.includes(pack), pack);
  const home = tempHome(shipped);
  try {
    const { output } = await capture(() => runBudget(['--json', '--home', home]));
    const { harnesses } = JSON.parse(output);
    assert.deepEqual(harnesses.map(({ harness }) => harness).sort(), ['claude-code', 'copilot', 'kiro']);
    for (const { harness, coordinator, packAdditions } of harnesses) {
      assert.ok(packAdditions.some(({ pack, words }) => pack === 'manager' && words > 0), `${harness}: the optional packs are on`);
      assert.ok(coordinator.words <= BUDGETS.coordinator - PACK_HEADROOM, `${harness} coordinator ${coordinator.words}`);
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('budget: words are whitespace-separated tokens', () => {
  assert.equal(countWords('  one\ttwo\nthree  '), 3);
  assert.equal(countWords(''), 0);
});

// Claude Code: what the main thread led by cairn:coordinator loads on every turn, part by part.
test('budget: Claude Code counts the operating rules once, the coordinator prompt, and the agent and skill lists', async () => {
  const home = tempHome();
  try {
    const packs = ['brain-skill', 'core', 'dev'];
    const result = await measureBudget({ home, packs, adapters: [copilotAdapter, kiroAdapter, claudeCodeAdapter] });
    const claude = result.harnesses.find(({ harness }) => harness === 'claude-code');
    const base = join(home, 'rendered', 'claude-code');
    const rendered = (await claudeCodeAdapter.render({ home, packs: new Set(packs) }))
      .filter(({ path }) => path.startsWith(base))
      .map(({ path, content }) => ({ file: path.slice(base.length + 1).replaceAll('\\', '/'), content }));
    const file = (path) => rendered.find((item) => item.file === path).content;
    const agents = rendered.filter((item) => /^agents\/.+\.md$/.test(item.file));
    const skills = rendered.filter((item) => /^skills\/.+\/SKILL\.md$/.test(item.file));

    // instructions = the operating rules, exactly the core instructions, split out of the coordinator file.
    const rules = readFileSync(new URL('../packs/core/instructions.md', import.meta.url), 'utf8').trimEnd();
    assert.equal(agentFileParts(file('agents/coordinator.md')).rules, rules);
    assert.deepEqual(claude.instructions, { words: countWords(rules), limit: BUDGETS.instructions, status: 'ok', files: ['agents/coordinator.md#operating-rules'] });
    // Every agent ends with the same rules; each agent's own figure leaves them out.
    for (const agent of agents) assert.equal(agentFileParts(agent.content).rules, rules, agent.file);
    const developer = claude.artifacts.find((item) => item.file === 'agents/developer.md');
    // ... and the tools line (Cairn's mapping to Claude Code tool names, not prompt text).
    const toolsLine = file('agents/developer.md').split(/\r?\n/).find((line) => line.startsWith('tools:'));
    assert.equal(developer.words, countWords(file('agents/developer.md')) - countWords(rules) - countWords(toolsLine));
    const coordinatorTools = file('agents/coordinator.md').split(/\r?\n/).find((line) => line.startsWith('tools:'));
    assert.equal(claude.coordinator.words, countWords(file('agents/coordinator.md')) - countWords(rules) - countWords(coordinatorTools));
    // agent list = "cairn:<name>: <description>" of every agent file.
    const listed = agents.map((agent) => agentFileParts(agent.content)).map(({ name, description }) => countWords(`cairn:${name}: ${description}`));
    assert.equal(claude.agentList.words, listed.reduce((sum, value) => sum + value, 0));
    // skill list = model-invocable skills only; disable-model-invocation ones are listed apart, not dropped.
    const hidden = skills.filter((item) => /^disable-model-invocation: true$/m.test(item.content)).map((item) => item.file);
    assert.ok(hidden.length > 0 && hidden.length < skills.length);
    assert.deepEqual([...claude.notListed].sort(), [...hidden].sort());
    const shown = skills.filter((item) => !hidden.includes(item.file)).map((item) => {
      const name = /^name: (.+)$/m.exec(item.content)[1];
      const description = /^description: (.+)$/m.exec(item.content)[1].replace(/^"|"$/g, '');
      return countWords(`cairn:${name}: ${description} `);
    });
    assert.equal(claude.skillList.words, shown.reduce((sum, value) => sum + value, 0));
    // always-loaded = the four parts, against the shared limit plus the two list limits.
    assert.equal(claude.alwaysLoaded.words, claude.instructions.words + claude.coordinator.words + claude.agentList.words + claude.skillList.words);
    assert.equal(claude.alwaysLoaded.limit, BUDGETS.alwaysLoaded + BUDGETS.agentList + BUDGETS.skillList);
    assert.equal(claude.alwaysLoaded.status, 'ok');
    // Every rendered file is measured, plus the three parts that are not files of their own.
    assert.equal(claude.artifacts.length, rendered.length + 3);
    // A pack addition counts the instruction and coordinator words, as on every harness; its list
    // entries are held by the list limits.
    const without = (await measureBudget({ home, packs: ['brain-skill', 'core'], adapters: [claudeCodeAdapter] })).harnesses.find(({ harness }) => harness === 'claude-code');
    const dev = claude.packAdditions.find(({ pack }) => pack === 'dev');
    assert.equal(dev.words, claude.instructions.words + claude.coordinator.words - without.instructions.words - without.coordinator.words);
    assert.ok(claude.agentList.words > without.agentList.words && dev.status === 'ok');
    assert.deepEqual(result.findings.filter(({ severity }) => severity !== 'info'), []);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('check: an oversized Claude Code skill list or agent missing the rules fails --strict', async () => {
  const home = tempHome(['core', 'dev']);
  const agent = (name, rules) => `---\nname: ${name}\ndescription: "Use when ${name} is needed."\n---\n\n# ${name}\n\nYou are ${name}.\n${rules ? '\n# Cairn operating rules\n\n- one rule\n' : ''}`;
  const skills = Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`skills/s${index}/SKILL.md`, `---\nname: s${index}\ndescription: "${words(90)}"\n---\nbody`]));
  const adapters = [
    fakeAdapter('copilot', () => ({})),
    fakeAdapter('kiro', () => ({})),
    fakeAdapter('claude-code', () => ({ 'agents/coordinator.md': agent('coordinator', true), 'agents/helper.md': agent('helper', false), ...skills })),
  ];
  try {
    const result = await capture(() => runCheck(['--strict', '--json', '--home', home], { adapters }));
    assert.equal(result.code, 1);
    const rules = JSON.parse(result.output).findings.filter(({ check }) => check === 'budget').map(({ rule, file }) => `${rule} ${file}`);
    assert.ok(rules.includes('budget-skillList claude-code:skills/*/SKILL.md (name and description)'), rules.join('; '));
    assert.ok(rules.includes('budget-claude-code-rules claude-code'), rules.join('; '));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('agentFileParts reads an agent file back with LF or CRLF line endings (Windows checkouts)', () => {
  for (const eol of ['\n', '\r\n']) {
    const text = ['---', 'name: helper', 'description: "Use when \\"x\\"."', '---', '', '# helper', '', 'You are helper.', '', '# Cairn operating rules', '', '- one', '', '## Personal rules', '', '- mine', ''].join(eol);
    const parts = agentFileParts(text);
    assert.deepEqual([parts.name, parts.description], ['helper', 'Use when "x".']);
    assert.equal(parts.rules.replaceAll('\r', ''), '# Cairn operating rules\n\n- one\n\n## Personal rules\n\n- mine');
    assert.equal(countWords(parts.frontmatter + parts.prompt) + countWords(parts.rules), countWords(text));
  }
  assert.equal(agentFileParts('---\nname: x\n---\nno rules\n').rules, null);
});
