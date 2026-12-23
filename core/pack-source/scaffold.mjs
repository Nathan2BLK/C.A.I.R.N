// `cairn pack new`: a pack repository ready to push, with a CI job that runs the pack contract.
// Writes only into a folder that does not exist yet (or is empty); never overwrites.
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { MODES_SCHEMA } from '../agents/modes.mjs';
import { MODELS_SCHEMA } from '../config/pack-models.mjs';
import { RECIPE_SCHEMA } from '../recipes/model.mjs';
import { packIdProblem } from '../spec/ids.mjs';
import { PACK_SCHEMA } from '../spec/migrate/schema.mjs';
import { parseVersion } from '../spec/semver.mjs';
import { currentVersion } from '../version.mjs';
import { PACK_CONTRACT } from './validate.mjs';

// The repository `cairn pack new` tells CI to fetch Cairn from. A pack repository can override it
// with the repository variable CAIRN_REPOSITORY (a fork, a mirror).
export const CAIRN_REPOSITORY = 'Nathan2BLK/C.A.I.R.N';
export const SCAFFOLD_KINDS = Object.freeze(['skills', 'agents', 'instructions', 'branding', 'modes', 'models', 'recipes']);

const titleOf = (id) => id.split('-').map((word) => word[0].toUpperCase() + word.slice(1)).join(' ');

/**
 * The Cairn range a new pack declares: this minor and later, below the next major. A pack made on
 * 0.x also accepts 1.x (below 2): 1.0 keeps the 0.x pack contract (docs/STABILITY.md).
 */
export function cairnRangeFor(version = currentVersion()) {
  const parsed = parseVersion(version);
  if (!parsed) return '>=0.1 <2';
  const upper = `<${Math.max(parsed.major + 1, 2)}`;
  // A pre-release sorts before its release: ">=1.0" refuses 1.0.0-rc.1. On a pre-release, start at the
  // first pre-release of that version, so the pack loads on this Cairn and on the final release.
  if (parsed.pre) return `>=${parsed.major}.${parsed.minor}.${parsed.patch}-0 ${upper}`;
  return `>=${parsed.major}.${parsed.minor} ${upper}`;
}

function workflow() {
  return `name: Validate pack

on:
  push:
  pull_request:

jobs:
  validate:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          path: pack
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      # Cairn has no dependencies: a checkout is an install. For a private Cairn repository, add a
      # read-only token as the secret CAIRN_TOKEN.
      - uses: actions/checkout@v4
        with:
          repository: \${{ vars.CAIRN_REPOSITORY || '${CAIRN_REPOSITORY}' }}
          ref: \${{ vars.CAIRN_REF || 'main' }}
          token: \${{ secrets.CAIRN_TOKEN || github.token }}
          path: cairn
      # The pack contract (${PACK_CONTRACT}): the same check \`cairn pack add\` runs before it installs anything.
      - run: node cairn/cli/bin/cairn.mjs pack validate pack --strict
`;
}

