// View model for the quota cards (GET /api/usage `quota`). Pure: no DOM, no API calls, so it is
// testable in Node (test/hub-ui-usage-quota.test.mjs). Copilot and Kiro stay separate cards; their credits are never added together.
import { unitWord, toolSeries, toolName } from '../lib/model-tools.mjs';
import { fmtDate, LOCALE, plural, relTime } from '../lib/format.mjs';
import { calendarSummary } from '../lib/forecast-days.mjs';

const nf = (digits) => new Intl.NumberFormat(LOCALE, { minimumFractionDigits: digits, maximumFractionDigits: digits });
const DAY = 86400000;

/** Credits with as many decimals as their size needs (0.91, 18.4, 21,241). */
export function fmtCredits(value) {
  if (value === null || value === undefined || Number.isNaN(value)) return '–';
  const abs = Math.abs(value);
  return nf(abs >= 100 || Number.isInteger(value) ? 0 : abs >= 10 ? 1 : 2).format(value);
}

export function fmtMoney(amount, currency) {
  if (amount === null || amount === undefined) return '–';
  try {
    return new Intl.NumberFormat(LOCALE, { style: 'currency', currency, maximumFractionDigits: 2 }).format(amount);
  } catch {
    return `${nf(2).format(amount)} ${currency}`;
  }
}

