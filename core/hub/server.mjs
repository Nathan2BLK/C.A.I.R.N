import { errorInfo, logEvent, logsDir, logStatus, registerRoutes } from '../log/events.mjs';
import { summarizeJournal } from '../log/summary.mjs';
import { BUDGET_ADAPTERS, INSTALL_ADAPTERS } from '../../adapters/index.mjs';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyUpdate, checkUpdate } from '../install/update.mjs';
import { defaultRoots } from '../transcripts/replay.mjs';
import { ACTION_NAMES, maintenanceView, runAction } from './actions.mjs';
import { authorView } from './author.mjs';
import { HubData } from './data.mjs';
import { createDocsHandler, DEFAULT_DOCS_DIR, DOCS_PREFIX } from './docs.mjs';
import { runDoctorFixJob } from './doctor-fix-job.mjs';
import { JobManager } from './jobs.mjs';
import { MaintenanceScheduler } from './maintenance.mjs';
import { TaskScheduler } from '../schedule/scheduler.mjs';
import { createWorkspaceRoutes } from './workspace-routes.mjs';
import { coordinatorAnswered } from '../workspace/tools.mjs';
import { currentVersion } from '../version.mjs';
import { CHANGELOG_PATH, markSeen } from '../release/changelog.mjs';
import { readWhatsNew } from '../release/whats-new.mjs';
import { HUB_SCHEMA, HubError, redactHome, toHubError } from './util.mjs';
import { featureStates } from '../features.mjs';
import { guaranteesView } from '../guarantees/check.mjs';
import { GithubSignIn } from '../github/signin.mjs';
import { githubReposView, githubSignInView, githubView } from './github.mjs';
import { portabilityReport } from '../portability/report.mjs';
import { isInside } from '../security/real-path.mjs';
import { parseJson } from '../fs/json.mjs';
import { LAUNCH_COOKIE, LAUNCH_PARAM, LOCKED_PAGE, cookieValue, launchKey, launchPage, launchUrl, sameLaunchKey } from './launch.mjs';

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
/** A Workspace message may be 100,000 characters (a pasted log), up to 6 bytes each once written as JSON. */
export const MAX_WORKSPACE_BODY = 1024 * 1024;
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

// Strictly below `root` (the one containment check: security/real-path.mjs).
const inside = (root, path) => isInside(root, path);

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
<a href="/api/brain/brains">/api/brain/brains</a>, <a href="/api/brain/templates">/api/brain/templates</a>, <a href="/api/brain/timeline">/api/brain/timeline</a>, <a href="/api/brain/route?q=">/api/brain/route</a>, <a href="/api/brain/graph">/api/brain/graph</a>, <a href="/api/brain/adaptation?brain=">/api/brain/adaptation</a>,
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
 * Seams for tests: roots, ledgerPath, scenariosDir, uiDir, docsDir, changelogPath, runners (jobs), checkUpdate, applyUpdate, now, vault.
 */
/** True when `adapters` are exactly the shipped install adapters: the worker thread renders with those. */
export function usesShippedAdapters(adapters) {
  return adapters.map((adapter) => adapter.id).join(',') === INSTALL_ADAPTERS.map((adapter) => adapter.id).join(',');
}

export const SLOW_REQUEST_MS = 2000;
const routeLabel = (row) => `${typeof row.path === 'string' ? row.path : `re:${row.path.source}`}`.slice(0, 200);

