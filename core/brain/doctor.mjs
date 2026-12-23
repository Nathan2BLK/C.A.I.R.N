import { readFileSync } from 'node:fs';
import { relative } from 'node:path';
import { loadBrains } from './brains.mjs';
import { cardFix, cardTerms, PRIVACY_LEVELS, problemSentence } from './cards.mjs';
import { BRAIN_SCHEMA_VERSION, brainLayout, loadVaultConfig } from './config.mjs';
import { parseNote } from './frontmatter.mjs';
import { privacyOf } from './labels.mjs';
import { hasConflict } from './merge-note.mjs';
import { FOREIGN_NOTICE, foreignIsClosed, foreignProfile, listForeignNotes } from './foreign.mjs';
import { findNearDuplicates } from './duplicates.mjs';
import { instructionSignals } from './injection.mjs';
import { loadGlossary } from './glossary.mjs';
import { enabledIndexProviders } from './providers.mjs';
import { brainIndexStatus, isEligibleNote, SCAN_MAX_NOTES } from './retrieval.mjs';
import { knownBrains } from './route.mjs';
import { estimateTokens } from './text.mjs';
import { listNotes } from './vault.mjs';

const OVERLAP_SHARE = 0.6;

const MAX_INSTRUCTION_LIKE = 10;

function instructionLikeNotes(vault) {
  const notes = [];
  let more = 0;
  for (const file of listNotes(vault)) {
    const path = relative(vault, file).replaceAll('\\', '/');
    let parsed;
    try {
      parsed = parseNote(readFileSync(file, 'utf8'));
    } catch {
      continue;
    }
    if (!isEligibleNote(path, parsed.props)) continue;
    const reasons = instructionSignals(`${parsed.props.summary ?? ''}\n${parsed.body}`);
    if (!reasons.length) continue;
    if (notes.length < MAX_INSTRUCTION_LIKE) notes.push({ path, reasons });
    else more += 1;
  }
  return { notes, more };
}

