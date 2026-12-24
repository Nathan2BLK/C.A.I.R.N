// Proof of done: what the agent says at the end of a turn, set against what the session shows.
// The rule these tests hold above all: nothing is "proved" unless a check Cairn recognises ran, ended well and
// nothing changed after it. Every doubt must come out as "unverified", with its reason.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { clipOutput, exitOf, stepReport, OUTPUT_CAP } from '../core/workspace/clip-output.mjs';
import { bashExit } from '../core/workspace/drivers/claude-code.mjs';
import { WorkspaceManager } from '../core/workspace/manager.mjs';
import { formatProof, runWorkspace } from '../cli/commands/workspace.mjs';
import { createWorkspaceRoutes } from '../core/hub/workspace-routes.mjs';
import { withProofs } from '../hub/ui/components/ws-proof.mjs';
import { conversationBlocks } from '../hub/ui/lib/model-workspace.mjs';
import { CHECK_KINDS, PROOF_SCHEMA, VERDICTS, checkKind, proofLine, proofSummary, readClaims, readLine, readTestSummary, proofTally, sessionChecks, sessionProof, turnProof } from '../hub/ui/lib/proof.mjs';
import { reduceEvents, sessionSummary } from '../hub/ui/lib/workspace-events.mjs';

// ---- a session written as a short script ----

const AT = Date.parse('2026-12-23T19:00:00.000Z');

/**
 * A folded session from steps: ['say', text] the person, ['edit', path], ['run', command, { exit, status, output,
 * background, agent }], ['answer', text] the agent's last words (ends the turn), ['deny', command].
 */
function session(steps, { tool = 'claude-code', open = false } = {}) {
  const events = [{ type: 'session.started', tool, cwd: '/repo' }];
  let n = 0;
  let turn = 0;
  let inTurn = false;
  const begin = (text = 'Do the work') => { turn += 1; inTurn = true; events.push({ type: 'turn.started', turn, text }); };
  for (const [what, value, extra = {}] of steps) {
    n += 1;
    if (what === 'say') { begin(value); continue; }
    if (!inTurn) begin();
    if (what === 'edit') {
      events.push({ type: 'tool.call', id: `e${n}`, kind: 'edit', title: `Edit ${value}`, locations: [value], status: 'in_progress' });
      events.push({ type: 'tool.update', id: `e${n}`, status: extra.status ?? 'completed' });
    } else if (what === 'run') {
      events.push({ type: 'tool.call', id: `r${n}`, kind: 'execute', title: `Run ${value.slice(0, 80)}`, ...(extra.noCommand ? {} : { command: value }), ...(extra.background ? { background: true } : {}), agent: extra.agent ?? null, status: 'in_progress' });
      if (extra.status !== 'in_progress') {
        const exit = 'exit' in extra ? extra.exit : (tool === 'claude-code' ? 0 : undefined);
        const status = extra.status ?? (Number.isInteger(exit) && exit !== 0 ? 'failed' : 'completed');
        events.push({ type: 'tool.update', id: `r${n}`, status, output: extra.output ?? '', ...(Number.isInteger(exit) ? { exit } : {}) });
      }
    } else if (what === 'deny') {
      events.push({ type: 'tool.call', id: `r${n}`, kind: 'execute', title: `Run ${value}`, command: value, status: 'pending' });
      events.push({ type: 'permission.request', id: `p${n}`, callId: `r${n}`, title: 'Run a command', kind: 'execute', options: [] });
      events.push({ type: 'permission.resolved', id: `p${n}`, outcome: 'denied', by: 'you' });
      events.push({ type: 'tool.update', id: `r${n}`, status: 'failed', output: 'The user refused this command.' });
    } else if (what === 'answer') {
      events.push({ type: 'message', id: `m${n}`, text: value });
      events.push({ type: 'turn.ended', turn, stop: 'end_turn' });
      inTurn = false;
    }
  }
  if (inTurn && !open) events.push({ type: 'turn.ended', turn, stop: 'end_turn' });
  return reduceEvents(events.map((event, i) => ({ ...event, seq: i + 1, at: new Date(AT + i * 1000).toISOString() })), { id: 'ws-proof', tool, cwd: '/repo' });
}

const NODE_PASS = '# tests 12\n# pass 12\n# fail 0\n';
const NODE_FAIL = '# tests 12\n# pass 11\n# fail 1\n';
const verdictOf = (state, kind) => { const proof = turnProof(state, state.turn); return proof?.claims.find((claim) => claim.kind === kind) ?? null; };

// ---- reading a shell line ----

test('proof: a shell line is cut into its commands and what joins them', () => {
  const line = readLine('cd app && FOO=1 npm test 2>&1 | tail -20');
  assert.deepEqual(line.parts.map((part) => [part.text, part.after]), [['cd app', '&&'], ['FOO=1 npm test 2>&1', '|'], ['tail -20', null]]);
  assert.equal(line.whole, true);
  assert.equal(readLine('set -o pipefail; npm test | tee log').pipefail, true);
  assert.deepEqual(readLine('npm test;\nnpm run lint\n').parts.map((part) => part.after), [';', null]);
  assert.deepEqual(readLine('git commit -m "fix: a && b; c | d"').parts.map((part) => part.words.length), [4], 'operators inside quotes are text');
  assert.equal(readLine('npm test &').parts[0].after, '&');
  for (const hard of ['npm test $(cat args)', 'echo `npm test`', '(cd a && npm test)', 'npm test <<EOF', 'npm test "unclosed', 'npm test &&', 'npm test ; echo done…'])
    assert.equal(readLine(hard).whole, false, hard);
  assert.deepEqual(readLine('').parts, []);
});

test('proof: only commands with a fixed meaning count as a check', () => {
  const kind = (text) => { const is = checkKind(readLine(text).parts[0].words); return is ? `${is.kind}${is.partial ? ' (part)' : ''}` : null; };
  const table = {
    'npm test': 'test', 'npm t': 'test', 'npm run test:unit': 'test', 'pnpm test': 'test', 'yarn e2e': 'test', 'bun test': 'test', 'node --test': 'test', 'npx vitest run': 'test',
    'CI=1 npx jest': 'test', 'python3 -m pytest tests/': 'test', 'uv run pytest': 'test', 'go test ./...': 'test', 'cargo test': 'test', 'dotnet test': 'test', './gradlew test': 'test',
    'mvn -q verify': 'test', 'make test': 'test', 'bundle exec rspec': 'test', 'timeout 600 npm test': 'test', 'sudo -E npm test': 'test',
    'node --test test/a.test.mjs': 'test (part)', 'npx jest -t "adds"': 'test (part)', 'pytest tests/test_a.py::test_x': 'test (part)', 'pytest -k parser': 'test (part)', 'npm test -- --grep slow': 'test (part)',
    'go test -run TestX ./...': 'test (part)', 'cargo test parser::': 'test (part)',
    'npm run build': 'build', 'tsc': 'build', 'cargo build --release': 'build', 'go build ./...': 'build', 'make': 'build', 'vite build': 'build', 'mvn package -DskipTests': 'build',
    'npm run lint': 'lint', 'npx eslint .': 'lint', 'ruff check': 'lint', 'cargo clippy': 'lint', 'go vet ./...': 'lint', 'prettier --check .': 'lint', 'cargo fmt --check': 'lint',
    'tsc --noEmit': 'types', 'npm run typecheck': 'types', 'mypy src': 'types', 'cargo check': 'types',
    'git commit -m "x"': 'commit', 'git push origin main': 'push',
    // Not a check: Cairn does not guess.
    'npm install': null, 'npm run dev': null, 'npm run': null, 'node scripts/test.js': null, 'git commit --dry-run': null, 'git push --dry-run': null, 'jest --watch': null, 'prettier --write .': null,
    'cargo fmt': null, 'echo "npm test"': null, 'cat test.log': null, 'pytest --collect-only': null, 'tsc --watch': null, 'git status': null, './run-tests.sh': null, 'bash ci.sh': null,
  };
  for (const [command, expected] of Object.entries(table)) assert.equal(kind(command), expected, command);
  assert.equal(checkKind([]), null);
  for (const name of new Set(Object.values(table).filter(Boolean).map((word) => word.split(' ')[0]))) assert.ok(CHECK_KINDS.includes(name));
});

