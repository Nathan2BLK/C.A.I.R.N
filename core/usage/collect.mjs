import { collectCopilot } from './copilot.mjs';
import { readSessionStore, sessionInfo, sessionStorePathFor, SESSION_STORE_SOURCE } from './copilot-store.mjs';
import { collectKiro } from './kiro.mjs';
import { crewUsageRows, kiroCrewHome } from './kiro-crew.mjs';
import { collectClaudeCode } from './claude-code.mjs';
import { appendLedger, readLedger, removeLedgerRows } from './ledger.mjs';

// A copy of a store call: same model and cost, written within this window.
const SAME_CALL_MS = 2 * 60000;

const isLegacyCopilot = (row) => row.tool === 'copilot' && row.source !== SESSION_STORE_SOURCE;
// One model call as events.jsonl records it. A forked or resumed session replays its parent's
// events with the same timestamps, so the same call shows up in several session folders.
export const legacyCallKey = (row) => `${row.ts}\u0000${row.model}\u0000${row.cost_native}\u0000${row.unit}`;

function storeIndex(rows) {
  const index = new Map();
  for (const row of rows) {
    const key = `${row.model}\u0000${row.cost_native}`;
    if (!index.has(key)) index.set(key, []);
    index.get(key).push(new Date(row.ts).getTime());
  }
  return (row) => (index.get(`${row.model}\u0000${row.cost_native}`) ?? []).some((time) => Math.abs(time - new Date(row.ts).getTime()) <= SAME_CALL_MS);
}

// The session that keeps a call recorded in several folders: the one created first (the parent;
// workspace.yaml created_at), then the smallest id. Deterministic, so collecting again keeps the
// same copy. A session without a created_at comes after every dated one.
function owners(rows, created) {
  const rank = (id) => [created(id) ?? '\uffff', id];
  const before = (a, b) => {
    const [ca, ia] = rank(a);
    const [cb, ib] = rank(b);
    return ca < cb || (ca === cb && ia < ib);
  };
  const owner = new Map();
  for (const row of rows) {
    const key = legacyCallKey(row);
    if (!owner.has(key) || before(row.session_id, owner.get(key))) owner.set(key, row.session_id);
  }
  return owner;
}

/**
 * Reads usage rows and appends the new ones to the ledger. Idempotent.
 * Copilot: session-store.db (one exact row per model call, every surface) is the primary source.
 * events.jsonl is read only for sessions the store does not cover (the notes say why), without the
 * copies of calls a forked session replays from its parent. A session counts as covered when the live
 * store has it OR the ledger already holds session-store rows for it, so a store that later goes
 * missing, unreadable or changes schema never brings its sessions back from events.jsonl.
 * Ledger rows an earlier collect took from events.jsonl are removed (backup kept) when the store covers
 * their call, when they copy a store call, or when they copy another events.jsonl row: a call is never
 * counted twice. A null root is not read. One writer at a time: run collects one after the other.
 * Kiro: messages.jsonl of the sessions Kiro still holds, plus Kiro Crew's own log (kiroCrewRoot, default
 * CAIRN_KIRO_CREW or the crew folder beside the Kiro sessions folder) for the specialist runs whose
 * session folder Kiro Crew already deleted, adding only the credits the ledger lacks (core/usage/kiro-crew.mjs).
 */
