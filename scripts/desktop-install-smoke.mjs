#!/usr/bin/env node
// CI only (Linux): the life of the installed .deb around its window, as a person meets it.
//   1. the package: licence notices, a valid menu entry with its icon, nothing odd in the files it owns;
//   2. opened from the applications menu, Cairn starts, and opening it again starts no second one;
//   3. the sign-in entry, run the way a desktop runs it, starts Cairn without a window;
//   4. the same package installed over a running Cairn, while an AI tool uses it: the tool keeps its answers;
//   5. removed with its clean-up, nothing of the app stays, and your Cairn folder does;
//   6. removed without it, nothing keeps running and nothing starts at sign-in.
// It installs and removes the package: for a machine to throw away.
//   xvfb-run dbus-run-session -- node scripts/desktop-install-smoke.mjs --deb Cairn_1.2.0_amd64.deb
// Needs a throwaway HOME, an ordinary user with password-free sudo, xdotool, desktop-file-utils and glib's gio.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseJson } from '../core/fs/json.mjs';
import { aiTool, processes, sleep, waitFor } from './desktop-linux-lib.mjs';

const args = process.argv.slice(2);
const deb = resolve(args[args.indexOf('--deb') + 1]);
const home = process.env.HOME;
const app = '/usr/bin/Cairn';
const lib = '/usr/lib/Cairn';
const menu = '/usr/share/applications/Cairn.desktop';
const signIn = join(process.env.XDG_CONFIG_HOME ?? join(home, '.config'), 'autostart', 'dev.cairn.hub.desktop');
const cairn = join(home, '.local', 'bin', 'cairn');
const read = (command, list, options = {}) => execFileSync(command, list, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], ...options });
const sudo = (...list) => read('sudo', ['-n', ...list]);
const ok = (what) => console.log(`ok: ${what}`);
const must = (condition, what) => { if (!condition) throw new Error(what); };

const apps = () => processes((exe) => exe === app);
const hubs = () => processes((exe) => exe.startsWith(`${lib}/`));
const status = () => parseJson(read(cairn, ['service', 'status', '--json']));
const windows = () => { try { return read('xdotool', ['search', '--onlyvisible', '--name', '^Cairn$'], { stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n').filter(Boolean); } catch { return []; } };
/** What a menu or a session does with an entry: `gio launch` reads Exec= itself, without a shell. */
const launch = (entry) => spawn('gio', ['launch', entry], { stdio: 'ignore', detached: true }).unref();
async function closeApp() {
  for (const pid of apps()) process.kill(pid, 'SIGTERM');
  await waitFor('The app closes', 20, () => !apps().length);
}

const install = () => sudo('dpkg', '-i', deb);

let tool;
try {
  // One that was just asked to stop gets the time to.
  await waitFor('No other Cairn on this machine (this test counts them)', 20, () => !apps().length && !hubs().length);
  install();
  must(readFileSync(join(lib, 'THIRD-PARTY-NOTICES.txt'), 'utf8').includes('\ntauri '), 'The licence notices of the Rust crates are not in the package');
  read('desktop-file-validate', [menu]);
  const entry = readFileSync(menu, 'utf8');
  must(/^Categories=.+;$/m.test(entry), 'The menu entry has no category');
  const icon = /^Icon=(.+)$/m.exec(entry)?.[1];
  const files = read('dpkg-query', ['-L', 'cairn']).trim().split('\n');
  must(files.some((file) => file.endsWith(`/apps/${icon}.png`)), `The menu entry's icon (${icon}) is not in the package`);
  const odd = read('find', [app, lib, menu, '(', '-perm', '/6022', '-o', '!', '-user', 'root', ')', '-not', '-type', 'l']).trim();
  must(!odd, `Files anyone can change, with special rights or not owned by root:\n${odd}`);
  ok('the package has its notices, a valid menu entry with its icon, and only plain files of the system');

  launch(menu);
  await waitFor('A Cairn window from the menu', 60, () => windows().length);
  await waitFor('Cairn runs', 60, () => status().running);
  await sleep(3000);
  const [first, firstHub] = [String(apps()), String(hubs())];
  launch(menu);
  await sleep(8000);
  must(String(apps()) === first && String(hubs()) === firstHub, `A second Cairn started: ${first} then ${apps()}, ${firstHub} then ${hubs()}`);
  ok('opened from the menu, twice: one Cairn');

  read(cairn, ['service', 'autostart', 'on'], { env: { ...process.env, CAIRN_APP_EXE: app } });
  read('desktop-file-validate', [signIn]);
  await closeApp();
  read(cairn, ['service', 'stop']);
  await waitFor('Cairn stops', 20, () => !hubs().length);
  launch(signIn);
  await waitFor('Cairn runs after sign-in', 60, () => status().running);
  await sleep(3000);
  must(!windows().length, 'Signing in opened a window');
  ok('the sign-in entry starts Cairn, without a window');

  const brain = join(home, 'brain');
  read(cairn, ['init', '--vault', brain, '--owner', 'Smoke']);
  tool = await aiTool(cairn, brain);
  install();
  await tool.search();
  tool.stop();
  must(status().running, 'Installing over a running Cairn stopped it');
  ok('installed over a running Cairn: it goes on, and so does the AI tool using it');

  await closeApp();
  read(app, ['--uninstall-cleanup']);
  await waitFor('Nothing of Cairn runs', 20, () => !hubs().length && !apps().length);
  sudo('dpkg', '-r', 'cairn');
  const left = [signIn, cairn, join(home, '.local', 'bin', 'brain'), app, lib, menu].filter((path) => existsSync(path));
  must(!left.length, `Left behind: ${left.join(', ')}`);
  must(existsSync(join(home, '.cairn')), 'Removing the app removed your Cairn folder');
  ok('removed with its clean-up: nothing stays but your Cairn folder');

  install();
  launch(menu);
  await waitFor('A Cairn window again', 60, () => windows().length);
  await waitFor('Cairn runs again', 60, () => status().running);
  read(cairn, ['service', 'autostart', 'on'], { env: { ...process.env, CAIRN_APP_EXE: app } });
  sudo('dpkg', '-r', 'cairn');
  await waitFor('Nothing of a removed Cairn runs', 20, () => !hubs().length && !apps().length);
  must(!existsSync(lib), `${lib} is still there`);
  const program = /^TryExec=(.+)$/m.exec(readFileSync(signIn, 'utf8'))?.[1];
  must(program === app && !existsSync(program), 'The sign-in entry would still start something');
  ok('removed while it runs, without the clean-up: it stops, and nothing starts at sign-in');
} catch (error) {
  console.error(`FAILED: ${error.message}`);
  for (const pid of [...apps(), ...hubs()]) { try { console.error(`  still running: ${pid} ${readFileSync(`/proc/${pid}/cmdline`, 'utf8').replaceAll('\0', ' ')}`); } catch { /* gone */ } }
  process.exitCode = 1;
} finally {
  tool?.stop();
  for (const pid of [...apps(), ...hubs()]) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
}
