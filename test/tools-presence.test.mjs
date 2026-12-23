import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { detectTools, findOnPath, leadTool } from '../core/tools/presence.mjs';
import { doctorReport } from '../core/doctor.mjs';
import { creditSources, leadOf, toolsFacts, usageToolTiles, usageToolsPhrase } from '../hub/ui/lib/model-tools.mjs';
import { setupModel } from '../hub/ui/lib/model-setup.mjs';

// A fake file system: a set of paths that exist and folder listings.
function fakeFs(paths = [], dirs = {}) {
  const set = new Set(paths.map((p) => p.replace(/\\/g, '/')));
  return {
    exists: (p) => set.has(String(p).replace(/\\/g, '/')),
    list: (d) => dirs[String(d).replace(/\\/g, '/')] || [],
  };
}

const WIN_ENV = {
  PATH: 'C:\\Windows\\system32;C:\\Users\\nate\\AppData\\Local\\Programs\\Microsoft VS Code\\bin;C:\\Users\\nate\\AppData\\Local\\Programs\\Microsoft VS Code\\bin\\copilot-shim;C:\\Users\\nate\\.local\\bin',
  PATHEXT: '.COM;.EXE;.BAT;.CMD',
  LOCALAPPDATA: 'C:\\Users\\nate\\AppData\\Local',
  APPDATA: 'C:\\Users\\nate\\AppData\\Roaming',
  ProgramData: 'C:\\ProgramData',
  ProgramFiles: 'C:\\Program Files',
};

test('presence: Cairn\'s own ~/.copilot and ~/.kiro files do not make a tool present', () => {
  const home = 'C:/Users/nate';
  const fs = fakeFs([`${home}/.copilot/agents/coordinator.agent.md`, `${home}/.kiro/steering/cairn.md`, `${home}/.claude/skills/cairn/.claude-plugin/plugin.json`]);
  const found = detectTools({ home, env: { PATH: '' }, platform: 'win32', ...fs, uninstallNames: [] });
  for (const id of ['copilot', 'vscode', 'kiro', 'claude-code']) assert.equal(found[id].present, false, id);
});

test('presence: Nate\'s personal PC (VS Code + Claude Code CLI) reads as exactly those two; the VS Code copilot shim is not Copilot', () => {
  const home = 'C:/Users/nate';
  const vsBin = 'C:\\Users\\nate\\AppData\\Local\\Programs\\Microsoft VS Code\\bin';
  const fs = fakeFs([
    `${vsBin}\\code.cmd`,
    `${vsBin}\\copilot-shim\\copilot.exe`,
    'C:\\Users\\nate\\.local\\bin\\claude.exe',
    'C:\\Users\\nate\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe',
    // Cairn's own files, which must not count:
    `${home}/.copilot/agents/coordinator.agent.md`, `${home}/.kiro/steering/cairn.md`,
  ]);
  const found = detectTools({ home, env: WIN_ENV, platform: 'win32', ...fs, uninstallNames: ['Microsoft Visual Studio Code (User)', 'Git'] });
  assert.equal(found.vscode.present, true);
  assert.equal(found['claude-code'].present, true);
  assert.deepEqual(found['claude-code'].surfaces, ['cli']);
  assert.equal(found.copilot.present, false, 'bin\\copilot-shim belongs to VS Code');
  assert.equal(found.kiro.present, false);
  assert.equal(leadTool(['vscode', 'claude-code']), null, 'no tool comes first without usage');
  assert.equal(leadTool(['claude-code']), 'claude-code', 'the only tool present');
});

