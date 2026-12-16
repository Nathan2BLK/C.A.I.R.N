// Serves the documentation site (docs-site/dist, built and committed) at /docs on the hub, offline.
// Same security headers and path rules as the hub UI. The app's CSP stays unchanged; /docs pages get a
// policy computed from their own content: each inline <script> and each inline style attribute is allowed
// by its sha256 hash (Starlight inlines a few scripts and style attributes), never 'unsafe-inline'.
// Search (Pagefind) compiles WebAssembly, so /docs adds 'wasm-unsafe-eval' (no JavaScript eval).
// The site is rebuilt at each release; when it was built for another Cairn version than the one running,
// every page gets a short notice (plain markup, no script or style attribute, so the CSP is unchanged).
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { currentVersion } from '../version.mjs';
import { isInside } from '../security/real-path.mjs';
import { parseJson } from '../fs/json.mjs';

export const DOCS_PREFIX = '/docs';
export const DEFAULT_DOCS_DIR = fileURLToPath(new URL('../../docs-site/dist/', import.meta.url));

// Strictly below `root` (the one containment check: security/real-path.mjs).
const inside = (root, path) => isInside(root, path);

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" };
/** Attribute values as the browser sees them (entities decoded), which is what CSP hashes. */
export function decodeAttribute(value) {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name) => {
    if (name[0] === '#') return String.fromCodePoint(name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10));
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

const sha = (text) => `'sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}'`;

/** Hashes of the inline scripts (classic and module, not JSON data) and inline style attributes of one HTML page. */
export function inlineHashes(html) {
  const scripts = new Set();
  const styles = new Set();
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const attrs = match[1];
    if (/\bsrc\s*=/i.test(attrs)) continue;
    const type = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(attrs)?.[1]?.toLowerCase();
    if (type && !['module', 'text/javascript', 'application/javascript'].includes(type)) continue;
    scripts.add(sha(match[2]));
  }
  for (const match of html.matchAll(/<[a-z][^>]*?\sstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) styles.add(sha(decodeAttribute(match[1] ?? match[2])));
  return { scripts: [...scripts].sort(), styles: [...styles].sort() };
}

/** The Content-Security-Policy of one /docs HTML page. */
export function docsCsp(html) {
  const { scripts, styles } = inlineHashes(html);
  return [
    "default-src 'self'",
    "img-src 'self' data:",
    "style-src 'self'",
    styles.length ? `style-src-attr 'unsafe-hashes' ${styles.join(' ')}` : "style-src-attr 'none'",
    `script-src 'self' 'wasm-unsafe-eval'${scripts.length ? ` ${scripts.join(' ')}` : ''}`,
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

const ASSET_CSP = docsCsp('');

const NOT_BUILT = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Cairn documentation</title></head>
<body>
<h1>Cairn documentation is not built</h1>
<p>This hub has no <code>docs-site/dist</code>. In the Cairn repository, run <code>npm run docs:build</code>, or read the Markdown in <code>docs/</code>.</p>
</body>
</html>
`;

/**
 * Handles GET and HEAD under /docs. `send(res, status, body, headers)` adds the hub security headers;
 * the CSP given here replaces the app's one for HTML pages. Throws the hub's errors for the rest.
 */
const escapeHtml = (text) => String(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** The Cairn version the site was built for (dist/_cairn/build.json), or null when unknown. */
export function builtVersion(docsDir) {
  try {
    return parseJson(readFileSync(join(docsDir, '_cairn', 'build.json'), 'utf8')).cairnVersion ?? null;
  } catch {
    return null;
  }
}

/** Adds the version notice at the start of <main> when the site was built for another version. */
export function withVersionNotice(html, built, running) {
  if (!built || !running || built === running) return html;
  const notice = `<p class="c-version-notice" role="note">These pages were built for Cairn <strong>v${escapeHtml(built)}</strong>; you run <strong>v${escapeHtml(running)}</strong>. Some details may differ: the Markdown in <code>docs/</code> of your copy matches your version.</p>`;
  const main = /<main\b[^>]*>/i.exec(html);
  return main ? `${html.slice(0, main.index + main[0].length)}${notice}${html.slice(main.index + main[0].length)}` : html;
}

export function createDocsHandler({ docsDir = DEFAULT_DOCS_DIR, mime, HubError, version = currentVersion() }) {
  const cache = new Map();
  const page = (file) => {
    const mtime = statSync(file).mtimeMs;
    const hit = cache.get(file);
    if (hit && hit.mtime === mtime) return hit;
    const html = Buffer.from(withVersionNotice(readFileSync(file, 'utf8'), builtVersion(resolve(docsDir)), version));
    const entry = { mtime, html, csp: docsCsp(html.toString('utf8')) };
    cache.set(file, entry);
    return entry;
  };

  return function handleDocs(req, res, url, send) {
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HubError(405, 'method_not_allowed', `${req.method} is not allowed`);
    if (url.pathname === DOCS_PREFIX) return send(res, 301, undefined, { Location: `${DOCS_PREFIX}/${url.search}`, 'Cache-Control': 'no-store' });
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname.slice(DOCS_PREFIX.length));
    } catch {
      throw new HubError(400, 'bad_path', 'Malformed path');
    }
    // No NUL, no backslash, no dot segment (covers "..", dotfiles): nothing outside docs-site/dist is reachable.
    if (pathname.includes('\0') || pathname.includes('\\') || pathname.split('/').some((part) => part.startsWith('.'))) {
      throw new HubError(404, 'not_found', 'Not found');
    }
    const root = resolve(docsDir);
    const head = req.method === 'HEAD';
    const html = (status, file) => {
      const { html: body, csp } = page(file);
      return send(res, status, head ? undefined : body, { 'Content-Type': mime['.html'], 'Cache-Control': 'no-cache', 'Content-Security-Policy': csp });
    };
    if (!existsSync(join(root, 'index.html'))) {
      return send(res, 404, head ? undefined : NOT_BUILT, { 'Content-Type': mime['.html'], 'Cache-Control': 'no-store' });
    }
    let target = pathname === '/' ? join(root, 'index.html') : resolve(root, `.${pathname}`);
    if (target !== join(root, 'index.html') && !inside(root, target)) throw new HubError(404, 'not_found', 'Not found');
    if (existsSync(target) && statSync(target).isDirectory()) {
      if (!pathname.endsWith('/')) return send(res, 301, undefined, { Location: `${DOCS_PREFIX}${pathname}/${url.search}`, 'Cache-Control': 'no-store' });
      target = join(target, 'index.html');
    }
    if (existsSync(target) && statSync(target).isFile()) {
      // A link inside dist must not lead outside it either.
      if (!inside(realpathSync(root), realpathSync(target))) throw new HubError(404, 'not_found', 'Not found');
      const ext = extname(target).toLowerCase();
      if (ext === '.html') return html(200, target);
      // Workers take their CSP from their own response: assets get the docs policy without page hashes.
      return send(res, 200, head ? undefined : readFileSync(target), { 'Content-Type': mime[ext] ?? 'application/octet-stream', 'Cache-Control': 'no-cache', 'Content-Security-Policy': ASSET_CSP });
    }
    const notFound = join(root, '404.html');
    if (existsSync(notFound)) return html(404, notFound);
    throw new HubError(404, 'not_found', 'Not found');
  };
}
