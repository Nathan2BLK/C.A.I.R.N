import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { builtVersion, docsCsp, decodeAttribute, inlineHashes, withVersionNotice } from '../core/hub/docs.mjs';
import { currentVersion } from '../core/version.mjs';
import { createHub, SECURITY_HEADERS } from '../core/hub/server.mjs';
import { checkLinks, checkSourceLinks, DIST_DIR, headingIds, sourcesHash, undocumentedCommands } from '../scripts/docs-site-lib.mjs';
import { COMMANDS, commandHelp } from '../cli/bin/cairn.mjs';
import {
  CONTENT_DIR, cliPage, deriveAlt, diffGenerated, EXCLUDED, generate, GENERATED_MARK, PAGES, packsPage, parseHelp, readPacks, rewriteLinks, ROOT,
} from '../scripts/gen-docs.mjs';

const temp = (prefix) => mkdtempSync(join(tmpdir(), prefix));
const sha = (text) => `'sha256-${createHash('sha256').update(text).digest('base64')}'`;

const HELP = `Cairn 9.9.9

Usage:
  cairn --version
  cairn doctor [--json]
  cairn usage <collect|report> [options]
  cairn usage probe <snapshot|diff>
    cairn audit [--days N]
  cairn mystery [--x]

Commands:
  doctor   Check Node and detected agent tools
  usage    Collect and report local tool usage
  audit    Deterministic audit
  mcp      Serve the brain over MCP (cairn mcp serve)
`;