test('presence: the Copilot app, Kiro and the Claude desktop app are found by Start menu, uninstall entry and app package', () => {
  const home = 'C:/Users/nate';
  const menu = 'C:\\Users\\nate\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs';
  const fs = fakeFs([], {
    [menu.replace(/\\/g, '/')]: ['GitHub Copilot.lnk', 'GitHub Copilot for Visual Studio.lnk', 'Tools'],
    'C:/Users/nate/AppData/Local/Packages': ['Claude_pzs8sxrjxfjjc', 'Microsoft.WindowsTerminal_8wekyb3d8bbwe'],
  });
  const found = detectTools({ home, env: { ...WIN_ENV, PATH: '' }, platform: 'win32', ...fs, uninstallNames: ['Kiro (User)', 'GitHub Copilot for Visual Studio'] });
  assert.equal(found.copilot.present, true);
  assert.deepEqual(found.copilot.surfaces, ['app']);
  assert.match(found.copilot.evidence[0], /Start menu shortcut "GitHub Copilot"/);
  assert.equal(found.kiro.present, true);
  assert.match(found.kiro.evidence[0], /installed programs: Kiro/);
  assert.equal(found['claude-code'].present, true);
  assert.match(found['claude-code'].evidence[0], /app package Claude_/);
  assert.equal(found.vscode.present, false);
});

test('presence: a sandbox home ignores PATH and the registry; only files under that home count', () => {
  const home = mkdtempSync(join(tmpdir(), 'cairn-presence-'));
  mkdirSync(join(home, '.local', 'bin'), { recursive: true });
  writeFileSync(join(home, '.local', 'bin', 'claude'), '');
  const found = detectTools({ home, env: { PATH: '/usr/bin:/bin' }, platform: 'linux', realProfile: false, uninstallNames: () => { throw new Error('must not read the registry'); } });
  assert.equal(found['claude-code'].present, true);
  assert.equal(found.copilot.present, false);
  assert.equal(found.vscode.present, false, '/usr/share/code is outside the sandbox home');
});

