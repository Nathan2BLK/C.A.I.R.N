// Install recipes: what Cairn may PROPOSE to install for an engine, as data (docs/SPEC.md, "Engines").
// Pure: no process is started, no file is read, nothing is installed here. A recipe is never a command
// line: it names an allow-listed installer and its closed, pinned parameters, and a later release turns
// each step into an argument array for that one installer after the person confirmed it.
//
//   { "win32": [ { "installer": "winget", "id": "TheDocumentFoundation.LibreOffice", "version": "26.8.3.1" } ],
//     "any":   [ { "installer": "npm", "package": "@slidev/cli", "version": "53.2.1", "global": false } ] }
//
// Strict, like the rest of the manifest: an unknown platform, installer or key, a value outside its
// pattern, a range or a tag instead of an exact version, a plain `http` URL, a download without its
// SHA-256 and size are problems, and the whole platform list that holds them is left out (a half install
// is worse than none). Every problem is returned, none is dropped silently.

export const RECIPE_PLATFORMS = Object.freeze(['win32', 'darwin', 'linux', 'any']);
export const RECIPE_INSTALLERS = Object.freeze(['winget', 'npm', 'pip', 'playwright-browser', 'download']);
export const PLAYWRIGHT_BROWSERS = Object.freeze(['chromium']);
export const MAX_RECIPE_STEPS = 5;
export const MAX_DOWNLOAD_BYTES = 2 * 1024 ** 3;

// Exact versions only: no range, no tag (`latest`, `next`), no wildcard, no `v` prefix, no URL or path.
const NPM_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const WINGET_VERSION = /^\d{1,6}(?:\.\d{1,6}){1,3}$/;
const PIP_VERSION = /^\d{1,6}(?:\.\d{1,6}){1,3}(?:(?:a|b|rc)\d{1,4})?$/;
// winget ids are `Publisher.Package` (more dot parts allowed): Python.Python.3.13, TheDocumentFoundation.LibreOffice.
const WINGET_ID = /^[A-Za-z0-9][A-Za-z0-9-]*(?:\.[A-Za-z0-9][A-Za-z0-9-]*)+$/;
const NPM_PACKAGE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const PIP_PACKAGE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const SHA256 = /^[0-9a-f]{64}$/;

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isIpLiteral = (host) => /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.startsWith('[') || host.includes(':');

// Each installer: its closed key set and one check per key. A check returns an error text or null.
const exact = (pattern, what, max) => (value) => (typeof value === 'string' && value.length <= max && pattern.test(value)
  ? null : `must be ${what}`);
const EXACT = 'an exact version such as 1.2.3 (no range, no tag, no wildcard)';

function checkUrl(value) {
  if (typeof value !== 'string' || value.length > 2048 || /[\u0000-\u0020\u007f\\]/.test(value)) return 'must be an https URL without spaces or control characters';
  let url;
  try { url = new URL(value); } catch { return 'must be an https URL'; }
  if (url.protocol !== 'https:') return 'must use https (plain http is refused)';
  if (url.username || url.password) return 'must not carry credentials';
  if (url.hash) return 'must not carry a fragment';
  if (!url.hostname || url.hostname === 'localhost' || isIpLiteral(url.hostname)) return 'must name a public host (no localhost or IP address)';
  return null;
}

const INSTALLERS = Object.freeze({
  winget: {
    id: exact(WINGET_ID, 'a winget package id such as Publisher.Package', 128),
    version: exact(WINGET_VERSION, EXACT, 32),
  },
  npm: {
    package: exact(NPM_PACKAGE, 'an npm package name (optionally scoped), never a URL, path or git address', 214),
    version: exact(NPM_VERSION, EXACT, 64),
    global: (value) => (typeof value === 'boolean' ? null : 'must be true or false'),
  },
  pip: {
    package: exact(PIP_PACKAGE, 'a PyPI package name (no extras, no URL, no path)', 100),
    version: exact(PIP_VERSION, EXACT, 32),
  },
  'playwright-browser': {
    browser: (value) => (PLAYWRIGHT_BROWSERS.includes(value) ? null : `must be one of ${PLAYWRIGHT_BROWSERS.join(', ')}`),
  },
  download: {
    url: checkUrl,
    sha256: exact(SHA256, 'the lower-case hexadecimal SHA-256 of the file (64 characters)', 64),
    size: (value) => (Number.isSafeInteger(value) && value > 0 && value <= MAX_DOWNLOAD_BYTES
      ? null : `must be the exact size in bytes (1 to ${MAX_DOWNLOAD_BYTES})`),
  },
});

// Keys that may be left out (everything else is required).
const OPTIONAL = Object.freeze({ npm: ['global'] });

