import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  diffSnapshots, formatDiff, formatSnapshot, isDeniedPath, isSecretKey, normalizeSurfaces, parseJsonc, safeValue, takeSnapshot,
} from '../core/usage/probe.mjs';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
const cli = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));

// Strings that must never reach a snapshot: content and credentials planted in every fixture.
const CONTENT = 'PROMPT-CONTENT-MARKER';
const SECRET = `ghp_${'SECRETMARK'.repeat(3)}9`;
const SESSION = '11111111-2222-3333-4444-555555555555';

function sqlite(path, statements) {
  mkdirSync(join(path, '..'), { recursive: true });
  const database = new DatabaseSync(path);
  for (const statement of statements) database.exec(statement);
  database.close();
}

function write(path, text) {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text);
}

function event(type, data, timestamp = '2026-12-08T10:00:00.000Z') {
  return `${JSON.stringify({ type, data, timestamp })}\n`;
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'cairn-probe-test-'));
  const home = join(root, 'home');
  const appData = join(root, 'AppData', 'Roaming');
  const localAppData = join(root, 'AppData', 'Local');
  const copilot = join(home, '.copilot');

  sqlite(join(copilot, 'data.db'), [
    `CREATE TABLE sessions (id TEXT, title TEXT, session_type TEXT, model TEXT, total_nano_aiu INTEGER, updated_at TEXT)`,
    `INSERT INTO sessions VALUES ('${SESSION}', '${CONTENT}', 'project', 'claude-test', 2000000000, '2026-12-08T10:00:00.000Z')`,
    `CREATE TABLE settings (id INTEGER, github_access_token TEXT)`,
    `INSERT INTO settings VALUES (1, '${SECRET}')`,
    `CREATE TABLE accounts (id TEXT, login TEXT, access_token TEXT)`,
    `INSERT INTO accounts VALUES ('a', 'someone', '${SECRET}')`,
    `CREATE TABLE app_state (key TEXT, value TEXT, updated_at TEXT)`,
    `INSERT INTO app_state VALUES ('session-usage-v1:${SESSION}', '{"snapshot":{"aiCreditsStatus":"complete","revision":3,"note":"${CONTENT}"}}', '2026-12-08T10:00:00.000Z')`,
    `INSERT INTO app_state VALUES ('github-auth-token', '"${SECRET}"', '2026-12-08T10:00:00.000Z')`,
  ]);
  sqlite(join(copilot, 'session-store.db'), [
    `CREATE TABLE sessions (id TEXT, cwd TEXT, host_type TEXT, summary TEXT, created_at TEXT, updated_at TEXT)`,
    `INSERT INTO sessions VALUES ('${SESSION}', 'C:/secret/path', 'github', '${CONTENT}', '2026-12-08T09:00:00.000Z', '2026-12-08T10:00:00.000Z')`,
    `CREATE TABLE turns (id INTEGER, session_id TEXT, user_message TEXT, assistant_response TEXT, timestamp TEXT)`,
    `INSERT INTO turns VALUES (1, '${SESSION}', '${CONTENT}', '${CONTENT}', '2026-12-08T10:00:00.000Z')`,
    `CREATE TABLE assistant_usage_events (id INTEGER, session_id TEXT, model TEXT, initiator TEXT, total_nano_aiu INTEGER, created_at TEXT)`,
    `INSERT INTO assistant_usage_events VALUES (1, '${SESSION}', 'claude-test', 'user', 1500000000, '2026-12-08T10:00:00.000Z')`,
  ]);
  const sessionDir = join(copilot, 'session-state', SESSION);
  write(join(sessionDir, 'workspace.yaml'), `id: ${SESSION}\ncwd: C:/secret/path\nclient_name: vscode-agent-host\nsummary: ${CONTENT}\n`);
  write(join(sessionDir, 'events.jsonl'), [
    event('session.start', { producer: 'copilot-agent', authToken: SECRET }),
    event('user.message', { content: CONTENT }),
    event('session.usage_record', { usage: { model: 'claude-test', aiCreditsStatus: 'complete', copilotUsage: { totalNanoAiu: 1500000000 }, cost: 1 } }),
    event('model.model_call_success', { quotaSnapshots: { premium_interactions: { entitlementRequests: 50000, usedRequests: 2700, remainingPercentage: 94.6, resetDate: '2027-01-01T00:00:00Z' } } }),
    event('session.usage_checkpoint', { totalNanoAiu: 1500000000, totalPremiumRequests: 1 }),
    '{"type":"session.usage_record","data":', // malformed tail line is tolerated
  ].join(''));
  write(join(copilot, 'app-extension-control', 'policy-x', '.cache', 'copilot', 'copilot-user-cache.json'), [
    '// Generated cache. Do not edit.',
    '// second comment line',
    JSON.stringify({ 'copilotUserCache.v1:abc': { retrievedAt: '2026-11-26T17:00:21.899Z', response: {
      login: 'someone', access_token: SECRET, copilot_plan: 'business', quota_reset_date_utc: '2026-12-01T00:00:00.000Z',
      quota_snapshots: { premium_interactions: { entitlement: 50000, remaining: 307, percent_remaining: 0.6, unlimited: false } },
    } } }, null, 2),
  ].join('\n'));

  sqlite(join(appData, 'Code', 'agentSessionData', 'ws-agent', 'session.db'), [
    'CREATE TABLE turn_usage (turn_id TEXT, usage TEXT)',
    'CREATE TABLE local_turns (turn_id TEXT, payload TEXT)',
    `INSERT INTO local_turns VALUES ('t1', '${CONTENT}')`,
    `INSERT INTO turn_usage VALUES ('t1', '${JSON.stringify({ model: 'claude-test', inputTokens: 10, _meta: {
      'vscode.modelCall': { sdkSessionId: SESSION, model: 'claude-test' },
      copilotUsage: { totalNanoAiu: 1500000000, sessionTotalNanoAiu: 1500000000, sessionAiCreditsStatus: 'complete' },
      quotaSnapshots: { premium_interactions: { entitlementRequests: 50000, usedRequests: 5050, remainingPercentage: 89.9, resetDate: '2027-01-01T00:00:00Z' } },
    } })}')`,
  ]);
  sqlite(join(appData, 'Code', 'User', 'globalStorage', 'state.vscdb'), [
    'CREATE TABLE ItemTable (key TEXT, value BLOB)',
    `INSERT INTO ItemTable VALUES ('chat.setupContext', '{"entitlement":8,"sku":"copilot_for_business_seat_quota","copilotTrackingId":"${CONTENT}"}')`,
    `INSERT INTO ItemTable VALUES ('chat.usageBasedBilling', 'true')`,
    `INSERT INTO ItemTable VALUES ('secret://{"extensionId":"github.copilot-chat"}', '${SECRET}')`,
    `INSERT INTO ItemTable VALUES ('chat.notice.file:///c%3A/users/someone/brain', 'true')`,
  ]);
  write(join(appData, 'Code', 'User', 'workspaceStorage', 'ws1', 'chatSessions', 'chat.jsonl'),
    `{"requests":[{"message":"${CONTENT}","copilotCredits":1}]}\n{"requests":[{"copilotCredits":3}]}\n`);

  sqlite(join(appData, 'Kiro', 'User', 'globalStorage', 'state.vscdb'), [
    'CREATE TABLE ItemTable (key TEXT, value BLOB)',
    `INSERT INTO ItemTable VALUES ('kiro.kiroAgent', '${JSON.stringify({ 'kiro.resourceNotifications.usageState': {
      timestamp: 1796726315326, usageBreakdowns: [{ currentUsage: 0.89, usageLimit: 50, percentageUsed: 1.78, resetDate: '2027-01-01T00:00:00.000Z', overageRate: 0.04, displayNamePlural: 'Credits' }],
    }, lastSelectedModelId: CONTENT })}')`,
  ]);
  write(join(home, '.kiro', 'sessions', 'ws', 'sess_1', 'messages.jsonl'), [
    JSON.stringify({ timestamp: '2026-12-08T09:00:00.000Z', payload: { type: 'prompt', text: CONTENT } }),
    JSON.stringify({ timestamp: '2026-12-08T09:01:00.000Z', payload: { type: 'usage_summary', value: { promptTurnSummaries: [{ usage: 0.25, unit: 'credit' }] } } }),
  ].join('\n'));
  write(join(home, '.kiro', 'sessions', 'ws', 'sess_1', 'session.json'), JSON.stringify({ modelId: 'auto', title: CONTENT }));
  return { root, home, appData, localAppData, copilot, sessionDir };
}

