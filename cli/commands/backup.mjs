import { backupStatus, restoreBackup } from '../../core/install/backup.mjs';

function parse(subcommand, args) {
  const options = { json: false };
  const valued = subcommand === 'status' ? ['--home', '--vault'] : ['--home', '--from', '--to'];
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--json') options.json = true;
    else if (valued.includes(argument)) {
      const value = args[++index];
      if (!value || value.startsWith('--')) throw new Error(`${argument} requires a value`);
      options[argument.slice(2)] = value;
    } else throw new Error(`Unknown backup ${subcommand} option: ${argument}`);
  }
  return options;
}

function list(label, items) {
  if (items.length === 0) return [];
  const shown = items.slice(0, 10).map((item) => `    ${item}`);
  if (items.length > 10) shown.push(`    ... and ${items.length - 10} more (--json lists every file)`);
  return [`  ${label} (${items.length}):`, ...shown];
}

function formatStatus(result) {
  if (!result.configured) return `Backup: not configured. Run: ${result.fix}`;
  const lines = [`Backup remote: ${result.remote} (branch ${result.branch})`];
  if (result.state === 'unreachable') return [...lines, `Not reachable: ${result.error}`, `Fix: ${result.fix}`].join('\n');
  if (result.state === 'never') return [...lines, 'No backup on the remote yet.', `Run: ${result.fix}`].join('\n');
  lines.push(`Last backup: ${result.lastBackup.at} (commit ${result.lastBackup.commit.slice(0, 12)})`);
  if (result.notBackedUp) {
    const { files, count, commits } = result.notBackedUp;
    lines.push(result.state === 'up-to-date'
      ? `Up to date: ${result.vault} has nothing the backup does not.`
      : `Not backed up yet in ${result.vault}: ${count} file(s)${commits === null ? '' : `, ${commits} commit(s)`}.`);
    lines.push(...list('added', files.added), ...list('modified', files.modified), ...list('deleted', files.deleted));
  }
  if (result.note) lines.push(`Note: ${result.note}`);
  if (result.fix) lines.push(`Run: ${result.fix}`);
  return lines.join('\n');
}

function formatRestore(result) {
  const lines = [
    `Restored ${result.files} file(s) into ${result.restored}`,
    `From ${result.remote} (branch ${result.branch}), backup of ${result.backup.at} (commit ${result.backup.commit.slice(0, 12)}).`,
  ];
  if (result.lint.error) lines.push(`Brain lint could not run: ${result.lint.error}`);
  else if (result.lint.ok) lines.push('Brain lint: clean.');
  else {
    lines.push(`Brain lint: ${result.lint.count} finding(s):`);
    for (const finding of result.lint.findings.slice(0, 20)) lines.push(`  ${finding.path ?? '<vault>'}: ${finding.code} (${finding.field})`);
    if (result.lint.findings.length > 20) lines.push(`  ... and ${result.lint.findings.length - 20} more (--json lists them all)`);
  }
  for (const item of result.notRestored) lines.push(`Not restored: ${item}`);
  lines.push(`To use it: ${result.next}`);
  return lines.join('\n');
}

// status: exit 0, or 1 when the remote cannot be read. restore: exit 0, 2 when the restored brain
// has lint findings (like `cairn brain lint`), 1 when nothing was restored.
export async function runBackupCommand(subcommand, args) {
  try {
    const options = parse(subcommand, args);
    if (subcommand === 'status') {
      const result = backupStatus({ home: options.home, vault: options.vault });
      console.log(options.json ? JSON.stringify({ schema: 'cairn.backup-status/1', ...result }, null, 2) : formatStatus(result));
      return result.state === 'unreachable' ? 1 : 0;
    }
    const result = restoreBackup({ home: options.home, from: options.from, to: options.to });
    console.log(options.json ? JSON.stringify({ schema: 'cairn.backup-restore/1', ...result }, null, 2) : formatRestore(result));
    return result.lint.ok ? 0 : 2;
  } catch (error) {
    console.error(error.message);
    return 1;
  }
}
