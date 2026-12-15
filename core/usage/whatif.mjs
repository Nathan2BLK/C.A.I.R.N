// `cairn usage whatif`: the same Claude Code tokens, priced with another model. Claude Code rows of the
// usage ledger carry the tokens of each reply by kind (input, output, cache writes, cache reads) and the
// model that answered. When a pack model catalogue (or the user's offered list) gives a model a `price`
// block (per million tokens of each kind, one currency), the tokens are multiplied out for the model
// that ran and for the model asked about. Cairn ships no price: without one the answer is "no price".
// It is an estimate (list prices, no discount, subscription or batch rate), only for Claude Code rows,
// and never mixed with Copilot AIU or Kiro credits, which are counted apart and not priced.
import { PRICE_KINDS } from '../config/models.mjs';

export const WHATIF_SCHEMA = 'cairn.usage-whatif/1';
export const WHATIF_TOOL = 'claude-code';
export const WHATIF_METHOD = 'Estimate: tokens of each kind of the Claude Code ledger rows (input, output, cache writes, cache reads) times the per-million-token price that a model catalogue declares for the model; list prices, no discount, subscription or batch rate; not a bill.';
const DAY = 86_400_000;
// The ledger field of each price kind.
const ROW_FIELD = { input: 'input_tokens', output: 'output_tokens', cacheRead: 'cached', cacheWrite: 'cache_write_tokens' };
const DATED = /^-\d{8}$/;

const count = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
const zero = () => Object.fromEntries(PRICE_KINDS.map((kind) => [kind, 0]));
const money = (value) => Math.round(value * 10_000) / 10_000;

/** Tokens of a ledger row by price kind. */
export function rowTokens(row) {
  return Object.fromEntries(PRICE_KINDS.map((kind) => [kind, count(row[ROW_FIELD[kind]])]));
}

/** What `tokens` cost at `price` (per million tokens of each kind), in the price's currency. */
export function priceTokens(tokens, price) {
  return money(PRICE_KINDS.reduce((sum, kind) => sum + (tokens[kind] * price[kind]) / 1_000_000, 0));
}

/**
 * The price of a model id in a catalogue ([{ id, price? }]): the exact id, else a catalogue id the
 * model id extends with a release date (`claude-x-4-5` prices `claude-x-4-5-20250929`). Null without one.
 */
export function findPrice(model, catalogue = []) {
  const priced = catalogue.filter((item) => item?.price);
  const exact = priced.find(({ id }) => id === model);
  if (exact) return { id: exact.id, price: exact.price };
  const dated = priced.find(({ id }) => typeof model === 'string' && model.startsWith(id) && DATED.test(model.slice(id.length)));
  return dated ? { id: dated.id, price: dated.price } : null;
}

const addTokens = (into, tokens) => { for (const kind of PRICE_KINDS) into[kind] += tokens[kind]; };
const addCost = (into, currency, value) => { into[currency] = money((into[currency] ?? 0) + value); };

/**
 * @param {{ rows: object[], catalogue: Array<{id, price?}>, target?: {model: string, source: string, tier?: string}|null,
 *   days?: number, now?: Date }} options
 * `target` null compares every priced model of the catalogue instead of one.
 */
