// Engines: external tools creative work needs (Slidev, python-pptx, Pandoc, Playwright, Marp,
// LibreOffice). Cairn detects and explains them; it never installs one. See docs/SPEC.md, "Engines".
export { ENGINES, ENGINE_IDS, PLATFORMS, engineFor, installFix, installGuidance, isCustomEngine } from './registry.mjs';
export { parseEngineRequirements } from './requirements.mjs';
export { DETECT_TIMEOUT_MS, detectEngine, parseEngineVersion, runProcess } from './detect.mjs';
export { checkEngines, engineStatus, packEngineRequirements } from './check.mjs';
