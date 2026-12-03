import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { cairnHome, readJson } from './state.mjs';
import { scanForSecrets, validateGitRemote } from './security.mjs';

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function vaultRoot(options) {
  return options.vault ?? options.env?.CAIRN_BRAIN ?? process.env.CAIRN_BRAIN;
}

function scanTree(root, relative = '') {
  for (const entry of readdirSync(join(root, relative), { withFileTypes: true })) {
    if (entry.name === '.git') continue;
    const local = join(relative, entry.name);
    const path = join(root, local);
    if (entry.isDirectory()) scanTree(root, local);
    else if (entry.isFile()) {
      const findings = scanForSecrets(readFileSync(path));
      if (findings.length) throw new Error(`Secret detected in ${local}: ${findings.join(', ')}`);
    }
  }
}

export function initBackup({ home, remote } = {}) {
  const root = cairnHome(home);
  const safeRemote = validateGitRemote(remote);
  const configPath = join(root, 'config.json');
  const config = readJson(configPath, {});
  config.backup = { remote: safeRemote };
  mkdirSync(root, { recursive: true });
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  return { path: configPath, remote: safeRemote };
}

export function runBackup({ home, vault, env = process.env } = {}) {
  const root = cairnHome(home, env);
  const configPath = join(root, 'config.json');
  const config = readJson(configPath);
  if (!config?.backup?.remote) throw new Error('Backup is not configured. Run cairn backup init --remote <url>.');
  const remote = validateGitRemote(config.backup.remote);
  const brain = vaultRoot({ vault, env });
  if (!brain || !existsSync(brain) || !statSync(brain).isDirectory()) throw new Error('No brain vault found');
  scanTree(brain);
  const configFindings = scanForSecrets(readFileSync(configPath));
  if (configFindings.length) throw new Error(`Secret detected in ${configPath}: ${configFindings.join(', ')}`);

  const work = join(tmpdir(), `cairn-backup-${process.pid}-${Date.now()}`);
  try {
    mkdirSync(work, { recursive: true });
    git(work, ['init']);
    const copiedVault = join(work, 'vault');
    cpSync(brain, copiedVault, { recursive: true, filter: (source) => basename(source) !== '.git' });
    mkdirSync(join(work, 'cairn'), { recursive: true });
    cpSync(configPath, join(work, 'cairn', 'config.json'));
    git(work, ['add', '--all']);
    git(work, ['-c', 'user.name=Cairn', '-c', 'user.email=cairn@localhost', 'commit', '-m', 'chore: backup personal brain', '--allow-empty']);
    git(work, ['remote', 'add', 'backup', remote]);
    git(work, ['push', '--force', 'backup', 'HEAD:refs/heads/cairn-backup']);
    return { remote, commit: git(work, ['rev-parse', 'HEAD']) };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
