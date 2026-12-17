// The engines creative work needs on the machine (docs/SPEC.md, "Engines"): external tools that Cairn
// checks and explains but never installs. A pack names the ones it needs in `requires.engines`;
// `cairn doctor` detects them and prints the install guidance below for the current platform.
//
// Every command and URL here was read from the tool's own documentation (or, for winget ids, the
// winget package index); none is a guess. `minimum` is set only where a floor is documented.
// Detection commands are constants: nothing from a pack or a config is ever passed to a shell.
//
// `recipes` (optional) is what Cairn may PROPOSE to install, as data checked by recipes.mjs: an
// allow-listed installer with an exact pinned version, per platform (or `any`). Nothing here installs
// anything: it is only read by installOffers() (offers.mjs). Each pin was read on 2026-12-17 from the
// package's own registry (`npm view <package>@<version> version`, `winget show --id <id> --versions`,
// the PyPI JSON API); an engine whose pin could not be read has no recipe and keeps its install steps.

const deepFreeze = (value) => {
  for (const child of Object.values(value)) if (child && typeof child === 'object' && !(child instanceof RegExp)) deepFreeze(child);
  return Object.freeze(value);
};

export const PLATFORMS = Object.freeze(['win32', 'darwin', 'linux']);
const VERSION = /(\d+)\.(\d+)(?:\.(\d+))?/;
const every = (steps) => ({ win32: steps, darwin: steps, linux: steps });
// `shim: true` marks a command npm installs as a .cmd shim on Windows, which only starts through a shell.
const npmBin = (command, args = ['--version']) => ({ command, args, shim: true });
const PPTX_PROBE = ['-c', 'import pptx; print(pptx.__version__)'];

// The folder Playwright downloads browsers into (playwright.dev/docs/browsers, "Managing browser binaries").
function playwrightCache({ platform, env, home }) {
  if (env.PLAYWRIGHT_BROWSERS_PATH && env.PLAYWRIGHT_BROWSERS_PATH !== '0') return [env.PLAYWRIGHT_BROWSERS_PATH];
  if (platform === 'win32') return [`${env.LOCALAPPDATA ?? `${home}\\AppData\\Local`}\\ms-playwright`];
  if (platform === 'darwin') return [`${home}/Library/Caches/ms-playwright`];
  return [`${env.XDG_CACHE_HOME ?? `${home}/.cache`}/ms-playwright`];
}

