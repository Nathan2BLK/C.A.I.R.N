// Brain and Team screens of the hub: view models (hub/ui/lib/model-brain.mjs, model-team.mjs) and their sample data.
// The models are pure, so they run here under Node; the screens only draw what these return.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  NOTE_TYPES, hiddenCount, otherNotes, typeChips, contextModel, searchModel, healthModel, readerModel, sectionText,
  parseMarkdown, parseInline, lintText, lintGroups, classificationInfo,
} from '../hub/ui/lib/model-brain.mjs';
import { ROLE_ORDER, baseTier, packSourceNotes, presetGroups, teamModel, usageModel, firstSentence, effectiveTier, effectiveModel, toolAppliesTo, resolveModel, parseModelList, formatModelList, parseAvailable, formatAvailable } from '../hub/ui/lib/model-team.mjs';
import { NOTE_TYPES as CORE_NOTE_TYPES } from '../core/brain/validate.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const mock = (name) => JSON.parse(readFileSync(join(root, 'hub', 'ui', 'mock', name), 'utf8'));
const HIDDEN = '3 restricted note(s) (privacy: red) hidden; set showRestricted in the hub settings to show them';

test('brain model: the type filter list matches the core note types', () => {
  assert.deepEqual([...NOTE_TYPES].sort(), [...CORE_NOTE_TYPES].sort());
});

test('brain model: hidden private notes are counted from the envelope notes and never dropped silently', () => {
  assert.equal(hiddenCount([HIDDEN]), 3);
  assert.equal(hiddenCount(['1 restricted result(s) (privacy: red) hidden; set showRestricted …']), 1);
  assert.equal(hiddenCount([]), 0);
  // every other note stays visible; only the hidden-count line (shown on its own) and sample markers are filtered
  assert.deepEqual(otherNotes(['Sample data: invented', HIDDEN, 'no search index yet; the first search builds it']), ['no search index yet; the first search builds it']);
});

test('brain model: context gives chips (useful types first), topics, recent cards and freshness by path', () => {
  const m = contextModel(mock('brain-context.json'));
  assert.equal(m.total, 642);
  assert.equal(m.hidden, 2);
  assert.equal(m.chips[0].type, 'gotcha');
  assert.ok(m.chips.every((c) => c.count > 0));
  assert.equal(m.chips.find((c) => c.type === 'ticket').searchable, false, 'types the API refuses are filtered in the hub');
  assert.equal(m.recent[0].typeLabel, 'Gotcha');
  assert.equal(m.recent[0].folder, 'Knowledge');
  assert.equal(m.updatedByPath[m.recent[0].path], m.recent[0].updated);
  assert.equal(contextModel({ data: { vault: null, notes: 0 } }).empty, true);
  assert.deepEqual(typeChips({ concept: 2, gotcha: 1, zero: 0 }).map((c) => c.type), ['gotcha', 'concept']);
});

test('brain model: search counts types over all results, filters by the typed answer and joins freshness', () => {
  const env = { data: { query: 'x', limit: 3, results: [
    { title: 'A', type: 'gotcha', path: 'K/A.md', classification: 'internal' },
    { title: 'B', type: 'procedure', path: 'P/B.md' },
    { title: 'C', type: 'gotcha', path: 'K/C.md', classification: 'restricted' },
  ] }, notes: ['1 restricted result(s) (privacy: red) hidden; set showRestricted'] };
  const all = searchModel(env, { updatedByPath: { 'K/A.md': '2026-12-01' } });
  assert.deepEqual(all.counts, { gotcha: 2, procedure: 1 });
  assert.equal(all.shown.length, 3);
  assert.equal(all.limited, true, 'a full page says the list is capped');
  assert.equal(all.hidden, 1);
  assert.equal(all.shown[0].updated, '2026-12-01');
  assert.equal(all.shown[2].classification.label, 'Restricted');
  const typed = searchModel(env, { type: 'gotcha', typedEnv: { data: { results: [env.data.results[0], env.data.results[2], { title: 'D', type: 'gotcha', path: 'K/D.md' }] } } });
  assert.deepEqual(typed.shown.map((r) => r.title), ['A', 'C', 'D'], 'the typed search can return more than the top results held');
  assert.deepEqual(searchModel(env, { type: 'procedure' }).shown.map((r) => r.title), ['B'], 'without a typed answer the hub filters itself');
  assert.equal(classificationInfo(null), null);
});

