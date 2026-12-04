import assert from 'node:assert/strict';
import {
  mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  doneIngest, ingestStatus, listIngest, planIngest, showIngest, syncConfluence, syncJira,
} from '../core/brain/ingest.mjs';
import { parseNote } from '../core/brain/frontmatter.mjs';

function jsonResponse(value, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => value,
  };
}

function vaultWith(connectors) {
  const vault = mkdtempSync(join(tmpdir(), 'cairn-ingest-'));
  mkdirSync(join(vault, '_brain'), { recursive: true });
  writeFileSync(join(vault, '_brain', 'config.json'), JSON.stringify({
    vault_id: 'test-brain',
    owner: 'tester',
    schema_version: 2,
    roles: {
      work: 'Work', inbox: 'Inbox', knowledge: 'Knowledge', procedures: 'Procedures',
      systems: 'Systems', teams: 'Teams', people: 'People', maps: 'Maps',
      sources: 'Sources', journal: 'Journal', templates: 'Templates', attachments: 'Attachments',
    },
    connectors,
  }));
  return vault;
}

test('Confluence uses an injected fetch, v1 cache layout, and v2 source pointer', async () => {
  const vault = vaultWith({
    confluence: {
      base_url: 'http://127.0.0.1:8765/wiki',
      token_env: 'CAIRN_TEST_CONFLUENCE_TOKEN',
      email_env: 'CAIRN_TEST_CONFLUENCE_EMAIL',
      roots: [{ name: 'docs', space: 'DOC' }],
    },
  });
  process.env.CAIRN_TEST_CONFLUENCE_TOKEN = 'not-a-real-token';
  process.env.CAIRN_TEST_CONFLUENCE_EMAIL = 'person@example.test';
  let version = 1;
  let present = true;
  const calls = [];
  const fetch = async (url, options) => {
    calls.push({ url: String(url), authorization: options.headers.Authorization });
    const parsed = new URL(url);
    if (parsed.pathname.endsWith('/rest/api/content/search')) {
      return jsonResponse({ results: present ? [{ id: '123', title: 'Architecture', space: { key: 'DOC' }, version: { number: version } }] : [], total: present ? 1 : 0 });
    }
    return jsonResponse({
      id: '123',
      title: 'Architecture',
      space: { key: 'DOC' },
      version: { number: version, when: `2026-12-0${version}T10:00:00.000Z` },
      ancestors: [],
      _links: { webui: '/wiki/spaces/DOC/pages/123/Architecture' },
      body: { storage: { value: `<h2>Design</h2><p>Version ${version}</p>` } },
    });
  };
  try {
    const first = await syncConfluence(vault, { fetch });
    assert.deepEqual(first.new.map(({ id }) => id), ['123']);
    assert.match(showIngest(vault, '123'), /## Design/);
    assert.equal(listIngest(vault)[0].status, 'new');
    assert.equal(planIngest(vault, '123').outline[0][0], 'Design');
    assert.ok(!calls[0].authorization.includes('not-a-real-token'));

    const done = doneIngest(vault, '123');
    const note = parseNote(readFileSync(join(vault, done.path), 'utf8')).props;
    assert.equal(note.page_id, '123');
    assert.equal(note.version, '1');
    assert.equal(note.source_status, 'current');
    assert.equal(note.owner, 'tester');
    assert.equal(note.origin, note.url);
    assert.equal(note.classification, 'internal');
    assert.equal(note.privacy, 'orange');
    assert.match(note.id, /^[0-9a-f-]{36}$/);

    version = 2;
    const changed = await syncConfluence(vault, { fetch });
    assert.deepEqual(changed.changed.map(({ id }) => id), ['123']);
    assert.equal(parseNote(readFileSync(join(vault, done.path), 'utf8')).props.source_status, 'stale');
    assert.equal(listIngest(vault)[0].status, 'changed');

    present = false;
    const removed = await syncConfluence(vault, { fetch });
    assert.deepEqual(removed.removed.map(({ id }) => id), ['123']);
    assert.equal(parseNote(readFileSync(join(vault, done.path), 'utf8')).props.source_status, 'removed');
  } finally {
    delete process.env.CAIRN_TEST_CONFLUENCE_TOKEN;
    delete process.env.CAIRN_TEST_CONFLUENCE_EMAIL;
    rmSync(vault, { recursive: true, force: true });
  }
});

test('Jira caches issues and done --hub writes a migrated work-item shape', async () => {
  const vault = vaultWith({
    jira: {
      base_url: 'http://localhost:8766',
      token_env: 'CAIRN_TEST_JIRA_TOKEN',
      jql: 'project = ABC',
    },
  });
  process.env.CAIRN_TEST_JIRA_TOKEN = 'different-test-token';
  const fetch = async (url) => {
    assert.match(String(url), /\/rest\/api\/2\/search/);
    return jsonResponse({
      total: 1,
      issues: [{
        key: 'ABC-7',
        fields: {
          summary: 'Fix ingestion',
          description: 'A cache-safe issue.',
          issuetype: { name: 'Story' },
          status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
          created: '2026-12-01T09:00:00Z',
          updated: '2026-12-04T09:00:00Z',
          assignee: { displayName: 'Tester' },
          comment: { comments: [] },
        },
      }],
    });
  };
  try {
    await syncJira(vault, { fetch });
    assert.match(showIngest(vault, 'ABC-7'), /ABC-7 - Fix ingestion/);
    const result = doneIngest(vault, 'abc-7', { hub: true });
    const props = parseNote(readFileSync(join(vault, result.path), 'utf8')).props;
    assert.equal(props.type, 'work-item');
    assert.equal(props.tracker, 'jira');
    assert.equal(props.key, 'ABC-7');
    assert.equal(props.jira_status, 'In Progress');
    assert.equal(props.visibility, 'personal');
    assert.equal(ingestStatus(vault, { connector: 'jira' })[0].pending, 0);
  } finally {
    delete process.env.CAIRN_TEST_JIRA_TOKEN;
    rmSync(vault, { recursive: true, force: true });
  }
});

test('ingest refuses non-https remote connector URLs before fetching', async () => {
  const vault = vaultWith({
    jira: { base_url: 'http://jira.example.test', token_env: 'CAIRN_TEST_JIRA_TOKEN' },
  });
  process.env.CAIRN_TEST_JIRA_TOKEN = 'test-token';
  try {
    await assert.rejects(() => syncJira(vault, { fetch: async () => assert.fail('fetch must not run') }),
      /must use https/);
  } finally {
    delete process.env.CAIRN_TEST_JIRA_TOKEN;
    rmSync(vault, { recursive: true, force: true });
  }
});
