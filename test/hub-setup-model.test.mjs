import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  setupModel, previewSetup, resultSetup, doctorSummary, updateModel, groupChanges, toolOfPath,
  mockAfterInstall, mockAfterPack, healthChecks, packSourcePreview, packSourceResult, packUpdateView,
} from '../hub/ui/lib/model-setup.mjs';
import { ONBOARDING_STEPS, onboarding, onboardingFacts, overviewModel, previewModel } from '../hub/ui/lib/model.mjs';

const mock = (path) => JSON.parse(readFileSync(new URL(`../hub/ui/mock/${path}`, import.meta.url), 'utf8'));

// A doctor report in the real server shape (Windows paths shown with ~ and backslashes).
function realDoctor(overrides = {}) {
  return {
    node: { version: '24.22.1', major: 24, minimum: '24.22.1', supported: true, status: 'ok', message: null },
    drift: { count: 0, files: [], checked: 67 },
    sqlite: { available: true, fts5: true },
    git: { available: true, version: 'git version 2.56.1.windows.1' },
    vault: { path: '~\\OneDrive\\Brain', found: true, schemaVersion: 2, v2: true },
    backup: { configured: false },
    installedBlocks: { manifest: true, intact: true, files: [] },
    tools: [
      { id: 'copilot', name: 'Copilot CLI', path: '~\\.copilot', detected: true, configured: true, status: 'installed' },
      { id: 'vscode', name: 'VS Code', path: '~\\AppData\\Roaming\\Code', detected: true, configured: true, status: 'installed' },
      { id: 'kiro', name: 'Kiro', path: '~\\.kiro', detected: true, configured: true, status: 'installed' },
    ],
    ...overrides,
  };
}

test('setup model: sample data reads as installed, Kiro waiting, nothing dropped', () => {
  const env = mock('install.json');
  const m = setupModel(env.data, { notes: env.notes, version: '0.7.0' });
  assert.deepEqual(m.tools.map((t) => [t.id, t.state]), [['copilot', 'ready'], ['kiro', 'not-installed'], ['vscode', 'ready'], ['claude-code', 'unknown'], ['codex', 'unknown']],
    'tools by name, no tool first; a doctor report without Claude Code or Codex (an older Cairn) reads as not checked');
  assert.equal(m.tools.find((t) => t.id === 'vscode').shares, 'copilot', 'VS Code reads the Copilot files');
  assert.equal(m.installed, true);
  assert.equal(m.firstRun, false);
  assert.equal(m.headline.tone, 'warn');
  assert.deepEqual(m.packs.map((p) => p.name), ['core', 'dev', 'creative', 'brain-skill', 'example-org', 'life', 'manager', 'river-tools', 'personal']);
  assert.equal(m.packs.find((p) => p.name === 'example-org').title, 'Example org team', 'a pack the hub does not know shows its pack.json title');
  assert.equal(m.packs.find((p) => p.name === 'personal').toggleable, false, 'the personal pack has no switch');
  assert.equal(m.packs.find((p) => p.name === 'personal').words, 48);
  assert.deepEqual(m.budget.rows.map((r) => [r.harness, r.words, r.limit]), [['copilot', 838, 1850], ['kiro', 873, 1850]]);
  const tools = m.checks.find((c) => c.id === 'tools');
  assert.equal(tools.status, 'warn');
  assert.equal(tools.action, 'install');
  assert.equal(m.checks.find((c) => c.id === 'backup').status, 'info', 'backup is optional, never a warning');
  assert.deepEqual(m.notes, [], 'known notes are absorbed into the rows; nothing else was reported');
  const other = setupModel(env.data, { notes: [...env.notes, 'install would skip ~/.copilot/x.md: unowned existing file'] });
  assert.deepEqual(other.notes, ['install would skip ~/.copilot/x.md: unowned existing file'], 'unknown notes are listed, not dropped');
});

