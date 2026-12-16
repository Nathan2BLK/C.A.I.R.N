// Brain templates as creations: `cairn new brain-template` writes one into a pack, the pack offers it,
// `cairn init --template <id>` and the hub's Add a brain use it, and the brain it makes is a full Cairn brain.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { checkDraft } from '../core/author/check.mjs';
import { authorContext } from '../core/author/context.mjs';
import { parseZones, templateDraft, zoneLines } from '../core/author/brain-template.mjs';
import { listCreations, loadDraft, removeCreation, saveDraft } from '../core/author/save.mjs';
import { composeTemplate } from '../core/brain/templates/compose.mjs';
import { materializeTemplate } from '../core/brain/templates/materialize.mjs';
import { availableTemplateIds, packTemplates } from '../core/brain/templates/registry.mjs';
import { brainTemplatesView } from '../core/hub/brains.mjs';
import { failingFindings, lintVaultNotes } from '../core/brain/lint.mjs';
import { validatePack } from '../core/pack-source/validate.mjs';

const homeFor = (t) => {
  const root = mkdtempSync(join(tmpdir(), 'cairn-author-tpl-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, '.cairn');
  mkdirSync(home, { recursive: true });
  return { root, home };
};

const FINANCE = Object.freeze({
  id: 'finance',
  title: 'Finance brain',
  description: 'Household accounts, taxes and investments with their documents.',
  scope: 'Questions about bank accounts, tax returns, investments and their deadlines.',
  extends: 'base',
  zones: ['Accounts [sensitive]: bank accounts and statements (bank, account, statement)', 'Taxes [team]: returns, notices and deadlines (tax, return)', 'Investments: savings and funds (savings, fund)'],
});

test('author brain template: zone lines, labels, and the draft round trip', () => {
  const { zones, problems } = parseZones(FINANCE.zones);
  assert.deepEqual(problems, []);
  assert.deepEqual(zones.map((z) => [z.folder, z.defaults?.privacy ?? null, z.vocabulary[0]]), [['Accounts', 'red', 'bank'], ['Taxes', 'green', 'tax'], ['Investments', null, 'savings']]);
  assert.deepEqual(zoneLines(zones), ['Accounts [sensitive]: bank accounts and statements (bank, account, statement)', 'Taxes [team]: returns, notices and deadlines (tax, return)', 'Investments: savings and funds (savings, fund)']);
  assert.equal(parseZones(['no colon here']).problems.length, 1);
  assert.match(parseZones(['Bad [nope]: x']).problems[0], /\[private\], \[sensitive\], \[team\]/);
});

test('author brain template: checks catch a taken id, a base zone, a bad folder and missing fields', (t) => {
  const { home } = homeFor(t);
  const context = authorContext({ home });
  const target = { kind: 'pack', pack: 'my-team' };
  const clean = checkDraft({ kind: 'brain-template', draft: FINANCE, context, target });
  assert.equal(clean.ok, true, JSON.stringify(clean.findings));
  assert.match(clean.preview.content, /"schema": "cairn.brain-template\/1"/);
  const rules = (draft) => checkDraft({ kind: 'brain-template', draft: { ...FINANCE, ...draft }, context, target }).findings.filter((f) => f.severity === 'error').map((f) => f.rule);
  assert.ok(rules({ id: 'life' }).includes('name-taken'), 'a shipped id is taken');
  assert.ok(rules({ id: 'Finance' }).includes('template-id'));
  assert.ok(rules({ zones: ['Inbox: things to sort'] }).includes('template-zone-taken'));
  assert.ok(rules({ zones: ['A/B: slashes'] }).includes('template-zone-folder'));
  assert.ok(rules({ scope: '' }).includes('required'));
  assert.ok(rules({ extends: 'nope' }).includes('template-extends'));
  const personal = checkDraft({ kind: 'brain-template', draft: FINANCE, context, target: { kind: 'personal' } });
  assert.ok(personal.findings.some((f) => f.rule === 'target'), 'brain templates live in a pack');
});

test('author brain template: saved into a pack, offered by it, and the brain it makes is a full, clean Cairn brain', (t) => {
  const { root, home } = homeFor(t);
  const saved = saveDraft({ home, kind: 'brain-template', draft: FINANCE, target: { kind: 'pack', pack: 'my-team' } });
  assert.equal(saved.published.pack, 'my-team');
  assert.deepEqual(saved.next, ['cairn init --template finance --vault <new folder>']);
  const packDir = join(home, 'workshop', 'my-team');
  assert.equal(JSON.parse(readFileSync(join(packDir, 'pack.json'), 'utf8')).contributes.brainTemplates, 'brain-templates/');
  const strict = validatePack(packDir, { strict: true });
  assert.equal(strict.ok, true, JSON.stringify(strict.findings));

  assert.deepEqual(packTemplates({ home }).map(({ ref, pack }) => [ref, pack]), [['finance', 'my-team']]);
  assert.ok(availableTemplateIds({ home }).includes('finance'));
  const offered = brainTemplatesView({ home }).find((tpl) => tpl.id === 'finance');
  assert.equal(offered.pack, 'my-team');
  assert.equal(offered.usable, true);

  const composed = composeTemplate('finance', { home });
  assert.deepEqual(composed.findings, []);
  const vault = join(root, 'finance-vault');
  materializeTemplate(composed, vault, { owner: 'Test', record: true });
  for (const required of ['_brain/config.json', '_brain/card.json', 'AGENTS.md', 'Home.md', 'Inbox', 'Journal', 'Accounts/Accounts.md', 'Taxes/Taxes.md']) {
    assert.ok(existsSync(join(vault, required)), `${required} is in the new brain`);
  }
  assert.match(readFileSync(join(vault, 'Accounts', 'Accounts.md'), 'utf8'), /privacy: red/);
  assert.deepEqual(failingFindings(lintVaultNotes(vault)), []);

  // Edit keeps an index note the author changed; remove drops it and the pack's declaration.
  writeFileSync(join(packDir, 'brain-templates', 'finance', 'files', 'Taxes', 'Taxes.md'), `${readFileSync(join(packDir, 'brain-templates', 'finance', 'files', 'Taxes', 'Taxes.md'), 'utf8')}\nMy own words.\n`);
  const loaded = loadDraft({ home, kind: 'brain-template', name: 'finance', target: { kind: 'pack', pack: 'my-team' } });
  assert.deepEqual(loaded.draft.zones, FINANCE.zones);
  saveDraft({ home, kind: 'brain-template', draft: { ...loaded.draft, zones: [...FINANCE.zones.slice(1), 'Pensions: pension plans (pension)'] }, target: { kind: 'pack', pack: 'my-team' }, editing: 'finance' });
  assert.match(readFileSync(join(packDir, 'brain-templates', 'finance', 'files', 'Taxes', 'Taxes.md'), 'utf8'), /My own words/);
  assert.equal(existsSync(join(packDir, 'brain-templates', 'finance', 'files', 'Accounts')), false, 'a dropped zone leaves');
  assert.ok(existsSync(join(packDir, 'brain-templates', 'finance', 'files', 'Pensions', 'Pensions.md')));
  assert.deepEqual(listCreations({ home }).packs[0].items.map((i) => [i.kind, i.name]), [['brain-template', 'finance']]);
  removeCreation({ home, kind: 'brain-template', name: 'finance', target: { kind: 'pack', pack: 'my-team' } });
  assert.equal(JSON.parse(readFileSync(join(packDir, 'pack.json'), 'utf8')).contributes.brainTemplates, undefined);
  assert.deepEqual(packTemplates({ home }), []);
});

test('pack validate: a brain template must pass the template gate, use its folder name as id, and hold your own text', (t) => {
  const { root } = homeFor(t);
  const pack = join(root, 'tpl-pack');
  mkdirSync(join(pack, 'brain-templates', 'client', 'files', 'Deals'), { recursive: true });
  writeFileSync(join(pack, 'pack.json'), JSON.stringify({ schema: 'cairn.pack/2', name: 'tpl-pack', title: 'Templates', description: 'Brain templates.', cairn: '>=0.1', contributes: { brainTemplates: 'brain-templates/' } }));
  writeFileSync(join(pack, 'brain-templates', 'client', 'template.json'), JSON.stringify({ schema: 'cairn.brain-template/1', id: 'other', title: 'Client brain', description: 'Replace with what it holds.', version: '0.1.0', extends: 'base', zones: [{ folder: 'Deals', title: 'Deals', purpose: 'Deals.', colour: 'peach', vocabulary: ['deal'] }] }));
  writeFileSync(join(pack, 'brain-templates', 'client', 'files', 'Deals', 'Deals.md'), '---\nid: x\n---\n# Deals\n');
  const report = validatePack(pack);
  const rules = report.findings.map((f) => `${f.severity}:${f.rule}`);
  assert.ok(rules.includes('error:pack-brain-template'), JSON.stringify(report.findings));
  assert.ok(report.findings.some((f) => /its folder name/.test(f.message)));
  assert.ok(rules.includes('warn:placeholder-left'));
});
