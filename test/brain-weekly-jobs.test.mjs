// The two opt-in weekly-care maintenance jobs: brain-digest-weekly (a digest note per ISO week in the
// own brain's Journal) and backup-watch (flags an old or unreachable private brain backup).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { parseNote } from '../core/brain/frontmatter.mjs';
import { validateNote } from '../core/brain/validate.mjs';
import { previousIsoWeek, weeklyDigest, writeWeeklyDigest } from '../core/brain/weekly-digest.mjs';
import { lastBackup } from '../core/install/backup.mjs';
import { MAINTENANCE_KINDS, workerRunner } from '../core/hub/jobs.mjs';
import {
  MAINTENANCE_IDS, MaintenanceScheduler, readMaintenanceConfig, readMaintenanceState, writeMaintenanceJob,
} from '../core/hub/maintenance.mjs';
import { digestBrainWeekly, watchBackup } from '../core/hub/maintenance-work.mjs';
import { createHub } from '../core/hub/server.mjs';

const NOW = new Date(2026, 11, 15, 10, 0, 0); // Tuesday 15 December 2026 -> last week is 2026-W50
const DAY = 86_400_000;

const sandbox = (t, prefix = 'cairn weekly-') => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

function note(vault, rel, props, title) {
  const path = join(vault, rel);
  mkdirSync(join(path, '..'), { recursive: true });
  const lines = Object.entries(props).map(([key, value]) => `${key}: ${value}`);
  writeFileSync(path, `---\n${lines.join('\n')}\n---\n# ${title}\n`);
}

function brain(t) {
  const vault = sandbox(t);
  mkdirSync(join(vault, '_brain'));
  writeFileSync(join(vault, '_brain', 'config.json'), JSON.stringify({ vault_id: 'weekly-vault', owner: 'fixture-owner', schema_version: 2 }));
  note(vault, 'Knowledge/Use WAL.md', { type: 'decision', created: '2026-12-08', updated: '2026-12-08' }, 'Use WAL');
  note(vault, 'Knowledge/Clock skew.md', { type: 'gotcha', created: '2026-12-13', updated: '2026-12-13' }, 'Clock skew');
  note(vault, 'Knowledge/Secret plan.md', { type: 'decision', privacy: 'red', created: '2026-12-09', updated: '2026-12-09' }, 'Secret plan');
  note(vault, 'Procedures/Deploy.md', { type: 'procedure', created: '2026-12-07', updated: '2026-12-07' }, 'Deploy');
  note(vault, 'Knowledge/Old idea.md', { type: 'concept', created: '2026-10-01', updated: '2026-12-10' }, 'Old idea');
  note(vault, 'Knowledge/Too new.md', { type: 'decision', created: '2026-12-14', updated: '2026-12-14' }, 'Too new');
  note(vault, 'Knowledge/Too old.md', { type: 'decision', created: '2026-12-06', updated: '2026-12-06' }, 'Too old');
  note(vault, 'Journal/2026-12-08.md', { type: 'daily', created: '2026-12-08', updated: '2026-12-08' }, '2026-12-08');
  return vault;
}

function files(root) {
  const out = new Map();
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.name === '_brain') continue;
      if (entry.isDirectory()) walk(path);
      else out.set(path, readFileSync(path, 'utf8'));
    }
  };
  walk(root);
  return out;
}

test('brain-digest-weekly: the last complete ISO week, also across a year end', () => {
  assert.deepEqual(previousIsoWeek(NOW), { label: '2026-W50', from: '2026-12-07', to: '2026-12-13' });
  assert.deepEqual(previousIsoWeek(new Date(2026, 11, 14, 0, 1)), { label: '2026-W50', from: '2026-12-07', to: '2026-12-13' }, 'Monday digests the week just over');
  assert.deepEqual(previousIsoWeek(new Date(2027, 0, 5, 12)), { label: '2026-W53', from: '2026-12-28', to: '2027-01-03' });
  assert.deepEqual(previousIsoWeek(new Date(2026, 0, 6, 12)), { label: '2026-W01', from: '2025-12-29', to: '2026-01-04' });
});

test('brain-digest-weekly: counts by type from front matter dates, names new decisions and gotchas, never a red one', (t) => {
  const vault = brain(t);
  const digest = weeklyDigest(vault, previousIsoWeek(NOW));
  assert.deepEqual(digest.created, { decision: 2, gotcha: 1, procedure: 1 });
  assert.deepEqual(digest.updated, { concept: 1 });
  assert.deepEqual(digest.totals, { created: 4, updated: 1 });
  assert.deepEqual(digest.highlights, { decision: ['Use WAL'], gotcha: ['Clock skew'] });
  assert.equal(digest.hiddenTitles, 1);
  assert.deepEqual(weeklyDigest(vault, previousIsoWeek(NOW)), digest, 'deterministic');
});

