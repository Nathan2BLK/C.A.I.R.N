import { gitAsync } from '../security/git.mjs';
import { existsSync, readdirSync } from 'node:fs';
import { userInfo } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { claudeCodeModel } from '../../adapters/claude-code/tools.mjs';
import { renderedSkills } from '../../adapters/skills.mjs';
import { isUserInvocable } from '../../adapters/copilot/index.mjs';
import { defaultLedgerPath, latestAuditPath } from '../audit/audit.mjs';
import { inventory } from '../audit/inventory.mjs';
import { measureBudget } from '../check/budget.mjs';
import { blocking, runChecks } from '../check/check.mjs';
import { doctorKeepingEngines } from '../doctor.mjs';
import { checkDrift } from '../install/drift.mjs';
import { runInstall } from '../install/install.mjs';
import { MODEL_TOOLS, TIERS, allPresets, effectiveTier, readModelsConfig, resolveModel } from '../config/models.mjs';
import { packPresetTiers, withPackModels } from '../config/pack-models.mjs';
import { installPackNames, packAgentStates, packAgents, packContents, packFindings, packModuleStates, packStatus, readPackRecords, resolvePackSet, selectedPackModels, withPackReads, withPacksHome } from '../packs.mjs';
import { PERSONAL_PACK, hasPersonalPack } from '../personal/pack.mjs';
import { listProposals, readProposal } from '../proposals/store.mjs';
import { previewProposal, viewProposal } from '../proposals/preview.mjs';
import { NOTE_TYPES } from '../brain/validate.mjs';
import { readLedgerReport } from '../usage/ledger.mjs';
import { readIgnoredTools, withoutIgnoredRows } from '../tools/ignored.mjs';
import { GithubQuotaService } from '../usage/github-quota.mjs';
import { quotaView, readKiroState } from '../usage/quota.mjs';
import { latestResultFile, resultsDir } from '../transcripts/run.mjs';
import { currentVersion } from '../version.mjs';
import { buildBrief } from '../brief.mjs';
import { readUserConfig } from '../config/user-config.mjs';
import { agentIsOff, readAgentsOff } from '../pack-choices.mjs';
import { CROSS_BRAIN_AUDIENCE } from '../brain/retrieval.mjs';
import { RETRIEVAL_LEDGER, retrievalSavings } from '../brain/retrieval-usage.mjs';
import { loadBrains, resolveActiveBrain, resolveRegisteredBrain } from '../brain/brains.mjs';
import { foreignProfile } from '../brain/foreign.mjs';
import { tasksNeedingAttention } from '../schedule/scheduler.mjs';
import { MAINTENANCE_JOBS, readMaintenanceConfig, readMaintenanceState } from './maintenance.mjs';
import {
  brainContextView, brainHealthView, brainNoteView, brainSearchView, hiddenNote, obsidianUri, recentNotes, scanBrain, visibleNotes,
} from './brain.mjs';
import { brainRouteView, brainsViewAsync, brainTemplatesView } from './brains.mjs';
import { readSettings, writeSettings } from './settings.mjs';
import { brainsFolderStatus, savedBrainsFolder, syncBrainsFolder } from './brains-folder.mjs';
import { relinkMovedBrains } from '../brain/relocate.mjs';
import { syncPackBrains } from '../brain/pack-brains.mjs';
import { kiroAgentModel } from '../usage/model-gaps.mjs';
import { sessionStarts, sessionsSummaryPath, usageView, weekView } from './usage.mjs';
import { workSession, workView } from './work.mjs';
import { MESSAGE_HARNESSES, sessionMessages, validSessionId } from '../transcripts/messages.mjs';
import { readSessionTitles } from '../usage/session-titles.mjs';
import { HubError, Snapshot, ageMs, ageText, fileCache } from './util.mjs';
import { workerRunner } from './jobs.mjs';
import { leadTool } from '../tools/presence.mjs';
import { packPins, packSourceOperation, packUpdateRows } from './packs-source.mjs';
import { SCENARIO_CATALOG } from '../../hub/ui/lib/scenarios.mjs';
import { plural } from '../plural.mjs';
import { checkedPlan, tendBrain } from '../brain/tend.mjs';
import { buildTimeline } from '../brain/timeline.mjs';
import { readAdaptation } from '../brain/adapt.mjs';
import { LEARN_JOB, learningView } from '../learn/learn.mjs';
import { brainGraph } from '../brain/graph.mjs';
import { PACK_ITEM_KINDS, packItem } from '../pack-item.mjs';
import { applyPull, applyPush, fetchBrain } from '../brain/sync.mjs';

const DAY = 86400000;
// A snapshot dropped with another: whatever changes the brain (use, add, remove, settings, sync) changes the list.
const INVALIDATES_TOO = { brain: ['brainsList'] };
// A cached result older than this is called out in `notes` with its age.
const STALE = { audit: 7 * DAY, replay: 7 * DAY, baseline: 30 * DAY, ledger: DAY };
// Finding the programs a pack needs (Slidev, Pandoc...) starts each of them, which takes seconds; a Cairn
// setting never changes the answer, so it is kept this long. "Check again" looks at once.
const ENGINES_TTL = 10 * 60000;
const MAX_PREVIEW = 8000;
const HISTORY = 30;
const MAX_FAILURES = 50; // per scenario in GET /api/quality; the rest is counted in failuresOmitted

// The login id of this laptop, for the greeting when no vault names its owner.
function loginId() {
  try {
    return userInfo().username || null;
  } catch {
    return null;
  }
}

// Placeholder-ish strings a user never typed on purpose; never shown as a greeting name.
const NOT_A_NAME = new Set(['unknown', 'user', 'users', 'admin', 'administrator', 'root', 'default', 'defaultuser', 'guest']);

/** A non-empty, non-placeholder string: good enough to show as someone's first name. */
function isRealName(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return trimmed.length > 0 && !NOT_A_NAME.has(trimmed.toLowerCase());
}

const firstWord = (value) => value.trim().split(/\s+/)[0];

/**
 * `git config user.name`, read with a short timeout and a safe failure (no git, no config, timeout,
 * non-zero exit): all resolve to null, never throw and never hang the overview request.
 */
export function gitUserName(execFileImpl = null) {
  return new Promise((resolveName) => {
    let settled = false;
    const finish = (value) => { if (!settled) { settled = true; resolveName(value); } };
    const guard = setTimeout(() => finish(null), 800);
    try {
      const done = (error, stdout) => {
        clearTimeout(guard);
        finish(!error && stdout ? String(stdout).trim() || null : null);
      };
      // Read outside any repository (the hub's own working folder could be one): the person's global name.
      if (execFileImpl) execFileImpl('git', ['config', 'user.name'], { timeout: 700, windowsHide: true }, done);
      else gitAsync(null, ['config', 'user.name'], { timeout: 700 }).then((out) => done(null, out), (error) => done(error));
    } catch {
      clearTimeout(guard);
      finish(null);
    }
  });
}

/**
 * Cleans an OS login id for display: strips a `DOMAIN\` prefix (Windows), splits on `. _ -`
 * (e.g. `jane.doe`, `jane_doe`), title-cases, and keeps only the first token.
 */
