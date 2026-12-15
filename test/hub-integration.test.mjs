// Cairn Hub end to end: the server's GET data and the UI view models agree on units, shapes and wording.
// Covers the shared-file fixes of the integration pass (cost goal unit, replay failures, finding sentences,
// result toasts, undo text, greeting, palette note links, Obsidian links).
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { loadVaultConfig } from '../core/brain/config.mjs';
import { obsidianUri, scanBrain } from '../core/hub/brain.mjs';
import { failureView, HubData } from '../core/hub/data.mjs';
import { explainFinding, fmtSignedPct, plainFinding as sharedPlainFinding, SCENARIO_CATALOG } from '../hub/ui/lib/format.mjs';
import { brainNoteHash } from '../hub/ui/lib/model-brain.mjs';
import { plainFinding, SCENARIO_CATALOG as QUALITY_CATALOG, scenariosModel } from '../hub/ui/lib/model-quality.mjs';
import { greetingName, overviewModel, previewModel, resultMessage, resultToast, UNDO } from '../hub/ui/lib/model.mjs';

const mock = (name) => JSON.parse(readFileSync(new URL(`../hub/ui/mock/${name}`, import.meta.url), 'utf8'));

function tempHome() {
  const root = mkdtempSync(join(tmpdir(), 'cairn-hub-int-'));
  const home = join(root, '.cairn');
  mkdirSync(join(home, 'evals', 'results'), { recursive: true });
  writeFileSync(join(home, 'config.json'), JSON.stringify({ packs: ['core', 'dev'] }));
  return { root, home, results: join(home, 'evals', 'results'), cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

const hubData = (home) => new HubData({ home, vault: null, roots: {}, adapters: [], budgetAdapters: [] });

test('cost goal unit end to end: the server sends a ratio, Home shows percent', async () => {
  const t = tempHome();
  try {
    writeFileSync(join(t.results, 'baseline-2026-12-05.json'), JSON.stringify({
      generated: new Date().toISOString(),
      gates: { g1: { verdict: 'met', units: [{ unit: 'nano_aiu', verdict: 'met', pct: -0.628 }, { unit: 'credit', pct: null }] }, g2: { verdict: 'met' } },
    }));
    const { data } = await hubData(t.home).overview();
    assert.equal(data.quality.gates.g1.pct, -0.628, 'the API keeps the ratio of core/transcripts/baseline.mjs');
    const m = overviewModel(data);
    assert.ok(Math.abs(m.g1.pct - -62.8) < 1e-9, 'the view model turns it into percent');
    assert.equal(fmtSignedPct(m.g1.pct, 1), '\u221262.8%');
  } finally {
    t.cleanup();
  }
  const sample = overviewModel(mock('overview.json').data);
  assert.ok(Math.abs(sample.g1.pct - -62.8) < 1e-9, 'the sample overview uses the API unit (a ratio) too');
  assert.equal(overviewModel({ quality: { gates: { g1: { status: 'insufficient data', pct: null } } } }).g1.pct, null);
});

test('GET /api/quality passes scenario title, proves and at most 50 failures without detail or text', () => {
  const t = tempHome();
  try {
    const failures = Array.from({ length: 60 }, (_, i) => ({
      session: `s-${i}`, harness: 'copilot', userIndex: i % 3, assert: 'no_tool', tools: ['edit'],
      detail: 'DETAIL-SENTINEL edits outside docs: C:/secret/path.md', text: 'MESSAGE-SENTINEL', args: { prompt: 'ARG-SENTINEL' },
    }));
    writeFileSync(join(t.results, 'replay-2026-12-07.json'), JSON.stringify({
      generated: new Date().toISOString(), summary: { scenarios: 1, pass: 0, fail: 1, passRate: 0.5 },
      scenarios: [
        { id: '01-analysis-no-implement', title: 'Analysis does not implement', proves: 'No edit on an analysis request.', status: 'fail', matched: 120, pass: 60, fail: 60, passRate: 0.5, failures },
        { id: '05-context-digest-no-rediscovery', title: 'Digest first', proves: 'Reads the digest.', status: 'manual', reason: 'needs a person' },
      ],
    }));
    const { data, notes } = hubData(t.home).quality();
    const [failing, manual] = data.replay.scenarios;
    assert.equal(failing.title, 'Analysis does not implement');
    assert.equal(failing.proves, 'No edit on an analysis request.');
    assert.equal(failing.failures.length, 50);
    assert.equal(failing.failuresOmitted, 10);
    for (const failure of failing.failures) assert.deepEqual(Object.keys(failure).sort(), ['assert', 'harness', 'session', 'tools', 'userIndex']);
    assert.deepEqual(manual.failures, []);
    assert.equal(manual.failuresOmitted, 0);
    const text = JSON.stringify(data);
    for (const sentinel of ['detail', 'DETAIL-SENTINEL', 'MESSAGE-SENTINEL', 'ARG-SENTINEL', 'secret/path']) assert.equal(text.includes(sentinel), false, `${sentinel} never leaves the server`);
    assert.match(notes.join('\n'), /01-analysis-no-implement lists the first 50 of 60 failures/, 'the cut is reported, not silent');
    // The Quality screen reads these failures directly (tool names and rules only).
    const items = scenariosModel(data, null, []).items;
    assert.equal(items[0].failingSource, 'replay');
    assert.deepEqual(items[0].failing[0].tools, ['edit']);
  } finally {
    t.cleanup();
  }
  assert.deepEqual(failureView({ session: 'a', userIndex: 'x', detail: 'no', tools: [1] }), { session: 'a', harness: null, userIndex: null, assert: null, tools: ['1'] });
});

test('explainFinding speaks the real audit rule names in plain words', () => {
  const hot = explainFinding({ check: 'cost', rule: 'cost-hot-spot', subject: 'copilot:5e1c:nano_aiu', message: 'raw', evidence: { rank: 1, tool: 'copilot', session: '5e1c', unit: 'nano_aiu', cost: 96100000000, share: 31, dispatches: 12, turns: 44 } });
  assert.equal(hot.title, 'One GitHub Copilot session used 31% of the AIU (#1)');
  assert.match(hot.text, /^96\.1 AIU, exact, 44 turns, 12 hand-offs/);
  const skill = explainFinding({ check: 'unused', rule: 'skill-unused', subject: 'skill:dev/feature', message: 'Skill "feature" (pack dev) was never loaded…', evidence: { kind: 'skill', name: 'feature', pack: 'dev', harness: 'copilot', sessionsScanned: 58, days: 30 } });
  assert.equal(skill.title, 'Skill “feature” not used in 30 days');
  assert.match(skill.text, /installed by the dev pack, but no GitHub Copilot session loaded it \(58 sessions read\)/);
  const agent = explainFinding({ check: 'unused', rule: 'agent-unused', subject: 'agent:dev/committer@kiro', evidence: { kind: 'agent', name: 'committer', harness: 'kiro', days: 30 } });
  assert.equal(agent.title, 'Agent “committer” not used in 30 days');
  assert.match(agent.text, /no Kiro session started or dispatched it/);
  const stale = explainFinding({ check: 'cost', rule: 'ledger-stale', subject: 'ledger', evidence: { sessions: 48, withoutLedger: 1, days: 30, zeroUsage: ['x'] } });
  assert.equal(stale.title, '1 of 48 sessions with a transcript have no usage rows');
  const replay = explainFinding({ check: 'replay', rule: 'scenario-failing', subject: '08-ambiguous-ask-explores-first', evidence: { pass: 11, fail: 3, passRate: 0.786 } });
  assert.equal(replay.title, `Behaviour check “${SCENARIO_CATALOG['08-ambiguous-ask-explores-first'].title}” failed`, 'a replay id reads as its plain title');
  assert.match(replay.text, /11 of 14 times \(79%\)/);
  assert.match(explainFinding({ check: 'replay', rule: 'scenario-failing', subject: '42-new-rule', evidence: {} }).title, /“42-new-rule”/, 'an unknown check keeps its id; no title is made up from it');
  assert.equal(explainFinding({ check: 'other', rule: 'x', subject: 's', message: 'As is.' }).title, 'As is.', 'unknown rules fall back to the message');
  // One implementation: the Quality screen re-exports the shared helpers.
  assert.equal(plainFinding, sharedPlainFinding);
  assert.equal(QUALITY_CATALOG, SCENARIO_CATALOG);
  // Every finding of the sample audit has a plain title (no raw rule or id).
  for (const finding of mock('audit.json').data.findings) {
    const { title } = explainFinding(finding);
    assert.ok(title && !title.includes(finding.rule) && title !== finding.message, `${finding.check}:${finding.rule} has a plain title`);
  }
});

test('toasts say what doctor, update-check and the index rebuild found', () => {
  const doctor = mock('actions/doctor.json').data.result;
  const toast = resultToast('doctor', { action: 'doctor', preview: false, result: doctor });
  assert.match(toast.title, /^Setup checked: /);
  assert.notEqual(toast.title, 'Check setup: done');
  const healthy = { ...doctor, vault: { ...doctor.vault, found: true }, backup: { configured: true }, tools: (doctor.tools || []).map((tool) => ({ ...tool, configured: true, status: 'installed' })) };
  assert.match(resultMessage('doctor', { result: healthy }), /^Setup checked/);
  assert.equal(resultMessage('update-check', { result: { current: '0.7.0', available: '0.7.0', update: false } }), 'You have the latest version');
  assert.equal(resultMessage('update-check', { result: mock('actions/update-check.json').data.result }), 'Version 0.8.0 is available');
  assert.equal(resultMessage('brain-index', { log: ['x'], result: { notes: 644, added: 3, updated: 5, removed: 0 } }), 'Search index rebuilt: 644 notes (3 added, 5 updated, 0 removed)');
  assert.equal(resultMessage('collect', { log: ['first', 'Usage collected: 12 new row(s).'] }), 'Usage collected: 12 new rows.', 'jobs keep their last log line, without "(s)"');
  assert.equal(resultMessage('proposal-accept', { result: { status: 'accepted' } }), 'Accepted. Written to your personal pack.');
});

test('the preview dialog says how each kind of change is undone', () => {
  const accept = previewModel('proposal-accept', { plan: { id: 'p', files: [{ file: 'instructions.md', operation: 'append-block' }] } });
  assert.equal(accept.undo, UNDO.proposal);
  assert.match(accept.undo, /from Improvements/);
  assert.equal(previewModel('proposal-reject', { plan: { id: 'p', files: [] } }).undo, null);
  const install = previewModel('install', mock('actions/install.json').data.preview);
  assert.match(install.undo, /cairn rollback/);
  assert.doesNotMatch(install.undo, /Improvements/);
  const pack = previewModel('pack-enable', mock('actions/pack-enable.json').data.preview);
  assert.match(pack.undo, /cairn rollback/);
  assert.match(pack.undo, /turn the pack off again/);
  assert.doesNotMatch(pack.undo, /Improvements/);
  assert.equal(previewModel('install', { result: { dryRun: true, changed: [] } }).undo, null, 'nothing to undo when nothing changes');
  const index = previewModel('brain-index', mock('actions/brain-index.json').data.preview);
  assert.equal(index.job, true);
  assert.equal(index.undo, null);
  assert.match(index.changes[0].path, /_brain\/cache\/index\.sqlite/);
});

test('greeting uses the display name, then the login id, never "unknown"', () => {
  assert.equal(greetingName({ owner: 'asmith', displayName: 'Alex' }), 'Alex');
  assert.equal(greetingName({ owner: 'asmith', displayName: null }), 'Asmith'); // H6: a bare login id is capitalised so it reads as a name
  assert.equal(greetingName({ owner: 'root', displayName: null }), 'there'); // H6: system accounts are never a name
  assert.equal(greetingName({ owner: 'Administrator', displayName: 'Administrator' }), 'there');
  assert.equal(greetingName({ owner: 'unknown' }), 'there');
  assert.equal(overviewModel(mock('overview.json').data).owner, 'Alex');
  assert.equal(overviewModel(mock('firstrun/overview.json').data).owner, 'Sam');
  const root = mkdtempSync(join(tmpdir(), 'cairn-hub-vault-'));
  try {
    mkdirSync(join(root, '_brain'), { recursive: true });
    writeFileSync(join(root, '_brain', 'config.json'), JSON.stringify({ vault_id: 'v', owner: 'asmith', display_name: '  Alex  ', schema_version: 2 }));
    assert.equal(loadVaultConfig(root).display_name, 'Alex');
    assert.equal(scanBrain(root).vault.displayName, 'Alex');
    writeFileSync(join(root, '_brain', 'config.json'), JSON.stringify({ vault_id: 'v', owner: 'asmith', schema_version: 2 }));
    assert.equal(scanBrain(root).vault.displayName, null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('brain links: palette notes open on the Brain screen; Obsidian links are encoded', () => {
  assert.equal(brainNoteHash('Knowledge/Retry budgets & limits.md'), '#/brain?note=Knowledge%2FRetry%20budgets%20%26%20limits.md');
  const uri = obsidianUri(join(tmpdir(), 'My Brain'), 'Knowledge/Retry budgets & limits.md');
  assert.equal(uri, 'obsidian://open?vault=My%20Brain&file=Knowledge%2FRetry%20budgets%20%26%20limits');
  assert.equal(obsidianUri(null, 'x.md'), null);
  assert.match(mock('brain-note.json').data.obsidianUri, /^obsidian:\/\/open\?vault=Brain&file=/);
});

test('sample data tells one story across the mock files', () => {
  const overview = mock('overview.json').data;
  const quality = mock('quality.json').data;
  const install = mock('install.json').data;
  assert.equal(overview.quality.replay.passRate, quality.replay.summary.passRate, 'Home and Quality show the same pass rate');
  assert.deepEqual([overview.quality.replay.pass, overview.quality.replay.fail, overview.quality.replay.noEvidence], [quality.replay.summary.pass, quality.replay.summary.fail, quality.replay.summary.noEvidence]);
  assert.equal(overview.quality.gates.g1.pct, quality.baseline.gates.g1.units.find((u) => u.unit === 'nano_aiu').pct);
  assert.equal(overview.health.doctor, install.doctorStatus);
  const notSetUp = install.doctor.tools.filter((tool) => tool.detected && !tool.configured).map((tool) => tool.name);
  assert.deepEqual(notSetUp, ['Kiro']);
  assert.ok(overview.alerts.some((a) => /Kiro/.test(a.message) && a.action === 'install'), 'the alert names the tool that is not set up');
  assert.ok(!overview.alerts.some((a) => /VS Code/.test(a.message)), 'VS Code reads the Copilot install');
  assert.equal(JSON.stringify(overview).includes('\u00c2'), false, 'no mis-encoded characters');
  const audit = mock('audit.json').data;
  assert.match(mock('actions/audit.json').data.job.log.join('\n'), new RegExp(`${audit.counts.warn} warning\\(s\\), ${audit.counts.info} note\\(s\\)`));
  const first = mock('firstrun/overview.json').data;
  const firstInstall = mock('firstrun/install.json').data;
  assert.equal(first.health.doctor, firstInstall.doctorStatus, 'first run: no brain folder means the setup check warns');
  assert.equal(firstInstall.doctor.vault.found, false);
  assert.equal(first.brain, null);
  assert.equal(mock('brain-health.json').data.lint.warnings, overview.brain.lint.warnings);
  assert.equal(mock('brain-context.json').data.notes, overview.brain.notes);
  for (const result of mock('brain-search.json').data.results) assert.ok(result.updated && result.privacy, `${result.path} carries updated and privacy`);
});
