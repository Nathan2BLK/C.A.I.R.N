// Chaos suite, hub side of the state-file matrix: one hub per kind of damage, started in this process on a
// copy of an installed home where every state file Cairn keeps is damaged that way at once. Every GET
// endpoint the pages call answers JSON (data, or an error that says what is wrong), never a stack trace,
// never a 5xx without a message, and no GET changes a state file.
import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

import { createHub } from '../core/hub/server.mjs';
import { CORRUPTIONS, STATE_FILES, corrupt, hashPath, makeTemplate } from './support/chaos-home.mjs';
import { STACK_TRACE } from './support/cli-batch.mjs';

const ENDPOINTS = [
  '/api/overview', '/api/brief', '/api/usage', '/api/usage/savings', '/api/quality', '/api/audit', '/api/proposals',
  '/api/proposals/20260101000000-0a1b2c3d', '/api/install', '/api/agents', '/api/agents/work', '/api/brain/context',
  '/api/brain/health', '/api/brain/brains', '/api/brain/templates', '/api/brain/timeline', '/api/health',
  '/api/maintenance', '/api/jobs', '/api/settings',
];

// Endpoints that answer from the brain registry (another thread's area): checked for a calm answer, and any
// failure there is recorded in /tmp/audit/chaos-open.md rather than fixed here.
const TODO = new Map([]);

function get(port, path) {
  return new Promise((resolvePromise, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, method: 'GET', path, headers: { host: `127.0.0.1:${port}` } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolvePromise({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end();
  });
}

let world;
const groups = new Map();

before(async () => {
  world = await makeTemplate();
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, CAIRN_BRAIN: process.env.CAIRN_BRAIN, CAIRN_HOME: process.env.CAIRN_HOME };
  try {
    for (const corruption of CORRUPTIONS) {
      const box = world.copy(`hub-${corruption.id}`);
      const before = {};
      for (const file of STATE_FILES) {
        const path = corrupt(box, file, corruption, world.valid(file, box));
        before[file.path] = hashPath(path);
      }
      process.env.HOME = box.root;
      process.env.USERPROFILE = box.root;
      process.env.CAIRN_HOME = box.home;
      delete process.env.CAIRN_BRAIN;
      const roots = { copilot: join(box.root, 'none-copilot'), kiro: join(box.root, 'none-kiro'), vscode: join(box.root, 'none-vscode') };
      const responses = [];
      let startError = null;
      let hub;
      try {
        hub = createHub({ home: box.home, vault: null, roots });
        await hub.warm();
        const { port } = await hub.listen(0);
        for (const path of ENDPOINTS) responses.push({ path, ...(await get(port, path)) });
      } catch (error) {
        startError = error;
      } finally {
        await hub?.close?.();
      }
      const afterHashes = Object.fromEntries(STATE_FILES.map((file) => [file.path, hashPath(join(box.home, file.path))]));
      groups.set(corruption.id, { box, responses, startError, before, after: afterHashes });
    }
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

after(() => world?.cleanup());

for (const corruption of CORRUPTIONS) {
  test(`hub with every state file ${corruption.id}: GET endpoints answer JSON, calmly, and change nothing`, () => {
    const group = groups.get(corruption.id);
    assert.ok(group, 'the group ran');
    assert.equal(group.startError, null, `the hub starts: ${group.startError?.stack}`);
    const problems = [];
    for (const { path, status, text } of group.responses) {
      if (TODO.has(`${corruption.id} ${path}`)) continue;
      let body = null;
      try { body = JSON.parse(text); } catch { problems.push(`${path}: ${status} is not JSON: ${text.slice(0, 120)}`); continue; }
      if (STACK_TRACE.test(text) || /\bat \w[\w.]*\s\(/.test(text)) problems.push(`${path}: a stack trace in the answer`);
      if (status >= 500) problems.push(`${path}: ${status} ${body?.error?.code}: ${body?.error?.message}`);
      else if (status !== 200 && !body?.error?.message) problems.push(`${path}: ${status} without an error message`);
    }
    for (const file of STATE_FILES) {
      if (group.before[file.path] !== group.after[file.path]) problems.push(`${file.path} was changed by a GET`);
    }
    assert.deepEqual(problems, []);
  });
}

test('the hub group runs every endpoint for every kind of damage', () => {
  for (const corruption of CORRUPTIONS) assert.equal(groups.get(corruption.id)?.responses.length, ENDPOINTS.length, corruption.id);
});
