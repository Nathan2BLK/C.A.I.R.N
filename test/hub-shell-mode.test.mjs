import test from 'node:test';
import assert from 'node:assert/strict';
import { controlBoardHref, shellMode, workspaceWindowHref } from '../hub/ui/lib/shell-mode.mjs';

test('the app and the Workspace window are told apart by the query string', () => {
  assert.deepEqual(shellMode(''), { inApp: false, window: null });
  assert.deepEqual(shellMode('?app=1'), { inApp: true, window: null });
  assert.deepEqual(shellMode('?app=1&window=workspace'), { inApp: true, window: 'workspace' });
  assert.deepEqual(shellMode('?window=other'), { inApp: false, window: null });
});

test('the Workspace window address keeps the Workspace route, and only that', () => {
  assert.equal(workspaceWindowHref('/workspace', { inApp: true }), '/?app=1&window=workspace#/workspace');
  assert.equal(workspaceWindowHref('/workspace/abc', { inApp: true }), '/?app=1&window=workspace#/workspace/abc');
  assert.equal(workspaceWindowHref('/workspace/new?text=hi', { inApp: false }), '/?window=workspace#/workspace/new?text=hi');
  assert.equal(workspaceWindowHref('/settings', { inApp: true }), '/?app=1&window=workspace#/workspace');
  assert.equal(workspaceWindowHref('/workspaces', { inApp: true }), '/?app=1&window=workspace#/workspace');
  assert.equal(workspaceWindowHref(undefined), '/?window=workspace#/workspace');
});

test('the control board link from the window keeps the app mark', () => {
  assert.equal(controlBoardHref(), '/?app=1#/');
  assert.equal(controlBoardHref({ inApp: false }), '/#/');
});
