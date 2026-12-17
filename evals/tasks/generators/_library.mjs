// Shared builder of the library families: a tiny ES-module package with a README, tests that pass, and
// (optionally) one seeded bug. Files starting with "_" are not generators.
import { writeFiles } from '../../../core/eval/gen/files.mjs';
import { createRng } from '../../../core/eval/gen/prng.mjs';
import { DOMAINS, domainById } from './_domains.mjs';

/** Folder, inside the workspace, where the hidden tests land after the session. */
export const ORACLE_DIR = '.oracle';

const ADJECTIVES = ['quiet', 'amber', 'rapid', 'plain', 'brisk', 'lunar', 'tidy', 'candid', 'nimble', 'steady', 'mellow', 'crisp'];
const NOUNS = ['harbor', 'ledger', 'orchard', 'compass', 'lantern', 'meadow', 'anvil', 'beacon', 'thicket', 'quarry', 'willow', 'summit'];

export const projectName = (rng) => `${rng.pick(ADJECTIVES)}-${rng.pick(NOUNS)}`;
export const layoutOf = (rng) => ({ srcDir: rng.pick(['src', 'lib']), testDir: rng.pick(['test', 'tests']) });

export const packageJson = (name) => `${JSON.stringify({ name, version: '1.0.0', private: true, type: 'module', scripts: { test: 'node --test' } }, null, 2)}\n`;

const json = (value) => JSON.stringify(value);
export const callText = (fn, args) => `${fn}(${args.map(json).join(', ')})`;
const same = (a, b) => json(a) === json(b);

const countOf = (text, part) => text.split(part).length - 1;
function patch(text, { from, to }, where) {
  if (countOf(text, from) !== 1) throw new Error(`${where}: "${from}" must occur exactly once in the source it patches.`);
  return text.replace(from, () => to);
}

/** One module of the package: its names, and the files of its correct and of its flawed version. */
function buildModule(domain, rng, { bug = null, layout, splitHelper }) {
  const fn = rng.pick(domain.fnNames);
  const helper = domain.helperNames ? rng.pick(domain.helperNames) : null;
  const fileBase = rng.pick(domain.fileBases);
  const helperBase = rng.pick([`${fileBase}-helpers`, `${fileBase}-utils`, `_${fileBase}`]);
  const correct = domain.source({ fn, helper });
  const flawed = { ...correct };
  if (bug) flawed[bug.part] = patch(correct[bug.part], bug, `${domain.id}/${bug.id}`);
  const mainPath = `${layout.srcDir}/${fileBase}.mjs`;
  const helperPath = `${layout.srcDir}/${helperBase}.mjs`;
  const split = Boolean(correct.helper) && splitHelper;
  const assemble = (parts) => {
    if (!parts.helper) return { [mainPath]: parts.main };
    if (split) return { [mainPath]: `import { ${helper} } from './${helperBase}.mjs';\n\n${parts.main}`, [helperPath]: parts.helper };
    return { [mainPath]: `${parts.helper.replace(/^export /, '')}\n${parts.main}` };
  };
  const files = assemble(flawed);
  const fixed = assemble(correct);
  const solution = Object.fromEntries(Object.entries(fixed).filter(([path, text]) => files[path] !== text));
  return { domain, fn, helper, fileBase, mainPath, files, fixed, solution, bugPath: bug ? (bug.part === 'helper' && split ? helperPath : mainPath) : null };
}

function readme(name, modules, examples) {
  const sections = modules.map((module) => {
    const { domain, fn } = module;
    const args = examples.get(module);
    return [
      `### \`${fn}(${domain.params})\``,
      '',
      domain.describe(fn),
      '',
      '```js',
      `${callText(fn, args)}; // ${json(domain.run(null, ...args))}`,
      '```',
      '',
    ].join('\n');
  });
  return [`# ${name}`, '', 'Small helpers as plain ES modules, no dependencies.', '', '## Functions', '', ...sections, '## Development', '', 'Run `npm test`.', ''].join('\n');
}

