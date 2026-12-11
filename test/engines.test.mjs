import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runDoctor } from '../cli/commands/doctor.mjs';
import { main } from '../cli/bin/cairn.mjs';
import { doctorReport } from '../core/doctor.mjs';
import {
  ENGINES, ENGINE_IDS, PLATFORMS, checkEngines, detectEngine, engineFor, engineStatus, installFix, installGuidance,
  packEngineRequirements, parseEngineRequirements, parseEngineVersion,
} from '../core/engines/index.mjs';
import { resolvePackSet, usePacksRoot } from '../core/packs.mjs';
import { checkPackManifest } from '../core/spec/manifest.mjs';
import { isValidRange, satisfies } from '../core/spec/semver.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

function scratch(t, prefix = 'cairn-engines-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// A `run` seam: answers by command line, records every call. No real process is ever started.
function fakeRun(answers) {
  const calls = [];
  const run = (command, args, options) => {
    calls.push({ command, args, options });
    const answer = answers[[command, ...args].join(' ')] ?? answers[command];
    if (answer === undefined) return { status: null, stdout: '', stderr: '', error: 'ENOENT' };
    if (answer instanceof Error) throw answer;
    return typeof answer === 'string' ? { status: 0, stdout: answer, stderr: '' } : answer;
  };
  return { run, calls };
}
const noFiles = () => [];

test('registry: every engine has detection, install guidance for Windows, macOS and Linux, and an https docs URL', () => {
  assert.deepEqual(ENGINE_IDS, ['node', 'slidev', 'python-pptx', 'pandoc', 'playwright', 'marp', 'libreoffice']);
  for (const engine of ENGINES) {
    assert.match(engine.id, /^[a-z0-9]+(-[a-z0-9]+)*$/);
    assert.ok(engine.title && engine.purpose, engine.id);
    assert.match(engine.docs, /^https:\/\/[a-z0-9.-]+\//, engine.id);
    assert.ok(engine.minimum === null || isValidRange(`>=${engine.minimum}`), engine.id);
    assert.ok(engine.detect.current || typeof engine.detect.probes === 'function', engine.id);
    for (const platform of PLATFORMS) {
      const guidance = installGuidance(engine.id, platform);
      assert.ok(guidance.steps.length > 0, `${engine.id} ${platform}`);
      assert.ok(guidance.steps.every((step) => typeof step.label === 'string' && (step.command === undefined || typeof step.command === 'string')), `${engine.id} ${platform}`);
      assert.equal(guidance.docs, engine.docs);
      assert.match(installFix(engine.id, platform), /Docs: https:\/\//);
      // Detection commands are constants: no shell metacharacter reaches a shell on Windows.
      for (const probe of engine.detect.probes?.({ platform, env: {} }) ?? []) {
        if (probe.shim) assert.ok([probe.command, ...probe.args].every((part) => /^[@A-Za-z0-9/._-]+$/.test(part)), `${engine.id} ${probe.command}`);
      }
    }
  }
  // The owner works on Windows: the first step there is a copy-pasteable command wherever one exists.
  assert.equal(installGuidance('pandoc', 'win32').steps[0].command, 'winget install --source winget --exact --id JohnMacFarlane.Pandoc');
  assert.equal(installGuidance('slidev', 'win32').steps[0].command, 'npm i -g @slidev/cli');
  assert.equal(installGuidance('python-pptx', 'win32').steps.at(-1).command, 'pip install python-pptx');
  assert.equal(installGuidance('marp', 'darwin').steps[0].command, 'brew install marp-cli');
  assert.equal(installGuidance('playwright', 'linux').steps[0].command, 'npx playwright install --with-deps chromium');
  assert.deepEqual(installGuidance('pandoc', 'freebsd').steps, installGuidance('pandoc', 'linux').steps);
  assert.equal(installGuidance('nope'), null);
  assert.equal(engineFor('nope'), null);
});

test('requires.engines: ranges, the detailed form and x- ids parse; anything else is a problem', () => {
  const parsed = parseEngineRequirements({ slidev: '>=52', 'python-pptx': '*', pandoc: { range: '>=3', optional: true }, marp: { optional: true }, 'x-keynote': '*' });
  assert.deepEqual(parsed.problems, []);
  assert.deepEqual(parsed.engines, {
    slidev: { range: '>=52', optional: false },
    'python-pptx': { range: '*', optional: false },
    pandoc: { range: '>=3', optional: true },
    marp: { range: '*', optional: true },
    'x-keynote': { range: '*', optional: false },
  });
  assert.deepEqual(parseEngineRequirements(undefined), { engines: {}, problems: [] });
  for (const bad of [['slidev'], 'slidev', { powerpoint: '*' }, { slidev: 'latest' }, { slidev: 52 }, { slidev: { range: '>=52', install: 'npm i' } },
    { slidev: { optional: 'yes' } }, { slidev: { range: 'newest' } }, { 'x-': '*' }, { 'X-Keynote': '*' }]) {
    const result = parseEngineRequirements(bad);
    assert.equal(result.problems.length, 1, JSON.stringify(bad));
    assert.deepEqual(result.engines, {}, JSON.stringify(bad));
  }
});

test('manifest: requires.engines is validated strictly, next to requires.packs', () => {
  const manifest = (requires) => ({ schema: 'cairn.pack/2', name: 'deck-tools', version: '1.0.0', requires });
  const good = checkPackManifest({ manifest: manifest({ packs: { core: '>=0.1' }, engines: { slidev: '>=52', pandoc: { range: '>=3', optional: true } }, 'x-note': 1 }), origin: 'repo' });
  assert.deepEqual(good.findings.filter(({ severity }) => severity !== 'info'), []);
  assert.deepEqual(good.requires, { core: '>=0.1' });
  assert.deepEqual(good.engines, { slidev: { range: '>=52', optional: false }, pandoc: { range: '>=3', optional: true } });
  assert.equal(good.skip, false);
  assert.deepEqual(checkPackManifest({ manifest: manifest(undefined), origin: 'repo' }).engines, {});

  for (const engines of [{ powerpoint: '*' }, { slidev: 'latest' }, ['slidev'], { slidev: { range: '>=52', extra: true } }]) {
    const bad = checkPackManifest({ manifest: manifest({ engines }), origin: 'repo' });
    assert.deepEqual(bad.findings.filter(({ severity }) => severity === 'error').map(({ rule }) => rule), ['requires-shape'], JSON.stringify(engines));
    assert.equal(bad.skip, true);
  }
  // Other keys under requires are still refused.
  const other = checkPackManifest({ manifest: manifest({ tools: {} }), origin: 'repo' });
  assert.deepEqual(other.findings.filter(({ severity }) => severity === 'error').map(({ rule }) => rule), ['requires-shape']);
});

test('parseEngineVersion: versions as tools print them', () => {
  const pattern = engineFor('pandoc').detect.version;
  assert.equal(parseEngineVersion('pandoc 3.1.3\nFeatures: -server +lua', pattern), '3.1.3');
  assert.equal(parseEngineVersion('pandoc 3.6', pattern), '3.6.0');
  assert.equal(parseEngineVersion('LibreOffice 24.2.7.2 420(Build:2)', pattern), '24.2.7');
  assert.equal(parseEngineVersion('@marp-team/marp-cli v4.5.1 (w/ @marp-team/marp-core v4.4.0)', pattern), '4.5.1');
  assert.equal(parseEngineVersion('Version 1.57.0', pattern), '1.57.0');
  assert.equal(parseEngineVersion('command not found', pattern), null);
  assert.equal(parseEngineVersion(undefined, pattern), null);
});

test('detectEngine: found with its version, through the run seam only', () => {
  const { run, calls } = fakeRun({ 'pandoc --version': 'pandoc 3.1.3\nFeatures: -server +lua\n' });
  assert.deepEqual(detectEngine('pandoc', { run, list: noFiles, platform: 'linux', env: {} }),
    { id: 'pandoc', known: true, found: true, version: '3.1.3', via: 'pandoc --version', reason: null });
  assert.deepEqual(calls.map(({ command, args, options }) => [command, args, options.shell]), [['pandoc', ['--version'], false]]);
  assert.ok(calls[0].options.timeoutMs > 0 && calls[0].options.timeoutMs <= 10000, 'a short timeout');
});

test('detectEngine: a missing binary, a failing command, a timeout, garbage output and a throwing seam never throw', () => {
  const seams = { list: noFiles, platform: 'linux', env: {} };
  assert.deepEqual(detectEngine('pandoc', { ...fakeRun({}), ...seams }), { id: 'pandoc', known: true, found: false, version: null, via: null, reason: 'not-found' });
  assert.equal(detectEngine('pandoc', { ...fakeRun({ pandoc: { status: 127, stdout: '', stderr: 'pandoc: not found' } }), ...seams }).reason, 'not-found');
  assert.equal(detectEngine('pandoc', { ...fakeRun({ pandoc: { status: null, stdout: '', stderr: '', error: 'ETIMEDOUT', timedOut: true } }), ...seams }).reason, 'timeout');
  assert.equal(detectEngine('pandoc', { ...fakeRun({ pandoc: new Error('spawn exploded') }), ...seams }).found, false);
  assert.equal(detectEngine('pandoc', { run: () => 'nonsense', ...seams }).found, false);
  assert.equal(detectEngine('pandoc', { run: () => null, ...seams }).found, false);
  // The tool answered, but with nothing a version can be read from: found, version unknown.
  const garbage = detectEngine('pandoc', { ...fakeRun({ pandoc: { status: 0, stdout: '\u0000\u0001 ¯\\_(ツ)_/¯', stderr: 12 } }), ...seams });
  assert.deepEqual([garbage.found, garbage.version], [true, null]);
  assert.deepEqual(detectEngine('no-such-engine', { ...fakeRun({}), ...seams }), { id: 'no-such-engine', known: false, found: false, version: null, via: null, reason: 'unknown-engine' });
});

test('detectEngine: probes are tried in order, npm shims go through a shell on Windows only', () => {
  const answers = { 'npx --no-install @slidev/cli --version': '53.2.1\n' };
  const windows = fakeRun(answers);
  const found = detectEngine('slidev', { run: windows.run, list: noFiles, platform: 'win32', env: {} });
  assert.deepEqual([found.found, found.version, found.via], [true, '53.2.1', 'npx --no-install --version']);
  assert.deepEqual(windows.calls.map(({ command, options }) => [command, options.shell]), [['slidev', true], ['npx', true]]);
  const linux = fakeRun(answers);
  detectEngine('slidev', { run: linux.run, list: noFiles, platform: 'linux', env: {} });
  assert.deepEqual(linux.calls.map(({ options }) => options.shell), [false, false]);

  // python-pptx asks the interpreter of the platform, never through a shell (its argument has spaces).
  const python = fakeRun({ 'py -3 -c import pptx; print(pptx.__version__)': '1.0.2\n' });
  assert.equal(detectEngine('python-pptx', { run: python.run, list: noFiles, platform: 'win32', env: {} }).version, '1.0.2');
  assert.deepEqual(python.calls.map(({ command, options }) => [command, options.shell]), [['python', false], ['py', false]]);
  const unix = fakeRun({ python3: { status: 1, stdout: '', stderr: "ModuleNotFoundError: No module named 'pptx'" } });
  assert.equal(detectEngine('python-pptx', { run: unix.run, list: noFiles, platform: 'darwin', env: {} }).found, false);
  assert.deepEqual(unix.calls.map(({ command }) => command), ['python3', 'python']);
});

test('detectEngine: Node is the running Node; Playwright needs its downloaded Chromium; LibreOffice on Windows is its install folder', () => {
  const none = fakeRun({});
  assert.deepEqual(detectEngine('node', { run: none.run, nodeVersion: '22.22.1' }), { id: 'node', known: true, found: true, version: '22.22.1', via: 'the running Node.js', reason: null });
  assert.equal(none.calls.length, 0, 'no process is started for Node');

  const cli = { 'playwright --version': 'Version 1.57.0\n' };
  const listed = [];
  const list = (dir) => { listed.push(dir); return dir === '/home/me/.cache/ms-playwright' ? ['chromium-1200', 'ffmpeg-1011'] : []; };
  const ready = detectEngine('playwright', { ...fakeRun(cli), list, platform: 'linux', env: {}, home: '/home/me' });
  assert.deepEqual([ready.found, ready.version, ready.via], [true, '1.57.0', '/home/me/.cache/ms-playwright']);
  const noBrowser = detectEngine('playwright', { ...fakeRun(cli), list: noFiles, platform: 'linux', env: {}, home: '/home/me' });
  assert.deepEqual([noBrowser.found, noBrowser.reason, noBrowser.detail], [false, 'incomplete', 'the Chromium browser is not downloaded']);
  // The browser alone is enough (npm exec fetches the package on demand): found, version unknown.
  const browserOnly = detectEngine('playwright', { ...fakeRun({}), list: (dir) => (dir === 'D:\\pw' ? ['chromium_headless_shell-1200'] : []), platform: 'win32', env: { PLAYWRIGHT_BROWSERS_PATH: 'D:\\pw' } });
  assert.deepEqual([browserOnly.found, browserOnly.version], [true, null]);
  detectEngine('playwright', { ...fakeRun({}), list, platform: 'win32', env: { LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' } });
  detectEngine('playwright', { ...fakeRun({}), list, platform: 'darwin', env: {}, home: '/Users/me' });
  assert.ok(listed.includes('C:\\Users\\me\\AppData\\Local\\ms-playwright'));
  assert.ok(listed.includes('/Users/me/Library/Caches/ms-playwright'));

  const office = fakeRun({});
  const windows = detectEngine('libreoffice', { run: office.run, list: (dir) => (dir === 'C:\\Program Files\\LibreOffice\\program' ? ['soffice.exe'] : []), platform: 'win32', env: { ProgramFiles: 'C:\\Program Files' } });
  assert.deepEqual([windows.found, windows.version, office.calls.length], [true, null, 0]);
  assert.equal(detectEngine('libreoffice', { ...fakeRun({ 'soffice --version': 'LibreOffice 24.2.7.2 420(Build:2)' }), list: noFiles, platform: 'linux', env: {} }).version, '24.2.7');
  assert.equal(detectEngine('libreoffice', { ...fakeRun({}), list: () => { throw new Error('EACCES'); }, platform: 'win32', env: { ProgramFiles: 'C:\\Program Files' } }).found, false);
});

test('engineStatus: ok, missing, too old, optional missing, version unknown, unchecked', () => {
  const found = (version) => ({ known: true, found: true, version });
  const absent = { known: true, found: false, version: null };
  assert.equal(engineStatus({ range: '>=52', optional: false }, found('53.2.1')), 'ok');
  assert.equal(engineStatus({ range: '*', optional: false }, found(null)), 'ok');
  assert.equal(engineStatus({ range: '>=52', optional: false }, found('51.9.0')), 'too-old');
  assert.equal(engineStatus({ range: '>=52', optional: false }, found(null)), 'version-unknown');
  assert.equal(engineStatus({ range: '>=52', optional: false }, absent), 'missing');
  assert.equal(engineStatus({ range: '>=52', optional: true }, absent), 'optional-missing');
  assert.equal(engineStatus({ range: '*', optional: false }, { known: false, found: false, version: null }), 'unchecked');
});

const detections = (map) => (id) => ({ id, known: Boolean(engineFor(id)), found: false, version: null, via: null, reason: engineFor(id) ? 'not-found' : 'unknown-engine', ...map[id] });

test('checkEngines: nothing is detected without a requirement; each requirement gets a status, a finding and a fix', () => {
  let detected = 0;
  const idle = checkEngines({ requirements: [], detect: () => { detected += 1; return {}; } });
  assert.deepEqual(idle, { checked: false, platform: process.platform, engines: [], findings: [] });
  assert.equal(detected, 0);

  const requirements = [
    { pack: 'deck-a', id: 'slidev', range: '>=52', optional: false },
    { pack: 'deck-b', id: 'slidev', range: '>=54', optional: false },
    { pack: 'deck-a', id: 'python-pptx', range: '*', optional: false },
    { pack: 'deck-a', id: 'pandoc', range: '>=3', optional: true },
    { pack: 'deck-a', id: 'marp', range: '>=4', optional: false },
    { pack: 'deck-a', id: 'playwright', range: '*', optional: false },
    { pack: 'deck-b', id: 'x-keynote', range: '*', optional: false },
  ];
  const seen = [];
  const report = checkEngines({
    requirements,
    platform: 'win32',
    detect: (id) => {
      seen.push(id);
      return detections({
        slidev: { found: true, version: '53.2.1', via: 'slidev --version', reason: null },
        marp: { found: true, version: null, via: 'marp --version', reason: null },
        playwright: { reason: 'incomplete', detail: 'the Chromium browser is not downloaded' },
      })(id);
    },
  });
  assert.equal(report.checked, true);
  assert.deepEqual(seen, ['slidev', 'python-pptx', 'pandoc', 'marp', 'playwright'], 'each known engine is detected once; a custom one never');
  assert.deepEqual(report.engines.map(({ id, status, version }) => [id, status, version]), [
    ['slidev', 'too-old', '53.2.1'], ['python-pptx', 'missing', null], ['pandoc', 'optional-missing', null],
    ['marp', 'version-unknown', null], ['playwright', 'missing', null], ['x-keynote', 'unchecked', null],
  ]);
  assert.deepEqual(report.engines[0].requiredBy, [{ pack: 'deck-a', range: '>=52', optional: false, status: 'ok' }, { pack: 'deck-b', range: '>=54', optional: false, status: 'too-old' }]);
  assert.deepEqual(report.findings.map(({ rule, severity, pack, engine }) => [rule, severity, pack, engine]), [
    ['engine-version', 'warn', 'deck-b', 'slidev'],
    ['engine-missing', 'warn', 'deck-a', 'python-pptx'],
    ['engine-optional-missing', 'info', 'deck-a', 'pandoc'],
    ['engine-version', 'info', 'deck-a', 'marp'],
    ['engine-missing', 'warn', 'deck-a', 'playwright'],
    ['engine-unchecked', 'info', 'deck-b', 'x-keynote'],
  ]);
  const [old, missing, optional, , browser] = report.findings;
  assert.match(old.message, /Pack deck-b needs Slidev >=54; 53\.2\.1 was found\./);
  assert.match(missing.fix, /winget install -e --id Python\.Python\.3\.13/);
  assert.match(missing.fix, /`pip install python-pptx`/);
  assert.match(optional.fix, /winget install --source winget --exact --id JohnMacFarlane\.Pandoc/);
  assert.match(browser.message, /the Chromium browser is not downloaded/);
  assert.equal(report.engines.find(({ id }) => id === 'python-pptx').install.platform, 'win32');
  assert.equal(report.engines.find(({ id }) => id === 'slidev').requiredBy.length, 2);
  // The fix is the guidance of the platform doctor runs on.
  const mac = checkEngines({ requirements: [requirements[3]], platform: 'darwin', detect: detections({}) });
  assert.match(mac.findings[0].fix, /`brew install pandoc`/);
  // A detection that throws is a tool that is not there.
  const thrown = checkEngines({ requirements: [requirements[2]], detect: () => { throw new Error('boom'); } });
  assert.deepEqual(thrown.findings.map(({ rule }) => rule), ['engine-missing']);
});

test('checkEngines: all lists every known engine as optional, and a pack requirement still decides its own engine', () => {
  const report = checkEngines({
    all: true,
    requirements: [{ pack: 'deck-a', id: 'pandoc', range: '>=3', optional: false }],
    platform: 'linux',
    detect: detections({ node: { found: true, version: '22.5.0', via: 'the running Node.js', reason: null }, slidev: { found: true, version: '53.2.1', via: 'slidev --version', reason: null } }),
  });
  assert.deepEqual(report.engines.map(({ id }) => id).sort(), [...ENGINE_IDS].sort());
  const status = Object.fromEntries(report.engines.map((engine) => [engine.id, engine.status]));
  assert.deepEqual(status, { pandoc: 'missing', node: 'too-old', slidev: 'ok', 'python-pptx': 'optional-missing', playwright: 'optional-missing', marp: 'optional-missing', libreoffice: 'optional-missing' });
  assert.deepEqual(report.findings.filter(({ engine }) => engine === 'pandoc').map(({ rule, severity, pack }) => [rule, severity, pack]), [['engine-missing', 'warn', 'deck-a']]);
  assert.ok(report.findings.filter(({ engine }) => engine !== 'pandoc').every(({ severity, pack }) => severity === 'info' && pack === undefined));
  assert.match(report.findings.find(({ engine }) => engine === 'marp').message, /^Marp CLI was not found; it is optional\./);
});

// A packs root with one default-enabled pack that requires `engines`.
function packsWith(t, engines) {
  const root = scratch(t, 'cairn-engine-packs-');
  mkdirSync(join(root, 'studio-pack'));
  writeFileSync(join(root, 'studio-pack', 'pack.json'), JSON.stringify({
    schema: 'cairn.pack/2', name: 'studio-pack', version: '1.0.0', ...(engines ? { requires: { engines } } : {}), contributes: {},
  }));
  t.after(usePacksRoot(root));
  return root;
}

test('an unmet engine requirement never skips the pack at load', (t) => {
  packsWith(t, { slidev: '>=999', pandoc: '*' });
  const resolved = resolvePackSet(['studio-pack']);
  assert.deepEqual(resolved.loaded, ['studio-pack']);
  assert.deepEqual(resolved.skipped, []);
  assert.deepEqual(resolved.findings.filter(({ severity }) => severity !== 'info'), []);
  assert.deepEqual(packEngineRequirements([...resolved.records.values()]), [
    { pack: 'studio-pack', id: 'slidev', range: '>=999', optional: false }, { pack: 'studio-pack', id: 'pandoc', range: '*', optional: false },
  ]);
});

test('doctor: without engine requirements nothing is detected and there is no engine finding', (t) => {
  packsWith(t, null);
  const home = scratch(t, 'cairn-engine-home-');
  let detected = 0;
  const report = doctorReport({ home, vault: join(home, 'no-vault'), detectEngine: () => { detected += 1; return {}; } });
  assert.deepEqual(report.engines, { checked: false, platform: process.platform, engines: [] });
  assert.equal(detected, 0);
  assert.deepEqual(report.findings.filter(({ check }) => check === 'engines'), []);
});

test('doctor: required engines are listed with status, the pack that needs them and the fix for this platform', (t) => {
  packsWith(t, { slidev: '>=52', 'python-pptx': '*', pandoc: { range: '>=3', optional: true }, node: '>=22' });
  const home = scratch(t, 'cairn-engine-home-');
  const detectEngine = detections({
    slidev: { found: true, version: '51.0.0', via: 'slidev --version', reason: null },
    node: { found: true, version: '22.22.0', via: 'the running Node.js', reason: null },
  });
  const report = doctorReport({ home, vault: join(home, 'no-vault'), detectEngine, platform: 'win32' });
  assert.equal(report.engines.checked, true);
  assert.equal(report.engines.platform, 'win32');
  assert.deepEqual(report.engines.engines.map(({ id, status, version, requiredBy }) => [id, status, version, requiredBy.map(({ pack }) => pack)]), [
    ['slidev', 'too-old', '51.0.0', ['studio-pack']], ['python-pptx', 'missing', null, ['studio-pack']],
    ['pandoc', 'optional-missing', null, ['studio-pack']], ['node', 'ok', '22.22.0', ['studio-pack']],
  ]);
  assert.equal(report.engines.engines.find(({ id }) => id === 'node').install, undefined, 'no guidance for an engine that is ready');
  const findings = report.findings.filter(({ check }) => check === 'engines');
  assert.deepEqual(findings.map(({ rule, severity, pack }) => [rule, severity, pack]), [
    ['engine-version', 'warn', 'studio-pack'], ['engine-missing', 'warn', 'studio-pack'], ['engine-optional-missing', 'info', 'studio-pack'],
  ]);
  assert.ok(findings.every(({ fix }) => /Docs: https:\/\//.test(fix)));
  assert.match(findings[0].fix, /npm i -g @slidev\/cli/);
  assert.equal(report.packs.loaded.includes('studio-pack'), true, 'the pack still loads');

  // --engines: every known engine, the pack's own requirements still named.
  const all = doctorReport({ home, vault: join(home, 'no-vault'), detectEngine, platform: 'win32', allEngines: true });
  assert.equal(all.engines.engines.length, ENGINE_IDS.length);
  assert.equal(all.engines.engines.find(({ id }) => id === 'marp').status, 'optional-missing');
});

test('cairn doctor: text and --json show the engines section; --engines is accepted', async (t) => {
  packsWith(t, { 'python-pptx': '*', 'x-keynote': '*' });
  const home = scratch(t, 'cairn-engine-home-');
  const lines = [];
  const original = { log: console.log, table: console.table, error: console.error };
  console.log = (...parts) => lines.push(parts.join(' '));
  console.table = (rows) => lines.push(JSON.stringify(rows));
  t.after(() => Object.assign(console, original));
  const options = { home, vault: join(home, 'no-vault'), detectEngine: detections({}), platform: 'win32' };
  assert.equal(await runDoctor(options), 0);
  const text = lines.join('\n');
  assert.match(text, /Engines required by the enabled packs \(nothing is ever installed for you\):/);
  assert.match(text, /"Engine":"python-pptx","Status":"not found","Needed by":"studio-pack"/);
  assert.match(text, /"Engine":"x-keynote","Status":"not checked"/);
  assert.match(text, /warn {2}engine-missing {2}Pack studio-pack needs python-pptx, which was not found\./);
  assert.match(text, /fix: .*`pip install python-pptx`.*Docs: https:\/\/python-pptx\.readthedocs\.io\//);

  lines.length = 0;
  assert.equal(await runDoctor({ ...options, json: true }), 0);
  const report = JSON.parse(lines.join('\n'));
  assert.deepEqual(report.engines.engines.map(({ id, status }) => [id, status]), [['python-pptx', 'missing'], ['x-keynote', 'unchecked']]);
  assert.equal(report.engines.engines[0].install.steps.at(-1).command, 'pip install python-pptx');
  assert.ok(report.findings.some(({ rule, fix }) => rule === 'engine-missing' && fix));

  lines.length = 0;
  assert.equal(await runDoctor({ ...options, allEngines: true }), 0);
  assert.match(lines.join('\n'), /Engines \(every engine Cairn knows/);
  console.error = () => {};
  assert.equal(await main(['doctor', '--no-such-flag']), 1);
  assert.match(readFileSync(join(ROOT, 'cli/bin/cairn.mjs'), 'utf8'), /cairn doctor \[--json\] \[--home <dir>\] \[--vault <dir>\] \[--disable-user-layer\] \[--engines\]/);
});

test('cairn-deck declares the Slidev its theme is built with, and the Node that Slidev needs', () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, 'packs/cairn-deck/pack.json'), 'utf8'));
  const { engines, problems } = parseEngineRequirements(manifest.requires.engines);
  assert.deepEqual(problems, []);
  assert.deepEqual(engines, {
    slidev: { range: '>=53.2.1 <54', optional: false }, node: { range: '>=22.22.0', optional: false }, playwright: { range: '*', optional: true },
  });
  // The range holds the version the theme README pins for its build and export commands.
  const pinned = /@slidev\/cli@(\d+\.\d+\.\d+)/.exec(readFileSync(join(ROOT, 'packs/cairn-deck/branding/theme/README.md'), 'utf8'))[1];
  assert.equal(satisfies(pinned, engines.slidev.range), true);
  assert.equal(satisfies('52.9.0', engines.slidev.range), false);
});
