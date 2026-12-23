// A made-up comparison for the sample data mode, so the side by side page can be tried: keep, pick files, undo,
// check. Nothing runs and no file changes. The shapes are those of core/workspace/compare.mjs.
import { fileRows, pastChoices } from './model-ws-compare.mjs';

const FOLDER = 'C:\\Users\\you\\code\\trail-notes';
const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
const lines = (text) => text.split('\n').map((row) => ({ type: row[0] === '+' ? 'add' : row[0] === '-' ? 'del' : 'ctx', text: row.slice(1) }));

const DIFFS = {
  'src/distance.ts': {
    a: lines(' export function total(points: Point[]) {\n   let sum = 0;\n-  for (let i = 0; i < points.length; i++) {\n+  for (let i = 0; i < points.length - 1; i++) {\n     sum += step(points[i], points[i + 1]);\n   }\n   return sum;\n }'),
    b: lines('-export function total(points: Point[]) {\n-  let sum = 0;\n-  for (let i = 0; i < points.length; i++) {\n-    sum += step(points[i], points[i + 1]);\n-  }\n-  return sum;\n-}\n+export const total = (points: Point[]) =>\n+  points.slice(1).reduce((sum, p, i) => sum + step(points[i], p), 0);'),
  },
  'test/distance.test.ts': { b: lines("+test('a walk of two legs', () => {\n+  assert.equal(total([[0, 0], [3, 4], [3, 10]]), 11);\n+});\n+\n+test('a single point is no distance', () => {\n+  assert.equal(total([[0, 0]]), 0);\n+});") },
  'CHANGELOG.md': { a: lines(' ## Next\n+- Distances are right again for walks of two points or more.'), b: lines(' ## Next\n+- Distances are right again for walks of two points or more.') },
  'package.json': { b: lines(' "scripts": {\n-  "test": "node --test"\n+  "test": "node --test test/"\n }') },
};
const count = (rows, type) => rows.filter((row) => row.type === type).length;
const filesOf = (key) => Object.entries(DIFFS).filter(([, v]) => v[key]).map(([path, v]) => ({ path, change: count(v[key], 'ctx') || count(v[key], 'del') ? 'changed' : 'added', care: path === 'package.json' ? 'steers' : undefined,
  oid: path === 'CHANGELOG.md' ? 'same' : `${key}-${path}`, pending: true, add: count(v[key], 'add'), del: count(v[key], 'del'), binary: false }));

const run = (key, tool, name, extra) => ({ key, tool, name, agent: null, model: null, modelName: null, usedModel: null, options: {}, session: null, tries: 1, error: null, gone: false, status: 'ready', live: false, working: false, signedOut: false,
  turnError: false, cut: false, problem: null, asks: 0, touched: 0, calls: 9, turns: 1, copy: `ws-mock-${key}`, copyPath: null, exists: true, known: true, why: null, more: 0, ignored: 0, unrecovered: 0, later: false, facts: null, check: null, files: filesOf(key), ...extra });

let current = {
  id: 'cmp-mock-distance', at: ago(12), kind: 'fix', folder: FOLDER, level: 'edits', copies: true, decision: null, base: '0'.repeat(40),
  task: 'Fix the total distance: it is NaN as soon as a walk has two points.\nAdd a test if there is none.', check: null, checkMinutes: 10, working: false, live: false,
  runs: [
    run('a', 'claude-code', 'Claude Code', { usedModel: 'Opus', ms: 96_000, waitedMs: 0, usage: { costUsd: 0.31 }, counted: { inputTokens: 18_200, outputTokens: 2_900 },
      answer: 'The loop read one point too far: `points[i + 1]` does not exist for the last point.\n\nI stopped the loop one step earlier. The rest of the function is unchanged. **There was no test for this**; I did not add one.' }),
    run('b', 'kiro', 'Kiro CLI', { ms: 174_000, waitedMs: 41_000, usage: null, counted: {},
      answer: 'Fixed. The sum now walks over the *legs* of the route instead of its points, so it cannot run past the end.\n\n- Rewrote `total` with `reduce`\n- Added two tests: two legs, and a single point\n- `npm test` only looks in `test/` now' }),
  ],
};
const old = (id, days, kind, task, a, b, whole) => ({ id, at: ago(days * 1440), kind, folder: FOLDER, level: 'edits', copies: true, task, runs: [a, b].map((tool, n) => ({ key: 'ab'[n], tool, model: null, modelName: null, status: 'ended', working: false, asks: 0, copy: false, check: null })),
  decision: whole ? { at: ago(days * 1440), whole, picks: [], none: false, prefer: false, landing: null, undone: false } : { at: ago(days * 1440), whole: null, picks: [], none: true, prefer: false, landing: null, undone: false } });