test('brain model: health reports index gaps, lint in words, raw-layer notes and hidden notes', () => {
  const h = healthModel(mock('brain-health.json'));
  assert.equal(h.indexed, 644);
  assert.equal(h.notIndexed, 0);
  assert.equal(h.warnings, 4);
  assert.equal(h.tone, 'warn');
  assert.equal(h.skippedCount, h.skipped.length);
  assert.equal(h.hidden, 2);
  assert.match(h.findings[0].text, /verified/i);
  const gap = healthModel({ data: { notes: { eligible: 818, visible: 816 }, lint: {}, index: { backend: 'sqlite', indexedNotes: 815 } } });
  assert.equal(gap.notIndexed, 3);
  assert.equal(gap.tone, 'warn');
  const none = healthModel({ data: { notes: {}, lint: { errors: 1 }, index: { backend: null, indexedNotes: 0 } } });
  assert.equal(none.noIndex, true);
  assert.equal(none.tone, 'error');
  assert.match(lintText({ code: 'MISSING_REQUIRED', field: 'owner' }), /owner/);
  assert.match(lintText({ code: 'SOMETHING_NEW', field: 'x' }), /^Something new \(x\)\.$/);
  assert.match(lintText({ code: 'INVALID_ENUM', field: 'type' }), /expected one of:.*work-item/, 'an invalid enum names the values the brain accepts');
});

test('brain model: lint findings on one note (for example a ticket note missing six fields plus a bad type) group into one row with one fix', () => {
  const findings = [
    { code: 'MISSING_REQUIRED', severity: 'error', field: 'id', path: 'Tickets/X/X.md', text: lintText({ code: 'MISSING_REQUIRED', field: 'id' }) },
    { code: 'MISSING_REQUIRED', severity: 'error', field: 'owner', path: 'Tickets/X/X.md', text: lintText({ code: 'MISSING_REQUIRED', field: 'owner' }) },
    { code: 'INVALID_ENUM', severity: 'error', field: 'type', path: 'Tickets/X/X.md', text: lintText({ code: 'INVALID_ENUM', field: 'type' }) },
    { code: 'STALE', severity: 'warn', field: null, path: 'Knowledge/Other.md', text: lintText({ code: 'STALE' }) },
  ];
  const groups = lintGroups(findings);
  assert.equal(groups.length, 2, 'two notes, not four rows');
  const ticket = groups.find((g) => g.path === 'Tickets/X/X.md');
  assert.equal(ticket.severity, 'error');
  assert.equal(ticket.items.length, 3);
  assert.match(ticket.fix, /add id, owner/);
  assert.match(ticket.fix, /set “type” to one of/);
  const other = groups.find((g) => g.path === 'Knowledge/Other.md');
  assert.equal(other.severity, 'warn');
  assert.equal(other.fix, null, 'nothing to add for a stale note; the fix is to re-verify it, which the text already says');
});

test('brain model: the reader opens a note progressively (summary, outline below the title, one section)', () => {
  const env = mock('brain-note.json');
  const n = readerModel(env, { title: 'fallback' });
  assert.equal(n.title, 'Retry budget for flaky pipeline steps');
  assert.ok(!n.sections.some((s) => s.depth === 1), 'the title heading is not a section');
  assert.deepEqual(n.sections.map((s) => s.level), [0, 0, 0, 1, 0]);
  assert.equal(n.whole, 'Retry budget for flaky pipeline steps');
  assert.equal(n.obsidianUri, env.data.obsidianUri, 'the sample note carries the API link');
  assert.equal(readerModel({ data: {} }).obsidianUri, null, 'no link unless the API gives one');
  assert.equal(readerModel({ data: { obsidianUri: 'obsidian://open?vault=b&file=x' } }).obsidianUri, 'obsidian://open?vault=b&file=x');
  assert.equal(readerModel({ data: { obsidianUri: 'javascript:alert(1)' } }).obsidianUri, null);
  // live API shape for mode=section: {section, text} with the heading line first
  assert.equal(sectionText({ data: { section: 'Fix', text: '## Fix\n1. Cap retries.\n' } }, 'Fix'), '1. Cap retries.');
  assert.equal(sectionText({ data: { section: 'Fix', text: '## Fix\nx' } }, 'Cause'), null, 'an answer for another section is not shown');
  for (const s of n.sections) assert.equal(typeof sectionText(env, s.title), 'string', `sample data has the text of “${s.title}”`);
});

