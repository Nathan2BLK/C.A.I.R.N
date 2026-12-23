// The message box and the conversation above it: one gesture sends one message, a refused message never erases
// what was written since, and the newest line stays in view.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MAX_MESSAGE, messageStart, putBack, sendGate, tooLongNote } from '../hub/ui/lib/unsent.mjs';
import { MAX_TEXT_IN } from '../core/workspace/manager.mjs';

const read = (path) => readFileSync(new URL(`../hub/ui/${path}`, import.meta.url), 'utf8');

test('three quick Enters send the message once; another text, or the same one later, goes through', async () => {
  const gate = sendGate();
  const sent = [];
  let finish;
  const send = (text) => gate(text, () => { sent.push(text); return new Promise((ok) => { finish = ok; }); });
  const first = send('hello');
  assert.equal(send('hello'), false);
  assert.equal(send('hello'), false);
  assert.deepEqual(sent, ['hello']);
  send('and this'); // written while the first is still leaving
  assert.deepEqual(sent, ['hello', 'and this']);
  finish(true);
  const again = sendGate();
  await again('hello', async () => true);
  let count = 0;
  await again('hello', async () => { count += 1; });
  assert.equal(count, 1, 'the same words can be sent again once the first are gone');
  void first;
});

test('a message that failed can be sent again', async () => {
  const gate = sendGate();
  await assert.rejects(gate('x', async () => { throw new Error('no network'); }));
  assert.equal(await gate('x', async () => 'sent'), 'sent');
});

test('a message that did not leave comes back above what was written since', () => {
  assert.equal(putBack('first', ''), 'first');
  assert.equal(putBack('first', '  '), 'first');
  assert.equal(putBack('first', 'second'), 'first\n\nsecond');
});

test('the conversation follows its last line without a glide, and a held Enter sends nothing more', () => {
  const src = read('components/ws-conversation.mjs');
  assert.match(src, /scrollTo\(\{ top: el\.scrollHeight, behavior: 'instant' \}\)/);
  assert.doesNotMatch(src, /scrollTop = el\.scrollHeight/);
  assert.match(src, /if \(!e\.repeat\) send\(\)/);
  assert.match(read('styles/screens/workspace.css'), /\.wsc-list > li:nth-last-child\(n \+ 40\) \{ content-visibility: auto/);
});

test('Create: the request can be written before any AI tool has the agents, only the coach waits', () => {
  const src = read('components/create-coach.mjs');
  const box = src.slice(src.indexOf('id="cr-ask-text"'), src.indexOf('chips=${chips}'));
  assert.doesNotMatch(box, /\n\s*disabled=\$\{!tools\.length\}/);
  assert.match(box, /disabled: !draft\.can \|\| !tools\.length/);
});

test('a message too long to leave says so before it is sent, with the limit the server applies', () => {
  assert.equal(MAX_MESSAGE, MAX_TEXT_IN);
  assert.equal(tooLongNote('x'.repeat(MAX_MESSAGE)), null);
  assert.match(tooLongNote('x'.repeat(215_000)), /^Too long: 215,000 characters, 100,000 at most\./);
});

test('a pasted log shows its beginning in the conversation, an ordinary message all of it', () => {
  assert.equal(messageStart('hello\nyou'), null);
  assert.equal(messageStart('line\n'.repeat(30)), null, 'a few lines over is not worth a click');
  assert.equal(messageStart('line\n'.repeat(6000)).split('\n').length, 24);
  assert.ok(messageStart('x'.repeat(90_000)).length <= 3001);
  assert.doesNotMatch(messageStart(`${'x'.repeat(2999)}${'🚀'.repeat(3000)}`), /[\ud800-\udbff](?![\udc00-\udfff])/, 'never half an emoji');
});
