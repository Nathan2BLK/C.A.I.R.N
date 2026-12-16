// The gate for a brain template: everything `cairn brain template validate` checks. It fails
// closed: a template with one error is not used by `cairn init`. Checks run in two steps: the
// template folder itself (manifest, files, composition, secrets), then, only when that is clean,
// a vault composed from it in a temporary folder (note lint, vault contract, Obsidian files).
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { scanDirectory } from '../../security/scan.mjs';
import { parseNote } from '../frontmatter.mjs';
import { lintVaultNotes } from '../lint.mjs';
import { lintRecommended, lintSnippetsDir } from '../obsidian/lint.mjs';
import { listNotes } from '../vault.mjs';
import { checkComposition, composeTemplate, topLevelFolders } from './compose.mjs';
import { checkVaultContract } from './contract.mjs';
import { error } from './manifest.mjs';
import { materializeTemplate } from './materialize.mjs';
import { shippedTemplateIds } from './registry.mjs';
import { parseJson } from '../../fs/json.mjs';

function secretFindings(root, label) {
  return scanDirectory(root).findings.map(({ file, line, category }) => error('SECRET', `${label}${file}:${line} looks like a ${category}.`, { path: file }));
}

const listFiles = (directory, prefix = '') => readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
  const path = prefix ? `${prefix}/${entry.name}` : entry.name;
  return entry.isDirectory() ? listFiles(join(directory, entry.name), path) : [path];
});

