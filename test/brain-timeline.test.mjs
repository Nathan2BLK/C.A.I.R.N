import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import {
  buildTimeline, markdownText, MAX_LABEL, mermaidLabel, timelineMarkdown, timelineMermaid, timelineNotices,
} from '../core/brain/timeline.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = join(root, 'cli', 'bin', 'cairn.mjs');

function note(vault, path, props, title = path.split('/').at(-1).replace(/\.md$/, '')) {
  const file = join(vault, path);
  mkdirSync(join(file, '..'), { recursive: true });
  const lines = Object.entries({ classification: 'internal', privacy: 'green', ...props })
    .filter(([, value]) => value !== undefined).map(([key, value]) => `${key}: ${value}`);
  writeFileSync(file, `---\n${lines.join('\n')}\n---\n# ${title}\n`);
}

function world() {
  const vault = mkdtempSync(join(tmpdir(), 'cairn-timeline-'));
  mkdirSync(join(vault, '_brain'), { recursive: true });
  writeFileSync(join(vault, '_brain', 'config.json'), JSON.stringify({ schema_version: 2, vault_id: 'demo', owner: 'o' }));
  note(vault, 'Knowledge/Use Postgres.md', { type: 'decision', created: '2025-02-01', status: 'superseded', superseded_by: '"[[Use SQLite]]"' });
  note(vault, 'Knowledge/Use SQLite.md', { type: 'decision', date: '2026-03-10', created: '2026-03-01', supersedes: '"[[Use Postgres]]"' });
  note(vault, 'Releases/v1.0.md', { type: 'reference', created: '2026-01-15' });
  note(vault, 'Knowledge/Launch.md', { type: 'concept', tags: '[milestone]', created: '2026-02-01' });
  note(vault, 'Knowledge/Salary bands.md', { type: 'decision', created: '2026-04-01', classification: 'confidential', privacy: 'red' });
  note(vault, 'Knowledge/Drop vendor.md', { type: 'decision', created: '2026-05-01', supersedes: '"[[Salary bands]]"' });
  note(vault, 'Knowledge/Undated.md', { type: 'decision' });
  note(vault, 'Knowledge/A concept.md', { type: 'concept', created: '2026-01-01' });
  note(vault, 'Journal/2026-01-02.md', { type: 'decision', created: '2026-01-02' });
  return vault;
}

