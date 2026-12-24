// Start the background hub when the user signs in, per user and without admin rights:
//   Windows: a value under HKCU\...\CurrentVersion\Run that runs the supervisor under `conhost --headless`
//            (no console window), plus a Start menu shortcut that opens the hub as an app window;
//   macOS:   a LaunchAgent in ~/Library/LaunchAgents;
//   Linux:   a systemd user unit in ~/.config/systemd/user; for the desktop app, an XDG autostart entry
//            in ~/.config/autostart (GNOME, KDE, XFCE... all read it, no user systemd needed).
// Plans are pure (tests check them on every platform); apply/remove run the few system commands.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, posix, win32 } from 'node:path';
import { CLI_PATH } from './supervisor.mjs';
import { serviceLogPath } from './state.mjs';
import { envCairnHome } from '../install/state.mjs';
import { childEnv } from '../security/child-env.mjs';
import { requireExecutable } from '../security/executable.mjs';

export const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
export const RUN_VALUE = 'CairnHub';
export const LAUNCH_AGENT = 'dev.cairn.hub';
export const SYSTEMD_UNIT = 'cairn-hub.service';
export const XDG_ENTRY = 'dev.cairn.hub.desktop';
export const SHORTCUT_NAME = 'Cairn.lnk';

const quoteWin = (value) => `"${value}"`;
const xml = (value) => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// Exec= of a desktop entry: double quotes, with \ " ` $ escaped, and % doubled (field codes).
const quoteDesktop = (value) => `"${String(value).replace(/[\\"`$]/g, '\\$&').replace(/%/g, '%%')}"`;
const quoteSystemd = (value) => `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

export function autostartPlan({ home, port, vault, platform = process.platform, node = process.execPath, cli = CLI_PATH, env = process.env, userHome = homedir() } = {}) {
  if (!home) throw new Error('autostartPlan requires the Cairn home');
  // Paths follow the target platform, so plans read the same whichever system builds them (and tests).
  const join = platform === 'win32' ? win32.join : posix.join;
  const extra = [...(port !== undefined ? ['--port', String(port)] : []), ...(vault ? ['--vault', vault] : [])];
  const args = [cli, 'service', 'run', '--home', home, ...extra];
  // The sign-in entry is one per user, whatever the Cairn home: the plan says which home it is for, so a
  // sandbox home (a demo, a test) never re-points or removes the entry of the real one (see entryHome).
  const owner = { home, defaultHome: envCairnHome(env) ?? join(userHome, '.cairn') };
  // Installed desktop app (desktop/, it sets CAIRN_APP_EXE): sign-in starts the app in the tray, which
  // starts the hub; its installer already made the Start menu entry.
  const app = typeof env.CAIRN_APP_EXE === 'string' && env.CAIRN_APP_EXE.trim() ? env.CAIRN_APP_EXE.trim() : null;
  if (app && platform === 'win32') {
    if (app.includes('"')) throw new Error(`Refused: a path with a double quote cannot be started at sign-in: ${app}`);
    return { platform, kind: 'registry-run', key: RUN_KEY, value: RUN_VALUE, command: `${quoteWin(app)} --background`, shortcut: null, app, ...owner };
  }
  if (platform === 'win32') {
    for (const value of [node, cli, home, ...(vault ? [vault] : [])]) if (value.includes('"')) throw new Error(`Refused: a path with a double quote cannot be started at sign-in: ${value}`);
    const conhost = join(env.SystemRoot ?? 'C:\\Windows', 'System32', 'conhost.exe');
    const startMenu = join(env.APPDATA ?? join(userHome, 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs');
    return {
      platform, kind: 'registry-run', key: RUN_KEY, value: RUN_VALUE,
      command: [quoteWin(conhost), '--headless', quoteWin(node), quoteWin(cli), 'service', 'run', '--home', quoteWin(home), ...extra.map((value) => (value.startsWith('--') ? value : quoteWin(value)))].join(' '),
      shortcut: { path: join(startMenu, SHORTCUT_NAME), target: conhost, arguments: ['--headless', ...[node, cli].map(quoteWin), 'service', 'open', '--home', quoteWin(home)].join(' '), icon: `${join(env.SystemRoot ?? 'C:\\Windows', 'System32', 'shell32.dll')},13` },
      ...owner,
    };
  }
  if (platform === 'darwin') {
    const file = join(userHome, 'Library', 'LaunchAgents', `${LAUNCH_AGENT}.plist`);
    const log = serviceLogPath(home);
    const content = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LAUNCH_AGENT}</string>
  <key>ProgramArguments</key>
  <array>
${(app ? [app, '--background'] : [node, ...args]).map((value) => `    <string>${xml(value)}</string>`).join('\n')}
  </array>
  <key>RunAtLoad</key><true/>
  <key>ProcessType</key><string>Background</string>
  <key>LowPriorityIO</key><true/>
  <key>StandardOutPath</key><string>${xml(log)}</string>
  <key>StandardErrorPath</key><string>${xml(log)}</string>
</dict>
</plist>
`;
    return { platform, kind: 'launch-agent', file, content, ...owner };
  }
  if (app && platform === 'linux') {
    const entry = join(env.XDG_CONFIG_HOME ?? join(userHome, '.config'), 'autostart', XDG_ENTRY);
    const content = `[Desktop Entry]
Type=Application
Name=Cairn
Comment=Cairn in the system tray
TryExec=${app.replaceAll('\\', '\\\\')}
Exec=${quoteDesktop(app)} --background
Terminal=false
NoDisplay=true
X-GNOME-Autostart-enabled=true
`;
    return { platform, kind: 'xdg-autostart', file: entry, content, app, ...owner };
  }
  const file = join(env.XDG_CONFIG_HOME ?? join(userHome, '.config'), 'systemd', 'user', SYSTEMD_UNIT);
  const content = `[Unit]
Description=Cairn Hub (background)
After=default.target

[Service]
Type=simple
ExecStart=${(app ? [app, '--background'] : [node, ...args]).map(quoteSystemd).join(' ')}
Nice=10
IOSchedulingClass=idle
Restart=on-failure
RestartSec=30

[Install]
WantedBy=default.target
`;
  return { platform, kind: 'systemd-user', file, content, ...owner };
}