const SYSTEM_LOGINS = new Set(['root', 'admin', 'administrator', 'administrateur', 'user', 'users', 'guest', 'default', 'defaultuser0', 'owner', 'system', 'ubuntu', 'vagrant', 'runner', 'runneradmin', 'node', 'codespace']);
export function cleanOsUsername(raw) {
  if (typeof raw !== 'string') return null;
  const noDomain = raw.includes('\\') ? raw.slice(raw.lastIndexOf('\\') + 1) : raw;
  const token = noDomain.trim().split(/[._-]+/).find(Boolean);
  if (!token) return null;
  const lower = token.toLowerCase();
  // Built-in and service accounts ("root", "Administrator", "user") are not names: greet without one.
  if (SYSTEM_LOGINS.has(lower)) return null;
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

/**
 * The first name to greet someone with, when no settings override applies: the vault's display name
 * if it reads like a real name, else `git config user.name`, else the OS login id cleaned up. Every
 * step fails safe to the next (never throws); the last resort is null (the UI then says "there").
 */
export async function resolveGreetingName(vaultDisplayName, { gitLookup = gitUserName, osUsername = loginId() } = {}) {
  if (isRealName(vaultDisplayName)) return firstWord(vaultDisplayName);
  let git = null;
  try { git = await gitLookup(); } catch { git = null; }
  if (isRealName(git)) return firstWord(git);
  return cleanOsUsername(osUsername);
}

/**
 * One replay failure as the hub may show it: who, where and which rule, never what was said.
 * Only session, harness, userIndex, assert and tool names leave the server; `detail` (which can quote
 * arguments or paths) and any other field stay in the result file.
 */
export function failureView({ session, harness, userIndex, assert, tools }) {
  return {
    session: session ?? null,
    harness: harness ?? null,
    userIndex: Number.isInteger(userIndex) ? userIndex : null,
    assert: assert ?? null,
    tools: Array.isArray(tools) ? tools.map(String) : [],
  };
}

function doctorStatus(report) {
  if (!report) return null;
  if (!report.node.supported || report.config?.readable === false) return 'error';
  if (report.drift.count > 0 || !report.installedBlocks.intact || !report.vault.found || !report.sqlite.fts5) return 'warn';
  return 'ok';
}

function classify(entry) {
  const parts = entry.path.replaceAll('\\', '/').split('/');
  if (entry.operation === 'mcp') return 'mcp';
  if (entry.operation === 'setting') return 'settings';
  if (parts.includes('workflows')) return 'workflows';
  if (parts.includes('agents')) return 'agents';
  if (parts.includes('skills')) return 'skills';
  if (parts.includes('hooks')) return 'hooks';
  return 'instructions';
}

// A brain of your own (kind own: your life brain, a finance brain) reads like your main vault: every
// classification, privacy red still behind showRestricted. Shared brains (team, pod, provider) keep
// the cross-brain ceiling. The index cache is written only in a brain you may write.
// A foreign brain (not Cairn-native) is always read-only, with best-effort parsing and its declared
// privacy and classification as a floor, whoever's it is.
function brainReadTarget(brain) {
  const foreign = foreignProfile(brain);
  const mine = brain.kind === 'own' && !foreign;
  // A read-only brain may get a search index in the Cairn home (never in the brain): not a foreign brain
  // (no index format for it), not an encrypted one, not one that may hold privacy-red notes.
  const encryption = brain.encryption ?? brain.card?.encryption ?? 'none';
  const ceiling = brain.privacyCeiling ?? brain.card?.privacyCeiling ?? 'orange';
  return {
    root: brain.path, audience: mine ? null : CROSS_BRAIN_AUDIENCE, readOnly: !mine || brain.access !== 'write', id: brain.id, kind: brain.kind, access: brain.access, foreign,
    indexable: !foreign && encryption === 'none' && ceiling !== 'red',
  };
}

/** What GET /api/install shows: the files each adapter renders, the budget, drift, pending changes and the packs. */
export async function computeInstallView({ home, adapters, budgetAdapters, timings = null }) {
  return withPacksHome(home, () => withPackReads(() => computeInstallViewIn({ home, adapters, budgetAdapters, timings })));
}

async function computeInstallViewIn({ home, adapters, budgetAdapters, timings }) {
  // `timings` (optional) receives the milliseconds of each part, for the hub.install journal event.
  let lap = Date.now();
  const mark = (part) => { if (timings) { const now = Date.now(); timings[part] = (timings[part] ?? 0) + now - lap; lap = now; } };
  const notes = [];
  const packs = installPackNames({ home: home });
  const status = packStatus({ home: home });
  const harnesses = [];
  for (const adapter of adapters) {
    let entries;
    try {
      entries = await adapter.render({ home: home, packs: new Set(packs) });
    } catch (error) {
      harnesses.push({ harness: adapter.id, error: error.message, artifacts: {} });
      notes.push(`${adapter.id} could not be rendered: ${error.message}`);
      continue;
    }
    // Internal copies under ~/.cairn/rendered are not what the harness loads; list the targets.
    const targets = (entries ?? []).filter((entry) => !entry.name.startsWith('render:') && entry.name !== 'manifest');
    const artifacts = { agents: [], skills: [], instructions: [], mcp: [], hooks: [], workflows: [], settings: [] };
    for (const entry of targets) artifacts[classify(entry)].push({ path: entry.path, operation: entry.operation ?? 'block', name: entry.name });
    harnesses.push({ harness: adapter.id, artifacts, counts: Object.fromEntries(Object.entries(artifacts).map(([kind, list]) => [kind, list.length])) });
    if (targets.length === 0) notes.push(`${adapter.id} renders no files of its own for this selection (it reads what another harness installs)`);
  }
  mark('render');
  const skillPlan = renderedSkills(home, new Set(packs));
  for (const { name } of skillPlan.collisions ?? []) notes.push(`personal skill ${name} is not rendered: a core skill has that name`);
  for (const { name } of skillPlan.invalid ?? []) notes.push(`personal skill folder ${name} is not rendered: not kebab-case`);
  for (const { name } of skillPlan.reserved ?? []) notes.push(`personal skill ${name} is not rendered: only the core pack may define that name`);
  for (const { message } of packFindings({ home: home, packs }).findings.filter(({ severity }) => severity !== 'info')) notes.push(message);
  mark('skills');
  let budget = null;
  try {
    const measured = await measureBudget({ home: home, packs, adapters: budgetAdapters });
    budget = { packs: measured.packs, budgets: measured.budgets, findings: measured.findings,
      harnesses: measured.harnesses.map(({ artifacts, ...item }) => item) };
  } catch (error) {
    notes.push(`budget not measured: ${error.message}`);
  }
  mark('budget');
  const drift = checkDrift({ home: home });
  mark('drift');
  let pendingChanges = null;
  try {
    const preview = await runInstall({ home: home, adapters: adapters });
    pendingChanges = { changed: preview.changed, skipped: preview.skipped };
    for (const item of preview.skipped) notes.push(`install would skip ${item.path}: ${item.reason}`);
  } catch (error) {
    notes.push(`install preview failed: ${error.message}`);
  }
  mark('preview');
  const pins = packPins(home);
  const updates = packUpdateRows(home);
  // What each pack holds, so the Packs list can show it before the pack is turned on.
  // Which agents the person turned off inside a pack (config packChoices) and which cannot be (core, policy, modes).
  let agentStates = new Map();
  try { agentStates = packAgentStates({ home }); } catch (error) { notes.push(`agent switches unavailable: ${error.message}`); }
  // The optional modules of each pack that has some (none while the `pack-modules` switch is off).
  let moduleStates = new Map();
  try { moduleStates = packModuleStates({ home }); } catch (error) { notes.push(`pack modules unavailable: ${error.message}`); }
  const records = new Map(readPackRecords({ home: home }).filter((record) => !record.skipRules?.includes('pack-id-taken')).map((record) => [record.id, record]));
  return {
    notes,
    data: {
      packs: {
        enabled: packs,
        personal: hasPersonalPack(home),
        available: status.map((pack) => {
          const agents = packAgents(pack.name).length;
          const pin = pack.origin === 'external' ? pins.get(pack.name) : null;
          return {
            ...(pack.origin === 'external' ? { origin: 'external', ...(pin ?? {}), ...(updates.has(pack.name) ? { update: updates.get(pack.name) } : {}), ...(pack.skipped ? { skipped: true, problems: pack.problems ?? [] } : {}) } : {}),
            name: pack.name, ...(pack.title ? { title: pack.title } : {}), version: pack.version, layer: pack.layer, enabled: pack.enabled, defaultEnabled: pack.defaultEnabled !== false,
            contributes: Object.keys(pack.contributes ?? {}),
            description: pack.description ?? `${pack.layer} layer: ${[agents ? `${plural(agents, 'agent')}` : null, ...Object.keys(pack.contributes ?? {}).filter((kind) => kind !== 'agents')].filter(Boolean).join(', ')}`,
            descriptionSource: pack.description ? 'pack.json' : 'derived',
            contents: withAgentStates(packContents(records.get(pack.name)), agentStates.get(pack.name)),
            ...(moduleStates.has(pack.name) ? { choice: moduleStates.get(pack.name) } : {}),
          };
        }),
      },
      harnesses,
      budget,
      drift: { checked: drift.files.length, drifted: drift.drifted },
      pending: pendingChanges,
    },
  };
}

// A pack's contents with, on each agent, `off` (the person turned it off), `named` (the modes that mention it)
// and `lock` (why it cannot be turned off).
function withAgentStates(contents, states) {
  if (!states || !contents?.agents?.length) return contents;
  return { ...contents, agents: contents.agents.map((agent) => {
    const state = states.get(agent.name);
    return state ? { ...agent, off: state.off, ...(state.named.length ? { named: state.named } : {}), ...(state.lock ? { lock: state.lock } : {}) } : agent;
  }) };
}

/**
 * Every GET resource of the hub. Long computations live in snapshots and caches warmed at
 * start; overview reads only those and saved results (never recomputes audit or replay).
 */
export class HubData {
  constructor({ home, vault, roots, ledgerPath, adapters, budgetAdapters, now = () => new Date(), workers = false, githubQuota = {} }) {
    this.home = home;
    this.vault = vault;
    this.workers = workers;
    this.roots = roots;
    this.ledgerPath = ledgerPath ?? defaultLedgerPath(home);
    this.adapters = adapters;
    this.budgetAdapters = budgetAdapters;
    this.now = now;
    // Opt-in only: no call is made unless the user granted GitHub access (usage-quota-access).
    this.githubQuota = new GithubQuotaService({ home, now, ...githubQuota });
    this.files = fileCache();
    // Scans the active brain's root (own vault when activeBrain is null); a cross-brain scan applies the
    // same classification ceiling as MCP and never writes a cache in the other brain's folder.
    this.brain = new Snapshot(() => {
      if (!this.vault) return null;
      const target = this.activeBrainTarget();
      return this.offThread('brain-scan', { vault: target.root, audience: target.audience, foreign: target.foreign },
        () => scanBrain(target.root, { audience: target.audience, foreign: target.foreign }));
    }, { ttl: 60000, waitStale: 1500 }); // a note written in Obsidian since shows on the first visit, not the second
    // Doctor and cairn check are seconds of synchronous work: they run in a worker thread so the server keeps
    // answering (the first page used to wait ~1.2 s behind them). If the worker cannot start, they run inline.
    this.engines = { at: 0, found: {} };
    this.doctor = new Snapshot(() => this.computeDoctor(), { ttl: 60000 });
    this.checks = new Snapshot(() => this.offThread('checks', {}, async () => {
      const result = await runChecks({ home: this.home, packs: installPackNames({ home: this.home }), adapters: this.adapters });
      return { warnings: blocking(result.findings).length, findings: result.findings.length };
    }), { ttl: 10 * 60000, background: true });
    this.installSnapshot = new Snapshot(() => this.computeInstall(), { ttl: 30000 });
    // The brains list (cards, file counts, git state of every brain): read without blocking the server,
    // kept a few seconds so moving between screens does not start dozens of git processes again.
    // Every brain action invalidates 'brain', which drops this one too (see invalidate).
    // With the main vault away (missingMain), the same rows come from this computer's copy of the list.
    this.brainsList = new Snapshot(() => {
      if (this.vault) return brainsViewAsync(this.vault, this.activeBrainInfo().id, { home: this.home, roots: this.brainRoots() });
      const missing = this.missingMain();
      return missing ? brainsViewAsync(missing, null, { roots: this.brainRoots() }) : [];
    }, { ttl: 5000, waitStale: 3000 }); // never "Everything is on the remote" from an hour ago
  }

  // Pack add, update and remove (preview or apply). A git fetch can take a while, so it runs in a
  // worker when workers are on; a refusal keeps its code (see core/hub/packs-source.mjs).
  async packSource(args) {
    const result = this.workers
      ? await workerRunner({ kind: 'pack-source', args, context: { home: this.home }, log: () => {} })
      : packSourceOperation({ home: this.home, ...args });
    if (!args.dryRun && ['add', 'update', 'remove'].includes(args.op)) this.followPackBrains();
    return result;
  }

  // A pack may bring a brain (core/brain/pack-brains.mjs): it joins, follows or leaves the list with its pack.
  followPackBrains() {
    if (!this.vault) return null;
    try {
      const plan = syncPackBrains(this.vault, { home: this.home });
      if (plan.changed) this.invalidate('brain');
      return plan;
    } catch {
      return null;
    }
  }

  // A brain's push, pull or fetch: network git that can take a minute. In a worker, so every screen keeps
  // answering meanwhile (it used to freeze the whole hub). Unlike offThread, a failure is never run again
  // inline: a refused or failed push must not be tried twice.
  async gitWork(op, brain, message, { keepPrivateLocal = false, trustEncryption = false } = {}) {
    const inline = () => (op === 'fetch' ? fetchBrain(brain) : op === 'push' ? applyPush(brain, { message, keepPrivateLocal, trustEncryption }) : applyPull(brain));
    if (!this.workers) return inline();
    return workerRunner({ kind: 'brain-sync', args: { op, brain, message, keepPrivateLocal, trustEncryption }, context: { home: this.home }, log: () => {} });
  }

  async offThread(kind, args, inline) {
    if (!this.workers) return inline();
    try {
      return await workerRunner({ kind, args, context: { home: this.home }, log: () => {} });
    } catch {
      return inline();
    }
  }

  // The doctor report. After a change made in the app (the snapshot was invalidated) the programs found earlier
  // are reused whatever their age, so a switch never waits for them; a routine refresh looks again when they
  // are older than ENGINES_TTL. Only programs not looked up yet are started.
  async computeDoctor() {
    const changed = this.doctor.at === null;
    if (!changed && Date.now() - this.engines.at > ENGINES_TTL) this.engines = { at: 0, found: {} };
    const engines = this.engines;
    const { report, found } = await this.offThread('doctor', { vault: this.vault ?? null, engines: engines.found },
      () => doctorKeepingEngines({ home: this.home, vault: this.vault ?? undefined, engines: engines.found }));
    if (Object.keys(found).length > Object.keys(engines.found).length) {
      engines.found = found;
      engines.at ||= Date.now();
    }
    return report;
  }

  /** "Check again": the next doctor report starts every program again. */
  recheckDoctor() {
    this.engines = { at: 0, found: {} };
    this.doctor.invalidate();
  }

  // Warm the caches the first page reads, in parallel, so the first GETs answer from memory instead of
  // waiting behind one another (the install state renders every adapter and previews the install).
  async warm() {
    // A brain whose folder moved is linked again when it is found at exactly one place by its vault_id or its
    // repository (relocate.mjs); then brains that appeared in the saved brains folder are connected, so the first
    // page lists them.
    // Each part is timed (milliseconds, nothing else) for the hub.warm journal event: a slow first start
    // then says which part took the time.
    const times = {};
    const timed = async (key, work) => { const start = Date.now(); try { return await work(); } finally { times[key] = Date.now() - start; } };
    if (this.vault) {
      await timed('relink', async () => {
        try { this.relinked = relinkMovedBrains(this.vault, { roots: this.brainRoots() }).relinked; } catch { this.relinked = []; }
        this.followPackBrains();
        await syncBrainsFolder({ vault: this.vault, home: this.home });
      });
    }
    // The brains list starts now but is not waited for: with many brains it would delay the start, and
    // the first GET /api/brain/brains joins the read already under way.
    this.brainsList.refresh();
    await Promise.all([timed('brain', () => this.brain.refresh()), timed('doctor', () => this.doctor.refresh()), timed('install', () => this.installSnapshot.refresh())]);
    await timed('ledger', () => this.ledger());
    this.checks.schedule();
    this.warmTimes = times;
    return times;
  }

  // A new brain folder (config-vault action): the next reads use it, without a restart.
  /** Folders where a moved brain may be: the saved brains folder (more can come later). */
  brainRoots() {
    const saved = savedBrainsFolder({ home: this.home });
    return saved ? [saved.path] : [];
  }

  /** The main vault the config names when it is not on this computer, else null. */
  missingMain() {
    let configured = null;
    try { configured = readUserConfig({ home: this.home }).vault ?? null; } catch { configured = null; }
    return typeof configured === 'string' && configured.trim() && !existsSync(configured) ? configured : null;
  }

  setVault(vault) {
    this.vault = vault;
    this.invalidate('brain', 'doctor', 'installSnapshot');
  }

  // Plain title of a behaviour check: the shared catalog, then the latest replay result, then null.
  scenarioTitle(id) {
    if (!id) return null;
    if (SCENARIO_CATALOG[id]) return SCENARIO_CATALOG[id].title;
    const replay = this.latestResult('replay');
    const found = replay && !replay.error ? (replay.data.scenarios ?? []).find((item) => item.id === id) : null;
    return found?.title ?? null;
  }

  withScenarioTitle(proposal) {
    const evidence = proposal.evidence ?? {};
    if (evidence.check !== 'replay') return proposal;
    const id = evidence.evidence?.scenario ?? evidence.subject;
    return { ...proposal, scenario: { id: id ?? null, title: this.scenarioTitle(id) } };
  }

  // Data changed by an action: drop the snapshots it affects.
  invalidate(...names) {
    if (names.includes('brain')) this.graphCache?.clear();
    for (const name of names) {
      this[name]?.invalidate?.();
      for (const also of INVALIDATES_TOO[name] ?? []) this[also]?.invalidate?.();
    }
  }

  settings() {
    return readSettings(this.home);
  }

  ledger() {
    let read;
    try {
      read = this.files(this.ledgerPath, (file) => readLedgerReport(file));
    } catch (error) {
      // A ledger that cannot be read (a folder in its place, no permission) is no usage, never a hub that cannot start.
      return { path: this.ledgerPath, exists: true, rows: [], invalid: 0, mtime: null, error: error.code ?? error.message };
    }
    if (!read) return { path: this.ledgerPath, exists: false, rows: [], invalid: 0, mtime: null };
    // A tool switched off in Setup shows nowhere: its rows stay in the ledger file, out of every screen.
    const rows = withoutIgnoredRows(read.data.rows, readIgnoredTools({ home: this.home }));
    return { path: this.ledgerPath, exists: true, rows, invalid: read.data.invalid, mtime: read.mtime };
  }

  sessionsSummary() {
    try {
      return this.files(sessionsSummaryPath(this.home))?.data ?? null;
    } catch {
      return null;
    }
  }

  latestAudit() {
    const path = latestAuditPath(this.home);
    let read;
    try {
      read = this.files(path);
    } catch (error) {
      return { error: `${path}: ${error.code === 'EISDIR' ? 'a folder is in its place' : error.message}` };
    }
    // Parsed, but not an audit (null, a list, a hand edit): unreadable as well, never a crash further on.
    if (read && (!read.data || typeof read.data !== 'object' || Array.isArray(read.data))) return { error: `${path}: not an audit result (a JSON object is expected)` };
    return read;
  }

  latestResult(prefix) {
    const file = latestResultFile(this.home, prefix);
    if (!file) return null;
    try {
      return { file, ...this.files(file) };
    } catch (error) {
      return { file, error: error.message };
    }
  }

  stale(notes, label, generated, limit) {
    if (generated && ageMs(generated, this.now()) > limit) notes.push(`${label} is ${ageText(generated, this.now())} (generated ${generated})`);
  }

  requireVault() {
    if (!this.vault) throw new HubError(404, 'no_vault', 'No brain vault found: set CAIRN_BRAIN, run `cairn init`, or start the hub with --vault <dir>.');
  }

  // The active brain (set by `cairn brain use` or the hub switcher): null means the own vault.
  // Best-effort: a user config that cannot be read is treated as "own vault", never a crash.
  activeBrainInfo() {
    let active = null;
    try {
      active = readUserConfig({ home: this.home }).activeBrain ?? null;
    } catch {
      active = null;
    }
    if (!active) return { id: null, kind: 'own', access: 'write' };
    if (!this.vault) return { id: active, kind: null, access: null };
    try {
      const brain = loadBrains(this.vault).brains.find((entry) => entry.id === active);
      if (!brain) return { id: active, kind: null, access: null };
      return {
        id: brain.id, kind: brain.kind, access: brain.access, reachable: !brain.url && existsSync(brain.path),
      };
    } catch {
      return { id: active, kind: null, access: null };
    }
  }

  /**
   * Where brain content reads happen: the own vault when no brain is active, or a registered,
   * reachable, non-URL brain read-only with the same classification ceiling MCP applies
   * (`CROSS_BRAIN_AUDIENCE`: public and internal only). Strict: a stale default (removed from the
   * registry, moved, or turned URL-backed) is refused with a clear message, never silently
   * downgraded to the own vault and never silently shown as empty.
   */
  activeBrainTarget() {
    const info = this.activeBrainInfo();
    if (!info.id) return {
      root: this.vault, audience: null, readOnly: false, id: null, kind: 'own', access: 'write', foreign: null,
    };
    let brain;
    try {
      brain = resolveActiveBrain(this.vault, info.id);
    } catch (error) {
      const code = /no longer registered/.test(error.message) ? 'active_brain_missing' : 'active_brain_unreachable';
      throw new HubError(409, code, error.message);
    }
    return brainReadTarget(brain);
  }

  /**
   * A read target for a brain named by id ('own' or null = the own vault), with exactly the rules of
   * activeBrainTarget: a registered, reachable, non-URL brain only. Used by the global search and by
   * GET /api/brain/note?brain= (the palette opens a hit from another brain without switching).
   */
  brainTargetFor(id) {
    if (id === null || id === undefined || id === '' || id === 'own') return {
      root: this.vault, audience: null, readOnly: false, id: null, kind: 'own', access: 'write', foreign: null,
    };
    let brain;
    try {
      brain = resolveRegisteredBrain(this.vault, id);
    } catch (error) {
      if (/not registered/i.test(error.message)) throw new HubError(404, 'brain_not_found', error.message);
      throw new HubError(409, 'brain_unreachable', error.message);
    }
    return brainReadTarget(brain);
  }

  // GET /api/brain/brains: own vault first, then every registered brain, with its card and file counts.
  // Without a vault it answers an empty list (200), so the Brains screen can invite the first brain without an error.
  // The brain whose notes are shown also gets `notes`: the same count as the overview and Home (notes the
  // scan read, restricted ones left out unless shown), so the number does not change from screen to screen.
  async brains() {
    if (!this.vault) {
      // The main vault is configured but not here (an unplugged drive, a moved folder): the other brains still
      // show, from this computer's copy of the list, and any of them can become the main vault.
      const missing = this.missingMain();
      if (missing) {
        const listed = await this.brainsList.get();
        if (!listed.value) throw listed.error ?? new HubError(500, 'brains_failed', 'The brains could not be listed');
        const brains = listed.value.map((row) => ({ ...row }));
        const own = brains.find((b) => b.own);
        return {
          notes: ['your main vault is not on this computer now'],
          data: {
            active: null, brains, connected: false, folder: null,
            mainMissing: { path: missing, listFrom: own?.registry?.source ?? 'none', savedAt: own?.registry?.savedAt ?? null },
          },
        };
      }
      return { notes: ['no brain connected yet'], data: { active: null, brains: [], connected: false, folder: null } };
    }
    const active = this.activeBrainInfo();
    // A copy: the rows are cached (brainsList) and `notes` below is set per request.
    const listed = await this.brainsList.get();
    if (!listed.value) throw listed.error ?? new HubError(500, 'brains_failed', 'The brains could not be listed');
    const brains = listed.value.map((row) => ({ ...row }));
    const scan = await this.brain.get();
    if (scan.value) {
      const { notes } = visibleNotes(scan.value, this.settings().settings.showRestricted);
      const own = brains.find((b) => b.id === active.id);
      if (own) own.notes = notes.length;
    }
    return { notes: [], data: { active, brains, folder: brainsFolderStatus({ vault: this.vault, home: this.home }) } };
  }

  // GET /api/brain/route?q=: which brains an agent would open for a question, and why the others stay closed.
  brainRoute(q) {
    this.requireVault();
    return { notes: [], data: brainRouteView(this.vault, q) };
  }

  // GET /api/brain/templates: the shipped brain templates a new brain can start from.
  // GET /api/brain/timeline: the shown brain's decisions, releases and milestones by date (`cairn brain timeline --json`).
  // Read-only; public and internal notes only, like the CLI default; hidden and undated notes are counted.
  brainTimeline() {
    this.requireVault();
    const target = this.activeBrainTarget();
    const timeline = buildTimeline(target.root);
    const notes = timeline.cut.count ? [`${plural(timeline.cut.count, 'older entry', 'older entries')} not shown (the newest ${timeline.cut.max} are kept)`] : [];
    return { notes, data: { ...timeline, activeBrain: this.activeBrainInfo() } };
  }

  // GET /api/brain/tend: today's three notes of the brain shown (core/brain/tend.mjs), read when a screen asks.
  brainTend() {
    this.requireVault();
    const target = this.activeBrainTarget();
    const activeBrain = this.activeBrainInfo();
    if (target.foreign) return { notes: [], data: { items: [], mine: 0, total: 0, people: 0, hidden: 0, date: null, canWrite: false, foreign: true, activeBrain } };
    const list = tendBrain(target.root, { now: this.now(), audience: target.audience, brainId: target.id, showPrivate: this.settings().settings.showRestricted });
    return { notes: [], data: { ...list, canWrite: activeBrain.access === 'write', foreign: false, activeBrain } };
  }

  /** The note a person read again and found still true: { root, plan }, or a refusal. */
  brainNoteChecked(path) {
    this.requireVault();
    const target = this.activeBrainTarget();
    if (target.foreign || target.access !== 'write') throw new HubError(409, 'refused', 'Refused: this brain is read-only here.');
    const plan = checkedPlan(target.root, path, { now: this.now(), audience: target.audience, showPrivate: this.settings().settings.showRestricted });
    if (!plan) throw new HubError(404, 'not_found', 'This note is not waiting to be read again. Look at the list once more: it may have changed.');
    return { root: target.root, plan };
  }

  brainTemplates() {
    return { notes: [], data: { templates: brainTemplatesView({ home: this.home }) } };
  }

  async brainScan() {
    this.requireVault();
    const { value, error } = await this.brain.get();
    if (!value) {
      if (error instanceof HubError) throw error;
      throw new HubError(500, 'brain_scan_failed', `The brain could not be read: ${error?.message ?? 'unknown error'}`);
    }
    return value;
  }

  // GET /api/overview
  async overview() {
    const notes = [];
    const now = this.now();
    const { settings, notes: settingsNotes } = this.settings();
    notes.push(...settingsNotes);
    const sources = {};

    const doctor = await this.doctor.get();
    if (doctor.error) notes.push(`doctor failed: ${doctor.error.message}`);
    sources.doctor = doctor.at;
    const check = await this.checks.get();
    sources.check = check.at;
    if (check.pending) notes.push('cairn check is still running in the background; health.check is null until it finishes');
    if (check.error) notes.push(`cairn check failed: ${check.error.message}`);

    const ledger = this.ledger();
    sources.ledger = ledger.mtime;
    if (!ledger.exists) notes.push('no usage ledger yet; run the collect action');
    this.stale(notes, 'the usage ledger', ledger.mtime, STALE.ledger);
    const summary = this.sessionsSummary();
    if (!summary) notes.push('no session summary yet (agent and dispatch counts); run the collect action');
    // The AI tools really on this computer (doctor, core/tools/presence.mjs) and the one Cairn leads
    // forward: only when usage says so (strictly most sessions this week), never by a fixed order.
    const presentTools = doctor.value ? doctor.value.tools.filter((tool) => tool.present ?? tool.detected).map(({ id }) => id) : null;
    const firstWeek = weekView({ ledger, now, summary });
    const sessionsByTool = Object.fromEntries(Object.entries(firstWeek.week.tools ?? {}).map(([id, item]) => [id, item.sessions]));
    const lead = presentTools ? leadTool(presentTools, sessionsByTool) : null;
    const usage = lead ? weekView({ ledger, now, summary, preferTool: lead }) : firstWeek;

    const replay = this.latestResult('replay');
    const baseline = this.latestResult('baseline');
    let replayView = null;
    if (!replay) notes.push('no replay results yet; run the replay action');
    else if (replay.error) notes.push(`replay results ${basename(replay.file)} are unreadable: ${replay.error}`);
    else {
      const { summary: s = {}, generated } = replay.data;
      replayView = { passRate: s.passRate ?? null, pass: s.pass ?? 0, fail: s.fail ?? 0, noEvidence: s.noEvidence ?? 0, generatedAt: generated ?? replay.mtime };
      sources.replay = replayView.generatedAt;
      this.stale(notes, 'the replay result', replayView.generatedAt, STALE.replay);
    }
    let gates = null;
    if (baseline && !baseline.error) {
      const { g1, g2 } = baseline.data.gates ?? {};
      const pct = g1?.units?.find((unit) => unit.unit === 'nano_aiu' && unit.pct !== null)?.pct ?? g1?.units?.find((unit) => unit.pct !== null)?.pct ?? null;
      gates = { g1: { status: g1?.verdict ?? null, pct, ...(g1?.unclear ? { unclear: true } : {}) }, g2: { status: g2?.verdict ?? null, ...(g2?.unclear ? { unclear: true } : {}), regressions: (g2?.regressions ?? []).map((item) => ({ id: item.id, title: this.scenarioTitle(item.id) })) } };
      sources.baseline = baseline.data.generated ?? baseline.mtime;
      this.stale(notes, 'the baseline report', sources.baseline, STALE.baseline);
    } else if (baseline?.error) notes.push(`baseline report ${basename(baseline.file)} is unreadable: ${baseline.error}`);
    else notes.push('no baseline report yet; run the baseline action');

    const audit = this.latestAudit();
    if (!audit) notes.push('no audit yet; run the audit action');
    else if (audit.error) notes.push(`the latest audit is unreadable: ${audit.error}`);
    else {
      sources.audit = audit.data.generated;
      this.stale(notes, 'the audit', audit.data.generated, STALE.audit);
    }

    let pending = 0;
    try {
      const { proposals, unreadable } = listProposals(this.home);
      pending = proposals.filter(({ status }) => status === 'proposed').length;
      if (unreadable.length) notes.push(`${plural(unreadable.length, 'proposal file')} unreadable`);
    } catch (error) {
      notes.push(`proposals could not be listed: ${error.message}`);
    }

    let brain = null;
    let vaultOwner = null;
    let displayName = null;
    if (!this.vault) notes.push('no brain vault found; brain is null');
    else {
      const scan = await this.brain.get();
      if (!scan.value) notes.push(`the brain could not be read: ${scan.error?.message ?? 'unknown error'}`);
      else {
        const { notes: visible, hidden } = visibleNotes(scan.value, settings.showRestricted);
        if (hidden) notes.push(hiddenNote(hidden));
        brain = { notes: visible.length, recent: recentNotes(visible, 5), lint: { errors: scan.value.lint.errors, warnings: scan.value.lint.warnings } };
        vaultOwner = scan.value.vault.owner && scan.value.vault.owner !== 'unknown' ? scan.value.vault.owner : null;
        displayName = scan.value.vault.displayName ?? null;
        sources.brain = scan.value.scannedAt;
      }
    }
    // The settings override (hub-settings/1 displayName) wins outright; otherwise the vault's display
    // name, then `git config user.name`, then the cleaned OS login id (see resolveGreetingName above).
    const settingsName = typeof settings.displayName === 'string' && settings.displayName.trim() ? settings.displayName.trim() : null;
    displayName = settingsName ? settingsName.split(/\s+/)[0] : await resolveGreetingName(displayName);

    const report = doctor.value;
    const toolsView = report ? {
      present: presentTools,
      lead,
      configured: report.tools.filter((tool) => tool.configured && (tool.present ?? tool.detected)).map(({ id }) => id),
      names: Object.fromEntries(report.tools.map(({ id, name }) => [id, name])),
    } : null;
    const health = {
      doctor: doctorStatus(report),
      drift: report?.drift.count ?? null,
      check: check.error ? 'error' : check.value ? (check.value.warnings > 0 ? 'warn' : 'ok') : null,
      // Whether Cairn is installed in any tool (null when doctor did not run), and what doctor wants looked at.
      installed: report ? report.tools.some((tool) => tool.configured) || report.drift.checked > 0 : null,
      issues: report ? [
        !report.node.supported && 'node',
        report.config?.readable === false && 'config',
        report.drift.count > 0 && 'drift',
        !report.installedBlocks.intact && 'blocks',
        !report.vault.found && 'vault',
        !report.sqlite.fts5 && 'search',
        report.tools.some((tool) => tool.detected && !tool.configured) && report.tools.some((tool) => tool.configured) && 'tools',
      ].filter(Boolean) : null,
    };
    const alerts = [];
    // The setup check itself failed: say so, and why, instead of showing nothing (Home stays usable).
    if (doctor.error) alerts.push({ level: 'error', message: `The setup check failed: ${doctor.error.message}`, action: 'doctor' });
    for (const finding of report?.findings ?? []) {
      if (finding.rule === 'config-invalid' || finding.rule === 'install-manifest-invalid') alerts.push({ level: 'error', message: `${finding.message} ${finding.fix ?? ''}`.trim(), action: 'doctor' });
      // The configured brain is out of reach (moved, unplugged drive): name it and lead to Setup › Brain.
      if (finding.rule === 'vault-missing') alerts.push({ level: 'warn', message: `${finding.message} Reconnect it, or give its new place in Setup.`, action: null, route: 'setup', routeId: 'brain' });
    }
    if (doctor.value && !doctor.value.node.supported) alerts.push({ level: 'error', message: doctor.value.node.message ?? `Node ${doctor.value.node.version} is not supported`, action: 'doctor' });
    // Not installed in any AI tool: the one thing that needs the person, so Home, the chip and the brief agree.
    if (health.installed === false) alerts.push({ level: 'attention', message: 'Cairn is not installed in your AI tools yet', action: 'install' });
    if (health.drift > 0) alerts.push({ level: 'warn', message: `${plural(health.drift, 'installed file')} changed or missing since the last install`, action: 'install' });
    if (health.check === 'warn') alerts.push({ level: 'warn', message: `cairn check reports ${plural(check.value.warnings, 'warning')}`, action: null });
    if (audit && !audit.error) {
      if (audit.data.counts?.warn > 0) alerts.push({ level: 'warn', message: `The audit has ${plural(audit.data.counts.warn, 'warning')}`, action: 'audit' });
      if (ageMs(audit.data.generated, now) > STALE.audit) alerts.push({ level: 'info', message: `The audit is ${ageText(audit.data.generated, now)}`, action: 'audit' });
    } else if (audit?.error) alerts.push({ level: 'warn', message: 'The latest audit is unreadable; run it again to replace it', action: 'audit' });
    else alerts.push({ level: 'info', message: 'No audit yet', action: 'audit' });
    if (replayView?.fail > 0) alerts.push({ level: 'warn', message: `${plural(replayView.fail, 'replay scenario')} failing`, action: 'replay' });
    if (!replayView) alerts.push({ level: 'info', message: 'No replay results yet', action: 'replay' });
    if (!ledger.exists || ageMs(ledger.mtime, now) > STALE.ledger) alerts.push({ level: 'info', message: ledger.exists ? `The usage ledger is ${ageText(ledger.mtime, now)}` : 'No usage collected yet', action: 'collect' });
    if (pending > 0) alerts.push({ level: 'info', message: `${plural(pending, 'proposal')} waiting for review`, action: null });
    if (brain?.lint.errors > 0) alerts.push({ level: 'warn', message: `${plural(brain.lint.errors, 'brain lint error')}`, action: null });
    // A background job that ran but asks for the user (backup-watch), while that job is still on.
    try {
      const { jobs: configured } = readMaintenanceConfig(this.home);
      for (const [id, last] of Object.entries(readMaintenanceState(this.home).jobs)) {
        if (MAINTENANCE_JOBS[id] && configured[id]?.enabled && typeof last?.attention === 'string' && last.attention) {
          alerts.push({ level: 'warn', message: `${MAINTENANCE_JOBS[id].title}: ${last.attention}`, action: null, maintenance: id });
        }
      }
    } catch (error) {
      notes.push(`background job results could not be read: ${error.message}`);
    }
    // Scheduled tasks whose last run failed, or that Cairn turned off: how many, never their names (this read is open).
    try {
      const count = tasksNeedingAttention(this.home);
      if (count) alerts.push({ level: 'warn', message: `${plural(count, 'scheduled task')} ${count === 1 ? 'needs' : 'need'} a look: the last run failed`, action: null, route: 'scheduled' });
    } catch (error) {
      notes.push(`scheduled tasks could not be read: ${error.message}`);
    }
    notes.push('automations are not recorded yet (no `cairn runs`); automations is empty');

    return {
      notes,
      data: {
        version: currentVersion(),
        owner: vaultOwner ?? loginId(),
        displayName,
        health,
        tools: toolsView,
        usage,
        quality: { replay: replayView, gates },
        proposals: { pending },
        brain,
        alerts,
        automations: [],
        sources,
      },
    };
  }

  // GET /api/brief: the same brief as `cairn brief --json`, from the cached doctor report and saved files.
  async brief() {
    const notes = [];
    const doctor = await this.doctor.get();
    if (doctor.error) notes.push(`doctor failed: ${doctor.error.message}`);
    const brief = buildBrief({
      home: this.home, vault: this.vault ?? null, now: this.now(), ledgerPath: this.ledgerPath, ledger: this.ledger(),
      doctor: doctor.value ?? null, doctorError: doctor.error?.message ?? null,
    });
    return { notes, data: brief };
  }

  // GET /api/usage?days= (the quota block always covers the current cycle, whatever `days` is)
  usage(days) {
    const ledger = this.ledger();
    const now = this.now();
    const view = usageView({ ledger, days, now, summary: this.sessionsSummary(), modelOf: (agent) => kiroAgentModel(this.roots?.kiro, agent) });
    const { settings } = this.settings();
    let kiro = null;
    try {
      // Read on every request (one row): Kiro writes through the WAL, so the file mtime is not a reliable cache key.
      kiro = readKiroState(this.roots?.kiroState);
    } catch (error) {
      view.notes.push(`Kiro usage state could not be read (${error.message}); Kiro quota from session credits only`);
    }
    if (this.githubQuota.schedule(settings.usage.copilot.github.enabled)) view.notes.push('refreshing the Copilot quota from GitHub in the background (opted in; at most every 15 minutes)');
    view.data.quota = quotaView({ rows: ledger.rows, now, usage: settings.usage, kiro, github: this.githubQuota.read(), ledgerUpdated: ledger.mtime ?? null });
    return view;
  }

  // GET /api/usage/session-titles?days=: the name each tool shows for the sessions GET /api/usage lists, read from
  // the tools' own files now (in a worker), never stored. Token-gated: a name is text the person wrote.
  async usageSessionTitles(days) {
    const view = usageView({ ledger: this.ledger(), days, now: this.now(), summary: this.sessionsSummary() });
    const sessions = view.data.sessions.map((session) => ({ harness: session.harness, id: session.session }));
    const args = { sessions, roots: this.roots ?? {} };
    const result = await this.offThread('session-titles', args, () => readSessionTitles(args));
    return { notes: result.notes, data: { schema: result.schema, days, titles: result.titles, counts: result.counts } };
  }

  // The retrieval ledger next to the usage ledger, as the CLI writes it; CAIRN_RETRIEVAL_LEDGER moves it.
  retrievalLedgerPath(env = process.env) {
    const named = env.CAIRN_RETRIEVAL_LEDGER;
    return named && named !== 'off' ? named : join(dirname(this.ledgerPath), RETRIEVAL_LEDGER);
  }

  // GET /api/usage/savings: what the brain saved, an estimate from the retrieval ledger (cairn usage savings).
  usageSavings(days) {
    const data = retrievalSavings({ days, path: this.retrievalLedgerPath(), now: this.now() });
    const notes = [data.method];
    if (!data.exists) notes.push('no retrieval ledger yet; brain ask and search write it');
    if (data.notMeasurable.questions > 0) notes.push(data.notMeasurable.stillWritten ? `${plural(data.notMeasurable.questions, 'question')} not measurable: ${data.notMeasurable.reason}` : `${plural(data.notMeasurable.questions, 'question')} recorded before source note sizes were kept are not measurable and not estimated`);
    if (data.measured.sourcesUnreadable > 0) notes.push(`${plural(data.measured.sourcesUnreadable, 'source note')} could not be read and count as 0`);
    if (data.invalidRows > 0) notes.push(`${plural(data.invalidRows, 'invalid retrieval ledger line')} skipped`);
    return { notes, data };
  }

  // GET /api/quality: saved results only, never recomputed.
  quality() {
    const notes = [];
    const replay = this.latestResult('replay');
    const baseline = this.latestResult('baseline');
    let replayData = null;
    if (!replay) notes.push('no replay results yet; run the replay action');
    else if (replay.error) notes.push(`replay results ${basename(replay.file)} are unreadable: ${replay.error}`);
    else {
      const result = replay.data;
      replayData = {
        file: basename(replay.file),
        generatedAt: result.generated ?? replay.mtime,
        since: result.since ?? null,
        summary: result.summary ?? null,
        harnesses: result.harnesses ?? [],
        scenarios: (result.scenarios ?? []).map((item) => {
          const failures = Array.isArray(item.failures) ? item.failures : [];
          if (failures.length > MAX_FAILURES) notes.push(`replay scenario ${item.id} lists the first ${MAX_FAILURES} of ${failures.length} failures (failuresOmitted)`);
          return {
            id: item.id, title: item.title ?? null, proves: item.proves ?? null, status: item.status,
            matchedSessions: item.matchedSessions ?? null, matched: item.matched ?? null,
            pass: item.pass ?? null, fail: item.fail ?? null, passRate: item.passRate ?? null,
            failures: failures.slice(0, MAX_FAILURES).map(failureView),
            failuresOmitted: Math.max(0, failures.length - MAX_FAILURES),
            ...(item.reason ? { reason: item.reason } : {}), ...(item.errors ? { errors: item.errors } : {}),
          };
        }),
      };
      this.stale(notes, 'the replay result', replayData.generatedAt, STALE.replay);
    }
    const history = [];
    const directory = resultsDir(this.home);
    const files = existsSync(directory) ? readdirSync(directory).filter((name) => /^replay-.*\.json$/.test(name)).sort() : [];
    if (files.length > HISTORY) notes.push(`replay history lists the last ${HISTORY} of ${files.length} result files`);
    for (const name of files.slice(-HISTORY)) {
      try {
        const { data } = this.files(join(directory, name));
        history.push({ file: name, generatedAt: data.generated ?? null, passRate: data.summary?.passRate ?? null, fail: data.summary?.fail ?? null });
      } catch {
        notes.push(`replay result ${name} is unreadable; left out of the history`);
      }
    }
    let baselineData = null;
    if (!baseline) notes.push('no baseline report yet; run the baseline action');
    else if (baseline.error) notes.push(`baseline report ${basename(baseline.file)} is unreadable: ${baseline.error}`);
    else {
      const result = baseline.data;
      baselineData = { file: basename(baseline.file), generatedAt: result.generated ?? baseline.mtime, windows: result.windows ?? null, gates: result.gates ?? null, deltas: result.deltas ?? null,
        likeForLike: result.likeForLike ?? null,
        // Which tools' session files this comparison read (a tool missing here was not counted at all).
        harnesses: result.skipped?.harnesses ?? null };
      this.stale(notes, 'the baseline report', baselineData.generatedAt, STALE.baseline);
    }
    return { notes, data: { replay: replayData, replayHistory: history, baseline: baselineData, starts: sessionStarts(this.sessionsSummary(), readIgnoredTools({ home: this.home })) } };
  }

  // GET /api/audit
  audit() {
    const audit = this.latestAudit();
    if (!audit) return { notes: ['no audit yet; run the audit action'], data: null };
    // 409 like every Cairn file that cannot be read (util.mjs toHubError): the file is named, the fix is to run the audit again.
    if (audit.error) throw new HubError(409, 'audit_unreadable', `The latest audit is unreadable: ${audit.error}. Run the audit again to replace it.`);
    const notes = (Array.isArray(audit.data.notRun) ? audit.data.notRun : []).filter((item) => item && typeof item === 'object').map(({ check, harness, reason }) => `audit check ${check}${harness ? ` (${harness})` : ''} not run: ${reason}`);
    this.stale(notes, 'the audit', audit.data.generated, STALE.audit);
    return { notes, data: audit.data };
  }

  // GET /api/proposals
  proposals() {
    const { proposals, unreadable } = listProposals(this.home);
    return {
      notes: unreadable.map((name) => `proposal file ${name} is unreadable; left out`),
      data: {
        pending: proposals.filter(({ status }) => status === 'proposed').length,
        proposals: proposals.map((stored) => {
          const { content, written, restored, files: _files, ...item } = viewProposal({ home: this.home, proposal: stored });
          return this.withScenarioTitle({ ...item, files: (written ?? []).map(({ file }) => file) });
        }),
      },
    };
  }

  // GET /api/proposals/:id
  proposal(id) {
    let stored;
    try {
      stored = readProposal(this.home, id);
    } catch (error) {
      if (/^(Unknown proposal|Invalid proposal id)/.test(error.message)) throw error;
      // The file is there but cannot be read: 409 naming it (like an unreadable audit), never a 500.
      throw new HubError(409, 'proposal_unreadable', `Proposal ${id} cannot be read (proposals/${id}.json: ${error.code === 'EISDIR' ? 'a folder is in its place' : error.message}). Delete the file or fix it.`);
    }
    // Recomputed protected/checks and no secret in any text or value (see viewProposal).
    const proposal = viewProposal({ home: this.home, proposal: stored });
    const content = String(proposal.content ?? '');
    const notes = content.length > MAX_PREVIEW ? [`content preview shows the first ${MAX_PREVIEW} of ${content.length} characters`] : [];
    // `files` keeps meaning "files written" as before; the proposal's own files are in `proposedFiles` (paths only; the text is `content`).
    const { files: proposed, ...rest } = proposal;
    let preview = null;
    try {
      preview = previewProposal({ home: this.home, proposal: stored });
    } catch (error) {
      notes.push(`no preview: ${error.message}`);
    }
    return { notes, data: this.withScenarioTitle({ ...rest, proposedFiles: proposed.map(({ path }) => path), preview, content: content.slice(0, MAX_PREVIEW), contentLength: content.length, contentTruncated: content.length > MAX_PREVIEW }) };
  }

  // Renders every adapter, measures the budget and previews the install: hundreds of milliseconds with
  // a few packs, seconds with many agents. Off the server's thread when workers are on (it used to stall
  // every screen at start and again each time the 30 s snapshot refreshed).
  async computeInstall() {
    const { home, adapters, budgetAdapters } = this;
    return this.offThread('install-view', {}, () => computeInstallView({ home, adapters, budgetAdapters }));
  }


  // GET /api/install
  async install() {
    const [snapshot, doctor] = await Promise.all([this.installSnapshot.get(), this.doctor.get()]);
    if (!snapshot.value) throw new HubError(500, 'install_failed', `Install state could not be computed: ${snapshot.error?.message ?? 'unknown error'}`);
    return { notes: [...snapshot.value.notes], data: { ...snapshot.value.data, doctor: doctor.value, doctorStatus: doctorStatus(doctor.value) } };
  }

  // GET /api/agents: team roster from the enabled packs, usage from the latest audit.
  agents() {
    const notes = [];
    const packs = installPackNames({ home: this.home });
    const audit = this.latestAudit();
    const unusedChecks = audit?.data && Array.isArray(audit.data.checks) ? audit.data.checks.filter((item) => item?.check === 'unused') : [];
    if (!audit) notes.push('usage counts unavailable: no audit yet (run the audit action)');
    else if (audit.error) notes.push(`usage counts unavailable: the latest audit is unreadable (${audit.error})`);
    else {
      for (const check of unusedChecks.filter(({ status }) => status !== 'ran')) notes.push(`no ${check.harness ?? 'copilot'} usage counts: ${check.reason}`);
      this.stale(notes, 'the audit (usage counts)', audit.data.generated, STALE.audit);
    }
    const usageFor = (kind, name) => {
      const usage = {};
      for (const check of unusedChecks.filter(({ status }) => status === 'ran')) {
        usage[check.harness ?? 'copilot'] = check.summary?.usage?.[kind]?.[name] ?? (kind === 'agents' ? { dispatches: 0, selected: 0, sessions: 0 } : { loads: 0, sessions: 0 });
      }
      return usage;
    };
    // An agent the person turned off is not on the team: it is listed apart, so the screen can say where it went.
    let choices = new Map();
    try { choices = readAgentsOff(readUserConfig({ home: this.home })).off; } catch { choices = new Map(); }
    // The agents of an optional module that is off are not on the team either; the Packs screen shows them.
    const leftOut = new Set(resolvePackSet(packs, { home: this.home }).modulesOff.flatMap(({ pack, agents: names }) => names.map((agent) => `${pack}/${agent}`)));
    const turnedOff = [];
    const agents = packs.filter((pack) => pack !== PERSONAL_PACK).flatMap((pack) => packAgents(pack).filter((agent) => {
      if (leftOut.has(`${pack}/${agent.name}`)) return false;
      if (!agentIsOff(choices, pack, agent.name)) return true;
      turnedOff.push({ name: agent.name, pack });
      return false;
    }).map((agent) => ({
      name: agent.name,
      pack,
      description: agent.description ?? '',
      tier: agent.tier ?? null,
      tools: agent.tools ?? [],
      userInvocable: isUserInvocable(agent),
      contract: agent.contract ?? '',
      usage: usageFor('agents', agent.name),
    })));
    const skills = inventory({ home: this.home, packs }).filter(({ kind }) => kind === 'skill')
      .map(({ name, pack, installed, description }) => ({ name, pack, installed, description, usage: usageFor('skills', name) }));
    const shadowed = skills.filter(({ installed }) => !installed);
    if (shadowed.length) notes.push(`${plural(shadowed.length, 'skill')} not rendered because an earlier pack or core has the same name: ${shadowed.map(({ pack, name }) => `${pack}/${name}`).join(', ')}`);
    const models = readModelsConfig({ home: this.home });
    // What the enabled packs contribute (catalogues, tier sets, presets), and the config the adapters
    // render from once the user's own settings are layered on it.
    const packModels = withPacksHome(this.home, () => selectedPackModels(packs));
    const rendered = withPackModels(models, packModels);
    if (rendered.tierSetMissing) notes.push(`tier set ${models.tierSet} is not shipped by any enabled pack; it is ignored until its pack is enabled again`);
    // Where lineups and presets can come from: every pack added from outside Cairn, whether it is on,
    // whether it can load, and what model settings it ships. Lets the Team screen say why a pack's
    // presets are missing (pack off, pack unreadable, or no models.json yet) instead of showing nothing.
    const counted = (pack) => ({
      tierSets: Object.values(packModels.tierSets).filter((item) => item.pack === pack).length,
      presets: Object.values(packModels.presets).filter((item) => item.pack === pack).length,
    });
    const shipsModels = new Set([...Object.values(packModels.tierSets), ...Object.values(packModels.presets)].map(({ pack }) => pack));
    const packSources = readPackRecords({ home: this.home })
      .filter((record) => record.origin === 'external' && !record.skipRules?.includes('pack-id-taken'))
      .map((record) => ({
        pack: record.id,
        enabled: packs.includes(record.id),
        loads: !record.skip,
        ships: shipsModels.has(record.id) || Boolean(record.contributes?.some(({ kind }) => kind === 'models')),
        ...counted(record.id),
      }));
    for (const agent of agents) {
      agent.effectiveTier = effectiveTier(agent.name, agent.tier, models);
      const resolved = MODEL_TOOLS.map((tool) => [tool, resolveModel(tool, agent.name, agent.effectiveTier, rendered)]);
      // Claude Code has no "tool default" per agent: without a mapping the adapter renders the tier's alias.
      for (const [tool, result] of resolved) {
        if (tool === 'claude-code' && !result.model) result.model = claudeCodeModel(agent.effectiveTier, null);
      }
      agent.models = Object.fromEntries(resolved.map(([tool, { model }]) => [tool, model]));
      agent.modelSources = Object.fromEntries(resolved.map(([tool, { source, skipped }]) => [tool, { source, skipped }]));
    }
    // Never auto-switches a preset: only a plain, honest note when a tool's quota is already running hot.
    let quotaSuggestion = null;
    try {
      const quota = this.usage(30).data.quota;
      const hot = ['copilot', 'kiro'].filter((tool) => ['orange', 'red'].includes(quota?.[tool]?.level));
      if (hot.length > 0 && models.activePreset !== 'economy') {
        quotaSuggestion = `${hot.join(' and ')} quota is running high this cycle; the Economy preset lowers several roles to a lighter tier (you choose whether to apply it)`;
      }
    } catch {
      // Quota is best-effort here; the Team screen already shows it is unavailable on the Usage screen.
    }
    return {
      notes,
      data: {
        packs, agents, turnedOff, skills, auditGenerated: audit?.data?.generated ?? null,
        models: {
          ...models, presets: allPresets(models, packPresetTiers(packModels)), tools: [...MODEL_TOOLS], tiers: [...TIERS], quotaSuggestion,
          packTierSets: Object.entries(packModels.tierSets).map(([id, { title, pack, mappings }]) => ({ id, title, pack, mappings })),
          packPresets: Object.entries(packModels.presets).map(([id, { title, pack }]) => ({ id, title, pack })),
          packCatalogs: packModels.catalogs,
          tierSetMissing: rendered.tierSetMissing,
          packSources,
        },
      },
    };
  }

  // GET /api/brain/context
  // The session summary without the tools switched off in Setup (an ignored tool shows nowhere).
  workSummary() {
    const summary = this.sessionsSummary();
    const ignored = readIgnoredTools({ home: this.home });
    if (!summary || !ignored.length) return summary;
    return { ...summary, sessions: Object.fromEntries(Object.entries(summary.sessions ?? {}).filter(([, session]) => !ignored.includes(session.harness))) };
  }

  // GET /api/agents/work?days=&tool=: how the agents shared the work (core/hub/work.mjs). Reads the
  // session summary only, never a transcript.
  work(days, tool) {
    const view = workView({ summary: this.workSummary(), days, now: this.now(), tool });
    if (view.data.summaryGenerated) this.stale(view.notes, 'the session summary', view.data.summaryGenerated, STALE.audit);
    return view;
  }

  // GET /api/agents/work/session?tool=&id=: one session's trace.
  workSession(tool, id) {
    if (!validSessionId(id)) throw new HubError(400, 'invalid_query', 'id must be a session id');
    const view = workSession({ summary: this.workSummary(), tool, id });
    if (!view) throw new HubError(404, 'not_found', `No summarized ${tool} session ${id}: run the collect action`);
    return view;
  }

  // GET /api/agents/work/messages?tool=&id=: what the agents said to each other in one session, read from
  // its file now (in a worker), secrets masked, never stored. Only on request from the trace.
  async workMessages(tool, id) {
    if (!validSessionId(id)) throw new HubError(400, 'invalid_query', 'id must be a session id');
    if (readIgnoredTools({ home: this.home }).includes(tool)) throw new HubError(404, 'not_found', `${tool} is switched off in Setup`);
    const notes = [];
    if (!MESSAGE_HARNESSES.includes(tool)) return { notes, data: { schema: 'cairn.work-messages/1', harness: tool, id, available: false, reason: 'not-supported', messages: [], omitted: 0 } };
    const data = await this.offThread('work-messages', { tool, id, roots: this.roots ?? {} }, () => sessionMessages({ harness: tool, id, roots: this.roots ?? {} }));
    if (data.messages.some((message) => message.masked)) notes.push('some text looked like a secret and is masked');
    return { notes, data };
  }

  async brainContext() {
    // Validated fresh on every call (never only from the cached scan): a brain removed from the
    // registry, or made unreachable, while it was active is refused at once, not after the next TTL.
    this.activeBrainTarget();
    const scan = await this.brainScan();
    const { hidden, data } = brainContextView(scan, this.settings().settings.showRestricted);
    return { notes: hidden ? [hiddenNote(hidden)] : [], data: { ...data, activeBrain: this.activeBrainInfo() } };
  }

  // GET /api/brain/search?q=&type=&limit=
  // The folder of the Cairn home where a read-only brain's search index is kept, or null to read its notes.
  indexHomeFor(target) {
    return target.readOnly && target.indexable ? join(this.home, 'cache', 'brain-index') : null;
  }

  // `brain` (an id, or `own`) searches that brain without switching the active one, under that brain's own rules.
  async brainSearch({ q, type, limit, brain = '' }) {
    this.requireVault();
    if (!q || !q.trim()) throw new HubError(400, 'invalid_query', 'q is required');
    if (q.length > 200) throw new HubError(400, 'invalid_query', 'q is limited to 200 characters');
    if (type && !NOTE_TYPES.includes(type)) throw new HubError(400, 'invalid_query', `type must be one of ${NOTE_TYPES.join(', ')}`);
    const target = brain ? this.brainTargetFor(brain) : this.activeBrainTarget();
    const { hidden, results } = await brainSearchView(target.root, {
      q: q.trim(), type, limit, audience: target.audience, readOnly: Boolean(target.readOnly), foreign: target.foreign, indexHome: this.indexHomeFor(target),
    }, this.settings().settings.showRestricted);
    // Freshness and privacy come from the brain snapshot (the index does not carry them); the snapshot
    // scans the same root this search just read, so they always describe the active brain's notes.
    // Another brain asked by id has no snapshot: its hits carry what the index knows, nothing from this one.
    const active = !brain || target.root === this.activeBrainTarget().root;
    const scan = active ? await this.brain.get() : null;
    const byPath = new Map((scan?.value?.notes ?? []).map((note) => [note.path, note]));
    const notes = hidden ? [`${plural(hidden, 'restricted result')} (privacy: red) hidden; set showRestricted in the hub settings to show them`] : [];
    const missing = active ? results.filter(({ path }) => !byPath.has(path)).length : 0;
    if (missing) notes.push(`${plural(missing, 'result')} ${missing === 1 ? 'is' : 'are'} not in the last brain scan yet; their updated and privacy are null until the next scan`);
    const enriched = results.map((result) => {
      const known = byPath.get(result.path);
      return {
        ...result, updated: known?.updated ?? null, privacy: known?.privacy ?? result.privacy ?? null, brain: target.id,
      };
    });
    return { notes, data: { query: q.trim(), type: type || null, limit, results: enriched } };
  }

  // GET /api/brain/search/all?q=&type=&limit=: one search across every readable brain (own vault plus
  // each registered, reachable, local brain), each under exactly the rules of its own search: privacy
  // red behind showRestricted for brains of your own, the cross-brain classification ceiling for the
  // others, the foreign floor for foreign brains. URL-backed and unreachable brains are listed in
  // `skipped`, never searched. Hits from all brains are merged by score.
  async brainSearchAll({ q, type, limit }) {
    this.requireVault();
    if (!q || !q.trim()) throw new HubError(400, 'invalid_query', 'q is required');
    if (q.length > 200) throw new HubError(400, 'invalid_query', 'q is limited to 200 characters');
    if (type && !NOTE_TYPES.includes(type)) throw new HubError(400, 'invalid_query', `type must be one of ${NOTE_TYPES.join(', ')}`);
    const query = q.trim();
    const showRestricted = this.settings().settings.showRestricted;
    const activeId = this.activeBrainInfo().id ?? null;
    let registered = [];
    try {
      registered = loadBrains(this.vault).brains;
    } catch {
      registered = [];
    }
    const targets = [{ id: null }, ...registered.map((brain) => ({ id: brain.id }))];
    const brains = [];
    const skipped = [];
    const hits = [];
    let hidden = 0;
    for (const { id } of targets) {
      // One brain at a time, giving the server a turn in between: a search across dozens of brains then
      // never holds every other screen (and the app's health check) for its whole length.
      await new Promise((resolveTurn) => setImmediate(resolveTurn));
      let target;
      try {
        target = this.brainTargetFor(id);
      } catch (error) {
        skipped.push({ id, reason: error.code === 'brain_not_found' ? 'not registered' : String(error.message) });
        continue;
      }
      try {
        const found = await brainSearchView(target.root, {
          q: query, type, limit, audience: target.audience, readOnly: Boolean(target.readOnly), foreign: target.foreign, indexHome: this.indexHomeFor(target),
          // Across every brain, FTS5 candidates first (the ladder's path for big brains) rather than scoring
          // each note: the search box answers while typing even with dozens of brains (scripts/hub-stress.mjs).
          strategy: 'fts',
        }, showRestricted);
        hidden += found.hidden;
        brains.push({ id: target.id, kind: target.kind, hits: found.results.length, hidden: found.hidden, active: target.id === activeId });
        for (const result of found.results) hits.push({ ...result, brain: target.id, activeBrain: target.id === activeId });
      } catch (error) {
        skipped.push({ id, reason: `search failed: ${String(error.message).split('\n')[0]}` });
      }
    }
    hits.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
    const notes = hidden ? [`${plural(hidden, 'restricted result')} hidden across brains (privacy: red, or above a shared brain's ceiling)`] : [];
    if (skipped.length) notes.push(`${plural(skipped.length, 'brain')} not searched: ${skipped.map((s) => s.id).join(', ')}`);
    return { notes, data: { query, type: type || null, limit, active: activeId, brains, skipped, results: hits.slice(0, limit) } };
  }

  // GET /api/brain/note?path=&mode=&section=&brain=
  brainNote({ path, mode, section, brain = '' }) {
    this.requireVault();
    if (!path) throw new HubError(400, 'invalid_query', 'path is required');
    if (!['summary', 'outline', 'section'].includes(mode)) throw new HubError(400, 'invalid_query', 'mode must be summary, outline or section');
    if (mode === 'section' && !section) throw new HubError(400, 'invalid_query', 'section is required with mode=section');
    const target = brain ? this.brainTargetFor(brain) : this.activeBrainTarget();
    const note = brainNoteView(target.root, { path, mode, section }, this.settings().settings.showRestricted, target.audience, target.foreign);
    return { notes: [], data: { ...note, obsidianUri: obsidianUri(target.root, note.path), brain: target.id } };
  }

  // GET /api/packs/item?pack=&kind=&name=: one part of a pack, opened (core/pack-item.mjs), on or off alike.
  packItem({ pack = '', kind = '', name = '' } = {}) {
    if (!PACK_ITEM_KINDS.includes(kind)) throw new HubError(400, 'bad_request', `kind must be one of ${PACK_ITEM_KINDS.join(', ')}`);
    const record = readPackRecords({ home: this.home }).find((item) => item.id === pack && !item.skipRules?.includes('pack-id-taken'));
    if (!record) throw new HubError(404, 'not_found', `Unknown pack: ${pack}`);
    const item = packItem(record, kind, name);
    if (!item) throw new HubError(404, 'not_found', `Pack ${pack} has no ${kind}${name ? ` ${name}` : ''} to show`);
    return { notes: item.cut ? ['Long text: only the start is shown.'] : [], data: item };
  }

  // GET /api/learning: what the sessions taught, what comes back at the start of one, and the notes a newer one
  // seems to have overtaken (core/learn/learn.mjs). It holds words the person typed: the route asks for the token.
  async learning() {
    const args = { vault: this.vault ?? null };
    const view = await this.offThread('learning-view', args, () => learningView({ home: this.home, ...args }));
    const { enabled, everyHours } = readMaintenanceConfig(this.home).jobs[LEARN_JOB];
    return { notes: view.problem ? ['the list of proposals cannot be read; it starts empty'] : [], data: { on: enabled, everyHours, ...view } };
  }

  // GET /api/brain/graph?brain=: the brain explorer's map (core/brain/graph.mjs): every note the screen may show,
  // the links between them and the wanted notes. Any readable brain, without switching the active one, under
  // that brain's own rules (privacy red behind showRestricted for your own, the ceiling for shared ones).
  // Read in a worker (a few thousand files), kept 20 seconds per brain so moving between tabs is instant.
  async brainGraph({ brain = '' } = {}) {
    this.requireVault();
    const target = brain ? this.brainTargetFor(brain) : this.activeBrainTarget();
    const showRestricted = Boolean(this.settings().settings.showRestricted);
    const key = `${target.root}\0${showRestricted}`;
    this.graphCache ??= new Map();
    const hit = this.graphCache.get(key);
    if (hit && Date.now() - hit.at < 20000) return hit.view;
    const args = { vault: target.root, audience: target.audience, foreign: target.foreign, showRestricted, id: target.id };
    const data = await this.offThread('brain-graph', args, () => brainGraph(target.root, args));
    const notes = [];
    if (data.hidden.notes) notes.push(`${plural(data.hidden.notes, 'note')} not shown here (private, or above this brain's sharing ceiling)${showRestricted || target.audience ? '' : '; set showRestricted in the hub settings to show private notes'}`);
    if (data.cut.notes) notes.push(`${plural(data.cut.notes, 'note')} left out: the map keeps the ${data.max} most linked`);
    const view = { notes, data: { ...data, brain: { id: target.id, kind: target.kind } } };
    this.graphCache.set(key, { at: Date.now(), view });
    if (this.graphCache.size > 12) this.graphCache.delete(this.graphCache.keys().next().value);
    return view;
  }

  // GET /api/brain/adaptation?brain=: how Cairn reads a brain that does not follow its format (core/brain/adapt.mjs),
  // measured from up to 2,000 of its pages, in a worker. `map` tries other fields; nothing is written.
  async measureBrain(id, map = {}) {
    this.requireVault();
    const target = this.brainTargetFor(id);
    if (!target.foreign) throw new HubError(409, 'refused', `${id || 'Your main vault'} follows Cairn's format: Cairn reads it as it is.`);
    const args = { vault: this.vault, id, map };
    return this.offThread('brain-adaptation', args, () => readAdaptation(this.vault, id, { map }));
  }

  async brainAdaptation({ brain = '' } = {}) {
    const { card, changed } = await this.measureBrain(brain);
    const { stored: _stored, ...data } = card;
    return { notes: [], data: { ...data, brain, inUse: !changed } };
  }

  // GET /api/brain/health
  async brainHealth() {
    const scan = await this.brainScan();
    const target = this.activeBrainTarget();
    const { notes, data } = brainHealthView(scan, target.root, this.settings().settings.showRestricted);
    return { notes, data: { ...data, activeBrain: this.activeBrainInfo() } };
  }

  // PUT /api/settings
  saveSettings(body) {
    const kept = [];
    const data = writeSettings(this.home, body, { kept });
    return { notes: kept.map((path) => `the settings file that could not be read was kept as ${path}`), data };
  }
}
