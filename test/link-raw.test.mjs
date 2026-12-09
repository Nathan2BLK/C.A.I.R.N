import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  applyLinkRaw, applySection, BEGIN_MARKER, END_MARKER, extractLinks, formatLink, isMachineLog, matchesPrefix, planLinkRaw, readObsidianIgnore, renderSection,
} from '../core/brain/link-raw.mjs';
import { GRAPH_SEARCH } from '../core/brain/obsidian/generate.mjs';

const cli = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));
const hubFrontMatter = (name) => `---\nid: 01900000-0000-7000-8000-0000000000aa\ntype: work-item\nsummary: "Hub note for ${name} with enough text to be a valid summary."\nowner: tester\norigin: test\nvisibility: personal\nclassification: internal\nprivacy: orange\n---\n# ${name}\n\nHub body.\n`;

function put(root, rel, text) {
  const file = join(root, ...rel.split('/'));
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, text);
}

function makeVault() {
  const directory = mkdtempSync(join(tmpdir(), 'cairn-linkraw-'));
  const vault = join(directory, 'vault');
  mkdirSync(vault);
  mkdirSync(join(vault, '_brain'));
  writeFileSync(join(vault, '_brain', 'config.json'), JSON.stringify({ vault_id: 'v', owner: 'tester', schema_version: 2 }));
  put(vault, 'Tickets/ABC-1 - First/ABC-1.md', hubFrontMatter('ABC-1'));
  put(vault, 'Tickets/ABC-1 - First/drafts/notes.md', 'Raw draft.\n');
  put(vault, 'Tickets/ABC-1 - First/drafts/plan.md', 'Raw plan.\n');
  put(vault, 'Tickets/ABC-1 - First/analysis/deep dive.md', 'Raw analysis.\n');
  put(vault, 'Tickets/ABC-1 - First/top.md', 'Top level raw.\n');
  put(vault, 'Tickets/ABC-1 - First/docs/agent/ACTIVITY_LOG.md', 'machine log\n');
  put(vault, 'Tickets/ABC-2 - Second/ABC-2.md', hubFrontMatter('ABC-2'));
  put(vault, 'Tickets/ABC-2 - Second/drafts/notes.md', 'Another notes file with the same name.\n');
  put(vault, 'Workstreams/Alpha/Alpha.md', hubFrontMatter('Alpha'));
  put(vault, 'Workstreams/Alpha/research - one.md', 'Research.\n');
  put(vault, 'Workstreams/Beta/readme.md', 'A workstream folder with no hub note.\n');
  put(vault, 'Knowledge/Linker.md', '# Linker\n\nSee [[plan]] and [[Tickets/ABC-1 - First/analysis/deep dive]].\n');
  return { directory, vault };
}

const run = (vault, ...args) => spawnSync(process.execPath, [cli, 'brain', 'link-raw', '--vault', vault, ...args], { encoding: 'utf8' });
const hubPath = (vault, rel) => join(vault, ...rel.split('/'));
const snapshot = (vault, rels) => Object.fromEntries(rels.map((rel) => [rel, readFileSync(hubPath(vault, rel), 'utf8')]));
const ALL = ['Tickets/ABC-1 - First/ABC-1.md', 'Tickets/ABC-1 - First/drafts/notes.md', 'Tickets/ABC-1 - First/drafts/plan.md', 'Tickets/ABC-1 - First/analysis/deep dive.md', 'Tickets/ABC-1 - First/top.md', 'Tickets/ABC-1 - First/docs/agent/ACTIVITY_LOG.md', 'Tickets/ABC-2 - Second/ABC-2.md', 'Tickets/ABC-2 - Second/drafts/notes.md', 'Workstreams/Alpha/Alpha.md', 'Workstreams/Alpha/research - one.md', 'Workstreams/Beta/readme.md', 'Knowledge/Linker.md'];

test('link-raw: the graph and the Start bookmark both hide machine logs', () => {
  assert.ok(GRAPH_SEARCH.includes('-path:docs/agent'));
  const bookmarks = JSON.parse(readFileSync(new URL('../vault-template/.obsidian/bookmarks.json', import.meta.url), 'utf8'));
  const graph = bookmarks.items[0].items.find((entry) => entry.type === 'graph');
  assert.equal(graph.options.search, GRAPH_SEARCH);
  assert.equal(isMachineLog('Tickets/K-1/docs/agent/ROADMAP.md'), true);
  assert.equal(isMachineLog('Tickets/K-1/docs/agentic/ROADMAP.md'), false);
  assert.equal(isMachineLog('Tickets/K-1/drafts/agent.md'), false);
});

