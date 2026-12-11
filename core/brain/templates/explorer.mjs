// Generates `.obsidian/snippets/cairn-explorer.css` for a zone table: each top-level folder takes
// the palette colour its zone names, the same palette as the graph (core/brain/obsidian/generate.mjs).
// The work template keeps its hand-written snippet; every other template gets this output, so a
// template only declares `colour` per zone and never ships CSS of its own for the explorer.
import { PALETTE } from '../obsidian/generate.mjs';

// Deeper tones of the same hues for light themes, where the pastels vanish. Same order and names
// as PALETTE; the values for the colours the work snippet uses are the ones it already ships.
export const LIGHT_PALETTE = Object.freeze({
  rosewater: 'DC8A78',
  flamingo: 'DD7878',
  maroon: 'E64553',
  pink: 'EA76CB',
  mauve: '8839EF',
  red: 'D20F39',
  peach: 'FE640B',
  yellow: 'DF8E1D',
  green: '40A02B',
  teal: '179299',
  sky: '04A5E5',
  sapphire: '209FB5',
  blue: '1E66F5',
  lavender: '7287FD',
  grey: '8C8FA1',
});

const variable = (folder) => `--cairn-${folder.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'zone'}`;
// Folder names are checked by the manifest (no quote, no backslash); escape anyway for CSS strings.
const quoted = (folder) => folder.replaceAll('\\', '\\\\').replaceAll('"', '\\"');

/**
 * @param {Array<{folder: string, colour: string}>} zones
 * @returns {string} the snippet text (LF, no BOM)
 */
export function generateExplorerCss(zones) {
  const known = zones.filter((zone) => Object.hasOwn(PALETTE, zone.colour));
  const lines = [
    '/* Cairn explorer: top-level folders coloured by zone, the same palette as the graph.',
    '   Generated from the zones of the brain template this vault was created from.',
    '   Theme-agnostic: the colours are Cairn\'s own variables, with a darker set for light themes. */',
    '',
    'body {',
    ...known.map((zone) => `  ${variable(zone.folder)}: #${PALETTE[zone.colour].toLowerCase()};`),
    '}',
    '',
    '/* Pastels vanish on a light background, so light themes get deeper tones of the same hues. */',
    '.theme-light {',
    ...known.map((zone) => `  ${variable(zone.folder)}: #${LIGHT_PALETTE[zone.colour].toLowerCase()};`),
    '}',
    '',
    ...known.map((zone) => `.nav-folder-title[data-path="${quoted(zone.folder)}"] { --cairn-folder: var(${variable(zone.folder)}); }`),
    '',
    '/* Only top-level folders (no slash in the path) take the colour; subfolders inherit the guide. */',
    '.nav-folder-title[data-path]:not([data-path*="/"]) {',
    '  color: var(--cairn-folder, var(--nav-item-color));',
    '  font-weight: var(--font-semibold);',
    '}',
    '',
    '.nav-folder-title[data-path]:not([data-path*="/"]) .nav-folder-collapse-indicator,',
    '.nav-folder-title[data-path]:not([data-path*="/"]) svg {',
    '  color: var(--cairn-folder, var(--text-faint));',
    '}',
    '',
    '.nav-folder-title[data-path]:not([data-path*="/"]):hover {',
    '  background-color: color-mix(in srgb, var(--cairn-folder, var(--text-muted)) 14%, transparent);',
    '}',
    '',
    '/* The indent guide of a top-level folder takes its colour. */',
    ...known.map((zone) => `.nav-folder:has(> .nav-folder-title[data-path="${quoted(zone.folder)}"]) > .nav-folder-children { --cairn-guide: var(${variable(zone.folder)}); }`),
    '',
    '.nav-folder > .nav-folder-children {',
    '  border-inline-start: 1px solid color-mix(in srgb, var(--cairn-guide, var(--background-modifier-border)) 55%, transparent);',
    '}',
    '',
    '/* Machine folders stay out of the way. */',
    '.nav-folder-title[data-path="_brain"],',
    '.nav-folder-title[data-path="en-us"] {',
    '  opacity: 0.45;',
    '  font-weight: var(--font-normal);',
    '}',
    '',
    '/* The active file keeps a soft shape. */',
    '.nav-file-title.is-active {',
    '  border-radius: var(--radius-s);',
    '}',
    '',
  ];
  return lines.join('\n');
}
