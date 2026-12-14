// The note lint behind `cairn brain lint`, as a function: the CLI prints its findings and the
// brain template validation runs the same code on a vault composed from a template.
import { readFileSync } from 'node:fs';
import { relative } from 'node:path';
import { parseNote } from './frontmatter.mjs';
import { loadVaultZones, weakerThanZone, zoneOfPath } from './templates/zones.mjs';
import { validateNote } from './validate.mjs';
import { isListedNotePath, isRawLayerFile, listNotes } from './vault.mjs';

/**
 * Findings for one note's text, as `cairn brain lint` reports them. `null` when lint skips the file
 * (raw working files, templates, the journal and log.md, unless `includeRaw`). The pre-commit guard
 * runs this on staged content, so it never reads the working tree.
 * @param {string} path vault-relative path with forward slashes
 * @param {string} text the note's content
 * @param {Array} zones from loadVaultZones(vault)
 */
export function lintNoteText(path, text, zones, { includeRaw = false } = {}) {
  const parsed = parseNote(text);
  if (!includeRaw && (isRawLayerFile(path, parsed.props) || /^(templates\/|journal\/|log\.md$)/i.test(path))) return null;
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

/**
 * @param {string} vault vault root
 * @param {{includeRaw?: boolean}} [options] also lint raw working files, templates and the journal
 * @returns {Array<{code: string, severity: string, field: string, path: string}>}
 */
export function lintVaultNotes(vault, { includeRaw = false } = {}) {
  const findings = [];
  const zones = loadVaultZones(vault);
  for (const notePath of listNotes(vault)) findings.push(...lintOne(vault, notePath, zones, includeRaw));
  return findings;
}

function lintOne(vault, notePath, zones, includeRaw) {
  const findings = [];
  const path = relative(vault, notePath).replaceAll('\\', '/');
  const parsed = parseNote(readFileSync(notePath, 'utf8'));
  if (!includeRaw && (isRawLayerFile(path, parsed.props) || /^(templates\/|journal\/|log\.md$)/i.test(path))) return findings;
  for (const error of parsed.errors ?? []) {
    findings.push({ code: error, severity: 'error', field: 'frontmatter', path });
  }
  for (const finding of validateNote(parsed.props)) findings.push({ ...finding, path });
  // Only vaults created from a template record zones. A note labelled below its zone's
  // defaults could be read from another brain, which is what a restricted zone exists to prevent.
  for (const field of weakerThanZone(zoneOfPath(zones, path), parsed.props)) {
    findings.push({ code: 'ZONE_LABEL_WEAKER', severity: 'error', field, path });
  for (const notePath of listNotes(vault)) {
    const path = relative(vault, notePath).replaceAll('\\', '/');
    findings.push(...(lintNoteText(path, readFileSync(notePath, 'utf8'), zones, { includeRaw }) ?? []));
  }
  return findings;
}

/** The same lint for one note file of the vault (used after an agent edits a note directly). */
export function lintNoteFile(vault, notePath) {
  if (!isListedNotePath(relative(vault, notePath))) return [];
  return lintOne(vault, notePath, loadVaultZones(vault), false);
}
