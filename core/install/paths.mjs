import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { envCairnHome } from './state.mjs';

export function userHome(cairnRoot) {
  return basename(cairnRoot) === '.cairn' ? dirname(cairnRoot) : cairnRoot;
}

/**
 * Is this the real Cairn home of the profile (not a test or sandbox home)? Only then are PATH, %LOCALAPPDATA%,
 * %APPDATA% and the registry read.
 */
export function isRealProfile(cairnRoot, env = process.env) {
  return resolve(cairnRoot) === resolve(envCairnHome(env) ?? join(homedir(), '.cairn'));
}

export function vscodeAppData(cairnRoot, env = process.env) {
  const root = resolve(cairnRoot);
  if (isRealProfile(root, env) && env.APPDATA) return resolve(env.APPDATA);
  return join(userHome(root), 'AppData', 'Roaming');
}

export function vscodeUserDirectory(cairnRoot, env = process.env) {
  return join(vscodeAppData(cairnRoot, env), 'Code', 'User');
}

/**
 * VS Code's own settings folder on this platform, for display (doctor): %APPDATA%\\Code on Windows,
 * ~/Library/Application Support/Code on macOS, $XDG_CONFIG_HOME/Code (~/.config/Code) on Linux. Install
 * still reads vscodeUserDirectory, the folder older Cairn versions wrote to and now cleans.
 */
export function vscodeConfigDirectory(cairnRoot, env = process.env, platform = process.platform) {
  const root = resolve(cairnRoot);
  if (platform === 'win32') return join(vscodeAppData(root, env), 'Code');
  const home = userHome(root);
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'Code');
  return join(isRealProfile(root, env) && env.XDG_CONFIG_HOME ? env.XDG_CONFIG_HOME : join(home, '.config'), 'Code');
}