test('presence: findOnPath honours PATHEXT and skips folders', () => {
  const fs = fakeFs(['C:/a/copilot.cmd', 'C:/b/copilot.exe']);
  const env = { PATH: 'C:\\a;C:\\b', PATHEXT: '.EXE;.CMD' };
  assert.match(findOnPath('copilot', { env, platform: 'win32', exists: fs.exists }), /a.copilot\.cmd$/);
  assert.match(findOnPath('copilot', { env, platform: 'win32', exists: fs.exists, skip: /\\a\// }), /b.copilot\.exe$/);
  assert.equal(findOnPath('kiro', { env, platform: 'win32', exists: fs.exists }), null);
});

test('presence: doctor rows say present only for the tool itself, with the Copilot name after what was found', () => {
  const home = mkdtempSync(join(tmpdir(), 'cairn-doctor-tools-'));
  const report = doctorReport({
    home: join(home, '.cairn'), vault: join(home, 'none'),
    detectTools: () => ({ copilot: { present: true, surfaces: ['cli'], via: 'command line', evidence: ['x'] }, 'claude-code': { present: true, surfaces: ['app', 'cli'], via: 'desktop app and command line', evidence: ['y'] } }),
  });
  const byId = Object.fromEntries(report.tools.map((t) => [t.id, t]));
  assert.equal(byId.copilot.detected, true);
  assert.equal(byId.copilot.name, 'Copilot CLI');
  assert.equal(byId.kiro.detected, false);
  assert.equal(byId.vscode.present, false);
  assert.equal(report.leadTool, null, 'two tools and no usage: no lead');
});

test('tools model: lead order, usage override, plain phrases', () => {
  assert.equal(leadOf(['kiro', 'copilot', 'claude-code']), null, 'no fixed hierarchy');
  assert.equal(leadOf(['kiro', 'claude-code'], { kiro: 5 }), 'kiro', 'the tool doing the work is put forward');
  assert.equal(leadOf(['kiro', 'claude-code'], { kiro: 2, 'claude-code': 2 }), null, 'a tie puts no tool forward');
  assert.equal(leadTool(['vscode', 'kiro'], { copilot: 3, kiro: 1 }), 'vscode', 'VS Code sessions count under Copilot');
  assert.equal(leadTool(['vscode', 'copilot']), 'copilot', 'one shared record: the Copilot app');
  const facts = toolsFacts({ tools: [
    { id: 'copilot', name: 'Copilot CLI', detected: false, configured: true },
    { id: 'vscode', name: 'VS Code', detected: true, configured: true },
    { id: 'kiro', name: 'Kiro', detected: false, configured: false },
    { id: 'claude-code', name: 'Claude Code', present: true, configured: true },
  ] });
  assert.deepEqual(facts.present, ['claude-code', 'vscode']);
  assert.equal(facts.lead, null, 'two tools and no usage: none is put forward');
  assert.deepEqual(facts.leftover, ['copilot']);
  assert.equal(usageToolsPhrase(facts), 'Claude Code and VS Code');
  const credits = creditSources(facts, { copilot: { sessions: 3, unit: 'nano_aiu', units: { nano_aiu: { total: 2e9, exact: true } } } });
  assert.deepEqual(credits.map((c) => [c.source, c.name, c.lead, c.measured, c.empty]), [['claude-code', 'Claude Code', false, true, true], ['copilot', 'VS Code', false, true, false]]);
  const busy = creditSources({ ...facts, lead: 'vscode' }, { copilot: { sessions: 3, unit: 'nano_aiu', units: { nano_aiu: { total: 2e9, exact: true } } } });
  assert.deepEqual(busy.map((c) => [c.source, c.lead]), [['copilot', true], ['claude-code', false]], 'the most used tool comes first');
  const tiles = usageToolTiles([{ key: 'copilot', label: 'Copilot', rows: 4, sessions: 3, values: [] }, { key: 'kiro', label: 'Kiro', rows: 1, sessions: 1, values: [] }], facts);
  assert.deepEqual(tiles.map((t) => [t.key, t.lead, t.note]), [['claude-code', false, 'No session in this range'], ['copilot', false, null], ['kiro', false, null]], 'usage that happened stays, even for a tool not found');
});

test('setup model: only present tools are shown, by name, the rest folded with a plain line', () => {
  const doctor = {
    node: { version: '24.24.0', minimum: '24.22.1', supported: true }, drift: { count: 0, files: [], checked: 120 },
    vault: { found: false }, installedBlocks: { manifest: true, intact: true },
    tools: [
      { id: 'copilot', name: 'Copilot CLI', path: '~/.copilot', detected: false, configured: true },
      { id: 'vscode', name: 'VS Code', path: '~/AppData/Roaming/Code', detected: true, configured: true },
      { id: 'kiro', name: 'Kiro', path: '~/.kiro', detected: false, configured: true },
      { id: 'claude-code', name: 'Claude Code', path: '~/.claude', detected: true, configured: true, surfaces: ['cli'] },
      { id: 'codex', name: 'Codex', path: '~/.codex', detected: false, configured: false },
    ],
    leadTool: 'claude-code',
  };
  const m = setupModel({ doctor, harnesses: [{ harness: 'copilot', counts: { agents: 9, skills: 8 } }] });
  assert.deepEqual(m.shownTools.map((t) => [t.id, t.state, t.lead]), [['claude-code', 'ready', true], ['vscode', 'ready', false]]);
  assert.deepEqual(m.absentTools.map((t) => t.id), ['codex', 'copilot', 'kiro']);
  assert.equal(m.absentText, 'Not on this laptop: Codex, Copilot CLI and Kiro.');
  const vscode = m.shownTools.find((t) => t.id === 'vscode');
  assert.equal(vscode.shares, null, 'without the Copilot app, VS Code is the reader of the ~/.copilot files');
  assert.equal(vscode.items.length, 2);
  assert.equal(m.checks.find((c) => c.id === 'tools').detail, 'VS Code, Claude Code set up.'.replace('VS Code, Claude Code', 'Claude Code, VS Code'));
});
