#!/usr/bin/env node
// Big-brain benchmark: `node scripts/brain-bench.mjs [--notes 10000] [--queries 40] [--seed 7] [--json] [--keep]`.
//
// Generates a synthetic multilingual brain (English, French with accents, Chinese and Japanese written without
// spaces) from a fixed seed in a temporary folder, registers a few small pod brains with cards, then measures
// what a person waits for on a big brain:
//   - index build:        `cairn brain index` (full re-read and re-hash of every note);
//   - incremental index:  the write path re-indexing 1 % of the notes after an edit, and a refresh with no change;
//   - ask:                `brain ask` (context pack: freshness check, search, pack) p50 / p95 / max, plus how
//                         often the note a question was written from is in the pack;
//   - ask, other brain:   the same against a registered brain read-only (`--brain ID`), read directly, no index;
//   - route:              choosing brains from their cards, p50 / p95;
//   - pack tokens:        the pack's own estimate (about four characters per token) against the brain's budget.
// Nothing outside the temporary folder is read or written (CAIRN_HOME points into it). The numbers depend on
// the machine; docs/BENCHMARK.md keeps a dated run, and test/brain-bench.test.mjs keeps a small size in CI.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { cpus, tmpdir, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const ROLES = { concept: 'Knowledge', reference: 'Knowledge', decision: 'Knowledge', gotcha: 'Knowledge', procedure: 'Procedures', system: 'Systems' };
const TYPES = Object.keys(ROLES);
const LANGUAGES = [['en', 0.55], ['fr', 0.30], ['zh', 0.10], ['ja', 0.05]];
const WORDS = {
  en: {
    subject: ['gateway', 'billing', 'ledger', 'invoice', 'deployment', 'backup', 'certificate', 'firewall', 'payroll', 'mortgage', 'pension', 'vaccine', 'allergy', 'garden', 'boiler', 'insurance', 'warranty', 'passport', 'kubernetes', 'database', 'replica', 'queue', 'scheduler', 'tenant', 'contract', 'budget', 'forecast', 'pipeline', 'release', 'rollback'],
    verb: ['rotates', 'renews', 'validates', 'archives', 'migrates', 'throttles', 'reconciles', 'audits', 'restores', 'schedules', 'encrypts', 'replicates'],
    filler: ['the', 'team', 'every', 'month', 'after', 'review', 'with', 'owner', 'when', 'needed', 'before', 'deadline', 'and', 'checks', 'the', 'logs', 'from', 'previous', 'run', 'so', 'nothing', 'is', 'lost'],
  },
  fr: {
    subject: ['passerelle', 'facturation', 'comptabilité', 'facture', 'déploiement', 'sauvegarde', 'certificat', 'pare-feu', 'paie', 'hypothèque', 'retraite', 'vaccin', 'allergie', 'jardin', 'chaudière', 'assurance', 'garantie', 'passeport', 'impôts', 'mutuelle', 'réplique', 'file', 'planificateur', 'locataire', 'contrat', 'budget', 'prévision', 'chaîne', 'livraison', 'retour'],
    verb: ['renouvelle', 'valide', 'archive', 'migre', 'limite', 'rapproche', 'vérifie', 'restaure', 'planifie', 'chiffre', 'réplique', 'déclare'],
    filler: ['le', 'service', 'chaque', 'mois', 'après', 'revue', 'avec', 'le', 'responsable', 'quand', 'nécessaire', 'avant', 'échéance', 'et', 'contrôle', 'les', 'journaux', 'du', 'passage', 'précédent', 'sans', 'rien', 'perdre'],
  },
  zh: {
    subject: ['网关', '账单', '账本', '发票', '部署', '备份', '证书', '防火墙', '工资', '房贷', '养老金', '疫苗', '过敏', '花园', '锅炉', '保险', '保修', '护照', '数据库', '队列'],
    verb: ['轮换', '续订', '验证', '归档', '迁移', '限流', '对账', '审计', '恢复', '调度'],
    filler: ['团队', '每个月', '在审查之后', '与负责人一起', '在截止日期之前', '检查日志', '确保没有遗漏'],
  },
  ja: {
    subject: ['ゲートウェイ', '請求', '台帳', '請求書', 'デプロイ', 'バックアップ', '証明書', 'ファイアウォール', '給与', '住宅ローン', '年金', 'ワクチン', '保険', 'パスポート', 'データベース'],
    verb: ['更新する', '検証する', '保存する', '移行する', '制限する', '照合する', '監査する', '復元する'],
    filler: ['チームは', '毎月', 'レビューの後に', '担当者と', '期限の前に', 'ログを確認し', '何も失わない'],
  },
};
const POD_BRAINS = [
  { id: 'finance', vocabulary: ['budget', 'invoice', 'mortgage', 'pension', 'impôts', 'facture', 'hypothèque', 'retraite'] },
  { id: 'health', vocabulary: ['vaccine', 'allergy', 'insurance', 'vaccin', 'allergie', 'mutuelle'] },
  { id: 'home', vocabulary: ['garden', 'boiler', 'warranty', 'jardin', 'chaudière', 'garantie'] },
  { id: 'platform', vocabulary: ['gateway', 'kubernetes', 'database', 'deployment', 'passerelle', 'déploiement'] },
];

