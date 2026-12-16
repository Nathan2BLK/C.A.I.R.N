#!/usr/bin/env node
// Image test for Cairn Slidev decks: builds the deck, opens every slide at every click step in
// Chromium at 16:9, saves a PNG per step and fails when content overflows the slide or runs into
// the progress trail. Usage:
//   node packs/cairn-deck/tools/deck-check.mjs <deck.md> [--theme <dir>] [--out <dir>] [--no-shots]
// Needs network once for the pinned Slidev CLI, and Playwright with Chromium, found in the current
// folder or in ~/.cairn-playwright (CAIRN_PLAYWRIGHT_DIR to change it); the error prints the install command.
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { createReadStream, existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { playwrightDir, playwrightInstallCommand, themeArg } from './theme-path.mjs';

const SLIDEV = '@slidev/cli@53.2.1';
const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const option = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const deck = args.find((value, index) => !value.startsWith('--') && !args[index - 1]?.startsWith('--'));
if (!deck) { console.error('usage: deck-check.mjs <deck.md> [--theme <dir>] [--out <dir>] [--no-shots]'); process.exit(2); }
const theme = resolve(option('--theme', join(here, '../branding/theme')));
const out = resolve(option('--out', join(dirname(resolve(deck)), 'check')));
const shots = !args.includes('--no-shots');

function loadPlaywright() {
  const folder = playwrightDir();
  for (const base of [process.cwd() + '/', import.meta.url, join(folder, 'index.js')]) {
    try { return createRequire(base)('playwright'); } catch {}
    try { return createRequire(base)('playwright-chromium'); } catch {}
  }
  console.error(`Playwright is missing. Install it once into ${folder} (set CAIRN_PLAYWRIGHT_DIR to use another folder):\n  ${playwrightInstallCommand(folder)}`);
  process.exit(2);
}

let themeForSlidev;
try { themeForSlidev = themeArg(deck, theme); } catch (error) { console.error(error.message); process.exit(2); }
const dist = mkdtempSync(join(tmpdir(), 'cairn-deck-check-'));
const build = spawnSync('npm', ['exec', '--yes', `--package=${SLIDEV}`, '--', 'slidev', 'build', resolve(deck), '--theme', themeForSlidev, '--out', dist],
  { encoding: 'utf8', shell: process.platform === 'win32' });
if (build.status !== 0) { console.error(build.stdout, build.stderr); process.exit(1); }

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2' };
const server = createServer((request, response) => {
  let path = join(dist, decodeURIComponent(new URL(request.url, 'http://x').pathname));
  if (!existsSync(path) || statSync(path).isDirectory()) path = join(dist, 'index.html');
  response.setHeader('content-type', types[extname(path)] || 'application/octet-stream');
  createReadStream(path).pipe(response);
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const origin = `http://127.0.0.1:${server.address().port}`;

const { chromium } = loadPlaywright();
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 960, height: 540 }, deviceScaleFactor: 1 });
const problems = [];
mkdirSync(out, { recursive: true });

// Walk the deck like a presenter: each ArrowRight is one click or the next slide.
const errors = [];
page.on('pageerror', (error) => { if (!/Wake Lock/.test(error.message)) errors.push(error.message); });
page.on('console', (message) => { if (message.type() === 'error' && !/Wake Lock/.test(message.text())) errors.push(message.text().split('\n')[0]); });
await page.goto(`${origin}/#/1`);
await page.waitForSelector('.slidev-layout');
await page.waitForTimeout(800);
const seen = new Set();
let total = 0;
for (let guard = 0; guard < 600; guard += 1) {
  const url = new URL(page.url());
  const state = url.hash.slice(1) || `${url.pathname}${url.search}`;
  if (seen.has(state)) break;
  seen.add(state);
  const no = Number(/^\/(\d+)/.exec(state)?.[1] || 1);
  const click = Number(/clicks=(\d+)/.exec(state)?.[1] || 0);
  total = Math.max(total, no);
  await page.waitForTimeout(650);
  // Let arrivals finish (a ridge drawing itself, stones settling) so each PNG shows where they land.
  await page.evaluate(() => Promise.race([
    Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => null))),
    new Promise((done) => setTimeout(done, 2500)),
  ]));
  const found = await page.evaluate(() => {
    const visible = [...document.querySelectorAll('.slidev-layout')].filter((el) => el.getBoundingClientRect().width > 0 && el.closest('#slide-content'));
    const layout = visible[visible.length - 1] || document.querySelector('.slidev-layout');
    if (!layout) return ['no layout rendered'];
    const box = layout.getBoundingClientRect();
    const trail = layout.querySelector('.cairn-trail');
    const floor = trail ? trail.getBoundingClientRect().top - 4 : box.bottom;
    const issues = [];
    if (layout.scrollHeight > layout.clientHeight + 1) issues.push(`content is ${layout.scrollHeight - layout.clientHeight}px taller than the slide`);
    for (const el of layout.querySelectorAll('h1,h2,h3,p,li,b,span,div,img,svg,pre,table')) {
      if (trail && trail.contains(el)) continue;
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) continue;
      if (el.closest('.slidev-vclick-hidden')) continue;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const name = `${el.tagName.toLowerCase()} "${(el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40)}"`;
      if (r.right > box.right + 1 || r.left < box.left - 1) issues.push(`${name} crosses the side edge`);
      else if (r.bottom > floor + 1 && el.children.length === 0) issues.push(`${name} runs into the trail or bottom edge`);
    }
    return [...new Set(issues)].slice(0, 6);
  });
  for (const issue of found) problems.push(`slide ${no}, click ${click}: ${issue}`);
  if (shots) await page.screenshot({ path: join(out, `${String(no).padStart(2, '0')}-${click}.png`) });
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(120);
}
for (const error of new Set(errors)) problems.push(`runtime error: ${error}`);

await browser.close();
server.close();
rmSync(dist, { recursive: true, force: true });
console.log(`${total} slides checked${shots ? `, screenshots in ${out}` : ''}`);
if (problems.length) { console.log(problems.join('\n')); process.exit(1); }
console.log('no overflow found');
