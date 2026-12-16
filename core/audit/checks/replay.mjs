import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { finding, ran } from '../finding.mjs';
import { parseJson } from '../../fs/json.mjs';

const MAX_SESSIONS = 10;

export function latestReplay(home) {
  const directory = join(home, 'evals', 'results');
  const files = existsSync(directory)
    ? readdirSync(directory).filter((name) => /^replay-.*\.json$/.test(name)).sort()
    : [];
  return { directory, file: files.at(-1) ?? null };
}

// Reads the latest saved replay result; never re-runs the replay.
export function auditReplay({ home }) {
  const { directory, file } = latestReplay(home);
  if (!file) {
    return ran('replay', [finding('replay', 'replay-not-run', 'info', 'replay',
      'No replay results found; run `cairn eval replay` to evaluate recorded sessions against the scenarios.',
      { command: 'cairn eval replay', directory })], { file: null });
  }
  let result;
  try {
    result = parseJson(readFileSync(join(directory, file), 'utf8'));
    if (!Array.isArray(result?.scenarios)) throw new Error('no scenarios array');
  } catch (error) {
    return ran('replay', [finding('replay', 'replay-unreadable', 'warn', file,
      `Replay results ${file} are unreadable (${error.message}); run \`cairn eval replay\` again.`,
      { file, command: 'cairn eval replay' })], { file });
  }
  const findings = [];
  for (const scenario of result.scenarios) {
    if (scenario.status === 'fail') {
      const sessions = [...new Set((scenario.failures ?? []).map(({ session }) => session))];
      findings.push(finding('replay', 'scenario-failing', 'warn', scenario.id,
        `${scenario.id} fails in ${scenario.fail} of ${scenario.matched} unit(s) across ${sessions.length} session(s).`,
        {
          file,
          generated: result.generated ?? null,
          scenario: scenario.id,
          pass: scenario.pass,
          fail: scenario.fail,
          passRate: scenario.passRate,
          asserts: [...new Set((scenario.failures ?? []).map(({ assert }) => assert))].sort(),
          sessions: sessions.slice(0, MAX_SESSIONS),
          sessionsOmitted: Math.max(0, sessions.length - MAX_SESSIONS),
        }));
    } else if (scenario.status === 'invalid') {
      findings.push(finding('replay', 'scenario-invalid', 'warn', scenario.id,
        `Scenario is invalid: ${(scenario.errors ?? []).length} error(s).`, { file, scenario: scenario.id }));
    }
  }
  return ran('replay', findings, { file, generated: result.generated ?? null, summary: result.summary ?? null });
}
