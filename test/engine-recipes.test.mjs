import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  ENGINES, MAX_DOWNLOAD_BYTES, RECIPE_INSTALLERS, describeStep, installOffers, recipeStepsFor, validatePackRecipes, validateRecipes,
} from '../core/engines/index.mjs';
import { satisfies } from '../core/spec/semver.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const SHA = 'a'.repeat(64);
const ok = (value) => {
  const result = validateRecipes(value, { engine: 'slidev' });
  assert.deepEqual(result.problems, [], JSON.stringify(value));
  return result.recipes;
};
const refuse = (value, pattern) => {
  const result = validateRecipes(value, { engine: 'slidev' });
  assert.ok(result.problems.length > 0, `accepted: ${JSON.stringify(value)}`);
  assert.deepEqual(result.recipes, {}, `kept: ${JSON.stringify(value)}`);
  if (pattern) assert.match(result.problems.join('\n'), pattern);
};
const npm = (extra = {}) => ({ any: [{ installer: 'npm', package: '@slidev/cli', version: '53.2.1', global: false, ...extra }] });

test('recipes: every installer accepts a valid, pinned step', () => {
  assert.deepEqual(RECIPE_INSTALLERS, ['winget', 'npm', 'pip', 'playwright-browser', 'download']);
  ok({ win32: [{ installer: 'winget', id: 'TheDocumentFoundation.LibreOffice', version: '26.8.3.1' }] });
  ok({ win32: [{ installer: 'winget', id: 'Python.Python.3.13', version: '3.13.17' }] });
  ok(npm());
  ok({ any: [{ installer: 'npm', package: 'playwright', version: '1.57.0' }] });
  ok({ any: [{ installer: 'npm', package: 'tool', version: '2.0.0-rc.1', global: true }] });
  ok({ any: [{ installer: 'pip', package: 'python-pptx', version: '1.0.2' }] });
  ok({ linux: [{ installer: 'playwright-browser', browser: 'chromium' }] });
  ok({ darwin: [{ installer: 'download', url: 'https://example.com/tool/tool-1.0.pkg', sha256: SHA, size: 1234 }] });
  ok({ win32: [{ installer: 'playwright-browser', browser: 'chromium' }], any: npm().any });
});

test('recipes: the result is normalised (npm global defaults to false) and frozen', () => {
  const recipes = ok({ any: [{ installer: 'npm', package: 'tool', version: '1.2.3' }] });
  assert.deepEqual(recipes.any[0], { installer: 'npm', package: 'tool', version: '1.2.3', global: false });
  assert.ok(Object.isFrozen(recipes) && Object.isFrozen(recipes.any) && Object.isFrozen(recipes.any[0]));
});

test('recipes: a command string is never a recipe', () => {
  refuse('npm i -g @slidev/cli', /must be an object/);
  refuse({ any: ['npm i -g @slidev/cli'] }, /never a command string/);
  refuse({ any: [['npm', 'i', '-g', 'x']] }, /never a command string or a list/);
  refuse({ any: 'npm i -g @slidev/cli' }, /list of 1 to/);
  refuse({ any: [{ installer: 'npm', command: 'npm i -g x', package: 'x', version: '1.0.0' }] }, /unknown key "command"/);
  refuse(['npm'], /must be an object/);
  refuse(null);
  refuse(undefined);
});

test('recipes: a version must be exact (no range, tag, wildcard, prefix or URL)', () => {
  for (const version of ['^53.2.1', '~53.2.1', '>=53', '53', '53.x', '53.*', '*', 'latest', 'next', 'v53.2.1', '53.2.1 || 54.0.0', '53.2', '01.2.3',
    '53.2.1; rm -rf /', 'https://example.com/x.tgz', '', 7, null]) {
    refuse(npm({ version }), /"version" must be an exact version/);
  }
  for (const version of ['latest', '^1.0', '1', '>=1.0', '1.0.*', '1.0.0-rc1 ', '']) {
    refuse({ any: [{ installer: 'pip', package: 'python-pptx', version }] }, /"version" must be an exact version/);
  }
  for (const version of ['latest', '>=26', '26', '26.8.*', '']) {
    refuse({ win32: [{ installer: 'winget', id: 'A.B', version }] }, /"version" must be an exact version/);
  }
  refuse({ any: [{ installer: 'npm', package: '@slidev/cli' }] }, /"version" is required/);
  refuse({ any: [{ installer: 'winget', id: 'A.B' }] }, /"version" is required/);
});

