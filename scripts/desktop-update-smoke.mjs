#!/usr/bin/env node
// CI only (Linux): a running AppImage must replace itself with the next version and come back.
// Serves a signed latest.json on loopback (the tested AppImage is built with that address and a throwaway
// key), opens the app through tauri-driver, asks for an update the way the hub does, clicks Install now,
// then checks what a person would rely on:
//   - the AppImage file is the new version, still executable;
//   - the app came back by itself and runs the new version's Cairn, the old copy is gone;
//   - the hub and the `cairn` command still work once the app is closed (its mount is gone by then).
//   node scripts/desktop-update-smoke.mjs --from old.AppImage --to new.AppImage --version 90.0.1 [--shot out.png]
// Needs a throwaway HOME, a running tauri-driver, and <new>.sig next to the new AppImage.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, constants, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, chmodSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { parseJson } from '../core/fs/json.mjs';

const args = process.argv.slice(2);
const opt = (name, fallback) => { const at = args.indexOf(`--${name}`); return at >= 0 ? args[at + 1] : fallback; };
const [from, to, version] = [resolve(opt('from')), resolve(opt('to')), opt('version')];
const driver = `http://127.0.0.1:${opt('port', '4444')}`;
const home = process.env.HOME;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

async function waitFor(what, seconds, probe) {
  const until = Date.now() + seconds * 1000;
  let last;
  while (Date.now() < until) {
    try { const value = await probe(); if (value) { console.log(`ok: ${what}`); return value; } } catch (error) { last = error; }
    await sleep(500);
  }
  throw new Error(`${what}: not within ${seconds} s${last ? ` (${last.message})` : ''}`);
}

async function call(method, path, body) {
  const response = await fetch(`${driver}${path}`, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  const { value } = await response.json();
  if (!response.ok) throw new Error(`${method} ${path}: ${value?.message ?? response.status}`);
  return value;
}

/** Processes whose program file is under `folder`. */
const running = (folder) => readdirSync('/proc').filter((pid) => /^\d+$/.test(pid)).filter((pid) => {
  try { return readlinkSync(`/proc/${pid}/exe`).startsWith(folder); } catch { return false; }
}).map(Number);
const appProcesses = () => readdirSync('/proc').filter((pid) => /^\d+$/.test(pid)).filter((pid) => {
  try { return /\/usr\/bin\/Cairn$/.test(readlinkSync(`/proc/${pid}/exe`)); } catch { return false; }
}).map(Number);

const app = join(home, 'Cairn.AppImage');
copyFileSync(from, app);
chmodSync(app, 0o755);

const served = { manifest: 0, package: 0, other: 0 };
const server = createServer((request, response) => {
  if (request.url === '/latest.json') {
    served.manifest += 1;
    response.setHeader('content-type', 'application/json');
    return response.end(JSON.stringify({
      version, pub_date: new Date().toISOString(), notes: '### Why update\n- The update test.',
      platforms: { 'linux-x86_64-appimage': { url: 'http://127.0.0.1:8099/new.AppImage', signature: readFileSync(`${to}.sig`, 'utf8').trim() } },
    }));
  }
  if (request.url === '/new.AppImage') {
    served.package += 1;
    return response.end(readFileSync(to));
  }
  served.other += 1;
  response.statusCode = 404;
  return response.end();
});
await new Promise((done) => server.listen(8099, '127.0.0.1', done));

try {
  const session = await waitFor('the app opens', 60, () => call('POST', '/session', { capabilities: { alwaysMatch: { 'tauri:options': { application: app } } } }));
  const at = `/session/${session.sessionId}`;
  const text = (selector) => call('POST', `${at}/execute/sync`, { script: `const n = document.querySelector(${JSON.stringify(selector)}); return n ? n.innerText : ''`, args: [] });
  await waitFor('the hub shows in the window', 90, async () => /Welcome to Cairn/.test(await text('body')));
  const runtimes = join(home, '.local', 'share', 'cairn-desktop', 'runtime');
  const [before] = readdirSync(runtimes);

  const state = join(home, '.cairn', 'state');
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, 'app-update-request.json'), '{}');
  await waitFor('the update window proposes the new version', 60, async () => {
    for (const handle of await call('GET', `${at}/window/handles`)) {
      await call('POST', `${at}/window`, { handle });
      if ((await text('#title')).includes(version)) return true;
    }
    return false;
  });
  // The virtual screen itself (ImageMagick): what a person sees, window frame included.
  if (opt('shot')) execFileSync('import', ['-window', 'root', opt('shot')]);
  if (sha(app) !== sha(from)) throw new Error('The AppImage changed before anyone clicked Install now');
  const old = appProcesses();
  await call('POST', `${at}/execute/sync`, { script: 'document.querySelector("[data-action=install]").click()', args: [] });

  await waitFor('the AppImage file is the new version', 120, () => existsSync(app) && sha(app) === sha(to));
  accessSync(app, constants.X_OK);
  await waitFor('the app came back by itself', 60, () => appProcesses().some((pid) => !old.includes(pid)));
  const hub = await waitFor('the hub runs from the new version', 90, () => running(join(runtimes, version)).length && running(join(runtimes, version)));
  await waitFor('the old copy is gone', 30, () => !existsSync(join(runtimes, before)));

  const cairn = join(home, '.local', 'bin', 'cairn');
  const status = () => parseJson(execFileSync(cairn, ['service', 'status', '--json'], { encoding: 'utf8' }));
  await waitFor('the hub answers', 60, () => status().running);
  for (const pid of appProcesses()) process.kill(pid, 'SIGTERM');
  await waitFor('the app is closed', 20, () => appProcesses().length === 0);
  await sleep(3000);
  if (!status().running) throw new Error('The hub stopped with the app window');
  const page = await fetch(status().url);
  if (page.status >= 500) throw new Error(`The hub answers ${page.status} once the app is closed`);
  console.log(`ok: the hub (${hub.length} processes) and the cairn command work with the app closed`);
  execFileSync(cairn, ['service', 'stop']);
} catch (error) {
  console.error(`FAILED: ${error.message}\nrequests: ${served.manifest} for latest.json, ${served.package} for the AppImage, ${served.other} other`);
  process.exitCode = 1;
} finally {
  for (const pid of appProcesses()) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
  server.close();
  server.closeAllConnections();
}