const PAST = [old('cmp-mock-units', 2, 'fix', 'The unit switch forgets my choice after a reload', 'claude-code', 'kiro', 'b'), old('cmp-mock-export', 5, 'build', 'Add a GPX export to the walk page', 'claude-code', 'copilot', 'a'), old('cmp-mock-names', 9, 'tidy', 'Rename the route helpers so they read the same everywhere', 'copilot', 'kiro', null)];

const view = () => ({ ...current, files: fileRows(current.runs) });
const setPending = (chosen, pending) => { current = { ...current, runs: current.runs.map((r) => ({ ...r, files: r.files.map((f) => (chosen.some((c) => c.run === r.key && c.path === f.path) ? { ...f, pending } : f)) })) }; };

function keep({ picks, confirm }, refuse) {
  const chosen = picks.flatMap((pick) => current.runs.find((r) => r.key === pick.run).files.filter((f) => f.pending && (!pick.paths || pick.paths.includes(f.path))).map((f) => ({ run: pick.run, ...f })));
  const care = chosen.filter((f) => f.care);
  if (care.length && !confirm) throw refuse(409, 'copy_needs_look', `1 file in this work can run commands or change how your tools behave once in your folder: ${care[0].path}. Look at it first, then confirm to bring everything back. Nothing was changed in your folder.`);
  setPending(chosen, false);
  const whole = picks.length === 1 && current.runs.find((r) => r.key === picks[0].run).files.every((f) => !f.pending) ? picks[0].run : null;
  const landing = { id: 'ld-mock-compare', at: new Date().toISOString(), state: 'landed', undoneAt: null, count: chosen.length, files: chosen.map(({ path, change }) => ({ path, change })), source: FOLDER, canUndo: true, canPutBack: false };
  current = { ...current, chosen, decision: { at: landing.at, whole, picks: picks.map((p) => ({ run: p.run, count: chosen.filter((f) => f.run === p.run).length })), none: false, prefer: false, landing, undone: false } };
  return chosen.length;
}

/** Undo or put back the made-up landing. Null when it is not the one of the comparison. */
export function mockCompareLanding(id, step) {
  if (current.decision?.landing?.id !== id) return null;
  const undone = step === 'undo';
  setPending(current.chosen, undone);
  current = { ...current, decision: { ...current.decision, undone, landing: { ...current.decision.landing, state: undone ? 'undone' : 'landed', undoneAt: undone ? new Date().toISOString() : null, canUndo: !undone, canPutBack: undone } } };
  return current.decision.landing;
}

/** Answers /api/workspace/comparisons... `refuse(status, code, message)` makes the error to throw. */
export function mockComparisons(path, body, refuse) {
  const [clean, query] = path.split('?');
  const [, id, verb] = clean.match(/comparisons(?:\/([^/]+))?(?:\/([^/]+))?$/) ?? [];
  if (!id && body?.preview) return { preview: true, compare: true, copies: body.level !== 'plan', cwd: body.cwd ?? FOLDER, chat: !body.cwd, level: body.level, runs: body.runs.map((r) => ({ tool: r.tool, name: { 'claude-code': 'Claude Code', copilot: 'GitHub Copilot CLI', kiro: 'Kiro CLI', codex: 'Codex' }[r.tool] ?? r.tool, agent: r.agent ?? null, command: { 'claude-code': 'claude -p --input-format stream-json', kiro: 'kiro-cli acp', copilot: 'copilot --acp --stdio' }[r.tool] ?? 'codex-acp', warnings: ['Sample data: nothing starts on this laptop.'] })) };
  if (!id && body) return { comparison: view() };
  if (!id) { const comparisons = [view(), ...PAST]; return { comparisons, past: pastChoices(comparisons) }; }
  if (id !== current.id) throw refuse(404, 'unknown_comparison', 'Sample data: only the first comparison opens.');
  if (verb === 'file') {
    const file = new URLSearchParams(query).get('path');
    return { path: file, versions: Object.fromEntries(Object.entries(DIFFS[file] ?? {}).map(([key, rows]) => [key, { change: current.runs.find((r) => r.key === key).files.find((f) => f.path === file).change, care: null, lines: rows, binary: false, cut: 0, masked: false }])) };
  }
  let brought;
  if (verb === 'keep') brought = keep(body, refuse);
  else if (verb === 'decide' && body.kind) current = { ...current, kind: body.kind };
  else if (verb === 'decide') current = { ...current, decision: { at: new Date().toISOString(), whole: null, picks: [], none: true, prefer: false, landing: null, undone: false } };
  else if (verb === 'check') current = { ...current, check: { command: body.command, running: false, at: new Date().toISOString() }, runs: current.runs.map((r) => ({ ...r, check: { status: 'passed', code: 0, ms: r.key === 'a' ? 2100 : 2400, step: null, output: `Sample data: "${body.command}" was not run.`, touched: [], touchedCount: 0 } })) };
  else if (verb) throw refuse(409, 'sample', 'Sample data: no session or copy changes here.');
  return { comparison: view(), ...(brought === undefined ? {} : { comparison: { ...view(), brought } }) };
}
