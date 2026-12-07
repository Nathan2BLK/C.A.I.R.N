import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { checkDrift } from '../../install/drift.mjs';
import { finding, notRun, ran } from '../finding.mjs';

export function auditDrift({ home }) {
  const manifest = join(home, 'rendered', 'install', 'manifest.json');
  if (!existsSync(manifest)) return notRun('drift', 'no install manifest; run `cairn install --apply` first');
  let result;
  try {
    result = checkDrift({ home });
  } catch (error) {
    return notRun('drift', `install manifest is unreadable: ${error.message}`);
  }
  const findings = result.drifted.map((file) => finding('drift', `drift-${file.status}`, 'warn', file.path,
    `Installed file ${file.path} is ${file.status} since the last install; run \`cairn install --apply\` to restore it.`,
    { path: file.path, name: file.name, operation: file.operation, status: file.status }));
  return ran('drift', findings, { files: result.files.length, drifted: result.drifted.length });
}
