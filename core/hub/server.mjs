import { BUDGET_ADAPTERS, INSTALL_ADAPTERS } from '../../adapters/index.mjs';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyUpdate, checkUpdate } from '../install/update.mjs';
import { defaultRoots } from '../transcripts/replay.mjs';
import { ACTION_NAMES, maintenanceView, runAction } from './actions.mjs';
import { HubData } from './data.mjs';
import { createDocsHandler, DEFAULT_DOCS_DIR, DOCS_PREFIX } from './docs.mjs';
import { runDoctorFixJob } from './doctor-fix-job.mjs';
import { JobManager } from './jobs.mjs';
import { MaintenanceScheduler } from './maintenance.mjs';
import { createWorkspaceRoutes } from './workspace-routes.mjs';
import { currentVersion } from '../version.mjs';
import { HUB_SCHEMA, HubError, redactHome, toHubError } from './util.mjs';

// One encoded part of an API path; a malformed "%" sequence is the caller's mistake (400), never a 500.
function decodePathPart(part) {
  try {
    return decodeURIComponent(part);
  } catch {
    throw new HubError(400, 'bad_path', 'Malformed path');
  }
}

export const HUB_HOST = '127.0.0.1';
export const DEFAULT_PORT = 4777;
export const PORT_ATTEMPTS = 6; // the port asked for and the next 5
export const MAX_BODY = 64 * 1024;
export const DEFAULT_UI_DIR = fileURLToPath(new URL('../../hub/ui/', import.meta.url));

export const SECURITY_HEADERS = Object.freeze({
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Frame-Options': 'DENY',
});

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.xml': 'application/xml; charset=utf-8',
};

const inside = (root, path) => {
  const rel = relative(root, path);
  return rel !== '' && !rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel);
};