/** mulberry32: small, fast, deterministic. */
export function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = (random, list) => list[Math.floor(random() * list.length)];

function language(random) {
  let roll = random();
  for (const [code, share] of LANGUAGES) {
    if (roll < share) return code;
    roll -= share;
  }
  return 'en';
}

function sentence(random, lang, words) {
  const pool = WORDS[lang];
  const joiner = lang === 'zh' || lang === 'ja' ? '' : ' ';
  const parts = [];
  for (let index = 0; index < words; index += 1) {
    const roll = random();
    parts.push(roll < 0.25 ? pick(random, pool.subject) : roll < 0.35 ? pick(random, pool.verb) : pick(random, pool.filler));
  }
  return `${parts.join(joiner)}${lang === 'zh' || lang === 'ja' ? '。' : '.'}`;
}

function noteText({ index, type, lang, subjects, verb, random }) {
  const joiner = lang === 'zh' || lang === 'ja' ? '' : ' ';
  const title = `${subjects.join(joiner)}${joiner}${verb}${joiner}${index}`;
  const summary = `${sentence(random, lang, 10).slice(0, -1)}${joiner}${subjects.join(joiner)}${lang === 'zh' || lang === 'ja' ? '。' : '.'}`;
  const sections = type === 'procedure' ? ['When to use', 'Steps', 'Validation', 'Rollback', 'Sources'] : ['Details', 'Sources'];
  const paragraphs = sections.map((section) => {
    const count = 2 + Math.floor(random() * 4);
    return `## ${section}\n\n${Array.from({ length: count }, () => sentence(random, lang, 12 + Math.floor(random() * 20))).join(' ')}\n`;
  });
  const status = random() < 0.05 ? 'superseded' : 'active';
  const frontmatter = [
    '---',
    `id: 0190${String(index).padStart(8, '0')}-0000-7000-8000-000000000000`,
    `type: ${type}`,
    `summary: "${summary.replaceAll('"', "'")}"`,
    'owner: bench',
    'origin: bench-vault',
    'visibility: personal',
    'classification: internal',
    'privacy: green',
    `status: ${status}`,
    'confidence: medium',
    'created: 2026-01-01',
    'updated: 2026-01-01',
    `tags: [${subjects.join(', ')}]`,
    `sources: ["[[Source ${index % 97}]]"]`,
    '---',
  ].join('\n');
  return { title, summary, text: `${frontmatter}\n# ${title}\n\n${paragraphs.join('\n')}` };
}

