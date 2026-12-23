// Live activity view models (hub/ui/lib/model-activity.mjs): the jobs dock, the notifications centre and the
// recent-activity feed. Pure functions over API shapes (docs/hub/API.md), no DOM.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dockRows, dockSummary, notifications, unreadCount, markRead, activityFeed, jobMeta, DOCK_LINGER_MS, JOB_META } from '../hub/ui/lib/model-activity.mjs';

const now = new Date(2026, 11, 14, 18, 0, 0);
const ago = (ms) => new Date(now.getTime() - ms).toISOString();
const MIN = 60000;

test('dockRows: running first (oldest first), a done job lingers then leaves, a failure stays until dismissed', () => {
  const jobs = [
    { id: 'a', kind: 'collect', status: 'running', startedAt: ago(5000), log: ['Collecting usage rows.', 'Reading 64 session file(s).'], logOmitted: 0 },
    { id: 'b', kind: 'replay', status: 'running', startedAt: ago(20000), log: [] },
    { id: 'c', kind: 'audit', status: 'done', startedAt: ago(9000), finishedAt: ago(2000), log: ['Audit finished: 3 warning(s).'] },
    { id: 'd', kind: 'brain-index', status: 'done', startedAt: ago(60000), finishedAt: ago(DOCK_LINGER_MS + 1000), log: [] },
    { id: 'e', kind: 'audit', status: 'failed', startedAt: ago(5 * MIN), finishedAt: ago(4 * MIN), error: 'boom' },
  ];
  const rows = dockRows(jobs, { now });
  assert.deepEqual(rows.map((r) => r.id), ['b', 'a', 'e', 'c'], 'running oldest first, then failed, then done; an old done job left');
  assert.equal(rows[1].step, 'Reading 64 session files.', 'the newest log line, in plain words');
  assert.equal(rows[1].steps, 2);
  assert.equal(rows[0].step, 'Starting…');
  assert.equal(rows[1].elapsed, '5s');
  assert.equal(rows[1].label, 'Usage collection');
  assert.equal(rows[2].retry, 'audit', 'a failed audit can start again');
  assert.equal(rows[2].glyph, 'problem');
  assert.equal(rows[3].step, '3 warnings.', 'a lead repeating the job name is dropped');
  assert.equal(dockRows(jobs, { now, messages: { c: 'Audit: 3 warnings' } }).find((r) => r.id === 'c').step, 'Audit: 3 warnings', 'the trackJob result line wins');
  assert.deepEqual(dockRows(jobs, { now, dismissed: new Set(['e', 'c']) }).map((r) => r.id), ['b', 'a']);
  assert.equal(dockRows([{ id: 'x', kind: 'audit', status: 'failed', startedAt: ago(90 * MIN), finishedAt: ago(60 * MIN), error: 'old' }], { now }).length, 0, 'an old failure lives in the centre only');
  assert.equal(dockSummary(rows).text, '2 jobs running');
  assert.equal(dockSummary(rows.filter((r) => r.state !== 'running')).text, '1 job failed');
  assert.equal(dockSummary(rows.filter((r) => r.state === 'done')).text, 'Finished');
});

