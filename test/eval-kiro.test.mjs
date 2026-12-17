// Kiro CLI in an isolated experiment profile (core/eval/kiro.mjs, the `kiro` entry of core/eval/profile.mjs).
// The Kiro CLI is never started: sessions use the scripted fake agent (test/fixtures/eval/fake-agent.mjs), which
// writes sessions/cli/<id>.json into $KIRO_HOME like `kiro-cli acp`. Fake homes only: the real home is never read.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { absolutizeResources, kiroEvalAdapter, kiroEvidence, kiroSessionCredits } from '../core/eval/kiro.mjs';
import { isolatedProfiles, isolationEnv, isolationFor, profileInfo, profilePaths, REFUSED, TOOLS } from '../core/eval/profile.mjs';
import { runExperiment } from '../core/eval/run.mjs';
import { collectKiro } from '../core/usage/kiro.mjs';
import { WorkspaceManager } from '../core/workspace/manager.mjs';
import { hashProfileDir } from '../core/eval/manifest.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const SUITE = join(ROOT, 'evals', 'examples');
const FAKE = join(ROOT, 'test', 'fixtures', 'eval', 'fake-agent.mjs');
const BRAIN = join(ROOT, 'test', 'fixtures', 'eval-vault');

function box(t) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'cairn-evalkiro-')));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const home = join(root, 'cairn-home');
  mkdirSync(home, { recursive: true });
  const write = (name, text) => { const path = join(root, name); mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, text); return path; };
  return { root, home, write, log: join(root, 'agent.log') };
}

const turn = (value, stamp = '2026-12-01T10:00:00Z') => ({ end_timestamp: stamp, input_token_count: 10, output_token_count: 5, ...(value === undefined ? {} : { metering_usage: value }) });
const sessionJson = (turns) => `${JSON.stringify({ session_id: 'abc', session_state: { id: 'abc', conversation_metadata: { user_turn_metadatas: turns } } })}\n`;

// ---- isolation ----

test('kiro: Kiro CLI is isolated now, with the variable and the three folders it needs moved inside the profile', (t) => {
  const b = box(t);
  assert.equal(REFUSED.kiro, undefined);
  const spec = isolationFor('kiro');
  assert.equal(spec, TOOLS.kiro);
  assert.equal(spec.folderVar, 'KIRO_HOME');
  const paths = profilePaths({ home: b.home, toolId: 'kiro' });
  const env = isolationEnv({ spec, paths });
  assert.equal(env.KIRO_HOME, join(paths.root, '.kiro'));
  assert.equal(env.USERPROFILE, paths.root);
  assert.equal(env.HOME, paths.root);
  assert.equal(env.LOCALAPPDATA, join(paths.root, 'AppData', 'Local'));
  assert.equal(env.APPDATA, join(paths.root, 'AppData', 'Roaming'));
  for (const [name, value] of Object.entries(env)) assert.ok(String(value).startsWith(paths.base), `${name}=${value} is inside the profile`);
  assert.deepEqual(spec.scrub, ['KIRO_API_KEY']);
  assert.equal(spec.entryAgent, 'cairn-coordinator');
  // the other tools are not given Windows folders they never needed
  assert.equal(isolationEnv({ spec: TOOLS.copilot, paths: profilePaths({ home: b.home, toolId: 'copilot' }) }).LOCALAPPDATA, undefined);
});

