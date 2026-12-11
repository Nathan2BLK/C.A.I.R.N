// Engine requirements against this machine, as `cairn doctor` reports them. Nothing is installed:
// every engine that is not ready gets the install guidance for the current platform as its `fix`.
import { parseVersion, satisfies } from '../spec/semver.mjs';
import { detectEngine } from './detect.mjs';
import { ENGINES, engineFor, installFix, installGuidance } from './registry.mjs';
import { parseEngineRequirements } from './requirements.mjs';

/** The engine requirements of pack records ({id, manifest}), flat: [{pack, id, range, optional}]. */
export function packEngineRequirements(records) {
  return records.flatMap((record) => Object.entries(parseEngineRequirements(record.manifest?.requires?.engines).engines)
    .map(([id, { range, optional }]) => ({ pack: record.id, id, range, optional })));
}

/**
 * One requirement against one detection.
 * @returns {'ok'|'missing'|'optional-missing'|'too-old'|'version-unknown'|'unchecked'}
 * `too-old` is any version outside the range; `version-unknown` a tool that answered without a
 * readable version while a range was asked; `unchecked` an `x-` engine Cairn cannot detect.
 */
export function engineStatus({ range, optional }, detection) {
  if (!detection.known) return 'unchecked';
  if (!detection.found) return optional ? 'optional-missing' : 'missing';
  if (range === '*') return 'ok';
  if (!detection.version || !parseVersion(detection.version)) return 'version-unknown';
  return satisfies(detection.version, range) ? 'ok' : 'too-old';
}

// Worst first: what one line of the doctor table says when several packs need the same engine.
const ORDER = ['missing', 'too-old', 'version-unknown', 'optional-missing', 'unchecked', 'ok'];

function finding({ pack, id, range, optional }, status, detection, platform) {
  const engine = engineFor(id);
  const title = engine?.title ?? id;
  const wanted = range === '*' ? '' : ` ${range}`;
  // "Pack x needs Slidev >=53" for a requirement; just the engine for `--engines`, where no pack asked.
  const subject = pack ? `Pack ${pack} needs ${title}${wanted}` : `${title}${wanted}`;
  const base = { check: 'engines', engine: id, ...(pack ? { pack } : {}) };
  const fix = engine ? installFix(id, platform) : null;
  const why = detection.reason === 'timeout' ? ' (it did not answer in time)' : detection.detail ? ` (${detection.detail})` : '';
  const absent = pack ? `${subject}, which was not found${why}` : `${subject} was not found${why}`;
  switch (status) {
    case 'missing':
      return { ...base, rule: 'engine-missing', severity: 'warn', message: `${absent}. ${engine.purpose}`, fix };
    case 'optional-missing':
      return { ...base, rule: 'engine-optional-missing', severity: 'info', message: `${absent}; it is optional. ${engine.purpose}`, fix };
    case 'too-old':
      return { ...base, rule: 'engine-version', severity: optional ? 'info' : 'warn', message: `${subject}${pack ? ';' : ' is wanted;'} ${detection.version} was found.`, fix };
    case 'version-unknown':
      return { ...base, rule: 'engine-version', severity: 'info', message: `${subject}${pack ? ';' : ' is wanted;'} it was found (${detection.via}) but its version could not be read.` };
    case 'unchecked':
      return { ...base, rule: 'engine-unchecked', severity: 'info', message: `${pack ? `Pack ${pack} needs` : 'Listed:'} the engine ${id}, which Cairn does not know how to detect; check it yourself.` };
    default:
      return null;
  }
}

/**
 * Detects the required engines and reports them.
 * @param {{requirements?: Array<{pack: string, id: string, range: string, optional: boolean}>, all?: boolean,
 *          platform?: string, detect?: (id: string) => object}} input
 *   `all` also checks every engine of the registry (`cairn doctor --engines`). With no requirement and
 *   `all` false nothing is detected at all, so a plain doctor stays fast. `detect` is the test seam.
 * @returns {{checked: boolean, platform: string,
 *   engines: Array<{id, title, purpose, status, version, via, requiredBy: Array<{pack, range, optional, status}>, docs?, install?}>,
 *   findings: Array<{check: 'engines', rule, severity, engine, pack?, message, fix?}>}}
 */
export function checkEngines({ requirements = [], all = false, platform = process.platform, detect = (id) => detectEngine(id, { platform }) } = {}) {
  const wanted = [...requirements];
  if (all) {
    // Engines no pack asked for are checked against the registry's own floor, as optional.
    for (const engine of ENGINES) wanted.push({ pack: null, id: engine.id, range: engine.minimum ? `>=${engine.minimum}` : '*', optional: true });
  }
  if (wanted.length === 0) return { checked: false, platform, engines: [], findings: [] };
  const ids = [...new Set(wanted.map(({ id }) => id))];
  const findings = [];
  const engines = ids.map((id) => {
    const engine = engineFor(id);
    let detection;
    try { detection = engine ? detect(id) : null; } catch { detection = null; }
    detection ??= { id, known: Boolean(engine), found: false, version: null, via: null, reason: engine ? 'not-found' : 'unknown-engine' };
    const asked = wanted.filter((item) => item.id === id);
    const named = asked.filter(({ pack }) => pack !== null);
    // A pack's requirement speaks for the engine; the registry's own optional entry only when no pack does.
    const judged = (named.length > 0 ? named : asked).map((requirement) => ({ requirement, status: engineStatus(requirement, detection) }));
    for (const { requirement, status } of judged) {
      const item = finding(requirement, status, detection, platform);
      if (item) findings.push(item);
    }
    const status = ORDER.find((candidate) => judged.some((item) => item.status === candidate)) ?? 'ok';
    return {
      id,
      title: engine?.title ?? id,
      purpose: engine?.purpose ?? null,
      status,
      version: detection.version,
      via: detection.via,
      requiredBy: named.map(({ pack, range, optional }) => ({ pack, range, optional, status: judged.find((item) => item.requirement.pack === pack)?.status })),
      ...(engine ? { docs: engine.docs } : {}),
      ...(engine && status !== 'ok' ? { install: installGuidance(id, platform) } : {}),
    };
  });
  return { checked: true, platform, engines, findings };
}