test('brain-digest-weekly: writes one valid Journal note per week, then nothing until the next week', (t) => {
  const vault = brain(t);
  const first = writeWeeklyDigest(vault, { now: NOW });
  assert.equal(first.written, true);
  assert.equal(first.path, 'Journal/Weekly digest 2026-W50.md');
  const text = readFileSync(join(vault, first.path), 'utf8');
  const parsed = parseNote(text);
  assert.deepEqual(validateNote(parsed.props), []);
  assert.equal(parsed.props.type, 'daily');
  assert.deepEqual(parsed.props.tags, ['digest', 'weekly']);
  assert.equal(parsed.props.week, '2026-W50');
  assert.match(parsed.body, /- decision: 2\n- gotcha: 1\n- procedure: 1/);
  assert.match(parsed.body, /## New decisions\n\n- \[\[Use WAL\]\]/);
  assert.doesNotMatch(text, /Secret plan/);
  assert.match(readFileSync(join(vault, 'log.md'), 'utf8'), /digest \| \[\[Weekly digest 2026-W50\]\]/);

  const before = files(vault);
  const again = writeWeeklyDigest(vault, { now: new Date(NOW.getTime() + 2 * DAY) });
  assert.deepEqual([again.written, again.reason], [false, 'exists']);
  assert.deepEqual(files(vault), before, 'a second run the same week changes nothing');
  assert.equal(writeWeeklyDigest(vault, { now: new Date(NOW.getTime() + 7 * DAY) }).path, 'Journal/Weekly digest 2026-W51.md');
});

test('brain-digest-weekly: only into an own Cairn brain; any other folder is skipped with a reason', (t) => {
  const foreign = sandbox(t);
  note(foreign, 'Some note.md', { type: 'decision', created: '2026-12-08' }, 'Some note');
  const before = files(foreign);
  const result = digestBrainWeekly({ vault: foreign, now: NOW });
  assert.equal(result.written, false);
  assert.equal(result.skipped, true);
  assert.match(result.reason, /not a Cairn brain/);
  assert.deepEqual(files(foreign), before);
  assert.deepEqual(digestBrainWeekly({ vault: null, now: NOW }).reason, 'no own brain configured');
  const own = digestBrainWeekly({ vault: brain(t), now: NOW });
  assert.deepEqual([own.written, own.week, own.created, own.updated], [true, '2026-W50', 4, 1]);
});

test('backup-watch: skipped without backup, attention when unreachable, never made or too old', () => {
  const read = (state) => () => state;
  const skipped = watchBackup({ now: NOW, read: read({ configured: false }) });
  assert.deepEqual([skipped.skipped, skipped.reason, skipped.attention], [true, 'backup not configured', null]);
  const unreachable = watchBackup({ now: NOW, read: read({ configured: true, reachable: false, error: 'could not read' }) });
  assert.match(unreachable.attention, /cannot be read: could not read/);
  assert.match(watchBackup({ now: NOW, read: read({ configured: true, reachable: true, lastBackup: null }) }).attention, /No brain backup/);
  const old = watchBackup({ now: NOW, maxAgeDays: 7, read: read({ configured: true, reachable: true, lastBackup: new Date(NOW.getTime() - 9 * DAY).toISOString() }) });
  assert.equal(old.ageDays, 9);
  assert.match(old.attention, /9 day\(s\) old \(more than 7\)/);
  const fresh = watchBackup({ now: NOW, maxAgeDays: 7, read: read({ configured: true, reachable: true, lastBackup: new Date(NOW.getTime() - 2 * DAY).toISOString() }) });
  assert.deepEqual([fresh.ageDays, fresh.attention], [2, null]);
  assert.equal(watchBackup({ now: NOW, maxAgeDays: 1, read: read({ configured: true, reachable: true, lastBackup: new Date(NOW.getTime() - 2 * DAY).toISOString() }) }).ageDays, 2);
});

test('backup-watch: lastBackup reads the date of the cairn-backup branch of the configured remote', (t) => {
  const root = sandbox(t, 'cairn-weekly-backup-'); // a local remote path may not contain spaces (validateGitRemote)
  const home = join(root, 'home');
  mkdirSync(home);
  assert.equal(lastBackup({ home }).configured, false);
  const remote = join(root, 'remote.git');
  const git = (cwd, args, env = {}) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } }).trim();
  git(root, ['init', '--bare', '--quiet', remote]);
  writeFileSync(join(home, 'config.json'), JSON.stringify({ backup: { remote } }));
  assert.deepEqual(lastBackup({ home }), { configured: true, remote, reachable: true, lastBackup: null, commit: null, error: null }, 'no backup yet');

  const work = join(root, 'work');
  mkdirSync(work);
  git(work, ['init', '--quiet']);
  writeFileSync(join(work, 'a.md'), 'a\n');
  git(work, ['add', '.']);
  const date = '2026-12-01T08:00:00+00:00';
  git(work, ['-c', 'user.name=Cairn', '-c', 'user.email=cairn@localhost', 'commit', '--quiet', '-m', 'backup'], { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date });
  git(work, ['push', '--quiet', remote, 'HEAD:refs/heads/cairn-backup']);
  const found = lastBackup({ home });
  assert.equal(found.reachable, true);
  assert.equal(new Date(found.lastBackup).toISOString(), '2026-12-01T08:00:00.000Z');
  assert.match(found.commit, /^[0-9a-f]{40}$/);

  writeFileSync(join(home, 'config.json'), JSON.stringify({ backup: { remote: join(root, 'missing.git') } }));
  const gone = lastBackup({ home });
  assert.equal(gone.reachable, false);
  assert.ok(gone.error);
  writeFileSync(join(home, 'config.json'), JSON.stringify({ backup: { remote: 'ftp://nowhere/x' } }));
  assert.deepEqual([lastBackup({ home }).reachable, lastBackup({ home }).error], [false, 'Backup remote must be an HTTPS, SSH, or local git URL'], 'a bad remote is flagged, not thrown');
});