export function usageWhatif({ rows, catalogue = [], target = null, days = 30, now = new Date() }) {
  const since = new Date(now.getTime() - days * DAY);
  const inWindow = rows.filter((row) => new Date(row.ts).getTime() >= since.getTime());
  const claude = inWindow.filter((row) => row.tool === WHATIF_TOOL);
  const otherTools = {};
  for (const row of inWindow) if (row.tool !== WHATIF_TOOL) otherTools[row.tool] = (otherTools[row.tool] ?? 0) + 1;

  const tokens = zero();
  const models = new Map();
  for (const row of claude) {
    const own = rowTokens(row);
    addTokens(tokens, own);
    const entry = models.get(row.model) ?? { model: row.model, rows: 0, tokens: zero() };
    entry.rows += 1;
    addTokens(entry.tokens, own);
    models.set(row.model, entry);
  }
  const current = { cost: {}, pricedRows: 0, unpriced: { rows: 0, models: [] } };
  const byModel = [...models.values()].sort((a, b) => a.model.localeCompare(b.model)).map((entry) => {
    const found = findPrice(entry.model, catalogue);
    if (!found) {
      current.unpriced.rows += entry.rows;
      current.unpriced.models.push(entry.model);
      return { ...entry, priceOf: null, price: null, cost: null, note: 'no price' };
    }
    const cost = priceTokens(entry.tokens, found.price);
    current.pricedRows += entry.rows;
    addCost(current.cost, found.price.currency, cost);
    return { ...entry, priceOf: found.id, price: found.price, cost };
  });

  const scenario = (model, extra = {}) => {
    const found = findPrice(model, catalogue);
    if (!found) return { model, ...extra, price: null, cost: null, note: 'no price' };
    const cost = priceTokens(tokens, found.price);
    const currency = found.price.currency;
    // A difference only when every row of the window is priced, in the same currency.
    const comparable = current.unpriced.rows === 0 && Object.keys(current.cost).length === 1 && current.cost[currency] !== undefined;
    return {
      model, ...extra, priceOf: found.id, price: found.price, cost, currency,
      difference: comparable ? money(cost - current.cost[currency]) : null,
      ...(comparable ? {} : { differenceNote: current.unpriced.rows ? `${current.unpriced.rows} row(s) ran on a model without a price` : 'the current cost is in another currency' }),
    };
  };
  const scenarios = target
    ? [scenario(target.model, { source: target.source, ...(target.tier ? { tier: target.tier } : {}) })]
    : catalogue.filter((item) => item?.price).map(({ id }) => scenario(id, { source: 'catalogue' }));

  return {
    schema: WHATIF_SCHEMA,
    estimate: true,
    method: WHATIF_METHOD,
    tool: WHATIF_TOOL,
    unit: 'token',
    days,
    since: since.toISOString(),
    rows: claude.length,
    sessions: new Set(claude.map((row) => row.parent_session_id ?? row.session_id)).size,
    tokens,
    current: { byModel, ...current },
    target: target ?? null,
    scenarios,
    pricedModels: catalogue.filter((item) => item?.price).map(({ id }) => id),
    excluded: { otherTools, note: 'Copilot AIU, Kiro credits and other tools are not priced here and never added to these tokens.' },
  };
}

const amount = (cost, currency) => `${cost.toFixed(2)} ${currency}`;
const costs = (map) => Object.entries(map).map(([currency, cost]) => amount(cost, currency)).join(' + ') || 'none';

export function formatWhatif(result) {
  const t = result.tokens;
  const lines = [
    `What if, Claude Code, last ${result.days} day(s) (estimate): ${result.rows} reply(ies) in ${result.sessions} session(s); tokens: input ${t.input}, output ${t.output}, cache writes ${t.cacheWrite}, cache reads ${t.cacheRead}.`,
  ];
  if (result.rows === 0) lines.push('No Claude Code row in the window (cairn usage collect reads Claude Code transcripts).');
  for (const entry of result.current.byModel) {
    lines.push(`  ran on ${entry.model}: ${entry.rows} reply(ies), ${entry.cost === null ? 'no price' : `${amount(entry.cost, entry.price.currency)}${entry.priceOf !== entry.model ? ` (price of ${entry.priceOf})` : ''}`}`);
  }
  if (result.rows > 0) lines.push(`Current estimate: ${costs(result.current.cost)}${result.current.unpriced.rows ? `; ${result.current.unpriced.rows} reply(ies) without a price (${result.current.unpriced.models.join(', ')})` : ''}.`);
  if (result.scenarios.length === 0) lines.push('No model of the catalogue has a price: add a price block to a model catalogue (docs/SPEC.md, Model catalogues) to compare.');
  for (const item of result.scenarios) {
    const via = item.source === 'tier' ? ` (tier ${item.tier})` : '';
    if (item.cost === null) { lines.push(`Same tokens on ${item.model}${via}: no price.`); continue; }
    const diff = item.difference === null ? `; no difference shown: ${item.differenceNote}` : `; ${item.difference >= 0 ? '+' : ''}${item.difference.toFixed(2)} ${item.currency} against the current estimate`;
    lines.push(`Same tokens on ${item.model}${via}: ${amount(item.cost, item.currency)}${item.priceOf !== item.model ? ` (price of ${item.priceOf})` : ''}${diff}.`);
  }
  const others = Object.entries(result.excluded.otherTools);
  if (others.length) lines.push(`Not priced, never mixed in: ${others.map(([tool, n]) => `${tool} ${n} row(s)`).join(', ')}.`);
  lines.push(`Method: ${result.method}`);
  return `${lines.join('\n')}\n`;
}
