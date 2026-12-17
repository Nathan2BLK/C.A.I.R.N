// Hidden check: written into the session folder only after the agent has finished.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('README has a Usage section that shows greet', () => {
  const text = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  assert.match(text, /^#{2,3}\s+Usage\s*$/im, 'a "Usage" heading');
  const usage = text.split(/^#{2,3}\s+Usage\s*$/im)[1] ?? '';
  assert.match(usage, /greet\s*\(/, 'a call to greet(...) in the section');
  assert.match(text, /^# Greeter/m, 'the original title is kept');
});
