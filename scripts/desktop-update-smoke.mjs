#!/usr/bin/env node
// CI only (Linux): a running app, AppImage or .deb, must become the next version and come back.
// Serves a signed latest.json on loopback (the tested app is built with that address and a throwaway
// key), opens the app through tauri-driver, asks for an update the way the hub does, clicks Install now,
// then checks what a person would rely on:
//   - the AppImage file is the new version, still executable; or dpkg has the new .deb installed;
//   - the app came back by itself and runs the new version's Cairn, the old copy is gone;
//   - the hub and the `cairn` command still work once the app is closed (its mount is gone by then).
// A .deb is first refused the system's permission (no password prompt exists here): nothing may change and
// Cairn must go on. Then a polkit rule, there for the test only, stands for the password. With --password the
// real prompt of a desktop is used instead (its polkit agent must run in this session): closed once, then
// answered on the virtual screen, key by key, as a person does.
//   node scripts/desktop-update-smoke.mjs --from old.AppImage|old.deb --to new.AppImage|new.deb --version 90.0.1 [--shot out.png] [--password <of this user>]
// Needs a throwaway HOME, a running tauri-driver, and <new>.sig next to the new package. A .deb also needs
// an ordinary user with password-free sudo, and polkit on the system bus.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, constants, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, chmodSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, resolve } from 'node:path';
import { userInfo } from 'node:os';
import { parseJson } from '../core/fs/json.mjs';
import { aiTool, processes, sleep, waitFor as found } from './desktop-linux-lib.mjs';

const args = process.argv.slice(2);
const opt = (name, fallback) => { const at = args.indexOf(`--${name}`); return at >= 0 ? args[at + 1] : fallback; };
const [from, to, version] = [resolve(opt('from')), resolve(opt('to')), opt('version')];
const driver = `http://127.0.0.1:${opt('port', '4444')}`;
const home = process.env.HOME;
const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

const waitFor = async (what, seconds, probe) => { const value = await found(what, seconds, probe); console.log(`ok: ${what}`); return value; };

