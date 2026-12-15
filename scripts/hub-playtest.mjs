#!/usr/bin/env node
// Hub playtest: open every screen of the Cairn Hub in a real browser, take screenshots and collect
// console errors, so a person or an agent can check the UI without the desktop app.
//
//   node scripts/hub-playtest.mjs                      # sample data (?mock), dark, 1440x900
//   node scripts/hub-playtest.mjs --scenario firstrun  # first-run sample data (also: claude, personal-pc, all-tools)
//   node scripts/hub-playtest.mjs --url http://127.0.0.1:4778/   # a running hub (real data)
//   node scripts/hub-playtest.mjs --themes dark,light --sizes 1440x900,900x800 --out /tmp/shots
//   node scripts/hub-playtest.mjs --routes home,setup --full
//
// Needs Playwright (require('playwright') or playwright-core with --chromium <path>). No network.
// Exit code 1 when a page throws or logs an error.

import { createServer } from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join, resolve, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url));
const uiRoot = resolve(here, '..', 'hub', 'ui');

function args(argv) {
  const out = { themes: 'dark', sizes: '1440x900', out: 'playtest', routes: '', scenario: '', url: '', full: false, wait: 900, chromium: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--full') out.full = true;
    else if (a.startsWith('--')) out[a.slice(2)] = argv[++i] ?? '';
  }
  return out;
}

const ROUTES = {
  home: '#/', improvements: '#/improvements', brain: '#/brain', 'brain-detail': '#/brain/own', 'brain-decisions': '#/brain/own?tab=decisions',
  team: '#/team', 'team-work': '#/team/work', workspace: '#/workspace', usage: '#/usage', quality: '#/quality', setup: '#/setup', settings: '#/settings',
};

const TYPES = { '.woff2': 'font/woff2', '.html': 'text/html', '.mjs': 'text/javascript', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };

function serveStatic() {
  const server = createServer(async (req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const file = normalize(join(uiRoot, path === '/' ? 'index.html' : path));
    if (!file.startsWith(uiRoot) || !existsSync(file)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(await readFile(file));
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok(server)));
}

function loadPlaywright(chromiumPath) {
  const require = createRequire(import.meta.url);
  for (const name of ['playwright', 'playwright-core']) {
    try { return { pw: require(name), exe: chromiumPath || undefined }; } catch { /* next */ }
  }
  throw new Error('Playwright is not installed. Run with a global playwright, or npm i --no-save playwright-core.');
}

async function main() {
  const o = args(process.argv.slice(2));
  const { pw, exe } = loadPlaywright(o.chromium);
  let server = null; let base = o.url;
  if (!base) { server = await serveStatic(); base = `http://127.0.0.1:${server.address().port}/`; }
  const query = o.url ? '' : `?mock${o.scenario ? '=' + o.scenario : ''}`;
  const names = o.routes ? o.routes.split(',') : Object.keys(ROUTES);
  await mkdir(o.out, { recursive: true });
  const browser = await pw.chromium.launch(exe ? { executablePath: exe } : {});
  const report = [];
  let failed = false;
  for (const theme of o.themes.split(',')) {
    for (const size of o.sizes.split(',')) {
      const [width, height] = size.split('x').map(Number);
      const ctx = await browser.newContext({ viewport: { width, height }, colorScheme: theme === 'light' ? 'light' : 'dark', deviceScaleFactor: 1 });
      // Sample-data mode keeps settings in this browser (lib/api.mjs, 'cairn.hub.settings/1', hub-settings/1 shape).
      // A real hub (--url) reads them from the server, so there the colour scheme of the context decides only for "system".
      await ctx.addInitScript((t) => {
        try {
          localStorage.setItem('cairn.hub.settings/1', JSON.stringify({ schema: 'hub-settings/1', theme: t, density: 'comfortable', accent: null, layoutPreset: 'overview', layout: [], showRestricted: false }));
        } catch { /* storage off: the mock settings apply */ }
      }, theme);
      for (const name of names) {
        const page = await ctx.newPage();
        const errors = [];
        page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
        page.on('console', (m) => {
          if (m.type() !== 'error') return;
          // Scenario files fall back to mock/<name>.json: the 404 of mock/<scenario>/<name>.json is expected.
          const at = (m.location() && m.location().url) || '';
          if (o.scenario && /404/.test(m.text()) && at.includes(`/mock/${o.scenario}/`)) return;
          errors.push(`console: ${m.text()}${at ? ` (${at})` : ''}`);
        });
        const url = `${base}${query}${ROUTES[name] || '#/' + name}`;
        await page.goto(url, { waitUntil: 'networkidle' }).catch((e) => errors.push(`goto: ${e.message}`));
        await page.waitForTimeout(Number(o.wait));
        const file = join(o.out, `${name}-${theme}-${width}.png`);
        await page.screenshot({ path: file, fullPage: o.full });
        const heading = await page.locator('h1').first().textContent().catch(() => null);
        if (errors.length) failed = true;
        report.push({ name, theme, size, url, file, heading: heading && heading.trim(), errors });
        console.log(`${errors.length ? 'FAIL' : 'ok  '} ${name.padEnd(13)} ${theme.padEnd(5)} ${size}  h1=${JSON.stringify(heading && heading.trim())}${errors.length ? '\n     ' + errors.join('\n     ') : ''}`);
        await page.close();
      }
      await ctx.close();
    }
  }
  await writeFile(join(o.out, 'report.json'), JSON.stringify(report, null, 2));
  await browser.close();
  if (server) server.close();
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e.stack || e.message); process.exit(2); });