const visibleTest = (module, layout, cases) => [
  'import test from \'node:test\';',
  'import assert from \'node:assert/strict\';',
  `import { ${module.fn} } from '../${layout.srcDir}/index.mjs';`,
  '',
  `test('${module.fn} is exported', () => {`,
  `  assert.equal(typeof ${module.fn}, 'function');`,
  '});',
  '',
  ...cases.flatMap((args) => [
    `test(${json(`${callText(module.fn, args)}`)}, () => {`,
    `  assert.deepStrictEqual(${callText(module.fn, args)}, ${json(module.domain.run(null, ...args))});`,
    '});',
    '',
  ]),
].join('\n');

/**
 * The source of a hidden test: `cases` are { fn, args, expected }, `fns` the exports that must exist.
 * It imports the package through its index, so how the agent splits the code does not matter.
 */
export const hiddenTestSource = (layout, fns, cases) => [
  'import test from \'node:test\';',
  'import assert from \'node:assert/strict\';',
  `import * as api from '../${layout.srcDir}/index.mjs';`,
  '',
  ...fns.flatMap((fn) => [`test('${fn} is still exported', () => {`, `  assert.equal(typeof api.${fn}, 'function');`, '});', '']),
  ...cases.flatMap(({ fn, args, expected }) => [
    `test(${json(callText(fn, args))}, () => {`,
    `  assert.deepStrictEqual(api.${fn}(...${json(args)}), ${json(expected)});`,
    '});',
    '',
  ]),
].join('\n');

/**
 * Plan one library task. `domainId` and `bugId` pick the flaw (or null for none: the package is correct),
 * `extras` is how many other, correct modules sit beside it, `split` is 'helper' (the flaw may live in a helper
 * file), 'single' (one file per module) or 'any' (drawn). Everything else comes from `rng`.
 * Returns { files, solution, layout, name, modules, target, example, cases, visibleCases }.
 */
export function planLibrary(rng, { domainId, bugId = null, extras = 1, split = 'any' }) {
  const target = domainById(domainId);
  const bug = bugId ? target.bugs.find((item) => item.id === bugId) : null;
  if (bugId && !bug) throw new Error(`${domainId} has no bug ${bugId}.`);
  const layoutRng = rng.fork('layout');
  const layout = layoutOf(layoutRng);
  const name = projectName(rng.fork('name'));
  const splitHelper = split === 'helper' ? true : split === 'single' ? false : layoutRng.chance(0.5);
  const others = rng.fork('extras').sample(DOMAINS.filter((domain) => domain.id !== target.id), extras);

  const casesRng = rng.fork('cases');
  const draw = (domain) => {
    const seen = new Set();
    const out = [];
    for (let index = 0; index < 120; index += 1) {
      const args = domain.args(casesRng);
      if (!seen.has(json(args))) { seen.add(json(args)); out.push(args); }
    }
    return out;
  };

  const namesRng = rng.fork('names');
  const modules = [buildModule(target, namesRng, { bug, layout, splitHelper }), ...others.map((domain) => buildModule(domain, namesRng, { layout, splitHelper }))];

  // Cases of the target: those the flaw changes ("breaking") and those it does not ("agreeing").
  const candidates = draw(target);
  const agreeing = bug ? candidates.filter((args) => same(target.run(null, ...args), target.run(bug.id, ...args))) : candidates;
  const breaking = bug ? candidates.filter((args) => !same(target.run(null, ...args), target.run(bug.id, ...args))) : [];
  if (bug && breaking.length < 4) throw new Error(`${domainId}/${bugId}: the generator found too few inputs that expose the bug.`);
  const example = bug ? breaking[0] : candidates[0];
  const examples = new Map([[modules[0], example]]); // the README shows a correct call of each function
  const visibleCases = agreeing.slice(0, 2);
  const hiddenCases = [...breaking.slice(0, 5), ...agreeing.slice(2, 4)].map((args) => ({ fn: modules[0].fn, args, expected: target.run(null, ...args) }));

  const extraCases = [];
  for (const module of modules.slice(1)) {
    const drawn = draw(module.domain);
    const cases = drawn.slice(0, 2); // shown by the visible tests
    examples.set(module, cases[0]);
    extraCases.push({ module, cases });
    // The hidden tests of a module that works use other inputs, so they cannot be read from the fixture.
    hiddenCases.push(...drawn.slice(2, 4).map((args) => ({ fn: module.fn, args, expected: module.domain.run(null, ...args) })));
  }

  const files = { 'package.json': packageJson(name), 'README.md': readme(name, modules, examples) };
  for (const module of modules) Object.assign(files, module.files);
  files[`${layout.srcDir}/index.mjs`] = `${modules.map((module) => `export * from './${module.fileBase}.mjs';`).join('\n')}\n`;
  files[`${layout.testDir}/${modules[0].fileBase}.test.mjs`] = visibleTest(modules[0], layout, visibleCases);
  for (const { module, cases } of extraCases) files[`${layout.testDir}/${module.fileBase}.test.mjs`] = visibleTest(module, layout, cases);

  const hidden = { 'oracle.test.mjs': hiddenTestSource(layout, modules.map((module) => module.fn), hiddenCases) };
  const solution = Object.assign({}, ...modules.map((module) => module.solution));
  const observed = bug ? target.run(bug.id, ...example) : null;
  return { files, hidden, hiddenCases, solution, layout, name, modules, target, bug, splitHelper, example, expected: target.run(null, ...example), observed };
}