async function call(method, path, body) {
  const response = await fetch(`${driver}${path}`, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  const { value } = await response.json();
  if (!response.ok) throw new Error(`${method} ${path}: ${value?.message ?? response.status}`);
  return value;
}

/** Processes whose program file is under `folder`. */
const running = (folder) => processes((exe) => exe.startsWith(folder));
/** The supervisor of a hub, not a passing `cairn service status`. */
const supervises = (pid) => { try { return /\0service\0run(\0|$)/.test(readFileSync(`/proc/${pid}/cmdline`, 'utf8')); } catch { return false; } };
const appProcesses = () => processes((exe) => exe.endsWith('/usr/bin/Cairn'));

const deb = extname(to) === '.deb';
const app = deb ? '/usr/bin/Cairn' : join(home, 'Cairn.AppImage');
const sudo = (args, input) => execFileSync('sudo', ['-n', ...args], { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit'] });
if (deb) {
  sudo(['dpkg', '-i', from]);
} else {
  copyFileSync(from, app);
  chmodSync(app, 0o755);
}
const installed = () => execFileSync('dpkg-query', ['-W', '-f', '${Version} ${db:Status-Status}', 'cairn'], { encoding: 'utf8' });
const isOld = () => (deb ? installed() !== `${version} installed` : sha(app) === sha(from));
const isNew = () => (deb ? installed() === `${version} installed` : existsSync(app) && sha(app) === sha(to));

// The answer to the password prompt: polkit 0.106 and later read .rules, Ubuntu 22.04's reads .pkla.
const user = userInfo().username;
if (!/^[a-z_][a-z0-9_-]*$/.test(user)) throw new Error('This test writes the user name in a permission rule: run it as a user with a plain name.');
const RULES = {
  '/etc/polkit-1/rules.d/49-cairn-test.rules': `polkit.addRule(function (action, subject) { if (action.id === 'org.freedesktop.policykit.exec' && action.lookup('program') === '/usr/bin/dpkg' && subject.user === '${user}') return polkit.Result.YES; });\n`,
  '/etc/polkit-1/localauthority/50-local.d/49-cairn-test.pkla': `[Cairn update test]\nIdentity=unix-user:${user}\nAction=org.freedesktop.policykit.exec\nResultAny=yes\nResultInactive=yes\nResultActive=yes\n`,
};
const allow = () => { for (const [file, rule] of Object.entries(RULES)) { sudo(['mkdir', '-p', join(file, '..')]); sudo(['tee', file], rule); } };
const disallow = () => sudo(['rm', '-f', ...Object.keys(RULES)]);

const password = opt('password');
const prompts = () => { try { return execFileSync('xdotool', ['search', '--onlyvisible', '--name', '^Authenticat'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n').filter(Boolean); } catch { return []; } };
/** The desktop's password prompt: waits for it, types what is given or closes it, and checks that it went away. */
async function answerPrompt(typed) {
  const [prompt] = await waitFor('the system asks for the password', 60, () => prompts().length && prompts());
  await sleep(1500);
  if (opt('shot')) execFileSync('import', ['-window', 'root', opt('shot').replace(/(\.png)?$/, '-password.png')]);
  execFileSync('xdotool', ['windowfocus', '--sync', prompt]);
  if (typed) execFileSync('xdotool', ['type', '--delay', '60', typed]);
  execFileSync('xdotool', ['key', typed ? 'Return' : 'Escape']);
  await waitFor('the password prompt is gone', 30, () => !prompts().length);
}

const served = { manifest: 0, package: 0, other: 0 };
const server = createServer((request, response) => {
  if (request.url === '/latest.json') {
    served.manifest += 1;
    response.setHeader('content-type', 'application/json');
    return response.end(JSON.stringify({
      version, pub_date: new Date().toISOString(), notes: '### Why update\n- The update test.',
      platforms: { [`linux-x86_64-${deb ? 'deb' : 'appimage'}`]: { url: 'http://127.0.0.1:8099/new', signature: readFileSync(`${to}.sig`, 'utf8').trim() } },
    }));
  }
  if (request.url === '/new') {
    served.package += 1;
    return response.end(readFileSync(to));
  }
  served.other += 1;
  response.statusCode = 404;
  return response.end();
});
await new Promise((done) => server.listen(8099, '127.0.0.1', done));

let tool;
try {
  const session = await waitFor('the app opens', 60, () => call('POST', '/session', { capabilities: { alwaysMatch: { 'tauri:options': { application: app } } } }));
  const at = `/session/${session.sessionId}`;
  const text = (selector) => call('POST', `${at}/execute/sync`, { script: `const n = document.querySelector(${JSON.stringify(selector)}); return n ? n.innerText : ''`, args: [] });
  await waitFor('the hub shows in the window', 90, async () => /Welcome to Cairn/.test(await text('body')));
  const runtimes = join(home, '.local', 'share', 'cairn-desktop', 'runtime');
  const [before] = deb ? [] : readdirSync(runtimes);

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
  if (!isOld()) throw new Error('The app changed before anyone clicked Install now');
  // An AI tool uses this Cairn: updating the app must not cut it off.
  const cairn = join(home, '.local', 'bin', 'cairn');
  const brain = join(home, 'brain');
  execFileSync(cairn, ['init', '--vault', brain, '--owner', 'Smoke']);
  tool = await aiTool(cairn, brain);
  const old = appProcesses();
  const debHub = () => running('/usr/lib/Cairn/').filter(supervises);
  const oldHub = deb ? debHub() : [];
  const click = (action) => call('POST', `${at}/execute/sync`, { script: `document.querySelector('[data-action=${action}]').click()`, args: [] });
  await click('install');
  if (deb) {
    if (password) await answerPrompt();
    await waitFor('without permission, the window says it was not installed', 60, async () => /permission|password prompt/.test(await text('#error-message')));
    console.log(`    ${await text('#error-message')}`);
    if (opt('shot')) execFileSync('import', ['-window', 'root', opt('shot').replace(/(\.png)?$/, '-refused.png')]);
    if (!isOld()) throw new Error('The package changed without permission');
    if (String(debHub()) !== String(oldHub)) throw new Error('A refused update restarted Cairn');
    if (!password) { allow(); await sleep(2000); }
    await click('retry');
    await waitFor('the update window proposes it again', 60, async () => (await text('#title')).includes(version));
    await click('install');
    if (password) await answerPrompt(password);
  }

  await waitFor(`the ${deb ? '.deb' : 'AppImage file'} is the new version`, 120, isNew);
  accessSync(app, constants.X_OK);
  await waitFor('the app came back by itself', 60, () => appProcesses().some((pid) => !old.includes(pid)));
  const newHub = () => (deb ? debHub() : running(join(runtimes, version)).filter(supervises)).filter((pid) => !oldHub.includes(pid));
  const hub = await waitFor('the hub runs from the new version', 90, () => newHub().length && newHub());
  if (deb) await waitFor('the old hub is gone', 30, () => !oldHub.some((pid) => existsSync(`/proc/${pid}`)));
  else await waitFor('the old copy is gone', 30, () => !existsSync(join(runtimes, before)));

  await tool.search();
  tool.stop();
  console.log('ok: the AI tool that was using Cairn still gets its answers');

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
  console.error(`FAILED: ${error.message}\nrequests: ${served.manifest} for latest.json, ${served.package} for the package, ${served.other} other`);
  process.exitCode = 1;
} finally {
  tool?.stop();
  if (deb && !password) disallow();
  for (const pid of appProcesses()) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
  server.close();
  server.closeAllConnections();
}
