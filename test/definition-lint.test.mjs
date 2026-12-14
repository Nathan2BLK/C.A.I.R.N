import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { lintDefinitions } from '../core/lint/definitions.mjs';
import { main } from '../cli/bin/cairn.mjs';

async function run(args) {
  const lines = [];
  const original = console.log;
  console.log = (...parts) => lines.push(parts.join(' '));
  try {
    return { code: await main(args), output: lines.join('\n') };
  } finally {
    console.log = original;
  }
}

function syntheticPacks() {
  const root = mkdtempSync(join(tmpdir(), 'cairn-defs-'));
  const pack = join(root, 'bad');
  mkdirSync(join(pack, 'skills', 'folder-name'), { recursive: true });
  writeFileSync(join(pack, 'pack.json'), JSON.stringify({
    schema: 'cairn.pack/2', name: 'bad', version: '1.0.0', contributes: { agents: 'agents.json', skills: 'skills/' },
  }));
  const token = `ghp_${'a1B2c3D4e5'.repeat(4)}`;
  writeFileSync(join(pack, 'agents.json'), JSON.stringify({
    agents: [
      { name: 'Bad_Name', description: 'x'.repeat(300), tools: ['read', 'teleport'], contract: `Key ${token}` },
      { name: 'planner', description: 'Plan work. Use when asked.', tools: ['read', 'edit'], contract: 'Plan.' },
      { name: 'planner', description: 'Plan work. Use when asked.', tools: ['read'], contract: 'Plan.' },
      { name: 'lead', description: 'Lead a workstream. Use when asked.', tools: ['read', 'dispatch'], roster: 'Leads a workstream.', contract: 'Lead.' },
    ],
  }));
  writeFileSync(join(pack, 'skills', 'folder-name', 'SKILL.md'),
    '---\nname: other-name\ndescription: Does a thing.\n---\nSee C:\\Users\\someone\\notes.\n');
  return root;
}

test('definition lint: shipped definitions exit 0 and the core, dev and creative packs have no warnings', async () => {
  const result = await run(['lint', 'definitions']);
  assert.equal(result.code, 0);
  assert.equal((await run(['lint'])).code, 0);
  assert.deepEqual(lintDefinitions().filter((finding) => /^(core|dev|creative)\//.test(finding.file)), []);
});

test('definition lint: synthetic bad definitions report the expected rules', () => {
  const root = syntheticPacks();
  try {
    const rules = new Set(lintDefinitions({ root }).map((finding) => finding.rule));
    for (const rule of [
      'agent-name', 'agent-description-length', 'agent-tools-unknown', 'agent-readonly-edit',
      'contract-secret', 'skill-name', 'absolute-user-path', 'agent-name-unique', 'agent-dispatch-specialist',
    ]) assert.ok(rules.has(rule), `missing ${rule}`);
    const first = lintDefinitions({ root })[0];
    assert.deepEqual(Object.keys(first).sort(), ['file', 'message', 'rule', 'severity']);
    assert.equal(first.severity, 'warn');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('definition lint: --strict exits non-zero on warnings, default exits 0, --json is parseable', async () => {
  const root = syntheticPacks();
  try {
    assert.equal((await run(['lint', '--root', root])).code, 0);
    assert.equal((await run(['lint', 'definitions', '--root', root, '--strict'])).code, 1);
    const json = await run(['lint', '--root', root, '--json']);
    assert.ok(JSON.parse(json.output).findings.length > 0);
    assert.equal((await run(['lint', '--bogus'])).code, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('definition lint: rendered files need the managed marker', () => {
  const rendered = mkdtempSync(join(tmpdir(), 'cairn-rendered-'));
  try {
    writeFileSync(join(rendered, 'a.agent.md'), '# no marker\n');
    writeFileSync(join(rendered, 'b.agent.md'), '<!-- cairn:managed-file -->\n# ok\n');
    const findings = lintDefinitions({ root: join(rendered, 'none'), rendered });
    assert.deepEqual(findings.map((finding) => [finding.rule, finding.file]), [['managed-marker', 'a.agent.md']]);
  } finally {
    rmSync(rendered, { recursive: true, force: true });
  }
});
