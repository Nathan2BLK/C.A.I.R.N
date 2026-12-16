import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { previewSetup, resultSetup, supportResult, verifyModel } from '../hub/ui/lib/model-setup.mjs';

const mock = (name) => JSON.parse(readFileSync(new URL(`../hub/ui/mock/actions/${name}.json`, import.meta.url), 'utf8')).data;

test('uninstall preview: only the tool asked for, grouped per folder, edited files kept and said', () => {
  const d = previewSetup('uninstall', { plan: mock('uninstall').preview.plan }, { tool: 'claude-code' });
  const paths = d.groups.flatMap((g) => g.items.map((i) => i.path));
  assert.ok(paths.length > 0 && paths.every((p) => p.includes('.claude') || p.includes('.cairn')), paths.join(', '));
  assert.ok(d.groups.some((g) => g.title === 'Claude Code'), 'Claude Code paths get a titled group');
  assert.equal(d.skipped.length, 0, 'a copilot file kept is not listed for Claude Code');
  assert.match(d.summary, /Claude Code/);
  const copilot = previewSetup('uninstall', { plan: mock('uninstall').preview.plan }, { tool: 'copilot' });
  assert.equal(copilot.skipped.length, 1);
  assert.match(copilot.skippedTitle, /kept/);
  const none = previewSetup('uninstall', { plan: { installed: true, remove: [], keep: [] } }, { tool: 'kiro' });
  assert.equal(none.empty, true);
  assert.equal(none.emptyVerb, 'Nothing to remove');
});

test('uninstall result names the tool and the backup', () => {
  const t = resultSetup('uninstall', { result: mock('uninstall').result }, { tool: 'copilot' });
  assert.match(t.title, /Cairn removed from GitHub Copilot app/);
  assert.match(t.body, /cairn rollback/);
});

test('doctor --fix preview: steps with what they fix and write, manual findings with the reason', () => {
  const d = previewSetup('doctor-fix', mock('doctor-fix').preview);
  assert.equal(d.empty, false);
  const steps = d.lists.find((l) => l.id === 'steps');
  assert.equal(steps.items.length, 2);
  assert.ok(steps.items.every((i) => i.code && i.sub.startsWith('Writes')));
  assert.equal(d.lists.find((l) => l.id === 'manual').items.length, 1);
  const empty = previewSetup('doctor-fix', { plan: { steps: [], manual: [] } });
  assert.equal(empty.empty, true);
  assert.match(empty.summary, /Nothing to fix/);
  assert.match(resultSetup('doctor-fix', { result: mock('doctor-fix').result }).title, /2 fixes done/);
});

test('support report: preview says where and what, the result gives the path and what was replaced', () => {
  const d = previewSetup('support-report', mock('support-report').preview);
  assert.match(d.summary, /Nothing is sent/);
  assert.equal(d.lists.length, 2);
  const r = supportResult({ result: mock('support-report').result });
  assert.match(r.path, /support\/cairn-report-/);
  assert.ok(r.redacted.every((x) => !/^0 /.test(x)), 'zero counts are left out');
  assert.equal(r.size, '47 KB');
  assert.equal(r.file, 'cairn-report-2026-12-15T07-12-04-512Z.json', 'the drawer opens the report by its file name');
  assert.ok(r.redacted.includes('61 home folder paths') && r.redacted.includes('12 brain, pack and agent names'), r.redacted.join(', '));
});

test('verify drawer model: one row per check, a fix only where it is not OK', () => {
  const v = verifyModel(mock('verify').result, 'kiro');
  assert.equal(v.tone, 'warn');
  assert.match(v.title, /^Kiro: 1 check to look at/);
  assert.ok(v.rows.filter((r) => r.fix).every((r) => r.status !== 'ok'));
  assert.equal(verifyModel({ tools: [] }, 'kiro').rows.length, 0);
});
