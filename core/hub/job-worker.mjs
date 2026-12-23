// Worker thread entry for long hub actions (audit, replay, baseline, collect, brain-index, doctor-fix, pack add/update) and for the
// synchronous reads the server keeps off its main thread (doctor, checks).
// Calls the same core functions as the CLI; posts { type: 'log' | 'result' | 'error' }.
import { BUDGET_ADAPTERS, INSTALL_ADAPTERS } from '../../adapters/index.mjs';
import { join } from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { auditAndSave, formatAudit } from '../audit/audit.mjs';
import { buildBrainIndex } from '../brain/retrieval.mjs';
import { blocking, runChecks } from '../check/check.mjs';
import { doctorKeepingEngines, doctorReport } from '../doctor.mjs';
import { installPackNames, packSelection } from '../packs.mjs';
import { applyPackUpdates, checkPackUpdates } from '../pack-source/updates.mjs';
import { packSourceOperation } from './packs-source.mjs';
import { safeHomePath } from '../security/home-path.mjs';
import { splitWindows } from '../transcripts/baseline.mjs';
import { readKiroCliSessions } from '../transcripts/kiro.mjs';
import { readTranscripts } from '../transcripts/replay.mjs';
import { baselineWithCollect, replayAndSave, resultsDir, writeResult } from '../transcripts/run.mjs';
import { collectUsage } from '../usage/collect.mjs';
import { crewSessions, kiroCrewHome, readKiroCrew } from '../usage/kiro-crew.mjs';
import { summarizeSessions, writeSessionsSummary } from './usage.mjs';
import { scanBrain } from './brain.mjs';
import { backUpBrain, digestBrainWeekly, indexBrains, pullBrains, shareBrains, watchBackup } from './maintenance-work.mjs';
import { readMaintenanceConfig } from './maintenance.mjs';
import { runInstall } from '../install/install.mjs';
import { applyUpdate, checkUpdate, installInFreshProcess } from '../install/update.mjs';
import { plural } from '../plural.mjs';
import { runDoctorFixJob } from './doctor-fix-job.mjs';
import { logEvent } from '../log/events.mjs';

// A doctor or install-state computation slower than this is a journal warning with each part's time, so a
// support report says which part is slow on that computer; faster ones are debug lines (detailed mode only).
export const SLOW_COMPUTE_MS = 5000;
function logParts(event, started, timings, home) {
  const ms = Date.now() - started;
  logEvent(event, { ms, ...timings }, { home, level: ms >= SLOW_COMPUTE_MS ? 'warn' : 'debug' });
}

const DAY = 86400000;
const SUMMARY_DAYS = 90;
const log = (line) => parentPort.postMessage({ type: 'log', line });

