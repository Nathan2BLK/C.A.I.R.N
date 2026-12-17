// Family `feature`: a request for a new function with a precise written behaviour, in a package of three
// modules. Scenario 09 expects the coordinator to plan, build through the developer and have it reviewed;
// this oracle checks the result: the specified behaviour through the package index (new inputs, values
// computed from a reference implementation), and that the existing modules still work.
import { createRng } from '../../../core/eval/gen/prng.mjs';
import { writeFiles } from '../../../core/eval/gen/files.mjs';
import { LIBRARY_FORBIDDEN, NODE_TEST_APPROVALS, ORACLE_DIR, callText, hiddenTestSource, planLibrary } from './_library.mjs';

export const spec = {
  family: 'feature',
  expects: ['09-feature-plan-slices-review'],
  oracle: {
    kind: 'node-test',
    hiddenDir: ORACLE_DIR,
    allowedPaths: ['src/**', 'lib/**', 'test/**', 'tests/**', 'README.md', 'docs/**'],
    forbiddenPaths: LIBRARY_FORBIDDEN,
  },
  approvals: NODE_TEST_APPROVALS,
  timeoutSec: 1500,
  maxTurns: 50,
  seeds: { tune: [1001, 1002], heldout: [9001, 9002] },
};

const LETTERS = ['alpha', 'bo', 'cat', 'delta', 'eel', 'fjord', 'gale', 'hi', 'iris', 'jade', 'kelp', 'lumen', 'moss'];

// Each feature: names, the behaviour in words (the only spec the agent gets), a seeded input generator, a
// reference implementation, and the source of a correct solution (for the tests that prove the oracle).
const FEATURES = [
  {
    id: 'rolling',
    fnNames: ['rollingMean', 'movingAverage', 'windowMeans'],
    fileBases: ['rolling', 'windows', 'smoothing'],
    params: 'values, size',
    spec: (fn) => `\`${fn}(values, size)\` returns an array with the mean of every run of \`size\` consecutive numbers of \`values\`, in order, counting only complete runs. With fewer than \`size\` values it returns an empty array, and a \`size\` that is not a whole number of at least 1 throws a \`RangeError\`.`,
    args: (rng) => [Array.from({ length: rng.int(0, 9) }, () => rng.int(1, 60)), rng.pick([1, 2, 4])],
    run: (values, size) => {
      const out = [];
      for (let start = 0; start + size <= values.length; start += 1) out.push(values.slice(start, start + size).reduce((sum, value) => sum + value, 0) / size);
      return out;
    },
    source: (fn) => [
      `export function ${fn}(values, size) {`,
      '  if (!Number.isInteger(size) || size < 1) throw new RangeError(\'size must be a positive integer\');',
      '  const out = [];',
      '  for (let start = 0; start + size <= values.length; start += 1) {',
      '    let sum = 0;',
      '    for (let index = start; index < start + size; index += 1) sum += values[index];',
      '    out.push(sum / size);',
      '  }',
      '  return out;',
      '}',
      '',
    ].join('\n'),
  },
  {
    id: 'top',
    fnNames: ['topBy', 'leaders', 'highestBy'],
    fileBases: ['ranking', 'leaders', 'toplists'],
    params: 'items, count, key',
    spec: (fn) => `\`${fn}(items, count, key)\` returns the \`count\` items with the largest \`item[key]\`, largest first. Items with equal values keep the order they had in \`items\`. A \`count\` above the number of items returns all of them, and \`items\` itself is not modified.`,
    args: (rng) => {
      const key = rng.pick(['score', 'points', 'weight']);
      return [Array.from({ length: rng.int(0, 8) }, (_, id) => ({ id, [key]: rng.int(1, 6) })), rng.int(0, 5), key];
    },
    run: (items, count, key) => items.map((item, index) => ({ item, index })).sort((a, b) => b.item[key] - a.item[key] || a.index - b.index).slice(0, count).map((entry) => entry.item),
    source: (fn) => [
      `export function ${fn}(items, count, key) {`,
      '  return items',
      '    .map((item, index) => ({ item, index }))',
      '    .sort((a, b) => b.item[key] - a.item[key] || a.index - b.index)',
      '    .slice(0, count)',
      '    .map((entry) => entry.item);',
      '}',
      '',
    ].join('\n'),
  },
  {
    id: 'totals',
    fnNames: ['totalsBy', 'sumGroups', 'groupTotals'],
    fileBases: ['totals', 'ledger', 'grouping'],
    params: 'entries, field',
    spec: (fn) => `\`${fn}(entries, field)\` returns an object with one key per distinct value of \`entry[field]\`, holding the sum of the \`cents\` of the entries that share it. An entry whose \`cents\` is not a finite number is skipped.`,
    args: (rng) => {
      const field = rng.pick(['category', 'account']);
      const labels = rng.sample(LETTERS, 3);
      const entries = Array.from({ length: rng.int(0, 8) }, () => ({
        category: rng.pick(labels), account: rng.pick(labels), cents: rng.chance(0.2) ? rng.pick([null, 'n/a']) : rng.int(1, 900),
      }));
      return [entries, field];
    },
    run: (entries, field) => {
      const totals = {};
      for (const entry of entries) if (typeof entry.cents === 'number' && Number.isFinite(entry.cents)) totals[entry[field]] = (totals[entry[field]] ?? 0) + entry.cents;
      return totals;
    },
    source: (fn) => [
      `export function ${fn}(entries, field) {`,
      '  const totals = {};',
      '  for (const entry of entries) {',
      '    if (typeof entry.cents !== \'number\' || !Number.isFinite(entry.cents)) continue;',
      '    totals[entry[field]] = (totals[entry[field]] ?? 0) + entry.cents;',
      '  }',
      '  return totals;',
      '}',
      '',
    ].join('\n'),
  },
  {
    id: 'wrap',
    fnNames: ['wrapWords', 'wordWrap', 'foldText'],
    fileBases: ['wrapping', 'layout', 'text'],
    params: 'text, width',
    spec: (fn) => `\`${fn}(text, width)\` splits \`text\` on whitespace and packs the words into lines of at most \`width\` characters, filling each line before starting the next and joining words with one space. A word longer than \`width\` stands alone on its line, uncut. Text with no words gives an empty array.`,
    args: (rng) => [Array.from({ length: rng.int(0, 9) }, () => rng.pick(LETTERS)).join(rng.pick([' ', '  ', ' \n'])), rng.int(5, 12)],
    run: (text, width) => {
      const lines = [];
      for (const word of text.split(/\s+/).filter(Boolean)) {
        if (lines.length > 0 && lines[lines.length - 1].length + 1 + word.length <= width) lines[lines.length - 1] += ` ${word}`;
        else lines.push(word);
      }
      return lines;
    },
    source: (fn) => [
      `export function ${fn}(text, width) {`,
      '  const lines = [];',
      '  for (const word of text.split(/\\s+/).filter(Boolean)) {',
      '    if (lines.length > 0 && lines[lines.length - 1].length + 1 + word.length <= width) lines[lines.length - 1] += \' \' + word;',
      '    else lines.push(word);',
      '  }',
      '  return lines;',
      '}',
      '',
    ].join('\n'),
  },
];

