import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { NOTE_TYPES } from '../core/brain/validate.mjs';
import { DEFAULT_ROLES } from '../core/brain/config.mjs';
import {
  checkFiles, generateGraph, generateTypes, GRAPH_DISPLAY, LAYER_COLOURS, NOTE_TYPE_COLOURS, NOTE_TYPE_PALETTE, PALETTE, TEMPLATE_ROOT, writeFiles,
} from '../core/brain/obsidian/generate.mjs';
import { buildDemoNotes } from '../core/brain/obsidian/demo.mjs';
import { findSecretCategory } from '../core/brain/secrets.mjs';
import { parseNote } from '../core/brain/frontmatter.mjs';
import { validateNote } from '../core/brain/validate.mjs';
import {
  contrastRatio, lintRecommended, lintSnippet, lintSnippetsDir, parseColour,
} from '../core/brain/obsidian/lint.mjs';
import { collectTerms, listRepoFiles, REPO_ROOT, scanLeaks } from '../core/spec/leak-guard.mjs';
import { ORG_PACKS } from '../core/spec/layers.mjs';

const orgTerms = collectTerms().terms;

const obsidian = join(TEMPLATE_ROOT, '.obsidian');
const snippets = join(obsidian, 'snippets');
const readJson = (path) => {
  const text = readFileSync(path, 'utf8');
  assert.ok(!text.startsWith('\uFEFF'), `${path} has a BOM`);
  return JSON.parse(text);
};
const walk = (directory) => readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
  const path = join(directory, entry.name);
  return entry.isDirectory() ? walk(path) : [path];
});
const roles = readJson(join(TEMPLATE_ROOT, '_brain', 'config.json')).roles;
const bases = readdirSync(join(TEMPLATE_ROOT, 'Maps')).filter((file) => file.endsWith('.base'));

test('obsidian: types.json and graph.json equal the generated output, and the check notices a difference', () => {
  assert.deepEqual(checkFiles(TEMPLATE_ROOT), { ok: true, differences: [] });
  const copy = mkdtempSync(join(tmpdir(), 'cairn-obs-'));
  try {
    cpSync(obsidian, join(copy, '.obsidian'), { recursive: true });
    const graph = join(copy, '.obsidian', 'graph.json');
    writeFileSync(graph, readFileSync(graph, 'utf8').replace('[type:decision]', '[type:ticket]'));
    rmSync(join(copy, '.obsidian', 'types.json'));
    assert.deepEqual(checkFiles(copy).differences, [
      { path: '.obsidian/types.json', reason: 'missing' },
      { path: '.obsidian/graph.json', reason: 'different' },
    ]);
    writeFiles(copy);
    assert.equal(checkFiles(copy).ok, true);
  } finally { rmSync(copy, { recursive: true, force: true }); }
});

test('obsidian: one graph colour per note type, no legacy ticket type, schema properties typed', () => {
  const queries = generateGraph().colorGroups.map((group) => group.query);
  assert.deepEqual(queries, NOTE_TYPES.map((type) => `[type:${type}]`));
  assert.ok(!queries.includes('[type:ticket]'));
  assert.equal(new Set(Object.values(NOTE_TYPE_COLOURS)).size, NOTE_TYPES.length, 'colours are distinct');
  const { types } = generateTypes();
  for (const property of ['id', 'type', 'summary', 'owner', 'origin', 'visibility', 'classification', 'privacy']) assert.equal(types[property], 'text');
  assert.equal(types.tags, 'tags');
  assert.equal(types.topics, 'multitext');
});

test('obsidian: the graph hides templates, Bases and infrastructure, which carry a type but are not knowledge', () => {
  const { search } = generateGraph();
  for (const excluded of ['-path:Templates', '-path:Maps', '-path:_brain', '-path:Journal', '-file:AGENTS', '-file:log', '-file:Home']) assert.ok(search.includes(excluded), `graph search keeps ${excluded}`);
  assert.equal(readJson(join(obsidian, 'graph.json')).search, search);
  // Every template carries a note type, which is exactly why it would be coloured in the graph.
  const templates = readdirSync(join(TEMPLATE_ROOT, 'Templates')).filter((file) => file.endsWith('.md'));
  assert.ok(templates.length > 0);
  for (const file of templates) assert.match(readFileSync(join(TEMPLATE_ROOT, 'Templates', file), 'utf8'), /^type: /m, file);
});

