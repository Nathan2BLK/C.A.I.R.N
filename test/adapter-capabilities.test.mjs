// Capabilities conformance for Copilot CLI, VS Code and Kiro (Claude Code has its own, in
// claude-code-adapter.test.mjs): every key, tool value, file location and MCP field an adapter renders
// must be declared supported in that tool's dated adapters/<tool>/capabilities.json. When a tool
// renames a field, or the adapter starts emitting something nobody checked, this test fails and names
// it; the fix is to re-check the official documentation and update the record (and its date).
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { CAPABILITIES, copilotTools, kiroTools } from '../adapters/capabilities.mjs';
import { copilotAdapter } from '../adapters/copilot/index.mjs';
import { kiroAdapter } from '../adapters/kiro/index.mjs';
import { defaultModelsConfig, TIERS } from '../core/config/models.mjs';
import { listPackDefinitions } from '../core/packs.mjs';
import { frontmatter } from '../core/verify/verify.mjs';

const load = (tool) => JSON.parse(readFileSync(new URL(`../adapters/${tool}/capabilities.json`, import.meta.url), 'utf8'));
const RECORDS = { copilot: load('copilot'), vscode: load('vscode'), kiro: load('kiro') };
const CONFIDENCE = new Set(['high', 'medium', 'low']);

const slash = (path) => path.replaceAll('\\', '/');
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** `~/.copilot/agents/<name>.agent.md` as a regular expression on a forward-slash path under `user`. */
const locationPattern = (location, user) => new RegExp(`^${escape(slash(user))}/${escape(location.replace(/^~\//, '')).replace(/<name>/g, '[^/]+')}$`);