export function collectUsage({ copilotRoot, kiroRoot, kiroCrewRoot, claudeRoot = null, ledgerPath, since = new Date(0), copilotStore, now = new Date() }) {
  const notes = [];
  const storePath = copilotStore ?? (copilotRoot ? sessionStorePathFor(copilotRoot) : null);
  let store = { exists: false, path: storePath, rows: [], sessions: new Map(), skipped: 0 };
  if (storePath) {
    try {
      store = readSessionStore({ path: storePath, sessionStateRoot: copilotRoot });
    } catch (error) {
      store = { exists: true, path: storePath, rows: [], sessions: new Map(), skipped: 0, error: error.message };
    }
  }
  const ledgerRows = ledgerPath ? readLedger(ledgerPath) : [];
  const collectedFromStore = ledgerRows.filter((row) => row.tool === 'copilot' && row.source === SESSION_STORE_SOURCE);
  // first store call per session: the live store and the store rows already in the ledger.
  const first = new Map();
  for (const [id, session] of store.sessions) first.set(id, session.first);
  for (const row of collectedFromStore) if (!first.has(row.session_id) || row.ts < first.get(row.session_id)) first.set(row.session_id, row.ts);
  const fromLedgerOnly = [...first.keys()].filter((id) => !store.sessions.has(id)).length;
  const unavailable = store.error ? `could not be read (${store.error})` : storePath && !store.exists && copilotRoot ? 'is missing' : null;
  if (unavailable) {
    notes.push(`session-store.db ${unavailable}; Copilot usage for other sessions comes from events.jsonl, which can lag or miss calls`);
    if (fromLedgerOnly > 0) notes.push(`${fromLedgerOnly} session(s) already collected from session-store.db keep their rows; their newer calls are not collected until the store is readable again`);
  }
  if (store.skipped > 0) notes.push(`${store.skipped} session-store.db row(s) skipped: no session id or an invalid created_at`);

  const copiesStore = storeIndex([...store.rows, ...collectedFromStore]);
  // A legacy row stays only when no session-store.db row stands for it: its session is not covered,
  // or the call predates the first store call of that session (the store did not record it).
  const beforeStore = (row) => !first.has(row.session_id) || row.ts < first.get(row.session_id);
  const legacy = copilotRoot ? collectCopilot({ root: copilotRoot, since: new Date(0) }) : [];
  const existingLegacy = ledgerRows.filter(isLegacyCopilot);
  const candidate = (row) => beforeStore(row) && !copiesStore(row);
  const createdCache = new Map();
  const created = (id) => {
    if (!createdCache.has(id)) createdCache.set(id, sessionInfo(copilotRoot, id).created);
    return createdCache.get(id);
  };
  const owner = owners([...existingLegacy, ...legacy].filter(candidate), created);
  const keep = (row) => candidate(row) && owner.get(legacyCallKey(row)) === row.session_id;
  // Why a legacy row goes: a copy of a store call, a call after the store took over its session
  // (the store has it per call; often an aggregate checkpoint delta), or a fork copy of another row.
  const reason = (row) => (copiesStore(row) ? 'store' : !beforeStore(row) ? 'afterStore' : 'copy');

  const fallback = legacy.filter(keep);
  const dropped = legacy.filter((row) => !first.has(row.session_id) && !keep(row)).length;
  const fallbackSessions = new Set(fallback.filter((row) => !first.has(row.session_id)).map((row) => row.session_id));
  const preStore = fallback.filter((row) => first.has(row.session_id)).length;
  if (store.exists && !store.error && fallbackSessions.size > 0) {
    notes.push(`${fallbackSessions.size} Copilot session(s) read from events.jsonl: not in session-store.db (older than the store or written by another runtime); events.jsonl can lag the store`);
  }
  if (preStore > 0) notes.push(`${preStore} events.jsonl call(s) kept for sessions the store covers: they predate the store's first call for that session and the store has no copy of them`);
  if (dropped > 0) notes.push(`${dropped} events.jsonl row(s) skipped: copies of calls a forked or resumed session replays from another session`);

  let migration = { removed: 0, backup: null, byReason: {} };
  if (ledgerPath) {
    const byReason = {};
    const result = removeLedgerRows(ledgerPath, (row) => {
      if (!isLegacyCopilot(row) || keep(row)) return false;
      const why = reason(row);
      const entry = byReason[why] ??= { rows: 0, aiu: 0 };
      entry.rows += 1;
      entry.aiu += row.unit === 'nano_aiu' ? (Number(row.cost_native) || 0) / 1e9 : 0;
      return true;
    }, now);
    for (const entry of Object.values(byReason)) entry.aiu = Math.round(entry.aiu * 100) / 100;
    migration = { ...result, byReason };
    if (result.removed > 0) {
      const part = (why, text) => (byReason[why] ? `${byReason[why].rows} ${text} (${byReason[why].aiu} AIU)` : null);
      const parts = [part('store', 'copies of session-store.db calls'), part('copy', 'copies of another session\'s calls'),
        part('afterStore', 'later than the store\'s first call of their session with no matching store call (the store counts those calls itself)')].filter(Boolean);
      notes.push(`${result.removed} earlier events.jsonl row(s) removed from the ledger: ${parts.join('; ')} (backup: ${result.backup})`);
    }
  }

  const sinceTime = since.getTime();
  const fresh = (row) => new Date(row.ts).getTime() >= sinceTime;
  const kiro = kiroRoot ? collectKiro({ root: kiroRoot, since }) : [];
  const claude = claudeRoot ? collectClaudeCode({ root: claudeRoot, since }) : [];
  const crewHome = kiroRoot ? (kiroCrewRoot !== undefined ? kiroCrewRoot : kiroCrewHome(kiroRoot)) : null;
  const crew = crewHome ? crewUsageRows({ home: crewHome, kiroRoot, ledgerRows, incoming: kiro, since }) : null;
  if (crew) notes.push(...crew.notes);
  const incoming = [...store.rows.filter(fresh), ...fallback.filter(fresh), ...kiro, ...(crew?.rows ?? []), ...claude];
  const result = appendLedger(ledgerPath, incoming);
  return {
    scanned: incoming.length,
    added: result.added.length,
    total: result.total,
    sources: {
      sessionStore: { path: store.path ?? null, exists: store.exists, rows: store.rows.length, sessions: store.sessions.size, coveredFromLedger: fromLedgerOnly, skippedRows: store.skipped ?? 0, error: store.error ?? null },
      eventsFallback: { rows: fallback.length, sessions: fallbackSessions.size, copiesSkipped: dropped },
      kiro: { rows: kiro.length },
      kiroCrew: crew ? { path: crew.report.path, exists: crew.report.exists, sessions: crew.report.sessions, runs: crew.report.runs, rows: crew.report.rows, credits: crew.report.credits, backgroundRows: crew.report.backgroundRows, backgroundCredits: crew.report.backgroundCredits, stillOnDisk: crew.report.stillOnDisk, alreadyCounted: crew.report.alreadyCounted, skippedEvents: crew.report.skippedEvents, unreadable: crew.report.unreadable } : { path: null, exists: false, rows: 0 },
      claudeCode: { path: claudeRoot ?? null, rows: claude.length },
    },
    migration,
    notes,
  };
}

/**
 * Collection run by a cost report before it reads the ledger, so the report is not
 * computed on a stale ledger. Never throws: a failure is returned as a warning and the
 * report goes on with the ledger as it is. `skip` is the command's --no-collect.
 */
export function collectBeforeReport({ skip = false, copilotRoot, kiroRoot, claudeRoot = null, ledgerPath, since }) {
  const base = { ledger: ledgerPath, since: since.toISOString(), roots: { copilot: copilotRoot ?? null, kiro: kiroRoot ?? null, claudeCode: claudeRoot ?? null } };
  if (skip) return { status: 'skipped', ...base, reason: '--no-collect' };
  try {
    return { status: 'collected', ...base, ...collectUsage({ copilotRoot, kiroRoot, claudeRoot, ledgerPath, since }) };
  } catch (error) {
    return { status: 'failed', ...base, error: error.message };
  }
}

export function formatCollect(item) {
  if (item.status === 'collected') return `Usage collected: ${item.added} new row(s) (${item.scanned} scanned).`;
  if (item.status === 'skipped') return 'Usage collection skipped (--no-collect): the ledger may be stale.';
  return `Warning: usage collection failed, reporting from the ledger as it is: ${item.error}`;
}