test('setup model: first run has a guided journey that starts with the install', () => {
  const m = setupModel(mock('firstrun/install.json').data);
  assert.equal(m.installed, false);
  assert.equal(m.vaultFound, false);
  assert.equal(m.firstRun, true);
  assert.equal(m.headline.tone, 'info');
  const vault = m.checks.find((c) => c.id === 'vault');
  assert.equal(vault.status, 'warn');
  assert.equal(vault.action, 'vault', 'the brain is connected on the Setup screen, not in a terminal');
  assert.match(vault.command, /^cairn config set vault /);
  const facts = onboardingFacts({ install: m });
  const j = onboarding(facts, {});
  assert.deepEqual(j.steps.map((s) => [s.id, s.status]), [['check', 'done'], ['install', 'todo'], ['brain', 'todo'], ['open', 'todo'], ['collect', 'todo'], ['replay', 'todo']]);
  assert.equal(j.next, 1, 'the next step is the install preview');
  const skipped = onboarding(facts, { brainSkip: true, open: true });
  assert.equal(skipped.steps[2].status, 'skipped');
  assert.equal(skipped.doneCount, 3);
  const after = setupModel(mockAfterInstall(mock('firstrun/install.json')).data);
  assert.equal(after.installed, true, 'sample apply marks the tools installed');
  assert.equal(onboarding(onboardingFacts({ install: after }), {}).steps[1].status, 'done');
});

test('onboarding: one step list for Home (short form) and Setup (full form): same count, titles and order', () => {
  const overview = mock('firstrun/overview.json').data;
  const home = overviewModel(overview, { ticks: {} });
  const setup = onboarding(onboardingFacts({ overview, install: setupModel(mock('firstrun/install.json').data) }), {});
  assert.equal(home.firstRun, true, 'the first-run overview says Cairn is not installed: Home shows the steps at once');
  assert.deepEqual(home.journey.steps.map((s) => s.title), ONBOARDING_STEPS.map((s) => s.title));
  assert.deepEqual(setup.steps.map((s) => s.title), ONBOARDING_STEPS.map((s) => s.title));
  assert.deepEqual(home.journey.steps.map((s) => s.status), setup.steps.map((s) => s.status), 'Home and Setup agree on what is done');
  for (const s of ONBOARDING_STEPS) assert.ok(s.short && s.body, `${s.id} has a short and a full form`);
  assert.equal(overviewModel(mock('overview.json').data).firstRun, false, 'the sample is past onboarding');
});

test('setup model: drift in the real shape marks the tool changed and offers a repair preview', () => {
  const doctor = realDoctor({ drift: { count: 2, checked: 67, files: [{ path: '~\\.kiro\\steering\\cairn.md', status: 'changed' }, { path: '~\\.kiro\\settings\\mcp.json', status: 'missing' }] } });
  const m = setupModel({ packs: { enabled: [], personal: false, available: [] }, harnesses: [], budget: null, drift: { checked: 67, drifted: [] }, pending: { changed: [], skipped: [] }, doctor, doctorStatus: 'warn' });
  assert.equal(m.tools.find((t) => t.id === 'kiro').state, 'changed');
  assert.equal(m.tools.find((t) => t.id === 'copilot').state, 'ready');
  assert.deepEqual(m.drift.files.map((f) => f.path), ['~/.kiro/steering/cairn.md', '~/.kiro/settings/mcp.json'], 'paths are shown with forward slashes');
  const files = m.checks.find((c) => c.id === 'files');
  assert.equal(files.status, 'warn');
  assert.equal(files.actionLabel, 'Repair…');
  assert.equal(m.budget.available, false, 'a missing budget is reported as not measured');
  assert.equal(healthChecks(realDoctor({ node: { version: '18.0.0', supported: false, message: 'Node 18 is too old' } }))[0].status, 'error');
});

