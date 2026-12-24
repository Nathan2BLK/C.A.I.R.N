// One line before the first message when this computer's own history says another model fits the task
// (rules in lib/model-advice.mjs). Nothing changes until the person clicks, and "Keep" is remembered for that
// kind of task while the window is open.
import { html, useEffect, useState } from '../vendor/preact-htm.mjs';
import { workspaceRequest } from '../lib/api.mjs';
import { modelAdvice } from '../lib/model-advice.mjs';
import { Button } from './controls.mjs';
import { Icon } from './icons.mjs';

const kept = new Set();
const keyOf = (advice) => `${advice.id}|${advice.kind}|${advice.tool}|${advice.value}`;

export function ModelAdvice({ draft, sessions = [] }) {
  const [past, setPast] = useState([]);
  const [, redraw] = useState(0);
  const written = Boolean(draft.text.trim());
  // Read once, when a message is being written. Without it, the advice only uses how tasks ended.
  useEffect(() => {
    if (!written) return undefined;
    let alive = true;
    workspaceRequest('/api/workspace/comparisons').then((env) => { if (alive) setPast(env.data.past ?? []); }, () => {});
    return () => { alive = false; };
  }, [written]);
  if (draft.compare || !written) return null;
  const option = (draft.tool?.options ?? []).find((o) => o.category === 'model');
  const picked = option ? draft.values[option.id] ?? null : null;
  const value = picked !== null && picked !== option.value ? picked : null;
  const advice = modelAdvice({ text: draft.text, tool: draft.tool, value, tools: draft.tools, sessions, past });
  if (!advice || kept.has(keyOf(advice))) return null;
  return html`<div class="ws-advice tone-info ws-home-advice" role="status">
    <${Icon} name="improve" size=${16} />
    <div class="ws-advice-text"><p class="ws-advice-title">${advice.title}</p><p>${advice.body}</p>
      <div class="ws-advice-actions">
        <${Button} size="sm" variant="secondary" onClick=${() => draft.pick(advice.tool, advice.option, advice.value)}>${advice.label}</${Button}>
        <${Button} size="sm" variant="ghost" onClick=${() => { kept.add(keyOf(advice)); redraw((n) => n + 1); }}>${advice.keep}</${Button}>
      </div></div>
  </div>`;
}
