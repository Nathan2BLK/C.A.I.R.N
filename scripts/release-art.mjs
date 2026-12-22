#!/usr/bin/env node
// Release art: the pictures of the release stories (hub/ui/releases/<version>.json), taken from the hub with
// sample data (?mock) in both themes, so What's new and the GitHub release show the real screens.
//
//   node scripts/release-art.mjs next              # the pictures of the next release's story
//   node scripts/release-art.mjs 1.0.0-rc.1        # one version
//   node scripts/release-art.mjs --all             # every story
//   node scripts/release-art.mjs next --only brain-map
//
// Writes hub/ui/releases/img/<version>/<name>-dark.jpg and -light.jpg (1280x800, JPEG). Each highlight's
// image.shot says what to open: `route` (a hub address), `wait` (ms, default 1200), `tour` (true: open the
// 60-second tour first), `scroll` (a CSS selector to bring to the middle). Needs Playwright (require('playwright')). No network: the hub UI is served from disk.
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { IMAGE_THEMES, STORIES_DIR, readStory } from '../core/release/stories.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const uiRoot = resolve(here, '..', 'hub', 'ui');
const TYPES = { '.woff2': 'font/woff2', '.html': 'text/html', '.mjs': 'text/javascript', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp' };

function serve() {
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const file = resolve(uiRoot, `.${path === '/' ? '/index.html' : path}`);
    if (!file.startsWith(uiRoot + sep) || !existsSync(file)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done(server)));
}

const argv = process.argv.slice(2);
const only = argv.includes('--only') ? argv[argv.indexOf('--only') + 1] : null;
const versions = argv.includes('--all')
  ? readdirSync(STORIES_DIR).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5))
  : argv.filter((a, i) => !a.startsWith('--') && argv[i - 1] !== '--only');
if (!versions.length) { console.error('usage: node scripts/release-art.mjs <version|next> [--only <highlight id>] | --all'); process.exit(1); }

const { chromium } = createRequire(import.meta.url)('playwright');
const server = await serve();
const base = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch();
let failed = 0;
try {
  for (const version of versions) {
    const story = readStory(version);
    if (!story) { console.error(`no story: hub/ui/releases/${version}.json`); failed++; continue; }
    for (const h of story.highlights ?? []) {
      if (!h.image?.shot || (only && h.id !== only)) continue;
      for (const theme of IMAGE_THEMES) {
        const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
        const errors = [];
        page.on('pageerror', (e) => errors.push(e.message));
        await page.goto(`${base}?mock${h.image.shot.route}`);
        await page.waitForTimeout(900);
        if (await page.evaluate(() => document.documentElement.dataset.theme) !== theme) await page.click('button[title="Theme"]');
        if (h.image.shot.tour) {
          await page.keyboard.press('?');
          await page.getByRole('dialog').getByRole('button', { name: /60-second tour/ }).click();
        }
        await page.waitForTimeout(h.image.shot.wait ?? 1200);
        if (h.image.shot.scroll) {
          await page.locator(h.image.shot.scroll).first().evaluate((node) => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
          await page.waitForTimeout(600);
        }
        const dir = join(STORIES_DIR, 'img', version);
        mkdirSync(dir, { recursive: true });
        const out = join(dir, `${h.image.name}-${theme}.jpg`);
        await page.screenshot({ path: out, type: 'jpeg', quality: 78 });
        await page.close();
        if (errors.length) { failed++; console.error(`${version} ${h.id} ${theme}: ${errors.join(' | ')}`); } else console.log(`wrote ${out.slice(resolve(here, '..').length + 1)}`);
      }
    }
  }
} finally {
  await browser.close();
  server.close();
}
process.exit(failed ? 1 : 0);
