import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { copilotAdapter } from '../adapters/copilot/index.mjs';
import { assertCapabilities, copilotTools } from '../adapters/capabilities.mjs';
import { kiroAdapter, kiroMcpLauncher } from '../adapters/kiro/index.mjs';
import { vscodeAdapter } from '../adapters/vscode/index.mjs';
import { main } from '../cli/bin/cairn.mjs';
import { doctorReport } from '../core/doctor.mjs';
import { planInstall, runInstall } from '../core/install/install.mjs';
import { lintDefinitions } from '../core/lint/definitions.mjs';
import { declarationProblems, loadPackDeclarations, requestedServers, serverEntry } from '../core/mcp/declarations.mjs';
import { MAX_CONFIG_BYTES, mcpStatus } from '../core/mcp/status.mjs';
import { packMcpServers, selectedMcpServers } from '../core/packs.mjs';
import { ORG_PACKS } from '../core/spec/layers.mjs';
import { useExamplePacks } from './support/example-packs.mjs';
import { launchedEntry } from '../adapters/cairn-launcher.mjs';
// What the Kiro `cairn` MCP entry starts on this platform: Node and the CLI file on Windows, `cairn` elsewhere.
const kiroStart = launchedEntry({ command: 'cairn', args: ['mcp', 'serve'] }, kiroMcpLauncher());

// Organisation-pack behaviour is tested on the neutral fixture pack; the real one tests itself in its own folder.
useExamplePacks();

const adapters = [copilotAdapter, vscodeAdapter, kiroAdapter];
const temporary = (name) => mkdtempSync(join(tmpdir(), `cairn-${name}-`));
const gateway = {
  name: 'example-gateway', purpose: 'Jira.', managed: false, transport: 'http',
  url: 'https://gateway.example.test/mcp', configure: 'Add it.', harnesses: ['copilot', 'vscode', 'kiro'],
};

async function quiet(action) {
  const original = console.log;
  const lines = [];
  console.log = (...parts) => lines.push(parts.join(' '));
  try {
    return { code: await action(), output: lines.join('\n') };
  } finally {
    console.log = original;
  }
}

test('mcp declarations: shipped servers are valid; cairn is the only managed one', () => {
  const cairn = packMcpServers('brain-skill');
  assert.deepEqual(cairn.map(({ name, managed, pack }) => [name, managed, pack]), [['cairn', true, 'brain-skill']]);
  const org = packMcpServers('example-org');
  assert.deepEqual(org.map(({ name }) => name).sort(), ['com.microsoft/azure', 'example-gateway']);
  assert.ok(org.every(({ managed }) => managed === false), 'Cairn never writes organization servers');
  assert.deepEqual(selectedMcpServers(['core', 'dev', 'brain-skill']).map(({ name }) => name), ['cairn']);
  assert.deepEqual(selectedMcpServers(['core']).map(({ name }) => name), ['cairn'], 'core declarations do not depend on enablement');
  assert.deepEqual(selectedMcpServers([]).map(({ name }) => name), ['cairn']);
  assert.ok(!selectedMcpServers(['core']).some(({ pack }) => pack === 'example-org'), 'organization declarations need their pack enabled');
});

test('mcp: a core-only selection keeps the cairn server (requested by the coordinator), with no warning', async (t) => {
  const packs = new Set(['core']);
  const render = await copilotAdapter.render({ home: join('C:', 'h', '.cairn'), packs });
  assert.deepEqual(render.filter(({ operation }) => operation === 'mcp').map(({ name }) => name), ['cairn']);
  const kiro = await kiroAdapter.render({ home: join('C:', 'h', '.cairn'), packs });
  assert.deepEqual(kiro.filter(({ operation }) => operation === 'mcp').map(({ name }) => name), ['cairn']);
  // Written when an enabled agent requests it or its own pack is enabled; neither: not written.
  const skillOnly = await copilotAdapter.render({ home: join('C:', 'h', '.cairn'), packs: new Set(['brain-skill']) });
  assert.deepEqual(skillOnly.filter(({ operation }) => operation === 'mcp').map(({ name }) => name), ['cairn']);
  const none = await copilotAdapter.render({ home: join('C:', 'h', '.cairn'), packs: new Set() });
  assert.deepEqual(none.filter(({ operation }) => operation === 'mcp'), [], 'no enabled agent requests cairn and brain-skill is off');

  const root = temporary('mcp-core-only');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, '.cairn');
  mkdirSync(home, { recursive: true });
  mkdirSync(join(root, '.copilot'), { recursive: true });
  mkdirSync(join(root, '.kiro'), { recursive: true });
  writeFileSync(join(home, 'config.json'), JSON.stringify({ packs: ['core'] }));
  const applied = await runInstall({ home, adapters, apply: true });
  assert.deepEqual(applied.warnings, []);
  assert.deepEqual(JSON.parse(readFileSync(join(root, '.copilot', 'mcp-config.json'), 'utf8')).mcpServers.cairn,
    { type: 'stdio', command: 'cairn', args: ['mcp', 'serve'] });
  assert.deepEqual(JSON.parse(readFileSync(join(root, '.kiro', 'settings', 'mcp.json'), 'utf8')).mcpServers.cairn,
    { ...kiroStart, autoApprove: ['brain_context', 'brain_search', 'brain_ask', 'brain_get', 'brain_digest', 'brain_handoff_latest'] });
  const report = doctorReport({ home, env: { PATH: '' } });
  assert.deepEqual(report.findings.filter(({ check }) => check === 'mcp'), []);
});