test('timeline: decisions, releases by folder, milestones by tag, supersede chains, classification and undated notes', () => {
  const vault = world();
  try {
    const timeline = buildTimeline(vault);
    assert.deepEqual(timeline.entries.map(({ date, kind, title }) => `${date} ${kind} ${title}`), [
      '2025-02-01 decision Use Postgres',
      '2026-01-15 release v1.0',
      '2026-02-01 milestone Launch',
      '2026-03-10 decision Use SQLite',
      '2026-05-01 decision Drop vendor',
    ]);
    assert.deepEqual(timeline.chains.map(({ date, by, replaced }) => `${by} replaced ${replaced} on ${date}`), [
      'Use SQLite replaced Use Postgres on 2026-03-10',
      'Drop vendor replaced a note not shown here on 2026-05-01',
    ]);
    assert.ok(!JSON.stringify(timeline).includes('Salary'), 'a confidential title never leaks, not even through a supersede link');
    assert.equal(timeline.skipped.hiddenByClassification, 1);
    assert.deepEqual(timeline.skipped.undated, ['Knowledge/Undated.md']);
    assert.equal(timeline.entries[0].retired, true);

    const everything = buildTimeline(vault, { allClasses: true });
    assert.ok(everything.entries.some(({ title }) => title === 'Salary bands'));
    assert.deepEqual(buildTimeline(vault, { kinds: ['release'] }).entries.map(({ title }) => title), ['v1.0']);
    const since = buildTimeline(vault, { since: '2026-03-01' });
    assert.equal(since.entries.length, 2);
    assert.equal(since.skipped.beforeSince, 3);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test('timeline: the cap keeps the most recent entries and says what was cut', () => {
  const vault = world();
  try {
    const timeline = buildTimeline(vault, { max: 2 });
    assert.deepEqual(timeline.entries.map(({ title }) => title), ['Use SQLite', 'Drop vendor']);
    assert.deepEqual(timeline.cut, { count: 3, from: '2025-02-01', to: '2026-02-01', max: 2 });
    const notices = timelineNotices(timeline);
    assert.match(notices[0], /3 older entries \(2025-02-01 to 2026-02-01\) not shown: at most 2/);
    assert.ok(notices.some((line) => /1 confidential or restricted note\(s\) not shown/.test(line)));
    assert.ok(notices.some((line) => /without a date not shown: Knowledge\/Undated\.md/.test(line)));
    assert.match(timelineMarkdown(timeline), /_3 older entries/);
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test('timeline: Mermaid and Markdown labels are escaped', () => {
  const hostile = 'Fix: a;b #1 %%{init}%% <script>x</script> [[y]] `z` "q"\nnext';
  const label = mermaidLabel(hostile);
  for (const forbidden of [':', ';', '#', '%%', '<', '>', '{', '[', '`', '"', '\n']) assert.ok(!label.includes(forbidden), `${forbidden} in ${label}`);
  assert.equal([...mermaidLabel('x'.repeat(200))].length, MAX_LABEL);
  assert.equal(markdownText('a *b* [c](d) <e> | `f`'), 'a \\*b\\* \\[c\\](d) \\<e\\> \\| \\`f\\`');

  const vault = world();
  try {
    note(vault, 'Knowledge/Odd.md', { type: 'decision', created: '2026-06-01' }, 'Split: api; web #2 <b>');
    const diagram = timelineMermaid(buildTimeline(vault), { title: 'demo: history' });
    const lines = diagram.trimEnd().split('\n');
    assert.equal(lines[0], 'timeline');
    assert.equal(lines[1], '    title demo - history');
    assert.ok(lines.includes('    section 2025'));
    assert.ok(lines.includes('        2026-03-10 : Decision Use SQLite, replaced Use Postgres'));
    assert.ok(lines.includes('        2026-06-01 : Decision Split - api, web no. 2 (b)'));
    for (const line of lines.slice(2)) {
      if (line.startsWith('        ')) assert.equal(line.split(' : ').length, 2, `one event per entry here: ${line}`);
    }
  } finally {
    rmSync(vault, { recursive: true, force: true });
  }
});

test('CLI: brain timeline formats, options, notices on stderr, --all-classes refused for another brain', () => {
  const vault = world();
  const other = world();
  const home = mkdtempSync(join(tmpdir(), 'cairn-timeline-home-'));
  const run = (...args) => spawnSync(process.execPath, [cli, 'brain', 'timeline', ...args], {
    cwd: root, encoding: 'utf8', env: { ...process.env, CAIRN_BRAIN: vault, CAIRN_HOME: home, CAIRN_USAGE_DIR: join(home, 'usage') },
  });
  try {
    const mermaid = run();
    assert.equal(mermaid.status, 0, mermaid.stderr);
    assert.match(mermaid.stdout, /^timeline\n {4}title demo history\n/);
    assert.match(mermaid.stderr, /confidential or restricted note\(s\) not shown/);
    const md = run('--format', 'md', '--types', 'decision', '--since', '2026-01-01');
    assert.match(md.stdout, /- \*\*2026-03-10\*\* Decision Use SQLite, replaced Use Postgres on 2026-03-10 \(`Knowledge\/Use SQLite\.md`\)/);
    assert.ok(!md.stdout.includes('Launch'));
    const json = JSON.parse(run('--json', '--all-classes').stdout);
    assert.equal(json.classes, 'all');
    assert.ok(!JSON.stringify(json).includes(vault), 'no absolute path');
    const fromOther = run('--brain', other, '--all-classes');
    assert.equal(fromOther.status, 1);
    assert.match(fromOther.stderr, /only for your own brain/);
    assert.equal(run('--brain', other, '--json').status, 0);
    for (const bad of [['--format', 'svg'], ['--since', '2026-13-40'], ['--max', '0'], ['--types', ','], ['--nope']]) {
      assert.equal(run(...bad).status, 1, bad.join(' '));
    }
  } finally {
    for (const path of [vault, other, home]) rmSync(path, { recursive: true, force: true });
  }
});