test('link-raw: a dry run plans the links and writes nothing', () => {
  const { directory, vault } = makeVault();
  try {
    const before = snapshot(vault, ALL);
    const result = run(vault);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^DRY RUN: nothing is written/);
    assert.match(result.stdout, /Back up the vault first/);
    assert.match(result.stdout, /\[\[Tickets\/ABC-1 - First\/drafts\/notes\|notes\]\]/);
    assert.match(result.stdout, /Tickets\/ABC-2 - Second\/drafts\/notes\|notes/);
    assert.doesNotMatch(result.stdout, /ACTIVITY_LOG/, 'machine logs are not listed');
    assert.doesNotMatch(result.stdout, /drafts\/plan\|/, 'a note that is linked from elsewhere is not listed');
    assert.doesNotMatch(result.stdout, /deep dive\|/, 'a full-path link counts as inbound');
    assert.match(result.stdout, /Workstreams\/Beta\/Beta\.md: NO HUB NOTE/);
    assert.deepEqual(snapshot(vault, ALL), before);
    assert.equal(existsSyncLog(vault), false, 'a dry run logs nothing');
    const json = JSON.parse(run(vault, '--json').stdout);
    assert.equal(json.dryRun, true);
    assert.equal(json.totals.missingHubs, 1);
    assert.equal(json.hubs.find((hub) => hub.directory === 'Tickets/ABC-1 - First').links.length, 2, 'top.md and drafts/notes');
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

const existsSyncLog = (vault) => existsSync(join(vault, 'log.md'));

test('link-raw: --write adds one managed section, keeps front matter and body, logs, and is idempotent', () => {
  const { directory, vault } = makeVault();
  try {
    const hub = 'Tickets/ABC-1 - First/ABC-1.md';
    const original = readFileSync(hubPath(vault, hub), 'utf8');
    const first = run(vault, '--write');
    assert.equal(first.status, 0, first.stderr);
    assert.match(first.stderr, /Back up the vault first/);
    const written = readFileSync(hubPath(vault, hub), 'utf8');
    assert.ok(written.startsWith(original.replace(/\s*$/, '')), 'everything before the section is untouched, front matter included');
    assert.equal(written.split(BEGIN_MARKER).length, 2);
    assert.equal(written.split(END_MARKER).length, 2);
    assert.match(written, /## Working files/);
    const section = written.slice(written.indexOf(BEGIN_MARKER));
    assert.ok(section.indexOf('### Top level') < section.indexOf('### drafts'), 'top level first, then subfolders in order');
    assert.match(section, /- \[\[Tickets\/ABC-1 - First\/top\|top\]\]/);
    assert.match(section, /- \[\[Tickets\/ABC-1 - First\/drafts\/notes\|notes\]\]/);
    assert.doesNotMatch(section, /deep dive|ACTIVITY_LOG|ABC-1\|/);
    assert.match(readFileSync(hubPath(vault, 'Workstreams/Alpha/Alpha.md'), 'utf8'), /research - one\|research - one/);
    assert.equal(existsSync(hubPath(vault, 'Workstreams/Beta/Beta.md')), false, 'no hub is invented');
    assert.match(readFileSync(join(vault, 'log.md'), 'utf8'), /note \| link-raw: working-file links in 3 hub note\(s\)/);
    // The raw files are never touched.
    assert.equal(readFileSync(hubPath(vault, 'Tickets/ABC-1 - First/top.md'), 'utf8'), 'Top level raw.\n');
    // Idempotent: the section holds itself up, so a second run changes nothing.
    const after = snapshot(vault, ALL);
    const logBefore = readFileSync(join(vault, 'log.md'), 'utf8');
    const second = run(vault, '--write');
    assert.equal(second.status, 0, second.stderr);
    assert.match(second.stdout, /Wrote 0 hub note\(s\)/);
    assert.deepEqual(snapshot(vault, ALL), after);
    assert.equal(readFileSync(join(vault, 'log.md'), 'utf8'), logBefore, 'no change, no log entry');
    assert.match(second.stdout, /up to date/);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('link-raw: text between and outside the markers is handled exactly; user edits outside survive a refresh', () => {
  const { directory, vault } = makeVault();
  try {
    assert.equal(run(vault, '--write').status, 0);
    const hub = 'Tickets/ABC-1 - First/ABC-1.md';
    const edited = readFileSync(hubPath(vault, hub), 'utf8').replace('Hub body.', 'Hub body, edited by hand.') + '\nTrailing user text.\n';
    writeFileSync(hubPath(vault, hub), edited);
    put(vault, 'Tickets/ABC-1 - First/new file.md', 'Arrived later.\n');
    assert.equal(run(vault, '--write').status, 0);
    const refreshed = readFileSync(hubPath(vault, hub), 'utf8');
    assert.match(refreshed, /Hub body, edited by hand\./);
    assert.match(refreshed, /Trailing user text\./);
    assert.match(refreshed, /new file\|new file/);
    assert.equal(refreshed.split(BEGIN_MARKER).length, 2, 'still one section');
    // Once something links to every file, the section is removed and the rest is kept.
    put(vault, 'Knowledge/All.md', '[[top]] [[notes]] [[Tickets/ABC-1 - First/drafts/notes]] [[new file]]\n');
    assert.equal(run(vault, '--write').status, 0);
    const emptied = readFileSync(hubPath(vault, hub), 'utf8');
    assert.doesNotMatch(emptied, /cairn:working-files|Working files/);
    assert.match(emptied, /Hub body, edited by hand\./);
    assert.match(emptied, /Trailing user text\./);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('link-raw: files with the same name in different folders keep distinct full-path links', () => {
  const { directory, vault } = makeVault();
  try {
    const plan = planLinkRaw(vault);
    const links = plan.hubs.flatMap((hub) => hub.links).filter((link) => link.rel?.endsWith('/drafts/notes.md')).map((link) => link.link);
    assert.deepEqual(links.sort(), ['[[Tickets/ABC-1 - First/drafts/notes|notes]]', '[[Tickets/ABC-2 - Second/drafts/notes|notes]]']);
    // A bare [[notes]] link resolves to one file only (same folder first), so the other stays listed.
    put(vault, 'Tickets/ABC-2 - Second/drafts/peer.md', 'See [[notes]].\n');
    const after = planLinkRaw(vault);
    const second = after.hubs.find((hub) => hub.directory === 'Tickets/ABC-2 - Second');
    assert.ok(!second.links.some((link) => link.rel.endsWith('ABC-2 - Second/drafts/notes.md')), 'same-folder link counts for ABC-2');
    const first = after.hubs.find((hub) => hub.directory === 'Tickets/ABC-1 - First');
    assert.ok(first.links.some((link) => link.rel.endsWith('ABC-1 - First/drafts/notes.md')), 'ABC-1 notes stays listed');
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('link-raw: symlinks are never followed and a hub that is a link or points outside is refused', (t) => {
  const { directory, vault } = makeVault();
  try {
    const outside = join(directory, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'secret-notes.md'), 'Outside the vault.\n');
    writeFileSync(join(outside, 'hub.md'), '# Outside hub\n');
    try {
      symlinkSync(outside, join(vault, 'Tickets', 'ABC-1 - First', 'linked'), 'junction');
      symlinkSync(outside, join(vault, 'Tickets', 'ABC-9 - Linked'), 'junction');
    } catch (error) {
      t.skip(`cannot create links here: ${error.code}`);
      return;
    }
    let fileLink = true;
    try { symlinkSync(join(outside, 'hub.md'), join(vault, 'Workstreams', 'Beta', 'Beta.md'), 'file'); } catch { fileLink = false; }
    const plan = planLinkRaw(vault);
    const all = JSON.stringify(plan);
    assert.doesNotMatch(all, /secret-notes/, 'the linked folder is not followed');
    assert.ok(plan.refused.some((item) => item.path === 'Tickets/ABC-9 - Linked'));
    assert.equal(plan.refused.filter((item) => item.path === 'Tickets/ABC-9 - Linked').length, 1, 'a linked folder is listed once');
    assert.equal(plan.refused.filter((item) => item.path === 'Tickets/ABC-1 - First/linked').length, 1);
    assert.ok(plan.refused.some((item) => item.path === 'Tickets/ABC-1 - First/linked'));
    const beta = plan.hubs.find((hub) => hub.directory === 'Workstreams/Beta');
    if (fileLink) {
      assert.equal(beta.status, 'error', 'a hub that is a link is refused');
      assert.match(beta.error, /refusing/);
    }
    const result = run(vault, '--write');
    assert.equal(result.status, fileLink ? 2 : 0, 'a refused hub makes --write exit 2');
    assert.equal(readFileSync(join(outside, 'hub.md'), 'utf8'), '# Outside hub\n', 'nothing is written through the link');
    assert.equal(readFileSync(join(outside, 'secret-notes.md'), 'utf8'), 'Outside the vault.\n');
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('link-raw: unsafe file names, secrets, CRLF and a missing vault are handled', () => {
  assert.equal(formatLink('Tickets/K-1/a note.md'), '[[Tickets/K-1/a note|a note]]');
  assert.equal(formatLink('Tickets/K-1/odd [x] #1.md'), '[odd x #1](Tickets/K-1/odd%20%5Bx%5D%20%231.md)');
  assert.equal(formatLink('Tickets/K-1/a|b.md'), '[a b](Tickets/K-1/a%7Cb.md)');
  assert.equal(formatLink('Tickets/K-1/f (1).md'), '[[Tickets/K-1/f (1)|f (1)]]');
  assert.deepEqual(extractLinks('[[A/b|alias]] ![[c#h]] [x](d%20e.md) [web](https://x.md) [[e^blk]]').map((link) => link.target), ['A/b', 'c', 'e', 'd e.md']);
  const section = renderSection(['Tickets/K-1/z.md', 'Tickets/K-1/B/y.md', 'Tickets/K-1/a.md'], 'Tickets/K-1');
  assert.ok(section.indexOf('### Top level') < section.indexOf('### B'));
  assert.ok(section.indexOf('[[Tickets/K-1/a|a]]') < section.indexOf('[[Tickets/K-1/z|z]]'));
  assert.throws(() => applySection(`${BEGIN_MARKER}\nx\n`, section), /unbalanced/);
  assert.throws(() => applySection(`${BEGIN_MARKER}\n${END_MARKER}\n${BEGIN_MARKER}\n${END_MARKER}\n`, section), /unbalanced|repeated/);
  assert.equal(applySection('# H\n', null), '# H\n');

  const { directory, vault } = makeVault();
  try {
    const hub = 'Tickets/ABC-1 - First/ABC-1.md';
    writeFileSync(hubPath(vault, hub), `\uFEFF${hubFrontMatter('ABC-1').replaceAll('\n', '\r\n')}`);
    put(vault, `Tickets/ABC-1 - First/ghp_${'a1B2c3D4e5'.repeat(4)}.md`, 'x\n');
    const refused = run(vault, '--write');
    assert.match(refused.stdout, /ABC-1\.md: REFUSED/, 'a file name that looks like a secret is never written into a note');
    rmSync(hubPath(vault, `Tickets/ABC-1 - First/ghp_${'a1B2c3D4e5'.repeat(4)}.md`));
    assert.equal(run(vault, '--write').status, 0);
    const bytes = readFileSync(hubPath(vault, hub));
    assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'BOM kept');
    assert.ok(bytes.toString('utf8').includes('\r\n') && !/[^\r]\n/.test(bytes.toString('utf8')), 'CRLF kept throughout');
  } finally { rmSync(directory, { recursive: true, force: true }); }
  const missing = run(join(tmpdir(), 'cairn-linkraw-does-not-exist'));
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Vault folder not found/);
  assert.equal(spawnSync(process.execPath, [cli, 'brain', 'link-raw', '--bogus'], { encoding: 'utf8' }).status, 1);
});

test('link-raw: a nested ticket folder with its own hub note is its own hub; the parent does not list its files', () => {
  const { directory, vault } = makeVault();
  try {
    put(vault, 'Tickets/ABC-1 - First/ABC-7 - Child/ABC-7.md', hubFrontMatter('ABC-7'));
    put(vault, 'Tickets/ABC-1 - First/ABC-7 - Child/analysis/child file.md', 'Child raw.\n');
    put(vault, 'Tickets/ABC-1 - First/analysis/run-1/readme.md', 'A plain subfolder stays with the parent.\n');
    const plan = planLinkRaw(vault);
    const parent = plan.hubs.find((hub) => hub.directory === 'Tickets/ABC-1 - First');
    const child = plan.hubs.find((hub) => hub.directory === 'Tickets/ABC-1 - First/ABC-7 - Child');
    assert.deepEqual(child.links.map((link) => link.rel), ['Tickets/ABC-1 - First/ABC-7 - Child/analysis/child file.md']);
    assert.ok(!parent.links.some((link) => link.rel.includes('ABC-7 - Child')));
    assert.ok(parent.links.some((link) => link.rel.endsWith('analysis/run-1/readme.md')));
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('link-raw: Obsidian ignore filters, --exclude and --no-obsidian-ignore skip files and are counted', () => {
  const { directory, vault } = makeVault();
  try {
    put(vault, 'Tickets/ABC-1 - First/docs/pages/learn/ref one.md', 'Vendored page.\n');
    put(vault, 'Tickets/ABC-2 - Second/node_modules/pkg/readme.md', 'Dependency readme.\n');
    put(vault, 'docs/pages/top.md', 'Vault-root ignored.\n');
    const listed = (plan) => plan.hubs.flatMap((hub) => hub.links.map((link) => link.rel ?? link));
    // No app.json: nothing is filtered.
    assert.deepEqual(readObsidianIgnore(vault), []);
    assert.ok(listed(planLinkRaw(vault)).some((rel) => rel.includes('docs/pages/learn')));
    // Unreadable or malformed app.json means no filters, never a crash.
    put(vault, '.obsidian/app.json', '{ not json');
    assert.deepEqual(readObsidianIgnore(vault), []);
    put(vault, '.obsidian/app.json', JSON.stringify({ userIgnoreFilters: 'docs/pages/' }));
    assert.deepEqual(readObsidianIgnore(vault), []);
    // Folder prefixes match from the vault root and from any folder of the hub tree; regex filters are not interpreted.
    put(vault, '.obsidian/app.json', JSON.stringify({ userIgnoreFilters: ['_brain/', 'docs/pages/', 'node_modules/', '/^secret.*/', 42, ''] }));
    assert.deepEqual(readObsidianIgnore(vault), ['_brain/', 'docs/pages/', 'node_modules/']);
    const plan = planLinkRaw(vault);
    const rels = listed(plan);
    assert.ok(!rels.some((rel) => rel.includes('docs/pages') || rel.includes('node_modules')));
    assert.ok(rels.includes('Tickets/ABC-1 - First/top.md'), 'other files stay listed');
    assert.equal(plan.totals.excluded, 1, 'the ignored file inside a hub tree is counted (node_modules is never scanned at all)');
    assert.deepEqual(plan.totals.excludePrefixes, ['_brain/', 'docs/pages/', 'node_modules/']);
    const out = run(vault).stdout;
    assert.match(out, /1 file\(s\) excluded by ignore filters \(_brain\/, docs\/pages\/, node_modules\/\)/);
    // The flag turns the app.json filters off; --exclude adds prefixes (also as --exclude=...), and only whole path starts or folders match.
    assert.ok(listed(planLinkRaw(vault, { obsidianIgnore: false })).some((rel) => rel.includes('docs/pages/learn')));
    const only = planLinkRaw(vault, { obsidianIgnore: false, exclude: ['Tickets/ABC-1 - First/drafts/', 'analysis/'] });
    assert.ok(!listed(only).some((rel) => rel.includes('/drafts/') && rel.includes('ABC-1 - First')));
    assert.ok(listed(only).some((rel) => rel.includes('ABC-2 - Second/drafts/notes')), 'a prefix for one ticket leaves the other');
    assert.equal(only.totals.excluded >= 2, true);
    assert.ok(matchesPrefix('Tickets/K/docs/pages/x.md', 'docs/pages/'));
    assert.ok(matchesPrefix('docs/pages/x.md', 'docs/pages/'));
    assert.ok(!matchesPrefix('Tickets/K/mydocs/pages/x.md', 'docs/pages/'));
    assert.ok(!matchesPrefix('a.md', ''));
    const cliOnly = run(vault, '--no-obsidian-ignore', '--exclude', 'Tickets/ABC-2 - Second/', '--exclude=Workstreams/', '--json');
    const json = JSON.parse(cliOnly.stdout);
    assert.deepEqual(json.totals.excludePrefixes, ['Tickets/ABC-2 - Second/', 'Workstreams/']);
    assert.equal(json.hubs.find((hub) => hub.directory === 'Tickets/ABC-2 - Second').links.length, 0);
    assert.equal(run(vault, '--exclude').status, 1);
    // --write with the filters writes none of the excluded files.
    assert.equal(run(vault, '--write').status, 0);
    assert.doesNotMatch(readFileSync(hubPath(vault, 'Tickets/ABC-1 - First/ABC-1.md'), 'utf8'), /docs\/pages|ref one/);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('link-raw: a hub whose new text would hold a secret, has mixed line endings, or already has its own Working files heading is refused alone', () => {
  const { directory, vault } = makeVault();
  try {
    const token = `ghp_${'a1B2c3D4e5'.repeat(4)}`;
    const one = 'Tickets/ABC-1 - First/ABC-1.md';
    const two = 'Tickets/ABC-2 - Second/ABC-2.md';
    const alpha = 'Workstreams/Alpha/Alpha.md';
    writeFileSync(hubPath(vault, one), `${hubFrontMatter('ABC-1')}\nAccess token: ${token}\n`);
    writeFileSync(hubPath(vault, two), `${hubFrontMatter('ABC-2')}\r\nCRLF line.\n`);
    writeFileSync(hubPath(vault, alpha), `${hubFrontMatter('Alpha')}\n## Working files\n\nMy own list.\n`);
    put(vault, 'Tickets/ABC-3 - Third/ABC-3.md', hubFrontMatter('ABC-3'));
    put(vault, 'Tickets/ABC-3 - Third/draft.md', 'Raw.\n');
    const before = snapshot(vault, [one, two, alpha]);
    const dry = run(vault);
    assert.equal(dry.status, 0);
    assert.match(dry.stdout, /ABC-1\.md: REFUSED \(refusing a note whose new text would contain something that looks like a secret\)/);
    assert.match(dry.stdout, /ABC-2\.md: REFUSED \(refusing a note with mixed line endings/);
    assert.match(dry.stdout, /Alpha\.md: REFUSED \(refusing a note that already has its own "Working files" heading/);
    assert.doesNotMatch(dry.stdout, /ABC-1\.md: adds|ABC-2\.md: adds|Alpha\.md: adds/);
    assert.doesNotMatch(dry.stdout, new RegExp(token), 'the secret is never printed');
    assert.match(dry.stdout, /ABC-3\.md: adds/);
    const written = run(vault, '--write');
    assert.equal(written.status, 2, 'refused hubs make --write exit 2');
    assert.deepEqual(snapshot(vault, [one, two, alpha]), before, 'refused hubs are untouched');
    assert.match(readFileSync(hubPath(vault, 'Tickets/ABC-3 - Third/ABC-3.md'), 'utf8'), /Working files/, 'the other hubs still apply');
    // Pure LF stays LF; a heading inside the markers is the managed one, not a duplicate.
    writeFileSync(hubPath(vault, alpha), hubFrontMatter('Alpha'));
    assert.equal(run(vault, '--write').status, 2, 'hubs ABC-1 and ABC-2 are still refused');
    const lf = readFileSync(hubPath(vault, alpha), 'utf8');
    assert.ok(lf.includes('## Working files') && !lf.includes('\r'));
    assert.equal(run(vault, '--write').status, 2);
    assert.equal(readFileSync(hubPath(vault, alpha), 'utf8'), lf, 'a refresh keeps the managed heading single');
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('link-raw: a plan is refused when the hub changed after it was made', () => {
  const { directory, vault } = makeVault();
  try {
    const plan = planLinkRaw(vault);
    writeFileSync(hubPath(vault, 'Tickets/ABC-1 - First/ABC-1.md'), `${hubFrontMatter('ABC-1')}\nEdited meanwhile.\n`);
    assert.throws(() => applyLinkRaw(plan), /changed since the plan/);
    assert.doesNotMatch(readFileSync(hubPath(vault, 'Workstreams/Alpha/Alpha.md'), 'utf8'), /Working files/, 'all or nothing');
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