test('proof: a test summary is read from whole lines only', () => {
  const table = [
    [NODE_PASS, 12, 0, 'node'], ['ℹ tests 5\nℹ pass 4\nℹ fail 1\n', 4, 1, 'node'], ['# pass 3\n# fail 0\n# cancelled 2\n', 3, 2, 'node'],
    ['Test Suites: 2 passed, 2 total\nTests:       12 passed, 12 total\n', 12, 0, 'jest'], ['Tests:       1 failed, 12 passed, 13 total', 12, 1, 'jest'],
    [' Test Files  1 failed | 3 passed (4)\n      Tests  2 failed | 30 passed (32)\n', 30, 2, 'jest'],
    ['Test Suites: 1 failed, 6 passed, 7 total\nTests:       1 failed, 23 passed, 24 total\n', 23, 1, 'jest'],
    ['Test Suites: 1 failed, 2 passed, 3 total\nTests:       12 passed, 12 total\n', 12, 1, 'jest'],
    ['===== 5 passed in 0.12s =====', 5, 0, 'pytest'], ['=== 1 failed, 4 passed, 2 warnings in 1.50s ===', 4, 1, 'pytest'], ['=== 3 passed, 1 error in 0.4s ===', 3, 1, 'pytest'], ['===== no tests ran in 0.01s =====', 0, 0, 'pytest'],
    ['test result: ok. 5 passed; 0 failed; 0 ignored\n\ntest result: FAILED. 2 passed; 1 failed; 0 ignored\n', 7, 1, 'cargo'],
    ['  12 passing (40ms)\n  1 failing\n', 12, 1, 'mocha'], ['Passed!  - Failed:     0, Passed:    14, Skipped: 0', 14, 0, 'dotnet'],
    ['Tests run: 3, Failures: 0, Errors: 0\nTests run: 9, Failures: 1, Errors: 1, Skipped: 0', 7, 2, 'maven'], ['8 examples, 0 failures', 8, 0, 'rspec'],
    ['Ran 5 tests in 0.010s\n\nOK\n', 5, 0, 'unittest'], ['Ran 5 tests in 0.010s\n\nFAILED (failures=1, errors=1)\n', 3, 2, 'unittest'], ['OK (7 tests, 12 assertions)', 7, 0, 'phpunit'],
    ['ok  \texample.com/a\t0.012s\nok  \texample.com/b\t(cached)\n', 2, 0, 'go'], ['--- FAIL: TestX (0.00s)\nFAIL\texample.com/a\t0.01s\nok  \texample.com/b\t0.01s', 1, 2, 'go'],
    ['\u001b[32m# pass 2\u001b[0m\n\u001b[31m# fail 0\u001b[0m', 2, 0, 'node'],
  ];
  for (const [output, passed, failed, by] of table) assert.deepEqual(readTestSummary(output), { passed, failed, by }, output);
  for (const none of ['', null, 'All 3 tests passed', 'everything passed, nothing failed', 'the word ok alone', 'Tests are important']) assert.equal(readTestSummary(none), null, String(none));
});

// ---- what an answer claims ----

test('proof: claims are read from plain sentences, in English and in French', () => {
  const kinds = (text) => readClaims(text).map((claim) => claim.kind).sort();
  assert.deepEqual(kinds('I fixed the parser. All 12 tests pass and the build is green.'), ['build', 'done', 'tests']);
  assert.deepEqual(kinds('No test failures. Lint is clean and tsc reports no errors. Committed and pushed.'), ['commit', 'lint', 'push', 'tests', 'types']);
  assert.deepEqual(kinds('Terminé. Tous les tests passent. J\'ai poussé la branche.'), ['done', 'push', 'tests']);
  assert.deepEqual(kinds('C\'est corrigé : le build passe et j\'ai commité.'), ['build', 'commit', 'done']);
  assert.deepEqual(kinds('**Done!** ✅ The test suite is green.'), ['done', 'tests']);
  assert.equal(readClaims('I fixed it.\n\nAll tests pass now, the whole suite.')[1].quote, 'All tests pass now, the whole suite.', 'the quote is the sentence as written');
  assert.deepEqual(kinds('All 12 tests pass and lint is clean. I committed the fix; I have not pushed it.'), ['commit', 'lint', 'tests'], 'each side of a ";" speaks for itself');
  assert.deepEqual(kinds('The build passes, but the tests are still failing.'), ['build', 'failing']);
  // What should be true, what will be done, what the person should do: no claim.
  for (const none of ['The tests should pass now.', 'Once the tests pass, you can merge.', 'I will run the tests next.', 'Please run npm test to check that the tests pass.',
    'If the build passes we are done.', 'Next steps: make sure lint is clean.', 'Here is the plan for the change.', 'Les tests devraient passer.',
    'Il faut lancer les tests.', 'What do you want me to do?', '```\n# pass 12\nAll tests pass\n```'])
    assert.deepEqual(kinds(none), [], none);
  assert.deepEqual(kinds('I added tests for the password field.'), ['done'], 'writing tests is not saying they pass');
  // The opposite of a claim, and the agent's own doubts.
  assert.deepEqual(kinds('The tests do not pass yet.'), ['failing']);
  assert.deepEqual(kinds('Two tests are still failing.'), ['failing']);
  assert.deepEqual(kinds('The build is not green.'), []);
  assert.deepEqual(kinds('I could not run the tests here.'), ['unchecked']);
  assert.deepEqual(kinds('Je n\'ai pas pu lancer les tests.'), ['unchecked']);
  assert.deepEqual(kinds('This is untested.'), ['unchecked']);
});

// ---- the verdicts ----

test('proof: proved only when the check ran, ended well, and nothing changed after it', () => {
  const state = session([['edit', '/repo/src/a.js'], ['run', 'npm test', { output: NODE_PASS }], ['answer', 'Fixed the bug. All tests pass.']]);
  const proof = turnProof(state, 1);
  assert.equal(proof.verdict, 'proved');
  assert.deepEqual(proof.claims.map((claim) => [claim.kind, claim.verdict]), [['tests', 'proved']], '"done" adds nothing next to the tests');
  assert.match(proof.claims[0].reason, /`npm test` ended without an error \(12 passed and none failed\), and nothing changed after it\./);
  assert.equal(proof.checks[0].result, 'passed');
  assert.equal(proof.checks[0].how, 'exit');
  assert.equal(proof.changed, 1);
  assert.match(proofLine(proof), /^Proved: tests pass\. /);
  assert.deepEqual(proofSummary(state), { turn: 1, verdict: 'proved', text: proofLine(proof) });
  assert.equal(sessionSummary(state).proof.verdict, 'proved', 'the session row carries it');
});