function fakeJobs() {
  const started = [];
  return { started, start(kind, args) { const job = { id: `job-${started.length}`, kind, args, status: 'running' }; started.push(job); return job; }, list: () => [] };
}

test('maintenance: both jobs are registered, off by default, with a schedule, a description and settings', (t) => {
  const home = join(sandbox(t), '.cairn');
  for (const id of ['brain-digest-weekly', 'backup-watch']) {
    assert.ok(MAINTENANCE_IDS.includes(id) && MAINTENANCE_KINDS.includes(id), id);
    assert.equal(readMaintenanceConfig(home).jobs[id].enabled, false, `${id} is off by default`);
  }
  assert.equal(readMaintenanceConfig(home).jobs['brain-digest-weekly'].everyHours, 168);
  assert.deepEqual(readMaintenanceConfig(home).jobs['backup-watch'], { enabled: false, everyHours: 24, settings: { maxAgeDays: 7 } });
  writeMaintenanceJob(home, 'backup-watch', { enabled: true, settings: { maxAgeDays: 14 } });
  assert.equal(readMaintenanceConfig(home).jobs['backup-watch'].settings.maxAgeDays, 14);
  assert.throws(() => writeMaintenanceJob(home, 'backup-watch', { settings: { maxAgeDays: 0 } }), /from 1 to 90/);
  assert.throws(() => writeMaintenanceJob(home, 'backup-watch', { settings: { maxAgeDays: 2.5 } }), /whole number/);
  assert.throws(() => writeMaintenanceJob(home, 'backup-watch', { settings: { other: 1 } }), /no setting other/);
  assert.throws(() => writeMaintenanceJob(home, 'brain-digest-weekly', { settings: { maxAgeDays: 3 } }), /no setting/);

  // A hand-edited bad value falls back to the default and says so.
  const path = join(home, 'hub', 'maintenance.json');
  const stored = JSON.parse(readFileSync(path, 'utf8'));
  stored.jobs['backup-watch'].settings.maxAgeDays = 'never';
  writeFileSync(path, JSON.stringify(stored));
  const read = readMaintenanceConfig(home);
  assert.equal(read.jobs['backup-watch'].settings.maxAgeDays, 7);
  assert.match(read.notes.join('\n'), /maxAgeDays must be a whole number/);

  const clock = new Date('2026-12-15T10:00:00Z');
  const jobs = fakeJobs();
  const scheduler = new MaintenanceScheduler({ home, jobs, now: () => clock });
  writeMaintenanceJob(home, 'backup-watch', { settings: { maxAgeDays: 3 } });
  const watch = scheduler.run('backup-watch');
  assert.deepEqual(watch.args, { maintenance: 'backup-watch', settings: { maxAgeDays: 3 } }, 'the job gets its settings');
  scheduler.finished({ ...watch, status: 'done', finishedAt: clock.toISOString(), result: { skipped: false, attention: 'The last brain backup is 9 day(s) old (more than 3): run cairn backup run.', ageDays: 9 } });
  let state = readMaintenanceState(home).jobs['backup-watch'];
  assert.match(state.attention, /9 day\(s\) old/);
  assert.match(state.summary, /^attention: /);
  const view = scheduler.view().jobs.find((job) => job.id === 'backup-watch');
  assert.match(view.attention, /9 day/);
  assert.deepEqual(view.settings, { maxAgeDays: 3 });
  const again = scheduler.run('backup-watch');
  scheduler.finished({ ...again, status: 'done', finishedAt: clock.toISOString(), result: { skipped: true, reason: 'backup not configured', attention: null } });
  state = readMaintenanceState(home).jobs['backup-watch'];
  assert.equal(state.attention, null, 'a clean run clears the flag');
  assert.equal(state.summary, 'skipped: backup not configured');

  const digest = scheduler.run('brain-digest-weekly');
  scheduler.finished({ ...digest, status: 'done', finishedAt: clock.toISOString(), result: { written: true, week: '2026-W50', created: 4, updated: 1 } });
  assert.equal(readMaintenanceState(home).jobs['brain-digest-weekly'].summary, '2026-W50: 4 created, 1 updated');
});

