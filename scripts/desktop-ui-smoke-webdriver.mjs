#!/usr/bin/env node
// CI only (Linux): the installed Cairn app, opened like a person opens it, must show the hub.
// WebKitGTK has no DevTools port to attach to (Windows uses WebView2's, scripts/desktop-ui-smoke.mjs),
// so this drives the real windows through W3C WebDriver: `tauri-driver` starts the app and WebKitWebDriver
// talks to its webviews. It checks what the Windows script checks:
//   - the window shows "Welcome to Cairn", not a blank screen, and keeps a screenshot;
//   - the documentation is served, and its button opens it in a Cairn window;
//   - "Open the Workspace" opens a window with only the Workspace in it;
// and, because this webview is the one the hub is not developed with, that every screen draws without an error.
//   tauri-driver &   node scripts/desktop-ui-smoke-webdriver.mjs --app /usr/bin/Cairn --shot out/home.png [--timeout 120]
import { writeFileSync } from 'node:fs';
import { ROUTES } from '../hub/ui/lib/router.mjs';
import { sleep, waitFor } from './desktop-linux-lib.mjs';

const args = process.argv.slice(2);
const opt = (name, fallback) => { const at = args.indexOf(`--${name}`); return at >= 0 ? args[at + 1] : fallback; };
const app = opt('app');
const shot = opt('shot', 'home.png');
const base = `http://127.0.0.1:${opt('port', '4444')}`;
const timeout = Number(opt('timeout', '120'));
if (!app) { console.error('--app <path of the installed app> is required'); process.exit(2); }
const call = async (method, path, body) => {
  const response = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const json = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${method} ${path}: ${json?.value?.message ?? response.status}`);
  return json.value;
};

const session = await waitFor('A WebDriver session', timeout, () => call('POST', '/session', { capabilities: { alwaysMatch: { 'tauri:options': { application: app } } } }));
const at = `/session/${session.sessionId}`;
const run = (script, ...values) => call('POST', `${at}/execute/sync`, { script, args: values });
/** A person's click: WebKit opens no window for a click made by a script. */
const click = async (selector) => {
  const element = await call('POST', `${at}/element`, { using: 'css selector', value: selector });
  await call('POST', `${at}/element/${Object.values(element)[0]}/click`, {});
  return true;
};
const picture = async (suffix = '') => {
  try { writeFileSync(shot.replace(/(\.png)?$/, `${suffix}.png`), Buffer.from(await call('GET', `${at}/screenshot`), 'base64')); } catch (error) { console.log(`Screenshot failed: ${error.message}`); }
};
const handles = () => call('GET', `${at}/window/handles`);
const show = (handle) => call('POST', `${at}/window`, { handle });
const address = async () => new URL(await call('GET', `${at}/url`));
/** Goes to the window whose address passes, once it is open. */
const windowWhere = (what, passes) => waitFor(what, 30, async () => {
  for (const handle of await handles()) {
    await show(handle);
    if (passes(await address())) return handle;
  }
  return null;
});

// Kept in the page: an error nobody caught, and what the page itself reports as one.
const WATCH = `
  if (window.__smokeErrors) return;
  const errors = window.__smokeErrors = [];
  addEventListener('error', (event) => { if (event.message) errors.push(event.message); });
  addEventListener('unhandledrejection', (event) => errors.push('Unhandled: ' + (event.reason && event.reason.message || event.reason)));
  const report = console.error;
  console.error = (...values) => { errors.push(values.map(String).join(' ')); report.apply(console, values); };`;
const errorsOf = () => run('return window.__smokeErrors || []');

try {
  const text = await waitFor('The first screen', timeout, async () => {
    const shown = String(await run('return document.body ? document.body.innerText : ""'));
    return /Welcome to Cairn|Cairn could not start/.test(shown) && shown;
  }).finally(() => picture());
  const home = await address();
  console.log(`Window: ${home.origin}\nVisible text (start): ${text.replace(/\s+/g, ' ').slice(0, 300)}`);
  if (!/Welcome to Cairn/.test(text)) throw new Error('The app window did not show the Home screen ("Welcome to Cairn")');
  const main = await call('GET', `${at}/window`);
  await run(WATCH);

  // Every screen: its own name in the window's title or a heading, something to read, no error.
  for (const route of ROUTES) {
    await run('location.hash = arguments[0]', `#${route.path}`);
    await sleep(300);
    const seen = await waitFor(`The ${route.label} screen`, 30, async () => {
      const page = await run(`
        const main = document.querySelector('main');
        return { heading: (document.querySelector('main h1, h1') || {}).innerText || '', text: main ? main.innerText : '', failed: !!document.querySelector('.page-not-found') };`);
      return page.heading && page.text.length > 40 && page;
    });
    if (seen.failed) { await picture('-error'); throw new Error(`The ${route.label} screen shows an error: ${seen.text.replace(/\s+/g, ' ').slice(0, 300)}`); }
    await sleep(700);
    const errors = await errorsOf();
    if (errors.length) { await picture('-error'); throw new Error(`Errors on the ${route.label} screen:\n  ${errors.join('\n  ')}`); }
    console.log(`ok: ${route.label} ("${seen.heading.replace(/\s+/g, ' ')}")`);
  }

  // The Documentation button opens the built site in a Cairn window (not in a browser: there may be none).
  const docs = new URL('/docs/', home);
  const served = await fetch(docs);
  const body = await served.text();
  if (served.status !== 200 || /documentation is not built/i.test(body) || !/<html/i.test(body)) throw new Error(`The documentation is not served by the installed app: HTTP ${served.status}`);
  await run(`location.hash = '#/'`);
  await waitFor('The Documentation button', 20, () => click('a[href="/docs/"]'));
  await windowWhere('The documentation window', (url) => url.origin === docs.origin && url.pathname.startsWith('/docs/'));
  await waitFor('The documentation page', 20, () => run('return document.readyState === "complete" && document.body.innerText.length > 100'));
  await picture('-docs');
  console.log(`ok: the Documentation button opens "${await run('return document.title')}" in a Cairn window`);

  // The Workspace opens alone in a window of its own.
  await show(main);
  await run(`location.hash = '#/workspace'`);
  await waitFor('The "Open the Workspace" button', 20, () => click('.ws-launch-open'));
  await windowWhere('The Workspace window', (url) => url.origin === home.origin && url.searchParams.get('window') === 'workspace');
  await waitFor('The Workspace in its window', 20, () => run(`return !!document.querySelector('.ws-winbar')`));
  await picture('-workspace');
  if (await run(`return document.querySelectorAll('.rail, .topbar').length`)) throw new Error('The Workspace window still shows the control board around the Workspace');
  console.log('ok: the Workspace opens alone in a Cairn window');
} catch (error) {
  console.error(`FAILED: ${error.message}`);
  process.exitCode = 1;
} finally {
  await call('DELETE', at).catch(() => {});
}