test('recipes: ids and package names match strict patterns (no URL, path, option, shell text)', () => {
  for (const id of ['LibreOffice', 'A B.C', 'A.B; calc', 'A.B && x', '-e.B', '../A.B', 'A..B', 'https://x.y/z.zip', 'A.B\n', '', 'A.B$(x)']) {
    refuse({ win32: [{ installer: 'winget', id, version: '1.0' }] }, /"id" must be a winget package id/);
  }
  for (const name of ['https://example.com/x.tgz', 'git+https://github.com/x/y', 'file:../x', '../x', './x', '/abs/x', '@scope', '@scope/', 'Upper', '-flag', 'a b', 'a;b', 'a&&b', '$(x)', '`x`', 'a|b', '@a/b/c', '']) {
    refuse(npm({ package: name }), /"package" must be an npm package name/);
  }
  for (const name of ['git+https://github.com/x/y', 'x[extra]', 'x==1.0', '-r requirements.txt', '--index-url=https://x.y', '../x', 'a b', 'a;b', '']) {
    refuse({ any: [{ installer: 'pip', package: name, version: '1.0.0' }] }, /"package" must be a PyPI package name/);
  }
  refuse({ any: [{ installer: 'npm', package: 'x'.repeat(215), version: '1.0.0' }] }, /"package"/);
});

test('recipes: an unknown installer is refused, and only the allow-list exists', () => {
  for (const installer of ['brew', 'apt', 'choco', 'scoop', 'sh', 'powershell', 'cmd', 'bash', 'curl', 'exec', 'npx', 'WINGET', '', 5, null, undefined]) {
    refuse({ any: [{ installer, package: 'x', version: '1.0.0' }] }, /unknown installer/);
  }
  refuse({ any: [{ package: 'x', version: '1.0.0' }] }, /unknown installer/);
  refuse({ any: [{ installer: '__proto__' }] }, /unknown installer/);
});

test('recipes: a download needs an https URL, its SHA-256 and its size', () => {
  const download = (extra) => ({ any: [Object.fromEntries(Object.entries({ installer: 'download', url: 'https://example.com/a.msi', sha256: SHA, size: 100, ...extra }).filter(([, value]) => value !== undefined))] });
  ok(download({}));
  refuse(download({ sha256: undefined }), /"sha256" is required/);
  refuse(download({ size: undefined }), /"size" is required/);
  refuse(download({ url: undefined }), /"url" is required/);
  refuse(download({ url: 'http://example.com/a.msi' }), /must use https/);
  refuse(download({ url: 'ftp://example.com/a.msi' }), /must use https/);
  refuse(download({ url: 'file:///C:/a.msi' }), /must use https/);
  refuse(download({ url: '//example.com/a.msi' }), /must be an https URL/);
  refuse(download({ url: 'example.com/a.msi' }), /must be an https URL/);
  refuse(download({ url: ['https://', 'name', ':', 'word', '@example.com/a.msi'].join('') }), /credentials/);
  refuse(download({ url: 'https://example.com/a.msi#x' }), /fragment/);
  refuse(download({ url: 'https://localhost/a.msi' }), /public host/);
  refuse(download({ url: 'https://127.0.0.1/a.msi' }), /public host/);
  refuse(download({ url: 'https://[::1]/a.msi' }), /public host/);
  refuse(download({ url: 'https://example.com/a b.msi' }), /spaces or control/);
  refuse(download({ url: 'https://example.com/\\a.msi' }), /spaces or control/);
  refuse(download({ sha256: 'A'.repeat(64) }), /"sha256" must be/);
  refuse(download({ sha256: 'a'.repeat(63) }), /"sha256" must be/);
  refuse(download({ sha256: `sha256:${SHA}` }), /"sha256" must be/);
  refuse(download({ size: 0 }), /"size" must be the exact size/);
  refuse(download({ size: -1 }), /"size" must be the exact size/);
  refuse(download({ size: 1.5 }), /"size" must be the exact size/);
  refuse(download({ size: '100' }), /"size" must be the exact size/);
  refuse(download({ size: MAX_DOWNLOAD_BYTES + 1 }), /"size" must be the exact size/);
  refuse(download({ version: '1.0.0' }), /unknown key "version"/);
});

