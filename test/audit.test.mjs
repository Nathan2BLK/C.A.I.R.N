import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { copilotAdapter } from '../adapters/copilot/index.mjs';
import { kiroAdapter } from '../adapters/kiro/index.mjs';
import { runAuditCommand } from '../cli/commands/audit.mjs';
import { main } from '../cli/bin/cairn.mjs';
import { formatAudit, latestAuditPath, runAudit } from '../core/audit/audit.mjs';
import { auditDuplicates } from '../core/audit/checks/duplicates.mjs';
import { findingId } from '../core/audit/finding.mjs';
import { jaccard, tokens } from '../core/audit/similarity.mjs';
import { BUDGETS } from '../core/check/budget.mjs';
import { sha256 } from '../core/install/state.mjs';

const NOW = new Date('2026-12-07T12:00:00Z');
const MESSAGE = 'PRIVATE-USER-TEXT-do-not-leak';
const ARGUMENT = 'PRIVATE-ARGUMENT-do-not-leak';
const UNKNOWN_NAME = 'private-agent-name-do-not-leak';
const words = (count) => Array.from({ length: count }, (_, index) => `w${index}`).join(' ');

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

function event(type, data, minute = 0) {
  return JSON.stringify({ type, data, timestamp: new Date(NOW.getTime() - 3600000 + minute * 60000).toISOString() });
}

function writeSession(root, id, lines, mtime = NOW) {
  const directory = join(root, id);
  mkdirSync(directory, { recursive: true });
  const file = join(directory, 'events.jsonl');
  writeFileSync(file, `${lines.join('\n')}\n`);
  utimesSync(file, mtime, mtime);
}