test('setup previews: files grouped per tool, internal copies last, skips and backups listed', () => {
  assert.equal(toolOfPath('~\\.cairn\\rendered\\kiro\\x.md'), 'cairn');
  assert.equal(toolOfPath('~/.copilot/agents/coordinator.agent.md'), 'copilot');
  assert.equal(toolOfPath('C:/Users/a/AppData/Roaming/Code/User/mcp.json'), 'vscode');
  const groups = groupChanges([{ path: '~\\.cairn\\rendered\\install\\manifest.json', action: 'update' }, { path: '~\\.kiro\\steering\\cairn.md', action: 'create' }, { path: '~\\.copilot\\mcp-config.json', action: 'update', note: 'file was modified since install' }]);
  assert.deepEqual(groups.map((g) => g.id), ['copilot', 'kiro', 'cairn']);
  assert.equal(groups[2].internal, true);
  assert.equal(groups[0].items[0].edited, true);

  const install = mock('actions/install.json');
  const p = previewSetup('install', { action: 'install', preview: true, ...install.data.preview }, { notes: install.notes });
  assert.equal(p.groups[0].id, 'kiro');
  assert.equal(p.toolFiles + p.internalFiles, install.data.preview.result.changed.length);
  assert.ok(p.facts.some((f) => /cairn rollback/.test(f.text)), 'the preview says how to undo');
  assert.equal(p.command, 'cairn install --apply');
  assert.deepEqual(p.notes, [], 'the sample marker is not shown as a note');

  const empty = previewSetup('install', { result: { dryRun: true, changed: [], skipped: [{ path: '~\\.copilot\\agents\\x.agent.md', reason: 'unowned existing file' }] } });
  assert.equal(empty.empty, true);
  assert.match(empty.summary, /Nothing would change/);
  assert.deepEqual(empty.skipped, [{ path: '~/.copilot/agents/x.agent.md', reason: 'unowned existing file' }], 'skipped files are listed');

  const packs = setupModel(mock('install.json').data).packs;
  const core = packs.find((p2) => p2.name === 'core');
  assert.deepEqual([core.base, core.toggleable, core.enabled], [true, false, true], 'core is the base pack: always on, no switch');
  assert.ok(packs.filter((p2) => p2.kind === 'shipped' && p2.name !== 'core').every((p2) => p2.toggleable), 'every other shipped pack has a switch');
  const team = packs.find((p2) => p2.name === 'dev');
  const off = previewSetup('pack-disable', { plan: { pack: 'dev', enabled: false, packs: ['brain-skill', 'core'], install: { changed: [], skipped: [] } } }, { pack: team });
  assert.match(off.warning, /development agents/);
  assert.equal(off.command, 'cairn pack disable dev');
  assert.equal(off.empty, false, 'a pack toggle without file changes can still be applied');
  const sample = previewSetup('pack-disable', mock('actions/pack-disable.json').data.preview, { pack: team, mock: true, packsAfter: ['brain-skill'] });
  assert.deepEqual(sample.packsAfter, ['brain-skill'], 'sample mode uses the expected pack list');
  assert.match(sample.notes[0], /^Sample preview/);
});

test('setup results: toasts, doctor summary and the offline update check', () => {
  assert.equal(resultSetup('install', { result: { applied: true, changed: [], skipped: [], backup: null } }).title, 'Nothing to install');
  const done = resultSetup('install', mock('actions/install.json').data);
  assert.match(done.title, /^Installed: \d+ files written$/);
  assert.match(done.body, /cairn rollback/);
  assert.match(resultSetup('pack-enable', mock('actions/pack-enable.json').data).title, /^example-org turned on$/);
  assert.equal(doctorSummary(realDoctor()).tone, 'ok');
  const warn = doctorSummary(mock('actions/doctor.json').data.result);
  assert.equal(warn.tone, 'warn');
  assert.match(warn.body, /Your AI tools/);
  const available = updateModel({ status: 'done', result: mock('actions/update-check.json').data.result }, '0.7.0');
  assert.equal(available.title, 'Version 0.8.0 is available');
  assert.equal(available.how, 'cairn update --apply');
  assert.equal(available.changelog[0].lines.length, 3);
  assert.equal(available.canApply, true);
  const dirty = updateModel({ status: 'done', result: { ...mock('actions/update-check.json').data.result, clean: false } }, '0.7.0');
  assert.equal(dirty.title, 'Version 0.8.0 is available', 'a clone with local changes still sees the new version');
  assert.equal(dirty.canApply, false, 'but cannot apply it from the card');
  assert.match(dirty.body, /uncommitted changes: commit or stash them/);
  assert.equal(updateModel({ status: 'done', result: { current: '0.7.0', available: '0.7.0', update: false, offline: false } }).title, 'You have the latest version');
  const failed = updateModel({ status: 'error', error: new Error('Cairn clone has uncommitted changes.') }, '0.7.0');
  assert.equal(failed.tone, 'neutral', 'an offline or refused check is not an error wall');
  assert.equal(failed.current, '0.7.0');
  assert.equal(updateModel(undefined, '0.7.0').title, 'Not checked in this session');
});

test('setup sample mode: pack toggles update the mock install', () => {
  const env = mockAfterPack(mock('install.json'), 'example-org', true);
  assert.deepEqual(env.data.packs.enabled.sort(), ['brain-skill', 'core', 'dev', 'example-org']);
  assert.equal(setupModel(env.data).packs.find((p) => p.name === 'example-org').enabled, true);
});