function call(port, method, path, body, token) {
  return new Promise((resolvePromise, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, method, path,
      headers: { host: `127.0.0.1:${port}`, 'content-type': 'application/json', ...(token ? { 'x-cairn-token': token } : {}) } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolvePromise({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(JSON.stringify(body));
    req.end();
  });
}

test('hub: maintenance-set takes settings; a backup-watch attention shows on the job and as a Home alert', async (t) => {
  const dir = sandbox(t, 'cairn-weekly-hub-');
  const home = join(dir, '.cairn');
  mkdirSync(home, { recursive: true });
  const ui = join(dir, 'ui');
  mkdirSync(ui);
  writeFileSync(join(ui, 'index.html'), '<!doctype html><html><head></head><body></body></html>');
  const roots = { copilot: join(dir, 'no-copilot'), kiro: join(dir, 'no-kiro'), vscode: join(dir, 'no-vscode') };
  const hub = createHub({
    home, roots, uiDir: ui, ledgerPath: join(home, 'usage', 'ledger.jsonl'),
    runners: { 'backup-watch': async ({ args }) => ({ skipped: false, attention: `older than ${args.settings.maxAgeDays} day(s)`, ageDays: 30 }) },
  });
  await hub.warm();
  const { port } = await hub.listen(0);
  t.after(() => hub.close());
  const post = (name, body) => call(port, 'POST', `/api/actions/${name}`, body, hub.token);
  assert.equal((await post('maintenance-set', { job: 'backup-watch', enabled: true, settings: { maxAgeDays: 10 } })).status, 200);
  assert.equal((await post('maintenance-set', { job: 'backup-watch', settings: { maxAgeDays: 1000 } })).status, 400);
  const started = await post('maintenance-run', { job: 'backup-watch' });
  assert.equal(started.status, 202);
  let job;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    job = (await call(port, 'GET', `/api/jobs/${started.json.data.jobId}`)).json.data;
    if (job.status !== 'running') break;
    await new Promise((done) => setTimeout(done, 20));
  }
  assert.equal(job.status, 'done');
  const view = (await call(port, 'GET', '/api/maintenance')).json.data.jobs.find((entry) => entry.id === 'backup-watch');
  assert.equal(view.attention, 'older than 10 day(s)');
  const overview = (await call(port, 'GET', '/api/overview')).json.data;
  assert.ok(overview.alerts.some((alert) => alert.level === 'warn' && alert.maintenance === 'backup-watch' && /older than 10 day/.test(alert.message)), 'Home alerts carry it');
  await post('maintenance-set', { job: 'backup-watch', enabled: false });
  const after = (await call(port, 'GET', '/api/overview')).json.data;
  assert.ok(!after.alerts.some((alert) => alert.maintenance === 'backup-watch'), 'a job turned off no longer alerts');
  assert.ok(existsSync(join(home, 'hub', 'maintenance-state.json')));
});

test('maintenance worker: both kinds run in the job worker with the hub context', async (t) => {
  const vault = brain(t);
  const home = join(sandbox(t, 'cairn-weekly-home-'), '.cairn');
  mkdirSync(home, { recursive: true });
  const lines = [];
  const log = (line) => lines.push(line);
  const digest = await workerRunner({ kind: 'brain-digest-weekly', args: { maintenance: 'brain-digest-weekly' }, context: { home, vault, now: NOW.toISOString() }, log });
  assert.deepEqual([digest.written, digest.week, digest.path], [true, '2026-W50', 'Journal/Weekly digest 2026-W50.md']);
  const watch = await workerRunner({ kind: 'backup-watch', args: { maintenance: 'backup-watch', settings: { maxAgeDays: 3 } }, context: { home, now: NOW.toISOString() }, log });
  assert.deepEqual([watch.skipped, watch.reason, watch.maxAgeDays], [true, 'backup not configured', 3]);
  assert.match(lines.join('\n'), /Backup is not configured/);
});