function render(t, adapter) {
  const root = mkdtempSync(join(tmpdir(), 'cairn-capabilities-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, '.cairn');
  const models = defaultModelsConfig();
  // Every tier mapped, so the model key is rendered and checked too.
  models.modelMappings = { copilot: Object.fromEntries(TIERS.map((tier) => [tier, `model-${tier}`])), kiro: Object.fromEntries(TIERS.map((tier) => [tier, `model-${tier}`])) };
  const packs = new Set(listPackDefinitions().map(({ name }) => name));
  assert.ok(packs.size > 3 && !packs.has(undefined), 'every shipped pack');
  return adapter.render({ home, packs, models }).then((entries) => ({ entries, user: root }));
}

/** Problems of a Copilot-format render (Copilot CLI or VS Code record). Empty when it conforms. */
function copilotFamilyProblems(record, entries, user) {
  const problems = [];
  const declaredKeys = new Set(Object.keys(record.agents.frontmatter));
  const declaredTools = new Set(Object.keys(record.tools.values));
  const agentPath = locationPattern(record.agents.location, user);
  const agents = entries.filter(({ name, operation }) => operation === 'file' && /^file:agents\//.test(slash(name ?? '')));
  if (agents.length === 0) problems.push('no agent file rendered');
  for (const { path, content } of agents) {
    if (!agentPath.test(slash(path))) problems.push(`agent file ${slash(path)} is not at ${record.agents.location}`);
    const fields = frontmatter(content);
    if (!fields) { problems.push(`${slash(path)}: no front matter`); continue; }
    for (const key of Object.keys(fields)) if (!declaredKeys.has(key)) problems.push(`${slash(path)}: front matter key "${key}" is not declared in ${record.tool}/capabilities.json`);
    const tools = fields.tools ? String(fields.tools).replace(/^\[|\]$/g, '').split(',').map((tool) => tool.trim()).filter(Boolean) : [];
    for (const tool of tools) {
      if (!declaredTools.has(tool) && !/^[A-Za-z0-9._-]+\/\*$/.test(tool)) problems.push(`${slash(path)}: tool "${tool}" is not declared`);
    }
  }
  for (const entry of entries.filter(({ name }) => name === 'cairn-instructions')) {
    if (slash(entry.path) !== `${slash(user)}/${record.instructions.location.slice(2)}`) problems.push(`instructions at ${slash(entry.path)}, declared ${record.instructions.location}`);
  }
  problems.push(...mcpProblems(record, entries, user), ...skillProblems(record, entries, user));
  return problems;
}

function mcpProblems(record, entries, user) {
  const problems = [];
  const fields = new Set(Object.keys(record.mcp.serverFields));
  const gaps = new Set(Object.keys(record.mcp.knownGaps ?? {}));
  for (const { path, content, name } of entries.filter(({ operation }) => operation === 'mcp')) {
    if (slash(path) !== `${slash(user)}/${record.mcp.location.slice(2)}`) problems.push(`MCP config at ${slash(path)}, declared ${record.mcp.location}`);
    const server = JSON.parse(content);
    for (const key of Object.keys(server)) if (!fields.has(key)) problems.push(`MCP server ${name}: field "${key}" is not declared`);
    const kind = server.url ? 'http' : 'stdio';
    for (const key of record.mcp.requiredByDocs[kind]) {
      if (!(key in server) && !gaps.has(key)) problems.push(`MCP server ${name}: required field "${key}" is missing and not listed in knownGaps`);
    }
  }
  for (const { content } of entries.filter(({ name }) => /^render:.*mcp/.test(slash(name ?? '')))) {
    const keys = Object.keys(JSON.parse(content));
    if (keys.join() !== record.mcp.topLevelKey) problems.push(`MCP config top-level keys ${keys.join(', ')}, declared ${record.mcp.topLevelKey}`);
  }
  return problems;
}

function skillProblems(record, entries, user) {
  const pattern = locationPattern(record.skills.location, user);
  return entries.filter(({ name, operation }) => operation === 'file' && /^file:skills\//.test(slash(name ?? '')))
    .filter(({ path }) => !pattern.test(slash(path)))
    .map(({ path }) => `skill ${slash(path)} is not at ${record.skills.location}`);
}

/** Problems of a Kiro render. Empty when it conforms. */
function kiroProblems(record, entries, user) {
  const problems = [];
  const declaredFields = new Set(Object.keys(record.agents.fields));
  const declaredTools = new Set(Object.keys(record.tools.values));
  const agentPath = locationPattern(record.agents.location, user);
  const toolOk = (tool) => declaredTools.has(tool) || /^@[A-Za-z0-9._-]+$/.test(tool) || /^subagent\/[a-z0-9-]+$/.test(tool);
  const agents = entries.filter(({ name, operation }) => operation === 'file' && /^file:agents\//.test(slash(name ?? '')));
  if (agents.length === 0) problems.push('no agent file rendered');
  for (const { path, content } of agents) {
    if (!agentPath.test(slash(path))) problems.push(`agent file ${slash(path)} is not at ${record.agents.location}`);
    const agent = JSON.parse(content);
    for (const key of Object.keys(agent)) if (!declaredFields.has(key)) problems.push(`${slash(path)}: field "${key}" is not declared in kiro/capabilities.json`);
    for (const tool of agent.tools ?? []) if (!toolOk(tool)) problems.push(`${slash(path)}: tool "${tool}" is not declared`);
    for (const rule of agent.permissions?.rules ?? []) {
      if (!record.permissions.capabilities.includes(rule.capability) || !record.permissions.effects.includes(rule.effect)) problems.push(`${slash(path)}: permission ${rule.capability}/${rule.effect} is not declared`);
    }
    for (const resource of agent.resources ?? []) if (!record.resources.prefixes.some((prefix) => resource.startsWith(prefix))) problems.push(`${slash(path)}: resource ${resource} is not declared`);
  }
  for (const { path, content, name } of entries.filter(({ name: entry }) => entry === 'file:hooks/cairn.json')) {
    if (!record.hooks.rendered) problems.push(`hook file ${name} rendered but the record says no hooks`);
    if (slash(path) !== `${slash(user)}/${record.hooks.location.slice(2)}`) problems.push(`hooks at ${slash(path)}, declared ${record.hooks.location}`);
    const file = JSON.parse(content);
    if (file.version !== record.hooks.format.version) problems.push(`hook file version ${file.version}`);
    for (const hook of file.hooks) {
      for (const key of Object.keys(hook)) if (!record.hooks.format.hookFields.includes(key)) problems.push(`hook ${hook.name}: field "${key}" is not declared`);
      if (!(hook.trigger in record.hooks.triggers)) problems.push(`hook ${hook.name}: trigger ${hook.trigger} is not declared`);
      if (!record.hooks.format.actionTypes.includes(hook.action?.type)) problems.push(`hook ${hook.name}: action ${hook.action?.type} is not declared`);
    }
  }
  for (const { path, content } of entries.filter(({ name }) => name === 'file:steering/cairn.md')) {
    if (slash(path) !== `${slash(user)}/${record.steering.location.slice(2)}`) problems.push(`steering at ${slash(path)}, declared ${record.steering.location}`);
    for (const key of Object.keys(frontmatter(content) ?? {})) if (!record.steering.frontmatter.includes(key)) problems.push(`steering front matter key "${key}" is not declared`);
  }
  problems.push(...mcpProblems(record, entries, user), ...skillProblems(record, entries, user));
  return problems;
}

test('capabilities records: dated, sourced, every entry with a confidence', () => {
  for (const [tool, record] of Object.entries(RECORDS)) {
    assert.equal(record.tool, tool);
    assert.equal(record.schemaVersion, 1);
    assert.match(record.verified, /^\d{4}-\d{2}-\d{2}$/, tool);
    assert.ok(Number.isInteger(record.reviewAfterDays) && record.reviewAfterDays > 0, tool);
    assert.ok(record.sources.length > 0, tool);
    for (const source of record.sources) {
      assert.match(source.url, /^https:\/\/(docs\.github\.com|code\.visualstudio\.com|kiro\.dev)\//, `${tool}: official documentation only (${source.url})`);
      assert.match(source.checked, /^\d{4}-\d{2}-\d{2}$/);
      assert.ok(source.checked <= record.verified, `${tool}: ${source.url} checked after the record date`);
    }
    const entries = [
      ...Object.values(record.agents.frontmatter ?? record.agents.fields),
      ...Object.values(record.tools.values),
      ...Object.values(record.mcp.serverFields),
      ...Object.values(record.hooks.triggers ?? {}),
    ];
    for (const entry of entries) assert.ok(CONFIDENCE.has(entry.confidence), `${tool}: ${JSON.stringify(entry)}`);
    for (const key of ['agents', 'mcp', 'skills', 'model', 'dispatch']) assert.ok(record[key], `${tool} declares ${key}`);
  }
});

test('copilot conformance: every rendered front matter key, tool, location and MCP field is declared', async (t) => {
  const { entries, user } = await render(t, copilotAdapter);
  assert.deepEqual(copilotFamilyProblems(RECORDS.copilot, entries, user), []);
  const coordinator = entries.find(({ path }) => slash(path).endsWith('/.copilot/agents/coordinator.agent.md'));
  assert.match(coordinator.content, /^model: "model-/m, 'the model key is rendered and so checked');
  assert.match(coordinator.content, /^tools: \[.*cairn\/\*.*\]$/m, 'tools with an MCP entry are rendered and so checked');
  assert.ok(entries.some(({ operation }) => operation === 'mcp'), 'MCP entries are rendered and so checked');
  // Every neutral capability renders to a declared Copilot tool, not only those the shipped packs use.
  const all = copilotTools({ name: 'coordinator', tools: [...CAPABILITIES] }, { servers: new Set(['cairn']) });
  assert.deepEqual(all.filter((tool) => !(tool in RECORDS.copilot.tools.values) && !tool.endsWith('/*')), []);
  assert.equal(RECORDS.copilot.dispatch.tool, 'task');
  assert.ok(all.includes(RECORDS.copilot.dispatch.tool));
});

test('vscode conformance: the Copilot output VS Code reads uses only what VS Code declares', async (t) => {
  const { entries, user } = await render(t, copilotAdapter);
  assert.deepEqual(copilotFamilyProblems(RECORDS.vscode, entries, user), []);
  const all = copilotTools({ name: 'coordinator', tools: [...CAPABILITIES] }, { servers: new Set(['cairn']) });
  assert.deepEqual(all.filter((tool) => !(tool in RECORDS.vscode.tools.values) && !tool.endsWith('/*')), []);
});

test('kiro conformance: every rendered agent field, tool selector, hook, steering key and MCP field is declared', async (t) => {
  const { entries, user } = await render(t, kiroAdapter);
  assert.deepEqual(kiroProblems(RECORDS.kiro, entries, user), []);
  const all = kiroTools({ name: 'coordinator', tools: [...CAPABILITIES] }, { servers: new Set(['cairn']), dispatchable: ['cairn-planner'] });
  assert.deepEqual(all.filter((tool) => !(tool in RECORDS.kiro.tools.values) && !tool.startsWith('subagent/') && !tool.startsWith('@cairn')), []);
  assert.ok(entries.some(({ name }) => name === 'file:hooks/cairn.json'), 'hooks are rendered and so checked');
  assert.ok(entries.some(({ operation }) => operation === 'mcp'), 'MCP entries are rendered and so checked');
  assert.ok(entries.some(({ name }) => name === 'file:steering/cairn.md'), 'steering is rendered and so checked');
});

test('conformance catches drift: an undeclared key, tool or MCP field is named', async (t) => {
  const copilot = await render(t, copilotAdapter);
  const drifted = copilot.entries.map((entry) => (/coordinator\.agent\.md$/.test(slash(entry.path)) && entry.operation === 'file'
    ? { ...entry, content: entry.content.replace('\nname: coordinator\n', '\nname: coordinator\nhandoffs-v9: []\n').replace('\ntools: [', '\ntools: [teleport, ') }
    : entry.operation === 'mcp' ? { ...entry, content: JSON.stringify({ ...JSON.parse(entry.content), tools: ['*'], sandbox: true }) } : entry));
  const problems = copilotFamilyProblems(RECORDS.copilot, drifted, copilot.user);
  assert.ok(problems.some((problem) => /key "handoffs-v9" is not declared/.test(problem)), problems.join('\n'));
  assert.ok(problems.some((problem) => /tool "teleport" is not declared/.test(problem)), problems.join('\n'));
  assert.ok(problems.some((problem) => /field "sandbox" is not declared/.test(problem)), problems.join('\n'));
  const withoutGap = { ...RECORDS.copilot, mcp: { ...RECORDS.copilot.mcp, knownGaps: {} } };
  assert.ok(copilotFamilyProblems(withoutGap, copilot.entries, copilot.user).some((problem) => /required field "tools" is missing/.test(problem)), 'a documented required field Cairn omits fails unless it is a recorded gap');
  const kiro = await render(t, kiroAdapter);
  const kiroDrift = kiro.entries.map((entry) => (entry.name === 'file:hooks/cairn.json'
    ? { ...entry, content: entry.content.replace('"SessionEnd"', '"AgentStop"') }
    : entry));
  assert.ok(kiroProblems(RECORDS.kiro, kiroDrift, kiro.user).some((problem) => /trigger AgentStop is not declared/.test(problem)));
});