test('mcp declarations: the schema rejects config values Cairn must never write or hold', () => {
  assert.deepEqual(declarationProblems(gateway), []);
  const problems = (change) => declarationProblems({ ...gateway, ...change }).join(' | ');
  assert.match(problems({ headers: { Authorization: 'x' } }), /unknown key "headers"/);
  assert.match(problems({ managed: true }), /managed servers must be stdio/);
  assert.match(problems({ url: 'https://gateway.example.test/mcp?token=1' }), /https url without query/);
  assert.match(problems({ url: 'http://gateway.example.test/mcp' }), /https url/);
  assert.match(problems({ configure: '' }), /configure is required/);
  assert.match(problems({ name: 'bad name' }), /name must match/);
  assert.match(problems({ harnesses: ['emacs'] }), /harnesses must be/);
  assert.deepEqual(requestedServers(['read', 'cairn', 'mcp:example-gateway', 'mcp:cairn']), ['cairn', 'example-gateway']);
  assert.deepEqual(serverEntry(gateway, 'kiro'), { url: gateway.url });
  assert.deepEqual(serverEntry(gateway, 'copilot'), { type: 'http', url: gateway.url });
});

test('mcp declarations: never hold credentials (no env, no credential-like keys or arguments)', (t) => {
  const stdio = { ...gateway, transport: 'stdio', url: undefined, command: 'tool', args: ['serve'] };
  delete stdio.url;
  assert.deepEqual(declarationProblems(stdio), []);
  const problems = (change) => declarationProblems({ ...stdio, ...change }).join(' | ');
  assert.match(problems({ env: { HOME: 'x' } }), /unknown key "env"/, 'env is not part of the schema');
  assert.match(problems({ managed: true, env: {} }), /unknown key "env"/);
  for (const arg of ['--api-key', '--token=abc', 'Bearer', '--password', 'SECRET_VALUE', '--auth', 'cookie-jar']) {
    assert.match(problems({ args: ['serve', arg] }), /argument looks like a credential/, arg);
  }
  assert.match(problems({ apiToken: 'x' }), /key "apiToken" looks like a credential/);
  assert.match(problems({ provided: { nested: { Cookie: 'x' } } }), /key "Cookie" looks like a credential/, 'any depth');

  // Load refusal: an invalid declaration is never returned, the whole pack load throws.
  const root = temporary('mcp-refuse');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'mcp'));
  writeFileSync(join(root, 'pack.json'), JSON.stringify({ name: 'org', contributes: { mcp: 'mcp/' } }));
  writeFileSync(join(root, 'mcp', 'tool.json'), JSON.stringify({ ...stdio, args: ['--token', 'x'] }));
  assert.throws(() => loadPackDeclarations(root, 'org'), /Invalid MCP declaration org\/tool\.json: an argument looks like a credential/);
  writeFileSync(join(root, 'mcp', 'tool.json'), JSON.stringify(stdio));
  assert.deepEqual(loadPackDeclarations(root, 'org').map(({ name, pack }) => [name, pack]), [['example-gateway', 'org']]);
});

const available = new Set(['cairn', 'example-gateway', 'com.microsoft/azure']);
const tools = (agent) => copilotTools(agent, { servers: available });

