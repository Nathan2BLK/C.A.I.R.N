import { copilotAdapter } from '../../adapters/copilot/index.mjs';
import { kiroAdapter } from '../../adapters/kiro/index.mjs';
import { vscodeAdapter } from '../../adapters/vscode/index.mjs';
import { doctorReport, previewWithoutUserLayer } from '../../core/doctor.mjs';

const ADAPTERS = [copilotAdapter, vscodeAdapter, kiroAdapter];

// `adapters` is a test seam; the CLI re-renders with the install adapters.
// `detectEngine` is a test seam too: with it no engine process is started.
export async function runDoctor({ json = false, home, vault, disableUserLayer = false, allEngines = false, detectEngine, platform, adapters = ADAPTERS } = {}) {
  const report = doctorReport({ home, vault, disableUserLayer, allEngines, detectEngine, platform });
  const { drift } = report;
  // M4: the same render without the personal pack. Nothing is written; the pack's files stay as they are.
  if (disableUserLayer) report.packs.userLayer.preview = await previewWithoutUserLayer({ home, adapters });

  if (json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`Node ${report.node.version} (${report.node.status}${report.node.minimum ? `; requires >= ${report.node.minimum}` : ''})`);
    console.table(report.tools.map(({ name, detected, status, path }) => ({
      Tool: name,
      Detected: detected ? 'yes' : 'no',
      Adapter: status,
      Path: path,
    })));
    console.table({
      SQLite: `${report.sqlite.available ? 'yes' : 'no'} / FTS5 ${report.sqlite.fts5 ? 'yes' : 'no'}`,
      Git: report.git.available ? 'yes' : 'no',
      Vault: report.vault.found ? report.vault.path : 'not found',
      'Vault v2': report.vault.v2 ? 'yes' : 'no',
      Backup: report.backup.configured ? 'configured' : 'not configured',
      'Installed blocks': report.installedBlocks.intact ? 'intact' : 'changed',
      Drift: drift.count === 0 ? 'none'
        : `${drift.count} (${drift.files.slice(0, 3).map(({ path, status }) => `${path} [${status}]`).join(', ')}${drift.count > 3 ? ', ...' : ''})`,
      'brain on PATH': report.brainOnPath.path ? `${report.brainOnPath.status} (${report.brainOnPath.path})` : report.brainOnPath.status,
    });
    const { packs } = report;
    console.log(`Packs loaded: ${packs.loaded.join(', ') || '(none)'}${packs.skipped.length > 0 ? `; skipped: ${packs.skipped.map(({ pack, rules }) => `${pack} (${rules.join(', ')})`).join(', ')}` : ''}`);
    console.log(`User layer: ${packs.userLayer.enabled ? 'on' : `off (${packs.userLayer.disabledBy})`}${packs.userLayer.present.length > 0 ? `; personal pack has ${packs.userLayer.present.join(', ')}` : ''}`);
    if (packs.userLayer.preview) {
      const { preview } = packs.userLayer;
      console.log(`Without the user layer ${preview.total} rendered file(s) would change; no file was touched.`);
      for (const item of preview.adapters) {
        for (const path of item.changed) console.log(`  ${item.id}  changes  ${path}`);
        for (const path of item.removed) console.log(`  ${item.id}  removes  ${path}`);
      }
    }
    if (report.mcp.servers.length > 0) {
      console.log('MCP servers requested by the enabled agents:');
      console.table(report.mcp.servers.map(({ server, agents, status }) => ({ Server: server, Agents: agents.join(', '), ...status })));
    }
    if (report.engines.checked) {
      console.log(allEngines ? 'Engines (every engine Cairn knows; nothing is ever installed for you):' : 'Engines required by the enabled packs (nothing is ever installed for you):');
      console.table(report.engines.engines.map(({ title, status, version, requiredBy }) => ({
        Engine: title,
        Status: status === 'ok' ? `ok${version ? ` ${version}` : ''}` : status === 'too-old' ? `too old (${version})` : ({ missing: 'not found', 'optional-missing': 'not found (optional)', 'version-unknown': 'found, version unknown', unchecked: 'not checked' })[status] ?? status,
        'Needed by': requiredBy.map(({ pack, range, optional }) => `${pack}${range === '*' ? '' : ` ${range}`}${optional ? ' (optional)' : ''}`).join(', ') || '-',
      })));
    }
    if (report.findings.length === 0) console.log('No findings.');
    for (const finding of report.findings) {
      console.log(`${finding.severity.padEnd(4)}  ${finding.rule}  ${finding.message}`);
      if (finding.fix) console.log(`      fix: ${finding.fix}`);
      if (finding.snippet) console.log(`      add: ${finding.snippet}`);
    }
  }

  return 0;
}
