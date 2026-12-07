import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { copilotAdapter } from '../adapters/copilot/index.mjs';
import { kiroAdapter } from '../adapters/kiro/index.mjs';
import { MANAGED_MARKER } from '../core/lint/definitions.mjs';

const teamRoot = fileURLToPath(new URL('../packs/team/', import.meta.url));
const agents = JSON.parse(readFileSync(join(teamRoot, 'agents.json'), 'utf8')).agents;
const coreRoles = ['planner', 'developer', 'qa', 'committer', 'docs-keeper', 'brain-keeper'];
const workflowSkills = ['session-start', 'session-close', 'feature', 'review'];
const providerSpecific = /copilot|claude|kiro|example-org|\$ARGUMENTS|\{\{@|`brain (search|get|new|append|link|lint|context)/i;
const home = join('C:', 'cairn-test-home', '.cairn');

test('core team contracts are compact, sectioned and provider-neutral', () => {
  for (const name of coreRoles) {
    const contract = agents.find((agent) => agent.name === name)?.contract;
    assert.ok(contract, `${name} is defined`);
    const size = Buffer.byteLength(contract);
    assert.ok(size >= 1536 && size <= 5120, `${name} contract is ${size} bytes`);
    for (const section of ['## When to use', '## Workflow', '## Rules', '## Output format']) {
      assert.ok(contract.includes(section), `${name} has "${section}"`);
    }
    assert.doesNotMatch(contract, providerSpecific, `${name} is provider-neutral`);
  }
});

test('merged roles keep their modes and read-only roles keep their tools', () => {
  const byName = Object.fromEntries(agents.map((agent) => [agent.name, agent]));
  assert.match(byName.developer.contract, /## Isolated mode[\s\S]*worktree/);
  assert.match(byName.developer.contract, /## Cleanup mode/);
  assert.match(byName.developer.contract, /## Diagram mode/);
  assert.match(byName.planner.contract, /## Discovery mode/);
  assert.match(byName.qa.contract, /## Evaluation mode/);
  assert.deepEqual(byName.planner.tools, ['read', 'search']);
  assert.deepEqual(byName.qa.tools, ['read', 'search', 'run']);
  assert.deepEqual(byName.committer.tools, ['read', 'run']);
});

for (const [adapter, base] of [[copilotAdapter, '.copilot'], [kiroAdapter, '.kiro']]) {
  test(`${adapter.id} renders team workflow skills with the managed marker`, async () => {
    const entries = await adapter.render({ home, packs: new Set(['team', 'brain-skill']) });
    for (const name of workflowSkills) {
      const skill = entries.find(({ path }) => path.endsWith(join(base, 'skills', name, 'SKILL.md')));
      assert.ok(skill, `${name} is rendered`);
      assert.ok(skill.content.includes(MANAGED_MARKER));
      assert.ok(Buffer.byteLength(skill.content) < 3072, `${name} is under 3 KB`);
      assert.doesNotMatch(skill.content, providerSpecific);
    }
    const cairn = entries.find(({ path }) => path.endsWith(join(base, 'skills', 'cairn', 'SKILL.md')));
    assert.match(cairn.content, /^name: cairn$/m);
    assert.match(cairn.content, /brain_context/, 'brain-skill wins over the team cairn skill');
  });

  test(`${adapter.id} skips duplicate skill names deterministically when example-org is enabled`, async () => {
    const entries = await adapter.render({ home, packs: new Set(['team', 'brain-skill', 'example-org']) });
    const targets = entries.filter(({ name }) => name?.startsWith('file:')).map(({ path }) => path);
    assert.equal(new Set(targets).size, targets.length, 'every install target is unique');
    for (const name of workflowSkills) {
      const copies = entries.filter(({ path }) => path.endsWith(join(base, 'skills', name, 'SKILL.md')));
      assert.equal(copies.length, 1, `${name} has one install target`);
      assert.equal(copies[0].content, readFileSync(join(teamRoot, 'skills', name, 'SKILL.md'), 'utf8')
        .replace(/\r\n/g, '\n').replace('\n---\n', `\n---\n\n${MANAGED_MARKER}\n`), `${name} comes from the team pack`);
    }
    assert.ok(entries.some(({ path }) => path.endsWith(join(base, 'skills', 'board-init', 'SKILL.md'))), 'example-org-only skills still render');
  });
}
