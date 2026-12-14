#!/usr/bin/env node
// CI only (Windows): the installed Cairn app, opened like a person opens it, must show the hub.
// The app is started by the workflow with CAIRN_WEBVIEW_DEBUG_PORT=<port> (the app then opens its WebView2 DevTools port on loopback),
// so its real WebView2 window can be inspected. This script connects to it (playwright-core, CDP),
// waits for the Home screen to show "Welcome to Cairn", saves a screenshot and fails on page errors.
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
