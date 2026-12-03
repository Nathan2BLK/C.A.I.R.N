import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

export function userHome(cairnRoot) {
  return basename(cairnRoot) === '.cairn' ? dirname(cairnRoot) : cairnRoot;
}

export function vscodeAppData(cairnRoot, env = process.env) {
  const root = resolve(cairnRoot);
  const defaultRoot = resolve(env.CAIRN_HOME ?? join(homedir(), '.cairn'));
  if (root === defaultRoot && env.APPDATA) return resolve(env.APPDATA);
  return join(userHome(root), 'AppData', 'Roaming');
}

export function vscodeUserDirectory(cairnRoot, env = process.env) {
  return join(vscodeAppData(cairnRoot, env), 'Code', 'User');
}
