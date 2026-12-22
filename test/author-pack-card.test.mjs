// A pack as a creation carries its card (card.json): written from the form or the coach's draft, checked by
// the code that shows it, changed without losing what the form does not ask, compared with what the pack holds.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { templateDraft } from '../core/author/brain-template.mjs';
import { cardDraft, declaredCard, needLines, parseNeeds } from '../core/author/pack-card.mjs';
import { AuthorError, listCreations, loadDraft, planSave, saveDraft } from '../core/author/save.mjs';
import { readDeclaredCard } from '../core/pack-source/card.mjs';

const homeFor = (t) => {
  const root = mkdtempSync(join(tmpdir(), 'cairn-author-packcard-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, '.cairn');
  mkdirSync(home, { recursive: true });
  return home;
};
const readJson = (...path) => JSON.parse(readFileSync(join(...path), 'utf8'));
const KIT = Object.freeze({
  id: 'review-kit', title: 'Review kit', description: 'A reviewer and its checks.', audience: 'Teams that review their own changes.', data: 'internal',
  network: ['api.github.com'], technologies: ['Node.js [program]: runs the checks (https://nodejs.org)', 'GitHub [account, optional]: reads the pull requests'],
});
const AGENT = Object.freeze({
  name: 'change-reviewer', description: 'Review a change without editing it. Use when a change is ready.', roster: 'reviews a change. Use when a change is ready.',
  tier: 'standard', tools: ['read', 'search'], purpose: 'You review changes.', workflow: ['Read the change.'], output: ['Findings with file and line.'],
});
const errors = (plan) => plan.check.findings.filter(({ severity }) => severity === 'error').map(({ rule, field }) => `${rule}:${field}`);

test('pack card draft: need lines both ways, with the id Cairn measures for a program it knows', () => {
  const { technologies, problems } = parseNeeds([...KIT.technologies, 'Billing <acme-billing>: sends invoices']);
  assert.deepEqual(problems, []);
  assert.deepEqual(technologies.map(({ id, kind, optional }) => [id, kind, optional ?? false]), [['node', 'program', false], ['github', 'account', true], ['acme-billing', 'app', false]]);
  assert.deepEqual(parseNeeds(needLines(technologies)).technologies, technologies);
  for (const line of ['no reason', 'Thing [robot]: x', 'Thing [app, program]: x']) assert.equal(parseNeeds([line]).problems.length, 1, line);
  assert.equal(declaredCard({ id: 'x' }), null, 'nothing said, no card.json');
  assert.equal(declaredCard({ network: ['none'] }).network, 'none');
  assert.deepEqual(cardDraft(declaredCard(KIT)), { audience: KIT.audience, data: 'internal', network: KIT.network, technologies: KIT.technologies });
});

test('pack card: a new pack is saved with a card.json the card reader accepts', (t) => {
  const home = homeFor(t);
  const saved = saveDraft({ home, kind: 'pack', draft: KIT });
  const card = readDeclaredCard(saved.target.dir);
  assert.deepEqual(card.findings, []);
  assert.equal(card.declared.audience, KIT.audience);
  assert.equal(card.declared.technologies.length, 2);
  assert.ok(saved.writes.some(({ path }) => path.endsWith('card.json')));
  assert.ok(saved.check.card.rows.some(({ label, value }) => label === 'Needs' && value === 'GitHub (account, optional): reads the pull requests'));
  assert.equal(listCreations({ home }).packs[0].card, true);
});

test('pack card: a field the card would drop is an error here, on the field to fix', (t) => {
  const home = homeFor(t);
  const plan = (change) => planSave({ home, kind: 'pack', draft: { ...KIT, ...change } });
  assert.deepEqual(errors(plan({ data: 'secret' })), ['card-shape:data']);
  assert.deepEqual(errors(plan({ network: ['https://api.github.com/x'] })), ['card-shape:network']);
  assert.deepEqual(errors(plan({ network: ['none', 'a.com'] })), ['card-shape:network']);
  assert.deepEqual(errors(plan({ technologies: ['nope'] })), ['card-need-line:technologies']);
  assert.deepEqual(errors(plan({ technologies: ['Jira [app]: a', 'Jira [app]: b'] })), ['card-shape:technologies']);
  const token = ['gh', 'p_', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join('');
  assert.ok(errors(plan({ audience: `Use ${token}` })).includes('card-secret:audience'));
});

test('pack card: changing a pack keeps its id, its contents and what the form does not ask', (t) => {
  const home = homeFor(t);
  const { dir } = saveDraft({ home, kind: 'pack', draft: KIT }).target;
  const empty = saveDraft({ home, kind: 'pack', editing: 'review-kit', draft: { ...KIT, audience: 'Everyone.' } });
  assert.equal(empty.published, null, 'an empty pack is not turned on');
  saveDraft({ home, kind: 'agent', draft: AGENT, target: { kind: 'pack', pack: 'review-kit' } });
  writeFileSync(join(dir, 'card.json'), JSON.stringify({ ...readJson(dir, 'card.json'), summary: 'By hand.', 'x-owner': 'me' }));
  const loaded = loadDraft({ home, kind: 'pack', name: 'review-kit' });
  assert.equal(loaded.draft.audience, 'Everyone.');
  const saved = saveDraft({ home, kind: 'pack', editing: loaded.editing, draft: { ...loaded.draft, title: 'Kit', network: ['none'] } });
  assert.equal(saved.published.action, 'updated');
  assert.ok(saved.check.card.rows.some(({ label, value }) => label === 'Holds' && value === '1 agent'));
  const manifest = readJson(dir, 'pack.json');
  assert.deepEqual([manifest.title, manifest.contributes.agents], ['Kit', 'agents.json']);
  const card = readJson(dir, 'card.json');
  assert.deepEqual([card.summary, card['x-owner'], card.network], ['By hand.', 'me', 'none']);

  assert.deepEqual(errors(planSave({ home, kind: 'pack', editing: 'review-kit', draft: { ...KIT, id: 'other' } })), ['pack-id:id']);
  assert.throws(() => loadDraft({ home, kind: 'pack', name: 'core' }), AuthorError);
  assert.throws(() => loadDraft({ home, kind: 'pack', name: '../review-kit' }), AuthorError);
});

test('pack card: emptied, it is removed; an MCP host the card denies is a warning', (t) => {
  const home = homeFor(t);
  const { dir } = saveDraft({ home, kind: 'pack', draft: KIT }).target;
  mkdirSync(join(dir, 'mcp'));
  writeFileSync(join(dir, 'mcp', 'docs.json'), JSON.stringify({ name: 'docs', purpose: 'Docs for tests.', managed: false, transport: 'http', url: 'https://mcp.example.com/mcp', configure: 'By hand.', harnesses: ['copilot'] }));
  writeFileSync(join(dir, 'pack.json'), JSON.stringify({ ...readJson(dir, 'pack.json'), contributes: { mcp: 'mcp/' } }));
  const denied = planSave({ home, kind: 'pack', editing: 'review-kit', draft: { ...KIT, network: ['none'] } });
  assert.ok(denied.check.findings.some(({ rule, field, severity }) => rule === 'card-network-mismatch' && field === 'network' && severity === 'warn'), JSON.stringify(denied.check));
  saveDraft({ home, kind: 'pack', editing: 'review-kit', publish: false, draft: { id: 'review-kit', title: 'Kit', description: 'x y z' } });
  assert.equal(existsSync(join(dir, 'card.json')), false);
});

test('brain template: note types, the card it makes, the red-brain note, and hand-made parts kept on a change', (t) => {
  const home = homeFor(t);
  const target = { kind: 'pack', pack: 'my-team' };
  const draft = { id: 'project', title: 'Project', description: 'One project.', scope: 'Questions about one project.', extends: 'base',
    zones: ['Choices [team] {decision, gotcha}: what was chosen (choice, choix)', 'People [sensitive]: who is who (people, gens)'] };
  const saved = saveDraft({ home, kind: 'brain-template', draft, target });
  assert.ok(saved.check.card.rows.some(({ label, value }) => label === 'Zone Choices' && value === 'what was chosen. Holds decision, gotcha notes.'));
  assert.ok(saved.check.findings.some(({ rule, message }) => rule === 'template-brain-red' && message.includes('People')));
  const file = join(saved.target.dir, 'brain-templates', 'project', 'template.json');
  const manifest = readJson(file);
  assert.deepEqual(manifest.zones[0].types, ['decision', 'gotcha']);
  assert.deepEqual(templateDraft(manifest).zones, draft.zones);
  Object.assign(manifest, { version: '1.4.0' });
  Object.assign(manifest.zones[0], { title: 'What we chose', colour: 'teal', roles: ['work'], defaults: { classification: 'public', privacy: 'green' } });
  writeFileSync(file, JSON.stringify(manifest));
  const loaded = loadDraft({ home, kind: 'brain-template', name: 'project', target });
  saveDraft({ home, kind: 'brain-template', editing: 'project', target, draft: { ...loaded.draft, title: 'Projects', zones: [...loaded.draft.zones, 'Later: ideas for later (idea)'] } });
  const after = readJson(file);
  assert.deepEqual([after.title, after.version, after.zones.length], ['Projects', '1.4.0', 3]);
  assert.deepEqual(after.zones[0], manifest.zones[0]);
  const bad = planSave({ home, kind: 'brain-template', target, draft: { ...draft, id: 'other', zones: ['A {nope}: x'] } });
  assert.deepEqual(errors(bad), ['template-zone-line:zones']);
});
