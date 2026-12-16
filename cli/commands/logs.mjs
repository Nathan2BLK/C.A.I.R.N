import { LEVELS, SOURCES } from '../../core/log/catalog.mjs';
import { DETAILED_HOURS, logEvent, logsDir, logStatus, readEvents, writeLogConfig } from '../../core/log/events.mjs';
import { formatSummary, summarizeJournal } from '../../core/log/summary.mjs';
import { cairnHome } from '../../core/install/state.mjs';

const USAGE = 'Usage: cairn logs [--since <30m|2h|7d>] [--level error|warn|info|debug] [--source <name>] [--limit N] [--follow] [--json] [--home <dir>]'
  + ' | cairn logs summary [--days N] | cairn logs status | cairn logs on | cairn logs off | cairn logs detailed [--hours N] | cairn logs path';

const UNITS = { m: 60_000, h: 3_600_000, d: 86_400_000 };

export function parseSince(value, now = new Date()) {
  const match = /^(\d{1,4})([mhd])$/.exec(value ?? '');
  if (!match) throw new Error(`--since takes a duration such as 30m, 2h or 7d (got ${value})`);
  return new Date(now.getTime() - Number(match[1]) * UNITS[match[2]]);
}

export function formatEvent(line) {
  const { t, lvl, ev, v, run, ...fields } = line;
  const rest = Object.entries(fields).map(([key, value]) => `${key}=${Array.isArray(value) ? value.join(',') : value}`).join(' ');
  return `${t} ${lvl.padEnd(5)} ${ev}${rest ? ` ${rest}` : ''}`;
}

const print = (text) => process.stdout.write(`${text}\n`);

/** `cairn logs`: read and manage the local diagnostic journal. Seams: now, sleep, rounds (follow loop count). */
export async function runLogs(args = [], { now = () => new Date(), sleep = (ms) => new Promise((done) => setTimeout(done, ms)), rounds = Infinity } = {}) {
  let home;
  let json = false;
  let since;
  let level = 'info';
  let source = null;
  let limit = 200;
  let follow = false;
  let hours = DETAILED_HOURS;
  let days = 7;
  const action = ['summary', 'status', 'on', 'off', 'detailed', 'path'].includes(args[0]) ? args[0] : null;
  try {
    for (let index = action ? 1 : 0; index < args.length; index += 1) {
      const argument = args[index];
      if (argument === '--json') { json = true; continue; }
      if (argument === '--follow' && !action) { follow = true; continue; }
      const value = () => {
        const next = args[++index];
        if (!next || next.startsWith('--')) throw new Error(`${argument} requires a value`);
        return next;
      };
      if (argument === '--home') home = value();
      else if (argument === '--since' && !action) since = parseSince(value(), now());
      else if (argument === '--level' && !action) {
        level = value();
        if (!LEVELS.includes(level)) throw new Error(`--level is one of ${LEVELS.join(', ')}`);
      } else if (argument === '--source' && !action) {
        source = value();
        if (!SOURCES.includes(source)) throw new Error(`--source is one of ${SOURCES.join(', ')}`);
      } else if (argument === '--limit' && !action) {
        limit = Number(value());
        if (!Number.isInteger(limit) || limit < 1 || limit > 100_000) throw new Error('--limit is a whole number from 1 to 100000');
      } else if (argument === '--hours' && action === 'detailed') {
        hours = Number(value());
        if (!Number.isInteger(hours) || hours < 0 || hours > 72) throw new Error('--hours is a whole number from 0 to 72');
      } else if (argument === '--days' && action === 'summary') {
        days = Number(value());
        if (!Number.isInteger(days) || days < 1 || days > 14) throw new Error('--days is a whole number from 1 to 14');
      } else throw new Error(`Unknown logs option: ${argument}`);
    }
    const root = cairnHome(home);
    if (action === 'path') {
      print(json ? JSON.stringify({ schema: 'cairn.logs-path/1', path: logsDir(root) }, null, 2) : logsDir(root));
      return 0;
    }
    if (action === 'on' || action === 'off' || action === 'detailed') {
      const changes = action === 'detailed' ? { detailedHours: hours } : { enabled: action === 'on' };
      writeLogConfig(root, changes, now());
      logEvent('log.config', { enabled: action !== 'off', detailed: action === 'detailed' && hours > 0, hours: action === 'detailed' ? hours : undefined }, { home: root });
    }
    if (action && action !== 'summary') {
      const status = logStatus(root, { now: now() });
      if (json) print(JSON.stringify({ schema: 'cairn.logs-status/1', path: logsDir(root), ...status }, null, 2));
      else {
        print(status.enabled
          ? `Diagnostic journal on${status.detailed ? `, detailed until ${status.detailedUntil}` : ''}: ${status.files} file(s), ${Math.round(status.bytes / 1024)} KB in ${logsDir(root)}.`
          : `Diagnostic journal off (${status.disabledBy === 'CAIRN_LOG' ? 'CAIRN_LOG is set' : 'cairn logs on turns it back on'}).`);
        print(`Kept ${status.retentionDays} days, at most ${Math.round(status.maxBytes / 1048576)} MB. Holds event codes, numbers and versions only: no note, path, name or message. Never sent anywhere.`);
      }
      return 0;
    }
    if (action === 'summary') {
      const summary = summarizeJournal(root, { now: now(), days });
      print(json ? JSON.stringify(summary, null, 2) : formatSummary(summary));
      return 0;
    }
    const sinceDate = since ?? parseSince('1d', now());
    const events = readEvents(root, { since: sinceDate, level, source, limit });
    if (json && !follow) {
      print(JSON.stringify({ schema: 'cairn.logs/1', since: sinceDate.toISOString(), level, source, events }, null, 2));
      return 0;
    }
    if (!events.length && !follow) print(`No event at level ${level} or above since ${sinceDate.toISOString()}. Try --since 7d or --level debug.`);
    for (const line of events) print(json ? JSON.stringify(line) : formatEvent(line));
    if (!follow) return 0;
    // Timestamps have millisecond precision, so two lines can share one: remember how many lines
    // of the last timestamp were shown, and skip exactly those (the journal only ever appends).
    let last = events.at(-1)?.t ?? sinceDate.toISOString();
    let shownAtLast = readEvents(root, { since: new Date(last), level, source }).filter((line) => line.t === last).length;
    if (!events.length) shownAtLast = 0;
    for (let round = 0; round < rounds; round += 1) {
      await sleep(1000);
      const recent = readEvents(root, { since: new Date(last), level, source });
      const fresh = [...recent.filter((line) => line.t === last).slice(shownAtLast), ...recent.filter((line) => line.t > last)];
      for (const line of fresh) print(json ? JSON.stringify(line) : formatEvent(line));
      if (!fresh.length) continue;
      const newest = fresh.at(-1).t;
      shownAtLast = newest === last ? shownAtLast + fresh.length : fresh.filter((line) => line.t === newest).length;
      last = newest;
    }
    return 0;
  } catch (error) {
    process.stderr.write(`${error.message}. ${USAGE}\n`);
    return 1;
  }
}