test('brain markdown: blocks and inline marks are parsed without ever producing HTML', () => {
  const blocks = parseMarkdown('# T\n\nPara one\nstill one.\n\n1. one\n   - a\n   - b\n2. two\n\n- [x] done\n- [ ] todo\n\n```js\nconst x = 1;\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n> quote\n\n---');
  assert.deepEqual(blocks.map((b) => b.t), ['h', 'p', 'list', 'list', 'code', 'table', 'quote', 'hr']);
  assert.equal(blocks[1].text, 'Para one still one.');
  assert.equal(blocks[2].ordered, true);
  assert.equal(blocks[2].items[0].blocks[1].t, 'list', 'nested list stays under its item');
  assert.deepEqual(blocks[3].items.map((i) => i.task), ['done', 'todo']);
  assert.equal(blocks[4].lang, 'js');
  assert.deepEqual(blocks[5].rows, [['1', '2']]);
  const inline = parseInline('**bold `code`** [[Note|alias]] [site](https://example.org) [bad](javascript:alert) <b>x</b> snake_case_word');
  assert.equal(inline[0].t, 'strong');
  assert.equal(inline[0].children[1].t, 'code');
  assert.equal(inline.find((n) => n.t === 'wiki').target, 'Note');
  assert.deepEqual(inline.filter((n) => n.t === 'link').map((n) => n.href), ['https://example.org'], 'only web links stay links');
  assert.ok(inline.some((n) => n.t === 'text' && n.text === 'bad'), 'non-web links become plain text');
  assert.ok(inline.some((n) => n.t === 'text' && n.text.includes('<b>x</b>')), 'HTML stays text');
  assert.ok(inline.some((n) => n.t === 'text' && n.text.includes('snake_case_word')), 'underscores inside words are not emphasis');
});

test('brain markdown: every agent contract shipped in a pack parses', () => {
  const packs = join(root, 'packs');
  for (const pack of readdirSync(packs)) {
    const file = join(packs, pack, 'agents.json');
    if (!existsSync(file)) continue;
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    for (const agent of raw.agents || raw) {
      if (!agent.contract) continue;
      const blocks = parseMarkdown(agent.contract);
      assert.ok(blocks.length > 0, `${pack}/${agent.name} renders`);
    }
  }
});

test('team model: coordinator first, then the core roles in order, then pack agents', () => {
  const m = teamModel(mock('agents.json'));
  assert.equal(m.lead.name, 'coordinator');
  assert.equal(m.lead.userInvocable, true);
  assert.deepEqual(m.specialists.map((a) => a.name), ROLE_ORDER.slice(1));
  assert.ok(m.packAgents.length > 0 && m.packAgents.every((a) => !a.core));
  assert.deepEqual(m.agents.slice(0, ROLE_ORDER.length).map((a) => a.name), ROLE_ORDER);
  assert.equal(m.lead.tierInfo.label, 'Standard');
  assert.ok(m.lead.tools.some((t) => t.label === 'Hand work to others'));
  assert.ok(m.lead.words > 0);
  assert.deepEqual(m.harnesses, ['copilot', 'kiro']);
  assert.ok(m.unused.agents.includes('coach'));
  assert.ok(m.dispatchBars.every((b, i, a) => i === 0 || a[i - 1].value >= b.value));
});

test('team model: a shadowed skill (two packs ship the same name) is reported and sorts last', () => {
  // Synthetic fixture, not the shared sample data: today's shipped packs have no real name
  // collision, but the model must still handle one correctly when a pack introduces it.
  const env = {
    notes: ['1 skill(s) not rendered because an earlier pack or core has the same name: example-org/review'],
    data: {
      packs: ['dev', 'example-org'],
      agents: [],
      skills: [
        { name: 'review', pack: 'dev', installed: true, description: 'Team review.' },
        { name: 'review', pack: 'example-org', installed: false, description: 'Example org review.' },
      ],
    },
  };
  const m = teamModel(env);
  assert.ok(m.notes.some((n) => /not rendered/.test(n)), 'shadowed skills are reported, not dropped');
  assert.equal(m.skills.at(-1).installed, false, 'not-installed skills sort last');
});