function files({ id, title, description, kinds, version }) {
  const contributes = {};
  const out = new Map();
  if (kinds.includes('instructions')) {
    contributes.instructions = 'instructions.md';
    out.set('instructions.md', `## ${title}\n\n- Replace this line with a rule that must hold in every session. Keep this file short: it is loaded on every turn.\n`);
  }
  if (kinds.includes('agents')) {
    contributes.agents = 'agents.json';
    out.set('agents.json', `${JSON.stringify({
      schemaVersion: 1,
      agents: [{
        name: `${id}-specialist`,
        description: `Replace with when to dispatch this agent. Use when the task needs ${title} expertise in its own context.`,
        tier: 'standard',
        tools: ['read', 'search'],
        roster: 'Replace with one line saying what this agent is for.',
        contract: `You are the ${title} specialist.\n\n## Workflow\n\n1. Replace with the steps this agent follows.\n\n## Rules\n\n- Replace with what it must never do.\n\n## Output format\n\n1. Replace with what it returns to the coordinator.`,
      }],
    }, null, 1)}\n`);
  }
  if (kinds.includes('modes')) {
    contributes.modes = 'modes.json';
    // UPPER_SNAKE, at most 24 characters, and never the name of a mode Cairn ships.
    const mode = `${id.toUpperCase().replaceAll('-', '_').slice(0, 19)}_TASK`;
    out.set('modes.json', `${JSON.stringify({
      schema: MODES_SCHEMA,
      modes: [{
        name: mode,
        route: 'Replace with one line saying who handles this kind of request and in which order.',
        rules: ['Replace with a short rule the coordinator must follow in this mode, or remove "rules".'],
      }],
    }, null, 2)}\n`);
  }
  if (kinds.includes('models')) {
    contributes.models = 'models.json';
    // Generic placeholders: replace with the ids your tools really offer (check them with /model).
    out.set('models.json', `${JSON.stringify({
      schema: MODELS_SCHEMA,
      catalogs: { copilot: [{ id: 'replace-with-a-light-model', cost: 'Replace with a cost note' }, 'replace-with-a-standard-model', 'replace-with-a-deep-model'] },
      tierSets: {
        balanced: {
          title: 'Replace with one line saying when to pick this tier set',
          mappings: { copilot: { light: 'replace-with-a-light-model', standard: 'replace-with-a-standard-model', deep: ['replace-with-a-deep-model', 'replace-with-a-standard-model'] } },
        },
      },
      presets: { reviews: { title: 'Replace with one line saying what this preset is for', tiers: { reviewer: 'deep' } } },
    }, null, 2)}\n`);
  }
  if (kinds.includes('skills')) {
    contributes.skills = 'skills/';
    out.set(`skills/${id}-example/SKILL.md`, `---\nname: ${id}-example\ndescription: Replace with what this skill does and when to use it. Use when the user asks for the example task of the ${title} pack.\n---\n\n# ${title} example\n\nReplace this body with the procedure, in the order the work happens.\n\n## Steps\n\n1. First step.\n2. Second step.\n\n## Done when\n\n- The result can be checked by someone who did not do the work.\n`);
  }
  if (kinds.includes('recipes')) {
    contributes.recipes = 'recipes/';
    // A recipe that works as it is: change its columns to those of your own export.
    out.set('recipes/total-by-group.json', `${JSON.stringify({
      schema: RECIPE_SCHEMA,
      name: 'total-by-group',
      description: 'Counts the rows of a CSV export and adds up their amount for each group. Use when someone asks for totals per group.',
      input: {
        file: { type: 'file', extensions: ['.csv'], description: 'The export, with the columns group, date and amount' },
        since: { type: 'date', optional: true, description: 'Only rows from this day on' },
      },
      steps: [
        { do: 'read', from: 'file', as: 'csv' },
        { do: 'keep', where: [{ field: 'date', is: '>=', value: { input: 'since' } }] },
        { do: 'group', by: ['group'], count: 'rows', sum: { total: 'amount' } },
        { do: 'sort', by: ['total'], order: 'down' },
      ],
      output: { as: 'table', empty: 'No row to add up.' },
      examples: [
        { title: 'all rows', input: { file: 'examples/export.csv' }, expect: { rows: [{ group: 'north', rows: 2, total: 30.3 }, { group: 'south', rows: 1, total: 12 }] } },
        { title: 'since a day', input: { file: 'examples/export.csv', since: '2026-02-01' }, expect: { rows: [{ group: 'north', rows: 1, total: 20.2 }] } },
      ],
    }, null, 2)}\n`);
    out.set('recipes/examples/export.csv', 'group,date,amount\nnorth,2026-01-10,10.1\nsouth,2026-01-20,12\nnorth,2026-02-03,20.2\n');
  }
  if (kinds.includes('branding')) {
    contributes.branding = 'branding/';
    out.set('branding/brand.json', `${JSON.stringify({
      name: title,
      colors: { primary: '#1F3A5F', accent: '#E07A2F', background: '#FFFFFF', text: '#14181F' },
      fonts: { heading: 'system-ui', body: 'system-ui' },
      logos: {},
      voice: 'Replace with how this brand writes: tone, words it uses, words it avoids.',
    }, null, 2)}\n`);
    out.set('branding/sources.md', `# Sources\n\nWhere every colour, font, logo and rule of this branding comes from (a brand guide, a web page, a person), with the date. Ship only assets you are allowed to redistribute.\n`);
  }
  out.set('pack.json', `${JSON.stringify({
    schema: PACK_SCHEMA,
    name: id,
    title,
    description,
    version: '0.1.0',
    cairn: cairnRangeFor(version),
    layer: 'contribution',
    contributes,
  }, null, 2)}\n`);
  out.set('README.md', `# ${title}\n\n${description}\n\nA [Cairn](https://github.com/${CAIRN_REPOSITORY}) pack. It adds to Cairn and never replaces what Cairn ships.\n\n## Use it\n\n\`\`\`\ncairn pack add <the https URL of this repository> --ref v0.1.0\ncairn pack enable ${id}\ncairn install --apply\n\`\`\`\n\n\`cairn pack add\` validates the pack, copies it into your Cairn home and pins its version and content hash. Nothing is enabled until you ask.\n\n## Change it\n\n1. Edit the files, raise \`version\` in \`pack.json\` and add a line to \`CHANGELOG.md\`.\n2. Run \`cairn pack validate .\` until it passes. CI runs the same check on every push.\n3. Tag the release (\`git tag v<version>\`), push the tag, and tell users to run \`cairn pack update ${id} --ref v<version>\`.\n\n## Compatibility\n\n\`"cairn": "${cairnRangeFor(version)}"\` in \`pack.json\` lists the Cairn versions this pack works with. \`cairn pack add\`, \`update\`, \`enable\` and \`validate\` refuse it outside that range, and \`cairn pack list\` and \`cairn doctor\` flag it. Widen the range only after trying the pack on the new Cairn.\n\n## What is inside\n\n${Object.entries(contributes).map(([kind, path]) => `- \`${path}\`: ${kind}`).join('\n')}\n`);
  out.set('CHANGELOG.md', `# Changelog\n\n## 0.1.0\n\n- First version.\n`);
  out.set('.gitignore', 'node_modules/\n.DS_Store\nThumbs.db\n*.log\n');
  out.set('.gitattributes', '* text=auto eol=lf\n');
  out.set('.github/workflows/validate.yml', workflow());
  return out;
}

