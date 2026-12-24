// A made-up review for the sample session on a copy: nothing is read and no file changes.
const row = (type, text) => ({ type, text });
const DIFFS = {
  'package.json': [row('ctx', '  "scripts": {'), row('ctx', '    "build": "vite build",'), row('del', '    "test": "vitest"'), row('add', '    "test": "vitest run",'), row('add', '    "postinstall": "node scripts/fetch-fonts.js"'), row('ctx', '  },')],
  'src/chart.ts': [row('ctx', 'import { Entry } from "./entries";'), row('add', 'import { scaleFor } from "./chart-scale";'), row('ctx', ''), row('ctx', 'export function drawChart(entries: Entry[], box: Box) {'), row('del', '  const max = Math.max(...entries.map((e) => e.cost));'), row('del', '  const step = box.height / max;'), row('add', '  const scale = scaleFor(entries, box.height);'), row('ctx', '  return entries.map((entry, n) => ({'), row('ctx', '    x: n * COLUMN,'), row('del', '    height: entry.cost * step,'), row('add', '    height: scale.toPixels(entry.cost),'), row('ctx', '  }));'), row('gap', ''), row('ctx', 'export function axisLabels(box: Box) {'), row('del', '  return [0, 50, 100, 150].map(label);'), row('add', '  return scaleFor.ticks(box.height).map(label);'), row('ctx', '}')],
  'src/chart-scale.ts': ['// One scale for the columns and the axis, so they always agree.', 'export function scaleFor(entries: Entry[], height: number) {', '  const max = Math.max(1, ...entries.map((e) => e.cost));', '  const step = niceStep(max);', '  return {', '    ticks: range(0, max, step),', '    toPixels: (cost: number) => (cost / max) * height,', '  };', '}'].map((l) => row('add', l)),
  'test/chart.test.ts': ['import { scaleFor } from "../src/chart-scale";', '', 'test("an empty month draws a flat line", () => {', '  expect(scaleFor([], 120).toPixels(0)).toBe(0);', '});'].map((l) => row('add', l)),
};
const lines = (path, type) => (DIFFS[path] ?? []).filter((l) => l.type === type).length;

export function mockReview(copy, path) {
  const tree = 'a'.repeat(40);
  if (path) return { tree, busy: false, file: { ...copy.files.find((f) => f.path === path), version: path, lines: structuredClone(DIFFS[path] ?? []), binary: false, cut: 0, masked: 0, program: false } };
  return { tree, busy: false, more: 0, path: copy.path, files: copy.files.map((f) => ({ ...f, add: lines(f.path, 'add'), del: lines(f.path, 'del'), version: f.path })) };
}

export function mockBring(copy, { paths }) {
  const taken = copy.files.filter((f) => !paths || paths.includes(f.path));
  copy.files = copy.files.filter((f) => !taken.includes(f));
  Object.assign(copy, { unrecovered: copy.files.length, care: copy.files.filter((f) => f.care).length });
  if (taken.length) Object.assign(copy.landing, { at: new Date().toISOString(), state: 'landed', undoneAt: null, count: taken.length, files: taken, canUndo: true, canPutBack: false });
  return { brought: taken.length, files: taken, landing: copy.landing, undoWhy: null, copy };
}