export function createHub({
  home, vault = null, host = HUB_HOST, uiDir = DEFAULT_UI_DIR, docsDir = DEFAULT_DOCS_DIR, changelogPath = CHANGELOG_PATH, roots = defaultRoots(), ledgerPath, scenariosDir,
  adapters = [...INSTALL_ADAPTERS], budgetAdapters = [...BUDGET_ADAPTERS],
  runners, checkUpdate: update = checkUpdate, applyUpdate: applyGitUpdate = applyUpdate, now, token: givenToken, githubQuota,
  lifecycle = {}, maintenance: maintenanceOptions = {}, autostart, brainRepos, doctorFixRun, supportSeams, supportOpen, workspace: workspaceSeams = {}, schedules: scheduleOptions = {},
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
  let schedules = null;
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
    home, jobs, busy: () => Boolean(schedules?.current), ...maintenanceOptions,
    onUpdateApplied: () => {
      data.invalidate('installSnapshot', 'doctor', 'checks');
      if (life.supervised && life.requestExit) setTimeout(() => life.requestExit(75), 500).unref?.();
    },
  });
  // Workspace: agent sessions driven through the tools' CLIs (docs/workspace/DESIGN.md). Nothing starts until asked,
  // or until a scheduled task the person saved is due (core/schedule, docs/howto/schedule.md).
  const workspace = createWorkspaceRoutes({ home, ...workspaceSeams });
  schedules = new TaskScheduler({ home, manager: () => workspace.manager, busy: () => jobs.list().some((job) => job.status === 'running'), ...(now ? { now } : {}), ...scheduleOptions });
  const context = { home, data, jobs, schedules, workspace, adapters, checkUpdate: update, applyUpdate: applyGitUpdate, life, maintenance, autostart, brainRepos, doctorFixRun, supportSeams, supportOpen };
  const githubSignIn = new GithubSignIn(brainRepos?.gh);
  const handleDocs = createDocsHandler({ docsDir, mime: MIME, HubError });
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
  function readBody(req, max = MAX_BODY) {
    return new Promise((resolvePromise, reject) => {
      const tooLarge = () => {
        let drained = 0;
        req.removeAllListeners('data');
        req.on('data', (chunk) => {
          drained += chunk.length;
          if (drained > 1024 * 1024) req.destroy();
        });
        req.resume();
        reject(new HubError(413, 'body_too_large', `JSON body is limited to ${max} bytes`, {}, { close: true }));
      };
      const declared = Number(req.headers['content-length']);
      if (Number.isFinite(declared) && declared > max) {
        tooLarge();
        return;
      }
      const chunks = [];
      let size = 0;
      let refused = false;
      req.on('data', (chunk) => {
        if (refused) return;
        size += chunk.length;
        if (size > max) {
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
          const value = parseJson(text);
          if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not an object');
          resolvePromise(value);
        } catch {
          reject(new HubError(400, 'invalid_json', 'The body must be a JSON object'));
        }
      });
      req.on('error', reject);
    });
  }

  const read = (resource, action) => async ({ params, match, res }) => envelope(res, resource, await action(params, match));
  const days = (params, fallback, max, min = 1) => intParam(params.get('days'), 'days', { min, max, fallback });
  const limit = (params, fallback) => intParam(params.get('limit'), 'limit', { min: 1, max: 50, fallback });
  // Cairn starts gh's sign-in with its own fixed command: the request says only start or cancel.
  const signInVerb = (verb) => async ({ req, res }) => {
    if (Object.keys(await readBody(req) ?? {}).length) throw new HubError(400, 'bad_request', 'The GitHub sign-in takes no argument.');
    return envelope(res, 'github/signin', githubSignInView(githubSignIn, verb));
  };
  const workspaceRoute = ({ path, method, params, req, res }) => workspace.handle({ path, method, params, req, res, readBody: (from) => readBody(from, MAX_WORKSPACE_BODY), envelope });

  // Every API route and who may call it. A request that matches no row is 404 (405 when only the method
  // differs); the guard decision lives here, so a route cannot ship without one (test/hub-guard.test.mjs).
  //   auth 'open': a read the UI makes without the token (still same-origin only, see guardRequest);
  //   auth 'token': needs X-Cairn-Token. Every write is 'token'; so are reads that return what people wrote:
  //   session traces and messages, note text and search excerpts (workspace below too).
  const routes = [
    { method: 'GET', path: '/api/overview', auth: 'open', handle: read('overview', async () => {
      const overview = await data.overview();
      return { ...overview, data: { ...overview.data, coordinatorAnswered: coordinatorAnswered(workspace.manager.list()) } };
    }) },
    { method: 'GET', path: '/api/brief', auth: 'open', handle: read('brief', () => data.brief()) },
    { method: 'GET', path: '/api/usage', auth: 'open', handle: read('usage', (params) => data.usage(days(params, 7, 90, 7))) },
    { method: 'GET', path: '/api/usage/session-titles', auth: 'token', handle: read('usage/session-titles', (params) => data.usageSessionTitles(days(params, 7, 90, 7))) },
    { method: 'GET', path: '/api/usage/savings', auth: 'open', handle: read('usage/savings', (params) => data.usageSavings(days(params, 30, 365))) },
    { method: 'GET', path: '/api/quality', auth: 'open', handle: read('quality', () => data.quality()) },
    { method: 'GET', path: '/api/audit', auth: 'open', handle: read('audit', () => data.audit()) },
    { method: 'GET', path: '/api/proposals', auth: 'open', handle: read('proposals', () => data.proposals()) },
    { method: 'GET', path: /^\/api\/proposals\/(.+)$/, auth: 'open', handle: read('proposal', (params, match) => data.proposal(decodePathPart(match[1]))) },
    { method: 'GET', path: '/api/install', auth: 'open', handle: read('install', () => data.install()) },
    // A pack's part as written (an agent's contract, a skill's text): content, so it needs the token.
    { method: 'GET', path: '/api/packs/item', auth: 'token', handle: read('packs/item', (params) => data.packItem({ pack: params.get('pack') ?? '', kind: params.get('kind') ?? '', name: params.get('name') ?? '' })) },
    // What the team keeps in each AI tool, from the saved checks. It names folders of this computer, so it needs
    // the token. No route starts a check: it runs the real tools, so the person types it (cairn portability check).
    { method: 'GET', path: '/api/portability', auth: 'token', handle: read('portability', () => ({ notes: [], data: portabilityReport({ home }) })) },
    { method: 'GET', path: '/api/agents', auth: 'open', handle: read('agents', () => data.agents()) },
    { method: 'GET', path: '/api/author', auth: 'open', handle: read('author', () => authorView(home)) },
    // The feature switches (core/features.mjs): what this version shows, what waits for a later one.
    { method: 'GET', path: '/api/guarantees', auth: 'token', handle: read('guarantees', () => guaranteesView({ home, vault })) },
    { method: 'GET', path: '/api/features', auth: 'open', handle: read('features', () => ({ notes: [], data: { features: featureStates({ home }) } })) },
    { method: 'GET', path: '/api/agents/work', auth: 'open', handle: read('agents/work', (params) => data.work(days(params, 30, 90), toolParam(params.get('tool'), { all: true }))) },
    { method: 'GET', path: '/api/agents/work/session', auth: 'token', handle: read('agents/work/session', (params) => data.workSession(toolParam(params.get('tool')), params.get('id') ?? '')) },
    { method: 'GET', path: '/api/agents/work/messages', auth: 'token', handle: read('agents/work/messages', (params) => data.workMessages(toolParam(params.get('tool')), params.get('id') ?? '')) },
    // The GitHub account the GitHub CLI is signed in to (read by `gh api user`; no token passes through Cairn).
    { method: 'GET', path: '/api/github', auth: 'token', handle: read('github', () => githubView({ seams: brainRepos?.gh })) },
    { method: 'GET', path: '/api/github/repos', auth: 'token', handle: read('github/repos', () => githubReposView({ seams: brainRepos?.gh })) },
    { method: 'GET', path: '/api/github/signin', auth: 'token', handle: read('github/signin', () => githubSignInView(githubSignIn)) },
    { method: 'POST', path: '/api/github/signin', auth: 'token', handle: signInVerb('start') },
    { method: 'POST', path: '/api/github/signin/cancel', auth: 'token', handle: signInVerb('cancel') },
    { method: 'GET', path: '/api/brain/context', auth: 'open', handle: read('brain/context', () => data.brainContext()) },
    { method: 'GET', path: '/api/brain/search', auth: 'token', handle: read('brain/search', (params) => data.brainSearch({ q: params.get('q') ?? '', type: params.get('type') ?? '', limit: limit(params, 10), brain: params.get('brain') ?? '' })) },
    { method: 'GET', path: '/api/brain/search/all', auth: 'token', handle: read('brain/search/all', (params) => data.brainSearchAll({ q: params.get('q') ?? '', type: params.get('type') ?? '', limit: limit(params, 20) })) },
    { method: 'GET', path: '/api/brain/note', auth: 'token', handle: read('brain/note', (params) => data.brainNote({ path: params.get('path') ?? '', mode: params.get('mode') ?? 'summary', section: params.get('section') ?? '', brain: params.get('brain') ?? '' })) },
    { method: 'GET', path: '/api/brain/health', auth: 'open', handle: read('brain/health', () => data.brainHealth()) },
    { method: 'GET', path: '/api/brain/tend', auth: 'token', handle: read('brain/tend', () => data.brainTend()) },
    { method: 'GET', path: '/api/brain/brains', auth: 'open', handle: read('brain/brains', () => data.brains()) },
    { method: 'GET', path: '/api/brain/templates', auth: 'open', handle: read('brain/templates', () => data.brainTemplates()) },
    { method: 'GET', path: '/api/brain/timeline', auth: 'open', handle: read('brain/timeline', () => data.brainTimeline()) },
    { method: 'GET', path: '/api/brain/route', auth: 'open', handle: read('brain/route', (params) => data.brainRoute(params.get('q') ?? '')) },
    { method: 'GET', path: '/api/brain/adaptation', auth: 'open', handle: read('brain/adaptation', (params) => { return data.brainAdaptation({ brain: params.get('brain') ?? '' }); }) },
    { method: 'GET', path: '/api/brain/graph', auth: 'open', handle: read('brain/graph', (params) => { return data.brainGraph({ brain: params.get('brain') ?? '' }); }) },
    { method: 'GET', path: '/api/health', auth: 'open', handle: read('health', () => ({ notes: [], data: { version: life.version, installedVersion: currentVersion(), bootId: life.bootId, startedAt: life.startedAt, pid: process.pid, supervised: life.supervised } })) },
    { method: 'GET', path: '/api/maintenance', auth: 'open', handle: read('maintenance', () => maintenanceView(context)) },
    // Scheduled tasks hold what the person wrote and what the runs answered: the read needs the token.
    { method: 'GET', path: '/api/schedules', auth: 'token', handle: read('schedules', () => { const { notes, ...view } = schedules.view(); return { notes, data: view }; }) },
    // Words the person typed to their tools, waiting for a yes: the read needs the token.
    { method: 'GET', path: '/api/learning', auth: 'token', handle: read('learning', () => data.learning()) },
    // The diagnostic journal: on or off, size, and the problems it recorded (codes and counts only).
    { method: 'GET', path: '/api/diagnostics', auth: 'open', handle: read('diagnostics', () => ({ notes: [], data: { path: logsDir(home), ...logStatus(home), summary: summarizeJournal(home) } })) },
    { method: 'GET', path: '/api/jobs', auth: 'open', handle: read('jobs', () => ({ notes: [], data: { jobs: jobs.list() } })) },
    { method: 'GET', path: /^\/api\/jobs\/(.+)$/, auth: 'open', handle: read('job', (params, match) => ({ notes: [], data: jobs.get(match[1]) })) },
    // What's new: the release notes of the running Cairn (CHANGELOG.md), read locally. Opening the page marks
    // them read, the same state as `cairn changelog --mark-seen` (the brief stops mentioning them).
    { method: 'GET', path: '/api/changelog', auth: 'open', handle: read('changelog', () => ({ notes: [], data: readWhatsNew({ path: changelogPath, home, docsDir: join(docsDir, 'index.html') }) })) },
    { method: 'POST', path: '/api/changelog/seen', auth: 'token', handle: async ({ req, res }) => {
      await readBody(req);
      const marked = markSeen({ home });
      return envelope(res, 'changelog/seen', { notes: [], data: { lastSeen: marked.version, previous: marked.previous, changed: !marked.unchanged } });
    } },
    { method: 'GET', path: '/api/settings', auth: 'open', handle: ({ res }) => { const { settings, notes } = data.settings(); return envelope(res, 'settings', { data: settings, notes }); } },
    { method: 'PUT', path: '/api/settings', auth: 'token', handle: async ({ req, res }) => envelope(res, 'settings', data.saveSettings(await readBody(req))) },
    { method: 'POST', path: /^\/api\/actions\/(.+)$/, when: (match) => ACTION_NAMES.includes(match[1]), auth: 'token',
      handle: async ({ match, req, res }) => { const result = await runAction(match[1], await readBody(req), context); return envelope(res, `actions/${match[1]}`, result, result.status); } },
    // Workspace sessions hold code, prompts and answers: reads need the token too.
    { method: 'GET', path: /^\/api\/workspace(\/.*)?$/, auth: 'token', handle: workspaceRoute },
    { method: 'POST', path: /^\/api\/workspace(\/.*)?$/, auth: 'token', handle: workspaceRoute },
  ];

  const matchRoute = (row, path) => {
    if (typeof row.path === 'string') return row.path === path ? [path] : null;
    const match = row.path.exec(path);
    return match && (!row.when || row.when(match)) ? match : null;
  };

  const sameToken = (value) => {
    const given = Buffer.from(String(value ?? ''));
    const expected = Buffer.from(token);
    return given.length === expected.length && timingSafeEqual(given, expected);
  };

  /**
   * The one request policy, for every request (static files, docs and the API):
   *   - a browser request from another site is refused (Sec-Fetch-Site present and not same-origin/none),
   *     GETs included; only a top-level navigation may open a page (never the API);
   *   - an API request with an Origin must come from the hub itself;
   *   - auth 'token' needs X-Cairn-Token; a body (POST, PUT) must be JSON.
   */
  function guardRequest(req, { api = false, auth = 'open' } = {}) {
    const site = req.headers['sec-fetch-site'];
    if (site && !['same-origin', 'none'].includes(site)) {
      const navigation = !api && req.headers['sec-fetch-mode'] === 'navigate' && (req.method === 'GET' || req.method === 'HEAD');
      if (!navigation) throw new HubError(403, 'bad_origin', 'Cross-site requests are refused');
    }
    if (!api) return;
    if (req.headers.origin !== undefined && !origins().includes(req.headers.origin)) throw new HubError(403, 'bad_origin', 'Cross-origin requests are refused');
    if (auth === 'token' && !sameToken(req.headers['x-cairn-token'])) throw new HubError(403, 'bad_token', 'Missing or wrong X-Cairn-Token');
    if (req.method === 'POST' || req.method === 'PUT') {
      const type = String(req.headers['content-type'] ?? '');
      if (req.headers['content-length'] !== '0' && type && !/^application\/json\b/i.test(type)) throw new HubError(415, 'unsupported_media_type', 'Send application/json');
    }
  }

  async function handleApi(req, res, url) {
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const method = req.method;
    let pathMatched = false;
    for (const row of routes) {
      const match = matchRoute(row, path);
      if (!match) continue;
      pathMatched = true;
      if (row.method !== method) continue;
      res.cairnRoute = row.when && ACTION_NAMES.includes(match[1]) ? `/api/actions/${match[1]}` : routeLabel(row);
      guardRequest(req, { api: true, auth: row.auth });
      return row.handle({ path, method, params: url.searchParams, match, req, res });
    }
    // Unknown routes and methods get the same-origin check too, before saying what exists.
    guardRequest(req, { api: true });
    if (pathMatched) throw new HubError(405, 'method_not_allowed', `${method} is not allowed on ${path}`);
    if (path.startsWith('/api/actions/')) throw new HubError(404, 'unknown_action', `Unknown action: ${path.slice('/api/actions/'.length)}`);
    throw new HubError(404, 'not_found', `No API resource at ${path}`);
  }

  // The screens get the token only when Cairn itself sent the client (core/hub/launch.mjs): the launch key
  // in the address once (then a cookie), or the cookie of an earlier launch. Anyone else gets LOCKED_PAGE.
  function serveIndex(req, res, url, file) {
    const given = url.searchParams.get(LAUNCH_PARAM);
    if (given !== null) {
      if (!sameLaunchKey(given, token)) throw new HubError(403, 'bad_launch', 'This launch address is not valid any more: open Cairn again from its app, or run cairn hub.');
      const clean = new URL(url);
      clean.searchParams.delete(LAUNCH_PARAM);
      // A page that moves on by itself, not a redirect: WebKitGTK 2.52 (Ubuntu 24.04) drops a Strict
      // cookie that comes with a redirect when the window was on the app's own start page, and the app
      // then showed LOCKED_PAGE. The next step starts from this page, so the cookie is stored and sent.
      return send(res, 200, req.method === 'HEAD' ? undefined : launchPage(`${clean.pathname}${clean.search}`), {
        'Content-Type': MIME['.html'],
        'Set-Cookie': `${LAUNCH_COOKIE}=${launchKey(token)}; Path=/; HttpOnly; SameSite=Strict`,
        'Cache-Control': 'no-store',
      });
    }
    const allowed = sameLaunchKey(cookieValue(req.headers.cookie, LAUNCH_COOKIE), token);
    const html = !allowed ? LOCKED_PAGE : file ? readFileSync(file, 'utf8') : FALLBACK_PAGE;
    send(res, 200, req.method === 'HEAD' ? undefined : (allowed ? injectToken(html, token) : html), { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' });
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
    if (pathname === '/' || pathname === '/index.html') return serveIndex(req, res, url, index);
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
      if (extname(target).toLowerCase() === '.html' && target === index) return serveIndex(req, res, url, index);
      return send(res, 200, req.method === 'HEAD' ? undefined : readFileSync(target), { 'Content-Type': type, 'Cache-Control': 'no-cache' });
    }
    // Client-side routes (no extension) get the app; missing assets are 404.
    if (!extname(pathname)) return serveIndex(req, res, url, index);
    throw new HubError(404, 'not_found', 'Not found');
  }

  // The diagnostic journal: errors (5xx), slow answers, and in detailed mode every API request; by route,
  // never by address (an address can hold a note name or a search).
  const journal = (req, res, started, url) => {
    res.once('finish', () => {
      const ms = performance.now() - started;
      const status = res.statusCode;
      const api = url && (url.pathname === '/api' || url.pathname.startsWith('/api/'));
      const route = res.cairnRoute ?? (api ? 'unmatched' : url?.pathname.startsWith(DOCS_PREFIX) ? 'docs' : 'static');
      const method = req.method;
      if (status >= 500) logEvent('hub.request', { method, route, status, ms, ...errorInfo(res.cairnError) }, { home, level: 'error' });
      else if (api && ms > SLOW_REQUEST_MS && !url.searchParams.has('wait')) logEvent('hub.request.slow', { method, route, status, ms }, { home, level: 'warn' });
      // A refused change (a 4xx on POST, PUT, DELETE) is worth a line; reads that miss are routine.
      else if (api) logEvent('hub.request', { method, route, status, ms }, { home, level: status >= 400 && method !== 'GET' && method !== 'HEAD' && status !== 401 && status !== 403 ? 'info' : 'debug' });
    });
  };

  const server = createServer(async (req, res) => {
    let url = null;
    journal(req, res, performance.now(), { get pathname() { return url?.pathname ?? ''; }, get searchParams() { return url?.searchParams ?? new URLSearchParams(); } });
    try {
      // DNS rebinding: only our own host:port is served.
      if (!hosts().includes(String(req.headers.host ?? '').toLowerCase())) throw new HubError(403, 'bad_host', 'Requests must use the hub address (127.0.0.1 or localhost with its port)');
      url = new URL(req.url, `http://${HUB_HOST}:${port}`);
      const api = url.pathname === '/api' || url.pathname.startsWith('/api/');
      if (!api) guardRequest(req);
      if (url.pathname === '/api' || url.pathname.startsWith('/api/')) await handleApi(req, res, url);
      else if (url.pathname === DOCS_PREFIX || url.pathname.startsWith(`${DOCS_PREFIX}/`)) handleDocs(req, res, url, send);
      else handleStatic(req, res, url);
    } catch (error) {
      res.cairnError = error;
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
    schedules.stop();
    workspace.stopAll();
    githubSignIn.stop();
    maintenance.stop();
    jobs.stop();
    await new Promise((resolvePromise) => {
      server.close(() => resolvePromise());
      server.closeAllConnections?.();
    });
  }

  registerRoutes([...routes.map(routeLabel), ...ACTION_NAMES.map((name) => `/api/actions/${name}`)]);
  const routeTable = routes.map(({ method, path, auth }) => ({ method, path: typeof path === 'string' ? path : path.source, auth }));
  return { server, data, jobs, maintenance, schedules, life, token, workspace, routes: routeTable, listen, close, warm: () => data.warm(), address: () => server.address(),
    /** The address that opens the screens with access (the launch key once, then a cookie). */
    launchUrl: () => launchUrl(`http://${HUB_HOST}:${port}/`, token) };
}