test('capabilities: mcp:<server> renders <server>/*, all and empty mean no allowlist, unknown throws', () => {
  assert.deepEqual(tools({ name: 'coordinator', tools: ['read', 'search', 'edit', 'run', 'cairn', 'dispatch'] }),
    ['read', 'search', 'edit', 'execute', 'task', 'cairn/*'], 'coordinator line is unchanged');
  assert.deepEqual(tools({ name: 'j', tools: ['read', 'search', 'mcp:example-gateway', 'mcp:cairn'] }),
    ['read', 'search', 'example-gateway/*', 'cairn/*']);
  assert.deepEqual(tools({ name: 'a', tools: ['read', 'mcp:com.microsoft/azure'] }), ['read', 'com.microsoft/azure/*']);
  assert.equal(tools({ name: 'all', tools: ['all'] }), null);
  assert.equal(tools({ name: 'empty', tools: [] }), null);
  assert.throws(() => tools({ name: 'x', tools: ['read', 'teleport'] }), /Agent x requests unknown capability "teleport"/);
  assert.throws(() => tools({ name: 'x', tools: ['browser'] }), /unknown capability "browser"/, 'never silently dropped');
  assert.throws(() => assertCapabilities({ name: 'x', tools: ['all', 'read'] }, { servers: available }), /combines "all"/);
  assert.throws(() => copilotTools({ name: 'x', tools: ['read'] }), /needs the available MCP server names/, 'no unchecked render');
});

test('capabilities: an mcp: capability must be a valid, declared server name', () => {
  for (const bad of ['mcp:', 'mcp:bad name', 'mcp:x;rm', 'mcp:x/*', 'mcp:a,b']) {
    assert.throws(() => tools({ name: 'x', tools: ['read', bad] }), /unknown capability/, bad);
  }
  // The widening case: if "mcp:x" were dropped, ["mcp:x"] would render no allowlist (every tool) and
  // ["mcp:x", "edit"] a narrower one than intended. An undeclared server throws instead.
  assert.throws(() => tools({ name: 'x', tools: ['mcp:x', 'edit'] }), /Agent x requests MCP server "x" that no available pack declares/);
  assert.throws(() => tools({ name: 'x', tools: ['mcp:x'] }), /"x" that no available pack declares/);
  assert.throws(() => copilotTools({ name: 'x', tools: ['cairn'] }, { servers: new Set() }), /"cairn" that no available pack declares/);
});