test('kiro: the sign-in step moves every folder, creates the empty ones, and the verified and unverified lists are printed', (t) => {
  const b = box(t);
  const info = profileInfo({ home: b.home, toolId: 'kiro', platform: 'win32' });
  assert.match(info.signIn.windows, /^New-Item -ItemType Directory -Force '.*AppData.Local', '.*AppData.Roaming' \| Out-Null; \$env:HOME = '.*'; \$env:USERPROFILE = '.*'; \$env:KIRO_HOME = '.*'; \$env:LOCALAPPDATA = '.*'; \$env:APPDATA = '.*'; kiro-cli login$/);
  assert.match(info.signIn.posix, /^HOME='.*' KIRO_HOME='.*' LOCALAPPDATA='.*' APPDATA='.*' kiro-cli login$/);
  assert.equal(info.signedInCheck, 'kiro-cli whoami');
  assert.match(info.notes.join('\n'), /separate terminal window/);
  assert.match(info.notes.join('\n'), /--pass-env KIRO_API_KEY/);
  const text = info.unverified.join('\n');
  for (const topic of ['folderVariable', 'signIn', 'resources', 'sessionsLand', 'entryAgent', 'cost', 'launching']) assert.match(text, new RegExp(`^${topic}: `, 'm'));
  assert.match(text, /^cost: unverified:/m);
  assert.match(info.replay, /counted by `cairn eval replay` but not read/);
  assert.equal(existsSync(join(b.home, 'evals')), false, 'printing the step creates nothing');
});

// ---- the resources of the agents ----

test('absolutizeResources: ~/.kiro file and skill resources point at the isolated folder, anything else is left alone', (t) => {
  const b = box(t);
  const toolDir = join(b.root, 'build', '.kiro');
  const live = join(b.root, 'profile', 'home', '.kiro');
  const agent = {
    name: 'cairn-coordinator',
    resources: ['file://~/.kiro/steering/cairn.md', 'skill://~/.kiro/skills/*/SKILL.md', 'file://README.md', 'file:///etc/hosts', 'skill://~/other/*/SKILL.md', 'file://~/.kiro-extra/x.md', 'FILE://~/.kiro/y.md', { type: 'knowledgeBase', source: 'file://~/.kiro/kb' }],
    prompt: 'file://~/.kiro/steering/cairn.md is a mention, not a resource',
  };
  b.write('build/.kiro/agents/cairn-coordinator.json', JSON.stringify(agent));
  b.write('build/.kiro/agents/no-resources.json', JSON.stringify({ name: 'plain' }));
  b.write('build/.kiro/agents/notes.md', 'file://~/.kiro/steering/cairn.md');
  const plainBefore = readFileSync(join(toolDir, 'agents', 'no-resources.json'), 'utf8');
  assert.equal(absolutizeResources({ toolDir, liveDir: live }), 2);
  const after = JSON.parse(readFileSync(join(toolDir, 'agents', 'cairn-coordinator.json'), 'utf8'));
  const base = live.replace(/\\/g, '/');
  assert.deepEqual(after.resources, [`file://${base}/steering/cairn.md`, `skill://${base}/skills/*/SKILL.md`, 'file://README.md', 'file:///etc/hosts', 'skill://~/other/*/SKILL.md', 'file://~/.kiro-extra/x.md', 'FILE://~/.kiro/y.md', agent.resources[7]]);
  assert.equal(after.prompt, agent.prompt, 'only resources are rewritten');
  assert.equal(readFileSync(join(toolDir, 'agents', 'no-resources.json'), 'utf8'), plainBefore, 'an agent without such resources is not rewritten');
  assert.equal(readFileSync(join(toolDir, 'agents', 'notes.md'), 'utf8'), 'file://~/.kiro/steering/cairn.md', 'only .json agents');
  assert.equal(absolutizeResources({ toolDir, liveDir: live }), 0, 'running it again changes nothing');
  assert.equal(absolutizeResources({ toolDir: join(b.root, 'nowhere'), liveDir: live }), 0);
});