/** Writes `notes` notes into `vault` from `seed`. Returns what the questions are built from. */
export function generateBrain(vault, { notes, seed = 7 } = {}) {
  const random = seededRandom(seed);
  mkdirSync(join(vault, '_brain'), { recursive: true });
  writeFileSync(join(vault, '_brain', 'config.json'), `${JSON.stringify({ schema_version: 2, vault_id: 'bench-vault', owner: 'bench' }, null, 2)}\n`);
  writeFileSync(join(vault, '_brain', 'card.json'), `${JSON.stringify({ schema: 'cairn.brain-card/1', scope: 'Synthetic benchmark brain.', topics: ['bench'], vocabulary: ['bench'], languages: ['en', 'fr', 'zh', 'ja'] }, null, 2)}\n`);
  for (const folder of new Set(Object.values(ROLES))) mkdirSync(join(vault, folder), { recursive: true });
  const samples = [];
  let bytes = 0;
  const languages = {};
  for (let index = 0; index < notes; index += 1) {
    const type = pick(random, TYPES);
    const lang = language(random);
    const pool = WORDS[lang];
    const subjects = [pick(random, pool.subject), pick(random, pool.subject)];
    const verb = pick(random, pool.verb);
    const note = noteText({ index, type, lang, subjects, verb, random });
    const rel = `${ROLES[type]}/n${String(index).padStart(6, '0')}.md`;
    writeFileSync(join(vault, rel), note.text);
    bytes += Buffer.byteLength(note.text);
    languages[lang] = (languages[lang] ?? 0) + 1;
    samples.push({ rel, lang, subjects, verb, index });
  }
  return { samples, bytes, languages };
}

function podBrain(dir, { id, vocabulary }, random, size) {
  const vault = join(dir, `pod-${id}`);
  mkdirSync(join(vault, '_brain'), { recursive: true });
  mkdirSync(join(vault, 'Knowledge'), { recursive: true });
  writeFileSync(join(vault, '_brain', 'config.json'), JSON.stringify({ schema_version: 2, vault_id: `pod-${id}`, owner: 'bench' }));
  writeFileSync(join(vault, '_brain', 'card.json'), JSON.stringify({ schema: 'cairn.brain-card/1', scope: `The ${id} brain.`, topics: [id], vocabulary, languages: ['en', 'fr'] }));
  for (let index = 0; index < size; index += 1) {
    const lang = random() < 0.6 ? 'en' : 'fr';
    const subjects = [pick(random, vocabulary), pick(random, WORDS[lang].subject)];
    writeFileSync(join(vault, 'Knowledge', `p${index}.md`), noteText({ index, type: 'concept', lang, subjects, verb: pick(random, WORDS[lang].verb), random }).text);
  }
  return vault;
}

/** Questions written from notes of the brain: the target note is the one the words come from. */
function questions(samples, count, random) {
  const asked = [];
  for (let index = 0; index < count; index += 1) {
    const sample = samples[Math.floor(random() * samples.length)];
    const pool = WORDS[sample.lang];
    const joiner = sample.lang === 'zh' || sample.lang === 'ja' ? '' : ' ';
    const lead = { en: 'how does the', fr: 'comment le', zh: '如何', ja: 'どうやって' }[sample.lang];
    asked.push({ query: [lead, ...sample.subjects, sample.verb].join(joiner), target: sample.rel, lang: sample.lang, also: pick(random, pool.filler) });
  }
  return asked;
}

export function percentile(values, share) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(share * sorted.length) - 1)];
}

const round = (value, digits = 1) => (value === null ? null : Math.round(value * 10 ** digits) / 10 ** digits);
const stats = (values) => ({ p50: round(percentile(values, 0.5)), p95: round(percentile(values, 0.95)), max: round(Math.max(...values)), n: values.length });

async function timed(fn) {
  const started = performance.now();
  const value = await fn();
  return { ms: performance.now() - started, value };
}

