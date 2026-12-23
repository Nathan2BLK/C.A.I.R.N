import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { doctorKeepingEngines } from '../core/doctor.mjs';
import { HubData } from '../core/hub/data.mjs';
import { Snapshot } from '../core/hub/util.mjs';
import { setPackAgentEnabled } from '../core/packs.mjs';
import { createWait, follow } from '../hub/ui/lib/wait.mjs';
import { teamModel } from '../hub/ui/lib/model-team.mjs';

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
function watch() { const seen = []; return { seen, show: (on) => seen.push(on) }; }

test('a control shows work until its promise ends, and lets go when it fails', async () => {
  for (const fail of [false, true]) {
    const { seen, show } = watch();
    const errors = [];
    let settle;
    const work = new Promise((resolve, reject) => { settle = fail ? () => reject(new Error('no')) : resolve; });
    assert.equal(follow(work, show, { delay: 0, failed: (error) => errors.push(error.message) }), true);
    await tick(5);
    assert.deepEqual(seen, [true]);
    settle();
    await tick();
    assert.deepEqual(seen, [true, false]);
    assert.deepEqual(errors, fail ? ['no'] : []);
  }
  assert.equal(follow(undefined, () => {}), false, 'a handler that returns nothing has nothing to show');
});

test('short work shows no spinner', async () => {
  const { seen, show } = watch();
  follow(Promise.resolve(), show, { delay: 10 });
  await tick(25);
  assert.deepEqual(seen, [false]);
});

test('an action with a preview shows work only once confirmed, and nothing when cancelled', async () => {
  const confirmed = createWait();
  const a = watch();
  follow(confirmed.promise, a.show, { delay: 0 });
  await tick(5);
  assert.deepEqual(a.seen, []);
  confirmed.begin();
  await tick(5);
  assert.deepEqual(a.seen, [true]);
  confirmed.end();
  await tick();
  assert.deepEqual(a.seen, [true, false]);

  const cancelled = createWait();
  const b = watch();
  follow(cancelled.promise, b.show, { delay: 0 });
  cancelled.end();
  await tick(5);
  assert.deepEqual(b.seen, [false]);
});

test('a snapshot invalidated while it computes never serves the state from before the change', async () => {
  let state = 'before';
  const release = [];
  const snapshot = new Snapshot(async () => { const read = state; await new Promise((resolve) => release.push(resolve)); return read; }, { ttl: 60000 });
  const early = snapshot.get();
  state = 'after';
  snapshot.invalidate();
  const late = snapshot.get();
  release[0]();
  await tick();
  release[1]();
  assert.equal((await late).value, 'after');
  assert.equal((await early).value, 'after', 'a reader that was already waiting gets the new state too');
  assert.equal((await snapshot.get()).value, 'after');
  assert.equal(release.length, 2, 'the new state is computed once');
});

test('programs found once are not started again for the next doctor report', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'cairn-wait-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const started = [];
  const detectEngine = (id) => { started.push(id); return { id, known: true, found: false, version: null, via: null, reason: 'not-found' }; };
  const first = doctorKeepingEngines({ home, allEngines: true, detectEngine });
  assert.ok(started.length > 0);
  const count = started.length;
  const second = doctorKeepingEngines({ home, allEngines: true, detectEngine, engines: first.found });
  assert.equal(started.length, count);
  assert.deepEqual(second.report.engines, first.report.engines);
});

test('the hub reuses found programs after a change and looks again on "Check again"', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'cairn-wait-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const data = new HubData({ home, adapters: [], budgetAdapters: [] });
  const given = [];
  data.offThread = async (_kind, args) => { given.push(Object.keys(args.engines)); return { report: {}, found: { ...args.engines, pandoc: { id: 'pandoc' } } }; };
  await data.doctor.get();
  data.engines.at = 1; // Long ago: a change still reuses what was found.
  data.invalidate('doctor');
  await data.doctor.get();
  await data.doctor.refresh(); // A routine refresh past the limit looks again.
  await data.doctor.refresh();
  data.recheckDoctor();
  await data.doctor.get();
  assert.deepEqual(given, [[], ['pandoc'], [], ['pandoc'], []]);
});

test('an agent turned off leaves the team and is listed as turned off', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'cairn-wait-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const data = new HubData({ home, adapters: [], budgetAdapters: [] });
  const names = () => data.agents().data.agents.map(({ name }) => name);
  assert.ok(names().includes('docs-keeper'));
  assert.deepEqual(data.agents().data.turnedOff, []);
  setPackAgentEnabled({ home, pack: 'dev', agent: 'docs-keeper', enabled: false });
  assert.ok(!names().includes('docs-keeper'));
  assert.deepEqual(data.agents().data.turnedOff, [{ name: 'docs-keeper', pack: 'dev' }]);
  assert.deepEqual(teamModel(data.agents()).turnedOff, [{ name: 'docs-keeper', label: 'Docs keeper', pack: 'dev' }]);
  setPackAgentEnabled({ home, pack: 'dev', agent: 'docs-keeper', enabled: true });
  assert.ok(names().includes('docs-keeper'));
});

test('snapshot: a value past its ttl is read again before it is served, for a bounded time', async () => {
  let n = 0;
  let wait = 0;
  const snapshot = new Snapshot(async () => { await new Promise((done) => setTimeout(done, wait)); n += 1; return n; }, { ttl: 5, waitStale: 60 });
  assert.equal((await snapshot.get()).value, 1);
  await new Promise((done) => setTimeout(done, 20));
  assert.equal((await snapshot.get()).value, 2, 'the first read after a pause is the new state');
  await new Promise((done) => setTimeout(done, 20));
  wait = 400;
  assert.equal((await snapshot.get()).value, 2, 'a slow read does not hold the page: the old value is served');
  await snapshot.running;
  assert.equal(snapshot.value, 3);
});