/**
 * Creates the pack repository `id` in `dir` (default ./<id>). `empty`: no example files at all, for
 * `cairn new`, which then writes the person's own agents, skills, modes and rules into it.
 * @returns {{id: string, path: string, files: string[], next: string[]}}
 */
export function scaffoldPack({ id, dir, title, description, kinds = ['skills'], version, empty = false } = {}) {
  const problem = packIdProblem(id);
  if (problem) throw new Error(problem.message);
  const wanted = [...new Set(kinds)];
  const unknown = wanted.filter((kind) => !SCAFFOLD_KINDS.includes(kind));
  if (unknown.length > 0 || (wanted.length === 0 && !empty)) throw new Error(`--kinds takes a comma-separated list of ${SCAFFOLD_KINDS.join(', ')}${unknown.length ? ` (unknown: ${unknown.join(', ')})` : ''}`);
  const path = resolve(dir ?? id);
  if (existsSync(path) && readdirSync(path).length > 0) throw new Error(`Refused: ${path} already exists and is not empty.`);
  const name = title ?? titleOf(id);
  if (name.length > 60) throw new Error('--title is at most 60 characters');
  const text = description ?? `${name} pack for Cairn.`;
  if (text.length > 200) throw new Error('--description is at most 200 characters');
  const written = files({ id, title: name, description: text, kinds: wanted, version });
  for (const [file, content] of written) {
    const target = join(path, file);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, 'utf8');
  }
  return {
    id,
    path,
    files: [...written.keys()].sort(),
    next: [
      `cairn new agent --dir ${path}   (or skill, mode, rule: adds your own, checked as you go; then delete the template examples)`,
      `cairn pack validate ${path}`,
      `git -C ${path} init && git -C ${path} add . && git -C ${path} commit -m "First version"`,
      `cairn pack add ${path}   (try it locally; later: cairn pack add <https URL> --ref v0.1.0)`,
    ],
  };
}
