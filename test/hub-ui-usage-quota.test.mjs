import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { quotaView } from '../core/usage/quota.mjs';
import { validateUsage } from '../core/hub/settings.mjs';
import { cardModel, fmtCredits, manualPatch, quotaCards } from '../hub/ui/components/usage-quota-model.mjs';

const NOW = new Date('2026-12-08T12:00:00Z');
const row = (tool, ts, cost) => ({ tool, session_id: 's', ts, model: 'm', cost_native: cost, unit: tool === 'copilot' ? 'nano_aiu' : 'credit' });
const kiro = { used: 0.91, limit: 50, reset: '2027-01-01T00:00:00.000Z', overageRate: 0.04, overageCap: 10000, currentOverages: 0, currency: 'USD', fetchedAt: '2026-12-08T11:00:00.000Z' };
const view = (usage, rows = [row('copilot', '2026-12-05T10:00:00Z', 21241e9), row('kiro', '2026-12-08T11:30:00Z', 0.02)]) => quotaView({ rows, now: NOW, usage: validateUsage(usage), kiro });

test('quota cards: one per tool, Copilot first, nothing when the server has no quota block', () => {
  assert.deepEqual(quotaCards(undefined), []);
  const cards = quotaCards(view({}), NOW);
  assert.deepEqual(cards.map((card) => card.tool), ['copilot', 'kiro']);
});

test('without a known Copilot quota the card shows used and pace only, and invites to enter it', () => {
  const card = cardModel(view({}).copilot, 'copilot', NOW);
  assert.equal(card.needsQuota, true);
  assert.equal(card.limitText, null);
  assert.equal(card.pctText, null);
  assert.equal(card.bar, null);
  assert.equal(card.level.word, 'No quota known');
  assert.equal(card.moneyText, null, 'no money without a rate');
  assert.match(card.summary, /no quota known, so no percentage/);
  assert.equal(card.github.enabled, false);
  assert.equal(card.resetText, '1 Jan 2027 · in 24 days');
});

test('with an entered quota: bar, projection level in words, money only in the entered currency', () => {
  const card = cardModel(view({ copilot: { entitlement: 50000, resetDate: '2027-01-01', rate: { amount: 0.01, currency: 'EUR' } } }).copilot, 'copilot', NOW);
  assert.equal(card.usedText, '21,241');
  assert.equal(card.limitText, '50,000');
  assert.equal(card.pctText, '42%');
  assert.equal(card.levelKey, 'red');
  assert.equal(card.level.word, 'Projected over the quota');
  assert.equal(card.level.tone, 'error');
  assert.ok(card.bar.projection === 100 && card.bar.limit < 100, 'a projection over the limit stays inside the bar');
  assert.match(card.moneyText, /€212\.41 so far/);
  assert.equal(card.limitSource, 'entered by you');
  assert.equal(card.form.entitlement, 50000);
  assert.equal(card.form.resetDate, '2027-01-01');
});

test('levels map to a tone and a word, never colour alone', () => {
  const base = view({ copilot: { entitlement: 50000 } }).copilot;
  assert.equal(cardModel({ ...base, level: 'early', lowConfidence: true, pct: 0.04 }, 'copilot', NOW).level.word, 'Too early to project');
  assert.match(cardModel({ ...base, level: 'early', lowConfidence: true, pct: 0.04 }, 'copilot', NOW).projectionText, /low confidence: first 2 days of the cycle/);
  assert.equal(cardModel({ ...base, level: 'ok', pct: 0.1 }, 'copilot', NOW).level.word, 'On track');
  assert.equal(cardModel({ ...base, level: 'orange', pct: 0.5 }, 'copilot', NOW).level.tone, 'attention');
  assert.equal(cardModel({ ...base, level: 'red', pct: 1.2 }, 'copilot', NOW).level.word, 'Over the quota');
});

test('Kiro card: exact used from Kiro, credits since its refresh, overage at Kiro’s rate', () => {
  const card = cardModel(view({}).kiro, 'kiro', NOW);
  assert.equal(card.usedText, '0.93');
  assert.equal(card.limitText, '50');
  assert.match(card.reportedText, /0\.91 Kiro credits, read from Kiro/);
  assert.match(card.recentText, /0\.02 Kiro credits recorded on this laptop/);
  assert.match(card.overageText, /US\$0\.04 per credit/);
  assert.equal(card.github, undefined);
});

test('the manual form becomes a validated settings patch', () => {
  assert.deepEqual(manualPatch({ entitlement: '50,000', resetDate: '2027-01-01', rateAmount: '0,01', rateCurrency: 'eur' }), { entitlement: 50000, resetDate: '2027-01-01', rate: { amount: 0.01, currency: 'EUR' } });
  assert.deepEqual(manualPatch({ entitlement: '', resetDate: '', rateAmount: '' }), { entitlement: null, resetDay: null, rate: null });
  assert.throws(() => manualPatch({ entitlement: '-5' }), /above 0/);
  assert.throws(() => manualPatch({ entitlement: '100', rateAmount: '0.01', rateCurrency: 'euro' }), /three letters/);
  assert.equal(fmtCredits(0.021549), '0.02');
  assert.equal(fmtCredits(18.42), '18.4');
});

test('the quota component has no inline style and every uqq- class it uses is styled', () => {
  const component = readFileSync(fileURLToPath(new URL('../hub/ui/components/usage-quota.mjs', import.meta.url)), 'utf8');
  const css = readFileSync(fileURLToPath(new URL('../hub/ui/styles/screens/usage-quota.css', import.meta.url)), 'utf8');
  assert.doesNotMatch(component, /\bstyle=/);
  assert.doesNotMatch(component, /\bon[a-z]+="/);
  for (const [name] of component.matchAll(/uqq-[a-z-]+/g)) {
    if (/^uqq-(copilot|kiro)-/.test(name)) continue; // element ids
    assert.match(css, new RegExp(`\\.${name}\\b`), `${name} is styled`);
  }
});