test('team model: Copilot and Kiro both render one agent file per role, so every role has a model slot in both', () => {
  const m = teamModel(mock('agents.json'));
  for (const name of ['coordinator', 'developer']) {
    const agent = m.agents.find((a) => a.name === name);
    for (const tool of ['copilot', 'kiro']) {
      assert.equal(toolAppliesTo(tool, name), true, `${tool}/${name}`);
      assert.equal(agent.toolModels.find((t) => t.tool === tool).applies, true, `${tool}/${name}`);
    }
  }
});

test('team model: a tier lists fallbacks, the first model the tool offers wins, and an agent model beats the tier', () => {
  const models = {
    modelMappings: { kiro: { deep: ['opus-x', 'sonnet-x'] }, copilot: { deep: 'gpt-x' } },
    available: { kiro: [{ id: 'sonnet-x', cost: '1.3x' }, 'haiku-x'] },
    agentModels: { qa: { copilot: 'own-x' } },
  };
  assert.deepEqual(resolveModel('kiro', 'planner', 'deep', models), { model: 'sonnet-x', source: 'tier', candidates: ['opus-x', 'sonnet-x'], skipped: ['opus-x'] });
  assert.equal(resolveModel('copilot', 'planner', 'deep', models).model, 'gpt-x', 'no declared list for copilot: the first model is used as is');
  assert.deepEqual(resolveModel('copilot', 'qa', 'deep', models), { model: 'own-x', source: 'agent', candidates: ['own-x'], skipped: [] });
  assert.equal(resolveModel('kiro', 'planner', 'light', models).model, null, 'nothing mapped: tool default');
  assert.equal(resolveModel('kiro', 'planner', 'deep', { ...models, available: { kiro: ['haiku-x'] } }).model, null, 'none offered: tool default');
  assert.deepEqual(parseModelList(' a, b ,a> c\n'), ['a', 'b', 'c']);
  assert.equal(formatModelList(['a', 'b']), 'a, b');
  assert.deepEqual(parseAvailable('# comment\nsonnet-x 1.3x\n\nhaiku-x\nhaiku-x 2x'), [{ id: 'sonnet-x', cost: '1.3x' }, { id: 'haiku-x' }]);
  assert.equal(formatAvailable([{ id: 'sonnet-x', cost: '1.3x' }, { id: 'haiku-x', cost: null }]), 'sonnet-x 1.3x\nhaiku-x');
});

test('team model: effective tier and model come from the models block; defaults when absent', () => {
  const m = teamModel(mock('agents.json'));
  assert.deepEqual(m.models.tierOverrides, {});
  assert.ok(m.models.presets.economy);
  const developer = m.agents.find((a) => a.name === 'developer');
  assert.equal(developer.effectiveTier, developer.defaultTier, 'no override: effective equals the pack default');
  assert.equal(developer.overridden, false);
  assert.deepEqual(developer.toolModels.map((t) => t.model), ['example-standard-model', 'example-standard-model'], 'Copilot standard comes from the chosen pack tier set; Kiro maps it to a model it offers');
  const noSet = teamModel({ data: { ...mock('agents.json').data, models: { ...mock('agents.json').data.models, tierSet: null } } });
  assert.equal(noSet.agents.find((a) => a.name === 'developer').toolModels[0].model, null, 'without the tier set, Copilot has no standard mapping (tool default)');
  assert.deepEqual(m.agents.find((a) => a.name === 'qa').toolModels.map((t) => [t.model, t.source]), [['example-review-model', 'agent'], ['example-standard-model', 'tier']]);
  assert.deepEqual(m.agents.find((a) => a.name === 'planner').toolModels.map((t) => [t.model, t.skipped]), [['example-strong-model', []], ['example-standard-model', ['example-strong-model']]], 'Kiro does not offer the first deep choice, so it falls back');

  const overridden = teamModel({ data: { ...mock('agents.json').data, models: { tierOverrides: { developer: 'deep' }, modelMappings: { copilot: { deep: 'gpt-5-example' } }, presets: {}, activePreset: null, tools: ['copilot', 'kiro'], tiers: ['light', 'standard', 'deep'], quotaSuggestion: null } } });
  const dev2 = overridden.agents.find((a) => a.name === 'developer');
  assert.equal(dev2.effectiveTier, 'deep');
  assert.equal(dev2.overridden, true);
  assert.equal(dev2.toolModels.find((t) => t.tool === 'copilot').model, 'gpt-5-example');
  assert.equal(dev2.toolModels.find((t) => t.tool === 'kiro').model, null);
});