test('obsidian: graph forces are tuned (clusters, not a hairball or loose dots) and stay inside Obsidian ranges', () => {
  const graph = readJson(join(obsidian, 'graph.json'));
  assert.deepEqual(Object.fromEntries(Object.keys(GRAPH_DISPLAY).map((key) => [key, graph[key]])), { ...GRAPH_DISPLAY });
  assert.ok(graph.linkDistance >= 60 && graph.linkDistance <= 160, 'short links keep clusters tight');
  assert.ok(graph.repelStrength >= 8 && graph.repelStrength <= 16, 'enough repel to separate clusters');
  assert.ok(graph.centerStrength >= 0.2 && graph.centerStrength <= 0.5, 'a centre pull that does not collapse nodes');
  assert.ok(graph.linkStrength > 0 && graph.linkStrength <= 1);
  assert.ok(graph.nodeSizeMultiplier >= 1 && graph.nodeSizeMultiplier <= 2);
  assert.ok(graph.lineSizeMultiplier > 0 && graph.lineSizeMultiplier <= 1);
  assert.ok(graph.textFadeMultiplier < 0, 'labels show without zooming in');
  assert.equal(graph.showOrphans, false, 'orphans are listed by Maps/Orphans.base, not drawn as loose dots');
  assert.equal(graph.hideUnresolved, true);
  assert.equal(graph.showArrow, false);
});