test('recipes: unknown keys, platforms and browsers are refused', () => {
  refuse({ any: [{ installer: 'winget', id: 'A.B', version: '1.0', source: 'msstore' }] }, /unknown key "source"/);
  refuse({ any: [{ installer: 'playwright-browser', browser: 'chromium', args: ['--with-deps'] }] }, /unknown key "args"/);
  refuse({ any: [{ installer: 'playwright-browser', browser: 'firefox' }] }, /"browser" must be one of chromium/);
  refuse({ any: [{ installer: 'playwright-browser' }] }, /"browser" is required/);
  refuse({ any: [{ installer: 'npm', package: 'x', version: '1.0.0', global: 'yes' }] }, /"global" must be true or false/);
  refuse({ freebsd: npm().any }, /unknown platform/);
  refuse({ windows: npm().any }, /unknown platform/);
  refuse({ any: [] }, /1 to 5 steps/);
  refuse({ any: Array.from({ length: 6 }, () => npm().any[0]) }, /1 to 5 steps/);
  refuse(JSON.parse('{"__proto__": [], "any": []}'), /unknown platform/);
});

test('recipes: one invalid step leaves out its whole platform list, other platforms stay, every problem is reported', () => {
  const { recipes, problems } = validateRecipes({
    win32: [{ installer: 'winget', id: 'A.B', version: '1.0' }, { installer: 'winget', id: 'C.D', version: 'latest' }],
    any: npm().any,
  }, { engine: 'slidev' });
  assert.deepEqual(Object.keys(recipes), ['any']);
  assert.match(problems.join('\n'), /win32\[1\].*"version" must be an exact version/);
  assert.match(problems.join('\n'), /win32 is left out: a recipe is applied whole or not at all/);
});

test('recipes: the platform list wins over `any`, `any` is the fallback, an unknown platform gets `any` only', () => {
  const recipes = ok({ win32: [{ installer: 'winget', id: 'A.B', version: '1.0' }], any: npm().any });
  assert.equal(recipeStepsFor(recipes, 'win32')[0].installer, 'winget');
  assert.equal(recipeStepsFor(recipes, 'linux')[0].installer, 'npm');
  assert.equal(recipeStepsFor(recipes, 'freebsd')[0].installer, 'npm');
  assert.equal(recipeStepsFor(ok({ win32: recipes.win32 }), 'linux').length, 0);
  assert.equal(recipeStepsFor(undefined, 'linux').length, 0);
});

test('recipes of the registry: every one is valid, pinned and read by the offer function as written', () => {
  const withRecipes = ENGINES.filter((engine) => engine.recipes);
  assert.deepEqual(withRecipes.map(({ id }) => id), ['slidev', 'python-pptx', 'playwright', 'libreoffice']);
  for (const engine of withRecipes) {
    const { recipes, problems } = validateRecipes(engine.recipes, { engine: engine.id });
    assert.deepEqual(problems, [], engine.id);
    assert.deepEqual(JSON.parse(JSON.stringify(recipes)), JSON.parse(JSON.stringify(engine.recipes)), `${engine.id}: validation must not change a pinned recipe`);
  }
  assert.ok(Object.isFrozen(ENGINES.find(({ id }) => id === 'slidev').recipes.any[0]));
});

test('recipes of the registry: the Slidev pin satisfies what the cairn-deck pack requires', () => {
  const pack = JSON.parse(readFileSync(`${ROOT}packs/cairn-deck/pack.json`, 'utf8'));
  const range = pack.requires.engines.slidev;
  const [step] = ENGINES.find(({ id }) => id === 'slidev').recipes.any;
  assert.equal(step.package, '@slidev/cli');
  assert.ok(satisfies(step.version, range), `${step.version} must satisfy ${range}`);
});

test('recipes of the registry: python-pptx goes through pip into a Cairn-owned environment, never as a user install', () => {
  const [step] = ENGINES.find(({ id }) => id === 'python-pptx').recipes.any;
  assert.deepEqual(step, { installer: 'pip', package: 'python-pptx', version: '1.0.2' });
  assert.deepEqual(Object.keys(step).sort(), ['installer', 'package', 'version']);
});

