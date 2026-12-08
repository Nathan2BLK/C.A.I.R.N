import { doctorReport } from '../../core/doctor.mjs';

export function runDoctor({ json = false, home, vault } = {}) {
  const report = doctorReport({ home, vault });
  const { drift } = report;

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
    if (report.mcp.servers.length > 0) {
      console.log('MCP servers requested by the enabled agents:');
      console.table(report.mcp.servers.map(({ server, agents, status }) => ({ Server: server, Agents: agents.join(', '), ...status })));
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
