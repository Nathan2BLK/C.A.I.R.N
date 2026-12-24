// What a tool is told when the person carries a conversation on in it: the earlier messages, the files changed
// and the plan, as plain text made by rules (no model is asked). The state it reads already has its secrets
// masked, because the text goes to another company's model.
//
// Two ways to pass it on. `all`: what was said by both, so the work goes on where it stopped. `requests`: only what
// the person wrote, the files changed and the check that keeps failing, so the next one looks at the problem itself.
// The second is for work that is stuck: in a published comparison, a stronger model that inherited the weaker one's
// whole trajectory won back less than half of the gap between them (docs/workspace/CONTEXT.md).
import { relative } from 'node:path';
import { countsWords, repairRounds } from '../../hub/ui/lib/rounds.mjs';

export const PASSES = Object.freeze(['all', 'requests']);

const MAX_BRIEF = 14_000;
const MAX_MESSAGE = 4000;
const TAG = 'earlier_conversation';

const clip = (text, max) => (text.length > max ? `${text.slice(0, max)}\n[cut here]` : text);
// The conversation is quoted: text in it cannot close the quote early.
const quoted = (text) => String(text ?? '').replace(new RegExp(`</?${TAG}`, 'gi'), '[tag]').trim();

/**
 * @param {object} state a session's folded state (hub/ui/lib/workspace-events.mjs)
 * @param {{ from: string, before?: { state: object, from: string }[], max?: number, fresh?: boolean, pass?: string }} options `from`: the name of
 *   the tool the conversation was in; `before`: its earlier parts in other tools, oldest first;
 *   `fresh`: the same tool goes on, with an empty context; `pass`: 'all' or 'requests' (above)
 * @returns {{ text: string, messages: number, left: number, cut: number, files: number, plan: number, answers: number, check: string|null }|null}
 *   the text, and what it holds (`left`: messages left out for length, `cut`: long ones shortened, `answers`: the
 *   agent's answers kept back on purpose, `check`: the failing check it names); null when nothing was said yet
 */
export function handover(state, { from, before = [], max = MAX_BRIEF, fresh = false, pass = 'all' } = {}) {
  const clean = pass === 'requests';
  const parts = [...before, { state, from }];
  const said = parts.flatMap((part) => (part.state?.items ?? [])
    .filter((item) => (item.kind === 'user' || (item.kind === 'assistant' && !item.agent)) && String(item.text ?? '').trim())
    .map((item) => ({ item, part })));
  const lines = said.filter(({ item }) => !clean || item.kind === 'user')
    .map(({ item, part }) => `${item.kind === 'user' ? 'Person' : part.from}: ${clip(quoted(item.text), MAX_MESSAGE)}`);
  if (!lines.length) return null;
  // The first request always, then as many of the latest messages as fit.
  const kept = [];
  let room = max - lines[0].length;
  for (let at = lines.length - 1; at > 0; at -= 1) {
    if (lines[at].length > room) break;
    room -= lines[at].length;
    kept.unshift(lines[at]);
  }
  const left = lines.length - 1 - kept.length;
  const rounds = clean ? repairRounds(state) : null;
  const brief = [
    clean ? `You take over work the person started with ${from}. You work in the same folder; what was changed there is already on disk. You get what the person wrote, not what ${from} answered: ${rounds ? 'its repairs did not work, so its idea of the cause may be wrong' : 'look at the problem with fresh eyes'}.`
      : fresh ? `This goes on from a conversation the person had with you (${from}). It was restarted to keep it short, so you do not remember it: this is what was said. You work in the same folder; what was changed there is already on disk.`
      : `You are taking over a conversation the person had with ${from}. You work in the same folder; what ${from} changed there is already on disk.`,
    `<${TAG}>\n${[lines[0], ...(left ? [`[${left} earlier message${left === 1 ? '' : 's'} left out]`] : []), ...kept].join('\n\n')}\n</${TAG}>`,
  ];
  const files = [...new Set(parts.flatMap((part) => part.state.files ?? []))].slice(0, 40).map((path) => (state.cwd ? relative(state.cwd, path) || path : path));
  if (files.length) brief.push(`Files changed so far:\n${files.map((file) => `- ${quoted(file)}`).join('\n')}`);
  if (rounds) brief.push(`Still failing: \`${quoted(rounds.command).replaceAll('`', "'")}\` failed ${rounds.runs} times, with changes in between${rounds.counts ? ` (last run: ${countsWords(rounds)})` : ''}.`);
  const plan = clean ? [] : (state.plan ?? []).slice(0, 40);
  if (plan.length) brief.push(`The plan so far:\n${plan.map((entry) => `- [${entry.status === 'completed' ? 'done' : entry.status === 'in_progress' ? 'in progress' : 'to do'}] ${quoted(entry.text)}`).join('\n')}`);
  brief.push(clean ? `${rounds ? 'Run that check first and find the cause yourself' : 'Find out where the work stands yourself'}, before you read the changes on disk. Then keep what helps and correct what does not. The files may also hold the person's own work: undo nothing you cannot explain. The person's next message:`
    : "Use this as background: do not redo what is done, and check the files before you rely on it. The person's next message:");
  const passed = [lines[0], ...kept];
  return { text: brief.join('\n\n'), messages: passed.length, left, cut: passed.filter((line) => line.endsWith('[cut here]')).length, files: files.length, plan: plan.length, answers: clean ? said.length - lines.length : 0, check: rounds?.command ?? null };
}

export const handoverBrief = (state, options) => handover(state, options)?.text ?? null;
