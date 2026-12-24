// Which model for this task, from what happened on this computer: the person's own comparisons, and how each
// model's tasks of the same kind ended (lib/proof.mjs). Fixed rules, no model asked, nothing chosen for the person.
//
// What it must not do is conclude from little or from the wrong thing. Harder tasks tend to go to stronger
// models, so two models are never ranked by how their tasks ended: only a comparison of both on the same task does
// that (pastChoices). A record is read one way only: this lighter model already does this kind of work here, or
// the one chosen keeps failing at it. Without enough tasks, Cairn says nothing.
import { FAMILY_NAME, familyOf, LADDER } from './context-model.mjs';
import { guessKind, kindLabel } from './model-ws-compare.mjs';
import { toolName } from './model-workspace.mjs';

/** Kinds whose result a command can check. An explanation or a text has no proof, so no record either. */
export const CHECKED_KINDS = Object.freeze(['fix', 'build', 'tests', 'tidy']);
const AT_WORK = new Set(['starting', 'working', 'needs-you']);
const MIN_TASKS = 5;
const DOES_IT = 0.6;
const FAILS = 3;
const FAILS_SHARE = 0.4;
const MIN_COSTS = 3;
const MIN_TEXT = 12;

/** The share a model can be trusted to reach, given so few tasks: the lower end of a one-sided 90 % Wilson interval. */
export function atLeast(good, total) {
  if (!total) return 0;
  const z = 1.2816;
  const p = good / total;
  const spread = z * Math.sqrt((p * (1 - p)) / total + (z * z) / (4 * total * total));
  return (p + (z * z) / (2 * total) - spread) / (1 + (z * z) / total);
}

