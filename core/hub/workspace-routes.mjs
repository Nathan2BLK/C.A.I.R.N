// Hub API for the Workspace (agent sessions driven through each tool's CLI). Every route, reads included,
// needs the hub token: sessions hold code, prompts and answers. The server's route table applies that
// guard (core/hub/server.mjs, guardRequest) before calling handle().
//   GET  /api/workspace                                  tools and sessions
//   GET  /api/workspace/folders?path=                    the folders inside a folder (names only), for the folder picker
//   GET  /api/workspace/copies                           every separate copy on this computer and what it holds
//   POST /api/workspace/copies                           { tidy: true }: remove the copies that hold nothing to lose and have no session left
//   GET  /api/workspace/sessions/<id>                    one session, folded (summary + state)
//   GET  /api/workspace/sessions/<id>/events?after=&wait= events after a sequence number (long poll, wait <= 25000 ms)
//   GET  /api/workspace/signin                           is each tool signed in (asked only when a screen needs it)
//   GET  /api/workspace/signin/<tool>                    one tool, and how its sign-in goes
//   POST /api/workspace/signin/<tool>/<verb>             check | start { useCode, again } | cancel: the tool's own sign-in
//   POST /api/workspace/sessions                         { preview, tool, cwd, text, agent, level, model, options, maxBudgetUsd, place, copy }
//                                                        no cwd: a chat, in an empty folder Cairn makes for it
//                                                        place "copy": on a separate copy of cwd (a git worktree); copy: <id> reuses one
//   GET  /api/workspace/sessions/<id>/copy               what the session's separate copy holds (files not brought back yet)
//   POST /api/workspace/sessions/<id>/copy               { action: "bring", confirm } applies the copy's work to the folder, all or nothing
//                                                          (409 copy_needs_look until confirm when files there steer a tool)
//                                                        | { action: "remove", discard }: refused (409 copy_has_work) while work was
//                                                          not brought back, unless discard is true
//                                                        forget { discard } follows the same rule for the session's copy
//   POST /api/workspace/sessions/<id>/<verb>             prompt { text } | answer { request, option } | interrupt | stop | continue { text } | forget
//                                                        | settings { level, option: { id, value } }: change approvals or one of the
//                                                          tool's own options (model, effort, speed, mode) mid-session
//                                                        | switch { tool, text, agent }: carry the conversation on in another tool
import { workspaceTools, PERMISSION_LEVELS } from '../workspace/tools.mjs';
import { WorkspaceError, WorkspaceManager } from '../workspace/manager.mjs';
import { workPlaces } from '../workspace/copies.mjs';
import { SignInError, SignInService } from '../workspace/signin.mjs';
import { HubError } from './util.mjs';

const VERBS = new Set(['prompt', 'answer', 'interrupt', 'stop', 'continue', 'forget', 'settings', 'switch']);
const ID = /^ws-[a-z0-9-]{4,40}$/;

const asHub = (error) => (error instanceof WorkspaceError || error instanceof SignInError ? new HubError(error.status, error.code, error.message) : error);

/** home: the Cairn home (~/.cairn); userHome: the person's home folder (where ~/.claude and ~/.kiro live). */
export function createWorkspaceRoutes({ home, userHome, env = process.env, manager: given, toolsSeam, signin: givenSignin } = {}) {
  let manager = given ?? null;
  const ensure = () => (manager ??= new WorkspaceManager({ cairnHome: home, ...(userHome ? { userHome } : {}), env }));
  const tools = toolsSeam ?? (() => workspaceTools({ cairnHome: home, ...(userHome ? { home: userHome } : {}), env }));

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
        envelope(res, 'workspace', { data: { tools: toolRows, sessions, levels: PERMISSION_LEVELS, places: workPlaces({ platform: process.platform }), limits: { live: ensure().maxLive } }, notes: [] });
        return true;
      }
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
      if (path === '/api/workspace/copies') {
        if (method === 'GET') { envelope(res, 'workspace/copies', { data: { copies: ensure().copies() } }); return true; }
        if (method !== 'POST') throw new HubError(405, 'method_not_allowed', `${method} is not allowed on ${path}`);
        const body = await readBody(req);
        if (body.tidy !== true) throw new HubError(400, 'invalid_body', 'Send { "tidy": true }.');
        envelope(res, 'workspace/copies', { data: ensure().tidyCopies() });
        return true;
      }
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
        const input = { tool: body.tool, cwd: body.cwd ?? null, text: body.text ?? null, agent: body.agent || null, level: body.level || 'ask', model: body.model || null, maxBudgetUsd: body.maxBudgetUsd ?? null, options: body.options ?? null, place: body.place || 'folder', copy: body.copy ?? null };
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
      if (verb === 'copy') {
        if (method === 'GET') { envelope(res, 'workspace/copy', { data: ensure().copy(id) }); return true; }
        if (method !== 'POST') throw new HubError(405, 'method_not_allowed', `${method} is not allowed on ${path}`);
        const body = await readBody(req);
        if (body.action === 'bring') envelope(res, 'workspace/copy', { data: ensure().bringBack(id, { confirm: body.confirm === true }) });
        else if (body.action === 'remove') envelope(res, 'workspace/copy', { data: ensure().removeCopy(id, { discard: body.discard === true }) });
        else throw new HubError(400, 'invalid_action', 'action must be "bring" or "remove".');
        return true;
      }
      if (!VERBS.has(verb)) throw new HubError(404, 'not_found', `No API resource at ${path}`);
      if (method !== 'POST') throw new HubError(405, 'method_not_allowed', `${method} is not allowed on ${path}`);
      const body = await readBody(req);
      const m = ensure();
      const data = verb === 'prompt' ? m.prompt(id, body.text)
        : verb === 'answer' ? m.answer(id, body.request, body.option)
          : verb === 'interrupt' ? m.interrupt(id)
            : verb === 'stop' ? m.stop(id)
              : verb === 'continue' ? m.continue(id, { text: body.text })
                : verb === 'settings' ? m.configure(id, { level: body.level ?? null, model: body.model ?? null, option: body.option ?? null })
                  : verb === 'switch' && body.preview === true ? m.switchTool(id, { tool: body.tool, preview: true, ...(body.agent === undefined ? {} : { agent: body.agent || null }) })
                  : verb === 'switch' ? { session: m.switchTool(id, { tool: body.tool, text: body.text, ...(body.agent === undefined ? {} : { agent: body.agent || null }) }) }
                    : m.forget(id, { discard: body.discard === true });
      envelope(res, `workspace/${verb}`, { data });
      return true;
    } catch (error) {
      throw asHub(error);
    }
  }

  return { handle, stopAll: () => { signin?.stopAll(); return manager?.stopAll(); }, get manager() { return ensure(); } };
}
