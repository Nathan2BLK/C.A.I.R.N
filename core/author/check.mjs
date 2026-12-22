// Live checks for a draft: the same rules `cairn lint` and `cairn pack validate` apply (one source:
// core/lint/definitions.mjs), plus what only makes sense while creating: required fields, a name
// already taken, a skill that looks like another, and what the creation adds to the words loaded on
// every turn. Read-only. Every finding names the field to fix.
import { countWords } from '../check/budget.mjs';
import { KEBAB, agentFindings, overlappingSkills, placeholderIn, skillFindings } from '../lint/definitions.mjs';
import { MODE_NAME, readModes, MODES_SCHEMA } from '../agents/modes.mjs';
import { rosterTextProblems } from '../agents/roster-text.mjs';
import { findSecretCategory } from '../brain/secrets.mjs';
import { packIdProblem } from '../spec/ids.mjs';
import { canonicalName } from '../spec/protected.mjs';
import { PERSONAL_PACK } from '../personal/pack.mjs';
import { FIELDS, KIND_INFO, LIMITS, CREATE_KINDS } from './model.mjs';
import { agentEntry, listOf, modeEntry, ruleLine, skillText } from './build.mjs';
import { CARD_FILE, declaredCard, packCardFindings } from './pack-card.mjs';
import { templateFindings, templateManifest, TEMPLATES_DIR } from './brain-template.mjs';

const SEVERITY_ORDER = { error: 0, warn: 1, info: 2 };
const filled = (value) => (Array.isArray(value) ? listOf(value).length > 0 : typeof value === 'string' ? value.trim() !== '' : value !== undefined && value !== null);

/**
 * Checks a draft. `context` is authorContext(); `target` where it would go ({ kind: 'personal' } or
 * { kind: 'pack', pack: '<id>' }); `editing` the name of the definition being edited (its own name is
 * not "taken"); `existing` what is saved under that name now (existingOf in save.mjs), for the kinds whose
 * check compares with it. Returns { ok, findings, preview, impact, card }: `card` is what people will read on
 * the pack's or the brain's card ({ title, rows: [{ label, value }] }), null for the other kinds; ok is false while an error remains;
 * warnings are shown and must be fixed before a pack passes `cairn pack validate --strict`.
 */
