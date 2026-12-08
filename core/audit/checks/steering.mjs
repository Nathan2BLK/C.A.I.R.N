import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { finding, notRun, ran } from '../finding.mjs';

// Cairn role contracts in Kiro: ~/.kiro/steering/cairn-<role>.md (cairn.md is the always-on core).
export const ROLE_FILE = /^cairn-.+\.md$/;

// Installed role steering files with their front matter `inclusion` and file time.
// The file time stands for "installed since": a later `cairn install` moves it forward.
export function installedRoleSteering(directory) {
  const files = {};
  if (!directory || !existsSync(directory)) return files;
  for (const name of readdirSync(directory).filter((item) => ROLE_FILE.test(item)).sort()) {
    const path = join(directory, name);
    const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(readFileSync(path, 'utf8'));
    const inclusion = front ? /^inclusion:\s*(\S+)/m.exec(front[1])?.[1] ?? null : null;
    files[name] = { inclusion, since: statSync(path).mtime };
  }
  return files;
}

const bump = (map, key) => { map[key] = (map[key] ?? 0) + 1; };

// A role file Kiro included in a turn that started after the installed copy says
// `inclusion: manual` means role contracts are still loaded on every turn.
export function auditKiroSteering({ transcripts, steeringDir, days }) {
  const { sessions, report } = transcripts;
  if (!report.exists) return notRun('steering', `no Kiro transcripts at ${report.root}`, { harness: 'kiro' });
  if (report.read === 0) return notRun('steering', `no Kiro session was written in the last ${days} day(s) under ${report.root}`, { harness: 'kiro' });
  const installed = installedRoleSteering(steeringDir);
  const manual = Object.values(installed).filter(({ inclusion }) => inclusion === 'manual');
  if (manual.length === 0) {
    return notRun('steering', `no Kiro role steering file with inclusion: manual under ${steeringDir}; nothing to verify`, { harness: 'kiro' });
  }
  const after = { turns: 0, sessions: new Set(), files: {} };
  const before = { turns: 0, files: {} };
  const notManual = {};
  let undated = 0;
  let turnsWithRoleSteering = 0;
  for (const session of sessions) {
    for (const turn of session.turns) {
      if (turn.duplicate) continue;
      const roles = (turn.steering ?? []).filter((name) => ROLE_FILE.test(name));
      if (roles.length === 0) continue;
      turnsWithRoleSteering += 1;
      const ts = turn.ts ? new Date(turn.ts) : null;
      if (!ts || !Number.isFinite(ts.getTime())) {
        undated += 1;
        continue;
      }
      let late = false;
      let early = false;
      for (const name of roles) {
        const file = installed[name];
        if (file?.inclusion !== 'manual') bump(notManual, name);
        else if (ts >= file.since) {
          bump(after.files, name);
          late = true;
        } else {
          bump(before.files, name);
          early = true;
        }
      }
      if (late) {
        after.turns += 1;
        after.sessions.add(session.id);
      } else if (early) before.turns += 1;
    }
  }
  const manualSince = new Date(Math.min(...manual.map(({ since }) => since.getTime()))).toISOString();
  const findings = [];
  if (after.turns > 0) {
    const ids = [...after.sessions].sort();
    findings.push(finding('steering', 'kiro-role-steering-always-loaded', 'warn', 'kiro/steering/cairn-roles',
      `Kiro included Cairn role steering files in ${after.turns} turn(s) of ${ids.length} session(s) after they were installed with inclusion: manual; they should load on demand only.`,
      { harness: 'kiro', sessions: ids, turns: after.turns, files: after.files, manualSince, days }));
  }
  return { harness: 'kiro', ...ran('steering', findings, {
    sessions: report.read,
    turnsWithRoleSteering,
    afterManual: { turns: after.turns, sessions: after.sessions.size, files: after.files },
    beforeManual: { turns: before.turns, files: before.files },
    notManual,
    undated,
    manualSince,
    installed: Object.fromEntries(Object.entries(installed).map(([name, { inclusion }]) => [name, inclusion])),
  }) };
}