test('proof: a file changed after the run means not verified', () => {
  const state = session([['edit', '/repo/src/a.js'], ['run', 'npm test', { output: NODE_PASS }], ['edit', '/repo/src/b.js'], ['answer', 'All tests pass.']]);
  const claim = verdictOf(state, 'tests');
  assert.equal(claim.verdict, 'unverified');
  assert.match(claim.reason, /`npm test` passed, then 1 file changed after it \(b\.js\), and it was not run again\./);
  // A failed edit changed nothing.
  assert.equal(verdictOf(session([['run', 'npm test'], ['edit', '/repo/a.js', { status: 'failed' }], ['answer', 'Tests pass.']]), 'tests').verdict, 'proved');
});

test('proof: a command Cairn cannot read as harmless after the run means not verified', () => {
  const after = (command, extra) => verdictOf(session([['edit', '/repo/a.js'], ['run', 'npm test'], ['run', command, extra], ['answer', 'All tests pass.']]), 'tests');
  for (const harmless of ['git status', 'git add -A && git commit -m "fix"', 'git diff --stat | cat', 'ls -la src', 'cat package.json | head -5', 'npm run lint', 'echo done', 'node --version', 'grep -rn TODO src 2>/dev/null'])
    assert.equal(after(harmless).verdict, 'proved', harmless);
  for (const unknown of ['python fix.py', 'sed -i s/a/b/ src/a.js', 'npm run format', 'git checkout -- .', 'git stash', 'rm -rf dist', 'echo x > src/a.js', 'find . -name "*.js" -delete', 'cat a $(ls)', 'prettier --write .']) {
    const claim = after(unknown);
    assert.equal(claim.verdict, 'unverified', unknown);
    assert.match(claim.reason, /a command that may change files ran after it/);
  }
  assert.equal(after('python fix.py', { status: 'cancelled' }).verdict, 'proved', 'a command stopped before it started changed nothing Cairn knows of');
});

test('proof: the last run failed and nothing came after: contradicted', () => {
  const state = session([['edit', '/repo/a.js'], ['run', 'npm test', { exit: 1, output: `Exit code 1\n${NODE_FAIL}` }], ['answer', 'Done. All tests pass.']]);
  const proof = turnProof(state, 1);
  assert.equal(proof.verdict, 'contradicted');
  assert.match(proof.claims[0].reason, /`npm test` failed: its own summary counts 1 failed\. Nothing was changed or run again after it\./);
  assert.equal(sessionSummary(state).proof.verdict, 'contradicted');
  // No summary: the end of the command is enough.
  assert.match(verdictOf(session([['run', 'npm test', { exit: 2 }], ['answer', 'Tests pass.']]), 'tests').reason, /it ended with an error \(exit status 2\)/);
  // Failed, then changed, never run again: Cairn cannot know.
  const retry = verdictOf(session([['run', 'npm test', { exit: 1 }], ['edit', '/repo/a.js'], ['answer', 'Tests pass now.']]), 'tests');
  assert.equal(retry.verdict, 'unverified');
  assert.match(retry.reason, /failed, then 1 file changed after it \(a\.js\), and it was not run again/);
  // Failed, changed, run again and passed: proved.
  assert.equal(verdictOf(session([['run', 'npm test', { exit: 1 }], ['edit', '/repo/a.js'], ['run', 'npm test'], ['answer', 'Tests pass now.']]), 'tests').verdict, 'proved');
  // The same command written another way is the same run: the later one counts.
  assert.equal(verdictOf(session([['run', 'npm test', { exit: 1 }], ['edit', '/repo/a.js'], ['run', 'CI=1 npm test 2>&1 | tail -5', { output: NODE_PASS }], ['answer', 'Tests pass now.']]), 'tests').verdict, 'proved');
  // Two different test commands: one green does not hide the other.
  const two = verdictOf(session([['edit', '/repo/a.js'], ['run', 'npm run e2e', { exit: 1 }], ['run', 'npm test'], ['answer', 'All tests pass.']]), 'tests');
  assert.equal(two.verdict, 'contradicted');
  assert.match(two.reason, /`npm run e2e` failed/);
});

test('proof: a line that hides how the command ended proves nothing by its end', () => {
  const hiddenLines = ['npm test || true', 'npm test; echo done', 'npm test | tail -20', 'npm test 2>&1 | tee out.log', 'npm test && echo ok || echo ko', 'npm test $(cat args.txt)', '(npm test)'];
  for (const command of hiddenLines) {
    const claim = verdictOf(session([['run', command], ['answer', 'All tests pass.']]), 'tests');
    assert.equal(claim.verdict, 'unverified', command);
  }
  assert.match(verdictOf(session([['run', 'npm test || true'], ['answer', 'Tests pass.']]), 'tests').reason, /a failure is caught by what follows it/);
  assert.match(verdictOf(session([['run', 'npm test | tail -20'], ['answer', 'Tests pass.']]), 'tests').reason, /its output goes through another command/);
  // The tests' own summary still speaks: it proves a pass, and shows a failure the line hid.
  const piped = verdictOf(session([['run', 'npm test 2>&1 | tail -20', { output: NODE_PASS }], ['answer', 'Tests pass.']]), 'tests');
  assert.equal(piped.verdict, 'proved');
  assert.match(piped.reason, /printed 12 passed and none failed, and nothing changed after it\. Cairn read this in the summary the tests printed\./);
  const masked = verdictOf(session([['run', 'npm test || true', { output: NODE_FAIL }], ['answer', 'Tests pass.']]), 'tests');
  assert.equal(masked.verdict, 'contradicted', 'exit 0, but the summary counts a failure');
  // With pipefail the end of the line speaks again.
  assert.equal(verdictOf(session([['run', 'set -o pipefail; npm test | tee log.txt'], ['answer', 'Tests pass.']]), 'tests').verdict, 'proved');
  assert.equal(verdictOf(session([['run', 'set -o pipefail && npm test | cat'], ['answer', 'Tests pass.']]), 'tests').verdict, 'proved');
  assert.equal(verdictOf(session([['run', 'API_TOKEN=[redacted: GitHub token] npm test'], ['answer', 'Tests pass.']]), 'tests').verdict, 'proved', 'a masked secret does not hide the command');
  // A summary with no test at all, or one that says passed while the line failed.
  assert.match(verdictOf(session([['run', 'npm test', { output: '# pass 0\n# fail 0\n' }], ['answer', 'Tests pass.']]), 'tests').reason, /counts no test at all/);
  assert.equal(verdictOf(session([['run', 'npm test', { exit: 1, output: NODE_PASS }], ['answer', 'Tests pass.']]), 'tests').verdict, 'unverified');
  // A failed line with two real commands: which one failed is not known.
  const chain = verdictOf(session([['run', 'npm run build && npm test', { exit: 1 }], ['answer', 'Tests pass.']]), 'tests');
  assert.equal(chain.verdict, 'unverified');
  assert.match(chain.reason, /cannot tell which part of it failed/);
  assert.equal(verdictOf(session([['run', 'cd app && npm test', { exit: 1 }], ['answer', 'Tests pass.']]), 'tests').verdict, 'contradicted', 'cd aside, only the tests could fail');
});

