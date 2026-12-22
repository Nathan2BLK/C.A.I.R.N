#!/usr/bin/env node
// CI only (Windows): the installed Cairn app, opened like a person opens it, must show the hub.
// The app is started by the workflow with CAIRN_WEBVIEW_DEBUG_PORT=<port> (the app then opens its WebView2 DevTools port on loopback),
// so its real WebView2 window can be inspected. This script connects to it (playwright-core, CDP),
// waits for the first screen to show "Welcome to Cairn" (on a new profile: the guided setup, which opens by
// itself), saves a screenshot and fails on page errors.
//   node scripts/desktop-ui-smoke.mjs --cdp 9333 --shot out/home.png [--timeout 90]
import { writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const opt = (name, fallback) => { const at = args.indexOf(`--${name}`); return at >= 0 ? args[at + 1] : fallback; };
const cdp = Number(opt('cdp', '9333'));
const shot = opt('shot', 'home.png');
const timeoutMs = Number(opt('timeout', '90')) * 1000;
const until = Date.now() + timeoutMs;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const { chromium } = await import('playwright-core');

let browser;
while (!browser) {
  try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`); } catch (error) {
    if (Date.now() > until) throw new Error(`The app window never opened its debugging port ${cdp}: ${error.message}`);
    await sleep(1000);
  }
}
const errors = [];
let page = null;
let text = '';
while (Date.now() < until) {
  const pages = browser.contexts().flatMap((context) => context.pages());
  page = pages.find((p) => /^http:\/\/127\.0\.0\.1:\d+\//.test(p.url())) ?? pages[0] ?? null;
  if (page && !page.__watched) {
    page.__watched = true;
    page.on('pageerror', (error) => errors.push(String(error)));
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  }
  if (page) {
    try { text = await page.innerText('body', { timeout: 2000 }); } catch { text = ''; }
    if (/Welcome to Cairn/.test(text)) break;
    if (/Cairn could not start/.test(text)) break;
  }
  await sleep(1000);
}
const url = page?.url() ?? '(no page)';
if (page) {
  try { writeFileSync(shot, await page.screenshot({ fullPage: false })); } catch (error) { console.log(`Screenshot failed: ${error.message}`); }
}
console.log(`Window URL: ${url}`);
console.log(`Visible text (start): ${text.replace(/\s+/g, ' ').slice(0, 300)}`);
if (errors.length) console.log(`Page errors:\n  ${errors.join('\n  ')}`);
await browser.close().catch(() => {});
if (!/Welcome to Cairn/.test(text)) {
  console.error('The app window did not show the Home screen ("Welcome to Cairn").');
  process.exit(1);
}
if (errors.some((e) => /TypeError|ReferenceError|SyntaxError/.test(e))) {
  console.error('The Home screen showed, but the page threw errors.');
  process.exit(1);
}
console.log('The app window shows the Home screen.');

// The top bar's Documentation button opens <hub>/docs/: the installed app must serve the built site.
const docsUrl = /^http:\/\/127\.0\.0\.1:\d+\//.test(url) ? new URL('/docs/', url).href : null;
if (!docsUrl) {
  console.error('No hub address in the window: cannot check the documentation.');
  process.exit(1);
}
let docs = null;
try { const response = await fetch(docsUrl); docs = { status: response.status, body: await response.text() }; } catch (error) { docs = { status: 0, body: error.message }; }
if (docs.status !== 200 || /documentation is not built/i.test(docs.body) || !/<html/i.test(docs.body)) {
  console.error(`The documentation (${docsUrl}) is not served by the installed app: HTTP ${docs.status}. ${docs.body.slice(0, 200)}`);
  process.exit(1);
}
console.log(`The installed app serves the documentation at ${docsUrl}.`);

// A click on that button opens the documentation in a Cairn window of its own (not in a browser, which a
// computer may refuse to start): the app's WebView2 must show a second page under /docs/.
const app = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
const pagesOf = () => app.contexts().flatMap((context) => context.pages());
const hub = pagesOf().find((p) => /^http:\/\/127\.0\.0\.1:\d+\//.test(p.url()) && !new URL(p.url()).pathname.startsWith('/docs'));
if (!hub) {
  console.error('The hub page was not found again: cannot click the Documentation button.');
  process.exit(1);
}
await hub.click('a[href="/docs/"]');
// The new window is looked for in the DevTools target list (it does not depend on what this connection was told),
// then opened through a fresh connection for the screenshot.
const targets = async () => { try { return (await (await fetch(`http://127.0.0.1:${cdp}/json/list`)).json()).filter((t) => t.type === 'page').map((t) => String(t.url)); } catch { return []; } };
let found = false;
const docsUntil = Date.now() + 30_000;
while (!found && Date.now() < docsUntil) {
  found = (await targets()).some((address) => address.startsWith(docsUrl));
  if (!found) await sleep(500);
}
if (!found) {
  console.error(`The Documentation button opened no window in the app. Pages: ${(await targets()).map((address) => address.replace(/\?.*/, '')).join(', ')}`);
  // What the app noted about it (event codes only): app.open says whether the window or the browser failed.
  try {
    const { readdirSync, readFileSync } = await import('node:fs');
    const { homedir } = await import('node:os');
    const { join } = await import('node:path');
    const logs = join(process.env.CAIRN_HOME || join(homedir(), '.cairn'), 'logs');
    for (const name of readdirSync(logs)) {
      if (!name.endsWith('.jsonl')) continue;
      for (const line of readFileSync(join(logs, name), 'utf8').split('\n')) if (/"ev":"app\./.test(line)) console.error(`  journal: ${line}`);
    }
  } catch (error) { console.error(`  (no journal read: ${error.message})`); }
  process.exit(1);
}
await app.close().catch(() => {});
const again = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
const docsPage = again.contexts().flatMap((context) => context.pages()).find((p) => p.url().startsWith(docsUrl));
if (docsPage) {
  await docsPage.waitForLoadState('domcontentloaded').catch(() => {});
  try { writeFileSync(shot.replace(/(\.png)?$/, '-docs.png'), await docsPage.screenshot({ fullPage: false })); } catch (error) { console.log(`Docs screenshot failed: ${error.message}`); }
  console.log(`The Documentation button opens ${docsPage.url()} in a Cairn window: "${await docsPage.title()}".`);
} else {
  console.log(`The Documentation button opens ${docsUrl} in a Cairn window (no screenshot: the page was not reachable for one).`);
}
await again.close().catch(() => {});

// The Workspace opens in a Cairn window of its own, with only the Workspace in it.
const board = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
const isWorkspace = (address) => { try { const u = new URL(address); return u.origin === new URL(docsUrl).origin && u.searchParams.get('window') === 'workspace'; } catch { return false; } };
const main = board.contexts().flatMap((context) => context.pages()).find((p) => p.url().startsWith(new URL('/', docsUrl).href) && !p.url().startsWith(docsUrl) && !isWorkspace(p.url()));
if (!main) {
  console.error('The hub page was not found again: cannot open the Workspace.');
  process.exit(1);
}
await main.evaluate(() => { location.hash = '#/workspace'; });
await main.click('.ws-launch-open', { timeout: 15_000 });
let opened = false;
const workspaceUntil = Date.now() + 30_000;
while (!opened && Date.now() < workspaceUntil) {
  opened = (await targets()).some(isWorkspace);
  if (!opened) await sleep(500);
}
await board.close().catch(() => {});
if (!opened) {
  console.error('"Open the Workspace" opened no window in the app.');
  process.exit(1);
}
const last = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
const workspace = last.contexts().flatMap((context) => context.pages()).find((p) => isWorkspace(p.url()));
if (!workspace) {
  console.error('The Workspace window opened but its page could not be read.');
  process.exit(1);
}
// Its own bar shows (so the page got access to the hub), and nothing of the control board around it.
await workspace.waitForSelector('.ws-winbar', { timeout: 20_000 });
const around = await workspace.locator('.rail, .topbar').count();
try { writeFileSync(shot.replace(/(\.png)?$/, '-workspace.png'), await workspace.screenshot({ fullPage: false })); } catch (error) { console.log(`Workspace screenshot failed: ${error.message}`); }
await last.close().catch(() => {});
if (around) {
  console.error('The Workspace window still shows the control board around the Workspace.');
  process.exit(1);
}
console.log('The Workspace opens alone in a Cairn window of its own.');
