// Which model for this task: advice comes from enough of the person's own tasks, or there is none.
import test from 'node:test';
import assert from 'node:assert/strict';
globalThis.location ??= { search: '', hash: '' };
globalThis.matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
const { atLeast, modelAdvice, modelRecord } = await import('../hub/ui/lib/model-advice.mjs');

const choices = ['default', 'fable', 'opus', 'sonnet', 'haiku', 'opusplan'].map((value) => ({ value, name: value }));
const claude = { id: 'claude-code', name: 'Claude Code', options: [{ id: 'model', category: 'model', value: 'default', choices }] };
const copilot = { id: 'copilot', name: 'Copilot CLI', options: [{ id: 'model', category: 'model', value: 'auto', choices: [{ value: 'auto' }, { value: 'gpt-6.2-sol' }] }] };
let n = 0;
const task = (model, verdict, { title = 'Fix the total of the page', cost = null, tool = 'claude-code', status = 'ended', asked = model } = {}) => {
  n += 1;
  return { id: `s${n}`, tool, status, title, model: asked, context: { model: `claude-${model}-5-6` }, usage: { costUsd: cost }, proof: verdict ? { verdict } : null, updatedAt: `2026-12-2${n % 4}T10:00:00Z` };
};
const many = (count, ...args) => Array.from({ length: count }, () => task(...args));
const ask = (sessions, extra = {}) => modelAdvice({ text: 'Fix the crash when the list is empty', tool: claude, value: 'opus', tools: [claude, copilot], sessions, ...extra });

test('record: one finished task is one line of evidence; open tasks, unchecked kinds and unknown models are left out', () => {
  const rows = modelRecord([...many(6, 'sonnet', 'proved', { cost: 0.2 }), task('sonnet', 'contradicted', { cost: 9 }), task('sonnet', 'unverified'), task('sonnet', 'proved', { status: 'working' }),
    task('sonnet', null), task('opus', 'proved', { title: 'Why is the list empty?' }), task('mystery', 'proved'), null]);
  assert.deepEqual(rows.map((r) => [r.kind, r.name, r.proved, r.contradicted, r.unverified, r.judged, r.cost, r.says]), [['fix', 'Sonnet', 6, 1, 1, 7, 0.2, 'does']]);
  assert.deepEqual(modelRecord(undefined), []);
});

test('too few tasks never speak: the bound is what must hold, not the share seen', () => {
  assert.equal(atLeast(0, 0), 0);
  assert.ok(atLeast(4, 4) > 0.6 && atLeast(5, 6) < 0.6 && atLeast(12, 13) > atLeast(6, 7));
  assert.equal(ask(many(4, 'sonnet', 'proved')), null, 'four out of four is not enough');
  assert.equal(ask([...many(5, 'sonnet', 'proved'), task('sonnet', 'contradicted')]), null);
  assert.equal(ask(many(30, 'sonnet', 'unverified')), null, 'not verified says nothing, for or against');
});

test('lighter: the cheapest model that already does this kind of work, with both prices when both are known', () => {
  const history = [...many(6, 'sonnet', 'proved', { cost: 0.14 }), ...many(3, 'opus', 'proved', { cost: 0.8 })];
  const advice = ask(history);
  assert.deepEqual([advice.id, advice.option, advice.value, advice.label, advice.keep], ['lighter', 'model', 'sonnet', 'Use Sonnet', 'Keep Opus']);
  assert.match(advice.body, /^With it, 6 of your 6 fixes that a check could judge were proved done\. A task costs about \$0\.14, against \$0\.80 with Opus\./);
  assert.equal(ask([...history, ...many(5, 'haiku', 'proved')]).value, 'haiku');
  assert.equal(ask(history, { value: 'sonnet' }), null, 'already chosen');
  assert.equal(ask(history, { text: 'Add tests for the page' }), null, 'another kind of task');
  assert.equal(ask(history, { text: 'Fix it' }), null, 'too short to tell');
  assert.equal(ask(history.map((s) => ({ ...s, tool: 'copilot' }))), null, 'another tool is another record');
  assert.doesNotMatch(ask(many(6, 'sonnet', 'proved', { cost: 0.14 })).body, /\$/, 'no price of the other one, no comparison');
});

test('a tool default is read from what its last sessions really used, never guessed', () => {
  const history = many(6, 'sonnet', 'proved');
  assert.equal(ask(history, { value: null }), null);
  assert.equal(ask([...history, task('opus', null, { asked: null })], { value: null }).value, 'sonnet');
});

test('stronger: only when the chosen model keeps being contradicted, and it says what is not known', () => {
  const bad = [...many(3, 'sonnet', 'contradicted'), ...many(3, 'sonnet', 'proved')];
  const advice = ask(bad, { value: 'sonnet' });
  assert.deepEqual([advice.id, advice.value], ['stronger', 'opus']);
  assert.match(advice.body, /^3 of your 6 fixes .* too few of your tasks used it/);
  assert.match(ask([...bad, ...many(5, 'opus', 'proved')], { value: 'sonnet' }).body, /With Opus, 5 of your 5/);
  assert.equal(ask([...bad, ...many(6, 'haiku', 'proved')], { value: 'sonnet' }).value, 'opus', 'never lighter while it fails');
  assert.equal(ask(many(5, 'fable', 'contradicted'), { value: 'fable' }), null, 'nothing stronger is offered');
});

test('your own side by side choices come first, across tools, and only when they are clear', () => {
  const pair = { kind: 'fix', clear: true, a: { id: 'claude-code|opus', name: 'Claude Code, Opus', kept: 0 }, b: { id: 'copilot|gpt-6.2-sol', name: 'Copilot CLI, Sol', kept: 7 } };
  const history = many(6, 'sonnet', 'proved');
  const advice = ask(history, { past: [pair] });
  assert.deepEqual([advice.id, advice.tool, advice.option, advice.value], ['kept', 'copilot', 'model', 'gpt-6.2-sol']);
  assert.match(advice.body, /kept its result 7 times and the one of Claude Code, Opus never\./);
  assert.equal(ask(history, { past: [{ ...pair, clear: false }] }).id, 'lighter');
  assert.equal(ask(history, { past: [{ ...pair, kind: 'write' }] }).id, 'lighter');
  assert.equal(ask([], { past: [pair], tools: [claude] }), null, 'a tool that is gone is not offered');
  assert.equal(ask([], { past: [{ ...pair, b: { ...pair.b, id: 'copilot|retired-model' } }] }), null, 'nor a model that is gone');
});