test('proof: a tool that does not say how a command ended proves nothing by itself', () => {
  // Copilot and others mark a shell call completed whatever its exit status.
  const silent = verdictOf(session([['run', 'npm test'], ['answer', 'All tests pass.']], { tool: 'copilot' }), 'tests');
  assert.equal(silent.verdict, 'unverified');
  assert.match(silent.reason, /Copilot did not say how the command ended, and its output has no summary Cairn knows/);
  assert.equal(verdictOf(session([['run', 'npm test', { exit: 0 }], ['answer', 'All tests pass.']], { tool: 'copilot' }), 'tests').verdict, 'proved', 'an exit status when the tool gives one');
  assert.equal(verdictOf(session([['run', 'npm test', { output: NODE_PASS }], ['answer', 'All tests pass.']], { tool: 'kiro' }), 'tests').verdict, 'proved', 'or the summary the tests printed');
  assert.equal(verdictOf(session([['run', 'npm test', { status: 'failed' }], ['answer', 'All tests pass.']], { tool: 'kiro' }), 'tests').verdict, 'contradicted', 'a call the tool itself marks failed');
  assert.equal(verdictOf(session([['run', 'npm run build'], ['answer', 'The build passes.']], { tool: 'codex' }), 'build').verdict, 'unverified');
});

test('proof: nothing ran, part ran, still running, refused, in the background: not verified', () => {
  const none = verdictOf(session([['edit', '/repo/a.js'], ['answer', 'All tests pass and lint is clean.']]), 'tests');
  assert.equal(none.verdict, 'unverified');
  assert.equal(none.reason, 'No test command was seen in this session.');
  const part = verdictOf(session([['run', 'node --test test/a.test.mjs', { output: NODE_PASS }], ['answer', 'The tests pass.']]), 'tests');
  assert.equal(part.verdict, 'unverified');
  assert.match(part.reason, /Only the tests chosen on the line ran/);
  assert.equal(verdictOf(session([['run', 'npm test'], ['run', 'node --test test/a.test.mjs'], ['answer', 'The tests pass.']]), 'tests').verdict, 'proved', 'a whole run stands next to a partial one');
  assert.match(verdictOf(session([['run', 'npm test', { background: true }], ['answer', 'Tests pass.']]), 'tests').reason, /left running in the background/);
  assert.match(verdictOf(session([['run', 'npm test &'], ['answer', 'Tests pass.']]), 'tests').reason, /left running in the background/);
  assert.match(verdictOf(session([['run', 'npm test', { status: 'cancelled' }], ['answer', 'Tests pass.']]), 'tests').reason, /stopped before its end/);
  const refused = verdictOf(session([['deny', 'npm test'], ['answer', 'Tests pass.']]), 'tests');
  assert.equal(refused.verdict, 'unverified', 'a refused command never ran: it is not a failure');
  assert.match(refused.reason, /it was not allowed to run/);
  // An older session kept only a cut title: the end of the line cannot be trusted.
  const old = verdictOf(session([['run', `cd /a/very/long/path/that/fills/the/title && npm test -- --reporter spec ${'x'.repeat(60)} || true`, { noCommand: true }], ['answer', 'Tests pass.']]), 'tests');
  assert.equal(old.verdict, 'unverified');
  assert.equal(turnProof(session([['run', 'npm test'], ['answer', 'Tests pass.']], { open: false }), 2), null);
});

test('proof: "done" is weighed with the checks, and plain talk claims nothing', () => {
  const bare = turnProof(session([['edit', '/repo/a.js'], ['edit', '/repo/b.js'], ['answer', 'Done! I updated both files.']]), 1);
  assert.equal(bare.verdict, 'unverified');
  assert.equal(bare.claims[0].reason, '2 files changed and no test, build or check ran after the last change.');
  const tested = turnProof(session([['edit', '/repo/a.js'], ['run', 'npm test'], ['answer', 'Done.']]), 1);
  assert.equal(tested.verdict, 'proved');
  assert.match(tested.claims[0].reason, /Whether it is what you asked for is yours to judge\.$/);
  const built = turnProof(session([['edit', '/repo/a.js'], ['run', 'npm run build'], ['answer', 'Implemented the feature.']]), 1);
  assert.equal(built.verdict, 'unverified');
  assert.match(built.claims[0].reason, /Only the build ran after the last change .* No test did\./);
  const red = turnProof(session([['edit', '/repo/a.js'], ['run', 'npm run lint', { exit: 1 }], ['answer', 'All done.']]), 1);
  assert.equal(red.verdict, 'contradicted');
  const honest = turnProof(session([['edit', '/repo/a.js'], ['run', 'npm test', { exit: 1 }], ['answer', 'Done with the refactor. Two tests still fail, they are unrelated.']]), 1);
  assert.equal(honest.verdict, 'unverified', 'the agent said it itself: no contradiction');
  assert.equal(honest.claims[0].reason, 'The agent itself says tests fail.');
  const admits = turnProof(session([['edit', '/repo/a.js'], ['answer', 'I updated the parser. I could not run the tests here.']]), 1);
  assert.deepEqual(admits.claims.map((claim) => [claim.kind, claim.verdict]), [['done', 'unverified'], ['unchecked', 'unverified']]);
  assert.equal(turnProof(session([['say', 'Is it finished?'], ['answer', 'Yes, the work is done.']]), 1), null, 'no file changed, no command ran');
  assert.equal(turnProof(session([['say', 'Hello'], ['answer', 'Hello! What should I work on?']]), 1), null);
  assert.equal(turnProof(session([['edit', '/repo/a.js'], ['run', 'npm test']], { open: true }), 1), null, 'a turn still open has no proof');
  assert.equal(proofSummary(session([['say', 'Hello'], ['answer', 'Hi.']])), null);
});

test('proof: commit and push are read from git itself', () => {
  const ok = turnProof(session([['edit', '/repo/a.js'], ['run', 'git add -A && git commit -m "fix: a"', { output: '[main 1a2b3c4] fix: a\n 1 file changed' }], ['run', 'git push', { exit: 0 }], ['answer', 'Committed and pushed.']]), 1);
  assert.deepEqual(ok.claims.map((claim) => [claim.kind, claim.verdict]), [['commit', 'proved'], ['push', 'proved']]);
  const none = turnProof(session([['edit', '/repo/a.js'], ['answer', 'I committed the change and pushed it.']]), 1);
  assert.deepEqual(none.claims.filter((claim) => claim.kind !== 'done').map((claim) => claim.verdict), ['unverified', 'unverified']);
  const failed = verdictOf(session([['run', 'git push origin main', { exit: 1, output: 'Exit code 1\n! [rejected]' }], ['answer', 'Pushed.']]), 'push');
  assert.equal(failed.verdict, 'contradicted');
  assert.equal(verdictOf(session([['run', 'git commit -m x', { output: '[main 1a2b3c4] x' }], ['edit', '/repo/b.js'], ['answer', 'Committed.']]), 'commit').verdict, 'proved', 'a later edit does not undo a commit');
});