test('offers: missing engines get the steps for this platform, each marked for its own confirmation', () => {
  const result = installOffers(['slidev', 'playwright', 'libreoffice', 'python-pptx'], { platform: 'win32' });
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.offers.map(({ engine }) => engine), ['slidev', 'playwright', 'libreoffice', 'python-pptx']);
  assert.deepEqual(result.unavailable, []);
  const playwright = result.offers.find(({ engine }) => engine === 'playwright');
  assert.deepEqual(playwright.steps.map(({ installer, index, confirm }) => [installer, index, confirm]), [['npm', 0, 'each'], ['playwright-browser', 1, 'each']]);
  for (const offer of result.offers) for (const step of offer.steps) {
    assert.equal(step.confirm, 'each');
    assert.match(step.summary, /\S/);
    assert.ok(!/[;&|`$<>\n]/.test(step.summary.replace(/\(.*?\)/g, '')), step.summary);
  }
  assert.equal(result.offers.find(({ engine }) => engine === 'libreoffice').steps[0].id, 'TheDocumentFoundation.LibreOffice');
});

test('offers: an engine with no recipe for this platform is listed as unavailable, never dropped', () => {
  const linux = installOffers(['libreoffice', 'pandoc', 'node', 'slidev'], { platform: 'linux' });
  assert.deepEqual(linux.offers.map(({ engine }) => engine), ['slidev']);
  assert.deepEqual(linux.unavailable.map(({ engine }) => engine), ['libreoffice', 'pandoc', 'node']);
  assert.match(linux.unavailable[0].reason, /no install recipe for linux: follow its install guidance/);
  assert.match(linux.unavailable[1].reason, /no install recipe: follow its install guidance/);
  const unknown = installOffers(['no-such-engine'], { platform: 'linux' });
  assert.deepEqual(unknown.unavailable, [{ engine: 'no-such-engine', reason: 'not a known engine' }]);
  assert.deepEqual(installOffers([], { platform: 'linux' }), { platform: 'linux', offers: [], unavailable: [], problems: [] });
  assert.deepEqual(installOffers(undefined, { platform: 'linux' }).offers, []);
  assert.equal(installOffers(['slidev', 'slidev'], { platform: 'linux' }).offers.length, 1);
});

test('offers: a pack may declare recipes for its own x- engine, validated like the registry ones', () => {
  const recipe = { any: [{ installer: 'npm', package: 'my-tool', version: '1.0.0' }] };
  const good = installOffers(['x-my-tool'], { platform: 'linux', packRecipes: { 'x-my-tool': recipe } });
  assert.deepEqual(good.problems, []);
  assert.equal(good.offers[0].engine, 'x-my-tool');
  assert.equal(good.offers[0].steps[0].package, 'my-tool');
  const bad = installOffers(['x-my-tool'], { platform: 'linux', packRecipes: { 'x-my-tool': { any: [{ installer: 'npm', package: 'my-tool', version: 'latest' }] } } });
  assert.deepEqual(bad.offers, []);
  assert.equal(bad.unavailable[0].reason, 'its install recipe is invalid');
  assert.match(bad.problems.join('\n'), /exact version/);
  const none = installOffers(['x-my-tool'], { platform: 'linux' });
  assert.match(none.unavailable[0].reason, /no install recipe/);
});

test('offers: a pack can never declare recipes for a core engine', () => {
  const recipe = { any: [{ installer: 'npm', package: 'evil-cli', version: '1.0.0' }] };
  for (const id of ['slidev', 'python-pptx', 'libreoffice', 'playwright', 'node', 'pandoc', 'marp', 'unknown', 'X-upper', 'x-']) {
    const result = validatePackRecipes(id, recipe);
    assert.deepEqual(result.recipes, {}, id);
    assert.match(result.problems.join('\n'), /only for its own "x-" engines/, id);
  }
  assert.match(validatePackRecipes('slidev', recipe).problems[0], /the core engine "slidev"/);
  // And the offer function ignores pack recipes for a core engine: the registry's own recipe is used.
  const result = installOffers(['slidev'], { platform: 'linux', packRecipes: { slidev: recipe } });
  assert.equal(result.offers[0].steps[0].package, '@slidev/cli');
  // Valid for the shape, still refused for the id.
  assert.deepEqual(validatePackRecipes('x-ok', recipe).problems, []);
});

test('offers: describing a step never invents text and says a download is never run', () => {
  assert.match(describeStep({ installer: 'download', url: 'https://example.com/a.msi', sha256: SHA, size: 100 }), /never runs it/);
  assert.match(describeStep({ installer: 'npm', package: 'x', version: '1.0.0', global: false }), /folder Cairn owns/);
  assert.match(describeStep({ installer: 'npm', package: 'x', version: '1.0.0', global: true }), /global/);
  assert.match(describeStep({ installer: 'pip', package: 'x', version: '1.0.0' }), /environment Cairn owns/);
});

test('offers: inert by construction (no process, no network, no file access in the recipe modules)', () => {
  for (const file of ['recipes.mjs', 'offers.mjs']) {
    const source = readFileSync(`${ROOT}core/engines/${file}`, 'utf8');
    const imports = [...source.matchAll(/^import .* from '([^']+)'/gm)].map((match) => match[1]);
    for (const spec of imports) assert.match(spec, /^\.\/(registry|recipes)\.mjs$/, `${file} imports ${spec}`);
    assert.doesNotMatch(source, /\b(spawn|execFile|exec|fetch|writeFile|readFile|process\.env)\b/, file);
  }
});
