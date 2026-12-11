// Start the background hub when the user signs in, per user and without admin rights:
//   Windows: a value under HKCU\...\CurrentVersion\Run that runs the supervisor under `conhost --headless`
//            (no console window), plus a Start menu shortcut that opens the hub as an app window;
//   macOS:   a LaunchAgent in ~/Library/LaunchAgents;
//   Linux:   a systemd user unit in ~/.config/systemd/user.
// Plans are pure (tests check them on every platform); apply/remove run the few system commands.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, posix, win32 } from 'node:path';
import { CLI_PATH } from './supervisor.mjs';
import { serviceLogPath } from './state.mjs';

export const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
export const RUN_VALUE = 'CairnHub';
export const LAUNCH_AGENT = 'dev.cairn.hub';
export const SYSTEMD_UNIT = 'cairn-hub.service';
export const SHORTCUT_NAME = 'Cairn.lnk';

const quoteWin = (value) => `"${value}"`;
const xml = (value) => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const quoteSystemd = (value) => `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

export function autostartPlan({ home, platform = process.platform, node = process.execPath, cli = CLI_PATH, env = process.env, userHome = homedir() } = {}) {
  if (!home) throw new Error('autostartPlan requires the Cairn home');
  // Paths follow the target platform, so plans read the same whichever system builds them (and tests).
  const join = platform === 'win32' ? win32.join : posix.join;
  const args = [cli, 'service', 'run', '--home', home];
  // Installed desktop app (desktop/, it sets CAIRN_APP_EXE): sign-in starts the app in the tray, which
  // starts the hub; its installer already made the Start menu entry.
  const app = typeof env.CAIRN_APP_EXE === 'string' && env.CAIRN_APP_EXE.trim() ? env.CAIRN_APP_EXE.trim() : null;
  if (app && platform === 'win32') {
    if (app.includes('"')) throw new Error(`Refused: a path with a double quote cannot be started at sign-in: ${app}`);
    return { platform, kind: 'registry-run', key: RUN_KEY, value: RUN_VALUE, command: `${quoteWin(app)} --background`, shortcut: null, app };
  }
  if (platform === 'win32') {
    for (const value of [node, cli, home]) if (value.includes('"')) throw new Error(`Refused: a path with a double quote cannot be started at sign-in: ${value}`);
    const conhost = join(env.SystemRoot ?? 'C:\\Windows', 'System32', 'conhost.exe');
    const startMenu = join(env.APPDATA ?? join(userHome, 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs');
    return {
      platform, kind: 'registry-run', key: RUN_KEY, value: RUN_VALUE,
      command: [quoteWin(conhost), '--headless', quoteWin(node), quoteWin(cli), 'service', 'run', '--home', quoteWin(home)].join(' '),
      shortcut: { path: join(startMenu, SHORTCUT_NAME), target: conhost, arguments: ['--headless', ...[node, cli].map(quoteWin), 'service', 'open', '--home', quoteWin(home)].join(' '), icon: `${join(env.SystemRoot ?? 'C:\\Windows', 'System32', 'shell32.dll')},13` },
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
    return { platform, kind: 'launch-agent', file, content };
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
  return { platform, kind: 'systemd-user', file, content };
}

const run = (command, args) => execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, timeout: 30_000 });

// PowerShell gets the values through environment variables, never spliced into the script text.
const SHORTCUT_SCRIPT = '$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:CAIRN_LNK);$s.TargetPath=$env:CAIRN_TARGET;$s.Arguments=$env:CAIRN_ARGS;$s.IconLocation=$env:CAIRN_ICON;$s.WindowStyle=7;$s.Description=\'Cairn Hub\';$s.Save()';

/** Turn sign-in start on. `exec` is a test seam (command, args, options). Returns what was done. */
export function enableAutostart(plan, { exec = run, write = writeFileSync, shortcut = true } = {}) {
  const done = [];
  if (plan.kind === 'registry-run') {
    exec('reg', ['add', plan.key, '/v', plan.value, '/t', 'REG_SZ', '/d', plan.command, '/f']);
    done.push(`${plan.key}\\${plan.value}`);
    if (shortcut && plan.shortcut) {
      try {
        mkdirSync(dirname(plan.shortcut.path), { recursive: true });
        execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', SHORTCUT_SCRIPT], {
          env: { ...process.env, CAIRN_LNK: plan.shortcut.path, CAIRN_TARGET: plan.shortcut.target, CAIRN_ARGS: plan.shortcut.arguments, CAIRN_ICON: plan.shortcut.icon },
          stdio: 'ignore', windowsHide: true, timeout: 30_000,
        });
        done.push(plan.shortcut.path);
      } catch { /* the shortcut is a convenience: sign-in start works without it */ }
    }
    return done;
  }
  mkdirSync(dirname(plan.file), { recursive: true });
  write(plan.file, plan.content);
  done.push(plan.file);
  if (plan.kind === 'systemd-user') {
    try { exec('systemctl', ['--user', 'daemon-reload']); exec('systemctl', ['--user', 'enable', SYSTEMD_UNIT]); } catch (error) {
      throw new Error(`Wrote ${plan.file}, but systemctl --user enable failed (${error.message.split('\n')[0]}). Run: systemctl --user enable ${SYSTEMD_UNIT}`);
    }
  }
  return done;
}

export function disableAutostart(plan, { exec = run } = {}) {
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

/** Is sign-in start on? Reads the registry value on Windows, the file elsewhere. */
export function autostartEnabled(plan, { exec = run } = {}) {
  if (plan.kind === 'registry-run') {
    try { return exec('reg', ['query', plan.key, '/v', plan.value]).includes(plan.value); } catch { return false; }
  }
  return existsSync(plan.file);
}