// Links a vault's own navigation relies on: an omitted zone must not leave Home, the bookmarks
// or a Base pointing at something that is no longer there.
function navigationFindings(vault) {
  const findings = [];
  const present = (path) => existsSync(join(vault, path)) || existsSync(join(vault, `${path}.md`));
  const home = join(vault, 'Home.md');
  if (existsSync(home)) {
    const text = readFileSync(home, 'utf8').replaceAll('\r\n', '\n');
    // In a table the pipe of a wikilink is written `\|`, so a backslash ends the target too.
    for (const [, target] of text.matchAll(/\[\[([^\]|#\\]+)\\?(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g)) {
      // A bare name is resolved by Obsidian anywhere in the vault; only paths are checked here.
      if ((target.includes('/') || target.endsWith('.base')) && !present(target)) {
        findings.push(error('HOME_LINK_BROKEN', `Home.md links to ${target}, which the composed vault does not contain.`, { path: 'Home.md' }));
      }
    }
    for (const [, file, view] of text.matchAll(/!\[\[([^\]#|]+\.base)#([^\]|]+)\]\]/g)) {
      if (!existsSync(join(vault, file))) continue;
      const names = [...readFileSync(join(vault, file), 'utf8').replaceAll('\r\n', '\n').matchAll(/^ {2}- type: \w+\n {4}name: (.+)$/gm)].map((match) => match[1]);
      if (!names.includes(view)) findings.push(error('HOME_VIEW_MISSING', `Home.md embeds ${file}#${view}, but that Base has no view with this name.`, { path: 'Home.md' }));
    }
  }
  const bookmarks = join(vault, '.obsidian', 'bookmarks.json');
  if (existsSync(bookmarks)) {
    const visit = (item) => {
      if (typeof item?.path === 'string' && !existsSync(join(vault, item.path))) {
        findings.push(error('BOOKMARK_BROKEN', `A bookmark points at ${item.path}, which the composed vault does not contain.`, { path: '.obsidian/bookmarks.json' }));
      }
      (item?.items ?? []).forEach(visit);
    };
    try { visit(parseJson(readFileSync(bookmarks, 'utf8'))); } catch (cause) {
      findings.push(error('BOOKMARKS_UNREADABLE', `bookmarks.json is not valid JSON: ${cause.message}`, { path: '.obsidian/bookmarks.json' }));
    }
  }
  const folders = new Set(readdirSync(vault, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name));
  for (const path of listFiles(vault).filter((file) => file.endsWith('.base'))) {
    for (const [, folder] of readFileSync(join(vault, path), 'utf8').matchAll(/file\.inFolder\("([^"]+)"\)/g)) {
      if (!folders.has(folder.split('/')[0])) findings.push(error('BASE_FOLDER_MISSING', `${path} filters on folder ${folder}, which the composed vault does not contain.`, { path }));
    }
  }
  return findings;
}

function composedVaultFindings(vault) {
  const findings = [];
  for (const finding of lintVaultNotes(vault)) {
    findings.push(error(`LINT_${finding.code}`, `${finding.path}: ${finding.code} (${finding.field}).`, { path: finding.path }));
  }
  // Two notes with one id would be one note to every tool that addresses notes by id.
  const ids = new Map();
  for (const file of listNotes(vault)) {
    const path = relative(vault, file).replaceAll('\\', '/');
    const { id } = parseNote(readFileSync(file, 'utf8')).props;
    if (typeof id !== 'string') continue;
    if (ids.has(id.toLowerCase())) findings.push(error('DUPLICATE_NOTE_ID', `${path} and ${ids.get(id.toLowerCase())} share the id ${id}.`, { path }));
    else ids.set(id.toLowerCase(), path);
  }
  findings.push(...checkVaultContract(vault));
  findings.push(...navigationFindings(vault));
  findings.push(...secretFindings(vault, 'composed vault: '));
  const snippets = join(vault, '.obsidian', 'snippets');
  if (existsSync(snippets)) {
    for (const finding of lintSnippetsDir(snippets).findings) {
      findings.push(error(finding.code, `${finding.file}: ${finding.message}`, { path: `.obsidian/snippets/${finding.file}` }));
    }
  }
  const recommended = join(vault, '_brain', 'obsidian', 'recommended.json');
  if (existsSync(recommended)) {
    try {
      for (const finding of lintRecommended(parseJson(readFileSync(recommended, 'utf8'))).findings) {
        findings.push(error(finding.code, finding.message, { path: finding.file }));
      }
    } catch (cause) {
      findings.push(error('PLUGINS_SHAPE', `recommended.json is not valid JSON: ${cause.message}`, { path: '_brain/obsidian/recommended.json' }));
    }
  }
  return findings;
}

/**
 * Validates a template named by shipped id or folder.
 * @returns {{ok: boolean, template: object, findings: object[]}} `ok` is false when there is any finding.
 */
export function validateTemplate(reference, options = {}) {
  const composed = composeTemplate(reference, options);
  const findings = [...composed.findings];
  if (!composed.shipped && composed.id && shippedTemplateIds().includes(composed.id)) {
    findings.push(error('TEMPLATE_ID_TAKEN', `id "${composed.id}" is a template shipped with Cairn; choose another id.`, { field: 'id' }));
  }
  if (composed.findings.length === 0) findings.push(...checkComposition(composed));
  // The template folder itself: the manifest, and files the composition would not copy, count too.
  findings.push(...secretFindings(composed.dir, ''));

  if (findings.length === 0) {
    const sandbox = mkdtempSync(join(tmpdir(), 'cairn-brain-template-'));
    try {
      const vault = join(sandbox, composed.id);
      materializeTemplate(composed, vault, { owner: 'template-check', vaultId: composed.id });
      findings.push(...composedVaultFindings(vault));
    } catch (cause) {
      findings.push(error('COMPOSE_FAILED', `The template could not be written into a vault: ${cause.message}`));
    } finally {
      rmSync(sandbox, { recursive: true, force: true });
    }
  }
  return { ok: findings.length === 0, template: describeTemplate(composed), findings };
}

/** What `list` and `show` print: no absolute path of the composed files, only counts and tables. */
export function describeTemplate(composed) {
  return {
    id: composed.id,
    title: composed.title,
    description: composed.description,
    version: composed.version,
    scope: composed.scope,
    extends: composed.extends,
    chain: composed.chain.map(({ id }) => id),
    shipped: composed.shipped,
    omitted: [...composed.omitted],
    zones: composed.zones.map(({ folder, title, purpose, colour, defaults, types, vocabulary, roles, from }) => ({
      folder, title, purpose, colour,
      defaults: defaults ?? null,
      types: types ?? [],
      vocabulary: vocabulary ?? [],
      roles: roles ?? [],
      from,
    })),
    ownZones: composed.zones.filter((zone) => zone.from === composed.id).length,
    files: composed.files.size,
    ownFiles: composed.ownFiles,
    folders: topLevelFolders(composed.files),
  };
}