test('setup model: a pack added from a repository shows its source, pin and the add, update and remove previews', () => {
  const packs = setupModel(mock('install.json').data).packs;
  const river = packs.find((p) => p.name === 'river-tools');
  assert.equal(river.kind, 'external');
  assert.equal(river.source, 'https://github.com/example/river-tools.git', 'shown without git+');
  assert.deepEqual([river.ref, river.commit, river.fromGit, river.toggleable], ['v0.1.0', '3f5c2a9e8b7d', true, true]);
  assert.deepEqual(packs.slice(-2).map((p) => p.name), ['river-tools', 'personal'], 'added packs come after Cairn’s own, before yours');
  const broken = setupModel({ ...mock('install.json').data, packs: { ...mock('install.json').data.packs, available: [{ name: 'old-pack', origin: 'external', source: 'home:packs/old-pack', skipped: true, problems: ['pack-pin-mismatch'], enabled: false }] } }).packs[0];
  assert.deepEqual([broken.source, broken.fromGit, broken.toggleable, broken.problems], ['a local folder', false, false, ['pack-pin-mismatch']], 'a pack Cairn cannot load has no switch');

  const add = packSourcePreview('pack-add', mock('actions/pack-add.json').data.preview);
  assert.match(add.summary, /River tools 0\.1\.0 meets the pack contract: 1 agent, 1 skill\./);
  assert.equal(add.pin.sha256.length, 64);
  assert.equal(add.pin.ref, 'v0.1.0');
  assert.match(add.command, /--ref v0\.1\.0$/);
  assert.ok(add.facts.some((f) => /added turned off/.test(f.text)));
  const org = packSourcePreview('pack-add', { plan: { ...mock('actions/pack-add.json').data.preview.plan, layer: 'org', findings: [{ severity: 'warn', message: 'no changelog' }] } });
  assert.ok(org.facts.some((f) => /organization pack/.test(f.text)));
  assert.deepEqual(org.warnings, ['no changelog']);
  const update = packSourcePreview('pack-update', mock('actions/pack-update.json').data.preview);
  assert.match(update.summary, /from 0\.1\.0 \(v0\.1\.0\) to 0\.2\.0 \(v0\.2\.0\)/);
  const remove = packSourcePreview('pack-remove', mock('actions/pack-remove.json').data.preview);
  assert.match(remove.summary, /^Removes river-tools 0\.1\.0/);
  assert.equal(remove.pin, null);

  assert.match(packSourceResult('pack-add', mock('actions/pack-add.json').data).body, /It is off: turn it on/);
  assert.match(packSourceResult('pack-update', mock('actions/pack-update.json').data).title, /river-tools updated to 0\.2\.0/);
  assert.equal(packSourceResult('pack-remove', mock('actions/pack-remove.json').data).title, 'river-tools removed');
});

test('setup model: an update can be applied from the hub only as a fast-forward, and says to restart after', () => {
  const r = mock('actions/update-check.json').data.result;
  const u = updateModel({ status: 'done', result: r });
  assert.equal(u.canApply, true);
  assert.equal(u.target, r.upstreamCommit);
  assert.equal(updateModel({ status: 'done', result: { ...r, ahead: 2 } }).canApply, false, 'never with local commits');
  assert.match(updateModel({ status: 'done', result: { ...r, ahead: 2 } }).body, /push or move them/);
  assert.equal(updateModel({ status: 'done', result: { ...r, upstreamCommit: undefined } }).canApply, false);
  const done = updateModel({ status: 'done', result: mock('actions/update-apply.json').data.result });
  assert.match(done.title, /restart Cairn/);
  assert.equal(done.canApply, false);
  const preview = previewModel('update-apply', mock('actions/update-apply.json').data.preview);
  assert.match(preview.summary, /^Fast-forwards your Cairn clone from 0\.7\.0 to origin\/main \(0\.8\.0\): 6 new commits/);
  assert.ok(preview.changes[0].lines.some((l) => /Hub: add, update and remove a pack/.test(l.text)), 'the incoming commits are the change shown');
  assert.match(preview.followUp.note, /restart Cairn/);
  assert.match(previewModel('update-apply', { plan: { blocked: 'already up to date' } }).blocked, /already up to date/);
});