// reg, systemctl and powershell by absolute path (never a program of that name in the working folder).
const run = (command, args) => execFileSync(requireExecutable(command), args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, timeout: 30_000, env: childEnv() });

// PowerShell gets the values through environment variables, never spliced into the script text.
const SHORTCUT_SCRIPT = '$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:CAIRN_LNK);$s.TargetPath=$env:CAIRN_TARGET;$s.Arguments=$env:CAIRN_ARGS;$s.IconLocation=$env:CAIRN_ICON;$s.WindowStyle=7;$s.Description=\'Cairn Hub\';$s.Save()';

const unxml = (value) => value.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/**
 * The sign-in entry as it is now: { exists, home } where `home` is the Cairn home it starts (the default
 * home for an entry that starts the desktop app, which has no --home), or null when it cannot be told.
 * `exec` and `read` are test seams.
 */
export function entryHome(plan, { exec = run, read = (path) => readFileSync(path, 'utf8') } = {}) {
  let text;
  if (plan.kind === 'registry-run') {
    try { text = String(exec('reg', ['query', plan.key, '/v', plan.value]) ?? ''); } catch { return { exists: false, home: null }; }
    if (!text.includes(plan.value)) return { exists: false, home: null };
    const match = /--home "([^"]*)"/.exec(text);
    return { exists: true, home: match ? match[1] : /--background/.test(text) ? plan.defaultHome ?? null : null };
  }
  if (!existsSync(plan.file)) return { exists: false, home: null };
  try { text = read(plan.file); } catch { return { exists: true, home: null }; }
  if (plan.kind === 'launch-agent') {
    const match = /<string>--home<\/string>\s*<string>([^<]*)<\/string>/.exec(text);
    return { exists: true, home: match ? unxml(match[1]) : /--background/.test(text) ? plan.defaultHome ?? null : null };
  }
  const match = /"--home" "((?:[^"\\]|\\.)*)"/.exec(text);
  return { exists: true, home: match ? match[1].replace(/\\(.)/g, '$1') : /--background/.test(text) ? plan.defaultHome ?? null : null };
}