// A temp world: <root>/.cairn is the Cairn home, transcripts and ledger live beside it.
function world({ packs = ['core', 'dev', 'brain-skill'] } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'cairn-audit-'));
  const home = join(root, '.cairn');
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'config.json'), JSON.stringify({ packs }));
  const roots = { copilot: join(root, 'session-state'), kiro: join(root, 'kiro-sessions'), vscode: join(root, 'vscode') };
  return { root, home, roots, ledger: join(root, 'ledger.jsonl'), cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function writeTranscripts(roots) {
  writeSession(roots.copilot, 'sess-a', [
    event('session.start', { startTime: NOW.toISOString() }),
    event('subagent.selected', { agentName: 'vscode-agent-0123abcd', agentDisplayName: 'coordinator' }, 1),
    event('user.message', { content: MESSAGE }, 2),
    event('tool.execution_start', { toolName: 'task', toolCallId: 't1', arguments: { agent_type: 'agent-dev-team:developer', prompt: ARGUMENT } }, 3),
    event('tool.execution_start', { toolName: 'task', toolCallId: 't2', arguments: { agent_type: 'qa', prompt: ARGUMENT } }, 4),
    event('tool.execution_start', { toolName: 'skill', toolCallId: 't3', arguments: { skill: 'cairn' } }, 5),
  ]);
  writeSession(roots.copilot, 'sess-b', [
    event('user.message', { content: MESSAGE }),
    event('tool.execution_start', { toolName: 'task', toolCallId: 'u1', arguments: { agent_type: 'planner', prompt: ARGUMENT } }, 1),
    event('tool.execution_start', { toolName: 'task', toolCallId: 'u2', arguments: { agent_type: UNKNOWN_NAME } }, 2),
    event('tool.execution_start', { toolName: 'skill', toolCallId: 'u3', arguments: { skill: UNKNOWN_NAME } }, 3),
  ]);
  // Older than any window used below: must not count.
  writeSession(roots.copilot, 'sess-old', [
    event('user.message', { content: MESSAGE }),
    event('tool.execution_start', { toolName: 'task', toolCallId: 'o1', arguments: { agent_type: 'committer' } }, 1),
  ], new Date('2026-01-01T00:00:00Z'));
}

const byCheck = (result, check, harness) => result.checks.find((item) => item.check === check && (harness === undefined || item.harness === harness));

test('audit: every check that cannot run is reported as not-run with a reason', async () => {
  const w = world();
  try {
    const result = await runAudit({ home: w.home, packs: ['core', 'dev', 'brain-skill'], adapters: [copilotAdapter, kiroAdapter], now: NOW, roots: w.roots, ledgerPath: w.ledger });
    const reasons = Object.fromEntries(result.notRun.map(({ check, harness, reason }) => [`${check}${harness ? `:${harness}` : ''}`, reason]));
    assert.match(reasons['unused:copilot'], /no Copilot transcripts/);
    assert.match(reasons['unused:kiro'], /no Kiro transcripts at /);
    assert.match(reasons['steering:kiro'], /no Kiro transcripts at /);
    assert.match(reasons.drift, /no install manifest/);
    assert.match(reasons.cost, /no usage ledger/);
    assert.equal(result.checks.length, 8);
    for (const check of result.checks) assert.ok(['ran', 'not-run'].includes(check.status));
    assert.equal(byCheck(result, 'budgets').status, 'ran');
    assert.equal(byCheck(result, 'duplicates').status, 'ran');
    // Replay without results is a finding that names the command, not a silent pass.
    const replay = result.findings.find(({ rule }) => rule === 'replay-not-run');
    assert.equal(replay.evidence.command, 'cairn eval replay');
  } finally {
    w.cleanup();
  }
});

test('audit unused: dispatches, coordinator selection and skill loads count; old sessions do not; no message text', async () => {
  const w = world();
  try {
    writeTranscripts(w.roots);
    const result = await runAudit({ home: w.home, packs: ['core', 'dev', 'brain-skill'], adapters: [], days: 30, now: NOW, roots: w.roots, ledgerPath: w.ledger });
    const unused = byCheck(result, 'unused', 'copilot');
    assert.equal(unused.status, 'ran');
    assert.equal(unused.summary.sessions.read, 2);
    assert.equal(unused.summary.sessions.skippedBeforeSince, 1);
    const flagged = result.findings.filter(({ check }) => check === 'unused').map(({ subject }) => subject);
    for (const used of ['agent:core/coordinator', 'agent:dev/developer', 'agent:dev/qa', 'agent:dev/planner', 'skill:brain-skill/cairn']) {
      assert.ok(!flagged.includes(used), `${used} is used`);
    }
    for (const idle of ['agent:dev/committer', 'agent:core/coach', 'skill:dev/feature']) assert.ok(flagged.includes(idle), `${idle} is unused`);
    assert.equal(unused.summary.usage.agents.coordinator.selected, 1);
    assert.equal(unused.summary.usage.agents.developer.dispatches, 1);
    const item = result.findings.find(({ subject }) => subject === 'agent:dev/committer');
    assert.deepEqual(item.evidence, { kind: 'agent', name: 'committer', pack: 'dev', harness: 'copilot', sessionsScanned: 2, days: 30 });
    const serialized = JSON.stringify(result);
    assert.ok(!serialized.includes(MESSAGE) && !serialized.includes(ARGUMENT), 'no message text or argument value');
    assert.ok(!serialized.includes(UNKNOWN_NAME), 'names outside the inventory are not reported');
    // The unknown dispatch name. The opaque "vscode-agent-<hash>" selection id resolves to its
    // display name ("coordinator") and is never counted on its own (core/transcripts/copilot.mjs).
    assert.deepEqual(unused.summary.unrecognized, { agents: 1, skills: 1 });

    const narrow = await runAudit({ home: w.home, packs: ['core', 'dev'], adapters: [], days: 1, now: new Date('2027-03-01T00:00:00Z'), roots: w.roots, ledgerPath: w.ledger });
    assert.match(byCheck(narrow, 'unused', 'copilot').reason, /no Copilot session was written in the last 1 day/);
  } finally {
    w.cleanup();
  }
});

test('audit budgets: only the tools Cairn is set up in are measured; all of them before the first install', async () => {
  const w = world();
  const fake = (id) => ({
    id,
    async render({ home }) {
      const name = id === 'copilot' ? 'agents/coordinator.agent.md' : 'steering/cairn.md';
      return [{ path: join(home, 'rendered', id, name), name, content: words(BUDGETS.alwaysLoaded * 3), operation: 'file' }];
    },
  });
  const over = async () => {
    const result = await runAudit({ home: w.home, packs: ['core', 'dev'], adapters: [fake('copilot'), fake('kiro')], now: NOW, roots: w.roots, ledgerPath: w.ledger });
    return [...new Set(result.findings.filter(({ rule }) => rule === 'over-budget').map(({ evidence }) => evidence.harness))].sort();
  };
  const install = (...ids) => {
    mkdirSync(join(w.home, 'rendered', 'install'), { recursive: true });
    writeFileSync(join(w.home, 'rendered', 'install', 'manifest.json'), JSON.stringify({ files: ids.map((adapter) => ({ adapter })) }));
  };
  try {
    rmSync(join(w.home, 'rendered', 'install'), { recursive: true, force: true });
    assert.deepEqual(await over(), ['copilot', 'kiro']);
    install('kiro');
    assert.deepEqual(await over(), ['kiro']);
    install('vscode');
    assert.deepEqual(await over(), ['copilot'], 'VS Code loads the Copilot files');
  } finally {
    w.cleanup();
  }
});

test('audit budgets: over and within 10% of a limit are findings with word evidence', async () => {
  const w = world();
  const fake = (id, files) => ({
    id,
    async render({ home }) {
      return Object.entries(files).map(([file, content]) => ({ path: join(home, 'rendered', id, file), name: file, content, operation: 'file' }));
    },
  });
  try {
    const adapters = [
      fake('copilot', {
        'copilot-instructions.md': words(BUDGETS.instructions - 10),
        'agents/coordinator.agent.md': words(BUDGETS.coordinator + 1),
        'agents/small.agent.md': words(10),
      }),
      fake('kiro', {}),
    ];
    const result = await runAudit({ home: w.home, packs: ['core', 'dev'], adapters, now: NOW, roots: w.roots, ledgerPath: w.ledger });
    const budget = Object.fromEntries(result.findings.filter(({ check }) => check === 'budgets').map((item) => [item.subject, item]));
    assert.equal(budget['copilot:instructions'].rule, 'near-budget');
    assert.equal(budget['copilot:instructions'].evidence.words, BUDGETS.instructions - 10);
    assert.equal(budget['copilot:coordinator'].rule, 'over-budget');
    assert.equal(budget['copilot:coordinator'].severity, 'warn');
    assert.equal(budget['copilot:always-loaded'], undefined, 'total is under 90% of its limit');
    assert.equal(budget['copilot:agents/small.agent.md'], undefined);
  } finally {
    w.cleanup();
  }
});

test('audit drift and replay: drifted files and failing scenarios of the latest result', async () => {
  const w = world();
  try {
    const kept = join(w.root, 'kept.md');
    const changed = join(w.root, 'changed.md');
    writeFileSync(kept, 'same');
    writeFileSync(changed, 'edited by hand');
    mkdirSync(join(w.home, 'rendered', 'install'), { recursive: true });
    writeFileSync(join(w.home, 'rendered', 'install', 'manifest.json'), JSON.stringify({ files: [
      { path: kept, name: 'kept', operation: 'file', hash: sha256(Buffer.from('same')) },
      { path: changed, name: 'changed', operation: 'file', hash: sha256(Buffer.from('original')) },
      { path: join(w.root, 'gone.md'), name: 'gone', operation: 'file', hash: 'x' },
    ] }));
    const results = join(w.home, 'evals', 'results');
    mkdirSync(results, { recursive: true });
    writeFileSync(join(results, 'replay-2026-11-01.json'), JSON.stringify({ scenarios: [{ id: 'old-fail', status: 'fail', failures: [] }] }));
    writeFileSync(join(results, 'replay-2026-12-01.json'), JSON.stringify({
      generated: '2026-12-01T00:00:00Z',
      scenarios: [
        { id: '01-ok', status: 'pass', matched: 2, pass: 2, fail: 0 },
        { id: '03-pause', status: 'fail', matched: 3, pass: 1, fail: 2, passRate: 1 / 3,
          failures: [{ session: 's1', assert: 'no_tool', detail: 'x' }, { session: 's2', assert: 'no_tool', detail: 'y' }] },
      ],
    }));
    const result = await runAudit({ home: w.home, packs: ['core', 'dev'], adapters: [], now: NOW, roots: w.roots, ledgerPath: w.ledger });
    const drift = result.findings.filter(({ check }) => check === 'drift');
    assert.deepEqual(drift.map(({ rule }) => rule).sort(), ['drift-missing', 'drift-modified']);
    assert.ok(drift.find(({ rule }) => rule === 'drift-modified').message.includes(changed), 'the message names the file');
    assert.deepEqual(byCheck(result, 'drift').summary, { files: 3, drifted: 2 });
    const replay = result.findings.filter(({ check }) => check === 'replay');
    assert.equal(replay.length, 1);
    assert.equal(replay[0].subject, '03-pause');
    assert.deepEqual(replay[0].evidence.sessions, ['s1', 's2']);
    assert.deepEqual(replay[0].evidence.asserts, ['no_tool']);
    assert.equal(replay[0].evidence.file, 'replay-2026-12-01.json');
    assert.ok(!JSON.stringify(replay).includes('"detail"'), 'failure details are not copied');
  } finally {
    w.cleanup();
  }
});

test('audit cost: top sessions per unit in the window, with dispatch counts from transcripts', async () => {
  const w = world();
  try {
    writeTranscripts(w.roots);
    const row = (tool, session, cost, ts = '2026-12-06T10:00:00Z', unit = 'nano_aiu') => JSON.stringify({ tool, session_id: session, ts, model: 'm', unit, cost_native: cost, input_tokens: 10, output_tokens: 5 });
    writeFileSync(w.ledger, [
      row('copilot', 'sess-a', 300), row('copilot', 'sess-a', 200), row('copilot', 'sess-b', 100),
      row('kiro', 'k1', 50), row('copilot', 'sess-old', 9999, '2026-01-01T00:00:00Z'), row('kiro', 'k1', 2, undefined, 'credits'),
    ].join('\n'));
    const result = await runAudit({ home: w.home, packs: ['core', 'dev'], adapters: [], now: NOW, roots: w.roots, ledgerPath: w.ledger });
    const cost = result.findings.filter(({ check }) => check === 'cost');
    const nano = cost.filter(({ evidence }) => evidence.unit === 'nano_aiu');
    assert.deepEqual(nano.map(({ evidence }) => evidence.session), ['sess-a', 'sess-b', 'k1']);
    assert.equal(nano[0].evidence.cost, 500);
    assert.equal(nano[0].evidence.dispatches, 2);
    assert.equal(nano[0].evidence.share, 77);
    assert.equal(nano[2].evidence.dispatches, null);
    assert.match(nano[2].evidence.transcriptNote, /no kiro transcript for this session in the window/);
    assert.deepEqual(byCheck(result, 'cost').summary.totals, { credits: 2, nano_aiu: 650 });
    assert.ok(cost.some(({ evidence }) => evidence.unit === 'credits'), 'units are ranked separately');
  } finally {
    w.cleanup();
  }
});

test('audit guardrails: an unreadable transcript root and an all-invalid ledger are not-run with a reason, not a crash', async () => {
  const w = world();
  try {
    writeFileSync(w.ledger, ['{"tool":"copilot"', JSON.stringify({ tool: 'copilot', session_id: 's', ts: '2026-12-06T10:00:00Z', model: 'm' }), ''].join('\n'));
    const invalid = await runAudit({ home: w.home, packs: ['core', 'dev'], adapters: [], now: NOW, roots: w.roots, ledgerPath: w.ledger });
    assert.match(byCheck(invalid, 'cost').reason, /no valid rows .*\(2 malformed or invalid row\(s\) skipped\)/);

    writeFileSync(w.roots.copilot, 'a file, not a directory');
    const result = await runAudit({ home: w.home, packs: ['core', 'dev'], adapters: [], now: NOW, roots: w.roots, ledgerPath: w.ledger });
    for (const [check, harness] of [['unused', 'copilot'], ['cost', undefined]]) {
      const item = byCheck(result, check, harness);
      assert.equal(item.status, 'not-run');
      assert.match(item.reason, /Copilot transcripts at .* could not be read/);
    }
    assert.equal(byCheck(result, 'budgets').status, 'ran', 'other checks still run');
  } finally {
    w.cleanup();
  }
});

test('audit duplicates: similar descriptions, repeated paragraphs and shadowed names, within and across packs', () => {
  const shared = 'Always run the full test suite before handoff and report every failing command with its exit code and output tail.';
  const items = [
    { kind: 'agent', name: 'alpha', pack: 'core', installed: true, description: 'Review pull requests for correctness and security issues before merge.', body: `Intro alpha only.\n\n${shared}` },
    { kind: 'agent', name: 'beta', pack: 'core', installed: true, description: 'Review pull requests for correctness and security issues prior to merge.', body: 'Completely different words here.' },
    { kind: 'agent', name: 'gamma', pack: 'example-org', installed: true, description: 'Draw architecture diagrams from repository evidence.', body: `Other start.\n\n${shared.replace('full', 'whole')}` },
    { kind: 'skill', name: 'feature', pack: 'dev', installed: true, description: 'Plan a feature.', body: 'Feature flow.' },
    { kind: 'skill', name: 'feature', pack: 'example-org', installed: false, description: 'Plan a feature end to end.', body: 'Feature flow.' },
  ];
  const result = auditDuplicates({ items });
  const rules = result.findings.map(({ rule, subject }) => `${rule} ${subject}`).sort();
  assert.deepEqual(rules, [
    'duplicate-name skill:feature',
    'repeated-paragraphs agent:core/alpha|agent:example-org/gamma',
    'similar-description agent:core/alpha|agent:core/beta',
  ].sort());
  const repeated = result.findings.find(({ rule }) => rule === 'repeated-paragraphs');
  assert.deepEqual(repeated.evidence.paragraphs.map(({ a, b }) => [a, b]), [[1, 1]]);
  assert.equal(result.findings.find(({ rule }) => rule === 'duplicate-name').evidence.installed, 'dev');
  assert.ok(jaccard(tokens('a b c d'), tokens('a b c e')) < 0.61);
  assert.equal(jaccard(tokens('one two three'), tokens('three two one')), 1);
});

test('audit: finding ids are stable, the CLI saves the latest audit under the Cairn home and validates options', async () => {
  const w = world();
  try {
    writeTranscripts(w.roots);
    const seams = { adapters: [], roots: w.roots, ledgerPath: w.ledger, now: NOW };
    const first = await capture(() => runAuditCommand(['--json', '--home', w.home], seams));
    const second = await capture(() => runAuditCommand(['--json', '--home', w.home, '--days', '30'], seams));
    assert.equal(first.code, 0);
    const [a, b] = [JSON.parse(first.output), JSON.parse(second.output)];
    assert.deepEqual(a.findings.map(({ id }) => id), b.findings.map(({ id }) => id));
    assert.equal(a.file, latestAuditPath(w.home));
    assert.deepEqual(JSON.parse(readFileSync(a.file, 'utf8')).findings, b.findings);
    assert.equal(findingId('unused', 'agent-unused', 'agent:core/coach'), a.findings.find(({ subject }) => subject === 'agent:core/coach').id);
    const text = await capture(() => runAuditCommand(['--home', w.home], seams));
    assert.match(text.output, /unused \(kiro\)\s+not-run/);
    assert.match(text.output, /Saved: /);
    assert.ok(!text.output.includes(MESSAGE));
    assert.equal((await capture(() => main(['audit', '--days', '0']))).code, 1);
    assert.equal((await capture(() => main(['audit', '--bogus']))).code, 1);
  } finally {
    w.cleanup();
  }
});

const usageRow = (tool, session, ts = '2026-12-06T10:00:00Z') => JSON.stringify({ tool, session_id: session, ts, model: 'm', unit: 'nano_aiu', cost_native: 10, input_tokens: 1, output_tokens: 1 });

test('audit cost: transcript sessions without ledger rows are a ledger-stale warning with counts', async () => {
  const w = world();
  try {
    writeTranscripts(w.roots);
    // No ledger at all while sessions exist: the stale case itself, reported instead of a bare not-run.
    const missing = await runAudit({ home: w.home, packs: ['core', 'dev'], adapters: [], now: NOW, roots: w.roots, ledgerPath: w.ledger });
    const none = missing.findings.find(({ rule }) => rule === 'ledger-stale');
    assert.equal(byCheck(missing, 'cost').status, 'ran');
    assert.deepEqual(none.evidence, { sessions: 2, withLedger: 0, withoutLedger: 2, byHarness: { copilot: 2 }, days: 30, zeroUsage: [] });

    writeFileSync(w.ledger, usageRow('copilot', 'sess-a'));
    const result = await runAudit({ home: w.home, packs: ['core', 'dev'], adapters: [], now: NOW, roots: w.roots, ledgerPath: w.ledger });
    const stale = result.findings.find(({ rule }) => rule === 'ledger-stale');
    assert.equal(stale.severity, 'warn');
    assert.equal(stale.check, 'cost');
    assert.deepEqual(stale.evidence, { sessions: 2, withLedger: 1, withoutLedger: 1, byHarness: { copilot: 1 }, days: 30, zeroUsage: [] });
    assert.ok(!JSON.stringify(stale).includes(MESSAGE));

    writeFileSync(w.ledger, [usageRow('copilot', 'sess-a'), usageRow('copilot', 'sess-b')].join('\n'));
    const covered = await runAudit({ home: w.home, packs: ['core', 'dev'], adapters: [], now: NOW, roots: w.roots, ledgerPath: w.ledger });
    assert.equal(covered.findings.find(({ rule }) => rule === 'ledger-stale'), undefined);
  } finally {
    w.cleanup();
  }
});

test('audit cost: zero-usage sessions are out of ledger-stale but listed; sessions without shutdown stay in', async () => {
  const w = world();
  try {
    writeTranscripts(w.roots);
    const zero = { totalNanoAiu: 0, totalPremiumRequests: 0, totalApiDurationMs: 0 };
    writeSession(w.roots.copilot, 'sess-zero', [event('user.message', { content: MESSAGE }), event('session.shutdown', { shutdownType: 'routine', ...zero }, 1)]);
    writeSession(w.roots.copilot, 'sess-used', [event('user.message', { content: MESSAGE }), event('session.shutdown', { shutdownType: 'routine', ...zero, totalPremiumRequests: 1 }, 1)]);
    writeFileSync(w.ledger, usageRow('copilot', 'sess-a'));
    const result = await runAudit({ home: w.home, packs: ['core', 'dev'], adapters: [], now: NOW, roots: w.roots, ledgerPath: w.ledger });
    const stale = result.findings.find(({ rule }) => rule === 'ledger-stale');
    // sess-b has no shutdown event and sess-used reports usage: both stay in; sess-zero is excluded.
    assert.deepEqual(stale.evidence, { sessions: 3, withLedger: 1, withoutLedger: 2, byHarness: { copilot: 2 }, days: 30, zeroUsage: ['copilot:sess-zero'] });
    assert.match(stale.message, /2 of 3 session\(s\) .*\(1 zero-usage session\(s\) excluded\)/);
    assert.deepEqual(byCheck(result, 'cost').summary.zeroUsage, ['copilot:sess-zero']);
    assert.match(formatAudit(result), /zeroUsage: 1 session\(s\) with shutdown totals all 0, out of the ledger coverage: copilot:sess-zero/);

    // Only zero-usage sessions uncovered: no ledger-stale finding, still listed.
    writeFileSync(w.ledger, ['sess-a', 'sess-b', 'sess-used'].map((id) => usageRow('copilot', id)).join('\n'));
    const clean = await runAudit({ home: w.home, packs: ['core', 'dev'], adapters: [], now: NOW, roots: w.roots, ledgerPath: w.ledger });
    assert.equal(clean.findings.find(({ rule }) => rule === 'ledger-stale'), undefined);
    assert.deepEqual(byCheck(clean, 'cost').summary.zeroUsage, ['copilot:sess-zero']);
    assert.ok(!JSON.stringify(clean).includes(MESSAGE));
  } finally {
    w.cleanup();
  }
});

async function captureAll(action) {
  const [log, error] = [console.log, console.error];
  const out = [];
  const err = [];
  console.log = (...parts) => out.push(parts.join(' '));
  console.error = (...parts) => err.push(parts.join(' '));
  try {
    return { code: await action(), output: out.join('\n'), errors: err.join('\n') };
  } finally {
    [console.log, console.error] = [log, error];
  }
}

test('audit CLI collects usage for the window into the ledger it reads; --no-collect skips; a failure is a warning', async () => {
  const w = world();
  try {
    writeTranscripts(w.roots);
    const usage = (cost, minute) => event('session.usage_record', { usage: { model: 'm', inputTokens: 1, outputTokens: 1, copilotUsage: { totalNanoAiu: cost } } }, minute);
    const file = join(w.roots.copilot, 'sess-a', 'events.jsonl');
    writeFileSync(file, `${readFileSync(file, 'utf8')}${usage(300, 7)}\n`);
    utimesSync(file, NOW, NOW);
    const seams = { adapters: [], roots: w.roots, ledgerPath: w.ledger, now: NOW };

    const skipped = await captureAll(() => runAuditCommand(['--home', w.home, '--no-collect'], seams));
    assert.equal(skipped.code, 0);
    assert.match(skipped.output, /^Usage collection skipped \(--no-collect\): the ledger may be stale\.$/m);
    assert.match(skipped.output, /ledger-stale/);

    const collected = await captureAll(() => runAuditCommand(['--json', '--home', w.home], seams));
    assert.equal(collected.code, 0);
    const json = JSON.parse(collected.output);
    assert.deepEqual([json.usageCollect.status, json.usageCollect.added, json.usageCollect.scanned], ['collected', 1, 1]);
    assert.equal(json.usageCollect.since, new Date(NOW.getTime() - 30 * 86400000).toISOString());
    assert.equal(json.findings.find(({ rule }) => rule === 'cost-hot-spot').evidence.session, 'sess-a');
    // sess-b records no usage: still a stale-ledger warning, with 1 of 2 covered.
    assert.equal(json.findings.find(({ rule }) => rule === 'ledger-stale').evidence.withLedger, 1);
    const again = await captureAll(() => runAuditCommand(['--home', w.home], seams));
    assert.match(again.output, /^Usage collected: 0 new row\(s\) \(1 scanned\)\.$/m);

    const blocker = join(w.root, 'a-file');
    writeFileSync(blocker, 'not a directory');
    const failed = await captureAll(() => runAuditCommand(['--json', '--home', w.home], { ...seams, ledgerPath: join(blocker, 'ledger.jsonl') }));
    assert.equal(failed.code, 0);
    assert.equal(JSON.parse(failed.output).usageCollect.status, 'failed');
    assert.match(failed.errors, /Warning: usage collection failed/);
    const failedText = await captureAll(() => runAuditCommand(['--home', w.home], { ...seams, ledgerPath: join(blocker, 'ledger.jsonl') }));
    assert.match(failedText.output, /^Warning: usage collection failed, reporting from the ledger as it is: /m);
    assert.match(failedText.output, /cost\s+(ran|not-run)/);
  } finally {
    w.cleanup();
  }
});
