import { formatChangelog, markSeen, readChangelogReport } from '../../core/release/changelog.mjs';

const USAGE = 'Usage: cairn changelog [--since <version>|--last N] [--json] [--home <dir>] | cairn changelog --mark-seen [--json] [--home <dir>]';

/** `cairn changelog`: the release notes of the versions since the one last marked as seen. Seams: `path`, `current`. */
export function runChangelog(args = [], { path, current } = {}) {
  const options = {};
  let json = false;
  let mark = false;
  let home;
  try {
    for (let index = 0; index < args.length; index += 1) {
      const argument = args[index];
      if (argument === '--json') { json = true; continue; }
      if (argument === '--mark-seen') { mark = true; continue; }
      if (!['--since', '--last', '--home'].includes(argument)) throw new Error(`Unknown changelog option: ${argument}`);
      const value = args[++index];
      if (!value || value.startsWith('--')) throw new Error(`${argument} requires a value`);
      if (argument === '--home') home = value;
      else if (argument === '--since') options.since = value.replace(/^v/, '');
      else options.last = /^\d+$/.test(value) ? Number(value) : NaN;
    }
    if (mark && (options.since !== undefined || options.last !== undefined)) throw new Error('--mark-seen records the running version; it takes no --since or --last');
    if (mark) {
      const result = markSeen({ home, ...(current ? { version: current } : {}) });
      if (result.unchanged && !json) {
        process.stdout.write(`Cairn ${result.version} is already marked as seen: nothing to do.\n`);
        return 0;
      }
      process.stdout.write(json ? `${JSON.stringify({ schema: 'cairn.changelog-seen/1', ...result }, null, 2)}\n` : `Marked Cairn ${result.version} as seen${result.previous ? ` (was ${result.previous})` : ''}: \`cairn changelog\` now shows only newer versions.\n`);
      return 0;
    }
    const report = readChangelogReport({ home, ...options, ...(path ? { path } : {}), ...(current ? { current } : {}) });
    process.stdout.write(json ? `${JSON.stringify({ schema: 'cairn.changelog/1', ...report }, null, 2)}\n` : `${formatChangelog(report)}\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`${error.message}. ${USAGE}\n`);
    return 1;
  }
}