test('jobMeta: every hub and maintenance job kind has a plain label and a place to see its result', () => {
  for (const kind of ['audit', 'replay', 'baseline', 'collect', 'brain-index', 'brains-pull', 'brains-share', 'brains-index', 'architecture-check', 'packs-update', 'packs-apply', 'update-check', 'update-apply', 'learn-sessions']) {
    assert.ok(JOB_META[kind], kind);
    assert.match(JOB_META[kind].href, /^#\//, kind);
  }
  assert.equal(jobMeta('usage-collect').label, 'Usage collection', 'the maintenance id maps to the job it starts');
  assert.equal(jobMeta('mystery').href, null);
});

test('notifications: jobs, failures with recovery, improvements, updates, a brain behind, checks that got worse', () => {
  const list = notifications({
    jobs: [
      { id: 'j1', kind: 'collect', status: 'done', finishedAt: ago(2 * MIN), log: ['Usage collected: 12 new row(s).'] },
      { id: 'j2', kind: 'replay', status: 'failed', finishedAt: ago(3 * MIN), error: { message: 'no sessions' } },
      { id: 'j3', kind: 'audit', status: 'running', startedAt: ago(MIN) },
      { id: 'j4', kind: 'brains-pull', status: 'done', finishedAt: ago(4 * MIN), result: { updated: 1, unchanged: 2, skipped: [] }, log: ['life: unchanged'] },
    ],
    overview: { quality: { replay: { generatedAt: ago(60 * MIN) }, gates: { g2: { regressions: [{ id: 'c1', title: 'Check one' }, { id: 'c2', title: 'Check two' }] } } } },
    proposals: { proposals: [
      { id: 'p1', status: 'proposed', kind: 'note', title: 'Keep a note', created: ago(30 * MIN) },
      { id: 'p2', status: 'accepted', kind: 'note', title: 'Done already', created: ago(90 * MIN) },
    ] },
    maintenance: { jobs: [
      { id: 'update-check', title: 'Check for updates', lastRun: ago(10 * MIN), lastStatus: 'done', summary: 'update available: 0.9.0' },
      { id: 'brains-index', title: 'Brain indexes', lastRun: ago(20 * MIN), lastStatus: 'failed', error: 'disk full' },
    ] },
    brains: { brains: [{ id: 'team-docs', title: 'Team docs', git: { behind: 2, fetchedAt: ago(40 * MIN), upstreamCommit: { date: ago(50 * MIN), subject: 'Release checklist v4' } } }, { id: 'own', git: { behind: 0 } }] },
    install: { packs: [{ name: 'river-tools', title: 'River tools', version: '0.1.0', update: { available: true, latestRef: 'v0.2.0', checkedAt: ago(70 * MIN) } }, { name: 'x', update: { available: false } }] },
  }, { now, read: new Set(['job:j1']) });
  const ids = list.map((n) => n.id);
  assert.ok(!ids.includes('job:j3'), 'a running job is in the dock, not the centre');
  assert.equal(ids[0], 'job:j1', 'newest first');
  const byId = Object.fromEntries(list.map((n) => [n.id, n]));
  assert.equal(byId['job:j1'].unread, false, 'read state is applied');
  assert.equal(byId['job:j1'].action.href, '#/usage');
  assert.equal(byId['job:j2'].title, 'Behaviour checks failed');
  assert.deepEqual(byId['job:j2'].action, { label: 'Try again', run: 'replay' }, 'a failure carries its recovery');
  assert.equal(byId['job:j4'].body, '1 brain updated, 2 up to date');
  const maint = list.find((n) => n.id.startsWith('maint:brains-index'));
  assert.deepEqual(maint.action, { label: 'Run now', run: 'maintenance-run', params: { job: 'brains-index' } });
  assert.equal(byId['proposal:p1'].action.href, '#/improvements/p1');
  assert.ok(!ids.includes('proposal:p2'), 'decided proposals are not news');
  const checks = list.find((n) => n.id.startsWith('checks:'));
  assert.equal(checks.title, '2 checks got worse');
  assert.equal(checks.body, 'Check one · Check two');
  assert.ok(list.find((n) => n.id.startsWith('update:')).title.includes('Cairn update'));
  assert.equal(list.find((n) => n.id.startsWith('pack-update:river-tools')).body, '0.1.0 → v0.2.0');
  assert.match(list.find((n) => n.id.startsWith('brain-behind:team-docs')).body, /^2 new commits to bring in, the newest: Release checklist v4/);
  assert.ok(!ids.some((id) => id.startsWith('brain-behind:own')));
  for (const n of list) { assert.ok(['ok', 'problem', 'needs', 'info', 'check', 'pending'].includes(n.glyph), n.id); assert.ok(n.when); }
  assert.equal(unreadCount(list), list.length - 1);
  const later = notifications({ jobs: [{ id: 'old', kind: 'collect', status: 'done', finishedAt: ago(48 * 60 * MIN) }, { id: 'new', kind: 'collect', status: 'done', finishedAt: ago(MIN) }] }, { now, readBefore: ago(24 * 60 * MIN) });
  assert.deepEqual(later.map((n) => [n.id, n.unread]), [['job:new', true], ['job:old', false]], 'older than the first-visit baseline reads as seen');
  assert.deepEqual(notifications({}, { now }), [], 'no data, no notifications');
});

test('notifications: at most four improvements one by one, then one summary line', () => {
  const proposals = { proposals: Array.from({ length: 7 }, (_, i) => ({ id: `p${i}`, status: 'proposed', kind: 'note', title: `P${i}`, created: ago((i + 1) * MIN) })) };
  const list = notifications({ proposals }, { now });
  assert.equal(list.filter((n) => n.id.startsWith('proposal:')).length, 4);
  assert.equal(list.find((n) => n.id.startsWith('proposals:more')).title, '3 more improvements waiting');
});

test('markRead: adds ids once, keeps the newest, capped', () => {
  assert.deepEqual(markRead(['a', 'b'], ['b', 'c']), ['a', 'b', 'c']);
  assert.equal(markRead(Array.from({ length: 10 }, (_, i) => `x${i}`), ['y'], 5).length, 5);
  assert.deepEqual(markRead(['a'], ['b'], 5).at(-1), 'b');
});

test('activityFeed: by local day, sessions per day with tools ordered by count (never a fixed tool first)', () => {
  const at = (daysAgo, h) => new Date(2026, 11, 14 - daysAgo, h).toISOString();
  const feed = activityFeed({
    sessions: [
      { harness: 'kiro', start: at(0, 9) }, { harness: 'claude-code', start: at(0, 10) }, { harness: 'claude-code', start: at(0, 11), lastActivity: at(0, 12) },
      { harness: 'copilot', start: at(1, 9) }, { harness: 'copilot', start: at(30, 9) },
    ],
    toolNames: { copilot: 'Copilot', kiro: 'Kiro', 'claude-code': 'Claude Code' },
    notes: [{ title: 'Retry budgets', updated: '2026-12-14' }, { title: 'Flags', updated: '2026-12-13' }, { title: 'Old', updated: '2026-11-01' }],
    proposals: [{ id: 'p1', status: 'accepted', kind: 'note', title: 'Keep a note', decided: at(0, 14) }, { id: 'p2', status: 'proposed', created: at(0, 8) }, { id: 'p3', status: 'reverted', kind: 'note', title: 'Undo me', decided: at(2, 9), reverted: at(1, 15) }],
    jobs: [{ id: 'j1', kind: 'collect', status: 'done', startedAt: at(0, 16), finishedAt: at(0, 16), log: ['Usage collected: 3 new row(s).'] }, { id: 'j2', kind: 'audit', status: 'failed', startedAt: at(0, 17), finishedAt: at(0, 17), error: 'no ledger' }],
    maintenance: { jobs: [{ id: 'usage-collect', title: 'Collect usage', lastRun: at(0, 16), lastStatus: 'done', summary: '3 new usage row(s)' }, { id: 'brains-pull', title: 'Pull brains', lastRun: at(1, 6), lastStatus: 'done', summary: '1 updated' }, { id: 'update-check', lastRun: null }] },
  }, { now });
  assert.deepEqual(feed.days.map((d) => d.label), ['Today', 'Yesterday', 'Saturday 12 Dec'].slice(0, feed.days.length));
  const today = feed.days[0].items;
  assert.deepEqual(today.map((i) => i.kind), ['job', 'job', 'improvement', 'sessions', 'notes'], 'newest first; untimed notes last in their day');
  const s = today.find((i) => i.kind === 'sessions');
  assert.equal(s.title, '3 sessions recorded');
  assert.equal(s.detail, 'Claude Code 2 · Kiro 1', 'by count, then by name');
  assert.equal(s.time, '12:00', 'a day of sessions sits at its last activity');
  assert.equal(today.find((i) => i.kind === 'notes').time, '', 'notes have a date only: no time shown');
  assert.equal(today[0].title, 'Audit failed');
  assert.equal(today[0].glyph, 'problem');
  assert.ok(!today.some((i) => i.id.startsWith('maint:usage-collect')), 'the hub record already shows that run');
  const yesterday = feed.days[1].items;
  assert.ok(yesterday.some((i) => i.title === 'Improvement reverted' && i.detail === 'Undo me'));
  assert.ok(yesterday.some((i) => i.id.startsWith('maint:brains-pull') && i.detail === 'Background · 1 updated'));
  assert.equal(yesterday.find((i) => i.kind === 'sessions').detail, 'Copilot', 'one tool: its name alone');
  assert.ok(!feed.days.flatMap((d) => d.items).some((i) => i.detail === 'Old'), 'older than the window is left out');
  assert.equal(activityFeed({}, { now }).empty, true);
});

test('wiring: the dock, the buttons and the drawers are mounted once; the Home card is registered but off in every preset', async () => {
  const app = readFileSync(new URL('../hub/ui/app.mjs', import.meta.url), 'utf8');
  assert.match(app, /<\$\{JobsDock\} \/>/);
  assert.match(app, /<\$\{LivePanels\} \/>/);
  assert.match(app, /LiveButtons/);
  const settings = readFileSync(new URL('../hub/ui/lib/settings.mjs', import.meta.url), 'utf8');
  assert.match(settings, /activity: \{ title: 'Recent activity'/);
  const presets = settings.slice(settings.indexOf('export const PRESETS'), settings.indexOf('export const presetLayout'));
  assert.doesNotMatch(presets, /'activity'/, 'Home looks the same until someone adds the card');
  const home = readFileSync(new URL('../hub/ui/screens/home.mjs', import.meta.url), 'utf8');
  assert.match(home, /activity: ActivityCard/);
  const ui = readFileSync(new URL('../hub/ui/lib/ui.mjs', import.meta.url), 'utf8');
  assert.match(ui, /noteJob\(jobId, name\)/, 'trackJob hands the job to the dock');
});