export const ENGINES = deepFreeze([
  {
    id: 'node',
    title: 'Node.js',
    purpose: 'Runs Slidev, Marp and Playwright (and Cairn itself).',
    docs: 'https://nodejs.org/en/download',
    minimum: '22.13.0',
    // The Node that runs Cairn is the Node these tools get: no process is started to ask it.
    detect: { current: true },
    install: every([{ label: 'Install the current LTS with the installer from nodejs.org' }]),
  },
  {
    id: 'slidev',
    title: 'Slidev',
    purpose: 'Builds and exports Markdown slide decks (the engine of the presenter agent).',
    docs: 'https://sli.dev/guide/',
    minimum: null,
    detect: {
      probes: () => [npmBin('slidev'), npmBin('npx', ['--no-install', '@slidev/cli', '--version'])],
      version: VERSION,
    },
    install: every([
      { label: 'Install the CLI for single decks', command: 'npm i -g @slidev/cli' },
      { label: 'or create a deck project that carries its own Slidev', command: 'npm init slidev@latest' },
    ]),
    // 53.2.1 is the version the cairn-deck theme is pinned to and tested with (within its `>=53.2.1 <54`).
    recipes: { any: [{ installer: 'npm', package: '@slidev/cli', version: '53.2.1', global: false }] },
    notes: 'Needs npm registry access. Slidev states its own Node.js minimum (22.12 or later; newer releases ask for more).',
  },
  {
    id: 'python-pptx',
    title: 'python-pptx',
    purpose: 'Reads and edits PowerPoint (.pptx) files received from others.',
    docs: 'https://python-pptx.readthedocs.io/en/latest/user/install.html',
    minimum: null,
    detect: {
      probes: ({ platform }) => (platform === 'win32'
        ? [{ command: 'python', args: PPTX_PROBE }, { command: 'py', args: ['-3', ...PPTX_PROBE] }]
        : [{ command: 'python3', args: PPTX_PROBE }, { command: 'python', args: PPTX_PROBE }]),
      version: VERSION,
    },
    install: {
      win32: [
        { label: 'Python 3, when `python --version` finds none', command: 'winget install -e --id Python.Python.3.13' },
        { label: 'then the package', command: 'pip install python-pptx' },
      ],
      darwin: [{ label: 'Python 3 from python.org when missing, then', command: 'pip install python-pptx' }],
      linux: [{ label: 'Python 3 from your package manager when missing, then (inside a virtual environment where the system Python is managed)', command: 'pip install python-pptx' }],
    },
    // Needs a Python 3 already on the machine: installing Python itself is not proposed (a second Python
    // is not harmless). The package goes into a Cairn-owned environment, never `pip --user`.
    recipes: { any: [{ installer: 'pip', package: 'python-pptx', version: '1.0.2' }] },
  },
  {
    id: 'pandoc',
    title: 'Pandoc',
    purpose: 'Converts between document formats (Markdown, DOCX, PPTX, HTML).',
    docs: 'https://pandoc.org/installing.html',
    minimum: null,
    detect: { probes: () => [{ command: 'pandoc', args: ['--version'] }], version: VERSION },
    install: {
      win32: [
        { label: 'With winget', command: 'winget install --source winget --exact --id JohnMacFarlane.Pandoc' },
        { label: 'or with Chocolatey', command: 'choco install pandoc' },
      ],
      darwin: [{ label: 'With Homebrew', command: 'brew install pandoc' }],
      linux: [{ label: 'Use your package manager when its pandoc is recent, or the .deb from the Pandoc releases page', command: 'sudo dpkg -i <downloaded .deb>' }],
    },
  },
  {
    id: 'playwright',
    title: 'Playwright Chromium',
    purpose: 'Headless Chromium for the screenshot check of slides and for PDF and PNG export.',
    docs: 'https://playwright.dev/docs/browsers',
    minimum: null,
    detect: {
      probes: () => [npmBin('playwright'), npmBin('npx', ['--no-install', 'playwright', '--version'])],
      version: VERSION,
      // What matters is the downloaded browser, not the npm package (which `npm exec` fetches on demand).
      files: (context) => playwrightCache(context).map((dir) => ({ dir, match: /^chromium/ })),
      filesRequired: true,
      filesMissing: 'the Chromium browser is not downloaded',
    },
    install: {
      win32: [{ label: 'Download Chromium', command: 'npx playwright install chromium' }, { label: 'and, in a Slidev project that exports', command: 'npm i -D playwright-chromium' }],
      darwin: [{ label: 'Download Chromium', command: 'npx playwright install chromium' }, { label: 'and, in a Slidev project that exports', command: 'npm i -D playwright-chromium' }],
      linux: [{ label: 'Download Chromium with its system libraries', command: 'npx playwright install --with-deps chromium' }, { label: 'and, in a Slidev project that exports', command: 'npm i -D playwright-chromium' }],
    },
    // The package first, then the browser it downloads: two steps, two confirmations. 1.57.0 is the version
    // the cairn-deck theme documents. Linux system libraries need root (`--with-deps`): not proposed.
    recipes: { any: [
      { installer: 'npm', package: 'playwright', version: '1.57.0', global: false },
      { installer: 'playwright-browser', browser: 'chromium' },
    ] },
    notes: 'The browser is about 150 MB and is downloaded from the Playwright CDN.',
  },
  {
    id: 'marp',
    title: 'Marp CLI',
    purpose: 'Builds Markdown slide decks to HTML, PDF and PPTX (an alternative to Slidev).',
    docs: 'https://github.com/marp-team/marp-cli',
    minimum: null,
    detect: {
      probes: () => [npmBin('marp'), npmBin('npx', ['--no-install', '@marp-team/marp-cli', '--version'])],
      version: VERSION,
    },
    install: {
      win32: [{ label: 'With Scoop', command: 'scoop install marp' }, { label: 'or in the deck project', command: 'npm install --save-dev @marp-team/marp-cli' }],
      darwin: [{ label: 'With Homebrew', command: 'brew install marp-cli' }, { label: 'or in the deck project', command: 'npm install --save-dev @marp-team/marp-cli' }],
      linux: [{ label: 'In the deck project', command: 'npm install --save-dev @marp-team/marp-cli' }, { label: 'or with Homebrew', command: 'brew install marp-cli' }],
    },
    notes: 'PDF, PPTX and image output also need Chrome, Edge or Firefox installed.',
  },
  {
    id: 'libreoffice',
    title: 'LibreOffice',
    purpose: 'Converts PPTX to PDF without PowerPoint (optional).',
    docs: 'https://www.libreoffice.org/download/download-libreoffice/',
    minimum: null,
    detect: {
      probes: ({ platform }) => (platform === 'win32'
        ? []
        : [{ command: 'soffice', args: ['--version'] }, { command: 'libreoffice', args: ['--version'] },
          ...(platform === 'darwin' ? [{ command: '/Applications/LibreOffice.app/Contents/MacOS/soffice', args: ['--version'] }] : [])]),
      version: VERSION,
      // On Windows soffice.exe is a GUI program outside PATH: the install folder is the evidence.
      files: ({ platform, env }) => (platform === 'win32'
        ? [env.ProgramFiles, env['ProgramFiles(x86)']].filter(Boolean).map((root) => ({ dir: `${root}\\LibreOffice\\program`, match: /^soffice\.exe$/i }))
        : []),
    },
    install: {
      win32: [{ label: 'With winget', command: 'winget install -e --id TheDocumentFoundation.LibreOffice' }],
      darwin: [{ label: 'With Homebrew', command: 'brew install --cask libreoffice' }],
      linux: [{ label: 'Install libreoffice with your package manager, or the packages from libreoffice.org' }],
    },
    // Windows only: macOS (Homebrew) and Linux (system packages) have no allow-listed installer yet.
    recipes: { win32: [{ installer: 'winget', id: 'TheDocumentFoundation.LibreOffice', version: '26.8.3.1' }] },
  },
]);

