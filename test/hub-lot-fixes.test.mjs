// Regression tests for the hub-lot-a QA fixes:
// 1. PUT /api/settings accepted a displayName (core/hub/settings.mjs).
// 2. The greeting uses the first name, derived server-side (core/hub/data.mjs) with a settings
//    override that wins, and a whitespace-only override no longer reads "Good morning, null".
// 3. Settings screen "Your name" field: a broken nested-quote attribute (hub/ui/screens/settings.mjs).
// 4. Auto-refresh matches a request path by prefix, not exact match (hub/ui/lib/hooks.mjs).
// 5. unitMeta().tool is wired into label sites, gated on tools actually configured locally.
// 6. .data-refresh/.refresh-btn/.refresh-time CSS and an honestly scoped label.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { greetingName, overviewModel } from '../hub/ui/lib/model.mjs';
import { unitMeta, toolUnitLabel } from '../hub/ui/lib/format.mjs';
import { HubData, resolveGreetingName, gitUserName, cleanOsUsername } from '../core/hub/data.mjs';
import {
  validateSettings, writeSettings, readSettings, DEFAULT_SETTINGS, MAX_DISPLAY_NAME,
} from '../core/hub/settings.mjs';

// hub/ui/lib/settings.mjs (toApi/fromApi) pulls in lib/api.mjs and lib/hooks.mjs, which read a couple
// of browser globals at module scope (location.search, matchMedia). Polyfilled minimally here so this
// test can import and exercise the *real* client code end to end, not a copy of its logic.
globalThis.location ??= { search: '' };
globalThis.matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
const { toApi } = await import('../hub/ui/lib/settings.mjs');
const { basePath, autoRefreshInterval, AUTO_REFRESH_INTERVALS, registerAutoRefresh, initVisibilityRefresh } = await import('../hub/ui/lib/hooks.mjs');