// Shown when no UI is built into hub/ui: no inline script or style (the CSP forbids both).
const FALLBACK_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Cairn Hub</title>
</head>
<body>
<h1>Cairn Hub</h1>
<p>The hub API is running, but no UI is installed in <code>hub/ui/</code>.</p>
<p>Endpoints: <a href="/api/overview">/api/overview</a>, <a href="/api/usage">/api/usage</a>, <a href="/api/quality">/api/quality</a>,
<a href="/api/audit">/api/audit</a>, <a href="/api/proposals">/api/proposals</a>, <a href="/api/install">/api/install</a>,
<a href="/api/agents">/api/agents</a>, <a href="/api/brain/context">/api/brain/context</a>, <a href="/api/brain/health">/api/brain/health</a>,
<a href="/api/brain/brains">/api/brain/brains</a>, <a href="/api/brain/templates">/api/brain/templates</a>, <a href="/api/brain/timeline">/api/brain/timeline</a>, <a href="/api/brain/route?q=">/api/brain/route</a>,
<a href="/api/settings">/api/settings</a>. See docs/hub/API.md.</p>
</body>
</html>
`;

export function injectToken(html, token) {
  const meta = `<meta name="cairn-token" content="${token}">`;
  const head = /<head(\s[^>]*)?>/i.exec(html);
  return head ? `${html.slice(0, head.index + head[0].length)}\n${meta}${html.slice(head.index + head[0].length)}` : `${meta}\n${html}`;
}

const WORK_TOOLS = ['claude-code', 'copilot', 'kiro'];
function toolParam(value, { all = false } = {}) {
  if (all && (value === null || value === '' || value === 'all')) return 'all';
  if (!WORK_TOOLS.includes(value)) throw new HubError(400, 'invalid_query', `tool must be one of ${[...(all ? ['all'] : []), ...WORK_TOOLS].join(', ')}`);
  return value;
}

function intParam(value, name, { min, max, fallback }) {
  if (value === null || value === '') return fallback;
  if (!/^\d+$/.test(value) || Number(value) < min || Number(value) > max) throw new HubError(400, 'invalid_query', `${name} must be an integer from ${min} to ${max}`);
  return Number(value);
}

/**
 * The Cairn Hub server: static UI plus the JSON API, bound to 127.0.0.1 only.
 * Seams for tests: roots, ledgerPath, scenariosDir, uiDir, docsDir, runners (jobs), checkUpdate, applyUpdate, now, vault.
 */
/** True when `adapters` are exactly the shipped install adapters: the worker thread renders with those. */
export function usesShippedAdapters(adapters) {
  return adapters.map((adapter) => adapter.id).join(',') === INSTALL_ADAPTERS.map((adapter) => adapter.id).join(',');
}

export function createHub({
  home, vault = null, host = HUB_HOST, uiDir = DEFAULT_UI_DIR, docsDir = DEFAULT_DOCS_DIR, roots = defaultRoots(), ledgerPath, scenariosDir,
  adapters = [...INSTALL_ADAPTERS], budgetAdapters = [...BUDGET_ADAPTERS],
  runners, checkUpdate: update = checkUpdate, applyUpdate: applyGitUpdate = applyUpdate, now, token: givenToken, githubQuota,
  lifecycle = {}, maintenance: maintenanceOptions = {}, autostart, brainRepos, doctorFixRun, supportSeams, workspace: workspaceSeams = {},
} = {}) {
  const token = givenToken ?? randomBytes(32).toString('base64url');
  if (host !== HUB_HOST) throw new Error(`Refused: the hub binds ${HUB_HOST} only (asked for ${host})`);
  if (!home) throw new Error('createHub requires the Cairn home');
  const data = new HubData({ home, vault, roots, ledgerPath, adapters, budgetAdapters, ...(now ? { now } : {}),
    // Doctor and checks run in a worker thread with the shipped adapters; custom adapters (tests) run inline.
    // Compared with the shipped list, not a fixed string: when the Claude Code adapter joined it, a fixed
    // 'copilot,vscode,kiro' stopped matching and doctor, checks and the brain scan ran on the server's own
    // thread again (seconds of an empty window on Windows; test/hub-workers.test.mjs).
    workers: usesShippedAdapters(adapters),
    ...(githubQuota ? { githubQuota } : {}) });
  // How this hub was started: `supervised` (the background service restarts it on exit code 75) and
  // `requestExit(code)`, which stops it (0) or asks for a restart (75). Plain `cairn hub` has no restart.
  const life = {
    supervised: Boolean(lifecycle.supervised),
    requestExit: lifecycle.requestExit ?? null,
    bootId: randomBytes(8).toString('hex'),
    startedAt: new Date().toISOString(),
    version: currentVersion(),
  };
  let maintenance = null;
  const jobs = new JobManager({
    context: { home, vault, roots, ledgerPath: data.ledgerPath, scenariosDir, now: now ? now().toISOString() : null },
    // doctorFixRun (tests): the doctor-fix job runs inline with that spawn seam instead of in a worker.
    runners: { ...(doctorFixRun ? { 'doctor-fix': (job) => runDoctorFixJob({ ...job, run: doctorFixRun }) } : {}), ...runners },
    onDone: (job) => {
      if (job.kind === 'doctor-fix') data.invalidate('installSnapshot', 'doctor', 'checks', 'brain');
      // Updated packs may bring, change or drop a brain.
      if (job.kind === 'packs-apply') data.followPackBrains();
      maintenance?.finished(job);
    },
  });
  maintenance = new MaintenanceScheduler({
    home, jobs, ...maintenanceOptions,
    onUpdateApplied: () => {
      data.invalidate('installSnapshot', 'doctor', 'checks');
      if (life.supervised && life.requestExit) setTimeout(() => life.requestExit(75), 500).unref?.();
    },
  });
  const context = { home, data, jobs, adapters, checkUpdate: update, applyUpdate: applyGitUpdate, life, maintenance, autostart, brainRepos, doctorFixRun, supportSeams };
  const handleDocs = createDocsHandler({ docsDir, mime: MIME, HubError });
  // Workspace: agent sessions driven through the tools' CLIs (docs/workspace/DESIGN.md). Nothing starts until asked.
  const workspace = createWorkspaceRoutes({ home, ...workspaceSeams });
  let port = null;

  const origins = () => [`http://${HUB_HOST}:${port}`, `http://localhost:${port}`];
  const hosts = () => [`${HUB_HOST}:${port}`, `localhost:${port}`];

  function send(res, status, body, headers = {}) {
    res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
    res.end(body);
  }

  function sendJson(res, status, value) {
    send(res, status, JSON.stringify(value), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  }

  function sendError(res, error) {
    const failure = toHubError(error);
    const body = JSON.stringify({ schema: HUB_SCHEMA, error: { code: failure.code, message: redactHome(failure.message), ...failure.extra } });
    send(res, failure.status, body, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...(failure.close ? { Connection: 'close' } : {}) });
  }

  function envelope(res, resource, { data: value, notes = [] }, status = 200) {
    sendJson(res, status, { schema: HUB_SCHEMA, resource, generatedAt: new Date().toISOString(), data: redactHome(value), notes: redactHome(notes) });
  }

  // An oversized body is refused with 413; the rest is drained (up to 1 MB, then the socket is dropped)
  // so the client still reads the answer.
  function readBody(req) {
    return new Promise((resolvePromise, reject) => {
      const tooLarge = () => {
        let drained = 0;
        req.removeAllListeners('data');
        req.on('data', (chunk) => {
          drained += chunk.length;
          if (drained > 1024 * 1024) req.destroy();
        });
        req.resume();
        reject(new HubError(413, 'body_too_large', `JSON body is limited to ${MAX_BODY} bytes`, {}, { close: true }));
      };
      const declared = Number(req.headers['content-length']);
      if (Number.isFinite(declared) && declared > MAX_BODY) {
        tooLarge();
        return;
      }
      const chunks = [];
      let size = 0;
      let refused = false;
      req.on('data', (chunk) => {
        if (refused) return;
        size += chunk.length;
        if (size > MAX_BODY) {
          refused = true;
          tooLarge();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (refused) return;
        const text = Buffer.concat(chunks).toString('utf8');
        if (!text.trim()) return resolvePromise({});
        try {
          const value = JSON.parse(text);
          if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not an object');
          resolvePromise(value);
        } catch {
          reject(new HubError(400, 'invalid_json', 'The body must be a JSON object'));
        }
      });
      req.on('error', reject);
    });
  }

  // State-changing requests: run token, same origin, JSON only.
  function guardWrite(req) {
    const given = Buffer.from(String(req.headers['x-cairn-token'] ?? ''));
    const expected = Buffer.from(token);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new HubError(403, 'bad_token', 'Missing or wrong X-Cairn-Token');
    if (req.headers.origin !== undefined && !origins().includes(req.headers.origin)) throw new HubError(403, 'bad_origin', 'Cross-origin requests are refused');
    if (req.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(req.headers['sec-fetch-site'])) throw new HubError(403, 'bad_origin', 'Cross-site requests are refused');
    const type = String(req.headers['content-type'] ?? '');
    if (req.headers['content-length'] !== '0' && type && !/^application\/json\b/i.test(type)) throw new HubError(415, 'unsupported_media_type', 'Send application/json');
  }

  // Reads that hold private content (workspace sessions): the run token and same origin, like a write.
  function guardToken(req) {
    if (req.method !== 'GET') return guardWrite(req);
    const given = Buffer.from(String(req.headers['x-cairn-token'] ?? ''));
    const expected = Buffer.from(token);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new HubError(403, 'bad_token', 'Missing or wrong X-Cairn-Token');
    if (req.headers.origin !== undefined && !origins().includes(req.headers.origin)) throw new HubError(403, 'bad_origin', 'Cross-origin requests are refused');
    if (req.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(req.headers['sec-fetch-site'])) throw new HubError(403, 'bad_origin', 'Cross-site requests are refused');
  }

  async function handleApi(req, res, url) {
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const params = url.searchParams;
    const method = req.method;
    if (await workspace.handle({ path, method, params, req, res, readBody, guard: guardToken, envelope })) return;
    const get = (resource, action) => {
      if (method !== 'GET') throw new HubError(405, 'method_not_allowed', `${method} is not allowed on ${path}`);
      return Promise.resolve(action()).then((result) => envelope(res, resource, result));
    };
    if (path === '/api/overview') return get('overview', () => data.overview());
    if (path === '/api/brief') return get('brief', () => data.brief());
    if (path === '/api/usage') return get('usage', () => data.usage(intParam(params.get('days'), 'days', { min: 7, max: 90, fallback: 7 })));
    if (path === '/api/usage/savings') return get('usage/savings', () => data.usageSavings(intParam(params.get('days'), 'days', { min: 1, max: 365, fallback: 30 })));
    if (path === '/api/quality') return get('quality', () => data.quality());
    if (path === '/api/audit') return get('audit', () => data.audit());
    if (path === '/api/proposals') return get('proposals', () => data.proposals());
    if (path.startsWith('/api/proposals/')) return get('proposal', () => data.proposal(decodePathPart(path.slice('/api/proposals/'.length))));
    if (path === '/api/install') return get('install', () => data.install());
    if (path === '/api/agents') return get('agents', () => data.agents());
    if (path === '/api/agents/work') return get('agents/work', () => data.work(intParam(params.get('days'), 'days', { min: 1, max: 90, fallback: 30 }), toolParam(params.get('tool'), { all: true })));
    if (path === '/api/agents/work/session') return get('agents/work/session', () => data.workSession(toolParam(params.get('tool')), params.get('id') ?? ''));
    if (path === '/api/agents/work/messages') return get('agents/work/messages', () => data.workMessages(toolParam(params.get('tool')), params.get('id') ?? ''));
    if (path === '/api/brain/context') return get('brain/context', () => data.brainContext());
    if (path === '/api/brain/search') {
      return get('brain/search', () => data.brainSearch({ q: params.get('q') ?? '', type: params.get('type') ?? '', limit: intParam(params.get('limit'), 'limit', { min: 1, max: 50, fallback: 10 }) }));
    }
    if (path === '/api/brain/search/all') {
      return get('brain/search/all', () => data.brainSearchAll({ q: params.get('q') ?? '', type: params.get('type') ?? '', limit: intParam(params.get('limit'), 'limit', { min: 1, max: 50, fallback: 20 }) }));
    }
    if (path === '/api/brain/note') return get('brain/note', () => data.brainNote({ path: params.get('path') ?? '', mode: params.get('mode') ?? 'summary', section: params.get('section') ?? '', brain: params.get('brain') ?? '' }));
    if (path === '/api/brain/health') return get('brain/health', () => data.brainHealth());
    if (path === '/api/brain/brains') return get('brain/brains', () => data.brains());
    if (path === '/api/brain/templates') return get('brain/templates', () => data.brainTemplates());
    if (path === '/api/brain/timeline') return get('brain/timeline', () => data.brainTimeline());
    if (path === '/api/brain/route') return get('brain/route', () => data.brainRoute(params.get('q') ?? ''));
    if (path === '/api/brain/graph') return get('brain/graph', () => data.brainGraph({ brain: params.get('brain') ?? '' }));
    if (path === '/api/health') {
      return get('health', () => ({ notes: [], data: { version: life.version, installedVersion: currentVersion(), bootId: life.bootId, startedAt: life.startedAt, pid: process.pid, supervised: life.supervised } }));
    }
    if (path === '/api/maintenance') return get('maintenance', () => maintenanceView(context));
    if (path === '/api/jobs') return get('jobs', () => ({ notes: [], data: { jobs: jobs.list() } }));
    if (path.startsWith('/api/jobs/')) return get('job', () => ({ notes: [], data: jobs.get(path.slice('/api/jobs/'.length)) }));
    if (path === '/api/settings') {
      if (method === 'GET') {
        const { settings, notes } = data.settings();
        return envelope(res, 'settings', { data: settings, notes });
      }
      if (method !== 'PUT') throw new HubError(405, 'method_not_allowed', `${method} is not allowed on ${path}`);
      guardWrite(req);
      return envelope(res, 'settings', data.saveSettings(await readBody(req)));
    }
    if (path.startsWith('/api/actions/')) {
      const name = path.slice('/api/actions/'.length);
      if (!ACTION_NAMES.includes(name)) throw new HubError(404, 'unknown_action', `Unknown action: ${name}`);
      if (method !== 'POST') throw new HubError(405, 'method_not_allowed', `${method} is not allowed on ${path}`);
      guardWrite(req);
      const result = await runAction(name, await readBody(req), context);
      return envelope(res, `actions/${name}`, result, result.status);
    }
    throw new HubError(404, 'not_found', `No API resource at ${path}`);
  }

  function serveIndex(res, file) {
    const html = file ? readFileSync(file, 'utf8') : FALLBACK_PAGE;
    send(res, 200, injectToken(html, token), { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' });
  }

  function handleStatic(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HubError(405, 'method_not_allowed', `${req.method} is not allowed`);
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      throw new HubError(400, 'bad_path', 'Malformed path');
    }
    const root = resolve(uiDir);
    const index = existsSync(join(root, 'index.html')) ? join(root, 'index.html') : null;
    if (pathname === '/' || pathname === '/index.html') return serveIndex(res, index);
    // No NUL, no backslash, no dot segment (covers "..", ".git", dotfiles): nothing outside hub/ui is reachable.
    if (pathname.includes('\0') || pathname.includes('\\') || pathname.split('/').some((part) => part.startsWith('.'))) {
      throw new HubError(404, 'not_found', 'Not found');
    }
    const target = resolve(root, `.${pathname}`);
    if (!inside(root, target)) throw new HubError(404, 'not_found', 'Not found');
    if (existsSync(target) && statSync(target).isFile()) {
      // A link inside hub/ui must not lead outside it either.
      if (!inside(realpathSync(root), realpathSync(target))) throw new HubError(404, 'not_found', 'Not found');
      const type = MIME[extname(target).toLowerCase()] ?? 'application/octet-stream';
      if (extname(target).toLowerCase() === '.html' && target === index) return serveIndex(res, index);
      return send(res, 200, req.method === 'HEAD' ? undefined : readFileSync(target), { 'Content-Type': type, 'Cache-Control': 'no-cache' });
    }
    // Client-side routes (no extension) get the app; missing assets are 404.
    if (!extname(pathname)) return serveIndex(res, index);
    throw new HubError(404, 'not_found', 'Not found');
  }

  const server = createServer(async (req, res) => {
    try {
      // DNS rebinding: only our own host:port is served.
      if (!hosts().includes(String(req.headers.host ?? '').toLowerCase())) throw new HubError(403, 'bad_host', 'Requests must use the hub address (127.0.0.1 or localhost with its port)');
      const url = new URL(req.url, `http://${HUB_HOST}:${port}`);
      if (url.pathname === '/api' || url.pathname.startsWith('/api/')) await handleApi(req, res, url);
      else if (url.pathname === DOCS_PREFIX || url.pathname.startsWith(`${DOCS_PREFIX}/`)) handleDocs(req, res, url, send);
      else handleStatic(req, res, url);
    } catch (error) {
      if (!res.headersSent) sendError(res, error);
      else res.destroy();
    }
  });
  server.requestTimeout = 120000;

  async function listen(requested = DEFAULT_PORT, { attempts = PORT_ATTEMPTS, onBusy = () => {} } = {}) {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const candidate = requested === 0 ? 0 : requested + attempt;
      try {
        await new Promise((resolvePromise, reject) => {
          const fail = (error) => { server.off('listening', ok); reject(error); };
          const ok = () => { server.off('error', fail); resolvePromise(); };
          server.once('error', fail);
          server.once('listening', ok);
          server.listen({ port: candidate, host: HUB_HOST, exclusive: true });
        });
        port = server.address().port;
        return { port, url: `http://${HUB_HOST}:${port}/` };
      } catch (error) {
        if (error.code !== 'EADDRINUSE' || requested === 0) throw error;
        onBusy(candidate);
      }
    }
    throw new Error(`Ports ${requested} to ${requested + attempts - 1} are all in use; pass --port <n>`);
  }

  async function close() {
    workspace.stopAll();
    maintenance.stop();
    jobs.stop();
    await new Promise((resolvePromise) => {
      server.close(() => resolvePromise());
      server.closeAllConnections?.();
    });
  }

  return { server, data, jobs, maintenance, life, token, workspace, listen, close, warm: () => data.warm(), address: () => server.address() };
}
