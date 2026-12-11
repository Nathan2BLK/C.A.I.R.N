import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { cairnHome } from '../install/state.mjs';
import { BRAIN_ID_PATTERN } from './brains.mjs';

// Index providers are the optional rungs of the retrieval ladder above the built-in lexical and structure
// rungs: local multilingual embeddings, a reranker, a graph index. Cairn's core ships none (no embeddings by
// default) and only defines the contract, so a pack can add one without changing the core.
//
// A provider is a folder the USER installed under `<cairn home>/index-providers/<id>/provider.mjs`.
// A brain only names the providers it wants (`retrieval.providers` in `_brain/config.json`); it can never
// bring code: a shared or downloaded brain must not be able to run anything on the reader's machine.
//
// provider.mjs default-exports (or exports `provider`) an object:
//   id          string, same as the folder name
//   kind        'semantic' | 'rerank' | 'graph' (informative)
//   languages   optional list of language codes it handles, '*' for multilingual
//   available() optional; false or { ok: false, reason } when its model or index is missing
//   search(request) -> [{ path, score }]  best first; request = { vault, query, limit }
//   index(request)  optional; build or refresh its own index; request = { vault }
// Cairn applies every privacy and classification gate to what a provider returns: a provider cannot make
// a note visible that the built-in search would hide.
export const PROVIDER_CONTRACT = 'cairn.index-provider/1';

const loaded = new Map();

export function providersDirectory({ home, env = process.env } = {}) {
  return join(cairnHome(home, env), 'index-providers');
}

function validProvider(id, value) {
  const provider = value?.default ?? value?.provider;
  if (!provider || typeof provider !== 'object') throw new Error('provider.mjs must export a provider object');
  if (provider.id !== id) throw new Error(`provider id "${provider.id}" does not match its folder "${id}"`);
  if (typeof provider.search !== 'function') throw new Error('provider has no search(request) function');
  return provider;
}

/**
 * Load the providers a brain asks for. Returns { providers, problems }: a provider that is not installed,
 * fails to load or says it is unavailable is listed in `problems` and skipped, never thrown, so a search
 * still answers from the built-in rungs and says which rung was missing.
 */
export async function enabledIndexProviders(ids, options = {}) {
  const providers = [];
  const problems = [];
  for (const id of ids ?? []) {
    if (typeof id !== 'string' || !BRAIN_ID_PATTERN.test(id)) {
      problems.push({ id: String(id), reason: 'not a valid provider id' });
      continue;
    }
    const file = join(providersDirectory(options), id, 'provider.mjs');
    if (!existsSync(file)) {
      problems.push({ id, reason: 'not installed on this machine' });
      continue;
    }
    try {
      if (!loaded.has(file)) loaded.set(file, validProvider(id, await import(pathToFileURL(file).href)));
      const provider = loaded.get(file);
      const state = typeof provider.available === 'function' ? await provider.available() : true;
      if (state === false || state?.ok === false) {
        problems.push({ id, reason: String(state?.reason ?? 'unavailable').slice(0, 200) });
        continue;
      }
      providers.push(provider);
    } catch (error) {
      problems.push({ id, reason: String(error.message).slice(0, 200) });
    }
  }
  return { providers, problems };
}

/** Reciprocal rank fusion of ranked path lists: a path ranked well by several rungs comes first. */
export function fuseRanks(lists, k = 60) {
  const scores = new Map();
  for (const list of lists) {
    list.forEach((path, rank) => scores.set(path, (scores.get(path) ?? 0) + 1 / (k + rank + 1)));
  }
  return [...scores].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([path]) => path);
}