test('obsidian: the palette is one source: graph colour groups and the explorer snippet agree', () => {
  const graph = readJson(join(obsidian, 'graph.json'));
  const byType = Object.fromEntries(graph.colorGroups.map((group) => [group.query.slice(6, -1), group.color.rgb.toString(16).toUpperCase().padStart(6, '0')]));
  for (const type of NOTE_TYPES) assert.equal(byType[type], PALETTE[NOTE_TYPE_PALETTE[type]], `graph colour of ${type}`);
  assert.equal(byType['work-item'], PALETTE.peach, 'tickets are peach');
  assert.equal(byType.workstream, PALETTE.pink, 'workstreams are pink');
  const css = readFileSync(join(snippets, 'cairn-explorer.css'), 'utf8');
  const block = (selector) => new RegExp(`${selector}\\s*\\{([^}]*)\\}`).exec(css)[1];
  const vars = (text) => Object.fromEntries([...text.matchAll(/--cairn-([a-z]+):\s*(#[0-9a-f]{6})/gi)].map((match) => [match[1], match[2].slice(1).toUpperCase()]));
  const dark = vars(block('body'));
  const light = vars(block('\\.theme-light'));
  for (const [folder, colour] of Object.entries(LAYER_COLOURS)) {
    const name = folder.toLowerCase();
    assert.equal(dark[name], PALETTE[colour], `explorer colour of ${folder} equals the graph palette`);
    assert.ok(light[name] && light[name] !== dark[name], `${folder} has a darker light-theme colour`);
    assert.ok(css.includes(`.nav-folder-title[data-path="${folder}"]`), `${folder} folder rule`);
    assert.ok(css.includes(`:has(> .nav-folder-title[data-path="${folder}"])`), `${folder} indent guide rule`);
  }
  // The layer colour of a note type's folder equals the graph colour of the types that live there.
  assert.equal(PALETTE[LAYER_COLOURS.Work], byType['work-item']);
  assert.equal(PALETTE[LAYER_COLOURS.Systems], byType.system);
  assert.equal(PALETTE[LAYER_COLOURS.Teams], byType.team);
  assert.equal(PALETTE[LAYER_COLOURS.People], byType.person);
  const distance = (a, b) => Math.hypot(...[0, 2, 4].map((i) => Number.parseInt(a.slice(i, i + 2), 16) - Number.parseInt(b.slice(i, i + 2), 16)));
  assert.ok(distance(byType.person, byType.workstream) >= 55, 'person and workstream are clearly different colours');
  assert.notEqual(byType.person, PALETTE.flamingo, 'person left the pink family of workstream');
  assert.equal(PALETTE[LAYER_COLOURS.Procedures], byType.procedure);
  assert.equal(PALETTE[LAYER_COLOURS.Sources], byType.source);
  assert.equal(PALETTE[LAYER_COLOURS.Maps], byType.topic);
  assert.equal(PALETTE[LAYER_COLOURS.Knowledge], byType.decision);
  assert.match(css, /\[data-path="_brain"\][^{]*\{[^}]*opacity/);
  // Falls back to Obsidian variables, never a theme's private ones.
  assert.match(css, /var\(--cairn-folder, var\(--nav-item-color\)\)/);
});

test('obsidian: Bases only name folders that exist in the roles, known note types and known properties', () => {
  assert.ok(bases.length >= 11, 'Knowledge, Procedures, Systems, Teams, People, Sources, Work, Inbox, Needs attention, Topics, Orphans');
  const known = new Set([...Object.keys(generateTypes().types)]);
  const roleFolders = new Set(Object.values(roles));
  for (const file of Object.values(roles)) assert.ok(existsSync(join(TEMPLATE_ROOT, file)), `role folder ${file} exists in the template`);
  for (const base of bases) {
    const text = readFileSync(join(TEMPLATE_ROOT, 'Maps', base), 'utf8');
    for (const [, folder] of text.matchAll(/file\.inFolder\("([^"]+)"\)/g)) assert.ok(roleFolders.has(folder), `${base}: folder ${folder} is a role`);
    for (const [, type] of text.matchAll(/\btype == "([^"]+)"/g)) assert.ok(NOTE_TYPES.includes(type), `${base}: type ${type}`);
    for (const [, name] of text.matchAll(/^\s+(?:- |property: )([a-z_][a-z0-9_.]*)\s*$/gm)) {
      assert.ok(name.startsWith('file.') || known.has(name) || ['ASC', 'DESC'].includes(name), `${base}: property ${name} is typed in types.json`);
    }
    for (const [, name] of text.matchAll(/^\s+- ([a-z_]+) == "/gm)) assert.ok(known.has(name), `${base}: filter property ${name}`);
  }
  for (const role of ['Inbox', 'Work']) assert.ok(readFileSync(join(TEMPLATE_ROOT, 'Maps', `${role}.base`), 'utf8').includes(`file.inFolder("${role}")`));
});

test('obsidian: Home links resolve to files in the template (no folder links)', () => {
  const home = readFileSync(join(TEMPLATE_ROOT, 'Home.md'), 'utf8');
  const links = [...home.matchAll(/\[\[([^\]|#]+)(?:\|[^\]]*)?\]\]/g)].map((match) => match[1]);
  assert.ok(links.includes('Maps/Inbox.base'));
  assert.ok(!links.includes('Inbox'));
  for (const link of links) assert.ok(existsSync(join(TEMPLATE_ROOT, link)) || existsSync(join(TEMPLATE_ROOT, `${link}.md`)), link);
});

test('obsidian: Home is a dashboard whose embeds name Base views that exist, and it opens at startup without a plugin', () => {
  const home = readFileSync(join(TEMPLATE_ROOT, 'Home.md'), 'utf8').replaceAll('\r\n', '\n');
  assert.match(home, /^cssclasses:\n {2}- brain-home$/m);
  assert.match(home, /^> \[!brain\] Start here$/m);
  const embeds = [...home.matchAll(/!\[\[([^\]#|]+\.base)#([^\]|]+)\]\]/g)].map((match) => ({ file: match[1], view: match[2] }));
  const want = ['Maps/Work.base#Open tickets', 'Maps/Work.base#Open workstreams', 'Maps/Needs attention.base#Needs attention', 'Maps/Orphans.base#Orphans', 'Maps/Knowledge.base#To verify', 'Maps/Knowledge.base#Recent'];
  assert.deepEqual(embeds.map(({ file, view }) => `${file}#${view}`), want);
  for (const { file, view } of embeds) {
    const names = [...readFileSync(join(TEMPLATE_ROOT, file), 'utf8').replaceAll('\r\n', '\n').matchAll(/^ {2}- type: (?:table|cards)\n {4}name: (.+)$/gm)].map((match) => match[1]);
    assert.ok(names.includes(view), `${file} has a view named ${view}`);
  }
  assert.doesNotMatch(home, /[^\x00-\x7f]/, 'Home is ASCII');
  // Obsidian reopens the last layout: the default workspace opens Home, and init copies it into place.
  const workspace = readJson(join(TEMPLATE_ROOT, '_brain', 'obsidian', 'workspace.default.json'));
  const leaves = [];
  const collect = (node) => { if (node.type === 'leaf') leaves.push(node); (node.children ?? []).forEach(collect); };
  collect(workspace.main);
  assert.equal(leaves[0].state.state.file, 'Home.md');
  assert.equal(workspace.active, leaves[0].id);
  assert.ok(existsSync(join(TEMPLATE_ROOT, 'Home.md')));
});

test('obsidian: Bases have real views: sorted or grouped, filtered where it matters, cards where they browse', () => {
  const text = (file) => readFileSync(join(TEMPLATE_ROOT, 'Maps', file), 'utf8').replaceAll('\r\n', '\n');
  for (const file of bases) {
    const views = text(file).split(/^ {2}- type: /m).slice(1);
    assert.ok(views.length >= 1, `${file} has views`);
    for (const view of views) {
      assert.match(view, /^(table|cards)\n/, `${file}: view type`);
      assert.match(view, /\n {4}name: .+/, `${file}: view has a name`);
      assert.match(view, /\n {4}(sort|groupBy):/, `${file}: ${view.split('\n')[1]} is sorted or grouped`);
    }
  }
  for (const file of ['Systems.base', 'Teams.base', 'People.base', 'Topics.base', 'Work.base']) assert.match(text(file), /type: cards/, `${file} has a cards view`);
  assert.match(text('Work.base'), /state == "open"/);
  assert.match(text('Topics.base'), /file\.inFolder\("Maps"\)/);
  // Orphans: no links in and none out (Bases file.backlinks / file.links), never the structural notes.
  const orphans = text('Orphans.base');
  assert.match(orphans, /- file\.backlinks\.length == 0/);
  assert.match(orphans, /- file\.links\.length == 0/);
  for (const excluded of ['Templates', 'Maps', 'Journal']) assert.ok(orphans.includes(`- '!file.inFolder("${excluded}")'`), excluded);
  for (const name of ['Home', 'AGENTS', 'log']) assert.ok(orphans.includes(`file.name != "${name}"`), name);
  const startHere = readFileSync(join(TEMPLATE_ROOT, 'Home.md'), 'utf8').match(/\[!brain\] Start here\r?\n((?:>.*\r?\n?)+)/)[1];
  assert.deepEqual([...startHere.matchAll(/\|([A-Za-z ]+)\]\]/g)].map((match) => match[1]), ['Inbox', 'Work', 'Knowledge', 'Systems', 'Teams', 'Topics', 'Needs attention', 'Orphans', 'Vault contract'], 'Start-here pills are clearly labelled');
  const homeCss = readFileSync(join(snippets, 'cairn-home.css'), 'utf8');
  assert.match(homeCss, /\.brain-home \.metadata-container\s*\{[^}]*max-height: 8px/, 'Home collapses its Properties block');
  assert.match(homeCss, /\.brain-home \.metadata-container:hover/, 'and opens it on hover');
  assert.match(homeCss, /\.markdown-source-view\.brain-home \.metadata-container/, 'and keeps it open while editing');
  assert.doesNotMatch(homeCss, /display:\s*none/);
});

test('obsidian: app, plugin, template, daily-note, appearance and bookmark settings', () => {
  const app = readJson(join(obsidian, 'app.json'));
  assert.equal(app.attachmentFolderPath, roles.attachments);
  assert.equal(app.newFileLocation, 'folder');
  assert.equal(app.newFileFolderPath, roles.inbox);
  assert.equal(app.useMarkdownLinks, false);
  assert.equal(app.propertiesInDocument, 'visible');
  const core = readJson(join(obsidian, 'core-plugins.json'));
  for (const id of ['properties', 'bases', 'templates', 'daily-notes', 'backlink', 'outgoing-link', 'graph', 'outline', 'page-preview', 'command-palette', 'bookmarks', 'file-recovery']) assert.equal(core[id], true, id);
  for (const id of ['sync', 'publish', 'slides']) assert.equal(core[id], false, id);
  assert.equal(readJson(join(obsidian, 'templates.json')).folder, roles.templates);
  const daily = readJson(join(obsidian, 'daily-notes.json'));
  assert.equal(daily.folder, roles.journal);
  assert.ok(existsSync(join(TEMPLATE_ROOT, daily.template)));
  const appearance = readJson(join(obsidian, 'appearance.json'));
  assert.equal(appearance.cssTheme, '', 'default Obsidian theme; AnuPpuccin is opt-in');
  assert.deepEqual(appearance.enabledCssSnippets.sort(), ['cairn-bases', 'cairn-callouts', 'cairn-explorer', 'cairn-home', 'cairn-properties']);
  for (const name of appearance.enabledCssSnippets) assert.ok(existsSync(join(snippets, `${name}.css`)), name);
  const bookmarks = readJson(join(obsidian, 'bookmarks.json')).items;
  assert.deepEqual(bookmarks.map((group) => `${group.type}:${group.title}`), ['group:Start', 'group:Work', 'group:Wiki', 'group:Maps']);
  const entries = bookmarks.flatMap((group) => group.items);
  for (const entry of entries) {
    if (entry.type === 'graph') continue;
    assert.ok(existsSync(join(TEMPLATE_ROOT, entry.path)), `bookmark ${entry.path} exists in the template`);
    assert.ok(['file', 'folder'].includes(entry.type), entry.title);
    assert.ok(entry.title && !/[A-Za-z]:[\\/]|\\/.test(entry.path), `${entry.path} is vault-relative`);
  }
  assert.equal(entries[0].path, 'Home.md');
  assert.deepEqual(bookmarks[3].items.map((entry) => entry.path).sort(), bases.map((file) => `Maps/${file}`).filter((path) => !/Inbox|Needs attention|Orphans|Work/.test(path)).sort(), 'the Maps group bookmarks the reference Bases');
  const graphBookmark = entries.find((entry) => entry.type === 'graph');
  assert.equal(graphBookmark.options.search, generateGraph().search, 'the graph bookmark carries the same hide filter');
  assert.equal(app.showInlineTitle, false, 'notes carry their own H1');
  for (const file of ['Home.md', ...readdirSync(join(TEMPLATE_ROOT, 'Templates')).map((name) => `Templates/${name}`)]) assert.match(readFileSync(join(TEMPLATE_ROOT, file), 'utf8'), /^# .+/m, `${file} has an H1, so hiding the inline title loses nothing`);
  for (const id of ['random-note', 'slash-command', 'editor-status', 'audio-recorder']) assert.equal(core[id], true, id);
  const hotkeys = readJson(join(obsidian, 'hotkeys.json'));
  assert.deepEqual(hotkeys, {
    'templates:insert-template': [{ modifiers: ['Alt'], key: 'T' }],
    'file-explorer:new-file': [{ modifiers: ['Mod'], key: 'N' }],
    'bookmarks:open': [{ modifiers: ['Alt'], key: 'H' }],
    'graph:open': [{ modifiers: ['Alt'], key: 'G' }],
    'random-note': [{ modifiers: ['Alt'], key: 'R' }],
  });
  const combos = Object.values(hotkeys).map(([hotkey]) => `${hotkey.modifiers.join('+')}+${hotkey.key}`);
  assert.equal(new Set(combos).size, combos.length, 'no two commands share a shortcut');
  assert.match(readFileSync(join(TEMPLATE_ROOT, '.gitignore'), 'utf8'), /^\.obsidian\/workspace\*\.json$/m);
});

test('obsidian: the shipped snippets lint clean, are theme-agnostic and cover every note type', () => {
  const result = lintSnippetsDir(snippets);
  assert.deepEqual(result.files, ['cairn-bases.css', 'cairn-callouts.css', 'cairn-explorer.css', 'cairn-home.css', 'cairn-properties.css']);
  assert.deepEqual(result.findings, []);
  assert.ok(result.notes.length === 5, 'the lint says what it could not compute');
  for (const file of result.files) assert.doesNotMatch(readFileSync(join(snippets, file), 'utf8'), /--ctp-|--anp-|--background-primary-alt/, file);
  const callouts = readFileSync(join(snippets, 'cairn-callouts.css'), 'utf8');
  for (const type of [...NOTE_TYPES, 'context', 'cairn', 'brain']) assert.ok(callouts.includes(`[data-callout="${type}"]`), `callout ${type}`);
  assert.doesNotMatch(callouts, /--callout-icon:\s*(?!lucide-)\S/);
});

test('obsidian: the snippet lint refuses what it should and says so', () => {
  const codes = (css) => lintSnippet('x.css', css).findings.map((finding) => finding.code);
  assert.deepEqual(codes('.a { color: red; }'), []);
  assert.deepEqual(codes('@import "other.css";'), ['SNIPPET_IMPORT']);
  assert.ok(codes('.a { background: url(https://example.com/a.png); }').includes('SNIPPET_URL'));
  assert.ok(codes('.a { background: url(https://example.com/a.png); }').includes('SNIPPET_NETWORK'));
  assert.deepEqual(codes('.a { background: url("local.png"); }'), ['SNIPPET_URL']);
  assert.deepEqual(codes('.a { background: url(data:image/svg+xml;utf8,<svg/>); }'), []);
  assert.deepEqual(codes(`.a { background: url(data:image/png;base64,${'A'.repeat(5000)}); }`), ['SNIPPET_URL_LARGE']);
  assert.ok(codes('.a { background: url(javascript:alert(1)); }').includes('SNIPPET_JAVASCRIPT'));
  assert.deepEqual(codes('.a { width: expression(alert(1)); }'), ['SNIPPET_EXPRESSION']);
  assert.deepEqual(codes('.callout { display: none; }'), ['SNIPPET_HIDES_CONTENT']);
  assert.deepEqual(codes('.metadata-container { display:none !important; }'), ['SNIPPET_HIDES_CONTENT']);
  assert.deepEqual(codes('.markdown-rendered p { display : none }'), ['SNIPPET_HIDES_CONTENT']);
  assert.deepEqual(codes('.sidebar-toggle { display: none; }'), [], 'hiding unrelated chrome is not refused');
  assert.deepEqual(codes('.a { --x: \\75rl(x); }'), ['SNIPPET_ESCAPE']);
  assert.deepEqual(codes('.a { content: "\\201C"; }'), [], 'escapes inside strings are fine');
  assert.deepEqual(codes(`/* ${'x'.repeat(33 * 1024)} */`), ['SNIPPET_TOO_LARGE']);
  const token = `ghp_${'a1B2c3D4e5'.repeat(4)}`;
  assert.deepEqual(codes(`/* ${token} */ .a { color: red; }`), ['SNIPPET_SECRET']);
  assert.deepEqual(codes('/* @import "x"; url(http://x) */ .a { color: red; }'), [], 'comments are ignored');
});

test('obsidian: the snippet lint checks WCAG AA contrast where colours are literal and reports what it skips', () => {
  assert.deepEqual(parseColour('#fff'), [255, 255, 255]);
  assert.deepEqual(parseColour('rgb(0, 0, 0)'), [0, 0, 0]);
  assert.equal(parseColour('rgba(0,0,0,0.5)'), null);
  assert.equal(parseColour('var(--x)'), null);
  assert.ok(Math.abs(contrastRatio([0, 0, 0], [255, 255, 255]) - 21) < 0.01);
  const bad = lintSnippet('x.css', '.a { color: #777777; background-color: #888888; }');
  assert.deepEqual(bad.findings.map((finding) => finding.code), ['SNIPPET_CONTRAST']);
  assert.deepEqual(lintSnippet('x.css', '.a { color: #000; background: #fff; }').findings, []);
  const skipped = lintSnippet('x.css', '.a { color: var(--text-normal); background: var(--background-primary); }');
  assert.deepEqual(skipped.findings, []);
  assert.match(skipped.notes[0], /1 rule\(s\) use variables.*not computed/);
});

test('obsidian: the plugin allowlist is valid, has verified licences, and no plugin code is shipped', () => {
  const recommended = readJson(join(TEMPLATE_ROOT, '_brain', 'obsidian', 'recommended.json'));
  assert.deepEqual(lintRecommended(recommended).findings, []);
  const byId = Object.fromEntries(recommended.plugins.map((plugin) => [plugin.id, plugin]));
  assert.deepEqual(Object.keys(byId).sort(), ['homepage', 'obsidian-style-settings']);
  assert.match(byId.homepage.repo, /^https:\/\/github\.com\/mirnovov\//);
  assert.match(byId['obsidian-style-settings'].repo, /^https:\/\/github\.com\/mgmeyers\//);
  assert.equal(byId.homepage.licence, 'MIT');
  assert.equal(byId['obsidian-style-settings'].licence, 'GPL-3.0');
  // Guard: the lint refuses an unverified licence, a missing repo, a required plugin and shipped code.
  const codes = (plugin) => lintRecommended({ schema: 'cairn.obsidian-plugins/1', plugins: [{ ...byId.homepage, ...plugin }] }).findings.map((finding) => finding.code);
  assert.deepEqual(codes({ licence: '<verify>' }), ['PLUGIN_LICENCE']);
  assert.deepEqual(codes({ repo: 'homepage' }), ['PLUGIN_REPO']);
  assert.deepEqual(codes({ optional: false }), ['PLUGIN_OPTIONAL']);
  assert.deepEqual(codes({ main: 'main.js' }), ['PLUGIN_CODE']);
  assert.ok(lintRecommended({ schema: 'x', plugins: [] }).findings.length > 0);
  const files = walk(TEMPLATE_ROOT).map((file) => relative(TEMPLATE_ROOT, file).replaceAll('\\', '/'));
  assert.ok(!files.some((file) => /(^|\/)(main\.js|community-plugins\.json|manifest\.json)$/.test(file)), 'no plugin code or enablement');
  assert.ok(!files.some((file) => file.startsWith('.obsidian/plugins/') || file.startsWith('.obsidian/themes/')));
  assert.ok(!files.some((file) => file.endsWith('.js')));
});

test('obsidian: the template contains no organisation term (leak guard)', () => {
  const { terms } = collectTerms();
  assert.equal(terms.filter(({ source }) => source !== 'env').length > 0, ORG_PACKS.length > 0, 'the guard has terms to look for whenever an organisation pack exists');
  const files = listRepoFiles(REPO_ROOT).files.filter((file) => file.startsWith('vault-template/'));
  assert.ok(files.length > 30, 'the template files are scanned');
  const report = scanLeaks({ root: REPO_ROOT, files, terms });
  assert.deepEqual(report.findings, []);
  assert.ok(report.scanned >= files.length - report.skipped.length);
});

test('obsidian: a fresh cairn init carries the baseline and cairn brain lint is clean', () => {
  const directory = mkdtempSync(join(tmpdir(), 'cairn-obs-init-'));
  const vault = join(directory, 'vault');
  try {
    const cli = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));
    const run = (args, env = {}) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
    const init = run(['init', '--vault', vault, '--owner', 'tester']);
    assert.equal(init.status, 0, init.stderr);
    assert.deepEqual(checkFiles(vault), { ok: true, differences: [] });
    for (const file of ['.obsidian/app.json', '.obsidian/appearance.json', '.obsidian/workspace.json', 'Maps/Inbox.base', 'Work/.gitkeep', '_brain/obsidian/recommended.json']) assert.ok(existsSync(join(vault, file)), file);
    assert.equal(readJson(join(vault, '.obsidian', 'workspace.json')).active, 'c1a1r0000000home1', 'Home opens at startup');
    assert.equal(lintSnippetsDir(join(vault, '.obsidian', 'snippets')).findings.length, 0);
    const lint = run(['brain', 'lint'], { CAIRN_BRAIN: vault });
    assert.equal(lint.status, 0, lint.stdout + lint.stderr);
    assert.match(lint.stdout, /Clean\./);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('obsidian: the template roles are the default roles, so the Bases folders match a default vault', () => {
  assert.deepEqual(roles, { ...DEFAULT_ROLES });
});

test('obsidian demo: ~70 generic notes of every type, valid, secret-free and densely linked', () => {
  const files = buildDemoNotes({ owner: 'tester' });
  assert.ok(files.size >= 60 && files.size <= 90, `${files.size} notes`);
  const notes = new Map([...files].map(([path, text]) => [path, { path, text, ...parseNote(text) }]));
  const title = (path) => path.split('/').at(-1).replace(/\.md$/, '');
  const titles = new Set([...notes.keys()].map(title));
  assert.equal(titles.size, notes.size, 'unique titles');
  const seen = new Set();
  const degree = new Map([...titles].map((name) => [name, new Set()]));
  const visible = (path, props) => !/^(Maps|Journal|Templates)\//.test(path) && props.type !== undefined;
  for (const [path, note] of notes) {
    assert.deepEqual(note.errors ?? [], [], path);
    assert.deepEqual(validateNote(note.props), [], path);
    seen.add(note.props.type);
    assert.equal(findSecretCategory(note.text), null, `${path} has no secret`);
    for (const { term } of orgTerms) assert.ok(!note.text.toLowerCase().includes(term), `${path} names no organisation term`);
    assert.doesNotMatch(note.text, /[^\x00-\x7f]/, `${path} is ASCII`);
    assert.doesNotMatch(note.text, /https?:\/\/(?!example\.invalid)/, `${path} links only to example.invalid`);
    for (const [, target] of note.text.matchAll(/\[\[([^\]|#]+)(?:\|[^\]]*)?\]\]/g)) {
      assert.ok(titles.has(target), `${path} links to missing note ${target}`);
      if (target !== title(path)) { degree.get(title(path)).add(target); degree.get(target).add(title(path)); }
    }
  }
  assert.deepEqual([...seen].sort(), [...NOTE_TYPES].sort(), 'every note type is present');
  // Graph: every node the graph shows has several neighbours, so it reads as clusters, not isolated dots.
  const shown = [...notes].filter(([path, note]) => visible(path, note.props)).map(([path]) => title(path));
  assert.ok(shown.length >= 50);
  for (const name of shown) assert.ok(degree.get(name).size >= 3, `${name} has ${degree.get(name).size} neighbours`);
  // Maps hubs link their members; tickets name their workstream; open and done work both exist.
  for (const [path, note] of notes) {
    if (path.startsWith('Maps/')) assert.ok((note.text.match(/\[\[/g) ?? []).length >= 8, `${path} links its members`);
    if (note.props.type === 'work-item') {
      assert.match(note.props.parent, /^\[\[.+\]\]$/);
      assert.ok(notes.has(`Work/${note.props.parent.slice(2, -2)}.md`), `${path} parent exists`);
    }
  }
  const states = new Set([...notes.values()].filter((note) => note.props.type === 'work-item').map((note) => note.props.state));
  assert.deepEqual([...states].sort(), ['done', 'open']);
  const attention = [...notes.values()].filter((note) => note.props.confidence === 'low' || note.props.status === 'stale');
  assert.ok(attention.length >= 2, 'Needs attention has rows');
  assert.ok([...notes.values()].some((note) => note.props.confidence === 'medium'), 'To verify has rows');
  // Deterministic: the same call gives the same bytes.
  assert.deepEqual([...buildDemoNotes({ owner: 'tester' })], [...files]);
});

test('obsidian demo: a generated demo vault passes cairn brain lint and the security scan', () => {
  const directory = mkdtempSync(join(tmpdir(), 'cairn-demo-'));
  const vault = join(directory, 'vault');
  try {
    const script = fileURLToPath(new URL('../scripts/obsidian-demo.mjs', import.meta.url));
    const cli = fileURLToPath(new URL('../cli/bin/cairn.mjs', import.meta.url));
    const demo = spawnSync(process.execPath, [script, vault, '--owner', 'tester'], { encoding: 'utf8' });
    assert.equal(demo.status, 0, demo.stderr);
    assert.match(demo.stdout, /Demo vault with \d+ notes/);
    const lint = spawnSync(process.execPath, [cli, 'brain', 'lint'], { encoding: 'utf8', env: { ...process.env, CAIRN_BRAIN: vault } });
    assert.equal(lint.status, 0, lint.stdout + lint.stderr);
    assert.match(lint.stdout, /Clean\./);
    const scan = spawnSync(process.execPath, [cli, 'security', 'scan', '--path', vault], { encoding: 'utf8' });
    assert.equal(scan.status, 0, scan.stdout + scan.stderr);
    assert.match(scan.stdout, /no findings/);
    assert.ok(existsSync(join(vault, '.obsidian', 'workspace.json')));
    assert.ok(existsSync(join(vault, 'Maps', 'Build platform.md')));
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
