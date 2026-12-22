#!/usr/bin/env node
// CI only (Linux): the installed Cairn app, opened like a person opens it, must show the hub.
// WebKitGTK has no DevTools port to attach to (Windows uses WebView2's, scripts/desktop-ui-smoke.mjs),
// so this drives the real window through W3C WebDriver: `tauri-driver` starts the app and WebKitWebDriver
// talks to its webview. Waits for "Welcome to Cairn", saves a screenshot, fails on a blank screen.
//   tauri-driver &   node scripts/desktop-ui-smoke-webdriver.mjs --app /usr/bin/Cairn --shot out/home.png [--timeout 120]
import { writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const opt = (name, fallback) => { const at = args.indexOf(`--${name}`); return at >= 0 ? args[at + 1] : fallback; };
const app = opt('app');
const shot = opt('shot', 'home.png');
const base = `http://127.0.0.1:${opt('port', '4444')}`;
const until = Date.now() + Number(opt('timeout', '120')) * 1000;
if (!app) { console.error('--app <path of the installed app> is required'); process.exit(2); }
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const call = async (method, path, body) => {
  const response = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const json = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${method} ${path}: ${json?.value?.message ?? response.status}`);
  return json.value;
};

let session = null;
while (!session) {
  try {
    session = await call('POST', '/session', { capabilities: { alwaysMatch: { 'tauri:options': { application: app } } } });
  } catch (error) {
    if (Date.now() > until) { console.error(`No WebDriver session: ${error.message}`); process.exit(1); }
    await sleep(2000);
  }
}
const id = session.sessionId;
let text = '';
let url = '(none)';
while (Date.now() < until) {
  try {
    url = await call('GET', `/session/${id}/url`);
    text = String(await call('POST', `/session/${id}/execute/sync`, { script: 'return document.body ? document.body.innerText : ""', args: [] }));
    if (/Welcome to Cairn|Cairn could not start/.test(text)) break;
  } catch { text = ''; }
  await sleep(1000);
}
try { writeFileSync(shot, Buffer.from(await call('GET', `/session/${id}/screenshot`), 'base64')); } catch (error) { console.log(`Screenshot failed: ${error.message}`); }
console.log(`Window URL: ${url}`);
console.log(`Visible text (start): ${text.replace(/\s+/g, ' ').slice(0, 300)}`);
await call('DELETE', `/session/${id}`).catch(() => {});
if (!/Welcome to Cairn/.test(text)) { console.error('The app window did not show the Home screen ("Welcome to Cairn").'); process.exit(1); }