const now = () => new Date(Date.now() + 1000);

test('safe values keep numbers, dates and enums and drop content and credentials', () => {
  assert.equal(safeValue('usedRequests', 2700), 2700);
  assert.equal(safeValue('resetDate', '2027-01-01T00:00:00Z'), '2027-01-01T00:00:00Z');
  assert.equal(safeValue('client_name', 'vscode-agent-host'), 'vscode-agent-host');
  assert.equal(safeValue('title', 'Fix the login bug'), '<string>');
  assert.equal(typeof safeValue('model', SECRET), 'symbol');
  assert.equal(safeValue('missing', undefined), undefined);
  for (const key of ['access_token', 'github_access_token', 'authToken', 'Authorization', 'cookie', 'apiKey', 'client_secret', 'password']) {
    assert.equal(isSecretKey(key), true, key);
  }
  for (const key of ['inputTokens', 'max_prompt_tokens', 'token_based_billing', 'totalNanoAiu', 'quota_snapshots']) {
    assert.equal(isSecretKey(key), false, key);
  }
});

test('parseJsonc tolerates // and /* */ comments but keeps // inside strings', () => {
  assert.deepEqual(parseJsonc('// head\n{ "a": 1, /* note */ "url": "https://x//y" // tail\n}'), { a: 1, url: 'https://x//y' });
});

