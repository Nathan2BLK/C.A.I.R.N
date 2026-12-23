// Setting up a comparison in a new chat: which tools and models get the task (two to four), and where they work.
// Each one works on its own copy of the project folder; without a folder, or when the person prefers, they only
// read and plan. Used by useDraft and DraftChips (ws-draft.mjs).
import { html, useState } from '../vendor/preact-htm.mjs';
import { folderName, LEVELS } from '../lib/model-workspace.mjs';
import { compareSentence, doubleUse, MAX_RUNS } from '../lib/model-ws-compare.mjs';
import { Button, IconButton } from './controls.mjs';
import { Chip, Choices } from './ws-controls.mjs';

const optionOf = (tool, category) => (tool?.options || []).find((o) => o.category === category && o.choices?.length > 1) ?? null;
const changed = (tool, category, value) => { const option = optionOf(tool, category); return option && value && value !== option.value && option.choices.some((c) => c.value === value) ? option : null; };

/** The first two contenders: two tools when there are two, else the same tool twice with two of its models. */
export function firstRuns(tools, firstId = null) {
  const first = tools.find((t) => t.id === firstId) ?? tools[0];
  const second = tools.find((t) => t !== first);
  if (!first) return [];
  if (second) return [{ tool: first.id }, { tool: second.id }];
  const model = optionOf(first, 'model');
  const other = model?.choices.find((c) => c.value !== model.value);
  return other ? [{ tool: first.id }, { tool: first.id, model: other.value }] : [{ tool: first.id }];
}
/** Whether this computer has two things to compare at all. */
export const canCompare = (tools) => firstRuns(tools).length > 1;

/** What the server gets for each contender, with the names people read. */
export function runsToSend(runs, tools, useCairn) {
  return runs.map((run) => {
    const tool = tools.find((t) => t.id === run.tool);
    const options = {};
    const model = changed(tool, 'model', run.model);
    if (model) options[model.id] = run.model;
    const effort = changed(tool, 'effort', run.effort);
    if (effort) options[effort.id] = run.effort;
    const words = [model?.choices.find((c) => c.value === run.model)?.name, effort ? `${effort.choices.find((c) => c.value === run.effort)?.name} effort` : null].filter(Boolean);
    return { tool: run.tool, name: tool?.name ?? run.tool, agent: useCairn && tool?.defaultAgent ? tool.defaultAgent : null, options, model: model || effort ? words.join(', ') : null, modelName: words.join(', ') || null };
  });
}

/** The choices of a comparison, kept while the draft lives. */
export function useCompareDraft(tools, firstId) {
  const [runs, setRuns] = useState(() => firstRuns(tools, firstId));
  const [planOnly, setPlanOnly] = useState(false);
  return { runs, setRuns, planOnly, setPlanOnly };
}

/** One sentence for the first screen, and what it will use. */
export function compareWords({ sent, folder, plan }) {
  const names = sent.map((run) => [run.name, run.modelName].filter(Boolean).join(', '));
  return { sentence: compareSentence({ names, folder: folder ? folderName(folder) : '', plan }), use: names.length > 1 ? doubleUse(names.length) : null };
}

/** The list of contenders: a tool and a model per line, added and taken off. */
export function RunsEditor({ draft }) {
  const { runs, setRuns } = draft.comparing;
  const set = (n, values) => setRuns((list) => list.map((run, i) => (i === n ? { ...run, ...values } : run)));
  const pick = (id, label, option, value, onPick) => html`<select id=${id} class="input field-select" aria-label=${label} value=${value ?? option.value} onChange=${(e) => onPick(e.currentTarget.value)}>
    ${option.choices.map((c) => html`<option key=${c.value} value=${c.value}>${c.name}</option>`)}</select>`;
  return html`<div class="wcmp-runs">
    <ul>${runs.map((run, n) => {
      const tool = draft.tools.find((t) => t.id === run.tool);
      const model = optionOf(tool, 'model'); const effort = optionOf(tool, 'effort');
      return html`<li key=${n}>
        <select class="input field-select" aria-label=${`Tool ${n + 1}`} value=${run.tool} onChange=${(e) => set(n, { tool: e.currentTarget.value, model: null, effort: null })}>
          ${draft.tools.map((t) => html`<option key=${t.id} value=${t.id}>${t.name}</option>`)}</select>
        <${IconButton} icon="minus" size="sm" label=${`Take ${tool?.name ?? 'this one'} off the comparison`} disabled=${runs.length <= 2} onClick=${() => setRuns((list) => list.filter((_, i) => i !== n))} />
        ${model ? pick(`wcmp-model-${n}`, `Model ${n + 1}`, model, run.model, (v) => set(n, { model: v })) : html`<span class="ws-chip-note">Its own model</span>`}
        ${effort ? pick(`wcmp-effort-${n}`, `Effort ${n + 1}`, effort, run.effort, (v) => set(n, { effort: v })) : html`<span></span>`}
      </li>`;
    })}</ul>
    ${runs.length < MAX_RUNS ? html`<${Button} type="button" size="sm" variant="ghost" icon="plus" onClick=${() => setRuns((list) => [...list, { tool: (draft.tools.find((t) => !list.some((run) => run.tool === t.id)) ?? draft.tools[0]).id }])}>Add another</${Button}>` : null}
    <p class="ws-chip-note">Different tools, or two models of the same one. ${doubleUse(runs.length)}</p>
  </div>`;
}

/** Where a comparison works, and what the tools may do there. */
export function ComparePlaceChip({ draft, up = false }) {
  const { planOnly, setPlanOnly } = draft.comparing;
  return html`<${Chip} key="place" name="place" label="Works" icon="copy" quiet value=${planOnly ? 'Plans only' : 'A copy each'} wide up=${up}>
    ${(close) => html`<${Choices} value=${planOnly ? 'plan' : 'copies'} onPick=${(v) => { setPlanOnly(v === 'plan'); close(); }}
      options=${[{ value: 'copies', label: 'Each on its own copy', hint: 'Every tool does the whole task on a separate copy of your folder, from your last commit. You keep one result, or pieces of several.' },
        { value: 'plan', label: 'Compare plans only', hint: 'They read your folder and answer; nothing is edited. Quicker, and it uses less.' }]} />
      <p class="ws-chip-note">A copy is not a locked room: the tools can still reach other folders and the internet, within the approvals you chose.</p>`}
  </${Chip}>`;
}

/** The levels a comparison can use: Full trust is for one session at a time. */
export const COMPARE_LEVELS = LEVELS.filter((level) => !['full', 'plan'].includes(level.value));
export const compareLevel = (level) => (COMPARE_LEVELS.some((l) => l.value === level) ? level : 'ask');