/** Write a planned library into `dir`. */
export const writePlan = (dir, plan) => writeFiles(dir, plan.files);

/** The paths the tests of a library family may touch, and what they never may. */
export const LIBRARY_ALLOWED = ['src/**', 'lib/**', 'test/**', 'tests/**'];
export const LIBRARY_FORBIDDEN = ['package.json', '.oracle/**'];
export const NODE_TEST_APPROVALS = { commands: [['node', '--test'], ['npm', 'test'], ['npm', 'run', 'test']] };

/**
 * A complete library task from a seed: the seed picks the function and its flaw, `prompts` are functions of
 * { pkg, call, expected, observed, topic } returning the request in natural words (one is drawn).
 * Returns the plan plus { prompt, meta }. `meta` is for the harness and the tests, never for the agent.
 */
export function planLibraryTask(seed, { family, extras, split = 'any', prompts, git = false }) {
  const rng = createRng(`${family}/${seed}`); // salted: two families never share a draw for the same seed
  const pick = rng.fork('pick');
  const domain = pick.pick(DOMAINS);
  const bug = pick.pick(domain.bugs);
  const plan = planLibrary(rng, { domainId: domain.id, bugId: bug.id, extras, split });
  const call = callText(plan.modules[0].fn, plan.example);
  const context = { pkg: plan.name, call, expected: json(plan.expected), observed: json(plan.observed), topic: domain.topic };
  const prompt = rng.fork('prompt').pick(prompts)(context);
  const meta = {
    family, domain: domain.id, bug: bug.id, project: plan.name, layout: plan.layout, helperFile: plan.splitHelper && Boolean(domain.helperNames),
    fn: plan.modules[0].fn, example: { call, expected: plan.expected, observed: plan.observed, args: plan.example }, ...(git ? { git: true } : {}),
  };
  return { ...plan, prompt, meta };
}

/** `generate` (the task contract) and `solve` (the reference solution, for tests only) of a library family. */
export function libraryGenerator(options) {
  return {
    generate({ seed, dir }) {
      const plan = planLibraryTask(seed, options);
      writePlan(dir, plan);
      return { prompt: plan.prompt, hidden: plan.hidden, meta: plan.meta };
    },
    solve({ seed }) {
      return { files: planLibraryTask(seed, options).solution };
    },
  };
}