test('Microsoft Copilot paths are denied and the GitHub Copilot paths are not', () => {
  for (const path of [
    'C:\\Users\\u\\AppData\\Local\\Packages\\Microsoft.Copilot_8wekyb3d8bbwe\\LocalState',
    'C:\\Users\\u\\AppData\\Local\\Packages\\Microsoft.MicrosoftOfficeHub_8wekyb3d8bbwe',
    'C:\\Users\\u\\AppData\\Local\\Microsoft\\Copilot\\data.db',
    '/home/u/.local/share/Microsoft/Copilot/x',
    'C:\\Program Files\\WindowsApps\\Microsoft.M365Copilot_1.0\\app',
  ]) assert.equal(isDeniedPath(path), true, path);
  for (const path of [
    'C:\\Users\\u\\.copilot\\session-state',
    'C:\\Users\\u\\AppData\\Roaming\\com.github.githubapp',
    'C:\\Users\\u\\AppData\\Roaming\\Code\\User\\globalStorage\\github.copilot-chat',
    'C:\\Users\\u\\AppData\\Local\\copilot-desktop-gh-2.102.1',
  ]) assert.equal(isDeniedPath(path), false, path);
});

test('snapshot records usage and quota per surface from synthetic SQLite, JSONL and JSONC without content or secrets', (t) => {
  const f = fixture();
  t.after(() => rmSync(f.root, { recursive: true, force: true }));
  const snapshot = takeSnapshot({ home: f.home, appData: f.appData, localAppData: f.localAppData, now: now() });
  const raw = JSON.stringify(snapshot);
  assert.equal(raw.includes(CONTENT), false, 'no content');
  assert.equal(raw.includes(SECRET), false, 'no secret');
  assert.equal(raw.includes('C:/secret/path'), false, 'no cwd');
  assert.equal(raw.includes(f.root), false, 'home and AppData are shown as ~ and %APPDATA%');

  const values = (id) => snapshot.targets.find((target) => target.id === id).values;
  assert.equal(values('copilot-app.data-db')[`sessions[${SESSION}].total_nano_aiu`], 2000000000);
  assert.equal(values('copilot-app.data-db')[`app_state[session-usage-v1:${SESSION}].value.snapshot.aiCreditsStatus`], 'complete');
  assert.equal(values('copilot.session-store-db')[`usage[${SESSION}].total_nano_aiu`], 1500000000);
  assert.equal(values('copilot.session-store-db')['turns.count'], 1);
  const state = values('copilot.session-state');
  assert.equal(state[`sessions[${SESSION}].client_name`], 'vscode-agent-host');
  assert.equal(state[`sessions[${SESSION}].usage_record.total_nano_aiu`], 1500000000);
  assert.equal(state[`sessions[${SESSION}].quota.premium_interactions.usedRequests`], 2700);
  assert.equal(state[`sessions[${SESSION}].quota.premium_interactions.resetDate`], '2027-01-01T00:00:00Z');
  assert.equal(state[`sessions[${SESSION}].types[user.message]`], 1);
  const cache = values('copilot-app.user-cache');
  assert.equal(cache['cache[policy-x].copilotUserCache.v1:abc.response.quota_snapshots.premium_interactions.entitlement'], 50000);
  assert.equal(cache['cache[policy-x].copilotUserCache.v1:abc.response.copilot_plan'], 'business');
  assert.equal(cache['cache[policy-x].copilotUserCache.v1:abc.response.login'], '<string>');
  const agent = values('vscode-agent.agent-session-data');
  assert.equal(agent['sessions[ws-agent].sdk_session_id'], SESSION);
  assert.equal(agent['sessions[ws-agent].quota.premium_interactions.usedRequests'], 5050);
  assert.equal(values('vscode.state-vscdb')['items[chat.setupContext].sku'], 'copilot_for_business_seat_quota');
  assert.equal(values('vscode.state-vscdb')['items.path_like_keys_skipped'], 1);
  assert.equal(values('vscode-chat.chat-sessions')['files[ws1/chat.jsonl].copilotCredits.last'], 3);
  assert.equal(values('kiro.state-vscdb')['usageState.usageBreakdowns[0].currentUsage'], 0.89);
  assert.equal(values('kiro.state-vscdb')['usageState.usageBreakdowns[0].usageLimit'], 50);
  assert.equal(values('kiro.sessions')['sessions[ws/sess_1].usage_summary.credits'], 0.25);

  // Skipped credentials are listed by name, never by value.
  assert.ok(snapshot.secretKeysSkipped.includes('app_state[github-auth-token]'));
  assert.ok(snapshot.secretKeysSkipped.some((key) => key.endsWith('response.access_token')));
  assert.ok(snapshot.secretKeysSkipped.some((key) => key.startsWith('ItemTable[secret://')));
  assert.ok(snapshot.targets.find((target) => target.id === 'copilot-app.data-db').notRead.some((item) => /accounts/.test(item)));
  assert.match(formatSnapshot(snapshot), /kiro: kiro\.state-vscdb/);
});

