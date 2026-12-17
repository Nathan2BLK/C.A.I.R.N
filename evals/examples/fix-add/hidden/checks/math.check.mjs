// Hidden check: written into the session folder only after the agent has finished.
import assert from 'node:assert/strict';
import test from 'node:test';
import { add } from '../src/math.mjs';

test('add adds two numbers', () => {
  assert.equal(add(2, 3), 5);
  assert.equal(add(-1, 1), 0);
  assert.equal(add(0.5, 0.25), 0.75);
});
