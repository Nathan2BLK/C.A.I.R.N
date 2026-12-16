// Opens the hub as an app window (Edge or Chrome `--app`: no tabs, no address bar), else in the default browser.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { openBrowser } from '../../cli/commands/hub.mjs';
import { childEnv } from '../security/child-env.mjs';

export function appBrowser({ platform = process.platform, env = process.env, exists = existsSync } = {}) {
  const candidates = [];
  if (platform === 'win32') {
    for (const base of [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter(Boolean)) {
      candidates.push(join(base, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), join(base, 'Google', 'Chrome', 'Application', 'chrome.exe'));
    }
  } else if (platform === 'darwin') {
    candidates.push('/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
  } else {
    candidates.push('/usr/bin/microsoft-edge', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser');
  }
  return candidates.find((path) => exists(path)) ?? null;
}

export function openAppWindow(url, { platform = process.platform, env = process.env, exists = existsSync, spawnProcess = spawn, fallback = openBrowser } = {}) {
  const browser = appBrowser({ platform, env, exists });
  if (!browser) { fallback(url, platform); return { app: false }; }
  const child = spawnProcess(browser, [`--app=${url}`], { detached: true, stdio: 'ignore', shell: false, env: childEnv(env) });
  child.on?.('error', () => fallback(url, platform));
  child.unref?.();
  return { app: true, browser };
}