test('--surface limits the snapshot to the targets of that surface', (t) => {
  const f = fixture();
  t.after(() => rmSync(f.root, { recursive: true, force: true }));
  const snapshot = takeSnapshot({ home: f.home, appData: f.appData, localAppData: f.localAppData, surfaces: normalizeSurfaces('kiro'), now: now() });
  assert.deepEqual(snapshot.targets.map((target) => target.id), ['kiro.state-vscdb', 'kiro.sessions', 'kiro.q-client-log']);
  assert.throws(() => normalizeSurfaces('microsoft-copilot'), /Unknown surface/);
});

test('diff shows the new usage written by one message, with deltas and the writing client', (t) => {
  const f = fixture();
  t.after(() => rmSync(f.root, { recursive: true, force: true }));
  const roots = { home: f.home, appData: f.appData, localAppData: f.localAppData };
  const before = takeSnapshot({ ...roots, now: now() });
  assert.deepEqual(diffSnapshots(before, takeSnapshot({ ...roots, now: now() })).groups, {});

  appendFileSync(join(f.sessionDir, 'events.jsonl'), `\n${event('session.usage_record', { usage: { model: 'claude-test', copilotUsage: { totalNanoAiu: 500000000 } } }, '2026-12-08T11:00:00.000Z')}`);
  sqlite(join(f.copilot, 'session-store.db'), [
    `INSERT INTO assistant_usage_events VALUES (2, '${SESSION}', 'claude-test', 'user', 500000000, '2026-12-08T11:00:00.000Z')`,
  ]);
  const after = takeSnapshot({ ...roots, now: new Date(Date.now() + 5000) });
  const diff = diffSnapshots(before, after);
  const shared = diff.groups['copilot-app + vscode-agent + copilot-cli'];
  const stateChange = shared.find((change) => change.id === 'copilot.session-state');
  assert.deepEqual(stateChange.changed[`sessions[${SESSION}].usage_record.total_nano_aiu`], { before: 1500000000, after: 2000000000, delta: 500000000 });
  assert.equal(stateChange.context[`sessions[${SESSION}]`].client_name, 'vscode-agent-host');
  const storeChange = shared.find((change) => change.id === 'copilot.session-store-db');
  assert.equal(storeChange.changed[`usage[${SESSION}].events`].delta, 1);
  assert.equal(storeChange.context[`usage[${SESSION}]`].host_type, 'github');
  assert.ok(diff.unchanged.includes('kiro.state-vscdb'));
  const text = formatDiff(diff);
  assert.match(text, /\+500000000 = 0\.5 AIU/);
  assert.equal(text.includes(CONTENT), false);
});