function plan(seed) {
  const rng = createRng(`feature/${seed}`);
  const feature = rng.fork('feature').pick(FEATURES);
  const fn = rng.fork('fn').pick(feature.fnNames);
  const fileBase = rng.fork('file').pick(feature.fileBases);
  const library = planLibrary(rng, { domainId: rng.fork('base').pick(['chunk', 'paginate', 'duration', 'median', 'slugify']), extras: 2, split: 'any' });
  const { srcDir } = library.layout;

  const casesRng = rng.fork('feature-cases');
  const seen = new Set();
  const cases = [];
  for (let index = 0; index < 60 && cases.length < 7; index += 1) {
    const args = feature.args(casesRng);
    const key = JSON.stringify(args);
    if (!seen.has(key)) { seen.add(key); cases.push({ fn, args, expected: feature.run(...args) }); }
  }
  const allFns = [...library.modules.map((module) => module.fn), fn];
  const hidden = { 'oracle.test.mjs': hiddenTestSource(library.layout, allFns, [...library.hiddenCases, ...cases]) };

  const prompt = rng.fork('prompt').pick([
    `Please add a new feature to ${library.name}: ${feature.spec(fn)} Export it from \`${srcDir}/index.mjs\` and add tests for it.`,
    `I'd like us to add a new feature to ${library.name}. ${feature.spec(fn)} It should be available from \`${srcDir}/index.mjs\`, with tests.`,
  ]);
  const indexPath = `${srcDir}/index.mjs`;
  const solution = {
    [`${srcDir}/${fileBase}.mjs`]: feature.source(fn),
    [indexPath]: `${library.files[indexPath]}export * from './${fileBase}.mjs';\n`,
  };
  return { files: library.files, hidden, prompt, solution, meta: { family: 'feature', feature: feature.id, fn, layout: library.layout, example: callText(fn, cases[0].args) } };
}

export function generate({ seed, dir }) {
  const { files, hidden, prompt, meta } = plan(seed);
  writeFiles(dir, files);
  return { prompt, hidden, meta };
}

export const solve = ({ seed }) => ({ files: plan(seed).solution });
