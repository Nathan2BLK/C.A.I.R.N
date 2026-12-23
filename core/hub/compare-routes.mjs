// Hub API for comparisons in the Workspace: the same request to several tools or models, each on its own copy
// (core/workspace/compare.mjs). Same guard as the rest of the Workspace: every route needs the hub token.
//   GET  /api/workspace/comparisons                      every comparison kept, and what the person's past choices say
//   POST /api/workspace/comparisons                      { preview, text, cwd, level, runs: [{ tool, agent, options, model, modelName }] }
//   GET  /api/workspace/comparisons/<id>                 the results side by side
//   GET  /api/workspace/comparisons/<id>/file?path=      the version each result made of one file (secrets masked)
//   POST /api/workspace/comparisons/<id>/check           { command, seen: true }: run the person's command on each copy, one after the other
//   POST /api/workspace/comparisons/<id>/keep            { picks: [{ run, paths }], confirm }: bring one result, or files of several, all or nothing
//   POST /api/workspace/comparisons/<id>/decide          { none: true } | { prefer: <run> } | { kind }
//   POST /api/workspace/comparisons/<id>/retry           { run }: give the task again to a tool that failed or was signed out
//   POST /api/workspace/comparisons/<id>/stop            stop the sessions and the check
//   POST /api/workspace/comparisons/<id>/copies          { action: "remove", discard }: refused (409 copy_has_work) while they hold work not brought back
//   POST /api/workspace/comparisons/<id>/forget          take it off the list (the sessions stay)
import { comparisonsOf, COMPARISON_ID } from '../workspace/compare.mjs';
import { HubError } from './util.mjs';

const ROOT = '/api/workspace/comparisons';
const only = (method, wanted, path) => { if (method !== wanted) throw new HubError(405, 'method_not_allowed', `${method} is not allowed on ${path}`); };

/** Answers the comparison routes; false when the path is not one of them. Errors are turned into answers by the caller. */
export async function compareRoutes({ path, method, params, req, readBody, envelope, res, manager }) {
  if (path !== ROOT && !path.startsWith(`${ROOT}/`)) return false;
  const all = comparisonsOf(manager);
  if (path === ROOT) {
    if (method === 'GET') { envelope(res, 'workspace/comparisons', { data: all.list() }); return true; }
    only(method, 'POST', path);
    const body = await readBody(req);
    const input = { text: body.text ?? null, cwd: body.cwd ?? null, level: body.level || 'ask', runs: body.runs };
    if (body.preview) {
      const planned = all.plan(input);
      envelope(res, 'workspace/comparisons', { data: { preview: true, compare: true, cwd: planned.source, chat: planned.runs[0].plan.chat, level: planned.level, copies: planned.copies,
        runs: planned.runs.map(({ plan, modelName }) => ({ tool: plan.tool.id, name: [plan.tool.name, modelName].filter(Boolean).join(', '), command: plan.command, agent: plan.options.agent, warnings: plan.warnings, launcher: plan.launch.via })) } });
      return true;
    }
    envelope(res, 'workspace/comparisons', { data: { comparison: all.start(input) } }, 201);
    return true;
  }
  const match = /^\/api\/workspace\/comparisons\/([^/]+)(?:\/([a-z]+))?$/.exec(path);
  if (!match || !COMPARISON_ID.test(match[1])) throw new HubError(404, 'unknown_comparison', 'Cairn does not keep that comparison (any more).');
  const [, id, verb] = match;
  const answer = (data) => { envelope(res, `workspace/comparison${verb ? `-${verb}` : ''}`, { data }); return true; };
  if (!verb) { only(method, 'GET', path); return answer({ comparison: all.view(id) }); }
  if (verb === 'file') {
    only(method, 'GET', path);
    return answer(all.file(id, String(params.get('path') ?? '')));
  }
  const acts = {
    check: (body) => all.check(id, { command: body.command, seen: body.seen === true }),
    keep: (body) => all.keep(id, { picks: body.picks, confirm: body.confirm === true }),
    decide: (body) => all.decide(id, { none: body.none === true, prefer: body.prefer ?? null, kind: body.kind }),
    retry: (body) => all.retry(id, body.run),
    stop: () => all.stop(id),
    copies: (body) => { if (body.action !== 'remove') throw new HubError(400, 'invalid_action', 'action must be "remove".'); return all.removeCopies(id, { discard: body.discard === true }); },
    forget: () => all.forget(id),
  };
  if (!Object.hasOwn(acts, verb)) throw new HubError(404, 'not_found', `No API resource at ${path}`);
  only(method, 'POST', path);
  const result = acts[verb](await readBody(req));
  return answer(verb === 'forget' ? result : { comparison: result });
}