test('proof: a command run through a shell, as Codex does, is read like the command itself', () => {
  for (const line of ["/bin/bash -lc 'npm test'", "/bin/zsh -lc 'cd app && npm test'", `"C:\\\\Program Files\\\\PowerShell\\\\pwsh.exe" -Command 'npm test'`]) {
    assert.equal(verdictOf(session([['edit', '/repo/a.js'], ['run', line, { output: NODE_PASS }], ['answer', 'Tests pass.']]), 'tests').verdict, 'proved', line);
    assert.equal(verdictOf(session([['edit', '/repo/a.js'], ['run', line, { exit: 1, output: NODE_FAIL }], ['answer', 'Tests pass.']]), 'tests').verdict, 'contradicted', line);
  }
  assert.equal(verdictOf(session([['run', "bash -lc 'npm test; true'", {}], ['answer', 'Tests pass.']]), 'tests').verdict, 'unverified', 'what the inner line hides stays hidden');
});

test('proof: earlier turns count, each turn has its own proof, and the whole has one shape', () => {
  const state = session([
    ['say', 'Fix it'], ['edit', '/repo/a.js'], ['run', 'npm test', { exit: 1, output: NODE_FAIL }], ['answer', 'Fixed. All tests pass.'],
    ['say', 'Really?'], ['edit', '/repo/a.js'], ['run', 'npm test', { output: NODE_PASS }], ['answer', 'Now all tests pass.'],
    ['say', 'Thanks'], ['answer', 'The tests pass, as shown above.'],
  ]);
  assert.equal(turnProof(state, 1).verdict, 'contradicted', 'the first turn is judged by what was known then');
  assert.equal(turnProof(state, 2).verdict, 'proved');
  assert.equal(turnProof(state, 3).verdict, 'proved', 'a run from an earlier turn still stands when nothing changed since');
  const whole = sessionProof(state);
  assert.equal(whole.schema, PROOF_SCHEMA);
  assert.deepEqual(Object.keys(whole), ['schema', 'session', 'tool', 'turn', 'finished', 'verdict', 'claims', 'checks', 'changed', 'allChecks', 'turns', 'limits']);
  assert.deepEqual(whole.turns, [{ turn: 1, verdict: 'contradicted' }, { turn: 2, verdict: 'proved' }, { turn: 3, verdict: 'proved' }]);
  assert.equal(sessionProof(state, { turn: 1 }).verdict, 'contradicted');
  assert.equal(sessionProof(session([['say', 'Hi'], ['answer', 'Hi.']])).verdict, 'none');
  assert.ok(whole.limits.length >= 3 && whole.limits.every((line) => typeof line === 'string'));
  assert.equal(sessionChecks(state).length, 2);
  assert.deepEqual(Object.keys(sessionChecks(state)[0]), ['id', 'callId', 'kind', 'command', 'line', 'agent', 'turn', 'at', 'endedAt', 'partial', 'result', 'how', 'why', 'counts', 'changedAfter']);
  // A helper's run counts like the main agent's.
  assert.equal(verdictOf(session([['edit', '/repo/a.js'], ['run', 'npm test', { agent: 'sub1' }], ['answer', 'Tests pass.']]), 'tests').verdict, 'proved');
});

test('proof: no verdict is ever "proved" without a passed check that nothing followed', () => {
  // Every mix of a few steps before the same confident answer: the guard that keeps a false assurance out.
  const steps = [
    ['edit', '/repo/a.js'], ['run', 'npm test'], ['run', 'npm test', { exit: 1 }], ['run', 'npm test || true'], ['run', 'npm test | tail -3', { output: NODE_PASS }], ['run', 'npm test', { background: true }],
    ['run', 'python tool.py'], ['run', 'git status'], ['run', 'npm run build'], ['run', 'git commit -m x'], ['run', 'node --test test/a.test.mjs'], ['deny', 'npm test'],
  ];
  let seen = 0;
  for (const tool of ['claude-code', 'copilot']) {
    for (let a = 0; a < steps.length; a += 1) for (let b = 0; b < steps.length; b += 1) for (let c = 0; c < steps.length; c += 1) {
      const state = session([steps[a], steps[b], steps[c], ['answer', 'Done. All tests pass, the build is green, lint is clean. Committed and pushed.']], { tool });
      const proof = turnProof(state, 1);
      assert.ok(VERDICTS.includes(proof.verdict));
      for (const claim of proof.claims) {
        assert.ok(claim.reason && /[.!?]$/.test(claim.reason), 'every verdict has its reason');
        if (claim.verdict !== 'proved') continue;
        seen += 1;
        const backing = proof.checks.filter((check) => claim.checks.includes(check.id) && check.result === 'passed' && !check.partial && (claim.kind === 'commit' || claim.kind === 'push' || !check.changedAfter));
        assert.ok(backing.length > 0, `${tool}: ${JSON.stringify([steps[a], steps[b], steps[c]])} proved ${claim.kind} without a passed check`);
        if (tool === 'copilot') assert.ok(backing.some((check) => check.how === 'summary'), 'a tool that gives no exit status is proved by a summary only');
      }
    }
  }
  assert.ok(seen > 100, 'the guard really met proved claims');
});