// What Syncthing, OneDrive, Dropbox and Obsidian Sync name the second copy of a file changed on two computers.
const SYNC_COPY = /\.sync-conflict-\d{8}-\d{6}|\([^()]*conflicted copy|\(Copie en conflit/i;
const GIT_MARKER = /^(?:<{7}|>{7}) /m;

/** Notes two people changed at the same time that still need a decision: [{ path, kind }]. */
export function unsettledNotes(vault) {
  const notes = [];
  for (const file of listNotes(vault)) {
    const path = relative(vault, file).replaceAll('\\', '/');
    let text;
    try { text = readFileSync(file, 'utf8'); } catch { continue; }
    if (hasConflict(text)) notes.push({ path, kind: 'both-versions' });
    else if (GIT_MARKER.test(text) && /^={7}$/m.test(text)) notes.push({ path, kind: 'git-markers' });
    else if (SYNC_COPY.test(path)) notes.push({ path, kind: 'sync-copy' });
  }
  return notes;
}

const UNSETTLED = {
  'both-versions': [(path) => `${path} holds two versions of a passage changed at the same time.`, 'keep the right one in the note, then delete its "## Conflict" section'],
  'git-markers': [(path) => `${path} holds git conflict markers (<<<<<<<): an agent reads both versions as one text.`, 'keep the right text and delete the lines <<<<<<<, ======= and >>>>>>>'],
  'sync-copy': [(path) => `${path} is a second copy left by a file sync tool: the same note, twice.`, 'bring what is missing into the note, then delete this copy'],
};
const MAX_UNSETTLED = 20;

/**
 * Superseded notes that do not say which note replaces them, or name one that does not exist. The marker
 * already keeps them below current notes in search; the link is what lets a reader reach the current fact,
 * the step StaleBench (arXiv 2611.19752) found weakest.
 */
function unlinkedSupersededNotes(vault) {
  // Only notes search and brain_get can read count, on both sides: a superseded note that is never
  // indexed needs no link, and a link to a page brain_get cannot open is not a way to the current fact.
  const notes = [];
  for (const file of listNotes(vault)) {
    const path = relative(vault, file).replaceAll('\\', '/');
    try {
      const parsed = parseNote(readFileSync(file, 'utf8'));
      if (isEligibleNote(path, parsed.props)) notes.push({ path, props: parsed.props });
    } catch {
      // An unreadable note is lint's finding, not this one.
    }
  }
  // The same names brain_get resolves: path, file name, id and aliases.
  const names = new Set();
  for (const { path, props } of notes) {
    names.add(path.toLocaleLowerCase().replace(/\.md$/, ''));
    names.add(path.split('/').pop().toLocaleLowerCase().replace(/\.md$/, ''));
    if (props.id) names.add(String(props.id).toLocaleLowerCase());
    for (const alias of [props.aliases ?? []].flat()) if (alias) names.add(String(alias).toLocaleLowerCase());
  }
  const unlinked = [];
  let more = 0;
  for (const { path, props } of notes) {
    if (String(props.status ?? '').trim().toLocaleLowerCase() !== 'superseded') continue;
    const target = [props.superseded_by, props.supersededBy].flat()
      .find((value) => typeof value === 'string' && value.trim());
    const name = target ? target.trim().replace(/^\[\[|\]\]$/g, '').split('|')[0].split('#')[0].trim().replaceAll('\\', '/')
      .toLocaleLowerCase().replace(/\.md$/, '') : '';
    if (name && names.has(name)) continue;
    const entry = { path, ...(target ? { target: target.trim() } : {}) };
    if (unlinked.length < MAX_INSTRUCTION_LIKE) unlinked.push(entry);
    else more += 1;
  }
  return { notes: unlinked, more };
}

function finding(severity, rule, message, extra = {}) {
  return { severity, rule, message, ...extra };
}

/** Notes of a brain that are more private than the brain says it may hold. Paths are relative to the brain. */
function aboveCeiling(path, ceiling) {
  const limit = PRIVACY_LEVELS.indexOf(ceiling);
  const paths = [];
  const journals = [];
  let notes = 0;
  for (const file of listNotes(path)) {
    const note = relative(path, file).replaceAll('\\', '/');
    let props;
    try {
      props = parseNote(readFileSync(file, 'utf8')).props;
    } catch {
      continue;
    }
    if (!isEligibleNote(note, props)) continue;
    notes += 1;
    if (PRIVACY_LEVELS.indexOf(privacyOf(props)) > limit) {
      paths.push(note);
      if (props.type === 'daily') journals.push(note);
    }
  }
  return { notes, paths, journals };
}

/**
 * Health of everything retrieval depends on, checked by a script and not by a prompt: every registered
 * brain (reachable, card, policy, location and encryption coherent with what it holds), the search index,
 * the retrieval settings, the glossary and the optional index providers. Read-only: nothing is created,
 * refreshed or repaired. Findings are `error` (wrong today), `warn` (will surprise you) or `info`.
 */
export async function brainDoctor(vault, { providerOptions } = {}) {
  const findings = [];
  try {
    for (const problem of loadVaultConfig(vault).findings ?? []) findings.push(finding('warn', problem.code, problem.message, { fix: problem.code === 'collaboration-invalid' ? 'cairn brain sync --mode shared (or solo)' : 'Use a folder name inside the vault in _brain/config.json.' }));
  } catch { /* an unreadable config is reported by the checks below */ }
  const brains = knownBrains(vault);
  const registry = new Map(loadBrains(vault).brains.map((brain) => [brain.id, brain]));
  const report = [];
  for (const brain of brains) {
    const ceiling = brain.privacyCeiling ?? brain.card?.privacyCeiling ?? 'orange';
    const encryption = brain.encryption ?? brain.card?.encryption ?? 'none';
    const entry = {
      id: brain.id,
      kind: brain.kind,
      access: brain.access,
      location: brain.location,
      encryption,
      privacyCeiling: ceiling,
      policy: brain.policy,
      state: brain.state.state,
      card: brain.cardSource,
      vocabulary: brain.card ? brain.card.vocabulary.length : 0,
      topics: brain.card ? brain.card.topics.length : 0,
      languages: brain.card?.languages ?? [],
      notes: null,
      format: brain.format ?? 'cairn',
    };
    report.push(entry);
    const where = { brain: brain.id };
    if (!brain.state.reachable) {
      findings.push(finding('warn', 'brain-unreachable', `Brain ${brain.id} cannot be read: ${brain.state.reason}.`, { ...where, fix: brain.state.fix }));
    }
    if (brain.state.reachable && brain.format !== 'foreign' && brainLayout(brain.path) > BRAIN_SCHEMA_VERSION) {
      findings.push(finding('warn', 'brain-newer', `Brain ${brain.id} was written by a newer Cairn: it can be read, not written.`, { ...where, fix: 'update Cairn' }));
    }
    for (const problem of brain.cardProblems) findings.push(finding('warn', 'card-invalid', `Brain ${brain.id}: ${problemSentence(problem)}`, { ...where, fix: cardFix(brain) }));
    if (!brain.card) {
      findings.push(finding(brain.own ? 'info' : 'warn', 'card-missing',
        brain.own ? 'Your own brain has no card. It is still opened by default, but a card tells Cairn when another brain is the better one.'
          : `Brain ${brain.id} has no card: Cairn can only open it when it is named.`,
        { ...where, fix: brain.own ? 'cairn brain card --suggest --write, then review _brain/card.json' : `add _brain/card.json to it (cairn brain card --brain ${brain.id} --suggest shows a proposal), then cairn brain card sync` }));
    } else if (!brain.card.vocabulary.length && !brain.card.topics.length) {
      findings.push(finding('warn', 'card-no-vocabulary', `Brain ${brain.id}: its card has no topics and no vocabulary, so no question is ever routed to it.`, where));
    }
    const stored = registry.get(brain.id);
    if (stored && brain.cardSource === 'brain' && JSON.stringify(stored.card ?? null) !== JSON.stringify(brain.card)) {
      findings.push(finding('info', 'card-copy-stale', `Brain ${brain.id}: the registry's copy of its card is out of date; it is what routing uses when the brain is offline.`, { ...where, fix: 'cairn brain card sync' }));
    }
    if (brain.location === 'git' && ceiling === 'red' && encryption === 'none') {
      findings.push(finding('warn', 'red-unencrypted', `Brain ${brain.id} may hold privacy-red notes and lives in a git repository without encryption: those notes leave this machine in clear.`,
        { ...where, fix: 'encrypt it (location encrypted-git) or lower what it may hold' }));
    }
    if (!brain.own && ceiling === 'red' && brain.policy === 'auto') {
      findings.push(finding('info', 'red-needs-name', `Brain ${brain.id} may hold privacy-red notes: a model can only open it when it is named, whatever its policy.`, where));
    }
    const foreign = foreignProfile(brain);
    if (foreign) {
      // Not Cairn-native: said every time, with what it costs; its pages take the declared defaults, so
      // no page can be above its ceiling.
      findings.push(finding('info', 'foreign-brain', `Brain ${brain.id}: ${FOREIGN_NOTICE} Each search reads every page.`, {
        ...where, fix: 'for full support, convert it into Cairn notes (an OKF bundle: cairn brain import --format okf --from <folder>)',
      }));
      if (foreignIsClosed(foreign)) {
        findings.push(finding('warn', 'foreign-closed', `Brain ${brain.id} is foreign and its pages count as ${foreign.privacy} and ${foreign.classification} (fail closed): no agent reads it yet.`, {
          ...where, fix: `when you know what it holds: cairn brain brains add ${brain.id} --privacy-ceiling orange --classification internal`,
        }));
      }
      if (brain.state.reachable) entry.notes = [...listForeignNotes(brain.path)].length;
    } else if (brain.state.reachable) {
      const { notes, paths, journals } = aboveCeiling(brain.path, ceiling);
      entry.notes = notes;
      if (paths.length) {
        findings.push(finding('error', 'privacy-above-ceiling',
          `Brain ${brain.id} holds ${paths.length} note(s) more private than its ceiling (${ceiling}).`,
          { ...where, count: paths.length, ...(brain.own ? { paths: paths.slice(0, 10) } : {}),
            // Earlier Cairn versions wrote every daily journal red, whatever the brain's ceiling.
            fix: journals.length === paths.length
              ? `these are daily journals that Cairn wrote red before journals took the brain's ceiling: set privacy: ${ceiling} in them (they hold activity lines only), or raise the ceiling on purpose`
              : 'move them to a brain allowed to hold them, or raise the ceiling on purpose' }));
      }
    }
  }
  // Two cards answering to the same words: both brains are opened for the same questions.
  const terms = brains.filter((brain) => brain.card).map((brain) => [brain.id, new Set(cardTerms(brain.card).keys())]);
  for (let left = 0; left < terms.length; left += 1) {
    for (let right = left + 1; right < terms.length; right += 1) {
      const [a, b] = [terms[left], terms[right]];
      const smaller = Math.min(a[1].size, b[1].size);
      if (smaller < 3) continue;
      const shared = [...a[1]].filter((term) => b[1].has(term)).length;
      if (shared / smaller >= OVERLAP_SHARE) {
        findings.push(finding('info', 'cards-overlap', `Brains ${a[0]} and ${b[0]} share ${shared} of ${smaller} card words: most questions for one also open the other.`,
          { brains: [a[0], b[0]], fix: 'keep in each card the words that tell them apart' }));
      }
    }
  }

  let settings = { trigram: 'auto', strategy: 'auto', providers: [], budget: 2000, problems: [] };
  try {
    settings = loadVaultConfig(vault).retrieval;
  } catch (error) {
    findings.push(finding('error', 'config-unreadable', `The brain's config cannot be read: ${error.message}`));
  }
  for (const problem of settings.problems) findings.push(finding('warn', 'retrieval-setting', `_brain/config.json: ${problem}.`));
  const glossary = loadGlossary(vault);
  for (const problem of glossary.problems) findings.push(finding('warn', 'glossary', `_brain/glossary.json: ${problem}.`));
  const { providers, problems } = await enabledIndexProviders(settings.providers, providerOptions);
  for (const { id, reason } of problems) {
    findings.push(finding('warn', 'index-provider', `Index provider ${id} is named by this brain but will not be used: ${reason}.`, { provider: id }));
  }
  const index = brainIndexStatus(vault);
  if (!index.sqlite) findings.push(finding('info', 'index-json', 'SQLite is not available in this Node: search uses the slower JSON index and scores every note.'));
  else if (!index.trigramSupported && settings.trigram !== 'off') {
    findings.push(finding('warn', 'trigram-unsupported', 'This SQLite has no trigram tokenizer: above 2000 notes, text written without spaces (Chinese, Japanese) is not found.', { fix: 'use a newer Node' }));
  }
  if (!index.exists) findings.push(finding('info', 'index-missing', 'No search index yet: the first search builds it.'));
  else if (index.current === false) findings.push(finding('info', 'index-outdated', `The search index will be rebuilt at the next search${index.problem ? ` (${index.problem})` : ' (another Cairn version or trigram setting wrote it)'}.`));
  const strategy = settings.strategy !== 'auto' ? settings.strategy : (index.notes ?? 0) > SCAN_MAX_NOTES ? 'fts' : 'scan';
  if (strategy === 'fts' && settings.trigram === 'auto') {
    findings.push(finding('info', 'typos-reduced', `Above ${SCAN_MAX_NOTES} notes, candidates come from FTS5: a typo or a part of a word is no longer found.`, { fix: 'set "retrieval": { "trigram": "on" } in _brain/config.json (larger index)' }));
  }
  // Near-duplicate notes in this brain: each one is a distractor for the other in every answer.
  let duplicates = { notes: 0, pairs: [], more: 0 };
  try {
    duplicates = findNearDuplicates(vault);
  } catch (error) {
    findings.push(finding('info', 'duplicates-unchecked', `Near-duplicate notes were not checked: ${error.message}`));
  }
  for (const { paths, similarity } of duplicates.pairs) {
    findings.push(finding('warn', 'near-duplicate', `${paths[0]} and ${paths[1]} are ${Math.round(similarity * 100)} % the same text: each one is a distractor for the other.`,
      { paths, similarity, fix: 'merge them into one note, or mark the older one status: superseded with superseded_by' }));
  }
  if (duplicates.more) findings.push(finding('info', 'near-duplicate-more', `${duplicates.more} more near-duplicate pair(s) not listed.`));
  // Work of two people that met on one passage: agents would read both versions until someone chooses.
  const unsettled = unsettledNotes(vault);
  for (const { path, kind } of unsettled.slice(0, MAX_UNSETTLED)) {
    const [say, fix] = UNSETTLED[kind];
    findings.push(finding('warn', 'unsettled-note', say(path), { path, kind, fix }));
  }
  if (unsettled.length > MAX_UNSETTLED) findings.push(finding('info', 'unsettled-note-more', `${unsettled.length - MAX_UNSETTLED} more note(s) with two versions not listed.`));
  // Notes whose text reads like orders to an AI (often imported pages or tickets). Info only: the patterns
  // catch blatant cases, agents already see them flagged in brain_ask, and a brain must not turn red for it.
  const suspicious = instructionLikeNotes(vault);
  for (const { path, reasons } of suspicious.notes) {
    findings.push(finding('info', 'instruction-like', `${path} has text that reads like instructions to an AI (${reasons.join(', ')}).`,
      { path, reasons, fix: 'check where the text came from; quote it as data or remove it if it is not yours' }));
  }
  if (suspicious.more) findings.push(finding('info', 'instruction-like-more', `${suspicious.more} more note(s) with instruction-like text not listed.`));
  const unlinked = unlinkedSupersededNotes(vault);
  for (const { path, target } of unlinked.notes) {
    findings.push(finding('info', 'superseded-unlinked', target
      ? `${path} is superseded by ${target}, which is not a note in this brain: a reader cannot reach the current fact.`
      : `${path} is superseded but does not say which note replaces it: a reader cannot reach the current fact.`,
    { path, ...(target ? { target } : {}), fix: 'set superseded_by: "[[<current note>]]" in its front matter' }));
  }
  if (unlinked.more) findings.push(finding('info', 'superseded-unlinked-more', `${unlinked.more} more superseded note(s) without a reachable replacement not listed.`));
  const cards = brains.filter((brain) => brain.card).map((brain) => ({ id: brain.id, ...brain.card }));
  return {
    schemaVersion: 1,
    brains: report,
    routing: {
      brains: brains.length,
      withCard: cards.length,
      // Routing reads the cards from disk and compares words: it never sends them to a model.
      modelTokens: 0,
      cardTokens: estimateTokens(JSON.stringify(cards)),
    },
    retrieval: {
      strategy,
      trigram: settings.trigram,
      budget: settings.budget,
      glossaryGroups: glossary.groups,
      providers: providers.map(({ id }) => id),
      index,
    },
    findings,
    ok: !findings.some(({ severity }) => severity === 'error'),
  };
}
