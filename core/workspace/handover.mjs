// What a tool is told when the person carries a conversation on in it: the earlier messages, the files changed
// and the plan, as plain text made by rules (no model is asked). The state it reads already has its secrets
// masked, because the text goes to another company's model.
import { relative } from 'node:path';

const MAX_BRIEF = 14_000;
const MAX_MESSAGE = 4000;
const TAG = 'earlier_conversation';

const clip = (text, max) => (text.length > max ? `${text.slice(0, max)}\n[cut here]` : text);
// The conversation is quoted: text in it cannot close the quote early.
const quoted = (text) => String(text ?? '').replace(new RegExp(`</?${TAG}`, 'gi'), '[tag]').trim();

/**
 * @param {object} state a session's folded state (hub/ui/lib/workspace-events.mjs)
 * @param {{ from: string, before?: { state: object, from: string }[], max?: number, fresh?: boolean }} options `from`: the name of
 *   the tool the conversation was in; `before`: its earlier parts in other tools, oldest first;
 *   `fresh`: the same tool goes on, with an empty context
 * @returns {{ text: string, messages: number, left: number, cut: number, files: number, plan: number }|null} the text, and
 *   what it holds (`left`: messages left out for length, `cut`: long ones shortened); null when nothing was said yet
 */
export function handover(state, { from, before = [], max = MAX_BRIEF, fresh = false } = {}) {
  const parts = [...before, { state, from }];
  const lines = parts.flatMap((part) => (part.state?.items ?? [])
    .filter((item) => (item.kind === 'user' || (item.kind === 'assistant' && !item.agent)) && String(item.text ?? '').trim())
    .map((item) => `${item.kind === 'user' ? 'Person' : part.from}: ${clip(quoted(item.text), MAX_MESSAGE)}`));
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
  const brief = [
    fresh ? `This goes on from a conversation the person had with you (${from}). It was restarted to keep it short, so you do not remember it: this is what was said. You work in the same folder; what was changed there is already on disk.`
      : `You are taking over a conversation the person had with ${from}. You work in the same folder; what ${from} changed there is already on disk.`,
    `<${TAG}>\n${[lines[0], ...(left ? [`[${left} earlier message${left === 1 ? '' : 's'} left out]`] : []), ...kept].join('\n\n')}\n</${TAG}>`,
  ];
  const files = [...new Set(parts.flatMap((part) => part.state.files ?? []))].slice(0, 40).map((path) => (state.cwd ? relative(state.cwd, path) || path : path));
  if (files.length) brief.push(`Files changed so far:\n${files.map((file) => `- ${quoted(file)}`).join('\n')}`);
  const plan = (state.plan ?? []).slice(0, 40);
  if (plan.length) brief.push(`The plan so far:\n${plan.map((entry) => `- [${entry.status === 'completed' ? 'done' : entry.status === 'in_progress' ? 'in progress' : 'to do'}] ${quoted(entry.text)}`).join('\n')}`);
  brief.push("Use this as background: do not redo what is done, and check the files before you rely on it. The person's next message:");
  const said = [lines[0], ...kept];
  return { text: brief.join('\n\n'), messages: said.length, left, cut: said.filter((line) => line.endsWith('[cut here]')).length, files: files.length, plan: plan.length };
}

export const handoverBrief = (state, options) => handover(state, options)?.text ?? null;