const pctText = (ratio) => (ratio === null || ratio === undefined ? '–' : `${Math.round(ratio * 100)}%`);
const dateText = (iso) => fmtDate(iso, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

// Level words and tones. Orange uses the "needs you" colour, red the error colour; both carry a word.
export const LEVELS = {
  ok: { tone: 'ok', word: 'On track', icon: 'check' },
  orange: { tone: 'attention', word: 'Projected above 80%', icon: 'pulse' },
  red: { tone: 'error', word: 'Projected over the quota', icon: 'cross' },
  over: { tone: 'error', word: 'Over the quota', icon: 'cross' },
  early: { tone: 'neutral', word: 'Too early to project', icon: 'clock' },
  unknown: { tone: 'neutral', word: 'No quota known', icon: 'info' },
};

const SOURCE_TEXT = {
  github: 'from GitHub',
  kiro: 'from Kiro',
  'user-entered': 'entered by you',
  default: 'assumed',
};

function levelOf(q) {
  if (q.level === 'red' && q.pct !== null && q.pct > 1) return LEVELS.over;
  return LEVELS[q.level] ?? LEVELS.unknown;
}

/** The YYYY-MM-DD of the next reset, for the date field (UTC). */
export function nextResetDate(q) {
  return q && q.reset ? String(q.reset).slice(0, 10) : '';
}

/**
 * One card model per tool. `quota` may be missing (older hub server). `sources` (optional) = the usage
 * records of the tools found on this laptop, in screen order: only those get a card, so a laptop without
 * Kiro never sees a Kiro card. A tool without a quota block (Claude Code) gets a card that says so.
 */
export function quotaCards(quota, now = new Date(), { sources = null, names = {} } = {}) {
  if (!quota) return [];
  const list = sources || ['copilot', 'kiro'];
  return list.map((tool) => (quota[tool] ? cardModel(quota[tool], tool, now, names[tool], quota.calendar) : noQuotaCard(tool, names[tool]))).filter(Boolean);
}

const NO_QUOTA = {
  'claude-code': 'Claude Code does not write its plan limit on this computer, so Cairn shows the tokens it read from the session files and no percentage. Check your plan’s limits in Claude Code with /usage.',
};
function noQuotaCard(tool, name) {
  return { tool, title: name || tool, available: false, reason: NO_QUOTA[tool] || `Cairn cannot read a quota for ${name || tool} yet.` };
}

export function cardModel(q, tool, now = new Date(), name = null, calendar = null) {
  if (!q) return null;
  const title = name || toolName(tool);
  if (!q.available) {
    return { tool, title, available: false, reason: tool === 'kiro'
      ? 'Kiro has not recorded any usage on this laptop yet. Open Kiro once: it records its limit and reset date, and Cairn reads them from there.'
      : `${name || 'GitHub Copilot'} has not recorded any usage on this laptop yet.` };
  }
  const level = levelOf(q);
  const daysLeft = Math.max(0, Math.ceil((new Date(q.reset) - now) / DAY));
  const limited = q.limit !== null && q.limit !== undefined;
  const clamp = (value) => Math.max(0, Math.min(100, value));
  const scale = limited ? Math.max(q.limit, q.projection || 0, q.used || 0) : null;
  const w = unitWord(q.unit, tool); // one word per tool (lib/model-tools.mjs): AIU for GitHub Copilot, Kiro credits
  const card = {
    tool,
    title,
    unitWord: w,
    series: toolSeries(tool),
    available: true,
    level,
    levelKey: q.level,
    needsQuota: !!q.needsQuota,
    usedText: fmtCredits(q.used),
    limitText: limited ? fmtCredits(q.limit) : null,
    pctText: limited ? pctText(q.pct) : null,
    // Bar in % of the widest of limit, projection and used, so a projection over the limit stays visible.
    bar: limited ? {
      used: clamp((q.used / scale) * 100),
      projection: clamp((q.projection / scale) * 100),
      orange: clamp(((q.limit * 0.8) / scale) * 100),
      limit: clamp((q.limit / scale) * 100),
    } : null,
    resetText: `${dateText(q.reset)} · ${daysLeft === 0 ? 'today' : `in ${plural(daysLeft, 'day')}`}`,
    resetSource: SOURCE_TEXT[q.source && q.source.reset] || null,
    limitSource: limited ? SOURCE_TEXT[q.source && q.source.limit] || null : null,
    paceText: `${fmtCredits(q.pacePerDay)} ${w}/${q.workdays ? 'working day' : 'day'}`,
    // Days you said you do not work, left out of the pace and the projection (Settings › Usage forecast).
    daysOffText: q.workdays ? `${calendarSummary(calendar) || 'Leaves out the days you set'}: about ${plural(Math.round(q.workdays.left), 'working day')} left before the reset, ${plural(Math.round(q.workdays.skippedLeft), 'day')} off` : null,
    projectionText: `${fmtCredits(q.projection)} ${w}${limited ? ` · ${pctText(q.projectionPct)} of the quota` : ''}${q.lowConfidence ? ' (low confidence: first 2 days of the cycle)' : ''}`,
    moneyText: q.money ? `${fmtMoney(q.money.used, q.money.currency)} so far · ${fmtMoney(q.money.projection, q.money.currency)} projected (${fmtMoney(q.money.perCredit, q.money.currency)} per credit, your rate)` : null,
    recentText: q.recent && q.recent.credits > 0 ? `includes ${fmtCredits(q.recent.credits)} ${w} recorded on this laptop since ${relTime(q.recent.since, now)}` : null,
    reportedText: q.usedReported !== null && q.usedReported !== undefined ? `${fmtCredits(q.usedReported)} ${w}, read from ${tool === 'copilot' ? 'GitHub' : 'Kiro'}${q.freshness && q.freshness.fetchedAt ? ` ${relTime(q.freshness.fetchedAt, now)}` : ''}` : null,
    overageText: q.overage && q.overage.perCredit !== null ? `Beyond the limit Kiro charges ${fmtMoney(q.overage.perCredit, q.overage.currency)} per credit${q.overage.cap ? ` (cap ${fmtCredits(q.overage.cap)} ${w})` : ''}${q.overage.projectedCharge > 0 ? `; at this pace about ${fmtMoney(q.overage.projectedCharge, q.overage.currency)} this cycle` : ''}.` : null,
    freshnessAt: (q.freshness && (q.freshness.asOf || q.freshness.ledgerUpdated)) || undefined,
    notes: q.notes || [],
    rate: q.rate || null,
    summary: limited
      ? `${title}: ${fmtCredits(q.used)} of ${fmtCredits(q.limit)} ${w} used (${pctText(q.pct)}). Projected ${fmtCredits(q.projection)} by the reset on ${dateText(q.reset)}: ${level.word}.`
      : `${title}: ${fmtCredits(q.used)} ${w} used this cycle, ${fmtCredits(q.pacePerDay)} per day; no quota known, so no percentage.`,
  };
  if (tool === 'copilot') {
    const github = q.github || { enabled: false };
    const attempt = github.lastAttempt;
    card.github = {
      enabled: !!github.enabled,
      grantedText: github.grantedAt ? `on since ${dateText(github.grantedAt)}` : null,
      lastFetchText: github.lastSuccessAt ? `last fetched ${relTime(github.lastSuccessAt, now)}` : 'not fetched yet',
      lastError: attempt && !attempt.ok ? attempt.error : null,
      inUse: !!(q.source && q.source.limit === 'github'),
    };
    card.form = { entitlement: q.source && q.source.limit === 'user-entered' ? q.limit : null, resetDate: q.source && q.source.reset === 'user-entered' ? nextResetDate(q) : '' };
  }
  return card;
}

/** Form values -> the usage.copilot patch for PUT /api/settings; throws a plain-language error. */
export function manualPatch({ entitlement, resetDate, rateAmount, rateCurrency }) {
  const patch = {};
  const quota = String(entitlement ?? '').trim();
  if (quota === '') patch.entitlement = null;
  else {
    const value = Number(quota.replace(/[\s,]/g, ''));
    if (!Number.isFinite(value) || value <= 0) throw new Error('The monthly quota must be a number of credits above 0.');
    patch.entitlement = value;
  }
  if (resetDate) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(resetDate)) throw new Error('Pick the next reset date.');
    patch.resetDate = resetDate;
  } else patch.resetDay = null;
  const amount = String(rateAmount ?? '').trim();
  if (amount === '') patch.rate = null;
  else {
    const value = Number(amount.replace(',', '.'));
    if (!Number.isFinite(value) || value <= 0) throw new Error('The rate must be an amount above 0 per credit.');
    const currency = String(rateCurrency || '').trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) throw new Error('Give the currency as three letters, such as EUR.');
    patch.rate = { amount: value, currency };
  }
  return patch;
}
