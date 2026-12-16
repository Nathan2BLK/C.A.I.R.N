#!/usr/bin/env node
// Guardrails for the documentation site (Node built-ins only, no node_modules, no network).
//   npm run docs:check           pre-push and CI. Source checks only, never needs a rebuild:
//                                1. generated pages are up to date with docs/, cairn help and packs/, and every
//                                   Markdown file in scope is published or excluded with a reason
//                                2. every internal link and #anchor in the site sources resolves; no inline handler
//   npm run docs:check:release   release flow, after npm run docs:build (scripts/release.mjs runs both):
//                                3. docs-site/dist was built from the current sources and for the current version
//                                4. every internal link, asset and #anchor in dist resolves; no inline handler
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { diffGenerated, generate, printReport, ROOT } from './gen-docs.mjs';
import { BUILD_INFO, checkLinks, checkSourceLinks, DIST_DIR, sourcesHash, undocumentedCommands } from './docs-site-lib.mjs';
import { COMMANDS } from '../cli/bin/cairn.mjs';
import { parseJson } from '../core/fs/json.mjs';

const release = process.argv.includes('--release');
const problems = [];
const fix = new Set();

// 1. Generated pages
const { files, report } = generate(ROOT);
printReport(report);
const { stale, missing, orphaned } = diffGenerated(ROOT, files);
for (const path of stale) problems.push(`stale generated page: ${path}`);
for (const path of missing) problems.push(`missing generated page: ${path}`);
for (const path of orphaned) problems.push(`orphaned generated page: ${path}`);
if (stale.length || missing.length || orphaned.length) fix.add('npm run docs:gen (offline, no install needed)');
if (report.unmapped.length) { problems.push(`Markdown neither published nor excluded: ${report.unmapped.join(', ')}`); fix.add('add it to PAGES or EXCLUDED in scripts/gen-docs.mjs'); }
if (report.missingSources.length) problems.push(`published sources that no longer exist: ${report.missingSources.join(', ')}`);
console.log(`Generated pages: ${files.size} checked, ${stale.length + missing.length + orphaned.length} out of date.`);

// 1b. Every command the CLI dispatches is in the user guide
const undocumented = undocumentedCommands(COMMANDS);
for (const command of undocumented) problems.push(`cairn ${command} is not in docs/USER-GUIDE.md`);
if (undocumented.length) fix.add('add the command to docs/USER-GUIDE.md (Other commands lists the short ones)');
console.log(`User guide: ${COMMANDS.length - undocumented.length} of ${COMMANDS.length} commands shown.`);

// 2. Source links
const sources = checkSourceLinks();
for (const link of sources.broken) problems.push(`broken link in the sources: ${link}`);
for (const handler of sources.handlers) problems.push(`CSP would block: ${handler}`);
console.log(`Source links: ${sources.checked} internal links in ${sources.pages} pages and the components, ${sources.broken.length} broken.`);

if (release) {
  // 3. Build freshness and version
  const infoPath = join(DIST_DIR, BUILD_INFO);
  if (!existsSync(infoPath)) {
    problems.push(`docs-site/dist/${BUILD_INFO} is missing: the site was never built with npm run docs:build`);
    fix.add('npm run docs:build');
  } else {
    const info = parseJson(readFileSync(infoPath, 'utf8'));
    const { hash, files: count } = sourcesHash();
    const version = parseJson(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
    if (info.sourcesHash !== hash) { problems.push(`docs-site/dist is stale: built from sources ${String(info.sourcesHash).slice(0, 12)}, current sources are ${hash.slice(0, 12)} (${count} files)`); fix.add('npm run docs:build'); }
    if (info.cairnVersion !== version) { problems.push(`docs-site/dist was built for Cairn ${info.cairnVersion}, the package is ${version}`); fix.add('npm run docs:build'); }
    if (info.sourcesHash === hash && info.cairnVersion === version) console.log(`Build: dist matches the current sources (${hash.slice(0, 12)}) and Cairn v${version}.`);
  }
  // 4. Built links
  if (existsSync(join(DIST_DIR, 'index.html'))) {
    const { broken, handlers, external, pages } = checkLinks();
    for (const link of broken) problems.push(`broken link in dist: ${link}`);
    for (const handler of handlers) problems.push(`CSP would block: ${handler}`);
    console.log(`Built links: ${pages} pages checked, ${broken.length} broken internal, ${external} external not fetched (offline).`);
  }
}

if (problems.length) {
  for (const problem of problems) console.error(`docs:check: ${problem}`);
  if (fix.size) console.error(`docs:check: to fix: ${[...fix].join('; ')}.${release ? ' Building needs once: npm ci --prefix docs-site.' : ''}`);
  process.exitCode = 1;
} else console.log(`docs:check${release ? ':release' : ''}: ok`);