test('Microsoft Copilot locations and links are never read, and the skip is listed', (t) => {
  const f = fixture();
  t.after(() => rmSync(f.root, { recursive: true, force: true }));
  const microsoft = join(f.root, 'AppData', 'Local', 'Packages', 'Microsoft.Copilot_8wekyb3d8bbwe', 'LocalState');
  write(join(microsoft, 'events.jsonl'), event('session.usage_record', { usage: { copilotUsage: { totalNanoAiu: 987654321 } } }));
  symlinkSync(microsoft, join(f.copilot, 'session-state', 'linked-session'), 'junction');

  const linked = takeSnapshot({ home: f.home, appData: f.appData, localAppData: f.localAppData, now: now() });
  assert.equal(JSON.stringify(linked).includes('987654321'), false);
  assert.ok(linked.skipped.some((item) => item.path.endsWith('linked-session') && /not followed|denied/.test(item.reason)));

  // AppData itself inside a Microsoft Copilot package: every target under it is skipped, not read.
  write(join(microsoft, 'Kiro', 'User', 'globalStorage', 'state.vscdb'), 'not opened');
  const denied = takeSnapshot({ home: f.home, appData: microsoft, localAppData: microsoft, now: now() });
  const kiro = denied.targets.find((target) => target.id === 'kiro.state-vscdb');
  assert.equal(kiro.exists, false);
  assert.deepEqual(kiro.values, {});
  assert.ok(denied.skipped.some((item) => /Microsoft Copilot/.test(item.reason)));
  assert.match(denied.deny.join(' '), /Microsoft\\\.Copilot_/);
});

test('cairn usage probe snapshot and diff work end to end in a temp home', (t) => {
  const f = fixture();
  t.after(() => rmSync(f.root, { recursive: true, force: true }));
  const usageDir = join(f.root, 'usage');
  const env = { ...process.env, HOME: f.home, USERPROFILE: f.home, APPDATA: f.appData, LOCALAPPDATA: f.localAppData, CAIRN_USAGE_DIR: usageDir };
  const run = (...args) => spawnSync(process.execPath, [cli, 'usage', 'probe', ...args], { env, encoding: 'utf8' });

  const snapshot = run('snapshot', '--json');
  assert.equal(snapshot.status, 0, snapshot.stderr);
  const saved = JSON.parse(snapshot.stdout);
  assert.equal(saved.schema, 'cairn.usage-probe/1');
  assert.deepEqual(readdirSync(join(usageDir, 'probe')).length, 1);
  assert.equal(readFileSync(saved.path, 'utf8').includes(SECRET), false);

  appendFileSync(join(f.sessionDir, 'events.jsonl'), `\n${event('session.usage_record', { usage: { copilotUsage: { totalNanoAiu: 1000000000 } } })}`);
  const diff = run('diff', '--surface', 'copilot-cli');
  assert.equal(diff.status, 0, diff.stderr);
  assert.match(diff.stdout, /Usage probe diff/);
  assert.match(diff.stdout, /usage_record\.total_nano_aiu/);
  assert.equal(readdirSync(join(usageDir, 'probe')).length, 2);

  const bad = run('snapshot', '--surface', 'm365');
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /Unknown surface/);
  assert.equal(run('nope').status, 1);
});