function validateStep(step, where) {
  const problems = [];
  if (!isPlainObject(step)) {
    return { step: null, problems: [`${where} must be an object {"installer": ..., ...}, never a command string or a list.`] };
  }
  const installer = step.installer;
  if (typeof installer !== 'string' || !Object.hasOwn(INSTALLERS, installer)) {
    return { step: null, problems: [`${where} names an unknown installer ${JSON.stringify(typeof installer === 'string' ? installer.slice(0, 40) : installer)} (allowed: ${RECIPE_INSTALLERS.join(', ')}).`] };
  }
  const checks = INSTALLERS[installer];
  const extra = Object.keys(step).filter((key) => key !== 'installer' && !Object.hasOwn(checks, key));
  if (extra.length > 0) {
    problems.push(`${where} has unknown key${extra.length > 1 ? 's' : ''} ${extra.map((key) => JSON.stringify(key.slice(0, 40))).join(', ')} (allowed for ${installer}: ${Object.keys(checks).join(', ')}).`);
  }
  const clean = { installer };
  for (const [key, check] of Object.entries(checks)) {
    if (!Object.hasOwn(step, key)) {
      if (!(OPTIONAL[installer] ?? []).includes(key)) problems.push(`${where}: "${key}" is required for ${installer}.`);
      continue;
    }
    const error = check(step[key]);
    if (error) problems.push(`${where}: "${key}" ${error}.`);
    else clean[key] = step[key];
  }
  if (installer === 'npm' && problems.length === 0) clean.global = step.global === true;
  return { step: problems.length === 0 ? clean : null, problems };
}

/**
 * Validates the `recipes` of one engine: `{ "<platform>": [step, ...] }`, platform one of win32, darwin,
 * linux, any.
 * @param {unknown} value
 * @param {{ engine?: string }} [options] only used to name the engine in problem texts
 * @returns {{ recipes: Record<string, object[]>, problems: string[] }} `recipes` holds only the platform
 *   lists that are entirely valid, frozen; every other one is left out and named in `problems`.
 */
export function validateRecipes(value, { engine = 'engine' } = {}) {
  const recipes = {};
  const problems = [];
  const label = `recipes of ${engine}`;
  if (!isPlainObject(value)) {
    return { recipes, problems: [`The ${label} must be an object {"<platform>": [steps]}, never a string or a list.`] };
  }
  for (const [platform, steps] of Object.entries(value)) {
    const where = `${label}.${platform.slice(0, 40)}`;
    if (!RECIPE_PLATFORMS.includes(platform)) {
      problems.push(`The ${where} names an unknown platform (allowed: ${RECIPE_PLATFORMS.join(', ')}).`);
      continue;
    }
    if (!Array.isArray(steps) || steps.length === 0 || steps.length > MAX_RECIPE_STEPS) {
      problems.push(`The ${where} must be a list of 1 to ${MAX_RECIPE_STEPS} steps.`);
      continue;
    }
    const checked = steps.map((step, index) => validateStep(step, `The ${where}[${index}]`));
    const stepProblems = checked.flatMap((item) => item.problems);
    if (stepProblems.length > 0) {
      problems.push(...stepProblems, `The ${where} is left out: a recipe is applied whole or not at all.`);
      continue;
    }
    recipes[platform] = Object.freeze(checked.map(({ step }) => Object.freeze(step)));
  }
  return { recipes: Object.freeze(recipes), problems };
}

/**
 * The steps that apply on `platform`: its own list, else the `any` list, else none. Platforms Cairn does
 * not know get `any` only.
 */
export function recipeStepsFor(recipes, platform) {
  if (!isPlainObject(recipes)) return [];
  if (RECIPE_PLATFORMS.includes(platform) && platform !== 'any' && Object.hasOwn(recipes, platform)) return recipes[platform];
  return Object.hasOwn(recipes, 'any') ? recipes.any : [];
}

/**
 * One line a person reads before confirming a step. Built from the validated fields, never from free text.
 * It states what is fetched, where from and, for a download, that Cairn only saves and checks the file.
 */
export function describeStep(step) {
  switch (step.installer) {
    case 'winget': return `winget install ${step.id} ${step.version} (Windows Package Manager; may ask Windows for permission)`;
    case 'npm': return `npm install ${step.package}@${step.version} ${step.global ? 'for all your projects (global)' : 'in a folder Cairn owns'} (npm registry)`;
    case 'pip': return `pip install ${step.package}==${step.version} in a Python environment Cairn owns (PyPI)`;
    case 'playwright-browser': return `download the ${step.browser} browser Playwright needs (about 150 MB, Playwright CDN)`;
    case 'download': return `download ${new URL(step.url).hostname} (${step.size} bytes, SHA-256 ${step.sha256.slice(0, 12)}...); Cairn checks the file and never runs it`;
    default: return step.installer;
  }
}
