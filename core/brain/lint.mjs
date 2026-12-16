// The note lint behind `cairn brain lint`, as a function: the CLI prints its findings and the
// brain template validation runs the same code on a vault composed from a template.
import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parseNote } from './frontmatter.mjs';
import { loadVaultZones, weakerThanZone, zoneOfPath } from './templates/zones.mjs';
import { validateNote } from './validate.mjs';
import { isListedNotePath, isRawLayerFile, listNotes } from './vault.mjs';
import { parseJson } from '../fs/json.mjs';

/**
 * @param {string} vault vault root
 * @param {{includeRaw?: boolean}} [options] also lint raw working files, templates and the journal
 * @returns {Array<{code: string, severity: string, field: string, path: string}>}
 */
export function lintVaultNotes(vault, { includeRaw = false } = {}) {
  const findings = [];
  const zones = loadVaultZones(vault);
  const tolerant = conformance(vault) === 'tolerant';
  for (const notePath of listNotes(vault)) findings.push(...lintOne(vault, notePath, zones, includeRaw, tolerant));
  return findings;
}

/**
 * How strictly a brain's notes are held to Cairn's format, from `conformance` in _brain/config.json:
 *   strict    (default) every note has Cairn's front matter
 *   tolerant  a brain Cairn adopted (`cairn brain adopt`): notes written before have no Cairn id and are
 *             each reported once as LEGACY_NOTE (a warning, never a failure); notes with an id, which Cairn
 *             and its agents write, are checked as in any brain. Nothing is rewritten.
 */
export function conformance(vault) {
  try {
    const value = parseJson(readFileSync(join(vault, '_brain', 'config.json'), 'utf8')).conformance;
    return value === 'tolerant' ? 'tolerant' : 'strict';
  } catch {
    return 'strict';
  }
}

/** Findings that make `cairn brain lint` fail: everything but a tolerated legacy note. */
export const failingFindings = (findings) => findings.filter((finding) => finding.code !== 'LEGACY_NOTE');

function lintOne(vault, notePath, zones, includeRaw, tolerant = false) {
  const path = relative(vault, notePath).replaceAll('\\', '/');
  return lintNoteText(path, readFileSync(notePath, 'utf8'), zones, { includeRaw, tolerant }) ?? [];
}

/**
 * Findings for one note's text, as `cairn brain lint` reports them. `null` when lint skips the file
 * (raw working files, templates, the journal and log.md, unless `includeRaw`). The pre-commit guard
 * runs this on staged content, so it never reads the working tree.
 * @param {string} path vault-relative path with forward slashes
 * @param {string} text the note's content
 * @param {Array} zones from loadVaultZones(vault)
 */
export function lintNoteText(path, text, zones, { includeRaw = false, tolerant = false } = {}) {
  const parsed = parseNote(text);
  if (!includeRaw && (isRawLayerFile(path, parsed.props) || /^(templates\/|journal\/|log\.md$)/i.test(path))) return null;
  // An adopted brain: a note from before Cairn (no Cairn id) is said once, as a warning.
  if (tolerant && !parsed.props?.id) return [{ code: 'LEGACY_NOTE', severity: 'warning', field: 'frontmatter', path }];
  const findings = [];
  for (const error of parsed.errors ?? []) {
    findings.push({ code: error, severity: 'error', field: 'frontmatter', path });
  }
  for (const finding of validateNote(parsed.props)) findings.push({ ...finding, path });
  // Only vaults created from a template record zones. A note labelled below its zone's
  // defaults could be read from another brain, which is what a restricted zone exists to prevent.
  for (const field of weakerThanZone(zoneOfPath(zones, path), parsed.props)) {
    findings.push({ code: 'ZONE_LABEL_WEAKER', severity: 'error', field, path });
  }
  return findings;
}

/** The same lint for one note file of the vault (used after an agent edits a note directly). */
export function lintNoteFile(vault, notePath) {
  if (!isListedNotePath(relative(vault, notePath))) return [];
  return lintOne(vault, notePath, loadVaultZones(vault), false);
}
