// The Learning panel's words (hub/ui/lib/model-learning.mjs) on the sample the interface ships.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { learningModel, learningSignal, saidLine, skippedLine } from '../hub/ui/lib/model-learning.mjs';

const sample = JSON.parse(readFileSync(new URL('../hub/ui/mock/learning.json', import.meta.url), 'utf8')).data;

test('learning panel: proposals, reminders and doubts in plain words', () => {
  const model = learningModel(sample);
  assert.deepEqual(model.waiting.map(({ word, repeated }) => [word, repeated]), [['You corrected this', true], ['How you like it', false], ['You decided', false]]);
  assert.equal(model.waiting[0].said, 'Said 3 times in 2 sessions, in Claude Code and Copilot, project web-shop');
  assert.equal(model.active, 1, 'a changed note does not count as coming back');
  assert.equal(model.toConfirm, 1);
  assert.match(model.reminders[1].why, /waits for your yes/);
  assert.equal(model.reminders[1].canTurnOn, true);
  assert.equal(model.skipped, 'Left out of the last look: 1 that held a password or a key, 4 long or pasted.');
  assert.deepEqual(model.types.map(({ label }) => label), ['Decision', 'Gotcha', 'Procedure', 'Concept', 'Reference']);
});

test('learning panel: one signal at most, what waits for the person first, nothing when all is quiet', () => {
  assert.deepEqual(learningSignal(learningModel(sample)), { tone: 'attention', text: '3 things you told your AI tools wait for your yes' });
  assert.equal(learningSignal(learningModel({ waiting: sample.waiting.slice(0, 1) })).text, '1 thing you told your AI tools waits for your yes');
  assert.deepEqual(learningSignal(learningModel({ doubts: sample.doubts })), { tone: 'warn', text: '1 note may be out of date' });
  assert.equal(learningSignal(learningModel(null)), null);
});

test('learning panel: said once, and nothing left out', () => {
  assert.equal(saidLine({ times: 1, sessions: 1, tools: ['kiro'], projects: [] }), 'Said once, in Kiro');
  assert.equal(saidLine({ times: 2, sessions: 1, tools: [], projects: ['a', 'b'] }), 'Said 2 times, projects a, b');
  assert.equal(skippedLine({ skipped: { secret: 0, pasted: 0, instructions: 0 } }), null);
  assert.equal(skippedLine(null), null);
});
