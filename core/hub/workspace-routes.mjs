// Hub API for the Workspace (agent sessions driven through each tool's CLI). Every route, reads included,
// needs the hub token: sessions hold code, prompts and answers. The server's route table applies that
// guard (core/hub/server.mjs, guardRequest) before calling handle().
//   GET  /api/workspace                                  tools and sessions
//                                                        (a running one with its open questions, its step and its plan), and projects
//   POST /api/workspace/projects                         { folder, name, color }: add a folder as a project
//   POST /api/workspace/projects/<id>/<edit|remove>      { name, color } | forget the name and colour; never touches the folder
//   GET  /api/workspace/creations?project=&session=&kind=&limit=   what the sessions produced
//   GET  /api/workspace/creations/<id>                   one creation, to show: text with secrets masked, or a picture
//   POST /api/workspace/creations/<id>/open              { open: file | folder } in the system's own app
//   GET  /api/workspace/folders?path=                    the folders inside a folder (names only), for the folder picker
//   GET  /api/workspace/copies                           every separate copy on this computer and what it holds
//   POST /api/workspace/copies                           { tidy: true }: remove the copies that hold nothing to lose and have no session left
//   GET  /api/workspace/sessions/<id>                    one session, folded (summary + state)
//   GET  /api/workspace/sessions/<id>/events?after=&wait= events after a sequence number (long poll, wait <= 25000 ms)
//   GET  /api/workspace/sessions/<id>/proof?turn=        what a finished turn claims, set against what the session shows
//   GET  /api/workspace/signin                           is each tool signed in (asked only when a screen needs it)
//   GET  /api/workspace/signin/<tool>                    one tool, and how its sign-in goes
//   POST /api/workspace/signin/<tool>/<verb>             check | start { useCode, again } | cancel: the tool's own sign-in
//   POST /api/workspace/sessions                         { preview, tool, cwd, text, agent, level, model, options, maxBudgetUsd, place, copy }
//                                                        no cwd: a chat, in an empty folder Cairn makes for it
//                                                        place "copy": on a separate copy of cwd (a git worktree); copy: <id> reuses one
//   GET  /api/workspace/sessions/<id>/copy               what the session's separate copy holds (files not brought back yet)
//   GET  /api/workspace/sessions/<id>/review?path=       the waiting files with their sizes, or one file's change as lines (secrets masked)
//   POST /api/workspace/sessions/<id>/copy               { action: "bring", paths, seen, confirm } applies the copy's work, or the files in
//                                                          paths, to the folder, all or nothing (409 copy_moved when it is no longer what was seen)
//                                                          (409 copy_needs_look until confirm when files there steer a tool)
//                                                        | { action: "remove", discard }: refused (409 copy_has_work) while work was
//                                                          not brought back, unless discard is true
//                                                        forget { discard } follows the same rule for the session's copy
//   POST /api/workspace/landings/<id>/<undo|redo>        take what was brought from a copy out of the folder again, or put it back (all or nothing)
//   POST /api/workspace/sessions/<id>/<verb>             prompt { text } | answer { request, option } | interrupt | stop | continue { text } | forget
//                                                        | settings { level, option: { id, value } }: change approvals or one of the
//                                                          tool's own options (model, effort, speed, mode) mid-session
//                                                        | switch { tool, text, agent }: carry the conversation on in another tool
//                                                        | switch { fresh: true, text, option }: again in the same tool, with an empty context
//                                                          pass: 'requests' with either: told the person's requests, not the answers
import { workspaceTools, PERMISSION_LEVELS } from '../workspace/tools.mjs';
import { FULL_TRUST_MINUTES } from '../workspace/autonomy.mjs';
import { normalizeRules, rulesProblem } from '../../hub/ui/lib/autonomy-rules.mjs';
import { writeSettings } from './settings.mjs';
import { WorkspaceError, WorkspaceManager } from '../workspace/manager.mjs';
import { workPlaces } from '../workspace/copies.mjs';
import { openPath, OPEN_WAYS } from '../support/open.mjs';
import { compareRoutes } from './compare-routes.mjs';
import { MAX_COPY_FILES } from '../workspace/copies.mjs';
import { LANDING_ID } from '../workspace/landings.mjs';
import { CREATION_ID, CREATION_KINDS } from '../workspace/creations.mjs';
import { PROJECT_ID } from '../workspace/projects.mjs';
import { SignInError, SignInService } from '../workspace/signin.mjs';
import { HubError } from './util.mjs';