test('kiro: a built cairn profile names no ~/.kiro resource, and the Cairn crew skills folder is never rendered', async (t) => {
  const b = box(t);
  // A real-looking Kiro Crew folder that the render must not reach, even when KIROCREW_HOME names it.
  const crew = join(b.root, 'REAL-CREW');
  mkdirSync(join(crew, 'skills'), { recursive: true });
  writeFileSync(join(crew, 'skills', 'mine.md'), 'mine');
  const before = hashProfileDir(crew);
  const saved = process.env.KIROCREW_HOME;
  process.env.KIROCREW_HOME = crew;
  t.after(() => { if (saved === undefined) delete process.env.KIROCREW_HOME; else process.env.KIROCREW_HOME = saved; });
  const provider = isolatedProfiles({ home: b.home, brainFixture: BRAIN });
  const profile = await provider.prepare({ tool: { id: 'kiro', version: '2.37.1' }, arm: 'cairn', candidate: null, runDir: join(b.root, 'run') });
  assert.deepEqual(hashProfileDir(crew), before, 'the crew folder is untouched');
  assert.equal(profile.manifest.list.some((path) => /^crew[\\/]|(^|\/)crew\//.test(path)), false, 'no crew path in the profile');
  profile.activate();
  const live = profile.dir;
  const agents = readdirSync(join(live, 'agents')).filter((name) => name.endsWith('.json'));
  assert.ok(agents.includes('cairn-coordinator.json'));
  let resources = 0;
  for (const name of agents) {
    const agent = JSON.parse(readFileSync(join(live, 'agents', name), 'utf8'));
    for (const resource of agent.resources ?? []) {
      if (typeof resource !== 'string') continue;
      resources += 1;
      assert.doesNotMatch(resource, /~\/\.kiro\//, `${name}: ${resource}`);
    }
  }
  assert.ok(resources > 0);
  const coordinator = JSON.parse(readFileSync(join(live, 'agents', 'cairn-coordinator.json'), 'utf8'));
  assert.ok(coordinator.resources.some((resource) => resource.startsWith(`file://${live.replace(/\\/g, '/')}/steering/`)), 'the steering file is read from the isolated folder');
  assert.equal(profile.verify().ok, true);
  profile.cleanup();
  assert.deepEqual(hashProfileDir(crew), before);
  assert.deepEqual(kiroEvalAdapter.id, 'kiro');
});

test('kiro: Kiro\'s own agent_config.json.example in agents/ is its state, not a definition', async (t) => {
  const b = box(t);
  const provider = isolatedProfiles({ home: b.home, brainFixture: BRAIN });
  const profile = await provider.prepare({ tool: { id: 'kiro' }, arm: 'cairn', candidate: null, runDir: join(b.root, 'run') });
  profile.activate();
  writeFileSync(join(profile.dir, 'agents', 'agent_config.json.example'), '{}');
  assert.equal(profile.verify().ok, true);
  writeFileSync(join(profile.dir, 'agents', 'extra.json'), '{}');
  assert.deepEqual(profile.verify().changed, ['agents/extra.json']);
  profile.cleanup();
});

// ---- the session, afterwards ----

test('kiroEvidence: the session file of the ACP session id in the isolated profile, nothing else', (t) => {
  const b = box(t);
  const toolDir = join(b.root, '.kiro');
  b.write('.kiro/sessions/cli/3f2a-77.json', sessionJson([turn([{ value: 1 }])]));
  b.write('outside.json', '{}');
  assert.deepEqual(kiroEvidence(toolDir, { toolSessionId: '3f2a-77' }), { confirmed: true, detail: 'the session is in the isolated profile (sessions/cli)' });
  const missing = kiroEvidence(toolDir, { toolSessionId: 'other-1' });
  assert.equal(missing.confirmed, false);
  assert.match(missing.detail, /no sessions\/cli\/other-1\.json in the isolated profile/);
  for (const id of [null, undefined, '', '../outside', '..\\outside', 'a/b', 'a b', '.hidden', 42, 'x'.repeat(200)]) {
    assert.equal(kiroEvidence(toolDir, { toolSessionId: id }).confirmed, false, `${String(id).slice(0, 20)} is not an id`);
    assert.equal(kiroSessionCredits(toolDir, { toolSessionId: id }), null);
  }
});

test('kiroSessionCredits: the sum of metering_usage of the turns, the same numbers the usage ledger reads, null when absent', (t) => {
  const b = box(t);
  const toolDir = join(b.root, '.kiro');
  b.write('.kiro/sessions/cli/two.json', sessionJson([turn([{ value: 0.5, unit: 'credit' }, { value: 0.25 }]), turn([{ value: 1 }], '2026-12-01T10:05:00Z')]));
  const credits = kiroSessionCredits(toolDir, { toolSessionId: 'two' });
  assert.deepEqual(credits, { value: 1.75, source: 'tool-session-file' });
  const rows = collectKiro({ root: join(toolDir, 'sessions'), since: new Date('2026-01-01T00:00:00Z') });
  assert.equal(rows.reduce((sum, row) => sum + row.cost_native, 0), credits.value, 'the same total as the ledger reader');
  assert.deepEqual([...new Set(rows.map((row) => row.unit))], ['credit']);
  // other spellings the ledger reader accepts
  b.write('.kiro/sessions/cli/camel.json', JSON.stringify({ session_state: { conversation_metadata: { user_turn_metadatas: [{ meteringUsage: [{ amount: '0.125' }] }] } } }));
  assert.equal(kiroSessionCredits(toolDir, { toolSessionId: 'camel' }).value, 0.125);
  // never invented: no file, no metering, no turns, damaged file
  assert.equal(kiroSessionCredits(toolDir, { toolSessionId: 'none' }), null);
  b.write('.kiro/sessions/cli/nometer.json', sessionJson([turn(undefined)]));
  assert.equal(kiroSessionCredits(toolDir, { toolSessionId: 'nometer' }), null, 'no metering is unreported, not 0');
  b.write('.kiro/sessions/cli/noturns.json', JSON.stringify({ session_state: {} }));
  assert.equal(kiroSessionCredits(toolDir, { toolSessionId: 'noturns' }), null);
  b.write('.kiro/sessions/cli/broken.json', '{ not json');
  assert.equal(kiroSessionCredits(toolDir, { toolSessionId: 'broken' }), null);
  b.write('.kiro/sessions/cli/zero.json', sessionJson([turn([{ value: 0 }])]));
  assert.deepEqual(kiroSessionCredits(toolDir, { toolSessionId: 'zero' }), { value: 0, source: 'tool-session-file' }, 'a metered zero is a zero');
});

// ---- a whole run on a Kiro profile, with the fake agent ----

function runSeams(b, extraEnv = {}, agent = { turns: [[{ say: 'ok' }]] }) {
  const out = [];
  const errors = [];
  const row = { id: 'kiro', name: 'Fake Kiro', protocol: 'acp', found: true, version: '2.37.1', unit: 'credits', supports: { cost: false }, install: '' };
  return {
    out, errors,
    seams: {
      env: { ...process.env, FAKE_AGENT: JSON.stringify(agent), FAKE_AGENT_LOG: b.log, KIRO_API_KEY: 'owner-key', CAIRN_BRAIN: join(b.root, 'REAL-BRAIN'), ...extraEnv },
      write: (text) => out.push(text), writeErr: (text) => errors.push(text), tools: async () => [row],
      makeManager: (input) => new WorkspaceManager({ ...input, userHome: join(b.root, 'user'), resolve: () => ({ ok: true, file: process.execPath, prefix: [FAKE, '--cairn-fake'], path: FAKE, via: 'exe' }), titleOf: () => null, titleDelays: [] }),
    },
  };
}
const options = (b, more = {}) => ({ suite: SUITE, tool: 'kiro', arms: 'baseline,cairn', reps: '1', home: b.home, seed: '5', yes: true, 'max-sessions': '4', task: 'explain-only', ...more });

test('run on kiro: the credits come from the session file after each session, in the tool\'s own unit', async (t) => {
  const b = box(t);
  const { seams, out, errors } = runSeams(b, { FAKE_KIRO_CREDITS: '0.75' });
  const profiles = isolatedProfiles({ home: b.home, brainFixture: BRAIN });
  const { code, result } = await runExperiment(options(b), { ...seams, profiles });
  assert.equal(code, 0, out.join('') + errors.join(''));
  assert.equal(result.sessions.length, 2);
  for (const session of result.sessions) {
    assert.deepEqual(session.cost, { unit: 'credits', value: 0.75, source: 'tool-session-file' });
    assert.equal(session.profile.isolationEvidence.confirmed, true);
  }
  assert.deepEqual(result.summary.byArm.cairn.costs, { credits: { sessions: 1, reported: 1, total: 0.75, mean: 0.75 } });
  assert.match(out.join(''), /0\.7500 credits\)/);
  assert.equal(result.arms[1].profile.entryAgent, 'cairn-coordinator');
  assert.match(result.arms[1].profile.isolation.replay, /not read/);
  assert.match(result.arms[1].profile.isolation.unverified.join('\n'), /^cost: unverified/m);
  const landed = join(b.home, 'evals', 'profiles', 'kiro', 'home', '.kiro', 'sessions', 'cli', 'fake-session-0001.json');
  assert.ok(existsSync(landed), 'the session is in the isolated profile');
  assert.equal(existsSync(join(b.root, 'user', '.kiro')), false, 'the (fake) real home was not used');
  const starts = readFileSync(b.log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter((line) => line.event === 'start');
  const profileRoot = join(b.home, 'evals', 'profiles', 'kiro', 'home');
  for (const line of starts) { assert.equal(line.home, profileRoot); assert.equal(line.userProfile, profileRoot); }
});

test('run on kiro: no metering in the session file means the cost is unreported, never 0', async (t) => {
  const b = box(t);
  const { seams, out, errors } = runSeams(b);
  const { code, result } = await runExperiment(options(b), { ...seams, profiles: isolatedProfiles({ home: b.home, brainFixture: BRAIN }) });
  assert.equal(code, 0, out.join('') + errors.join(''));
  for (const session of result.sessions) assert.deepEqual(session.cost, { unit: 'credits', value: null, source: 'unreported' });
  assert.match(out.join(''), /cost unreported \(credits\)/);
});

test('run on kiro: a session that left no file in the isolated profile stops the run', async (t) => {
  const b = box(t);
  const { seams, out, errors } = runSeams(b, { FAKE_NO_SESSION_STATE: '1' });
  const { code, result } = await runExperiment(options(b), { ...seams, profiles: isolatedProfiles({ home: b.home, brainFixture: BRAIN }) });
  assert.equal(code, 2, out.join('') + errors.join(''));
  assert.match(result.aborts[0].reason, /isolation-unconfirmed: no sessions\/cli\/fake-session-0001\.json/);
  assert.equal(result.sessions.length, 1);
});

test('run on kiro: the owner\'s KIRO_API_KEY is removed from the session, and --pass-env lets it through', async (t) => {
  const b = box(t);
  const seen = [];
  const { seams } = runSeams(b);
  const spy = (input) => { const manager = seams.makeManager(input); seen.push(input.env?.KIRO_API_KEY ?? null); return manager; };
  await runExperiment(options(b, { arms: 'baseline,cairn' }), { ...seams, makeManager: spy, profiles: isolatedProfiles({ home: b.home, brainFixture: BRAIN }) });
  assert.deepEqual(seen, [null, null]);
  const kept = [];
  const again = runSeams(b);
  await runExperiment(options(b), { ...again.seams, makeManager: (input) => { kept.push(input.env?.KIRO_API_KEY ?? null); return again.seams.makeManager(input); }, profiles: isolatedProfiles({ home: b.home, brainFixture: BRAIN, passEnv: ['KIRO_API_KEY'] }) });
  assert.deepEqual(kept, ['owner-key', 'owner-key']);
});