export const ENGINE_IDS = Object.freeze(ENGINES.map(({ id }) => id));

/** The registry entry of an engine id, or null. */
export const engineFor = (id) => ENGINES.find((engine) => engine.id === id) ?? null;

// `x-` ids are a pack's own engines: accepted in a manifest, listed by doctor, never detected.
export const isCustomEngine = (id) => typeof id === 'string' && /^x-[a-z0-9]+(-[a-z0-9]+)*$/.test(id);

/**
 * How to install an engine on `platform`: the steps (label and optional copy-pasteable command) and
 * the documentation URL. Platforms other than Windows, macOS and Linux get the Linux steps.
 */
export function installGuidance(id, platform = process.platform) {
  const engine = engineFor(id);
  if (!engine) return null;
  const steps = engine.install[PLATFORMS.includes(platform) ? platform : 'linux'];
  return { platform, steps: steps.map((step) => ({ ...step })), docs: engine.docs, ...(engine.notes ? { notes: engine.notes } : {}) };
}

/** Install guidance as one line for a finding's `fix`. */
export function installFix(id, platform = process.platform) {
  const guidance = installGuidance(id, platform);
  if (!guidance) return null;
  const steps = guidance.steps.map(({ label, command }) => (command ? `${label}: \`${command}\`` : label)).join('; ');
  return `${steps}. Docs: ${guidance.docs}${guidance.notes ? ` (${guidance.notes})` : ''}`;
}
