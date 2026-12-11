// The brandings of installed packs, read through the brand model. Kept apart from core/packs.mjs so
// that the pack loader stays unaware of what a brand contains: it only knows the folder.
import { join } from 'node:path';
import { readPackRecords } from '../packs.mjs';
import { readBrand } from './read.mjs';

const usable = (record) => !(record.origin === 'external' && record.skip) && !record.skipRules?.includes('pack-id-taken');
const brandingFolder = (record) => {
  const target = record.manifest?.contributes?.branding;
  return typeof target === 'string' ? join(record.dir, target) : null;
};

/**
 * Every installed pack that contributes branding, with its brand read and checked.
 * @returns {Array<{pack: string, title: string|null, folder: string} & ReturnType<typeof readBrand>>}
 */
export function listBrands({ home } = {}) {
  return readPackRecords({ home }).filter((record) => usable(record) && brandingFolder(record))
    .map((record) => ({ pack: record.id, title: record.manifest?.title ?? null, folder: brandingFolder(record), ...readBrand(brandingFolder(record)) }));
}

/** The brand of one installed pack, or null when the pack is unknown or contributes no branding. */
export function packBrand(name, { home } = {}) {
  return listBrands({ home }).find(({ pack }) => pack === name) ?? null;
}