test('docs: cairn help is parsed into commands and usage lines; nothing is dropped', () => {
  const parsed = parseHelp(HELP);
  assert.deepEqual(parsed.commands.map((c) => c.name), ['doctor', 'usage', 'audit', 'mcp']);
  assert.ok(parsed.usage.includes('cairn audit [--days N]'), 'indented usage lines are kept');
  const page = cliPage(HELP);
  assert.ok(page.startsWith('---\n'));
  assert.ok(page.includes(GENERATED_MARK));
  for (const name of ['doctor', 'usage', 'audit', 'mcp']) assert.match(page, new RegExp(`^## cairn ${name}$`, 'm'));
  assert.match(page, /cairn usage <collect\|report> \[options\]\ncairn usage probe/, 'usage lines are grouped under their command');
  assert.match(page, /## Other help lines[\s\S]*cairn --version[\s\S]*cairn mystery \[--x\]/, 'lines without a listed command are kept, not dropped');
  assert.doesNotMatch(page, /9\.9\.9/, 'the version is left out so a release does not make the page stale');
});

test('docs: links to published files become site links; other repository links become code paths and are reported', () => {
  const published = new Map([['docs/CHECKS.md', 'reference/checks'], ['CONTRIBUTING.md', 'reference/contributing']]);
  const unlinked = [];
  const source = [
    'See [checks](CHECKS.md#budgets), [contributing](../CONTRIBUTING.md) and [the code](../core/check/budget.mjs).',
    'Keep [web](https://example.com) and [anchor](#here) and `[code](CHECKS.md)`.',
    '```md',
    '[fenced](CHECKS.md)',
    '```',
  ].join('\n');
  const out = rewriteLinks(source, 'docs/DEFINITION-LINT.md', published, unlinked);
  assert.match(out, /\[checks\]\(\/docs\/reference\/checks\/#budgets\)/);
  assert.match(out, /\[contributing\]\(\/docs\/reference\/contributing\/\)/);
  assert.match(out, /the code \(`core\/check\/budget\.mjs`\)/);
  assert.match(out, /\[web\]\(https:\/\/example\.com\) and \[anchor\]\(#here\) and `\[code\]\(CHECKS\.md\)`/);
  assert.match(out, /\[fenced\]\(CHECKS\.md\)/, 'fenced code is untouched');
  assert.deepEqual(unlinked.map((entry) => entry.repoPath), ['core/check/budget.mjs']);
});

test('docs: a diagram without a text alternative gets one derived from its edges', () => {
  assert.equal(deriveAlt('flowchart LR\n  P[packs/] --> A[adapters/]\n  A --> U[User files]'), 'Diagram: packs/ to adapters/; adapters/ to User files.');
  assert.equal(deriveAlt('sequenceDiagram\n  A->>B: hi'), 'Diagram; the surrounding text describes it.');
});

test('docs: the pack catalog lists agents, tiers, skills, collisions and read problems', () => {
  const root = temp('cairn-docs-packs-');
  try {
    const pack = (name, manifest, agents, skills) => {
      mkdirSync(join(root, 'packs', name), { recursive: true });
      writeFileSync(join(root, 'packs', name, 'pack.json'), typeof manifest === 'string' ? manifest : JSON.stringify(manifest));
      if (agents) writeFileSync(join(root, 'packs', name, 'agents.json'), JSON.stringify({ agents }));
      for (const [skill, description] of Object.entries(skills ?? {})) {
        mkdirSync(join(root, 'packs', name, 'skills', skill), { recursive: true });
        writeFileSync(join(root, 'packs', name, 'skills', skill, 'SKILL.md'), `---\nname: ${skill}\ndescription: ${description}\n---\n# ${skill}\n`);
      }
    };
    pack('team', { name: 'team', layer: 'team', version: '1.0.0', contributes: { agents: 'agents.json', skills: 'skills/' } }, [{ name: 'coordinator', tier: 'standard', tools: ['read', 'dispatch'], description: 'Use first | always' }], { review: 'Review a change' });
    pack('example-org', { name: 'example-org', layer: 'organization', defaultEnabled: false, contributes: { skills: 'skills/' } }, null, { review: 'Another review' });
    pack('broken', '{ not json');
    const problems = [];
    const packs = readPacks(root, problems);
    assert.deepEqual(packs.map((p) => p.name), ['example-org', 'team']);
    assert.equal(problems.length, 1, 'an unreadable pack.json is reported');
    const page = packsPage(packs, problems);
    assert.match(page, /\| `coordinator` \| standard \| read, dispatch \| Use first \\\| always \|/);
    assert.match(page, /\| \[`example-org`\]\(#example-org\) \| organization \| no \(opt-in\) \| 0 \| 1 \|/);
    assert.match(page, /`review` in `example-org` is skipped when `team` is enabled/);
    assert.match(page, /## Problems found while reading the packs\n\n- packs\/broken\/pack\.json/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('docs: every Markdown file in scope is published or excluded with a reason, and generated pages carry the header', () => {
  const { files, report } = generate(ROOT);
  assert.deepEqual(report.unmapped, [], 'add new Markdown to PAGES or EXCLUDED in scripts/gen-docs.mjs');
  assert.deepEqual(report.missingSources, []);
  for (const entry of EXCLUDED) assert.ok(entry.reason.length > 10, entry.src);
  assert.equal(files.size, PAGES.length + 2, 'one page per published file plus the CLI reference and the pack catalog');
  for (const [path, content] of files) {
    assert.ok(path.startsWith(`${CONTENT_DIR}/`), path);
    assert.ok(content.split('\n')[1].startsWith(GENERATED_MARK), `${path} starts with the generated header`);
    assert.match(content, /^editUrl: false$/m);
  }
});

test('docs: stale, missing and orphaned generated pages are detected', () => {
  const root = temp('cairn-docs-diff-');
  try {
    const dir = join(root, CONTENT_DIR, 'reference');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'fresh.md'), 'same\r\n');
    writeFileSync(join(dir, 'old.md'), 'before');
    writeFileSync(join(dir, 'gone.md'), `---\n${GENERATED_MARK} from x.\n---\n`);
    writeFileSync(join(dir, 'hand.md'), 'hand-written, no header');
    const files = new Map([
      [`${CONTENT_DIR}/reference/fresh.md`, 'same\n'],
      [`${CONTENT_DIR}/reference/old.md`, 'after'],
      [`${CONTENT_DIR}/reference/new.md`, 'new'],
    ]);
    assert.deepEqual(diffGenerated(root, files), {
      stale: [`${CONTENT_DIR}/reference/old.md`],
      missing: [`${CONTENT_DIR}/reference/new.md`],
      orphaned: [`${CONTENT_DIR}/reference/gone.md`],
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('docs: the sources hash ignores line endings and changes with content', () => {
  const site = temp('cairn-docs-hash-');
  try {
    mkdirSync(join(site, 'src'), { recursive: true });
    writeFileSync(join(site, 'src', 'a.md'), 'line one\nline two\n');
    writeFileSync(join(site, 'package.json'), '{}\n');
    const first = sourcesHash(site);
    writeFileSync(join(site, 'src', 'a.md'), 'line one\r\nline two\r\n');
    assert.equal(sourcesHash(site).hash, first.hash, 'a CRLF checkout hashes like LF');
    writeFileSync(join(site, 'src', 'a.md'), 'line one\nline 2\n');
    assert.notEqual(sourcesHash(site).hash, first.hash);
    writeFileSync(join(site, 'src', 'a.md'), 'line one\nline two\n');
    mkdirSync(join(site, 'dist'));
    writeFileSync(join(site, 'dist', 'index.html'), 'built output is not a source');
    assert.equal(sourcesHash(site).hash, first.hash);
  } finally {
    rmSync(site, { recursive: true, force: true });
  }
});

test('docs: the link check finds broken links, missing anchors and inline handlers, offline', () => {
  const dist = temp('cairn-docs-dist-');
  try {
    mkdirSync(join(dist, 'guide'), { recursive: true });
    mkdirSync(join(dist, '_astro'), { recursive: true });
    writeFileSync(join(dist, '_astro', 'app.js'), '');
    writeFileSync(join(dist, 'guide', 'index.html'), '<h2 id="setup">Setup</h2><a href="../">home</a>');
    writeFileSync(join(dist, 'index.html'), [
      '<a href="/docs/guide/">ok</a>', '<a href="/docs/guide/#setup">ok anchor</a>', '<a href="guide/">ok relative</a>',
      '<script src="/docs/_astro/app.js"></script>', '<a href="https://example.com">external</a>', '<a href="#_top">top</a>',
      '<a href="/docs/missing/">broken</a>', '<a href="/docs/guide/#nope">bad anchor</a>', '<a href="/elsewhere/">outside</a>',
      '<button onclick="x()">bad</button>',
    ].join('\n'));
    const result = checkLinks(dist, '/docs/');
    assert.equal(result.pages, 2);
    assert.equal(result.external, 1);
    assert.deepEqual(result.broken, ['index.html: /docs/missing/', 'index.html: /docs/guide/#nope (no #nope)', 'index.html: /elsewhere/ (outside /docs/)']);
    assert.deepEqual(result.handlers, ['index.html: inline onclick handler']);
  } finally {
    rmSync(dist, { recursive: true, force: true });
  }
});

test('docs: the source check resolves links, diagram targets, hero actions and component slugs offline', () => {
  const root = temp('cairn-docs-src-');
  try {
    const content = join(root, 'content');
    const components = join(root, 'components');
    mkdirSync(join(content, 'use'), { recursive: true });
    mkdirSync(join(content, 'build'), { recursive: true });
    mkdirSync(components);
    writeFileSync(join(content, 'index.mdx'), '---\ntitle: Home\nhero:\n  actions:\n    - link: /use/start/\n    - link: /use/nope/\n---\n\n[ok](/docs/build/)\n');
    writeFileSync(join(content, 'use', 'start.md'), '---\ntitle: Start\n---\n\n## Step `one`\n\n## Added\n\n### Added\n\nSee [step](/docs/use/start/#step-one), [dup](/docs/use/start/#added-1), [bad](/docs/use/start/#missing), [gone](/docs/use/gone/), [web](https://example.com) and `[code](/docs/nowhere/)`.\n');
    writeFileSync(join(content, 'build', 'index.mdx'), '---\ntitle: Build\n---\n\n```mermaid\n%% alt: x\nflowchart TB\n  A --> B\n  click A "/docs/use/start/"\n  click B "/docs/build/missing/"\n```\n\n<button onclick="go()">x</button>\n');
    writeFileSync(join(components, 'Card.astro'), "---\nconst a = page('use/start/'); const b = page('build/absent/');\n---\n<a href={a}>a</a><script>el.onclick = () => {};</script>\n");
    const result = checkSourceLinks({ contentRoot: content, componentsDir: components });
    assert.equal(result.pages, 3);
    assert.deepEqual(result.broken.sort(), [
      'build/index.mdx: /docs/build/missing/',
      'components/Card.astro: build/absent/',
      'index.mdx: /use/nope/',
      'use/start.md: /docs/use/gone/',
      'use/start.md: /docs/use/start/#missing (no #missing)',
    ]);
    assert.equal(result.handlers.length, 1, 'markup handlers are reported, script code is not');
    assert.match(result.handlers[0], /^build\/index\.mdx: inline handler/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('docs: heading ids follow the site rules, numbering duplicates and skipping code', () => {
  const ids = headingIds('## Files and state\n\n```\n## not a heading\n```\n\n### Added\n### Added\n## `GET /api/overview`\n<div id="custom"></div>');
  assert.deepEqual([...ids].sort(), ['_top', 'added', 'added-1', 'custom', 'files-and-state', 'get-apioverview']);
});

test('docs: the site sources have no broken internal link (pre-push check, no build needed)', () => {
  const { broken, handlers, checked } = checkSourceLinks();
  assert.ok(checked > 100, `${checked} links`);
  assert.deepEqual(broken, []);
  assert.deepEqual(handlers, []);
});

test('docs: the committed site has no broken internal link and no inline handler', { skip: !existsSync(join(DIST_DIR, 'index.html')) && 'docs-site/dist is not built' }, () => {
  const { broken, handlers, pages } = checkLinks();
  assert.ok(pages > 20, `${pages} pages`);
  assert.deepEqual(broken, []);
  assert.deepEqual(handlers, []);
});

test('docs CSP: inline scripts and style attributes are allowed by hash only', () => {
  const html = [
    '<script>console.log(1)</script>',
    '<script type="module">import "./x.js";</script>',
    '<script src="/docs/a.js"></script>',
    '<script type="application/json">{"data":1}</script>',
    '<span style="--sl-icon-size: 1em;"></span>',
    '<span style="font-family: &quot;Cascadia&quot;"></span>',
  ].join('');
  const { scripts, styles } = inlineHashes(html);
  assert.deepEqual(scripts, [sha('console.log(1)'), sha('import "./x.js";')].sort());
  assert.deepEqual(styles, [sha('--sl-icon-size: 1em;'), sha('font-family: "Cascadia"')].sort());
  assert.equal(decodeAttribute('a &amp; b &#39;c&#x27;'), "a & b 'c'");
  const csp = docsCsp(html);
  assert.doesNotMatch(csp, /unsafe-inline|'unsafe-eval'/);
  assert.match(csp, /script-src 'self' 'wasm-unsafe-eval' 'sha256-/);
  assert.match(csp, /style-src 'self'; style-src-attr 'unsafe-hashes' 'sha256-/);
  for (const directive of ["default-src 'self'", "object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'", "connect-src 'self'"]) assert.ok(csp.includes(directive), directive);
  assert.match(docsCsp('<p>static</p>'), /style-src-attr 'none'; script-src 'self' 'wasm-unsafe-eval'; /);
});

test('hub /docs: a site built for another Cairn version says so on every page', () => {
  const page = '<html><body><header>h</header><main data-pagefind-body><h1>T</h1></main></body></html>';
  assert.equal(withVersionNotice(page, '0.7.0', '0.7.0'), page);
  assert.equal(withVersionNotice(page, null, '0.8.0'), page, 'unknown build version: no claim');
  const noticed = withVersionNotice(page, '0.7.0', '0.8.0');
  assert.match(noticed, /<main data-pagefind-body><p class="c-version-notice" role="note">These pages were built for Cairn <strong>v0\.7\.0<\/strong>; you run <strong>v0\.8\.0<\/strong>/);
  assert.doesNotMatch(noticed, /style=|<script/, 'no inline style or script: the CSP stays as computed');
  assert.match(withVersionNotice(page, '<b>', '1'), /v&lt;b&gt;/);
});

function get(port, path, method = 'GET') {
  return new Promise((resolvePromise, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method, headers: { host: `127.0.0.1:${port}` } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolvePromise({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end();
  });
}

async function docsHub(docsDir) {
  const root = temp('cairn-docs-hub-');
  const home = join(root, '.cairn');
  mkdirSync(home, { recursive: true });
  const ui = join(root, 'ui');
  mkdirSync(ui);
  writeFileSync(join(ui, 'index.html'), '<!doctype html><html><head></head><body>UI</body></html>');
  const hub = createHub({
    home, uiDir: ui, docsDir: docsDir ?? join(root, 'dist'), ledgerPath: join(home, 'ledger.jsonl'),
    roots: { copilot: join(root, 'none'), kiro: join(root, 'none'), vscode: join(root, 'none') },
  });
  const { port } = await hub.listen(0);
  return { root, port, close: async () => { await hub.close(); rmSync(root, { recursive: true, force: true }); } };
}

test('hub /docs: serves the built site with the hub headers, a per-page CSP and the same path rules', async () => {
  const dist = temp('cairn-docs-served-');
  const server = await docsHub(dist);
  try {
    const theme = "document.documentElement.dataset.theme='dark'";
    writeFileSync(join(dist, 'index.html'), `<!doctype html><html><head><script>${theme}</script></head><body><svg style="--sl-icon-size: 1em;"></svg>Home</body></html>`);
    writeFileSync(join(dist, '404.html'), '<!doctype html><html><body>Lost</body></html>');
    mkdirSync(join(dist, 'guide'));
    writeFileSync(join(dist, 'guide', 'index.html'), '<!doctype html><html><body>Guide</body></html>');
    mkdirSync(join(dist, '_astro'));
    writeFileSync(join(dist, '_astro', 'page.js'), 'export {};');
    writeFileSync(join(dist, '.secret'), 'DOT-SECRET');
    writeFileSync(join(server.root, 'outside.txt'), 'OUTSIDE');

    const redirect = await get(server.port, '/docs');
    assert.equal(redirect.status, 301);
    assert.equal(redirect.headers.location, '/docs/');

    const home = await get(server.port, '/docs/');
    assert.equal(home.status, 200);
    assert.match(home.text, /Home/);
    assert.match(home.headers['content-type'], /^text\/html/);
    const csp = home.headers['content-security-policy'];
    assert.ok(csp.includes(sha(theme)), 'the inline theme script is allowed by its hash');
    assert.ok(csp.includes(sha('--sl-icon-size: 1em;')), 'the style attribute is allowed by its hash');
    assert.doesNotMatch(csp, /unsafe-inline/);
    for (const name of ['X-Content-Type-Options', 'Referrer-Policy', 'Cross-Origin-Resource-Policy', 'X-Frame-Options']) {
      assert.equal(home.headers[name.toLowerCase()], SECURITY_HEADERS[name], name);
    }
    assert.doesNotMatch(home.text, /cairn-token/, 'the docs never receive the action token');
    assert.doesNotMatch(home.text, /c-version-notice/, 'no build record: no version notice');

    assert.equal((await get(server.port, '/docs/guide')).headers.location, '/docs/guide/');
    assert.match((await get(server.port, '/docs/guide/')).text, /Guide/);

    const asset = await get(server.port, '/docs/_astro/page.js');
    assert.equal(asset.status, 200);
    assert.match(asset.headers['content-type'], /^text\/javascript/);
    assert.match(asset.headers['content-security-policy'], /script-src 'self' 'wasm-unsafe-eval'/, 'workers get the docs policy');

    const missing = await get(server.port, '/docs/nowhere/');
    assert.equal(missing.status, 404);
    assert.match(missing.text, /Lost/);

    for (const path of ['/docs/.secret', '/docs/%2e%2e/outside.txt', '/docs/..%2foutside.txt', '/docs/guide%5c..%5c..%5coutside.txt', '/docs/%00']) {
      const response = await get(server.port, path);
      assert.ok([400, 404].includes(response.status), `${path}: ${response.status}`);
      assert.doesNotMatch(response.text, /DOT-SECRET|OUTSIDE/, path);
    }
    assert.equal((await get(server.port, '/docs/', 'POST')).status, 405);
    assert.equal((await get(server.port, '/docs/', 'HEAD')).status, 200);

    const app = await get(server.port, '/');
    assert.equal(app.headers['content-security-policy'], SECURITY_HEADERS['Content-Security-Policy'], 'the app keeps its strict policy');
  } finally {
    await server.close();
    rmSync(dist, { recursive: true, force: true });
  }
});

test('hub /docs: the running version is compared with the version the site was built for', async () => {
  const dist = temp('cairn-docs-version-');
  const server = await docsHub(dist);
  try {
    writeFileSync(join(dist, 'index.html'), '<!doctype html><html><body><main>Home</main></body></html>');
    mkdirSync(join(dist, '_cairn'));
    writeFileSync(join(dist, '_cairn', 'build.json'), JSON.stringify({ cairnVersion: '0.0.1' }));
    assert.equal(builtVersion(dist), '0.0.1');
    const page = await get(server.port, '/docs/');
    assert.match(page.text, new RegExp(`built for Cairn <strong>v0\\.0\\.1</strong>; you run <strong>v${currentVersion().replace(/\./g, '\\.')}</strong>`));
  } finally {
    await server.close();
    rmSync(dist, { recursive: true, force: true });
  }
});

test('hub /docs: a hub without a built site says how to build it', async () => {
  const server = await docsHub();
  try {
    const response = await get(server.port, '/docs/');
    assert.equal(response.status, 404);
    assert.match(response.text, /npm run docs:build/);
    assert.doesNotMatch(response.text, /<script/);
  } finally {
    await server.close();
  }
});

test('docs-site stays a dev-only tool: Cairn keeps zero runtime dependencies', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.devDependencies, undefined);
  const site = JSON.parse(readFileSync(join(ROOT, 'docs-site', 'package.json'), 'utf8'));
  assert.equal(site.private, true);
  for (const [name, version] of Object.entries(site.devDependencies)) assert.match(version, /^\d+\.\d+\.\d+$/, `${name} is pinned`);
  assert.ok(existsSync(join(ROOT, 'docs-site', 'package-lock.json')), 'the lockfile is committed');
});

test('docs: every command the CLI dispatches is in the user guide and has usage lines in cairn help (finding 34)', () => {
  assert.deepEqual(undocumentedCommands(COMMANDS), []);
  assert.deepEqual(undocumentedCommands(['setup', 'not-a-command']), ['not-a-command'], 'the check finds a missing one');
  for (const command of COMMANDS) assert.match(commandHelp(command), new RegExp(`\\n  cairn ${command}\\b`), `${command} has a usage line`);
});
