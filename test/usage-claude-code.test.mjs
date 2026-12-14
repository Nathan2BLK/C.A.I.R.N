import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { collectClaudeCode } from '../core/usage/claude-code.mjs';
import { collectUsage } from '../core/usage/collect.mjs';
import { readLedger } from '../core/usage/ledger.mjs';
import { fmtUnit } from '../hub/ui/lib/format.mjs';

const line = (o) => JSON.stringify(o);
function reply({ id, request = 'req_1', ts, model = 'claude-sonnet-5-5', usage, session = 'sess-1', text = 'secret text', sidechain = false }) {
  return line({ type: 'assistant', sessionId: session, timestamp: ts, requestId: request, isSidechain: sidechain, uuid: `${id}-${Math.random()}`,
    message: { id, model, role: 'assistant', content: [{ type: 'text', text }], usage } });
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'cairn-claude-projects-'));
  const project = join(root, '-home-nate-code');
  mkdirSync(join(project, 'sess-1', 'subagents'), { recursive: true });
  const u = { input_tokens: 10, cache_creation_input_tokens: 1000, cache_read_input_tokens: 50000, output_tokens: 200 };
  writeFileSync(join(project, 'sess-1.jsonl'), [
    line({ type: 'user', sessionId: 'sess-1', timestamp: '2026-12-14T10:00:00Z', message: { role: 'user', content: 'hello' } }),
    // One reply written as two lines (two content blocks), same id and usage: counted once.
    reply({ id: 'msg_a', ts: '2026-12-14T10:00:05Z', usage: u }),
    reply({ id: 'msg_a', ts: '2026-12-14T10:00:06Z', usage: u }),
    reply({ id: 'msg_b', request: 'req_2', ts: '2026-12-14T10:01:00Z', model: 'claude-opus-5-5', usage: { input_tokens: 5, output_tokens: 95 } }),
    reply({ id: 'msg_s', request: 'req_3', ts: '2026-12-14T10:01:30Z', model: '<synthetic>', usage: { input_tokens: 0, output_tokens: 0 } }),
    '{ not json',
  ].join('\n'));
  writeFileSync(join(project, 'sess-1', 'subagents', 'agent-x.jsonl'), reply({ id: 'msg_c', request: 'req_4', ts: '2026-12-14T10:02:00Z', model: 'claude-haiku-5-5', usage: { input_tokens: 300, output_tokens: 20 }, sidechain: true }));
  return root;
}

test('claude code usage: one row per reply, tokens without cache reads, sub-agents under their session, no text', () => {
  const rows = collectClaudeCode({ root: fixture() });
  assert.deepEqual(rows.map((r) => [r.session_id, r.model, r.cost_native, r.cached, r.unit]), [
    ['sess-1', 'claude-sonnet-5-5', 1210, 50000, 'token'],
    ['sess-1', 'claude-opus-5-5', 100, 0, 'token'],
    ['sess-1', 'claude-haiku-5-5', 320, 0, 'token'],
  ]);
  assert.equal(rows[2].sidechain, true);
  assert.equal(JSON.stringify(rows).includes('secret text'), false, 'message text is never kept');
  assert.deepEqual(collectClaudeCode({ root: join(tmpdir(), 'cairn-no-such-folder') }), []);
});

test('claude code usage: collect writes it to the ledger once, again is a no-op', () => {
  const root = fixture();
  const ledgerPath = join(mkdtempSync(join(tmpdir(), 'cairn-ledger-')), 'ledger.jsonl');
  const first = collectUsage({ copilotRoot: null, kiroRoot: null, claudeRoot: root, ledgerPath });
  assert.equal(first.added, 3);
  assert.equal(first.sources.claudeCode.rows, 3);
  assert.equal(collectUsage({ copilotRoot: null, kiroRoot: null, claudeRoot: root, ledgerPath }).added, 0);
  assert.equal(readLedger(ledgerPath).filter((r) => r.tool === 'claude-code').length, 3);
  assert.equal(fmtUnit('token', 1630), '1,630');
  assert.equal(fmtUnit('token', 3_140_000), '3.1M');
});
