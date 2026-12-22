// `cairn compat`: what becomes of your packs and brains with this Cairn, or with another version before you take it.
//
// One line per pack and brain, with a status and, when there is something to do, the command that does it:
//   ok        works as it is;
//   converted made for an earlier format or major: works, Cairn adapts it as it reads; the command makes it lasting;
//   blocked   Cairn will not use it, or not fully, until the command is run;
//   unknown   it cannot be read now, so nothing is claimed about it.
//
// Read-only and offline. The packs shipped with Cairn are left out: they change with it. For another version only
// the packs' `cairn` ranges are judged, since a format that does not exist yet cannot be: the answer says so.
import { join } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { BRAIN_SCHEMA_VERSION, brainLayout } from './brain/config.mjs';
import { knownBrains } from './brain/route.mjs';
import { compatOverrides, externalPacksRoot, packsHome, packStatus, readPackRecords } from './packs.mjs';
import { readUserConfig } from './config/user-config.mjs';
import { parseJson } from './fs/json.mjs';
import { compareVersions, isValidRange, outgrownByMajor, parseVersion, satisfies } from './spec/semver.mjs';
import { packSchemaMajor } from './spec/migrate/index.mjs';
import { currentVersion } from './version.mjs';

// Reasons a pack does not load that have nothing to do with versions: said, never mistaken for compatibility.
const RANGE_RULES = new Set(['cairn-version-unsatisfied']);

function packItem(record, { target, now, enabled, forced }) {
  const item = { id: record.id, version: record.version, range: null, enabled };
  let declared = record.manifest;
  // A skipped record may carry no manifest: its own file still says which format and range it declares.
  try { declared = parseJson(readFileSync(join(record.dir, 'pack.json'), 'utf8')); } catch { /* keep what the record has */ }
  item.range = typeof declared?.cairn === 'string' ? declared.cairn.slice(0, 200) : null;
  const say = (status, why, fix = null) => ({ ...item, status, why, fix });
  if (record.skipRules.includes('schema-unsupported')) {
    return say('blocked', record.findings.find(({ rule }) => rule === 'schema-unsupported').message, 'Update Cairn, or add a version of the pack made for this one.');
  }
  const other = record.skipRules.filter((rule) => !RANGE_RULES.has(rule));
  if (other.length) return say('blocked', `It does not load for another reason (${other.join(', ')}).`, 'cairn doctor');
  if (item.range && isValidRange(item.range) && !satisfies(target, item.range)) {
    if (outgrownByMajor(target, item.range)) return say('converted', `Made for Cairn ${item.range}, an earlier major. It still loads, with a warning.`, `cairn pack update ${record.id}`);
    if (forced[record.id] === record.version) return say('converted', `Made for Cairn ${item.range}. It loads because you enabled it with --force.`, `cairn pack update ${record.id}`);
    const older = compareVersions(parseVersion(target), parseVersion(now)) !== 0;
    return say('blocked', `Made for Cairn ${item.range}: Cairn ${target} ${older ? 'would' : 'does'} not load it.`, `cairn pack update ${record.id}`);
  }
  if (packSchemaMajor(declared) === 1) return say('converted', 'Written in the previous pack format. Cairn converts it as it reads it.', 'Its author can run: cairn pack migrate <folder> --write');
  return say('ok', item.range ? `Made for Cairn ${item.range}.` : 'It names no Cairn version, so nothing limits it.');
}

function brainItem(brain) {
  const say = (status, why, fix = null) => ({ id: brain.id, own: brain.own, layout: null, status, why, fix });
  if (!brain.state.reachable) return say('unknown', `It cannot be read now: ${brain.state.reason}.`, brain.state.fix ?? null);
  if (brain.format === 'foreign') return say('ok', 'Not in Cairn\'s format: its pages are read as they are, whatever the version.');
  const layout = brainLayout(brain.path);
  const item = (status, why, fix = null) => ({ ...say(status, why, fix), layout });
  if (layout === null) return item('unknown', 'Its settings file (_brain/config.json) cannot be read.', 'cairn brain doctor');
  if (layout > BRAIN_SCHEMA_VERSION) return item('blocked', `Written by a newer Cairn (layout ${layout}): it can be read, not written.`, 'Update Cairn.');
  if (layout < BRAIN_SCHEMA_VERSION) {
    return item('converted', `In an older layout (${layout}). It can still be read.`, brain.kind === 'pack' ? 'Its pack\'s author can run: cairn brain migrate --to 2' : `cairn brain migrate --to ${BRAIN_SCHEMA_VERSION} --vault "${brain.path}"`);
  }
  return item('ok', `In the current layout (${layout}).`);
}

/** The report. `target` is a Cairn version (this one by default); throws on an invalid one. */
export function compatReport({ home, vault = null, target = currentVersion(), env = process.env } = {}) {
  if (!parseVersion(target)) throw new Error(`${JSON.stringify(String(target).slice(0, 40))} is not a Cairn version. Write it as 1.2.0.`);
  const now = currentVersion();
  const enabled = new Set(packStatus({ home }).filter((pack) => pack.enabled).map(({ name }) => name));
  let forced = {};
  try { forced = compatOverrides(readUserConfig({ home: packsHome(home) })); } catch { /* cairn doctor reports a broken config */ }
  const packs = existsSync(externalPacksRoot(home))
    ? readPackRecords({ home }).filter(({ origin }) => origin === 'external').map((record) => packItem(record, { target, now, enabled: enabled.has(record.id), forced }))
    : [];
  const brains = vault ? knownBrains(vault, { env }).map(brainItem) : [];
  const count = (status) => [...packs, ...brains].filter((item) => item.status === status).length;
  return {
    schema: 'cairn.compat/1',
    cairn: now,
    target,
    packs,
    brains,
    summary: { ok: count('ok'), converted: count('converted'), blocked: count('blocked'), unknown: count('unknown') },
    // What this answer cannot know, so nobody reads it as a promise.
    note: target === now ? null : `For Cairn ${target}, only the versions your packs declare are checked. Its release notes say, under Compatibility, whether a format changes.`,
  };
}

const MARK = Object.freeze({ ok: 'ok       ', converted: 'converted', blocked: 'blocked  ', unknown: 'unknown  ' });
export function formatCompat(report) {
  const lines = [`Your packs and brains with Cairn ${report.target}${report.target === report.cairn ? ' (this version)' : ` (you have ${report.cairn})`}`];
  const row = (item, name) => [`  ${MARK[item.status]}  ${name}: ${item.why}`, ...(item.fix && item.status !== 'ok' ? [`             ${item.fix}`] : [])];
  lines.push('', 'Packs you added:', ...(report.packs.length ? report.packs.flatMap((item) => row(item, `${item.id}${item.version ? ` ${item.version}` : ''}${item.enabled ? '' : ' (off)'}`)) : ['  none']));
  lines.push('', 'Brains:', ...(report.brains.length ? report.brains.flatMap((item) => row(item, item.own ? 'your main brain' : item.id)) : ['  none']));
  const { converted, blocked, unknown } = report.summary;
  if (!report.packs.length && !report.brains.length) return [...lines, '', 'Nothing to check yet: no pack added and no brain connected.'];
  lines.push('', blocked ? `${blocked} need${blocked === 1 ? 's' : ''} you before ${blocked === 1 ? 'it works' : 'they work'} fully.` : converted ? 'Everything works. What is marked converted can be brought up to date when you like.' : unknown ? 'Nothing is blocked. What is marked unknown could not be checked.' : 'Everything works as it is.');
  if (report.note) lines.push(report.note);
  return lines;
}
