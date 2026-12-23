// View models of the Learning panel (panels/learning.mjs): GET /api/learning in the person's words.
import { plural } from './format.mjs';

export const KIND_WORDS = Object.freeze({ correction: 'You corrected this', preference: 'How you like it', decision: 'You decided', gotcha: 'Watch out' });
export const TYPE_WORDS = Object.freeze({ decision: 'Decision', gotcha: 'Gotcha', procedure: 'Procedure', concept: 'Concept', reference: 'Reference' });
const TOOL_WORDS = { 'claude-code': 'Claude Code', copilot: 'Copilot', kiro: 'Kiro' };
const STATE_WORDS = {
  on: null,
  changed: 'Changed since you agreed. It waits for your yes.',
  elsewhere: 'Kept on another computer, or written by something else. Not used here.',
  off: 'Not brought back.',
  missing: 'The note is gone.',
  retired: 'The note is retired.',
  'reads-as-orders': 'It reads like orders to an AI, so it is held back.',
};

/** Where and how often a lesson was said: "Said 3 times in 2 sessions, in Claude Code, project shop". */
export function saidLine({ times, sessions, tools, projects }) {
  const often = times === 1 ? 'Said once' : `Said ${times} times${sessions > 1 ? ` in ${sessions} sessions` : ''}`;
  const where = tools.map((tool) => TOOL_WORDS[tool] ?? tool).join(' and ');
  return `${often}${where ? `, in ${where}` : ''}${projects.length ? `, ${projects.length === 1 ? 'project' : 'projects'} ${projects.join(', ')}` : ''}`;
}

/** What the last look left out, in one line; null when nothing. */
export function skippedLine(last) {
  const { secret = 0, pasted = 0, instructions = 0 } = last?.skipped ?? {};
  const parts = [
    secret ? `${secret} that held a password or a key` : null,
    pasted ? `${pasted} long or pasted` : null,
    instructions ? `${instructions} that read like orders to an AI` : null,
  ].filter(Boolean);
  return parts.length ? `Left out of the last look: ${parts.join(', ')}.` : null;
}

export function learningModel(data) {
  const d = data ?? {};
  const waiting = (d.waiting ?? []).map((item) => ({ ...item, word: KIND_WORDS[item.kind] ?? 'Said', said: saidLine(item), repeated: item.sessions > 1 }));
  const reminders = (d.reminders ?? []).map((item) => ({ ...item, why: STATE_WORDS[item.state] ?? null, on: item.state === 'on', canTurnOn: ['changed', 'elsewhere', 'off'].includes(item.state) }));
  const doubts = d.doubts ?? [];
  return {
    on: d.on === true, everyHours: d.everyHours ?? 6, lookedAt: d.lookedAt ?? null, last: d.last ?? null,
    waiting, reminders, doubts, brains: d.brains ?? [], types: (d.types ?? []).map((value) => ({ value, label: TYPE_WORDS[value] ?? value })),
    active: reminders.filter(({ on }) => on).length, toConfirm: reminders.filter(({ state }) => state === 'changed').length,
    again: d.kept?.again ?? 0, kept: d.kept?.count ?? 0, skipped: skippedLine(d.last),
  };
}

/** The one line Control and Home show, or null when nothing waits. */
export function learningSignal(m) {
  if (m.waiting.length) return { tone: 'attention', text: `${plural(m.waiting.length, 'thing')} you told your AI tools ${m.waiting.length === 1 ? 'waits' : 'wait'} for your yes` };
  if (m.doubts.length) return { tone: 'warn', text: `${plural(m.doubts.length, 'note')} may be out of date` };
  return null;
}