async function run({ kind, args, context }) {
  const now = context.now ? new Date(context.now) : new Date();
  const { home, roots, ledgerPath, scenariosDir } = context;
  if (kind === 'collect') {
    log('Collecting usage rows from the Copilot, Kiro and Claude Code session files.');
    const collected = collectUsage({ copilotRoot: roots.copilot, kiroRoot: roots.kiro, claudeRoot: roots.claudeCode ?? null, ledgerPath, since: new Date(0) });
    log(`Usage collected: ${plural(collected.added, 'new row')} (${collected.scanned} scanned); the ledger has ${plural(collected.total, 'row')}.`);
    for (const note of collected.notes) log(note);
    log(`Summarizing transcript sessions of the last ${plural(SUMMARY_DAYS, 'day')} (agent names and counts only).`);
    const transcripts = readTranscripts({ since: new Date(now.getTime() - SUMMARY_DAYS * DAY), roots });
    // Kiro CLI sessions have usage rows but no transcript: their agent is read from the session file,
    // so the hub does not list them with no agent. A session the IDE reader already has wins.
    const kiroCli = roots.kiro ? readKiroCliSessions({ root: roots.kiro, since: new Date(now.getTime() - SUMMARY_DAYS * DAY) }).sessions : [];
    const known = new Set(transcripts.sessions.filter((session) => session.harness === 'kiro').map((session) => session.id));
    // Specialist runs whose session folder Kiro Crew deleted have ledger rows but no transcript: Kiro Crew's log
    // names their agent and the session that handed them the work (ids, agent names and credits only).
    const crewHome = roots.kiro ? kiroCrewHome(roots.kiro) : null;
    const crew = crewHome ? readKiroCrew({ home: crewHome }) : { runs: [] };
    const kiroSessions = [...transcripts.sessions.filter((session) => session.harness === 'kiro'), ...kiroCli.filter((session) => !known.has(session.id))];
    const dismissed = crewSessions(kiroSessions, crew.runs).filter((session) => session.started >= new Date(now.getTime() - SUMMARY_DAYS * DAY).toISOString());
    const summary = summarizeSessions([...transcripts.sessions, ...kiroCli.filter((session) => !known.has(session.id)), ...dismissed], now, SUMMARY_DAYS);
    const file = writeSessionsSummary(home, summary);
    const skipped = {
      copilot: { unreadable: transcripts.copilot.unreadable.length, missingEvents: transcripts.copilot.missingEvents, malformedLines: transcripts.copilot.malformedLines },
      kiro: transcripts.kiro ? { unreadable: transcripts.kiro.unreadable.length, missingEvents: transcripts.kiro.missingEvents, malformedLines: transcripts.kiro.malformedLines } : null,
    };
    log(`Session summary: ${plural(Object.keys(summary.sessions).length, 'session')} written to ${file}.`);
    return { ...collected, ledger: ledgerPath, sessionsSummarized: Object.keys(summary.sessions).length, summaryFile: file, skipped };
  }
  if (kind === 'audit') {
    log(`Running the audit over the last ${plural(args.days, 'day')} (usage is collected first).`);
    const { result, file } = await auditAndSave({ home, adapters: BUDGET_ADAPTERS, days: args.days, now, roots, ledgerPath });
    for (const line of formatAudit(result, file).split('\n')) log(line);
    return {
      file,
      generated: result.generated,
      days: result.days,
      counts: result.counts,
      notRun: result.notRun,
      checks: result.checks.map(({ check, harness, status, findings }) => ({ check, ...(harness ? { harness } : {}), status, findings })),
    };
  }
  if (kind === 'replay') {
    log(`Replaying recorded sessions against the scenarios${args.since ? ` since ${args.since}` : ''}.`);
    const { result, file } = replayAndSave({ home, scenariosDir, since: args.since ? new Date(`${args.since}T00:00:00Z`) : undefined, roots });
    const { summary } = result;
    log(`Summary: ${plural(summary.scenarios, 'scenario')}: ${summary.pass} pass, ${summary.fail} fail, ${summary.noEvidence} no-evidence, ${summary.manual} manual, ${summary.invalid} invalid.`);
    log(`Results: ${file}`);
    return { file, generated: result.generated, since: result.since, summary, harnesses: result.harnesses };
  }
  if (kind === 'baseline') {
    log(`Computing the before/after baseline split at ${args.split} (usage is collected first).`);
    const result = await baselineWithCollect({ home, windows: splitWindows(args.split, now), scenariosDir, ledgerPath, roots, adapters: BUDGET_ADAPTERS, now });
    const file = writeResult(safeHomePath(home, join(resultsDir(home), `baseline-${result.generated.slice(0, 10)}.json`)), result);
    log(`G1 (credits): ${result.gates.g1.verdict}; G2 (replay): ${result.gates.g2.verdict}.`);
    log(`Report: ${file}`);
    return { file, generated: result.generated, windows: result.windows, gates: { g1: result.gates.g1.verdict, g2: result.gates.g2.verdict } };
  }
  if (kind === 'brain-index') {
    if (!context.vault) throw new Error('No brain vault: start the hub with --vault <dir> or set CAIRN_BRAIN.');
    log('Rebuilding the brain search index (notes are read, only _brain/cache is written).');
    const result = await buildBrainIndex(context.vault);
    log(`Indexed ${plural(result.notes, 'note')}: ${result.added} added, ${result.updated} updated, ${result.removed} removed, ${result.unchanged} unchanged (${result.backend}).`);
    if (result.skipped.length) log(`Not indexed: ${plural(result.skipped.length, 'typed note')} in the raw layer (working files); Brain health lists them.`);
    return { notes: result.notes, added: result.added, updated: result.updated, removed: result.removed, unchanged: result.unchanged, backend: result.backend, skipped: result.skipped.length };
  }
  if (kind === 'brains-pull') return pullBrains({ vault: context.vault, log });
  if (kind === 'brains-share') return shareBrains({ vault: context.vault, home, log });
  if (kind === 'brains-index') return indexBrains({ vault: context.vault, log });
  if (kind === 'brain-digest-weekly') return digestBrainWeekly({ vault: context.vault, now, log });
  if (kind === 'backup-watch') return watchBackup({ home, now, maxAgeDays: args?.settings?.maxAgeDays, log });
  if (kind === 'backup-run') return backUpBrain({ home, vault: context.vault ?? undefined, log });
  if (kind === 'architecture-check') {
    const report = doctorReport({ home, vault: context.vault ?? undefined });
    const checks = await runChecks({ home, packs: installPackNames({ home }), adapters: [...INSTALL_ADAPTERS] });
    const problems = report.drift.count + (report.installedBlocks.intact ? 0 : 1) + report.findings.filter((finding) => finding.severity === 'error').length;
    const result = { doctor: problems ? `${plural(problems, 'problem')}` : 'ok', drift: report.drift.count, findings: report.findings.length, warnings: blocking(checks.findings).length, checkFindings: checks.findings.length };
    log(`Doctor: ${result.doctor} (${plural(report.drift.count, 'drifted file')}); checks: ${plural(result.warnings, 'warning')}.`);
    return result;
  }
  if (kind === 'packs-update') {
    const result = checkPackUpdates({ home });
    for (const row of result.packs) {
      if (row.error) log(`${row.id}: could not check (${row.error.text})`);
      else if (row.update) log(`${row.id}: ${row.version} -> ${row.latest.ref ?? row.latest.commit.slice(0, 12)}${row.major ? ' (major version)' : ''}`);
    }
    log(result.available ? `${plural(result.available, 'pack update')} available.` : 'Every pack is up to date.');
    return { available: result.available, failed: result.failed, checkedAt: result.checkedAt };
  }
  if (kind === 'packs-apply') {
    // Never installed unattended, left for the user in Setup › Packs: a new major version, a moved tag, and
    // an update that can do more than the installed version (a new MCP command, auto-approve request,
    // skill or agent tool: core/pack-source/capabilities.mjs). Those are `held` with what needs review.
    const check = checkPackUpdates({ home });
    const majors = check.packs.filter((row) => row.update && row.major).map((row) => row.id);
    const ids = check.packs.filter((row) => row.update && !row.major).map((row) => row.id);
    if (ids.length === 0) {
      log(majors.length ? `Major updates left for you: ${majors.join(', ')}.` : 'No pack update to install.');
      return { updated: [], failed: [], held: majors, review: [], reinstalled: false };
    }
    const result = applyPackUpdates({ home, ids, check, yes: false });
    for (const item of result.updated) log(`${item.id}: ${item.from.version} -> ${item.to.version}`);
    for (const item of result.failed) log(`${item.id}: not updated (${item.message})`);
    for (const item of result.held) log(`${item.id}: needs your review (${item.message.replace(/^Refused: /, '')})`);
    const held = [...majors, ...result.held.map(({ id }) => id)];
    const review = result.held.map(({ id, code, message, capabilities }) => ({ id, code, message: message.replace(/^Refused: /, ''), ...(capabilities ? { added: capabilities.added } : {}) }));
    const enabled = packSelection({ home }).names;
    const reinstall = result.updated.some((item) => item.changed && enabled.includes(item.id));
    if (reinstall) {
      const install = await runInstall({ home, adapters: [...INSTALL_ADAPTERS], apply: true });
      log(`Reinstalled for your tools: ${plural(install.changed.length, 'file')} changed.`);
    }
    return { updated: result.updated.map(({ id, from, to }) => ({ id, from: from.version, to: to.version })), failed: result.failed.map(({ id, message }) => ({ id, message })), held, review, reinstalled: reinstall };
  }
  if (kind === 'update-check') {
    const result = checkUpdate({ fetch: true });
    log(result.update ? `Update available: ${result.available ?? ''} (${plural(result.behind ?? 0, 'new commit')}).` : 'Cairn is up to date.');
    const { current, available, update, behind = 0, ahead = 0, upstream = null } = result;
    return { current, available, update, behind, ahead, upstream };
  }
  if (kind === 'update-apply') {
    const result = await applyUpdate({ fetch: true, install: () => installInFreshProcess({ home }) }); // new code, new process
    log(result.applied ? `Updated from ${result.current} to ${result.available ?? 'the newest commit'}; the hub restarts.` : `Nothing installed: ${result.reason}.`);
    return { applied: result.applied, current: result.current, available: result.available, reason: result.reason ?? null, behind: result.behind };
  }
  if (kind === 'doctor-fix') return runDoctorFixJob({ args, context, log });
  if (kind === 'pack-source') return packSourceOperation({ home, ...args });
  if (kind === 'doctor') {
    const timings = {};
    const started = Date.now();
    const result = doctorKeepingEngines({ home, vault: args.vault ?? undefined, engines: args.engines ?? {}, timings });
    logParts('hub.doctor', started, timings, home);
    return result;
  }
  if (kind === 'brain-graph') {
    const { brainGraph } = await import('../brain/graph.mjs');
    return brainGraph(args.vault, { audience: args.audience ?? null, foreign: args.foreign ?? null, showRestricted: Boolean(args.showRestricted), id: args.id ?? null });
  }
  if (kind === 'brain-adaptation') {
    const { readAdaptation } = await import('../brain/adapt.mjs');
    return readAdaptation(args.vault, args.id, { map: args.map ?? {} });
  }
  if (kind === 'brain-scan') return scanBrain(args.vault, { audience: args.audience ?? null, foreign: args.foreign ?? null });
  if (kind === 'brain-sync') {
    const { applyPull, applyPush, fetchBrain } = await import('../brain/sync.mjs');
    const { op, brain, message, keepPrivateLocal = false, trustEncryption = false } = args;
    return op === 'fetch' ? fetchBrain(brain) : op === 'push' ? applyPush(brain, { message, keepPrivateLocal: keepPrivateLocal === true, trustEncryption: trustEncryption === true }) : applyPull(brain);
  }
  if (kind === 'install-view') {
    const { computeInstallView } = await import('./data.mjs');
    const timings = {};
    const started = Date.now();
    const view = await computeInstallView({ home, adapters: [...INSTALL_ADAPTERS], budgetAdapters: [...BUDGET_ADAPTERS], timings });
    logParts('hub.install', started, timings, home);
    return view;
  }
  if (kind === 'learn-sessions') {
    const { lookAtSessions } = await import('../learn/learn.mjs');
    // Asked here and not only by the scheduler: "Run now" must not read a session either while this is off.
    const result = lookAtSessions({ home, roots, now, on: readMaintenanceConfig(home).jobs['learn-sessions'].enabled });
    log(result.on ? `${plural(result.messages, 'message')} read, ${plural(result.found, 'new proposal')}; ${result.waiting} waiting for you.` : 'Learning is off: no session was read.');
    return result;
  }
  if (kind === 'learning-view') {
    const { learningView } = await import('../learn/learn.mjs');
    return learningView({ home, vault: args.vault ?? null });
  }
  if (kind === 'work-messages') {
    const { sessionMessages } = await import('../transcripts/messages.mjs');
    return sessionMessages({ harness: args.tool, id: args.id, roots: args.roots ?? {} });
  }
  if (kind === 'session-titles') {
    const { readSessionTitles } = await import('../usage/session-titles.mjs');
    return readSessionTitles({ sessions: args.sessions ?? [], roots: args.roots ?? {} });
  }
  if (kind === 'checks') {
    const result = await runChecks({ home, packs: installPackNames({ home }), adapters: [...INSTALL_ADAPTERS] });
    return { warnings: blocking(result.findings).length, findings: result.findings.length };
  }
  throw new Error(`Unknown job kind: ${kind}`);
}

try {
  parentPort.postMessage({ type: 'result', result: await run(workerData) });
} catch (error) {
  // A refusal keeps its code and what the hub shows with it (sign-in hint, contract findings).
  const details = error.code ? { code: error.code, ...(error.hint ? { hint: error.hint } : {}), ...(error.report?.findings ? { findings: error.report.findings } : {}) } : null;
  parentPort.postMessage({ type: 'error', message: error.message, ...(details ? { details } : {}) });
}