const VERBS = new Set(['prompt', 'answer', 'interrupt', 'stop', 'continue', 'forget', 'sleep', 'settings', 'switch']);
const ID = /^ws-[a-z0-9-]{4,40}$/;

const asHub = (error) => (error instanceof WorkspaceError || error instanceof SignInError ? new HubError(error.status, error.code, error.message) : error);

/** home: the Cairn home (~/.cairn); userHome: the person's home folder (where ~/.claude and ~/.kiro live). */
export function createWorkspaceRoutes({ home, userHome, env = process.env, manager: given, toolsSeam, openSeam = openPath, signin: givenSignin } = {}) {
  let manager = given ?? null;
  const ensure = () => (manager ??= new WorkspaceManager({ cairnHome: home, ...(userHome ? { userHome } : {}), env }));
  const tools = toolsSeam ?? (() => workspaceTools({ versionWaitMs: 300, cairnHome: home, ...(userHome ? { home: userHome } : {}), env }));

  const only = (method, wanted, path) => { if (method !== wanted) throw new HubError(405, 'method_not_allowed', `${method} is not allowed on ${path}`); };

  /** Projects and creations. Returns false when the path is neither. */
  async function organise({ path, method, params, req, readBody, envelope, res }) {
    const m = ensure();
    if (path === '/api/workspace/projects') {
      only(method, 'POST', path);
      const body = await readBody(req);
      envelope(res, 'workspace/projects', { data: { project: m.addProject({ folder: body.folder, name: body.name, color: body.color }) } }, 201);
      return true;
    }
    const project = /^\/api\/workspace\/projects\/([^/]+)\/(edit|remove)$/.exec(path);
    if (project) {
      only(method, 'POST', path);
      const body = await readBody(req);
      envelope(res, `workspace/projects/${project[2]}`, { data: project[2] === 'edit' ? { project: m.editProject(project[1], { name: body.name, color: body.color }) } : m.removeProject(project[1]) });
      return true;
    }
    if (path === '/api/workspace/creations') {
      only(method, 'GET', path);
      const query = { project: params.get('project'), session: params.get('session'), kind: params.get('kind') };
      if (query.project && query.project !== 'none' && !PROJECT_ID.test(query.project)) throw new HubError(400, 'invalid_query', 'project must be a project id, or none');
      if (query.session && !ID.test(query.session)) throw new HubError(400, 'invalid_query', 'session must be a session id');
      if (query.kind && !CREATION_KINDS.includes(query.kind)) throw new HubError(400, 'invalid_query', `kind must be one of ${CREATION_KINDS.join(', ')}`);
      const limit = params.has('limit') ? Number(params.get('limit')) : undefined;
      if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) throw new HubError(400, 'invalid_query', 'limit must be a whole number from 1');
      envelope(res, 'workspace/creations', { data: await m.creations.list({ ...query, limit }) });
      return true;
    }
    const creation = /^\/api\/workspace\/creations\/([^/]+)(\/open)?$/.exec(path);
    if (!creation) return false;
    const gone = () => new HubError(404, 'unknown_creation', 'That creation is no longer listed: its session was deleted.');
    if (!CREATION_ID.test(creation[1])) throw gone();
    if (!creation[2]) {
      only(method, 'GET', path);
      const data = await m.creations.read(creation[1]);
      if (!data) throw gone();
      envelope(res, 'workspace/creation', { data });
      return true;
    }
    only(method, 'POST', path);
    const { open } = await readBody(req);
    if (!OPEN_WAYS.includes(open)) throw new HubError(400, 'bad_open', `open must be ${OPEN_WAYS.join(' or ')}`);
    const file = await m.creations.file(creation[1]);
    if (!file) throw gone();
    if (!file.path) throw new HubError(409, 'missing', `${file.creation.name} is no longer in its folder.`);
    try { openSeam(file.path, open, { env }); } catch (error) { throw new HubError(409, error.code ?? 'not_opened', error.message); }
    envelope(res, 'workspace/creations/open', { data: { opened: open, name: file.creation.name } });
    return true;
  }
  let signin = givenSignin ?? null;
  const signins = () => (signin ??= new SignInService({ cairnHome: home, ...(userHome ? { userHome } : {}), env, sessions: () => ensure().list() }));

  async function handle({ path, method, params, req, readBody, envelope, res }) {
    if (!(path === '/api/workspace' || path.startsWith('/api/workspace/'))) return false;
    try {
      if (path === '/api/workspace') {
        if (method !== 'GET') throw new HubError(405, 'method_not_allowed', `${method} is not allowed on ${path}`);
        // The sessions are read last: finding the tools can take seconds, and an older list would show a wrong state.
        const toolRows = await tools();
        const sessions = ensure().list();
        envelope(res, 'workspace', { data: { tools: toolRows, sessions, projects: ensure().listProjects(sessions), levels: PERMISSION_LEVELS, places: workPlaces({ platform: process.platform }), limits: { live: ensure().maxLive } }, notes: [] });
        return true;
      }
      if (await organise({ path, method, params, req, readBody, envelope, res })) return true;
      const sign = /^\/api\/workspace\/signin(?:\/([a-z-]{1,40})(?:\/(check|start|cancel))?)?$/.exec(path);
      if (sign) {
        const [, tool, step] = sign;
        if (method !== (step ? 'POST' : 'GET')) throw new HubError(405, 'method_not_allowed', `${method} is not allowed on ${path}`);
        const body = step ? await readBody(req) : null;
        const data = !tool ? { tools: await signins().list() }
          : { tool: !step ? await signins().status(tool) : step === 'check' ? await signins().check(tool, { press: true })
            : step === 'start' ? await signins().start(tool, { useCode: body.useCode === true, again: body.again === true }) : signins().cancel(tool) };
        envelope(res, 'workspace/signin', { data, notes: [] });
        return true;
      }
      if (path === '/api/workspace/folders') {
        if (method !== 'GET') throw new HubError(405, 'method_not_allowed', `${method} is not allowed on ${path}`);
        envelope(res, 'workspace/folders', { data: ensure().folders(params.get('path')) });
        return true;
      }
      if (path === '/api/workspace/machine') {
        if (method !== 'GET') throw new HubError(405, 'method_not_allowed', `${method} is not allowed on ${path}`);
        envelope(res, 'workspace/machine', { data: await ensure().machine() });
        return true;
      }
      if (path === '/api/workspace/rules') {
        if (method === 'POST') {
          const body = await readBody(req);
          const problem = rulesProblem(body.rules ?? null);
          if (problem) throw new HubError(400, 'invalid_rules', problem);
          writeSettings(home, { autonomy: normalizeRules(body.rules) });
          ensure().rulesChanged();
        } else if (method !== 'GET') throw new HubError(405, 'method_not_allowed', `${method} is not allowed on ${path}`);
        envelope(res, 'workspace/rules', { data: { rules: ensure().rules(), minutes: FULL_TRUST_MINUTES } });
        return true;
      }
      if (path === '/api/workspace/copies') {
        if (method === 'GET') { envelope(res, 'workspace/copies', { data: { copies: ensure().copies() } }); return true; }
        if (method !== 'POST') throw new HubError(405, 'method_not_allowed', `${method} is not allowed on ${path}`);
        const body = await readBody(req);
        if (body.tidy !== true) throw new HubError(400, 'invalid_body', 'Send { "tidy": true }.');
        envelope(res, 'workspace/copies', { data: ensure().tidyCopies() });
        return true;
      }
      const landing = /^\/api\/workspace\/landings\/([^/]+)\/(undo|redo)$/.exec(path);
      if (landing) {
        if (method !== 'POST') throw new HubError(405, 'method_not_allowed', `${method} is not allowed on ${path}`);
        if (!LANDING_ID.test(landing[1])) throw new HubError(404, 'unknown_landing', 'No such change.');
        await readBody(req);
        envelope(res, `workspace/landing-${landing[2]}`, { data: { landing: landing[2] === 'undo' ? ensure().undoLanding(landing[1]) : ensure().putBackLanding(landing[1]) } });
        return true;
      }
      if (path.startsWith('/api/workspace/comparisons') && await compareRoutes({ path, method, params, req, readBody, envelope, res, manager: ensure() })) return true;
      if (path === '/api/workspace/sessions') {
        if (method !== 'POST') throw new HubError(405, 'method_not_allowed', `${method} is not allowed on ${path}`);
        const body = await readBody(req);
        if (Array.isArray(body.tools)) {
          const many = { tools: body.tools, cwd: body.cwd ?? null, text: body.text ?? null, level: body.level || 'plan', agents: body.agents && typeof body.agents === 'object' ? body.agents : {} };
          if (body.preview) {
            const plans = ensure().planMany(many);
            envelope(res, 'workspace/sessions', { data: { preview: true, compare: true, cwd: plans[0].folder, chat: plans[0].chat, level: many.level, runs: plans.map((p) => ({ tool: p.tool.id, name: p.tool.name, command: p.command, agent: p.options.agent, warnings: p.warnings, launcher: p.launch.via })) } });
            return true;
          }
          envelope(res, 'workspace/sessions', { data: { preview: false, compare: true, ...ensure().startMany(many) } }, 201);
          return true;
        }
        const input = { tool: body.tool, cwd: body.cwd ?? null, text: body.text ?? null, agent: body.agent || null, level: body.level || 'ask', model: body.model || null, maxBudgetUsd: body.maxBudgetUsd ?? null, options: body.options ?? null, place: body.place || 'folder', copy: body.copy ?? null, confirm: body.confirm === true };
        if (body.preview) {
          const plan = ensure().plan(input);
          envelope(res, 'workspace/sessions', { data: { preview: true, tool: plan.tool.id, name: plan.tool.name, cwd: plan.folder, chat: plan.chat, command: plan.command, level: input.level, agent: input.agent, model: input.model, warnings: plan.warnings, launcher: plan.launch.via, place: plan.place, source: plan.source } });
          return true;
        }
        envelope(res, 'workspace/sessions', { data: { preview: false, session: ensure().start(input) } }, 201);
        return true;
      }
      const match = /^\/api\/workspace\/sessions\/([^/]+)(?:\/([a-z]+))?$/.exec(path);
      if (!match || !ID.test(match[1])) throw new HubError(404, 'not_found', `No API resource at ${path}`);
      const [, id, verb] = match;
      if (!verb) {
        if (method !== 'GET') throw new HubError(405, 'method_not_allowed', `${method} is not allowed on ${path}`);
        envelope(res, 'workspace/session', { data: ensure().get(id) });
        return true;
      }
      if (verb === 'events') {
        if (method !== 'GET') throw new HubError(405, 'method_not_allowed', `${method} is not allowed on ${path}`);
        const after = Number(params.get('after') ?? 0);
        const wait = Math.min(Math.max(Number(params.get('wait') ?? 0) || 0, 0), 25_000);
        if (!Number.isInteger(after) || after < 0) throw new HubError(400, 'invalid_query', 'after must be a whole number');
        envelope(res, 'workspace/events', { data: await ensure().waitEvents(id, after, wait) });
        return true;
      }
      if (verb === 'proof') {
        if (method !== 'GET') throw new HubError(405, 'method_not_allowed', `${method} is not allowed on ${path}`);
        const turn = params.get('turn');
        if (turn !== null && !/^\d{1,6}$/.test(turn)) throw new HubError(400, 'invalid_query', 'turn must be a whole number');
        envelope(res, 'workspace/proof', { data: ensure().proof(id, { turn: turn === null ? null : Number(turn) }) });
        return true;
      }
      if (verb === 'review') {
        if (method !== 'GET') throw new HubError(405, 'method_not_allowed', `${method} is not allowed on ${path}`);
        envelope(res, 'workspace/review', { data: ensure().copyReview(id, { path: params.get('path') }) });
        return true;
      }
      if (verb === 'copy') {
        if (method === 'GET') { envelope(res, 'workspace/copy', { data: ensure().copy(id) }); return true; }
        if (method !== 'POST') throw new HubError(405, 'method_not_allowed', `${method} is not allowed on ${path}`);
        const body = await readBody(req);
        if (body.action === 'bring') {
          const { paths = null, seen = null } = body;
          if (paths !== null && (!Array.isArray(paths) || !paths.length || paths.length > MAX_COPY_FILES || paths.some((p) => typeof p !== 'string' || !p))) throw new HubError(400, 'invalid_paths', 'paths must be a list of files from the review.');
          if (seen !== null && !/^[0-9a-f]{40,64}$/.test(seen)) throw new HubError(400, 'invalid_seen', 'seen must be the tree of a review.');
          envelope(res, 'workspace/copy', { data: ensure().bringBack(id, { paths, seen, confirm: body.confirm === true }) });
        }
        else if (body.action === 'remove') envelope(res, 'workspace/copy', { data: ensure().removeCopy(id, { discard: body.discard === true }) });
        else throw new HubError(400, 'invalid_action', 'action must be "bring" or "remove".');
        return true;
      }
      if (!VERBS.has(verb)) throw new HubError(404, 'not_found', `No API resource at ${path}`);
      if (method !== 'POST') throw new HubError(405, 'method_not_allowed', `${method} is not allowed on ${path}`);
      const body = await readBody(req);
      const m = ensure();
      const data = verb === 'prompt' ? await m.prompt(id, body.text)
        : verb === 'answer' ? m.answer(id, body.request, body.option)
          : verb === 'interrupt' ? m.interrupt(id)
            : verb === 'sleep' ? m.sleep(id)
            : verb === 'stop' ? m.stop(id)
              : verb === 'continue' ? m.continue(id, { text: body.text })
                : verb === 'settings' ? m.configure(id, { level: body.level ?? null, model: body.model ?? null, option: body.option ?? null, confirm: body.confirm === true })
                  : verb === 'switch' && body.preview === true ? m.switchTool(id, { tool: body.tool, preview: true, fresh: body.fresh === true, option: body.option ?? null, pass: body.pass ?? 'all', ...(body.agent === undefined ? {} : { agent: body.agent || null }) })
                  : verb === 'switch' ? { session: m.switchTool(id, { tool: body.tool, text: body.text, fresh: body.fresh === true, option: body.option ?? null, pass: body.pass ?? 'all', ...(body.agent === undefined ? {} : { agent: body.agent || null }) }) }
                    : m.forget(id, { discard: body.discard === true });
      envelope(res, `workspace/${verb}`, { data });
      return true;
    } catch (error) {
      throw asHub(error);
    }
  }

  return { handle, stopAll: () => { signin?.stopAll(); return manager?.stopAll(); }, get manager() { return ensure(); } };
}
