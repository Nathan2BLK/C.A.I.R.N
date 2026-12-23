// POST /api/actions/learn-*: what the person decides about what their sessions taught (core/learn/learn.mjs), and
// "still true" on a note that may be out of date. Only the hub's page can call these: no CLI command and no MCP
// tool does, so an agent cannot say yes in the person's place.
import { isAbsolute, join } from 'node:path';
import { setBrainNote } from '../brain/write.mjs';
import { clearLessons, dropLessons, keepLesson, learnPath, setReminder } from '../learn/learn.mjs';
import { assertSafeKeys } from '../security/safe-keys.mjs';
import { HubError } from './util.mjs';

const ALLOWED = Object.freeze({
  'learn-keep': ['id', 'title', 'text', 'type', 'brain', 'remind', 'project'],
  'learn-drop': ['ids'],
  'learn-clear': [],
  'learn-remind': ['note', 'on'],
  'note-still-true': ['note'],
});
export const LEARN_ACTIONS = Object.freeze(Object.keys(ALLOWED));
const bad = (message) => { throw new HubError(400, 'invalid_arguments', message); };
const ID = /^[0-9a-f]{16}$/;

function notePath(value) {
  if (typeof value !== 'string' || !/\.md$/i.test(value) || value.length > 400 || isAbsolute(value) || value.split(/[\\/]/).includes('..')) bad('note must be the path of a note of your brain');
  return value;
}

export function runLearnAction(name, body, hub, preview) {
  const { home, data } = hub;
  assertSafeKeys(body, name, { fail: bad });
  for (const key of Object.keys(body)) if (key !== 'preview' && !ALLOWED[name].includes(key)) bad(`unknown argument for ${name}: ${key}`);
  const file = learnPath(home);
  const answer = (fields) => ({ status: 200, notes: [], data: { action: name, preview, ...fields } });
  try {
    if (name === 'learn-drop') {
      if (!Array.isArray(body.ids) || !body.ids.length || body.ids.length > 100 || body.ids.some((id) => !ID.test(id))) bad('ids must list the proposals to drop');
      return answer(preview ? { writes: [file] } : { result: dropLessons({ home, ids: body.ids }) });
    }
    if (name === 'learn-clear') return answer(preview ? { writes: [file] } : { result: clearLessons({ home }) });
    data.requireVault();
    const { vault } = data;
    if (name === 'learn-keep') {
      if (!ID.test(body.id ?? '')) bad('id is required');
      for (const key of ['title', 'text', 'type', 'brain']) if (body[key] !== undefined && typeof body[key] !== 'string') bad(`${key} must be text`);
      if (body.remind !== undefined && typeof body.remind !== 'boolean') bad('remind must be true or false');
      if (body.project !== undefined && body.project !== null && typeof body.project !== 'string') bad('project must be text or null');
      const input = { home, vault, id: body.id, title: body.title, text: body.text, type: body.type, brain: body.brain ?? 'own', remind: body.remind === true, project: body.project ?? null };
      const result = keepLesson(input, { preview });
      if (!preview) data.invalidate('brain');
      return answer(preview ? { plan: result, writes: [result.path, ...result.also, file] } : { result });
    }
    if (name === 'learn-remind') {
      if (typeof body.on !== 'boolean') bad('on must be true or false');
      const note = notePath(body.note);
      return answer(preview ? { writes: [file] } : { result: setReminder({ home, vault, note, on: body.on }) });
    }
    // The person read it and it holds: the day is written in the note, nothing else changes.
    const note = notePath(body.note);
    const day = new Date().toLocaleDateString('sv-SE');
    if (preview) return answer({ command: `cairn brain set "${note}" verified=${day}`, writes: [join(vault, note)] });
    setBrainNote(vault, note, [`verified=${day}`]);
    data.invalidate('brain');
    return answer({ result: { note, verified: day } });
  } catch (error) {
    if (error instanceof HubError) throw error;
    throw new HubError(error.status ?? 409, error.code && /^[a-z_]+$/.test(error.code) ? error.code : 'refused', error.message);
  }
}