test('team model: effectiveTier/effectiveModel helpers fall back the same way as core/config/models.mjs', () => {
  const models = { tierOverrides: { developer: 'deep' }, modelMappings: { copilot: { deep: 'gpt-5' } } };
  assert.equal(effectiveTier('developer', 'standard', models), 'deep');
  assert.equal(effectiveTier('qa', 'standard', models), 'standard');
  assert.equal(effectiveModel('copilot', 'deep', models), 'gpt-5');
  assert.equal(effectiveModel('copilot', 'light', models), null);
  assert.equal(effectiveModel('copilot', null, models), null);
});

test('team model: use is summed across tools or read for one tool; no audit means not measured', () => {
  const usage = { copilot: { dispatches: 5, selected: 1, loads: 0, sessions: 3 }, kiro: { dispatches: 1, selected: 0, loads: 0, sessions: 1 } };
  assert.deepEqual([usageModel(usage).sessions, usageModel(usage).dispatches], [4, 6]);
  assert.deepEqual([usageModel(usage, 'kiro').sessions, usageModel(usage, 'kiro').measured], [1, true]);
  assert.equal(usageModel({ copilot: usage.copilot }, 'kiro').measured, false);
  assert.equal(usageModel({}).measured, false);
  const first = teamModel(mock(join('firstrun', 'agents.json')));
  assert.equal(first.noAudit, true);
  assert.equal(first.measured, false);
  assert.equal(first.unused.agents.length, 0, 'nothing is called unused before it is measured');
  assert.equal(teamModel({ data: { agents: [], skills: [] } }).empty, true);
  assert.equal(firstSentence('Own the conversation. Use it first.'), 'Own the conversation.');
});

test('team model: `*` reaches every agent a preset does not name, pack agents included', () => {
  const models = { tierOverrides: { coordinator: 'standard', '*': 'light' } };
  assert.equal(effectiveTier('coordinator', 'deep', models), 'standard');
  assert.equal(effectiveTier('jira-expert', 'standard', models), 'light', 'an agent a pack brings follows the preset');
  assert.equal(effectiveTier('no-tier', null, models), 'light');
  assert.equal(baseTier('standard', models), 'light', 'picking the * tier again clears an agent override');
  assert.equal(baseTier('standard', {}), 'standard');
  const m = teamModel({ data: { ...mock('agents.json').data, models: { ...mock('agents.json').data.models, tierOverrides: { '*': 'deep' } } } });
  const packAgent = m.packAgents.find((a) => a.name === 'jira-expert');
  assert.equal(packAgent.effectiveTier, 'deep');
  assert.equal(packAgent.overridden, false, 'only an agent\'s own entry counts as its override');
  assert.equal(packAgent.baseTier, 'deep');
});

test('team model: presets are grouped built-in, per pack, then saved; pack sources explain what is missing', () => {
  const groups = presetGroups({
    presets: { balanced: {}, economy: {}, 'max-quality': {}, 'acme:careful': {}, mine: {} },
    packPresets: [{ id: 'acme:careful', title: 'Careful review', pack: 'acme' }],
  });
  assert.deepEqual(groups.map((g) => g.label), ['Built-in', 'From the acme pack', 'Saved by you']);
  assert.deepEqual(groups[1].options, [{ id: 'acme:careful', title: 'Careful review', deletable: false }]);
  assert.equal(groups[2].options[0].deletable, true);
  const notes = packSourceNotes({ packSources: [
    { pack: 'off', enabled: false, loads: true, ships: true },
    { pack: 'broken', enabled: true, loads: false, ships: true },
    { pack: 'bare', enabled: true, loads: true, ships: false },
    { pack: 'fine', enabled: true, loads: true, ships: true },
  ] });
  assert.deepEqual(notes.map((n) => n.pack), ['off', 'broken', 'bare']);
  assert.match(notes[2].text, /no models\.json/);
});