/** Runs the benchmark. Returns a plain object (what --json prints). */
export async function runBench({ notes = 10_000, queries = 40, seed = 7, keep = false, pods = 4, podNotes = 300, otherBrainQueries = 5 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'cairn-brain-bench-'));
  const savedHome = process.env.CAIRN_HOME;
  process.env.CAIRN_HOME = join(dir, '.cairn');
  try {
    const vault = join(dir, 'brain');
    const random = seededRandom(seed + 1);
    const { generate, retrieval, pack, route, brains } = {
      generate: await timed(() => generateBrain(vault, { notes, seed })),
      retrieval: await import('../core/brain/retrieval.mjs'),
      pack: await import('../core/brain/pack.mjs'),
      route: await import('../core/brain/route.mjs'),
      brains: await import('../core/brain/brains.mjs'),
    };
    const { samples, bytes, languages } = generate.value;
    for (const pod of POD_BRAINS.slice(0, pods)) {
      const path = podBrain(dir, pod, random, podNotes);
      brains.upsertBrain({ id: pod.id, kind: 'pod', access: 'read', path }, vault);
    }

    const build = await timed(() => retrieval.buildBrainIndex(vault));
    const indexFile = join(vault, '_brain', 'cache', build.value.backend === 'sqlite' ? 'index.sqlite' : 'index.json');
    let indexBytes = null;
    try { indexBytes = statSync(indexFile).size; } catch { /* reported as null */ }

    // Incremental: the write path re-indexes the notes it just wrote (1 % of the brain, at least one).
    const changed = samples.filter((_, index) => index % 100 === 0).map(({ rel }) => rel);
    for (const rel of changed) writeFileSync(join(vault, rel), `${readFileSync(join(vault, rel), 'utf8')}\nEdited for the benchmark.\n`);
    const incremental = await timed(() => retrieval.indexWrittenNotes(vault, changed));

    const asked = questions(samples, queries, random);
    const budget = (await import('../core/brain/config.mjs')).loadVaultConfig(vault).retrieval.budget ?? pack.DEFAULT_PACK_BUDGET;
    const askMs = [];
    const tokens = [];
    let found = 0;
    let overBudget = 0;
    const strategies = {};
    for (const { query, target } of asked) {
      const { ms, value } = await timed(() => pack.buildContextPack(vault, query));
      askMs.push(ms);
      tokens.push(value.pack.tokens);
      if (value.pack.tokens > value.pack.budget) overBudget += 1;
      if (value.pack.results.some((result) => result.path === target)) found += 1;
      strategies[value.ladder.strategy] = (strategies[value.ladder.strategy] ?? 0) + 1;
    }
    // A long-lived process (the MCP server, the hub) watches the brain, so an ask refreshes only what changed
    // instead of checking every note's size and time like a one-shot CLI ask does.
    const watcher = retrieval.watchBrainVault(vault);
    const watchedMs = [];
    try {
      await pack.buildContextPack(vault, asked[0].query);
      for (const { query } of asked) watchedMs.push((await timed(() => pack.buildContextPack(vault, query))).ms);
    } finally {
      watcher.close();
    }
    const alsoMs = [];
    for (const { query, also } of asked.slice(0, Math.min(10, asked.length))) {
      alsoMs.push((await timed(() => pack.buildContextPack(vault, query, { also: [also] }))).ms);
    }
    // Another brain read with --brain: read-only, never indexed by Cairn, so every ask reads every note.
    const otherMs = [];
    for (const { query } of asked.slice(0, otherBrainQueries)) {
      otherMs.push((await timed(() => pack.buildContextPack(vault, query, { readOnly: true }))).ms);
    }
    const routeMs = [];
    const routedMs = [];
    let routedTokensMax = 0;
    for (const { query } of asked) routeMs.push((await timed(() => route.routeQuestion(vault, query))).ms);
    for (const { query } of asked.slice(0, Math.min(10, asked.length))) {
      const { ms, value } = await timed(() => pack.buildRoutedPack(vault, query));
      routedMs.push(ms);
      routedTokensMax = Math.max(routedTokensMax, value.pack.tokens);
      if (value.pack.tokens > value.pack.budget) overBudget += 1;
    }
    return {
      date: new Date().toISOString(),
      machine: { node: process.version, platform: `${process.platform} ${process.arch}`, cpu: cpus()[0]?.model ?? 'unknown', cores: cpus().length, memoryGb: Math.round(totalmem() / 2 ** 30) },
      brain: { notes, seed, megabytes: round(bytes / 2 ** 20), languages, pods: pods ? `${pods} x ${podNotes} notes` : 'none' },
      index: {
        backend: build.value.backend, buildMs: round(build.ms, 0), indexed: build.value.notes, skipped: build.value.skipped?.length ?? 0,
        indexMegabytes: indexBytes === null ? null : round(indexBytes / 2 ** 20),
        incrementalMs: round(incremental.ms, 0), incrementalNotes: changed.length, incrementalStatus: incremental.value.status,
      },
      ask: { ...stats(askMs), strategies, foundTarget: round(found / asked.length, 2) },
      askWatched: stats(watchedMs),
      askWithAlso: stats(alsoMs),
      askOtherBrain: stats(otherMs),
      route: stats(routeMs),
      routedAsk: stats(routedMs),
      tokens: { budget, p50: percentile(tokens, 0.5), p95: percentile(tokens, 0.95), max: Math.max(...tokens, routedTokensMax), overBudget },
      generateMs: round(generate.ms, 0),
      ...(keep ? { dir } : {}),
    };
  } finally {
    if (savedHome === undefined) delete process.env.CAIRN_HOME;
    else process.env.CAIRN_HOME = savedHome;
    if (!keep) rmSync(dir, { recursive: true, force: true });
  }
}