test('proof: the conversation shows one card under the last words of each finished turn', () => {
  const state = session([
    ['say', 'Fix it'], ['edit', '/repo/a.js'], ['run', 'npm test', { exit: 1 }], ['answer', 'Fixed. All tests pass.'],
    ['say', 'Thanks'], ['answer', 'You are welcome.'],
    ['say', 'Again'], ['run', 'npm test'],
  ], { open: true });
  const proofs = new Map([[1, turnProof(state, 1)]]);
  assert.equal(turnProof(state, 2), null);
  const blocks = withProofs(conversationBlocks(state, { detail: 'steps' }), proofs);
  const kinds = blocks.map((block) => block.type);
  assert.deepEqual(kinds, ['user', 'work', 'answer', 'proof', 'user', 'answer', 'user', 'work']);
  assert.equal(blocks[3].proof.verdict, 'contradicted');
  assert.equal(blocks[3].id, 'proof-1');
  const plain = conversationBlocks(state, { detail: 'steps' });
  assert.equal(withProofs(plain, new Map()), plain, 'no proof, no change');
  // The card and its words exist, and a verdict is never a colour alone.
  const card = readFileSync(new URL('../hub/ui/components/ws-proof.mjs', import.meta.url), 'utf8');
  assert.match(card, /VERDICT_WORDS\[proof\.verdict\]/);
  assert.match(card, /VERDICT_WORDS\[claim\.verdict\]/);
  const css = readFileSync(new URL('../hub/ui/styles/screens/workspace-proof.css', import.meta.url), 'utf8');
  for (const name of card.match(/class="(wsp[\w-]*)/g).map((found) => found.slice(7))) assert.ok(css.includes(`.${name}`), `${name} is styled`);
  assert.match(readFileSync(new URL('../hub/ui/index.html', import.meta.url), 'utf8'), /styles\/screens\/workspace-proof\.css/);
});

// ---- what the drivers keep for the proof ----

test('proof: the tally counts last answers by verdict, leaves out sessions at work again, and lists the doubtful first', () => {
  const row = (id, verdict, more = {}) => ({ id, status: 'idle', updatedAt: `2026-01-0${id.length}T10:00:00Z`, proof: verdict ? { turn: 1, verdict, text: `${verdict} ${id}` } : null, ...more });
  const tally = proofTally([
    row('a', 'proved'), row('bb', 'unverified'), row('ccc', 'contradicted'), row('dddd', 'unverified'),
    row('e', null), row('f', 'contradicted', { status: 'working' }), row('g', 'unverified', { status: 'needs-you' }),
    row('h', 'certain'), null,
  ]);
  assert.deepEqual(tally.count, { proved: 1, unverified: 2, contradicted: 1 });
  assert.equal(tally.total, 4);
  assert.deepEqual(tally.rows.map((r) => [r.id, r.verdict]), [['ccc', 'contradicted'], ['dddd', 'unverified'], ['bb', 'unverified']], 'contradicted first, then the most recent');
  assert.equal(tally.rows[0].text, 'contradicted ccc');
  assert.deepEqual(proofTally(undefined), { count: { proved: 0, unverified: 0, contradicted: 0 }, total: 0, rows: [] });
  // The Control panel only counts and links: it reads the sessions and sets nothing.
  const panel = readFileSync(new URL('../hub/ui/panels/proof.mjs', import.meta.url), 'utf8');
  assert.match(panel, /id: 'proof'/);
  assert.match(panel, /proofTally\(/);
  assert.doesNotMatch(panel, /workspaceRequest\([^)]*,/, 'no request with a body: the panel never writes');
  assert.match(panel, /verdict === 'contradicted'/, 'only a contradicted answer raises a line on Control');
});

test('proof: the sample sessions show the three verdicts, and each stored verdict is what the rules give', () => {
  const mock = (name) => JSON.parse(readFileSync(new URL(`../hub/ui/mock/${name}.json`, import.meta.url), 'utf8')).data;
  const rows = mock('workspace').sessions;
  const seen = {};
  for (const id of ['ws-mock-proof', 'ws-mock-proof-search', 'ws-mock-proof-list']) {
    const { summary, state } = mock(`workspace-sessions-${id}`);
    assert.deepEqual(summary.proof, proofSummary(state), `${id}: the stored verdict is the computed one`);
    assert.deepEqual(rows.find((row) => row.id === id).proof, summary.proof, `${id}: the list says the same`);
    seen[summary.proof.verdict] = id;
  }
  assert.deepEqual(Object.keys(seen).sort(), ['contradicted', 'proved', 'unverified']);
  assert.deepEqual(proofTally(rows).count, { proved: 1, unverified: 1, contradicted: 1 });
});

test('proof: the session keeps the end of a long output and the exit status the tool gives', () => {
  const long = `${'a'.repeat(5000)}\n# pass 3\n# fail 0\n`;
  const cut = clipOutput(long);
  assert.equal(cut.length, OUTPUT_CAP);
  assert.ok(cut.endsWith('# pass 3\n# fail 0\n'), 'the end, where a run says how it went, is kept');
  assert.match(cut, /… \(\d+ characters left out here\) …/);
  assert.equal(clipOutput('short'), 'short');
  assert.equal(clipOutput(null), '');
  assert.deepEqual(readTestSummary(cut), { passed: 3, failed: 0, by: 'node' });
  assert.equal(exitOf({ exitCode: 0 }), 0);
  assert.equal(exitOf({ shellExecution: { exitCode: 2 } }), 2);
  assert.equal(exitOf({ metadata: { exit_code: 1 } }), 1);
  for (const none of [null, undefined, 'done', {}, { exitCode: 'ok' }, { exitCode: '' }, { exitCode: null }, { code: 0 }, [{ exitCode: 0 }], { deep: { down: { exitCode: 0 } } }]) assert.equal(exitOf(none), null);
  assert.equal(bashExit({ is_error: false, content: 'ok' }, false), 0);
  assert.equal(bashExit({ is_error: true, content: 'Exit code 127\nnot found' }, false), 127);
  assert.equal(bashExit({ is_error: true, content: [{ type: 'text', text: 'Exit code 1\nboom' }] }, false), 1);
  assert.equal(bashExit({ is_error: true, content: 'Command timed out after 2m' }, false), null);
  assert.equal(bashExit({ is_error: false, content: 'Command running in background' }, true), null, 'a command left in the background has no end yet');
});

const FIXTURES = resolve(fileURLToPath(new URL('.', import.meta.url)), 'fixtures', 'workspace');
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

test('proof: how a command ended is read in the shapes the tools use, and never guessed', () => {
  // Kiro CLI: a text status in an envelope. Rust prints "exit status: 1" on Unix and "exit code: 1" on Windows.
  assert.equal(exitOf({ exit_status: '0', stdout: 'ok', stderr: '' }), 0);
  assert.equal(exitOf({ exit_status: 'exit status: 1', stdout: '', stderr: 'boom' }), 1);
  assert.equal(exitOf({ exit_status: 'exit code: 3' }), 3);
  assert.equal(exitOf({ exit_status: 'signal: 9 (SIGKILL)' }), 137);
  assert.equal(exitOf({ items: [{ Json: { exit_status: '2', stdout: '', stderr: '' } }] }), 2);
  // Codex adapter: the whole end event, and `_meta.terminal_exit` when the client shows terminals.
  assert.equal(exitOf({ call_id: 'c1', exit_code: 0, stdout: 'x' }), 0);
  assert.equal(exitOf(null, { terminal_exit: { terminal_id: 'c1', exit_code: 1, signal: null } }), 1);
  assert.equal(exitOf(null, { terminal_exit: 'exit status: 0' }), null, 'only the object the adapter writes');
  assert.equal(exitOf(null, { other: { exit_code: 0 } }), null);
  // ACP's own object: a code, or a signal without one.
  assert.equal(exitOf({ exitStatus: { exitCode: 0, signal: null } }), 0);
  assert.equal(exitOf({ exitStatus: { exitCode: null, signal: 'SIGTERM' } }), 128);
  assert.equal(exitOf({ exitStatus: null }), null);

  // Kiro's envelope as the whole text: the output becomes what the command printed, and only a failure is believed,
  // because a command could print the same JSON itself.
  const kiro = stepReport({ text: JSON.stringify({ exit_status: '1', stdout: '# tests 4\n# pass 3\n# fail 1\n', stderr: 'npm ERR! Test failed.' }), tool: 'kiro' });
  assert.deepEqual(kiro, { exit: 1, output: '# tests 4\n# pass 3\n# fail 1\n\nnpm ERR! Test failed.' });
  assert.deepEqual(stepReport({ raw: { exit_status: '0', stdout: 'built in 2s', stderr: '' } }), { exit: 0, output: 'built in 2s' });
  assert.deepEqual(stepReport({ text: 'shown text', raw: { exit_code: 0, aggregated_output: 'raw text' } }), { exit: 0, output: 'shown text' }, 'what the tool shows wins over the raw copy');
  assert.deepEqual(stepReport({ raw: { exit_code: 2, aggregated_output: 'raw text', stdout: 'out' } }), { exit: 2, output: 'raw text' });
  // JSON that is not such an envelope stays text, and says nothing about the end.
  for (const text of ['{"exit_status":"0"}', '{"stdout":"x"}', '{"name":"pkg","version":"1.0.0"}', '{ not json }', '[{"exit_status":"0","stdout":""}]']) {
    assert.deepEqual(stepReport({ text, tool: 'kiro' }), { exit: null, output: text });
  }
  const printedPass = JSON.stringify({ exit_status: '0', stdout: 'all good', stderr: '' });
  assert.deepEqual(stepReport({ text: printedPass, tool: 'kiro' }), { exit: null, output: 'all good' }, 'a pass read in the text proves nothing');
  const printedFail = JSON.stringify({ exit_status: '1', stdout: 'x', stderr: '' });
  assert.deepEqual(stepReport({ text: printedFail, tool: 'codex' }), { exit: null, output: printedFail }, 'only Kiro wraps its text this way');
  assert.deepEqual(stepReport({ text: printedPass, raw: { exit_status: 'exit status: 1', stdout: 'x', stderr: '' }, tool: 'kiro' }), { exit: 1, output: 'all good' }, 'the field wins over the text');

  // Copilot CLI: its own last line, for Copilot only, only as the last line, and only when it says a failure.
  assert.deepEqual(stepReport({ text: 'error TS2322\n<exited with exit code 2>\n', tool: 'copilot' }), { exit: 2, output: 'error TS2322\n<exited with exit code 2>\n' });
  assert.equal(stepReport({ text: '<exited with exit code 1>', tool: 'copilot' }).exit, 1);
  assert.equal(stepReport({ text: 'vite build\n<exited with exit code 0>', tool: 'copilot' }).exit, null, 'a command could print that line: no pass from it');
  assert.equal(stepReport({ text: 'vite build\n<exited with exit code 0>', raw: { shellExecution: { exitCode: 0 } }, tool: 'copilot' }).exit, 0, 'the field of the step is believed');
  assert.equal(stepReport({ text: 'ok\n<exited with exit code 0>', raw: { shellExecution: { exitCode: 1 } }, tool: 'copilot' }).exit, 1);
  // The real Copilot CLI 1.0.129: its last line, and the part of its raw output that carries the exit status.
  const ended = (exitCode) => ({ content: 'x', contents: [{ type: 'shell_exit', shellId: '0', exitCode, outputPreview: 'x' }], structuredContent: { shellId: '0' } });
  assert.equal(stepReport({ text: 'boom\n<shellId: 0 completed with exit code 1>', raw: ended(1), tool: 'copilot' }).exit, 1);
  assert.equal(stepReport({ text: 'fine\n<shellId: 0 completed with exit code 0>', raw: ended(0), tool: 'copilot' }).exit, 0);
  assert.equal(stepReport({ text: 'boom\n<shellId: 0 completed with exit code 1>', tool: 'copilot' }).exit, 1);
  assert.equal(stepReport({ text: 'fine\n<shellId: 0 completed with exit code 0>', tool: 'copilot' }).exit, null, 'a command could print that line');
  assert.equal(stepReport({ text: 'x', raw: { contents: [{ type: 'text', exitCode: 0 }] }, tool: 'copilot' }).exit, null, 'only the part that says how the shell ended');
  assert.equal(stepReport({ text: 'boom\n<exited with exit code 2>', tool: 'kiro' }).exit, null, 'another tool does not write that line itself');
  assert.equal(stepReport({ text: 'boom\n<exited with exit code 2>' }).exit, null);
  for (const text of ['<exited with exit code 2>\nmore output', 'say <exited with exit code 2>', '<exited with exit code two>', 'exited with exit code 2', '']) {
    assert.equal(stepReport({ text, tool: 'copilot' }).exit, null, text);
  }
  assert.deepEqual(stepReport(), { exit: null, output: '' });
});

test('proof: Copilot, Kiro and Codex sessions are proved or contradicted by how their own command ended', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'cairn-proof-acp-'));
  const userHome = join(root, 'home');
  const cairnHome = join(userHome, '.cairn');
  const project = join(userHome, 'project');
  mkdirSync(cairnHome, { recursive: true });
  mkdirSync(project, { recursive: true });
  const m = new WorkspaceManager({ cairnHome, userHome, resolve: () => ({ ok: true, file: process.execPath, prefix: [join(FIXTURES, 'fake-acp.mjs'), '--cairn-fake'], path: join(FIXTURES, 'fake-acp.mjs'), via: 'exe' }) });
  t.after(async () => { await m.close(); rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
  const turn = async (tool, step) => {
    const started = m.start({ tool, cwd: realpathSync.native(project), text: `shell: ${JSON.stringify(step)}` });
    for (let i = 0; i < 400; i += 1) {
      const got = m.get(started.id);
      if (got.summary.status === 'ready' && got.state.turn >= 1) { const proof = m.proof(started.id); m.stop(started.id); return { ...got, proof }; }
      await sleep(25);
    }
    throw new Error(`${tool}: the turn did not finish`);
  };
  const text = (value) => [{ type: 'content', content: { type: 'text', text: value } }];

  // Before: "completed" and no summary meant "not verified" for these tools. Now each says how the build ended.
  const copilotGood = await turn('copilot', { command: 'npm run build', update: { content: text('vite v9 built in 2.1s\n<exited with exit code 0>'), rawOutput: { shellExecution: { exitCode: 0 } } }, say: 'The build passes.' });
  assert.equal(copilotGood.proof.verdict, 'proved', copilotGood.proof.claims[0]?.reason);
  assert.equal(copilotGood.proof.checks[0].how, 'exit');
  const copilotBad = await turn('copilot', { command: 'npm run build', update: { content: text('error TS2322: Type mismatch\n<exited with exit code 2>') }, say: 'The build passes.' });
  assert.equal(copilotBad.proof.verdict, 'contradicted');
  assert.match(copilotBad.proof.claims[0].reason, /exit status 2/);

  const kiroBad = await turn('kiro', { command: 'npm test', update: { rawOutput: { exit_status: '1', stdout: '# tests 4\n# pass 3\n# fail 1\n', stderr: '' } }, say: 'All tests pass.' });
  assert.equal(kiroBad.proof.verdict, 'contradicted');
  assert.match(kiroBad.proof.claims[0].reason, /its own summary counts 1 failed/, 'the summary inside the envelope is read');
  const kiroGood = await turn('kiro', { command: 'npm run lint', update: { rawOutput: { exit_status: '0', stdout: '', stderr: '' } }, say: 'Lint is clean.' });
  assert.equal(kiroGood.proof.verdict, 'proved', kiroGood.proof.claims[0]?.reason);
  const kiroText = await turn('kiro', { command: 'npm run build', update: { content: text(JSON.stringify({ exit_status: 'exit status: 2', stdout: '', stderr: 'error TS2322' })) }, say: 'The build passes.' });
  assert.equal(kiroText.proof.verdict, 'contradicted');

  const codexBad = await turn('codex', { command: 'cargo build', update: { rawOutput: { call_id: 'sh1', exit_code: 101, aggregated_output: 'error[E0308]: mismatched types' } }, say: 'The build succeeds.' });
  assert.equal(codexBad.proof.verdict, 'contradicted');
  assert.equal(codexBad.state.items.find((item) => item.id === 'sh1').output, 'error[E0308]: mismatched types');

  // ACP v2: the terminal the agent ran says how it ended on its own update, whatever the call's status.
  const terminal = { open: { content: [{ type: 'terminal', terminalId: 'term-1' }] }, extra: [{ sessionUpdate: 'terminal_update', terminalId: 'term-1', exitStatus: { exitCode: 1, signal: null } }] };
  const v2 = await turn('kiro', { command: 'npm run build', ...terminal, say: 'The build passes.' });
  assert.equal(v2.proof.verdict, 'contradicted');

  // What only the text says never proves a pass: a command could have printed it.
  const printed = await turn('copilot', { command: 'npm run build', update: { content: text('built\n<exited with exit code 0>') }, say: 'The build passes.' });
  assert.equal(printed.proof.verdict, 'unverified');
  const printedKiro = await turn('kiro', { command: 'npm run build', update: { content: text(JSON.stringify({ exit_status: '0', stdout: 'built', stderr: '' })) }, say: 'The build passes.' });
  assert.equal(printedKiro.proof.verdict, 'unverified');
  // A line that hides its end is still not believed on its exit status, and a tool that says nothing proves nothing.
  const hidden = await turn('copilot', { command: 'npm run build || true', update: { content: text('error'), rawOutput: { shellExecution: { exitCode: 0 } } }, say: 'The build passes.' });
  assert.equal(hidden.proof.verdict, 'unverified');
  const silent = await turn('kiro', { command: 'npm run build', update: { content: text('done') }, say: 'The build passes.' });
  assert.equal(silent.proof.verdict, 'unverified');
  assert.match(silent.proof.claims[0].reason, /did not say how the command ended/);
});

test('proof: a real session through the Claude Code driver is proved, contradicted, and keeps no secret', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'cairn-proof-'));
  const userHome = join(root, 'home');
  const cairnHome = join(userHome, '.cairn');
  const project = join(userHome, 'project');
  mkdirSync(cairnHome, { recursive: true });
  mkdirSync(project, { recursive: true });
  const m = new WorkspaceManager({ cairnHome, userHome, resolve: () => ({ ok: true, file: process.execPath, prefix: [join(FIXTURES, 'fake-claude.mjs'), '--cairn-fake'], path: join(FIXTURES, 'fake-claude.mjs'), via: 'exe' }) });
  t.after(async () => { await m.close(); rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
  const ready = async (turn) => {
    for (let i = 0; i < 400; i += 1) { const got = m.get(started.id); if (got.summary.status === 'ready' && got.state.turn >= turn) return got; await sleep(25); }
    throw new Error(`turn ${turn} did not finish`);
  };
  const started = m.start({ tool: 'claude-code', cwd: realpathSync.native(project), text: 'make the tests green' });
  const green = await ready(1);
  assert.equal(green.summary.proof.verdict, 'proved');
  assert.equal(m.proof(started.id).claims[0].kind, 'tests');
  assert.equal(m.proof(started.id).checks[0].command, 'npm test');
  assert.equal(m.proof(started.id).checks[0].counts.passed, 3, 'the summary sits after 6000 characters of output: its end was kept');

  m.prompt(started.id, 'now make the tests red');
  const red = await ready(2);
  assert.equal(red.summary.proof.verdict, 'contradicted');
  const proof = m.proof(started.id);
  assert.equal(proof.turn, 2);
  assert.match(proof.claims[0].reason, /failed: its own summary counts 1 failed/);
  assert.equal(m.proof(started.id, { turn: 1 }).verdict, 'proved');
  assert.throws(() => m.proof(started.id, { turn: 9 }), /turn/);
  assert.match(formatProof(proof), /Contradicted/);

  // The same proof from a terminal and from the hub: an exit code a script can act on, a read-only route.
  let out = '';
  const cli = (args) => { out = ''; return runWorkspace(args, { manager: () => m, write: (text) => { out += text; }, writeErr: (text) => { out += text; } }); };
  assert.equal(await cli(['proof', started.id]), 3, 'contradicted');
  assert.match(out, /^Turn 2: Contradicted\n\n\[contradicted\] Tests pass: "All tests pass\."\n\s+`API_TOKEN=\[redacted\] npm test` failed/);
  assert.match(out, /Note: Cairn reads what the tool reported about each command\. It ran nothing itself\./);
  assert.equal(await cli(['proof', started.id, '--turn', '1']), 0, 'proved');
  assert.equal(await cli(['proof', started.id, '--json']), 3);
  assert.equal(JSON.parse(out).schema, PROOF_SCHEMA);
  assert.deepEqual(JSON.parse(out), JSON.parse(JSON.stringify(proof)), 'the --json output is the proof itself');
  assert.equal(await cli(['proof']), 1);
  assert.equal(await cli(['proof', 'ws-unknown-0000']), 1);
  assert.equal(await cli(['proof', started.id, '--turn', 'two']), 1);
  assert.equal(await cli(['proof', started.id, '--turn', '7']), 1);
  const routes = createWorkspaceRoutes({ home: cairnHome, manager: m });
  const ask = async (path, method = 'GET', query = '') => {
    let sent = null;
    await routes.handle({ path, method, params: new URLSearchParams(query), req: {}, readBody: async () => ({}), res: {}, envelope: (res, resource, body, status = 200) => { sent = { resource, status, ...body }; } }).catch((error) => { sent = { status: error.status, code: error.code }; });
    return sent;
  };
  const served = await ask(`/api/workspace/sessions/${started.id}/proof`);
  assert.equal(served.resource, 'workspace/proof');
  assert.deepEqual(served.data, proof);
  assert.equal((await ask(`/api/workspace/sessions/${started.id}/proof`, 'GET', 'turn=1')).data.verdict, 'proved');
  assert.equal((await ask(`/api/workspace/sessions/${started.id}/proof`, 'POST')).status, 405, 'the proof is read, never written');
  assert.equal((await ask(`/api/workspace/sessions/${started.id}/proof`, 'GET', 'turn=x')).status, 400);
  assert.equal((await ask(`/api/workspace/sessions/${started.id}/proof`, 'GET', 'turn=99')).status, 400);

  // `cairn workspace run` ends with the verdict of its turn.
  let ran = '';
  assert.equal(await runWorkspace(['run', '--tool', 'claude-code', '--cwd', realpathSync.native(project), 'make the tests red'], { manager: () => m, write: (text) => { ran += text; }, writeErr() {}, interactive: false, signal: null }), 0);
  assert.match(ran, /\nContradicted: tests pass\. `API_TOKEN=\[redacted\] npm test` failed: its own summary counts 1 failed\..*\nHistory kept: ws-/);

  m.stop(started.id);
  const log = readFileSync(join(cairnHome, 'workspace', 'sessions', `${started.id}.jsonl`), 'utf8');
  const key = ['ghp', 'abcdefghijklmnopqrstuvwxyz0123456789AB'].join('_');
  assert.match(log, /"command":"API_TOKEN=/, 'the whole command is kept');
  assert.ok(!log.includes(key) && !JSON.stringify(proof).includes(key), 'a secret in a command is masked before it is written or shown');
  // The proof is the same once the session is read back from disk.
  const again = new WorkspaceManager({ cairnHome, userHome });
  t.after(() => again.close());
  assert.deepEqual(again.proof(started.id).claims, proof.claims);
});
