// `requires` between packs (docs/SPEC.md, "Dependencies"). Pure functions over checked packs:
// [{id, layer, version, requires: {<id>: <range>}}]. Nothing is dropped silently: every pack
// that cannot load is returned in `skip` with the finding that explains it.
import { compareLayers } from './layers.mjs';
import { satisfies } from './semver.mjs';

const byId = (packs) => new Map(packs.map((pack) => [pack.id, pack]));

function edgeProblem(source, target, range, defined, enabled) {
  const pack = defined.get(target);
  if (!pack) return { rule: 'requires-missing', message: `${source.id} requires ${target}, which is not installed.` };
  if (compareLayers(pack.layer, source.layer) > 0) {
    if (source.layer === 'core') return { rule: 'core-depends-on-org', message: `Core pack ${source.id} requires ${target} (${pack.layer}); core packs may only require core packs.` };
    return { rule: 'requires-later-layer', message: `${source.id} (${source.layer}) requires ${target} from the later ${pack.layer} layer.` };
  }
  if (!satisfies(pack.version, range)) return { rule: 'requires-version', message: `${source.id} requires ${target} ${range}; ${pack.version} is installed.` };
  if (enabled && !enabled.has(target)) return { rule: 'requires-disabled', message: `${source.id} requires ${target}, which is not enabled.` };
  return null;
}

/**
 * Which enabled packs can load. A pack is skipped when a requirement is missing, disabled,
 * of the wrong version, in a later layer, part of a cycle, or itself skipped.
 * @param {Array<{id, layer, version, requires}>} packs every installed pack
 * @param {Iterable<string>} enabledIds
 * @returns {{load: string[], skip: string[], findings: Array<{rule, severity: 'error', pack, message}>}}
 */
export function resolveRequires(packs, enabledIds) {
  const defined = byId(packs);
  const enabled = new Set(enabledIds);
  const findings = [];
  const skip = new Set();
  for (const id of [...enabled].sort()) {
    if (!defined.has(id)) {
      findings.push({ rule: 'pack-unknown', severity: 'error', pack: id, message: `Enabled pack ${id} is not installed.` });
      skip.add(id);
    }
  }
  for (const source of packs.filter((pack) => enabled.has(pack.id))) {
    for (const [target, range] of Object.entries(source.requires ?? {}).sort()) {
      const problem = edgeProblem(source, target, range, defined, enabled);
      if (problem) {
        findings.push({ ...problem, severity: 'error', pack: source.id });
        skip.add(source.id);
      }
    }
  }
  // Cycles among enabled packs.
  const state = new Map();
  const visit = (id, path) => {
    if (state.get(id) === 'done') return;
    if (state.get(id) === 'open') {
      const cycle = path.slice(path.indexOf(id));
      for (const member of cycle) skip.add(member);
      findings.push({ rule: 'requires-cycle', severity: 'error', pack: id, message: `Requirement cycle: ${[...cycle, id].join(' -> ')}.` });
      return;
    }
    state.set(id, 'open');
    for (const target of Object.keys(defined.get(id)?.requires ?? {}).sort()) if (enabled.has(target) && defined.has(target)) visit(target, [...path, id]);
    state.set(id, 'done');
  };
  for (const id of [...enabled].sort()) if (defined.has(id)) visit(id, []);
  // A pack whose requirement is skipped is skipped too.
  let changed = true;
  while (changed) {
    changed = false;
    for (const source of packs.filter((pack) => enabled.has(pack.id) && !skip.has(pack.id))) {
      const blocked = Object.keys(source.requires ?? {}).find((target) => skip.has(target));
      if (blocked) {
        skip.add(source.id);
        findings.push({ rule: 'requires-skipped', severity: 'error', pack: source.id, message: `${source.id} requires ${blocked}, which is skipped.` });
        changed = true;
      }
    }
  }
  const load = [...enabled].filter((id) => !skip.has(id)).sort();
  return { load, skip: [...skip].sort(), findings };
}

/**
 * What enabling `id` takes: the packs to enable with it (requirements first) or the problems.
 * @returns {{add: string[], problems: Array<{rule, pack, message}>}}
 */
export function enablePlan(id, packs, enabledIds) {
  const defined = byId(packs);
  const enabled = new Set(enabledIds);
  const add = [];
  const problems = [];
  const visiting = new Set();
  const visit = (current) => {
    if (enabled.has(current) || add.includes(current)) return;
    if (visiting.has(current)) { problems.push({ rule: 'requires-cycle', pack: current, message: `Requirement cycle through ${current}.` }); return; }
    const pack = defined.get(current);
    if (!pack) { problems.push({ rule: 'pack-unknown', pack: current, message: `Pack ${current} is not installed.` }); return; }
    visiting.add(current);
    for (const [target, range] of Object.entries(pack.requires ?? {}).sort()) {
      const problem = edgeProblem(pack, target, range, defined, null);
      if (problem) problems.push({ ...problem, pack: current });
      else visit(target);
    }
    visiting.delete(current);
    add.push(current);
  };
  visit(id);
  return { add: problems.length ? [] : add, problems };
}

/** Disabling `id` is refused while an enabled pack requires it; `dependents` names them. */
export function disablePlan(id, packs, enabledIds) {
  const enabled = new Set(enabledIds);
  const dependents = packs
    .filter((pack) => pack.id !== id && enabled.has(pack.id) && Object.hasOwn(pack.requires ?? {}, id))
    .map((pack) => pack.id).sort();
  return { refuse: dependents.length > 0, dependents };
}