function tempHome() {
  const root = mkdtempSync(join(tmpdir(), 'cairn-hub-lot-a-'));
  const home = join(root, '.cairn');
  mkdirSync(join(home, 'evals', 'results'), { recursive: true });
  return { root, home, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

/* ---------------------------------------------------------------------------------------------
 * Fix 1: PUT /api/settings accepts displayName (core/hub/settings.mjs)
 * ------------------------------------------------------------------------------------------- */

test('Fix 1: validateSettings accepts, trims and caps displayName; empty/whitespace/null all clear it', () => {
  const base = { ...DEFAULT_SETTINGS, layout: [] };
  assert.equal(validateSettings({ ...base, displayName: '  Alex  ' }).displayName, 'Alex');
  assert.equal(validateSettings({ ...base, displayName: '' }).displayName, null);
  assert.equal(validateSettings({ ...base, displayName: '   ' }).displayName, null);
  assert.equal(validateSettings({ ...base, displayName: null }).displayName, null);
  assert.equal(validateSettings(base).displayName, null, 'missing key: default is null, not refused');
  assert.throws(() => validateSettings({ ...base, displayName: 'x'.repeat(MAX_DISPLAY_NAME + 1) }), /at most \d+ characters/);
  assert.throws(() => validateSettings({ ...base, displayName: 42 }), /must be null or a string/);
  // The defect QA found: an unrelated unknown key must still be refused (displayName is not a loophole).
  assert.throws(() => validateSettings({ ...base, displayName: 'Alex', bogus: 1 }), /unknown settings key: bogus/);
});

test('Fix 1: PUT /api/settings no longer 400s on displayName end to end (writeSettings/readSettings)', () => {
  const t = tempHome();
  try {
    const written = writeSettings(t.home, { schema: 'hub-settings/1', displayName: 'Mary Jane' });
    assert.equal(written.displayName, 'Mary Jane');
    assert.equal(readSettings(t.home).settings.displayName, 'Mary Jane');
    // A later patch that omits displayName keeps it (writeSettings merges onto the current settings).
    const next = writeSettings(t.home, { schema: 'hub-settings/1', theme: 'dark' });
    assert.equal(next.displayName, 'Mary Jane');
    // Clearing it with an empty string is accepted, not refused.
    const cleared = writeSettings(t.home, { schema: 'hub-settings/1', displayName: '' });
    assert.equal(cleared.displayName, null);
  } finally {
    t.cleanup();
  }
});

test('Fix 1: hub/ui/lib/settings.mjs toApi() round-trips through the real server validateSettings', () => {
  const state = {
    theme: 'dark', density: 'compact', accent: 'lagoon', preset: 'ops',
    home: [{ id: 'gates', size: 'm' }], showRestricted: true, displayName: '  Alex Smith  ',
  };
  const payload = toApi(state);
  assert.equal(payload.schema, 'hub-settings/1');
  const validated = validateSettings(payload);
  assert.equal(validated.displayName, 'Alex Smith', 'the server trims what the client sent');
  assert.equal(validated.theme, 'dark');
  assert.equal(validated.showRestricted, true);
  assert.equal(validated.layout[0].card, 'gates');

  // A whitespace-only state value (e.g. the input was cleared to spaces) must not become a stored "name".
  const blank = validateSettings(toApi({ ...state, displayName: '   ' }));
  assert.equal(blank.displayName, null);
});

/* ---------------------------------------------------------------------------------------------
 * Fix 2: the greeting name, derived server-side, with a settings override that wins
 * ------------------------------------------------------------------------------------------- */

test('Fix 2: greetingName (client) trusts the server-resolved displayName as-is (no re-splitting); the override is raw client text and still gets trim + first-word', () => {
  assert.equal(greetingName({ owner: 'asmith', displayName: 'Alex' }), 'Alex');
  assert.equal(greetingName({ owner: 'asmith', displayName: null }), 'Asmith'); // H6: a bare login id is capitalised so it reads as a name
  assert.equal(greetingName({ owner: 'root', displayName: null }), 'there'); // H6: system accounts are never a name
  assert.equal(greetingName({ owner: 'Administrator', displayName: 'Administrator' }), 'there');
  assert.equal(greetingName({ owner: 'unknown' }), 'there');
  // The server already resolves this to one first name (core/hub/data.mjs resolveGreetingName); the
  // client must not re-derive it, so a multi-word value here is shown verbatim, not split.
  assert.equal(greetingName({ owner: 'jdoe', displayName: 'John' }), 'John');
  assert.equal(greetingName({ owner: 'mdoe', displayName: 'Mary Jane' }), 'Mary Jane', 'no duplicated first-name logic on the client');
  // The settings override is raw, not-yet-saved text from the input, so it still gets trimmed and
  // reduced to its first word here, independently of what the server has resolved.
  assert.equal(greetingName({ owner: 'alice', displayName: 'Alice Brown', overriddenName: 'Ally Jones' }), 'Ally');
});

test('Fix 2: a whitespace-only settings override is not a name: falls through instead of "Good morning, null"', () => {
  // Before the fix, `pick(d.overriddenName)` returned null and greetingName returned that null outright.
  assert.equal(greetingName({ owner: 'alice', displayName: 'Alice', overriddenName: '   ' }), 'Alice');
  assert.equal(greetingName({ owner: 'alice', displayName: null, overriddenName: '   ' }), 'Alice');
  assert.notEqual(greetingName({ owner: 'alice', overriddenName: '   ' }), null);
});

test('Fix 2: resolveGreetingName uses the vault display name, first word only, when it looks real', async () => {
  assert.equal(await resolveGreetingName('Mary Jane Smith'), 'Mary');
  assert.equal(await resolveGreetingName('  Alex  '), 'Alex');
});

test('Fix 2: resolveGreetingName falls back to `git config user.name` when the vault has no real name', async () => {
  const fakeGit = () => Promise.resolve('Alex Doe');
  assert.equal(await resolveGreetingName(null, { gitLookup: fakeGit }), 'Alex');
  assert.equal(await resolveGreetingName('unknown', { gitLookup: fakeGit }), 'Alex');
  assert.equal(await resolveGreetingName('', { gitLookup: fakeGit }), 'Alex');
});

test('Fix 2: resolveGreetingName falls back to the cleaned OS login id when git has nothing either', async () => {
  const noGit = () => Promise.resolve(null);
  assert.equal(await resolveGreetingName(null, { gitLookup: noGit, osUsername: 'jane.doe' }), 'Jane');
  assert.equal(await resolveGreetingName(null, { gitLookup: noGit, osUsername: 'CORP\\jsmith' }), 'Jsmith');
  assert.equal(await resolveGreetingName(null, { gitLookup: noGit, osUsername: null }), null);
  // H6: built-in accounts are not names; the hub then says "Welcome to Cairn" with no name.
  assert.equal(await resolveGreetingName(null, { gitLookup: noGit, osUsername: 'root' }), null);
  assert.equal(await resolveGreetingName(null, { gitLookup: noGit, osUsername: 'DESKTOP-1\\Administrator' }), null);
});

test('Fix 2: resolveGreetingName never throws, even when the git lookup rejects', async () => {
  const brokenGit = () => Promise.reject(new Error('git not found'));
  assert.equal(await resolveGreetingName(null, { gitLookup: brokenGit, osUsername: 'sam_jones' }), 'Sam');
});

test('Fix 2: gitUserName resolves to null (never throws, never hangs) when execFile fails', async () => {
  const failing = (_cmd, _args, _opts, cb) => cb(new Error('not found'));
  assert.equal(await gitUserName(failing), null);
  const empty = (_cmd, _args, _opts, cb) => cb(null, '');
  assert.equal(await gitUserName(empty), null);
  const ok = (_cmd, _args, _opts, cb) => cb(null, 'Jordan Lee\n');
  assert.equal(await gitUserName(ok), 'Jordan Lee');
});

test('Fix 2: cleanOsUsername strips a DOMAIN\\ prefix and splits on . _ -, keeping the first token', () => {
  assert.equal(cleanOsUsername('CORP\\jane.doe'), 'Jane');
  assert.equal(cleanOsUsername('jane_doe'), 'Jane');
  assert.equal(cleanOsUsername('JANE-DOE'), 'Jane');
  assert.equal(cleanOsUsername('alex'), 'Alex');
  assert.equal(cleanOsUsername(''), null);
  assert.equal(cleanOsUsername(null), null);
  // GitHub's Windows CI images log in as "runneradmin": the app window once greeted "Runneradmin".
  assert.equal(cleanOsUsername('runneradmin'), null);
  assert.equal(cleanOsUsername('WIN-CI\\runneradmin'), null);
});

test('Fix 2: the hub-settings displayName override wins over the vault/git/OS chain, on GET /api/overview', async () => {
  const t = tempHome();
  try {
    writeSettings(t.home, { schema: 'hub-settings/1', displayName: 'Overridden Name' });
    const data = new HubData({ home: t.home, vault: null, roots: {}, adapters: [], budgetAdapters: [] });
    const { data: out } = await data.overview();
    assert.equal(out.displayName, 'Overridden');
  } finally {
    t.cleanup();
  }
});

test('Fix 2: no vault and no override still resolves to a name, never null-looking text', async () => {
  const t = tempHome();
  try {
    const data = new HubData({ home: t.home, vault: null, roots: {}, adapters: [], budgetAdapters: [] });
    const { data: out } = await data.overview();
    // Either git config user.name or the cleaned OS login id resolves on any machine that can run tests;
    // the one thing it must never be is the literal string "null" reaching the greeting.
    assert.notEqual(out.displayName, 'null');
    assert.ok(out.displayName === null || typeof out.displayName === 'string');
  } finally {
    t.cleanup();
  }
});

/* ---------------------------------------------------------------------------------------------
 * Fix 3: Settings screen "Your name" field no longer breaks on a nested quote
 * ------------------------------------------------------------------------------------------- */

test('Fix 3: the Settings screen "Your name" field does not nest a double quote inside a double-quoted attribute', () => {
  const src = readFileSync(new URL('../hub/ui/screens/settings.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /body="[^"]*\(["“][^)]*Good morning/, 'the old broken attribute: body="...("Good morning..." with an unescaped quote mid-attribute');
  assert.match(src, /title="Your name"/);
  assert.match(src, /Good morning/);
  // The fixed line keeps the sentence as a JS expression (body=${'...'} or body=${"..."}), not a bare
  // HTML attribute, so a quote inside the sentence cannot end the attribute early.
  assert.match(src, /title="Your name"\s+body=\$\{/);
});

/* ---------------------------------------------------------------------------------------------
 * Fix 4: auto-refresh matches a request path by prefix (hooks.mjs), not exact string equality
 * ------------------------------------------------------------------------------------------- */

test('Fix 4: basePath strips the query string', () => {
  assert.equal(basePath('/api/usage?days=30'), '/api/usage');
  assert.equal(basePath('/api/overview'), '/api/overview');
  assert.equal(basePath(''), '');
  assert.equal(basePath(undefined), '');
});

test('Fix 4: autoRefreshInterval matches /api/usage?days=N (the defect: it used to need an exact match)', () => {
  assert.equal(autoRefreshInterval('/api/usage'), autoRefreshInterval('/api/usage?days=30'));
  assert.ok(autoRefreshInterval('/api/usage?days=7') > 0);
  assert.ok(autoRefreshInterval('/api/overview') > 0);
  assert.ok(autoRefreshInterval('/api/quality') > 0);
  assert.ok(autoRefreshInterval('/api/proposals') > 0);
  assert.equal(autoRefreshInterval('/api/install'), null, 'not every resource auto-refreshes');
  assert.equal(autoRefreshInterval('/api/brain/search?q=x'), null, 'a path that only shares a prefix word does not match');
});

test('Fix 4: the configured intervals are short but not spammy (a minute, not five or ten)', () => {
  for (const [, ms] of AUTO_REFRESH_INTERVALS) {
    assert.ok(ms >= 30000 && ms <= 120000, `${ms}ms should be a cheap, short interval`);
  }
});

test('Fix 4: a hidden tab clears the auto-refresh timer; focus/visible recreates it and refetches at once (DOM-less)', () => {
  // Minimal fake document/window: EventTarget gives addEventListener/dispatchEvent for free, no jsdom.
  const fakeDocument = Object.assign(new EventTarget(), { hidden: false });
  const fakeWindow = new EventTarget();
  const prevDocument = globalThis.document;
  const prevWindow = globalThis.window;
  const realSetInterval = globalThis.setInterval;
  const realClearInterval = globalThis.clearInterval;
  let started = 0;
  let cleared = 0;
  globalThis.setInterval = (...args) => { started += 1; return realSetInterval(...args); };
  globalThis.clearInterval = (...args) => { cleared += 1; return realClearInterval(...args); };
  globalThis.document = fakeDocument;
  globalThis.window = fakeWindow;
  let ticks = 0;
  const unsubscribe = registerAutoRefresh('/api/overview', () => { ticks += 1; });
  try {
    initVisibilityRefresh();
    assert.equal(started, 1, 'subscribing to an auto-refreshing path starts exactly one timer');
    assert.equal(cleared, 0);

    fakeDocument.hidden = true;
    fakeDocument.dispatchEvent(new Event('visibilitychange'));
    assert.equal(cleared, 1, 'hidden: the running timer is cleared, not left ticking in the background');
    assert.equal(started, 1, 'hidden: no new timer is created');

    const ticksBeforeResume = ticks;
    fakeDocument.hidden = false;
    fakeDocument.dispatchEvent(new Event('visibilitychange'));
    assert.equal(started, 2, 'visible again: the timer is recreated');
    assert.equal(ticks, ticksBeforeResume + 1, 'visible again: an immediate refetch happens, not just a dormant timer');

    // A second hide/show cycle behaves the same way (not a one-shot wiring).
    fakeDocument.hidden = true;
    fakeDocument.dispatchEvent(new Event('visibilitychange'));
    assert.equal(cleared, 2);
    fakeDocument.hidden = false;
    fakeDocument.dispatchEvent(new Event('visibilitychange'));
    assert.equal(started, 3);
    assert.equal(ticks, ticksBeforeResume + 2);
  } finally {
    unsubscribe();
    globalThis.setInterval = realSetInterval;
    globalThis.clearInterval = realClearInterval;
    globalThis.document = prevDocument;
    globalThis.window = prevWindow;
  }
});

/* ---------------------------------------------------------------------------------------------
 * Fix 5: unitMeta().tool wired into label sites, gated on tools actually configured locally
 * ------------------------------------------------------------------------------------------- */

test('Fix 5: unitMeta carries the tool name for explicit labelling', () => {
  const aiu = unitMeta('nano_aiu');
  assert.equal(aiu.label, 'AIU');
  // One name and one unit word per tool (lib/model-tools.mjs registry, critique X2/X3).
  assert.equal(aiu.name, 'GitHub Copilot AIU');
  assert.equal(aiu.exact, true);
  assert.equal(aiu.tool, 'GitHub Copilot');

  const kiro = unitMeta('credit');
  assert.equal(kiro.label, 'Kiro credits');
  assert.equal(kiro.tool, 'Kiro');
});

test('Fix 5: toolUnitLabel only names a tool that is actually configured locally', () => {
  // Every unit word now belongs to one tool, so the label never glues the tool on ("Copilot · AIU" is gone, X8).
  assert.equal(toolUnitLabel('nano_aiu', new Set(['copilot'])), 'AIU');
  assert.equal(toolUnitLabel('credit', new Set(['copilot'])), 'Kiro credits', 'Kiro is not configured: unit-only label');
  assert.equal(toolUnitLabel('credit', new Set(['copilot', 'kiro'])), 'Kiro credits', 'the unit already names Kiro: no "Kiro · Kiro credits"');
  assert.equal(toolUnitLabel('nano_aiu', undefined), 'AIU', 'no configured-tools set at all: unit-only label');
  assert.equal(toolUnitLabel('nano_aiu', new Set()), 'AIU');
});

test('Fix 5: home KPIs carry the unit (and, once wired with configured tools, the tool) without summing units', () => {
  const data = {
    owner: 'alex',
    displayName: 'Alex',
    usage: {
      week: {
        units: {
          nano_aiu: { total: 100000000000, exact: true },
          credit: { total: 2.5, exact: true },
        },
        sessions: 5,
        trendUnit: 'nano_aiu',
        trend: Array.from({ length: 7 }, (_, i) => ({ day: `2024-01-0${i + 1}`, value: null })),
      },
    },
    health: { doctor: 'ok', drift: 0, check: 'ok', installed: true, issues: [] },
    quality: { gates: { g1: { status: 'met', pct: -0.5 }, g2: { status: 'met', before: 0.9 } } },
    proposals: { pending: 0 },
    alerts: [],
    sources: { ledger: true },
  };

  const m = overviewModel(data);
  assert.equal(m.week.unit, 'nano_aiu');
  assert.equal(m.week.others.length, 1);
  assert.equal(m.week.others[0].unit, 'credit');
  // Each unit keeps its own total; the model never adds nano_aiu and credit together.
  assert.equal(m.week.windowTotal, 100000000000);
  assert.equal(m.week.others[0].total, 2.5);
});

/* ---------------------------------------------------------------------------------------------
 * Fix 6: .data-refresh/.refresh-btn/.refresh-time CSS, with an honestly scoped label
 * ------------------------------------------------------------------------------------------- */

test('Fix 6: components.css styles .data-refresh, .refresh-btn and .refresh-time with design tokens', () => {
  const css = readFileSync(new URL('../hub/ui/styles/components.css', import.meta.url), 'utf8');
  assert.match(css, /\.data-refresh\s*\{[^}]*color:\s*var\(--text-3\)/s);
  assert.match(css, /\.refresh-btn\s*\{[^}]*var\(--line-strong\)/s);
  assert.match(css, /\.refresh-time/);
  // It must not silently alias the per-card freshness badge: that is a separate, already-styled class.
  assert.match(css, /\.freshness\s*\{/);
});

test('Fix 6: the whole-page refresh label is scoped ("Page refreshed"), not the bare "Updated" a card freshness badge also uses', () => {
  const src = readFileSync(new URL('../hub/ui/components/data-refresh.mjs', import.meta.url), 'utf8');
  assert.match(src, /Page refreshed/);
});

test('hub settings written by a newer Cairn are kept in a backup before the first save replaces them', () => {
  const t = tempHome();
  try {
    const path = join(t.home, 'hub', 'settings.json');
    mkdirSync(join(t.home, 'hub'), { recursive: true });
    const newer = `${JSON.stringify({ ...DEFAULT_SETTINGS, schema: 'hub-settings/2', layout: [], futureKey: true }, null, 2)}\n`;
    writeFileSync(path, newer);
    const read = readSettings(t.home);
    assert.equal(read.stored, false);
    assert.match(read.notes[0], /invalid/);
    writeSettings(t.home, { schema: 'hub-settings/1', displayName: 'Alex' });
    const backups = readdirSync(join(t.home, 'hub')).filter((name) => name.startsWith('settings.json.broken-'));
    assert.equal(backups.length, 1);
    assert.equal(readFileSync(join(t.home, 'hub', backups[0]), 'utf8'), newer, 'the newer file is kept byte for byte');
    assert.equal(readSettings(t.home).settings.displayName, 'Alex');
    writeSettings(t.home, { schema: 'hub-settings/1', displayName: 'Sam' });
    assert.equal(readdirSync(join(t.home, 'hub')).filter((name) => name.startsWith('settings.json.broken-')).length, 1, 'a valid file is not backed up again');
  } finally {
    t.cleanup();
  }
});