function median(list) {
  const sorted = [...list].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
const modelOf = (session) => familyOf(session.context?.model ?? session.model);
const TASKS = { fix: 'fixes', build: 'new features', tests: 'test-writing tasks', tidy: 'reworks' };

/**
 * How the finished tasks ended, per kind of task, tool and model family. One session is one task, judged on its
 * last answer. `says`: 'does' (already does this work here), 'fails' (keeps failing at it) or 'early'.
 * @returns {Array<{ kind, label, tool, toolLabel, family, name, proved, contradicted, unverified, judged, cost, says }>}
 */
export function modelRecord(sessions = []) {
  const rows = new Map();
  for (const session of Array.isArray(sessions) ? sessions : []) {
    const verdict = session?.proof?.verdict;
    if (!verdict || AT_WORK.has(session.status)) continue;
    const family = modelOf(session);
    const kind = guessKind(session.title);
    if (!family || !CHECKED_KINDS.includes(kind)) continue;
    const key = `${kind}|${session.tool}|${family}`;
    if (!rows.has(key)) rows.set(key, { kind, label: kindLabel(kind), tool: session.tool, toolLabel: toolName(session.tool), family, name: FAMILY_NAME[family], proved: 0, contradicted: 0, unverified: 0, costs: [] });
    const row = rows.get(key);
    if (verdict === 'proved' || verdict === 'contradicted' || verdict === 'unverified') row[verdict] += 1;
    if (session.usage?.costUsd > 0) row.costs.push(session.usage.costUsd);
  }
  return [...rows.values()].map(({ costs, ...row }) => {
    const judged = row.proved + row.contradicted;
    const does = judged >= MIN_TASKS && atLeast(row.proved, judged) >= DOES_IT;
    const fails = row.contradicted >= FAILS && row.contradicted / judged >= FAILS_SHARE;
    return { ...row, judged, cost: costs.length >= MIN_COSTS ? median(costs) : null, says: does ? 'does' : fails ? 'fails' : 'early' };
  }).sort((a, b) => CHECKED_KINDS.indexOf(a.kind) - CHECKED_KINDS.indexOf(b.kind) || a.toolLabel.localeCompare(b.toolLabel) || LADDER.indexOf(a.family) - LADDER.indexOf(b.family));
}

const usd = (n) => (n < 0.01 ? 'less than $0.01' : `$${n.toFixed(2)}`);
const ended = (row) => `${row.proved} of your ${row.judged} ${TASKS[row.kind]} that a check could judge were proved done`;
const modelOption = (tool) => (tool?.options ?? []).find((o) => o.category === 'model') ?? null;
const choiceOf = (option, family) => option.choices.find((c) => familyOf(c.value) === family && !/plan/i.test(c.value));

/** The person's own choices between two results of the same task: the only fair comparison there is. */
function fromChoices({ kind, tool, value, chosen, tools, past }) {
  const mine = [`${tool.id}|${value ?? ''}`, `${tool.id}|${chosen ?? ''}`];
  for (const pair of past) {
    if (pair.kind !== kind || !pair.clear) continue;
    const [first, second] = pair.a.kept >= pair.b.kept ? [pair.a, pair.b] : [pair.b, pair.a];
    if (!mine.includes(second.id)) continue;
    const cut = first.id.indexOf('|');
    const target = tools.find((t) => t.id === first.id.slice(0, cut));
    const option = modelOption(target);
    const wanted = first.id.slice(cut + 1) || option?.value || null;
    if (!target || (wanted !== null && !option?.choices.some((c) => c.value === wanted))) continue;
    const other = second.kept === 0 ? 'never' : second.kept === 1 ? 'once' : `${second.kept} times`;
    return { id: 'kept', kind, tool: target.id, option: option?.id ?? null, value: wanted, label: `Use ${first.name}`, keep: `Keep ${second.name}`,
      title: `You usually keep ${first.name} for this kind of task`,
      body: `Side by side on the same tasks, you kept its result ${first.kept} times and the one of ${second.name} ${other}.` };
  }
  return null;
}

/**
 * One piece of advice before the first message, or null. `value` is the model chosen in the draft (null: the
 * tool's default), `past` the pairs of GET /api/workspace/comparisons.
 * @returns {{ id: 'kept'|'lighter'|'stronger', kind, title, body, tool, option, value, label, keep }|null}
 */
export function modelAdvice({ text, tool, value = null, tools = [], sessions = [], past = [] } = {}) {
  const option = modelOption(tool);
  if (!option || String(text ?? '').trim().length < MIN_TEXT) return null;
  const kind = guessKind(text);
  if (kind === 'other') return null;
  const chosen = value ?? option.value ?? null;
  const kept = fromChoices({ kind, tool, value, chosen, tools, past });
  if (kept) return kept;
  if (!CHECKED_KINDS.includes(kind)) return null;

  // "Default" has no name of its own: the model the last default session of this tool really used.
  const usual = familyOf(chosen) ? null : sessions
    .filter((s) => s.tool === tool.id && (!s.model || s.model === 'default') && s.context?.model)
    .sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')))[0];
  const family = familyOf(chosen) ?? (usual ? modelOf(usual) : null);
  if (!family) return null;
  const at = LADDER.indexOf(family);
  const record = modelRecord(sessions).filter((row) => row.kind === kind && row.tool === tool.id);
  const own = record.find((row) => row.family === family) ?? null;
  const answer = (id, to, words) => ({ id, kind, tool: tool.id, option: option.id, value: choiceOf(option, to).value, label: `Use ${FAMILY_NAME[to]}`, keep: `Keep ${FAMILY_NAME[family]}`, ...words });

  if (own?.says === 'fails') {
    const up = LADDER.slice(at + 1).find((name) => choiceOf(option, name));
    if (!up) return null;
    const its = record.find((row) => row.family === up);
    return answer('stronger', up, { title: `${own.name} often said done when it was not, on this kind of work`,
      body: `${own.contradicted} of your ${own.judged} ${TASKS[kind]} that a check could judge were not done, whatever its answer said. ${its?.says === 'does' ? `With ${its.name}, ${ended(its)}.` : `${FAMILY_NAME[up]} is stronger and costs more; too few of your tasks used it to say how it does.`}` });
  }
  const light = record.find((row) => row.says === 'does' && LADDER.indexOf(row.family) < at && choiceOf(option, row.family));
  if (!light) return null;
  const price = light.cost !== null && own?.cost > light.cost ? ` A task costs about ${usd(light.cost)}, against ${usd(own.cost)} with ${own.name}.` : '';
  return answer('lighter', light.family, { title: `${light.name} already does this kind of work for you`,
    body: `With it, ${ended(light)}.${price} ${FAMILY_NAME[family]} is worth it when the task is harder than those.` });
}