function sameHome(plan, other) {
  if (!plan.home || !other) return true;
  const path = plan.platform === 'win32' ? win32 : posix;
  const normal = (value) => {
    const resolved = path.resolve(value);
    return plan.platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  return normal(plan.home) === normal(other);
}

/** Who the current sign-in entry belongs to: { on (for this plan's home), exists, home (the entry's), other }. */
export function autostartState(plan, seams = {}) {
  const entry = entryHome(plan, seams);
  const mine = entry.exists && sameHome(plan, entry.home);
  return { on: mine, exists: entry.exists, home: entry.home, other: entry.exists && !mine };
}

function refuseOther(plan, seams, action) {
  const entry = entryHome(plan, seams);
  if (entry.exists && !sameHome(plan, entry.home)) {
    throw new Error(`Start at sign-in belongs to the Cairn home ${entry.home}, not ${plan.home}: not ${action}. Add --force to ${action === 'changed' ? 'point it at this home' : 'remove it anyway'}.`);
  }
}

/** Turn sign-in start on. `exec` is a test seam (command, args, options). Returns what was done. */
export function enableAutostart(plan, { exec = run, write = writeFileSync, shortcut = true, force = false, read } = {}) {
  if (!force) refuseOther(plan, { exec, read }, 'changed');
  const done = [];
  if (plan.kind === 'registry-run') {
    exec('reg', ['add', plan.key, '/v', plan.value, '/t', 'REG_SZ', '/d', plan.command, '/f']);
    done.push(`${plan.key}\\${plan.value}`);
    if (shortcut && plan.shortcut) {
      try {
        mkdirSync(dirname(plan.shortcut.path), { recursive: true });
        execFileSync(requireExecutable('powershell'), ['-NoProfile', '-NonInteractive', '-Command', SHORTCUT_SCRIPT], {
          env: { ...childEnv(), CAIRN_LNK: plan.shortcut.path, CAIRN_TARGET: plan.shortcut.target, CAIRN_ARGS: plan.shortcut.arguments, CAIRN_ICON: plan.shortcut.icon },
          stdio: 'ignore', windowsHide: true, timeout: 30_000,
        });
        done.push(plan.shortcut.path);
      } catch { /* the shortcut is a convenience: sign-in start works without it */ }
    }
    return done;
  }
  const previous = existsSync(plan.file) ? readFileSync(plan.file) : null;
  mkdirSync(dirname(plan.file), { recursive: true });
  write(plan.file, plan.content);
  done.push(plan.file);
  if (plan.kind === 'systemd-user') {
    try { exec('systemctl', ['--user', 'daemon-reload']); exec('systemctl', ['--user', 'enable', SYSTEMD_UNIT]); } catch (error) {
      // Not enabled (no user systemd: a container, WSL without systemd): the unit is taken back, so status
      // never says "on" for an entry that does not start anything (CLI audit finding 24).
      try { if (previous === null) rmSync(plan.file, { force: true }); else write(plan.file, previous); } catch { /* best effort */ }
      throw new Error(`systemctl --user enable failed (${error.message.split('\n')[0]}): start at sign-in stays off. With user systemd running, try again; or start the hub yourself with cairn service start.`);
    }
  }
  return done;
}

export function disableAutostart(plan, { exec = run, force = false, read } = {}) {
  if (!force) refuseOther(plan, { exec, read }, 'removed');
  const done = [];
  if (plan.kind === 'registry-run') {
    try { exec('reg', ['delete', plan.key, '/v', plan.value, '/f']); done.push(`${plan.key}\\${plan.value}`); } catch { /* not set */ }
    if (plan.shortcut && existsSync(plan.shortcut.path)) { rmSync(plan.shortcut.path, { force: true }); done.push(plan.shortcut.path); }
    return done;
  }
  if (plan.kind === 'systemd-user') {
    try { exec('systemctl', ['--user', 'disable', SYSTEMD_UNIT]); } catch { /* not enabled */ }
  }
  if (existsSync(plan.file)) { rmSync(plan.file, { force: true }); done.push(plan.file); }
  return done;
}

/**
 * Is sign-in start on for this plan's Cairn home? Reads the registry value on Windows, the file elsewhere;
 * an entry that starts another home counts as off here (autostartState tells it apart).
 */
export function autostartEnabled(plan, { exec = run, read } = {}) {
  return autostartState(plan, { exec, read }).on;
}