test('packUpdateView: what the last update check found, for a pack row', () => {
  assert.equal(packUpdateView(null), null);
  assert.deepEqual(packUpdateView({ available: true, latestRef: 'v0.2.0', latestCommit: 'b'.repeat(40), track: 'version-tag', checkedAt: 'x' }),
    { available: true, label: 'v0.2.0', major: false, error: null, checkedAt: 'x', latestRef: 'v0.2.0' });
  assert.equal(packUpdateView({ available: true, latestRef: 'main', latestCommit: 'c'.repeat(40), track: 'branch' }).label, `commit ${'c'.repeat(12)}`);
  assert.equal(packUpdateView({ available: false, error: 'Git could not sign in' }).error, 'Git could not sign in');
  const m = setupModel(mock('install.json').data);
  const river = m.packs.find((p) => p.name === 'river-tools');
  assert.deepEqual([river.update.available, river.update.label], [true, 'v0.2.0']);
});

test('Setup sections: a sticky nav with one entry per section, Get started only while the steps show', async () => {
  const { setupSections, setupSection } = await import('../hub/ui/lib/model-setup.mjs');
  const m = setupModel(mock('install.json').data, { version: '0.7.0' });
  const plain = setupSections(m, {});
  assert.deepEqual(plain.map((s) => s.id), ['tools', 'brain', 'packs', 'health', 'updates']);
  assert.equal(setupSection(null, plain), 'tools');
  assert.equal(setupSection('brain', plain), 'brain');
  assert.equal(setupSection('nope', plain), 'tools');
  const first = setupModel(mock('firstrun/install.json').data);
  const j = onboarding(onboardingFacts({ install: first }), {});
  const withStart = setupSections(first, { journey: j, showJourney: true });
  assert.equal(withStart[0].id, 'start');
  assert.equal(withStart[0].meta, `${j.doneCount} of ${j.total} done`); // S2: "1 of 6" read as the step you are on
  assert.ok(plain.filter((s) => s.kind === 'needs').length <= 1, 'S1: only the blocking section carries the blaze');
  assert.equal(setupSection(null, withStart), 'start');
});

test('Setup tools: only detected tools get a row, never "Installed" for a tool not found, no tool hierarchy word', () => {
  const d = structuredClone(mock('install.json').data);
  d.doctor.tools = d.doctor.tools.map((t) => (t.id === 'kiro' ? { ...t, detected: false, present: false, configured: true } : t));
  const m = setupModel(d);
  assert.ok(m.shownTools.every((t) => t.detected === true));
  assert.ok(!m.shownTools.some((t) => t.id === 'kiro'));
  assert.ok(m.absentTools.some((t) => t.id === 'kiro' && t.leftover), 'Kiro files left behind are reported, not shown as ready');
  assert.ok(m.absentTools.some((t) => t.id === 'claude-code'), 'a tool the report does not list is folded away, not "Not checked" in the list');
  assert.ok(m.tools.filter((t) => t.state === 'ready').every((t) => t.detected === true));
});

test('Setup health on a fresh laptop: no "All 0 files match" beside "N files would change"', () => {
  const d = structuredClone(mock('firstrun/install.json').data);
  d.doctor.installedBlocks = {};
  d.doctor.drift = { count: 0, files: [], checked: 0 };
  d.pending = { changed: [{ path: '~/.copilot/agents/coordinator.agent.md', action: 'create' }], skipped: [] };
  const m = setupModel(d);
  const files = m.checks.find((c) => c.id === 'files');
  assert.equal(files.status, 'info');
  assert.match(files.detail, /Nothing installed yet/);
  assert.ok(!m.checks.some((c) => c.id === 'pending'), 'no "would change" row while nothing is installed');
});

test('Onboarding: "Check this laptop" is not ticked when no AI tool is found, and the steps say so', () => {
  const d = structuredClone(mock('firstrun/install.json').data);
  d.doctor.tools = d.doctor.tools.map((t) => ({ ...t, detected: false, present: false }));
  const m = setupModel(d);
  const j = onboarding(onboardingFacts({ install: m }), {});
  assert.equal(j.noTool, true);
  assert.equal(j.steps[0].status, 'todo');
  assert.match(j.steps[0].body, /No AI tool found/);
  assert.match(m.headline.text, /no AI tool/);
  // From the overview alone (Home): the same rule when overview.tools says nothing is present.
  const home = onboarding(onboardingFacts({ overview: { health: { doctor: 'warn' }, tools: { present: [] } } }), {});
  assert.equal(home.steps[0].status, 'todo');
  const found = onboarding(onboardingFacts({ overview: { health: { doctor: 'warn' }, tools: { present: ['claude-code'] } } }), {});
  assert.equal(found.steps[0].status, 'done');
  assert.match(found.steps[0].body, /Claude Code/);
});