export function formatBench(result) {
  const { machine, brain, index, ask, askWatched, askWithAlso, askOtherBrain, route, routedAsk, tokens } = result;
  return [
    `Brain bench, ${result.date.slice(0, 10)}: ${brain.notes} notes (${brain.megabytes} MB, ${Object.entries(brain.languages).map(([code, count]) => `${code} ${count}`).join(', ')}; pods ${brain.pods}), seed ${brain.seed}`,
    `Machine: ${machine.cpu}, ${machine.cores} cores, ${machine.memoryGb} GB, ${machine.platform}, Node ${machine.node}`,
    `Index build (${index.backend}): ${index.buildMs} ms for ${index.indexed} notes, ${index.indexMegabytes} MB on disk`,
    `Incremental index: ${index.incrementalMs} ms for ${index.incrementalNotes} edited notes (${index.incrementalStatus})`,
    `brain ask: p50 ${ask.p50} ms, p95 ${ask.p95} ms, max ${ask.max} ms over ${ask.n} questions (${Object.entries(ask.strategies).map(([name, count]) => `${name} ${count}`).join(', ')}); source note in the pack ${Math.round(ask.foundTarget * 100)} %`,
    `brain ask from a watching process (MCP server, hub): p50 ${askWatched.p50} ms, p95 ${askWatched.p95} ms`,
    `brain ask --also: p50 ${askWithAlso.p50} ms, p95 ${askWithAlso.p95} ms`,
    `brain ask on another brain (read directly): p50 ${askOtherBrain.p50} ms, p95 ${askOtherBrain.p95} ms`,
    `route: p50 ${route.p50} ms, p95 ${route.p95} ms; routed ask p50 ${routedAsk.p50} ms, p95 ${routedAsk.p95} ms`,
    `Pack tokens: p50 ${tokens.p50}, p95 ${tokens.p95}, max ${tokens.max} of a ${tokens.budget} budget; over budget: ${tokens.overBudget}`,
  ].join('\n');
}

function option(argv, name, fallback) {
  const at = argv.indexOf(name);
  if (at < 0) return fallback;
  const value = Number(argv[at + 1]);
  if (!Number.isInteger(value) || value < 1) throw new Error(`${name} must be a positive integer`);
  return value;
}

async function main(argv) {
  const known = new Set(['--notes', '--queries', '--seed', '--json', '--keep']);
  for (let index = 0; index < argv.length; index += 1) {
    if (!known.has(argv[index])) throw new Error(`Unknown option ${argv[index]}. Usage: node scripts/brain-bench.mjs [--notes 10000] [--queries 40] [--seed 7] [--json] [--keep]`);
    if (!['--json', '--keep'].includes(argv[index])) index += 1;
  }
  const result = await runBench({
    notes: option(argv, '--notes', 10_000), queries: option(argv, '--queries', 40), seed: option(argv, '--seed', 7), keep: argv.includes('--keep'),
  });
  process.stdout.write(argv.includes('--json') ? `${JSON.stringify(result, null, 2)}\n` : `${formatBench(result)}\n`);
}

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