export function checkDraft({ kind, draft = {}, context, target = null, editing = null, existing = null } = {}) {
  if (!CREATE_KINDS.includes(kind)) throw new Error(`Unknown kind ${JSON.stringify(kind)}: one of ${CREATE_KINDS.join(', ')}`);
  const findings = [];
  const add = (severity, rule, field, message) => findings.push({ severity, rule, field, message });
  const advanced = FIELDS[kind].filter((field) => field.advanced && filled(draft[field.id]));
  for (const field of FIELDS[kind]) {
    if (!field.required || filled(draft[field.id])) continue;
    // A full contract or body stands in for the guided fields it replaces.
    if (advanced.length && !['name', 'description', 'roster', 'tier', 'tools', 'id'].includes(field.id)) continue;
    add('error', 'required', field.id, `${field.label} is required.`);
  }
  if (target && !KIND_INFO[kind].targets.includes(target.kind)) {
    add('error', 'target', 'target', kind === 'agent' || kind === 'mode'
      ? `${KIND_INFO[kind].label}s live in a pack, not in the personal pack: choose one of your packs (a new one is made for you).`
      : `A ${kind} cannot go to ${target.kind}.`);
  }
  const taken = (what, name) => {
    if (!name || (editing && canonicalName(editing) === canonicalName(name))) return null;
    return context?.taken?.[what]?.get(canonicalName(name)) ?? null;
  };
  let preview = null;
  let card = null;
  const impact = {};
  // A skill or agent name becomes a folder or file name: anything but kebab-case is an error here
  // (lint only warns about shipped text; a creation is never written under a name like "../x").
  const nameField = { skill: 'name', agent: 'name' }[kind];
  const typedName = String(draft?.[nameField] ?? '').trim();
  if (nameField && typedName && (!KEBAB.test(typedName) || typedName.length > 64)) {
    add('error', 'name-grammar', 'name', `"${typedName}" is not a kebab-case name: lowercase letters and digits, words joined by "-", at most 64 characters (for example ${kind === 'skill' ? 'release-notes' : 'security-reviewer'}).`);
  }

  if (kind === 'skill') {
    const content = skillText(draft);
    preview = { file: `skills/${draft.name || '<name>'}/SKILL.md`, content };
    const checked = skillFindings(content, { folder: String(draft.name ?? '').trim() || null, pack: target?.pack ?? PERSONAL_PACK });
    for (const item of checked.findings) if (item.rule !== 'skill-name') add(item.severity, item.rule, item.field, item.message);
    const owner = taken('skill', String(draft.name ?? '').trim());
    if (owner) add('error', 'name-taken', 'name', `A skill named "${draft.name}" already exists in the ${owner} pack: choose another name.`);
    if (checked.description && !checked.manual && context) {
      const others = context.skills.filter(({ name }) => !(editing && canonicalName(name) === canonicalName(editing)) && canonicalName(name) !== canonicalName(String(draft.name ?? '')));
      const pairs = overlappingSkills([...others.map(({ name, description }) => ({ file: name, description })), { file: '\u0000new', description: checked.description }])
        .filter((pair) => pair.file === '\u0000new' || pair.other === '\u0000new');
      for (const pair of pairs) {
        const other = pair.file === '\u0000new' ? pair.other : pair.file;
        add('warn', 'skill-overlap', 'description', `Shares ${Math.round(pair.share * 100)} % of its words with the skill "${other}": an agent may load the wrong one. Say what sets it apart.`);
      }
    }
    const body = content.replace(/^---[\s\S]*?\n---\n/, '');
    impact.bodyWords = { value: countWords(body), limit: LIMITS.skillWords, note: 'loaded only when the skill is used' };
    if (impact.bodyWords.value > LIMITS.skillWords) add('warn', 'budget-skill', 'steps', `The body is ${impact.bodyWords.value} words; keep it under ${LIMITS.skillWords} and move details to files it references.`);
    if (!checked.manual && context) {
      const added = countWords(`${draft.name ?? ''} ${checked.description ?? ''}`);
      impact.everyTurn = { value: context.words.skillList + added, added, limit: LIMITS.skillListWords, note: 'skill list (name and description of every skill a model may load)' };
      if (impact.everyTurn.value > LIMITS.skillListWords) add('warn', 'budget-skill-list', 'userOnly', `The skills listed every turn would reach ${impact.everyTurn.value} words (budget ${LIMITS.skillListWords}): shorten the description or make it "Only when I call it".`);
    } else impact.everyTurn = { value: 0, added: 0, note: 'nothing: you call it by name' };
  }

  if (kind === 'agent') {
    const entry = agentEntry(draft);
    preview = { file: 'agents.json', entry };
    const checked = agentFindings(entry, { pack: target?.pack ?? null, declared: context?.servers ?? new Map() });
    for (const item of checked.findings) {
      if (item.rule === 'agent-name') continue;
      if (['agent-description', 'agent-tools-empty'].includes(item.rule) && findings.some((f) => f.rule === 'required' && f.field === item.field)) continue;
      if (item.rule === 'agent-roster' && draft.roster !== false && !filled(draft.roster)) continue;
      add(item.severity, item.rule, item.field, item.message);
    }
    if (entry.tools.includes('dispatch')) add('error', 'agent-dispatch-specialist', 'tools', 'Only the coordinator starts agents: remove "dispatch".');
    const owner = taken('agent', entry.name);
    if (owner) add('error', 'name-taken', 'name', `An agent named "${entry.name}" already exists in the ${owner} pack: choose another name.`);
    if (entry.tier && !FIELDS.agent.find(({ id }) => id === 'tier').options.includes(entry.tier)) add('error', 'agent-tier', 'tier', `Tier must be one of ${FIELDS.agent.find(({ id }) => id === 'tier').options.join(', ')}.`);
    const contractWords = countWords(`${entry.description}\n${entry.contract}`);
    impact.contractWords = { value: contractWords, limit: LIMITS.agentWords, note: 'loaded when it is dispatched' };
    if (contractWords > LIMITS.agentWords) add('warn', 'budget-agent', 'workflow', `Description and contract are ${contractWords} words; the budget for an agent is ${LIMITS.agentWords}. Move reference material to a skill it loads.`);
    if (context) {
      const added = typeof entry.roster === 'string' && entry.roster ? countWords(`- ${entry.name}: ${entry.roster}`) : 0;
      const before = editing ? 0 : added;
      impact.everyTurn = { value: context.words.coordinator + before, added, limit: LIMITS.coordinatorWords, note: 'coordinator (roster and modes included)' };
      if (impact.everyTurn.value > LIMITS.coordinatorWords) add('warn', 'budget-coordinator', 'roster', `The coordinator would be about ${impact.everyTurn.value} words (budget ${LIMITS.coordinatorWords}): shorten this roster line, or turn off a pack you do not use.`);
    }
  }

  if (kind === 'mode') {
    const entry = modeEntry(draft);
    preview = { file: 'modes.json', entry };
    if (filled(draft.name) && !MODE_NAME.test(entry.name)) add('error', 'mode-name', 'name', 'Name must be UPPER_SNAKE: letters, digits and "_", 3 to 24 characters, starting with a letter.');
    const owner = taken('mode', entry.name);
    if (owner) add('error', 'name-taken', 'name', `A mode named ${entry.name} already exists in the ${owner} pack: choose another name.`);
    if (filled(draft.route)) {
      const { problems } = readModes({ schema: MODES_SCHEMA, modes: [{ ...entry, name: MODE_NAME.test(entry.name) ? entry.name : 'DRAFT_MODE' }] });
      for (const problem of problems) add('error', 'pack-modes', /rule/.test(problem) ? 'rules' : 'route', `${problem.replace(/ of mode \w+/, '').replace(/^\w/, (c) => c.toUpperCase())}.`);
    }
    for (const [field, line] of [['route', entry.route], ...(entry.rules ?? []).map((rule) => ['rules', rule])]) {
      if (countWords(line) > LIMITS.modeLineWords) add('warn', 'mode-line-words', field, `"${line.slice(0, 40)}…" is ${countWords(line)} words; keep each line to ${LIMITS.modeLineWords}: it is loaded on every turn.`);
      const left = placeholderIn(line);
      if (left) add('warn', 'placeholder-left', field, `Still has template text ("${left}"); write your own.`);
    }
    if (context) {
      const added = countWords([entry.name, entry.route, ...(entry.rules ?? [])].join(' ')) + 2;
      impact.everyTurn = { value: context.words.coordinator + (editing ? 0 : added), added, limit: LIMITS.coordinatorWords, note: 'coordinator (roster and modes included)' };
      if (impact.everyTurn.value > LIMITS.coordinatorWords) add('warn', 'budget-coordinator', 'route', `The coordinator would be about ${impact.everyTurn.value} words (budget ${LIMITS.coordinatorWords}): shorten the route and rules.`);
    }
  }

  if (kind === 'rule') {
    const line = ruleLine(draft);
    preview = { file: 'instructions.md', line };
    const words = countWords(line) - 1;
    if (/[\r\n]/.test(String(draft.text ?? '').trim())) add('error', 'rule-one-line', 'text', 'A rule is one line. Several rules: add them one by one.');
    if (words > LIMITS.ruleWords) add('warn', 'rule-words', 'text', `The rule is ${words} words; keep it to ${LIMITS.ruleWords}. A procedure belongs in a skill.`);
    const { shape, suspicious } = rosterTextProblems(line.slice(2) || 'x');
    for (const problem of suspicious) add('error', 'rule-suspicious', 'text', `The rule ${problem}.`);
    if (shape.some((problem) => /chars/.test(problem))) add('warn', 'rule-words', 'text', `The rule ${shape.find((problem) => /chars/.test(problem))}.`);
    const secret = findSecretCategory(line);
    if (secret && !suspicious.some((problem) => problem.includes(secret))) add('error', 'contract-secret', 'text', `The rule looks like it contains a ${secret}.`);
    const left = placeholderIn(line);
    if (left) add('warn', 'placeholder-left', 'text', `Still has template text ("${left}"); write your own.`);
    if (context && target?.kind === 'personal' && context.personal.rules.split('\n').some((existing) => existing.trim() === line.trim())) add('error', 'rule-exists', 'text', 'You already have this rule.');
    if (context) {
      impact.everyTurn = { value: context.words.instructions + words, added: words, limit: LIMITS.instructionsWords, note: 'instructions (every enabled pack and your personal rules)' };
      if (impact.everyTurn.value > LIMITS.instructionsWords) add('warn', 'budget-instructions', 'text', `The instructions would be ${impact.everyTurn.value} words (budget ${LIMITS.instructionsWords}).`);
    }
  }

  if (kind === 'brain-template') {
    const id = String(draft.id ?? '').trim();
    const checked = templateFindings(draft, { taken: context?.taken?.['brain-template'] ?? new Map(), editing, before: existing?.manifest ?? null });
    for (const item of checked.findings) add(item.severity, item.rule, item.field, item.message);
    if (checked.rows.length) card = { title: 'The card of a brain made from it', rows: checked.rows };
    for (const field of ['title', 'description', 'scope']) {
      const left = placeholderIn(String(draft[field] ?? ''));
      if (left) add('warn', 'placeholder-left', field, `Still has template text ("${left}"); write your own.`);
    }
    preview = { file: `${TEMPLATES_DIR}${id || '<id>'}/template.json`, content: `${JSON.stringify(templateManifest(draft, existing?.manifest ?? null), null, 2)}\n` };
    impact.everyTurn = { value: 0, added: 0, note: 'nothing: used only when someone creates a brain from it' };
  }

  if (kind === 'pack') {
    const id = String(draft.id ?? '').trim();
    if (id) {
      const problem = packIdProblem(id);
      if (problem) add('error', 'pack-id', 'id', problem.message);
      else if (!KEBAB.test(id)) add('error', 'pack-id', 'id', 'Pack id must be kebab-case.');
      if (editing && id !== editing) add('error', 'pack-id', 'id', `A pack keeps its id (${editing}): people and other packs name it. Make a new pack to use another one.`);
      const owner = taken('pack', id);
      if (owner && !(context?.workshop ?? []).some((pack) => pack.id === id)) add('error', 'name-taken', 'id', `A pack named ${id} already exists (${owner}): choose another id.`);
    }
    if (String(draft.title ?? '').length > 60) add('error', 'pack-title', 'title', 'Title is at most 60 characters.');
    if (String(draft.description ?? '').length > 200) add('error', 'pack-description', 'description', 'Description is at most 200 characters.');
    if (!filled(draft.description)) add('warn', 'pack-description', 'description', 'Say what the pack is for: it is what people read before they add it.');
    const checked = packCardFindings(draft, { existing });
    for (const item of checked.findings) add(item.severity, item.rule, item.field, item.message);
    card = { title: 'The card people read before they turn it on', rows: checked.rows };
    preview = { file: 'pack.json', entry: { name: id, title: draft.title ?? null, description: draft.description ?? null } };
    const declared = declaredCard(draft, existing?.card);
    if (declared) preview = { file: `pack.json and ${CARD_FILE}`, content: `${JSON.stringify(preview.entry, null, 2)}\n\n${JSON.stringify(declared, null, 2)}\n` };
    impact.everyTurn = { value: 0, added: 0, note: 'nothing by itself: only what it holds' };
  }

  // Duplicates (the same rule on the same field) are said once; errors first.
  const seen = new Set();
  const unique = findings.filter((item) => {
    const key = `${item.rule}\u0000${item.field}\u0000${item.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
  return { ok: !unique.some(({ severity }) => severity === 'error'), clean: !unique.some(({ severity }) => severity !== 'info'), findings: unique, preview, impact, card };
}
