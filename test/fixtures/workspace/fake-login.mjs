#!/usr/bin/env node
// A scripted agent CLI for sign-in tests: `whoami`, `auth status`, `login`, `logout`, and ACP's session/new.
// State is a file ($FAKE_SIGNIN): "in" or "out". $FAKE_LOGIN picks what a login does: ok | fail | stay | wait.
import { readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

if (!process.argv.includes('--cairn-fake')) process.exit(0);
const args = process.argv.slice(process.argv.indexOf('--cairn-fake') + 1).join(' ');
const file = process.env.FAKE_SIGNIN;
let state = 'out';
try { state = readFileSync(file, 'utf8'); } catch { /* no file yet: signed out */ }
const how = process.env.FAKE_LOGIN ?? 'ok';

if (args.startsWith('whoami')) {
  if (process.env.FAKE_STATUS === 'odd') { process.stderr.write('service unavailable\n'); process.exit(3); }
  process.stdout.write(state === 'in' ? '{"accountType":"BuilderId","email":"someone@example.com"}\n' : '{"account":null}\n');
  process.exit(state === 'in' ? 0 : 1);
} else if (args === 'auth status') {
  process.stdout.write(`${JSON.stringify({ loggedIn: state === 'in' }, null, 2)}\n`);
  process.exit(state === 'in' ? 0 : 1);
} else if (args === 'logout') {
  writeFileSync(file, 'out');
} else if (args.startsWith('login') || args === 'auth login') {
  if (state === 'in') { process.stderr.write('error: Already logged in, please logout with kiro-cli logout first\n'); process.exit(1); }
  process.stdout.write('\u001b[?25lConfirm the following code in the browser\nCode: ABCD-EFGH\n\nOpen this URL: https://example.com/device?user_code=ABCD-EFGH\n');
  if (how === 'fail') { process.stderr.write(`Warning: something\nerror: Failed to open browser ${['gho', 'x'.repeat(30)].join('_')}\n`); process.exit(1); }
  if (how === 'wait') setInterval(() => {}, 1000);
  else setTimeout(() => { if (how === 'ok') writeFileSync(file, 'in'); process.exit(0); }, 300);
} else {
  const out = (value) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...value })}\n`);
  createInterface({ input: process.stdin }).on('line', (line) => {
    const { id, method } = JSON.parse(line);
    if (method === 'initialize') out({ id, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { close: {} } } } });
    else if (method === 'session/new') out(state === 'in' ? { id, result: { sessionId: 's1' } } : { id, error: { code: -32000, message: 'Authentication required' } });
    else out({ id, result: {} });
  }).on('close', () => process.exit(0));
}
