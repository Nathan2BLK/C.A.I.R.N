// Shared helpers for the documentation site guardrails (Node built-ins only).
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { extname, join, relative, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { slugify } from './gen-docs.mjs';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const SITE_DIR = join(ROOT, 'docs-site');
export const CONTENT_ROOT = join(SITE_DIR, 'src', 'content', 'docs');
export const COMPONENTS_DIR = join(SITE_DIR, 'src', 'components');
export const DIST_DIR = join(SITE_DIR, 'dist');
export const BUILD_INFO = '_cairn/build.json';
// Everything the built site depends on. dist/, node_modules/ and Astro caches are not sources.
export const SOURCE_ENTRIES = ['src', 'public', 'astro.config.mjs', 'package.json', 'package-lock.json'];
const BINARY = new Set(['.webp', '.png', '.jpg', '.jpeg', '.gif', '.ico', '.woff', '.woff2']);

const toPosix = (path) => path.split('\\').join('/');

export function listFiles(dir) {
  const out = [];
  const walk = (abs) => {
    for (const entry of readdirSync(abs, { withFileTypes: true })) {
      const path = join(abs, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) out.push(path);
    }
  };
  if (existsSync(dir)) walk(dir);
  return out.sort();
}

/** Hash of the site sources. Text is compared with LF line ends, so a Windows checkout hashes like CI. */
export function sourcesHash(siteDir = SITE_DIR) {
  const files = [];
  for (const entry of SOURCE_ENTRIES) {
    const abs = join(siteDir, entry);
    if (!existsSync(abs)) continue;
    if (readdirSafe(abs)) files.push(...listFiles(abs)); else files.push(abs);
  }
  const hash = createHash('sha256');
  for (const file of files.sort()) {
    let bytes = readFileSync(file);
    if (!BINARY.has(extname(file).toLowerCase())) bytes = Buffer.from(bytes.toString('utf8').replace(/\r\n/g, '\n'));
    hash.update(`${toPosix(relative(siteDir, file))}\0${createHash('sha256').update(bytes).digest('hex')}\n`);
  }
  return { hash: hash.digest('hex'), files: files.length };
}

function readdirSafe(path) {
  try { readdirSync(path); return true; } catch { return false; }
}

/**
 * Checks every internal link and asset reference of the built site. Returns { broken, external, pages }.
 * href/src under the base path must resolve to a file in dist (directory index, file or .html), and a #fragment
 * must match an id in the target page. External links are counted, never fetched (no network).
 */
export function checkLinks(distDir = DIST_DIR, base = '/docs/') {
  const pages = listFiles(distDir).filter((file) => file.endsWith('.html'));
  const ids = new Map();
  const idsOf = (file) => {
    if (!ids.has(file)) ids.set(file, new Set([...readFileSync(file, 'utf8').matchAll(/\sid="([^"]+)"/g)].map((m) => decodeHtml(m[1]))));
    return ids.get(file);
  };
  const resolveTarget = (pathname) => {
    const rel = decodeURIComponent(pathname.slice(base.length));
    const candidates = rel === '' ? ['index.html'] : rel.endsWith('/') ? [`${rel}index.html`] : [rel, `${rel}/index.html`, `${rel}.html`];
    for (const candidate of candidates) {
      const abs = join(distDir, candidate);
      if (existsSync(abs) && !readdirSafe(abs)) return abs;
    }
    return null;
  };
  const broken = [];
  const handlers = [];
  let external = 0;
  for (const page of pages) {
    const html = readFileSync(page, 'utf8');
    const from = toPosix(relative(distDir, page));
    for (const match of html.matchAll(/\s(on[a-z]+)\s*=\s*["']/gi)) handlers.push(`${from}: inline ${match[1]} handler`);
    const pageUrl = new URL(`/${toPosix(relative(distDir, page)).replace(/index\.html$/, '')}`.replace(/^\//, base), 'http://docs.local');
    for (const match of html.matchAll(/\s(?:href|src)="([^"]+)"/g)) {
      const raw = decodeHtml(match[1]);
      if (/^(mailto:|data:|javascript:|obsidian:)/i.test(raw)) continue;
      if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith('//')) { external += 1; continue; }
      const url = new URL(raw, pageUrl);
      if (url.host !== 'docs.local') { external += 1; continue; }
      if (!url.pathname.startsWith(base)) { broken.push(`${from}: ${raw} (outside ${base})`); continue; }
      const target = url.pathname === pageUrl.pathname ? page : resolveTarget(url.pathname);
      if (!target) { broken.push(`${from}: ${raw}`); continue; }
      const fragment = decodeURIComponent(url.hash.slice(1));
      if (fragment && target.endsWith('.html') && fragment !== '_top' && !idsOf(target).has(fragment)) broken.push(`${from}: ${raw} (no #${fragment})`);
    }
  }
  return { broken, handlers, external, pages: pages.length };
}

function decodeHtml(text) {
  return text.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}

const stripInline = (text) => text.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/<[^>]+>/g, '').replace(/[`*_]/g, '').trim();

/** Page slug ('' for the landing page) of a content file. */
export function slugOf(contentRoot, file) {
  return toPosix(relative(contentRoot, file)).replace(/\.mdx?$/, '').replace(/(^|\/)index$/, '');
}

/** Heading ids of a Markdown page, as the site generates them (github-slugger rules, duplicates numbered). */
export function headingIds(markdown) {
  const ids = new Set(['_top']);
  const seen = new Map();
  let fence = false;
  for (const line of markdown.replace(/\r\n/g, '\n').split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) { fence = !fence; continue; }
    if (fence) continue;
    const heading = /^#{2,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      const base = slugify(stripInline(heading[1]));
      const count = seen.get(base) ?? 0;
      seen.set(base, count + 1);
      ids.add(count ? `${base}-${count}` : base);
    }
    for (const match of line.matchAll(/\sid="([^"]+)"/g)) ids.add(match[1]);
  }
  return ids;
}

/**
 * Offline check of the site sources (no build, no node_modules): every internal link in the pages, the diagram
 * click targets, the hero actions and the page slugs used by components resolves to a page and, with a #fragment,
 * to a heading of that page. Inline event handlers (blocked by the CSP) are reported too.
 */
export function checkSourceLinks({ contentRoot = CONTENT_ROOT, componentsDir = COMPONENTS_DIR, base = '/docs/' } = {}) {
  const files = listFiles(contentRoot).filter((file) => /\.mdx?$/.test(file));
  const pages = new Map(files.map((file) => [slugOf(contentRoot, file), file]));
  const ids = new Map();
  const idsOf = (slug) => {
    if (!ids.has(slug)) ids.set(slug, headingIds(readFileSync(pages.get(slug), 'utf8')));
    return ids.get(slug);
  };
  const broken = [];
  const handlers = [];
  let checked = 0;
  const resolveLink = (from, target, { baseRelative = false } = {}) => {
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//')) return;
    let path;
    let fragment;
    [path, fragment = ''] = target.split('#');
    if (!path) return; // same-page anchor: headings of components are not known statically
    if (baseRelative) path = base + path.replace(/^\//, '');
    if (!path.startsWith(base)) return;
    checked += 1;
    const slug = decodeURIComponent(path.slice(base.length)).replace(/\/$/, '').replace(/\/index\.html$/, '');
    if (/\.[a-z0-9]+$/i.test(slug)) return; // an asset path, checked in the built site at release
    if (!pages.has(slug)) { broken.push(`${from}: ${target}`); return; }
    if (fragment && !idsOf(slug).has(decodeURIComponent(fragment))) broken.push(`${from}: ${target} (no #${fragment})`);
  };
  for (const file of files) {
    const text = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
    const from = toPosix(relative(contentRoot, file));
    const front = /^---\n([\s\S]*?)\n---/.exec(text);
    if (front) for (const match of front[1].matchAll(/^\s*(?:-\s+)?link:\s*["']?([^"'\s]+)/gm)) resolveLink(from, match[1], { baseRelative: true });
    const body = front ? text.slice(front[0].length) : text;
    const parts = body.split(/(^```[^\n]*\n[\s\S]*?^```)/m);
    parts.forEach((part, index) => {
      if (index % 2 === 1) {
        if (/^```mermaid/.test(part)) for (const match of part.matchAll(/^\s*click\s+\S+\s+(?:href\s+)?"([^"]+)"/gm)) resolveLink(from, match[1]);
        return;
      }
      const prose = part.replace(/(`+)[^`\n]*?\1/g, '');
      for (const match of prose.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) resolveLink(from, match[1]);
      for (const match of prose.matchAll(/\shref="([^"]+)"/g)) resolveLink(from, match[1]);
      for (const match of prose.matchAll(/<[a-z][^>]*\son[a-z]+\s*=/gi)) handlers.push(`${from}: inline handler ${match[0].slice(0, 40)}`);
    });
  }
  for (const file of listFiles(componentsDir).filter((path) => path.endsWith('.astro'))) {
    const text = readFileSync(file, 'utf8');
    const from = toPosix(relative(componentsDir, file));
    const markup = text.replace(/<script[\s\S]*?<\/script>/g, '');
    for (const match of markup.matchAll(/<[a-z][^>]*\son[a-z]+\s*=/gi)) handlers.push(`components/${from}: inline handler ${match[0].slice(0, 40)}`);
    for (const match of text.matchAll(/['"`]((?:use|build|reference)(?:\/[a-z0-9-]+)*\/(?:#[a-z0-9-]+)?)['"`]/g)) resolveLink(`components/${from}`, match[1], { baseRelative: true });
  }
  return { broken, handlers, checked, pages: pages.size };
}

/**
 * Commands the CLI dispatches (cli/bin/cairn.mjs COMMANDS) that docs/USER-GUIDE.md never shows as
 * `cairn <command>`: every command a user can type is in the guide, at least briefly.
 */
export function undocumentedCommands(commands, root = ROOT) {
  const guide = readFileSync(join(root, 'docs', 'USER-GUIDE.md'), 'utf8');
  return commands.filter((command) => command !== 'help' && !new RegExp(`\\bcairn ${command}\\b`).test(guide));
}