test('capabilities: an unknown capability is a render-failed finding in cairn check, never dropped', async () => {
  const { measureBudget } = await import('../core/check/budget.mjs');
  const root = temporary('mcp-render-failed');
  try {
    const broken = { id: 'copilot', async render() { return [{ path: join(root, 'x'), content: tools({ name: 'x', tools: ['teleport'] }).join() }]; } };
    const kiro = { id: 'kiro', async render() { return []; } };
    const result = await measureBudget({ home: root, packs: ['core'], adapters: [broken, kiro] });
    const failed = result.findings.find(({ rule, file }) => rule === 'render-failed' && file === 'copilot');
    assert.equal(failed.severity, 'warn');
    assert.match(failed.message, /unknown capability "teleport"/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('definition lint: the shipped packs have no warnings, only deliberate info', () => {
  const findings = lintDefinitions();
  assert.deepEqual(findings.filter(({ severity }) => severity !== 'info'), []);
  // Only organisation packs may ship unrestricted agents, on purpose; Cairn's own packs have none.
  for (const { rule, file } of findings) {
    assert.equal(rule, 'agent-tools-all', file);
    assert.ok(ORG_PACKS.includes(file.split('/')[0]), `${file} is in an organisation pack`);
  }
});

test('adapters: the managed cairn MCP entry is rendered from its declaration, byte for byte as before', async () => {
  const home = join('C:', 'cairn-test-home', '.cairn');
  const packs = new Set(['core', 'dev', 'brain-skill']);
  const copilot = await copilotAdapter.render({ home, packs });
  const kiro = await kiroAdapter.render({ home, packs });
  const pick = (entries, name) => entries.filter((entry) => entry.name === name);
  assert.deepEqual(pick(copilot, 'cairn').map(({ content, operation }) => [content, operation]),
    [[JSON.stringify({ type: 'stdio', command: 'cairn', args: ['mcp', 'serve'] }), 'mcp']]);
  assert.equal(pick(copilot, 'render:mcp-config.json')[0].content, `${JSON.stringify({
    mcpServers: { cairn: { type: 'stdio', command: 'cairn', args: ['mcp', 'serve'] } },
  }, null, 2)}\n`);
  // Kiro: the read-only brain tools run without a prompt (autoApprove); every write still asks.
  const kiroCairn = { ...kiroStart, autoApprove: ['brain_context', 'brain_search', 'brain_ask', 'brain_get', 'brain_digest', 'brain_handoff_latest'] };
  assert.deepEqual(pick(kiro, 'cairn').map(({ content }) => content), [JSON.stringify(kiroCairn)]);
  assert.equal(pick(kiro, 'render:settings/mcp.json')[0].content, `${JSON.stringify({ mcpServers: { cairn: kiroCairn } }, null, 2)}\n`);
  const withOrg = await copilotAdapter.render({ home, packs: new Set(['core', 'dev', 'brain-skill', 'example-org']) });
  assert.deepEqual(withOrg.filter(({ operation }) => operation === 'mcp').map(({ name }) => name), ['cairn'],
    'unmanaged organization servers are never written into a tool config');
});

test('adapters: example-org specialists get their gateway explicitly, unrestricted agents on purpose', async () => {
  const entries = await copilotAdapter.render({ home: join('C:', 'h', '.cairn'), packs: new Set(['core', 'dev', 'brain-skill', 'example-org']) });
  const agent = (name) => entries.find(({ name: entry }) => entry === `file:${join('agents', `${name}.agent.md`)}`).content;
  for (const name of ['jira-expert', 'confluence-expert']) {
    assert.match(agent(name), /^tools: \[read, search, example-gateway\/\*, cairn\/\*\]$/m, name);
    assert.match(agent(name), /sign-in or authorization link, return the link to the coordinator/);
    assert.doesNotMatch(agent(name), /mcp_mcp-gateway_|`mcp-gateway`/, `${name} names the real server`);
  }
  assert.match(agent('azure-ops'), /^tools: \[read, search, com\.microsoft\/azure\/\*\]$/m);
  for (const name of ['change-readiness']) assert.doesNotMatch(agent(name), /^tools:/m, `${name} is unrestricted`);
  const kiro = await kiroAdapter.render({ home: join('C:', 'h', '.cairn'), packs: new Set(['core', 'dev', 'brain-skill', 'example-org']) });
  const kiroAgent = (name) => JSON.parse(kiro.find(({ name: entry }) => entry === `file:agents/cairn-${name}.json`).content);
  assert.deepEqual(kiroAgent('jira-expert').tools, ['read', '@example-gateway', '@cairn']);
  assert.deepEqual(kiroAgent('change-readiness').tools, ['*'], 'unrestricted on purpose');
  assert.deepEqual(kiroAgent('change-readiness').permissions, { rules: [{ capability: 'subagent', effect: 'deny' }] }, 'an unrestricted specialist still cannot start agents');
});

function syntheticPacks() {
  const root = temporary('mcp-lint');
  const pack = join(root, 'org');
  mkdirSync(join(pack, 'mcp'), { recursive: true });
  writeFileSync(join(pack, 'pack.json'), JSON.stringify({ schema: 'cairn.pack/2', name: 'org', version: '1.0.0', contributes: { agents: 'agents.json', mcp: 'mcp/' } }));
  writeFileSync(join(pack, 'agents.json'), JSON.stringify({ agents: [
    { name: 'uses-gateway', description: 'Use when asked.', tools: ['read', 'mcp:example-gateway', 'mcp:nowhere'], roster: 'x', contract: 'x' },
    { name: 'no-tools', description: 'Use when asked.', tools: [], roster: false, contract: 'x' },
    { name: 'everything', description: 'Use when asked.', tools: ['all'], roster: 'x', contract: 'x' },
    { name: 'mixed', description: 'Use when asked.', tools: ['all', 'read'], roster: 'x', contract: 'x' },
  ] }));
  writeFileSync(join(pack, 'mcp', 'gateway.json'), JSON.stringify(gateway));
  writeFileSync(join(pack, 'mcp', 'unused.json'), JSON.stringify({ ...gateway, name: 'spare' }));
  writeFileSync(join(pack, 'mcp', 'bad.json'), JSON.stringify({ ...gateway, name: 'bad', managed: true, headers: { A: 'b' } }));
  writeFileSync(join(pack, 'mcp', 'dup.json'), JSON.stringify(gateway));
  writeFileSync(join(pack, 'mcp', 'secret.json'), JSON.stringify({ ...gateway, name: 'secret', configure: `Use ghp_${'a1B2c3D4e5'.repeat(4)}` }));
  writeFileSync(join(pack, 'mcp', 'cred.json'), JSON.stringify({ ...gateway, name: 'cred', transport: 'stdio', url: undefined, command: 'x', args: ['--api-key', 'abc'] }));
  return root;
}

test('definition lint: MCP declarations, undeclared and unused servers, empty and unrestricted tools', async () => {
  const root = syntheticPacks();
  try {
    const findings = lintDefinitions({ root });
    const has = (rule, file, severity = 'warn') => assert.ok(
      findings.some((item) => item.rule === rule && item.file.includes(file) && item.severity === severity),
      `${rule} ${file} ${severity}: ${JSON.stringify(findings)}`,
    );
    has('mcp-manifest', 'mcp/bad.json');
    has('mcp-manifest', 'mcp/gateway.json'); // dup.json sorts first, so gateway.json is the repeat
    has('contract-secret', 'mcp/secret.json');
    assert.ok(findings.some(({ rule, file, severity, message }) => rule === 'mcp-manifest' && file.endsWith('mcp/cred.json') && severity === 'warn' && /credential/.test(message)));
    has('agent-mcp-undeclared', '#uses-gateway');
    assert.ok(!findings.some((item) => item.rule === 'agent-mcp-undeclared' && /"example-gateway"/.test(item.message)), 'declared in its own pack');
    has('agent-tools-empty', '#no-tools');
    has('agent-tools-all', '#everything', 'info');
    has('agent-tools-unknown', '#mixed');
    has('mcp-unused', 'org/mcp', 'info');
    // --strict fails on warnings only: info alone passes.
    assert.equal((await quiet(() => main(['lint', '--root', root, '--strict']))).code, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  const infoOnly = temporary('mcp-lint-info');
  try {
    mkdirSync(join(infoOnly, 'pone'));
    writeFileSync(join(infoOnly, 'pone', 'pack.json'), JSON.stringify({ schema: 'cairn.pack/2', name: 'pone', version: '1.0.0', contributes: { agents: 'agents.json' } }));
    writeFileSync(join(infoOnly, 'pone', 'agents.json'), JSON.stringify({ agents: [{ name: 'free', description: 'Use when asked.', tools: ['all'], roster: 'x', contract: 'x' }] }));
    const result = await quiet(() => main(['lint', '--root', infoOnly, '--strict']));
    assert.equal(result.code, 0, result.output);
    assert.match(result.output, /0 warning\(s\), 1 info\./);
  } finally {
    rmSync(infoOnly, { recursive: true, force: true });
  }
});

function fixtureHome({ copilot, kiro }) {
  const root = temporary('mcp-status');
  mkdirSync(join(root, '.copilot'), { recursive: true });
  mkdirSync(join(root, '.kiro', 'settings'), { recursive: true });
  if (copilot !== undefined) writeFileSync(join(root, '.copilot', 'mcp-config.json'), copilot);
  if (kiro !== undefined) writeFileSync(join(root, '.kiro', 'settings', 'mcp.json'), kiro);
  return root;
}

test('mcp status: configured, missing, provided, n/a and unreadable, reading only server names', () => {
  const sentinel = 'sentinel-header-value-8c1f';
  const root = fixtureHome({
    copilot: JSON.stringify({ mcpServers: { 'example-gateway': { type: 'http', url: 'https://x', headers: { Authorization: sentinel } } } }),
    kiro: JSON.stringify({ mcpServers: { cairn: { command: 'cairn', env: { TOKEN: sentinel } } } }),
  });
  try {
    const catalog = {
      servers: [
        gateway,
        { ...gateway, name: 'github', provided: ['copilot'], harnesses: ['copilot', 'kiro'] },
        { ...gateway, name: 'only-kiro', harnesses: ['kiro'] },
      ],
      agents: [
        { name: 'jira-expert', tools: ['mcp:example-gateway'] },
        { name: 'researcher', tools: ['mcp:github', 'mcp:only-kiro'] },
        { name: 'ghost', tools: ['mcp:undeclared-server'] },
      ],
    };
    const result = mcpStatus({ root: join(root, '.cairn'), packs: [], harnesses: ['copilot', 'kiro'], catalog });
    const status = Object.fromEntries(result.servers.map(({ server, status: value }) => [server, value]));
    assert.deepEqual(status['example-gateway'], { copilot: 'configured', kiro: 'missing' });
    assert.deepEqual(status.github, { copilot: 'provided', kiro: 'missing' });
    assert.deepEqual(status['only-kiro'], { copilot: 'n/a', kiro: 'missing' });
    const missing = result.findings.find(({ rule, server }) => rule === 'mcp-missing' && server === 'example-gateway');
    assert.equal(missing.harness, 'kiro');
    assert.match(missing.message, /agent jira-expert requests mcp:example-gateway, not configured in .*mcp\.json/);
    assert.equal(missing.fix, 'Add it.');
    assert.deepEqual(JSON.parse(missing.snippet), { mcpServers: { 'example-gateway': { url: gateway.url } } });
    assert.ok(result.findings.some(({ rule, server }) => rule === 'mcp-undeclared' && server === 'undeclared-server'));
    assert.ok(!JSON.stringify(result).includes(sentinel), 'config values never reach the report');

    writeFileSync(join(root, '.kiro', 'settings', 'mcp.json'), `{ "mcpServers": { "x": "${sentinel}" `);
    const broken = mcpStatus({ root: join(root, '.cairn'), packs: [], harnesses: ['kiro'], catalog });
    assert.equal(broken.servers.find(({ server }) => server === 'example-gateway').status.kiro, 'unreadable');
    assert.ok(broken.findings.some(({ rule }) => rule === 'mcp-config-unreadable'));
    assert.ok(!JSON.stringify(broken).includes(sentinel));

    // A config over the size cap is not parsed (a tool's MCP config is a few KB).
    writeFileSync(join(root, '.kiro', 'settings', 'mcp.json'), JSON.stringify({ mcpServers: { 'example-gateway': {} }, pad: 'x'.repeat(MAX_CONFIG_BYTES) }));
    const huge = mcpStatus({ root: join(root, '.cairn'), packs: [], harnesses: ['kiro'], catalog });
    assert.equal(huge.servers.find(({ server }) => server === 'example-gateway').status.kiro, 'unreadable');
    assert.match(huge.findings.find(({ rule }) => rule === 'mcp-config-unreadable').message, /larger than 1 MB/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('doctor and install report an MCP server the enabled agents need but a tool lacks', async (t) => {
  const root = temporary('mcp-doctor');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, '.cairn');
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'config.json'), JSON.stringify({ packs: ['example-org', 'brain-skill', 'core', 'dev'] }));
  mkdirSync(join(root, '.kiro'), { recursive: true });
  mkdirSync(join(root, '.copilot'), { recursive: true });
  writeFileSync(join(root, '.copilot', 'mcp-config.json'), JSON.stringify({ mcpServers: { 'example-gateway': {}, 'com.microsoft/azure': {} } }));

  const plan = await planInstall({ home, adapters });
  const kiroWarnings = plan.warnings.filter(({ harness }) => harness === 'kiro').map(({ server }) => server).sort();
  assert.deepEqual(kiroWarnings, ['com.microsoft/azure', 'example-gateway']);
  assert.ok(!plan.warnings.some(({ server }) => server === 'cairn'), 'cairn is written by this install');
  assert.ok(!plan.warnings.some(({ harness }) => harness === 'copilot'));
  const preview = await runInstall({ home, adapters });
  assert.deepEqual(preview.warnings, plan.warnings, 'the dry run lists the warnings');

  const applied = await runInstall({ home, adapters, apply: true });
  assert.deepEqual(applied.warnings, plan.warnings);
  assert.ok(readFileSync(join(root, '.copilot', 'agents', 'jira-expert.agent.md'), 'utf8').includes('example-gateway/*'), 'the agent is still rendered');

  const report = doctorReport({ home, env: { PATH: '' } });
  const missing = report.findings.filter(({ rule }) => rule === 'mcp-missing');
  assert.deepEqual(missing.map(({ harness, server }) => `${harness}:${server}`).sort(), ['kiro:com.microsoft/azure', 'kiro:example-gateway']);
  assert.ok(missing.every(({ check, severity, fix, snippet }) => check === 'mcp' && severity === 'warn' && fix && snippet));
  const gatewayStatus = report.mcp.servers.find(({ server }) => server === 'example-gateway');
  assert.equal(gatewayStatus.status.copilot, 'configured');
  assert.deepEqual(gatewayStatus.agents, ['confluence-expert', 'jira-expert']);
  const text = await quiet(() => main(['doctor', '--home', home]));
  assert.match(text.output, /warn {2}mcp-missing {2}agent confluence-expert, agent jira-expert request mcp:example-gateway/);
  assert.match(text.output, /add: \{"mcpServers":\{"example-gateway":\{"url":"https:\/\/gateway\.example\.com\/mcp"\}\}\}/);
});
