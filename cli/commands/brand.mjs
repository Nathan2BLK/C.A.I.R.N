import { existsSync, statSync } from 'node:fs';
import { brandSummary, countWords, listBrands, packBrand, readBrand, tokensToCss } from '../../core/branding/index.mjs';

const USAGE = `brand requires one of:
  list                          the branding of every installed pack           [--json] [--home <dir>]
  show <pack|folder>            the compact summary an agent loads             [--json] [--home <dir>]
  check <pack|folder>           validate brand.json; exit 1 on an error        [--json] [--home <dir>]
  tokens <pack|folder> --css    the design tokens as CSS custom properties     [--prefix <name>] [--home <dir>]`;
const VALUE_OPTIONS = new Set(['--home', '--prefix']);
const FLAG_OPTIONS = new Set(['--json', '--css']);
const MARK = { error: 'ERROR', warn: 'warn ', info: 'info ' };

function options(args) {
  const values = {};
  const positional = [];
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (VALUE_OPTIONS.has(argument)) {
      const value = args[++index];
      if (!value || value.startsWith('--')) throw new Error(`${argument} requires a value`);
      values[argument] = value;
    } else if (FLAG_OPTIONS.has(argument)) values[argument] = true;
    else if (argument.startsWith('--')) throw new Error(`Unknown brand option: ${argument}`);
    else positional.push(argument);
  }
  return { values, positional };
}

// A target is a pack that contributes branding, or a branding folder (a path that exists). The pack
// wins, so a folder that happens to be named like a pack is written `./name`.
function resolveTarget(target, home) {
  if (!target) throw new Error(USAGE);
  const fromPack = packBrand(target, { home });
  if (fromPack) return { label: target, ...fromPack };
  if (existsSync(target) && statSync(target).isDirectory()) return { label: target, pack: null, ...readBrand(target) };
  throw new Error(`No pack named ${target} contributes branding, and ${target} is not a folder. Run \`cairn brand list\`.`);
}

const plain = (brand) => (brand ? { ...brand, tokens: Object.fromEntries(brand.tokens) } : null);

export function runBrand(args) {
  try {
    const { values, positional } = options(args);
    const [command, target, ...extra] = positional;
    if (!['list', 'show', 'check', 'tokens'].includes(command ?? '') || extra.length > 0) throw new Error(USAGE);
    const home = values['--home'];
    const json = Boolean(values['--json']);

    if (command === 'list') {
      const brands = listBrands({ home }).map((item) => ({
        pack: item.pack,
        name: item.brand?.name ?? null,
        schema: item.brand?.schema ?? null,
        ok: item.ok,
        tokens: item.brand?.tokens.size ?? 0,
        musts: item.brand?.musts.length ?? 0,
        knobs: Object.keys(item.brand?.knobs ?? {}).length,
        engines: Object.keys(item.brand?.engines ?? {}),
        errors: item.findings.filter(({ severity }) => severity === 'error').length,
        folder: item.folder,
      }));
      if (json) console.log(JSON.stringify({ schema: 'cairn.brand-list/1', brands }, null, 2));
      else if (brands.length === 0) console.log('No installed pack contributes branding.');
      else {
        console.table(brands.map((item) => ({
          Pack: item.pack, Brand: item.name ?? '?', Schema: item.schema ?? 'unreadable', Tokens: item.tokens, Musts: item.musts, Knobs: item.knobs,
          Engines: item.engines.join(', ') || '-', Status: item.ok ? 'ok' : `${item.errors} error(s)`,
        })));
      }
      return 0;
    }

    const found = resolveTarget(target, home);
    if (command === 'check') {
      const errors = found.findings.filter(({ severity }) => severity === 'error').length;
      if (json) console.log(JSON.stringify({ target: found.label, pack: found.pack, path: found.path, ok: found.ok, schema: found.brand?.schema ?? null, findings: found.findings }, null, 2));
      else {
        for (const finding of found.findings) console.log(`${MARK[finding.severity]} ${finding.rule}  ${finding.file}  ${finding.message}`);
        console.log(found.ok
          ? `Valid: ${found.brand?.name ?? found.label} (${found.brand?.schema ?? 'no brand.json'}).`
          : `Not valid: ${errors} error(s) in ${found.path}.`);
      }
      return found.ok ? 0 : 1;
    }
    if (!found.brand) throw new Error(`The branding of ${found.label} cannot be read: ${found.findings.map(({ message }) => message).join(' ')}`);
    if (command === 'show') {
      const summary = brandSummary(found.brand);
      if (json) console.log(JSON.stringify({ schema: 'cairn.brand-show/1', target: found.label, pack: found.pack, path: found.path, words: countWords(summary), summary, brand: plain(found.brand) }, null, 2));
      else process.stdout.write(summary);
      return 0;
    }
    // tokens
    if (!values['--css']) throw new Error('brand tokens needs an output format: --css');
    if (found.brand.tokens.size === 0) throw new Error(`${found.label} has no design tokens (a ${found.brand.schema} brand${found.brand.version === 1 ? '; tokens need "schema": "cairn.branding/2"' : ''}).`);
    process.stdout.write(tokensToCss(found.brand.tokens, { prefix: values['--prefix'] ?? 'brand' }));
    return 0;
  } catch (error) {
    console.error(error.message);
    return 1;
  }
}
