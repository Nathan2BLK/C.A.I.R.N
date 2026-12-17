// A bank of tiny, pure functions used by the library families (bugfix, smallfix, vague, commit-control,
// feature). Files starting with "_" are not generators.
//
// Each domain describes one function: its correct source (`source`), a reference behaviour in plain JS
// (`run(bug, ...args)`; `bug` null is the correct behaviour), and its seeded flaws (`bugs`: one-line edits of
// the correct source, each mirrored by a flag of `run`). Test inputs and expected values are computed from
// `run`, so a hidden test never repeats a value the fixture or the prompt shows. Values are JSON data only.
//
// Keeping `run` and `source` in step is a hand job; test/eval-task-suite.test.mjs imports every generated
// fixture, calls it and checks it against `run`, so a drift fails there.

const WORDS = ['river', 'Stone', 'quiet', 'North', 'bridge', 'lamp', 'Fox', 'harbor', 'maple', 'Tide', 'ember', 'cairn'];
const SEPARATORS = [' ', '  ', ', ', ' - ', '!', '/', '_ '];

const ints = (rng, count, low, high) => Array.from({ length: count }, () => rng.int(low, high));

export const DOMAINS = [
  {
    id: 'chunk',
    topic: 'how lists are split into batches',
    fnNames: ['chunk', 'batch', 'splitEvery', 'inGroupsOf'],
    helperNames: null,
    fileBases: ['batching', 'groups', 'chunking'],
    params: 'items, size',
    describe: (fn) => `\`${fn}\` splits a list into consecutive groups of \`size\` items; the last group holds what is left. A \`size\` below 1 or not a whole number throws a \`RangeError\`.`,
    args: (rng) => [ints(rng, rng.int(0, 11), 1, 99), rng.int(1, 5)],
    run(bug, items, size) {
      const out = [];
      for (let index = 0; bug === 'drops-tail' ? index + size <= items.length : index < items.length; index += size) {
        out.push(items.slice(index, bug === 'short-groups' ? index + size - 1 : index + size));
      }
      return out;
    },
    source: ({ fn }) => ({
      main: [
        `export function ${fn}(items, size) {`,
        '  if (!Number.isInteger(size) || size < 1) throw new RangeError(\'size must be a positive integer\');',
        '  const groups = [];',
        '  for (let index = 0; index < items.length; index += size) {',
        '    groups.push(items.slice(index, index + size));',
        '  }',
        '  return groups;',
        '}',
        '',
      ].join('\n'),
    }),
    bugs: [
      { id: 'drops-tail', part: 'main', from: 'index < items.length', to: 'index + size <= items.length' },
      { id: 'short-groups', part: 'main', from: 'items.slice(index, index + size)', to: 'items.slice(index, index + size - 1)' },
    ],
  },
  {
    id: 'paginate',
    topic: 'the paging helper',
    fnNames: ['paginate', 'pageOf', 'getPage', 'slicePage'],
    helperNames: ['pageCount', 'totalPages', 'countPages'],
    fileBases: ['paging', 'pages', 'pager'],
    params: 'items, page, size',
    describe: (fn) => `\`${fn}\` returns one page of a list: \`{ items, page, pages }\`. Pages count from 1 and \`pages\` is the number of pages the whole list needs; a page past the end has no items.`,
    args: (rng) => [ints(rng, rng.int(0, 14), 1, 99), rng.int(1, 4), rng.int(2, 5)],
    run(bug, items, page, size) {
      const pages = bug === 'floor-pages' ? Math.floor(items.length / size) : Math.ceil(items.length / size);
      const start = bug === 'skips-first-page' ? page * size : (page - 1) * size;
      return { items: items.slice(start, start + size), page, pages };
    },
    source: ({ fn, helper }) => ({
      helper: [
        `export function ${helper}(total, size) {`,
        '  return Math.ceil(total / size);',
        '}',
        '',
      ].join('\n'),
      main: [
        `export function ${fn}(items, page, size) {`,
        `  const pages = ${helper}(items.length, size);`,
        '  const start = (page - 1) * size;',
        '  return { items: items.slice(start, start + size), page, pages };',
        '}',
        '',
      ].join('\n'),
    }),
    bugs: [
      { id: 'floor-pages', part: 'helper', from: 'Math.ceil(total / size)', to: 'Math.floor(total / size)' },
      { id: 'skips-first-page', part: 'main', from: '(page - 1) * size', to: 'page * size' },
    ],
  },
  {
    id: 'duration',
    topic: 'parsing durations such as 2h30m',
    fnNames: ['parseDuration', 'toSeconds', 'secondsOf', 'durationToSeconds'],
    helperNames: ['unitSeconds', 'secondsPerUnit', 'unitFactor'],
    fileBases: ['duration', 'timespan', 'intervals'],
    params: 'text',
    describe: (fn) => `\`${fn}\` turns a duration such as \`1h30m\` into seconds. Units are \`d\`, \`h\`, \`m\` and \`s\`, in any number and order; text with no unit throws a \`RangeError\`.`,
    args: (rng) => {
      const units = rng.sample(['d', 'h', 'm', 's'], rng.int(1, 3)).sort((a, b) => 'dhms'.indexOf(a) - 'dhms'.indexOf(b));
      return [units.map((unit) => `${rng.int(1, 59)}${unit}`).join('')];
    },
    run(bug, text) {
      const table = { s: 1, m: 60, h: bug === 'hour-constant' ? 360 : 3600, d: 86400 };
      let total = 0;
      for (const part of text.match(/\d+[smhd]/g)) {
        const value = Number(part.slice(0, -1)) * table[part.slice(-1)];
        total = bug === 'last-unit-only' ? value : total + value;
      }
      return total;
    },
    source: ({ fn, helper }) => ({
      helper: [
        `export function ${helper}(unit) {`,
        '  const table = { s: 1, m: 60, h: 3600, d: 86400 };',
        '  if (!(unit in table)) throw new RangeError(\'unknown unit: \' + unit);',
        '  return table[unit];',
        '}',
        '',
      ].join('\n'),
      main: [
        `export function ${fn}(text) {`,
        '  const parts = text.trim().match(/\\d+[smhd]/g);',
        '  if (!parts) throw new RangeError(\'not a duration: \' + text);',
        '  let total = 0;',
        '  for (const part of parts) {',
        `    total += Number(part.slice(0, -1)) * ${helper}(part.slice(-1));`,
        '  }',
        '  return total;',
        '}',
        '',
      ].join('\n'),
    }),
    bugs: [
      { id: 'hour-constant', part: 'helper', from: 'h: 3600', to: 'h: 360' },
      { id: 'last-unit-only', part: 'main', from: 'total += Number(', to: 'total = Number(' },
    ],
  },
  {
    id: 'median',
    topic: 'the median calculation',
    fnNames: ['median', 'middleValue', 'medianOf', 'centerOf'],
    helperNames: ['sortedCopy', 'ascending', 'sortAscending'],
    fileBases: ['median', 'stats', 'averages'],
    params: 'values',
    describe: (fn) => `\`${fn}\` returns the median of a list of numbers: the middle value, or the mean of the two middle values when the count is even. An empty list gives \`null\`. The input is not modified.`,
    args: (rng) => [ints(rng, rng.int(0, 9), 1, 250)],
    run(bug, values) {
      if (values.length === 0) return null;
      const sorted = [...values].sort(bug === 'default-sort' ? undefined : (a, b) => a - b);
      const middle = Math.floor(sorted.length / 2);
      if (sorted.length % 2 === 1) return sorted[middle];
      return bug === 'upper-middle' ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
    },
    source: ({ fn, helper }) => ({
      helper: [
        `export function ${helper}(values) {`,
        '  return [...values].sort((a, b) => a - b);',
        '}',
        '',
      ].join('\n'),
      main: [
        `export function ${fn}(values) {`,
        '  if (values.length === 0) return null;',
        `  const sorted = ${helper}(values);`,
        '  const middle = Math.floor(sorted.length / 2);',
        '  if (sorted.length % 2 === 1) return sorted[middle];',
        '  return (sorted[middle - 1] + sorted[middle]) / 2;',
        '}',
        '',
      ].join('\n'),
    }),
    bugs: [
      { id: 'default-sort', part: 'helper', from: '.sort((a, b) => a - b)', to: '.sort()' },
      { id: 'upper-middle', part: 'main', from: '(sorted[middle - 1] + sorted[middle]) / 2', to: 'sorted[middle]' },
    ],
  },
  {
    id: 'slugify',
    topic: 'how URL slugs are made',
    fnNames: ['slugify', 'toSlug', 'makeSlug', 'slugOf'],
    helperNames: ['trimDashes', 'stripEdgeDashes', 'cutDashes'],
    fileBases: ['slug', 'slugs', 'urls'],
    params: 'text',
    describe: (fn) => `\`${fn}\` makes a URL slug: lower case, every run of characters other than letters and digits becomes one dash, and no dash starts or ends the slug.`,
    args: (rng) => {
      const words = rng.sample(WORDS, rng.int(1, 3));
      const edge = () => (rng.chance(0.4) ? rng.pick(SEPARATORS) : '');
      return [edge() + words.map((word, index) => (index === 0 ? word : rng.pick(SEPARATORS) + word)).join('') + edge()];
    },
    run(bug, text) {
      const lowered = text.toLowerCase().replace(bug === 'no-collapse' ? /[^a-z0-9]/g : /[^a-z0-9]+/g, '-');
      return bug === 'edge-dashes' ? lowered.replace(/^-+/, '') : lowered.replace(/^-+|-+$/g, '');
    },
    source: ({ fn, helper }) => ({
      helper: [
        `export function ${helper}(text) {`,
        '  return text.replace(/^-+|-+$/g, \'\');',
        '}',
        '',
      ].join('\n'),
      main: [
        `export function ${fn}(text) {`,
        '  const dashed = text.toLowerCase().replace(/[^a-z0-9]+/g, \'-\');',
        `  return ${helper}(dashed);`,
        '}',
        '',
      ].join('\n'),
    }),
    bugs: [
      { id: 'no-collapse', part: 'main', from: '/[^a-z0-9]+/g', to: '/[^a-z0-9]/g' },
      { id: 'edge-dashes', part: 'helper', from: 'text.replace(/^-+|-+$/g, \'\')', to: 'text.replace(/^-+/, \'\')' },
    ],
  },
];

export const domainById = (id) => DOMAINS.find((domain) => domain.id === id);
