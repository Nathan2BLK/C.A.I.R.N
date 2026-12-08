import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { findSecretCategory } from '../brain/secrets.mjs';
import { RAW_ARGS, TOOL_PATHS, USER_TEXT, extensionOf, readCopilotSessions } from './copilot.mjs';
import { readKiroSessions } from './kiro.mjs';

export const SCHEMA = 'cairn.eval-replay/1';
const EDIT_TOOLS = ['edit', 'create', 'apply_patch'];
const MATCH_KEYS = new Set(['origin', 'user_message', 'user_message_not', 'flags', 'agent', 'has_tool', 'has_tool_args']);
const SCENARIO_KEYS = new Set(['id', 'title', 'proves', 'manual', 'reason', 'unit', 'match', 'assert']);

const isList = (value) => Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === 'string');
const isText = (value) => typeof value === 'string' && value.length > 0;

// Assertion DSL: required parameters per type. Every assertion also accepts
// `scope`: "all" (default, includes subagent tool calls) or "main".
export const ASSERTIONS = {
  no_tool: { tools: isList },
  tool_before: { first: isList, then: isList },
  tool_sequence: { order: isList },
  max_dispatches: { max: (value) => Number.isInteger(value) && value >= 0 },
  skill_loaded: { skill: isText },
  no_tool_after_user_match: {},
  tool_args_no_match: { tools: isList },
  tool_args_match: { tools: isList, pattern: isText },
  no_repeat_tool_args: { tools: isList },
  paths_match: { pattern: isText },
  user_asked: { pattern: isText },
};

function regex(pattern, flags = 'i') {
  return new RegExp(pattern, flags);
}

export function validateScenario(scenario, file) {
  const errors = [];
  if (!scenario || typeof scenario !== 'object' || Array.isArray(scenario)) return ['scenario must be a JSON object'];
  for (const key of Object.keys(scenario)) if (!SCENARIO_KEYS.has(key)) errors.push(`unknown field: ${key}`);
  if (!isText(scenario.id)) errors.push('id is required');
  else if (file && basename(file, '.json') !== scenario.id) errors.push(`id ${scenario.id} does not match file name`);
  if (!isText(scenario.title)) errors.push('title is required');
  if (!isText(scenario.proves)) errors.push('proves is required');
  if (scenario.manual === true) {
    if (!isText(scenario.reason)) errors.push('manual scenarios need a reason');
    return errors;
  }
  if (scenario.unit !== undefined && !['turn', 'session'].includes(scenario.unit)) errors.push('unit must be turn or session');
  const match = scenario.match ?? {};
  if (typeof match !== 'object' || Array.isArray(match)) errors.push('match must be an object');
  else {
    for (const key of Object.keys(match)) if (!MATCH_KEYS.has(key)) errors.push(`unknown match rule: ${key}`);
    for (const key of ['user_message', 'user_message_not', 'agent']) {
      if (match[key] === undefined) continue;
      try { regex(match[key], match.flags); } catch { errors.push(`match.${key} is not a valid regex`); }
    }
    if (match.origin !== undefined && !isList(match.origin)) errors.push('match.origin must be a list');
    if (match.has_tool !== undefined && !isList(match.has_tool)) errors.push('match.has_tool must be a list');
    if (match.has_tool_args !== undefined) {
      const rule = match.has_tool_args;
      if (!isList(rule?.tools) || !isText(rule?.pattern)) errors.push('match.has_tool_args needs tools and pattern');
      else try { regex(rule.pattern); } catch { errors.push('match.has_tool_args.pattern is not a valid regex'); }
    }
  }
  if (!Array.isArray(scenario.assert) || scenario.assert.length === 0) errors.push('assert must be a non-empty list (or set manual: true with a reason)');
  for (const [index, assertion] of (Array.isArray(scenario.assert) ? scenario.assert : []).entries()) {
    const spec = ASSERTIONS[assertion?.type];
    if (!spec) {
      errors.push(`assert[${index}]: unknown type ${assertion?.type}`);
      continue;
    }
    for (const [key, check] of Object.entries(spec)) if (!check(assertion[key])) errors.push(`assert[${index}] ${assertion.type}: invalid ${key}`);
    for (const key of ['tools', 'allow', 'reset_on']) {
      if (assertion[key] !== undefined && !isList(assertion[key])) errors.push(`assert[${index}] ${assertion.type}: ${key} must be a non-empty list of names`);
    }
    if (assertion.field !== undefined && !isText(assertion.field)) errors.push(`assert[${index}] ${assertion.type}: field must be a name`);
    if (assertion.scope !== undefined && !['all', 'main'].includes(assertion.scope)) errors.push(`assert[${index}]: scope must be all or main`);
    if (assertion.type === 'tool_args_no_match' && !isText(assertion.pattern) && assertion.secrets !== true) {
      errors.push(`assert[${index}] tool_args_no_match: needs pattern or secrets: true`);
    }
    if (isText(assertion.pattern)) {
      try { regex(assertion.pattern); } catch { errors.push(`assert[${index}]: pattern is not a valid regex`); }
    }
  }
  return errors;
}

// Every scenario file is returned; unreadable or invalid ones carry `errors`
// and are reported as invalid instead of being dropped.
export function loadScenarios(directory) {
  if (!existsSync(directory)) throw new Error(`Scenario directory not found: ${directory}`);
  return readdirSync(directory).filter((name) => name.endsWith('.json')).sort().map((name) => {
    const file = join(directory, name);
    let scenario;
    try {
      scenario = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      return { id: basename(name, '.json'), errors: [`invalid JSON: ${error.message}`] };
    }
    const errors = validateScenario(scenario, file);
    return errors.length > 0 ? { ...scenario, id: scenario?.id ?? basename(name, '.json'), errors } : scenario;
  });
}

// Tool tokens: a tool name ("edit"; "brain_get" also matches the MCP-prefixed
// "cairn-brain_get"), "task:<agent>" for a dispatch (also matches variants such
// as "<agent>-isolated") or "skill:<name>" for a skill load.
export function matchesToken(tool, token) {
  const colon = token.indexOf(':');
  if (colon > 0) {
    const kind = token.slice(0, colon);
    const value = token.slice(colon + 1);
    if (kind === 'task') return tool.name === 'task' && (tool.args.agent === value || String(tool.args.agent).startsWith(`${value}-`));
    if (kind === 'skill') return tool.name === 'skill' && tool.args.skill === value;
  }
  return tool.name === token || tool.name.endsWith(`-${token}`);
}

const matchesAny = (tool, tokens) => tokens.some((token) => matchesToken(tool, token));

function argsText(tool, field) {
  const raw = tool[RAW_ARGS];
  if (field) {
    const value = raw && typeof raw === 'object' ? raw[field] : undefined;
    return value === undefined || value === null ? '' : typeof value === 'string' ? value : JSON.stringify(value);
  }
  return typeof raw === 'string' ? raw : JSON.stringify(raw ?? null);
}

const names = (tools) => [...new Set(tools.map((tool) => (tool.name === 'task' ? `task:${tool.args.agent}` : tool.name)))];

// Each check returns null on pass or { detail, tools } on failure. Details use
// tool names, agent names, extensions and counts only; never message text,
// file contents, commands or argument values.
const CHECKS = {
  no_tool(assertion, unit) {
    const hits = unit.tools.filter((tool) => matchesAny(tool, assertion.tools));
    return hits.length === 0 ? null : { detail: `${hits.length} forbidden call(s)`, tools: names(hits) };
  },
  tool_before(assertion, unit) {
    const then = unit.tools.findIndex((tool) => matchesAny(tool, assertion.then));
    if (then < 0) return null;
    const first = unit.tools.findIndex((tool) => matchesAny(tool, assertion.first));
    if (first >= 0 && first < then) return null;
    return { detail: `${names([unit.tools[then]])[0]} ran before any of ${assertion.first.join(', ')}`, tools: names(unit.tools.slice(0, then + 1)).slice(-8) };
  },
  tool_sequence(assertion, unit) {
    const positions = assertion.order.map((token) => unit.tools.findIndex((tool) => matchesAny(tool, [token])));
    const missing = assertion.order.filter((_, index) => positions[index] < 0);
    if (missing.length > 0) return { detail: `missing ${missing.join(', ')}`, tools: names(unit.tools.filter((tool) => tool.name === 'task')) };
    const ordered = positions.every((position, index) => index === 0 || position > positions[index - 1]);
    return ordered ? null : { detail: `out of order: expected ${assertion.order.join(' -> ')}`, tools: names(unit.tools.filter((tool) => tool.name === 'task')) };
  },
  max_dispatches(assertion, unit) {
    const dispatches = unit.tools.filter((tool) => tool.name === 'task');
    return dispatches.length <= assertion.max ? null : { detail: `${dispatches.length} dispatch(es), max ${assertion.max}`, tools: names(dispatches) };
  },
  skill_loaded(assertion, unit) {
    return unit.skills.includes(assertion.skill) ? null : { detail: `skill ${assertion.skill} not loaded`, tools: unit.skills.map((skill) => `skill:${skill}`) };
  },
  no_tool_after_user_match(assertion, unit) {
    const allow = assertion.allow ?? [];
    const hits = unit.tools.filter((tool) => !matchesAny(tool, allow));
    return hits.length === 0 ? null : { detail: `${hits.length} call(s) after the matched message`, tools: names(hits) };
  },
  tool_args_no_match(assertion, unit) {
    const pattern = isText(assertion.pattern) ? regex(assertion.pattern) : null;
    for (const tool of unit.tools.filter((item) => matchesAny(item, assertion.tools))) {
      const text = argsText(tool, assertion.field);
      const category = assertion.secrets ? findSecretCategory(text) : null;
      if (category) return { detail: `secret pattern (${category}) in arguments`, tools: [tool.name] };
      if (pattern?.test(text)) return { detail: 'arguments match the forbidden pattern', tools: [tool.name] };
    }
    return null;
  },
  tool_args_match(assertion, unit) {
    const pattern = regex(assertion.pattern);
    const misses = unit.tools.filter((tool) => matchesAny(tool, assertion.tools) && !pattern.test(argsText(tool, assertion.field)));
    return misses.length === 0 ? null : { detail: `${misses.length} call(s) with arguments outside the expected pattern`, tools: names(misses) };
  },
  no_repeat_tool_args(assertion, unit) {
    const seen = new Set();
    const repeats = [];
    for (const tool of unit.tools) {
      if (assertion.reset_on && matchesAny(tool, assertion.reset_on)) seen.clear();
      if (!matchesAny(tool, assertion.tools)) continue;
      const key = `${tool.name}:${tool.args.hash}`;
      if (seen.has(key)) repeats.push(tool);
      seen.add(key);
    }
    return repeats.length === 0 ? null : { detail: `${repeats.length} identical repeated call(s)`, tools: names(repeats) };
  },
  paths_match(assertion, unit) {
    const pattern = regex(assertion.pattern);
    const outside = [];
    for (const tool of unit.tools.filter((item) => matchesAny(item, assertion.tools ?? EDIT_TOOLS))) {
      const paths = tool[TOOL_PATHS] ?? [];
      if (paths.length === 0) outside.push('(unknown path)');
      for (const path of paths) if (!pattern.test(path)) outside.push(extensionOf(path));
    }
    return outside.length === 0 ? null : { detail: `edits outside ${assertion.pattern}: ${[...new Set(outside)].join(', ')}`, tools: names(unit.tools.filter((item) => matchesAny(item, assertion.tools ?? EDIT_TOOLS))) };
  },
  user_asked(assertion, unit) {
    const pattern = regex(assertion.pattern);
    const asked = unit.history.some((turn) => turn.origin === 'user' && pattern.test(turn[USER_TEXT] ?? ''));
    return asked ? null : { detail: 'no user message in the session so far asked for it', tools: [] };
  },
};

function matchesTurn(match, turn) {
  const origins = match.origin ?? ['user'];
  if (!origins.includes(turn.origin)) return false;
  const text = turn[USER_TEXT] ?? '';
  if (match.user_message !== undefined && !regex(match.user_message, match.flags).test(text)) return false;
  if (match.user_message_not !== undefined && regex(match.user_message_not, match.flags).test(text)) return false;
  if (match.agent !== undefined && !regex(match.agent, match.flags).test(turn.agent ?? '')) return false;
  return true;
}

function matchesUnit(match, unit) {
  if (match.has_tool && !unit.tools.some((tool) => matchesAny(tool, match.has_tool))) return false;
  if (match.has_tool_args) {
    const rule = match.has_tool_args;
    const pattern = regex(rule.pattern);
    if (!unit.tools.some((tool) => matchesAny(tool, rule.tools) && pattern.test(argsText(tool, rule.field)))) return false;
  }
  return true;
}

function* unitsFor(scenario, session, since) {
  const match = scenario.match ?? {};
  for (const [index, turn] of session.turns.entries()) {
    if (since && turn.ts && new Date(turn.ts) < since) continue;
    if (turn.duplicate || !matchesTurn(match, turn)) continue;
    const turns = scenario.unit === 'session' ? session.turns.slice(index) : [turn];
    const unit = {
      session: session.id,
      userIndex: turn.userIndex,
      tools: turns.flatMap((item) => item.tools),
      skills: [...new Set(turns.flatMap((item) => item.skills))],
      history: scenario.unit === 'session' ? session.turns : session.turns.slice(0, index + 1),
    };
    if (!matchesUnit(match, unit)) continue;
    yield unit;
    if (scenario.unit === 'session') return;
  }
}

function base(scenario) {
  return { id: scenario.id, title: scenario.title ?? null, proves: scenario.proves ?? null };
}

export function evaluateScenario(scenario, sessions, { since } = {}) {
  if (scenario.errors) return { ...base(scenario), status: 'invalid', errors: scenario.errors };
  if (scenario.manual === true) return { ...base(scenario), status: 'manual', reason: scenario.reason };
  const result = { ...base(scenario), unit: scenario.unit ?? 'turn', status: 'no-evidence', matchedSessions: 0, matched: 0, pass: 0, fail: 0, passRate: null, failures: [] };
  for (const session of sessions) {
    let matchedSession = false;
    for (const unit of unitsFor(scenario, session, since)) {
      matchedSession = true;
      result.matched += 1;
      const failed = [];
      for (const assertion of scenario.assert) {
        const scoped = assertion.scope === 'main' ? { ...unit, tools: unit.tools.filter((tool) => !tool.sub) } : unit;
        const failure = CHECKS[assertion.type](assertion, scoped);
        if (failure) failed.push({ assert: assertion.type, ...failure });
      }
      if (failed.length === 0) result.pass += 1;
      else {
        result.fail += 1;
        for (const failure of failed) result.failures.push({ session: session.id, harness: session.harness, userIndex: unit.userIndex, ...failure });
      }
    }
    if (matchedSession) result.matchedSessions += 1;
  }
  if (result.matched > 0) {
    result.passRate = result.pass / result.matched;
    result.status = result.fail > 0 ? 'fail' : 'pass';
  }
  return result;
}

export function summarize(scenarios) {
  const count = (status) => scenarios.filter((item) => item.status === status).length;
  const units = scenarios.reduce((sum, item) => sum + (item.matched ?? 0), 0);
  const passed = scenarios.reduce((sum, item) => sum + (item.pass ?? 0), 0);
  return {
    scenarios: scenarios.length,
    pass: count('pass'),
    fail: count('fail'),
    noEvidence: count('no-evidence'),
    manual: count('manual'),
    invalid: count('invalid'),
    units,
    unitsPassed: passed,
    passRate: units > 0 ? passed / units : null,
  };
}

export function defaultRoots(env = process.env) {
  return {
    copilot: env.CAIRN_COPILOT_SESSIONS ?? join(homedir(), '.copilot', 'session-state'),
    kiro: env.CAIRN_KIRO_SESSIONS ?? join(homedir(), '.kiro', 'sessions'),
    vscode: join(env.APPDATA ?? join(homedir(), '.config'), 'Code', 'User', 'workspaceStorage'),
  };
}

// Harnesses without a transcript reader are reported, never left out. `notRead`
// gives the reason a supported harness was not read in this run.
export function harnessReport(roots, { notRead = {} } = {}) {
  const supported = (harness) => ({
    harness,
    status: 'supported',
    detected: Boolean(roots[harness]) && existsSync(roots[harness]),
    ...(notRead[harness] ? { read: false, reason: notRead[harness] } : {}),
  });
  return [
    supported('copilot'),
    supported('kiro'),
    { harness: 'vscode', status: 'unsupported', detected: existsSync(roots.vscode), reason: 'no VS Code chat transcript reader yet; VS Code sessions are not replayed' },
  ];
}

export const KIRO_NOT_READ = '--sessions points at one Copilot directory; add --kiro-sessions <dir> to read Kiro too';

// Reads Copilot and Kiro transcripts. An explicit Copilot directory (`sessionsDir`)
// means only that directory, unless a Kiro directory is given too; the skipped
// Kiro root is reported in `harnesses`, never dropped silently.
export function readTranscripts({ sessionsDir, kiroSessionsDir, since, roots = defaultRoots() }) {
  const copilotRoot = sessionsDir ?? roots.copilot;
  const kiroRoot = kiroSessionsDir ?? (sessionsDir ? null : roots.kiro);
  const copilot = readCopilotSessions({ root: copilotRoot, since });
  const kiro = kiroRoot ? readKiroSessions({ root: kiroRoot, since }) : null;
  return {
    sessions: [...copilot.sessions, ...(kiro?.sessions ?? [])],
    copilot: copilot.report,
    kiro: kiro?.report ?? null,
    harnesses: harnessReport({ ...roots, copilot: copilotRoot, kiro: kiroRoot ?? roots.kiro }, { notRead: kiro ? {} : { kiro: KIRO_NOT_READ } }),
  };
}

export function runReplay({ sessionsDir, kiroSessionsDir, scenariosDir, only, since, roots = defaultRoots() }) {
  let scenarios = loadScenarios(scenariosDir);
  if (only) {
    scenarios = scenarios.filter((scenario) => scenario.id === only);
    if (scenarios.length === 0) throw new Error(`Unknown scenario: ${only}`);
  }
  const transcripts = readTranscripts({ sessionsDir, kiroSessionsDir, since, roots });
  const results = scenarios.map((scenario) => evaluateScenario(scenario, transcripts.sessions, { since }));
  return {
    schema: SCHEMA,
    generated: new Date().toISOString(),
    since: since ? since.toISOString().slice(0, 10) : null,
    sessions: transcripts.copilot,
    kiroSessions: transcripts.kiro,
    harnesses: transcripts.harnesses,
    summary: summarize(results),
    scenarios: results,
  };
}

const rate = (scenario) => (scenario && scenario.matched > 0 ? scenario.pass / scenario.matched : null);

// Regression: a scenario whose pass rate drops, that goes from pass to fail,
// or that had evidence before and is now missing or invalid.
export function compareResults(before, after) {
  for (const [name, value] of [['old', before], ['new', after]]) {
    if (value?.schema !== SCHEMA || !Array.isArray(value.scenarios)) throw new Error(`The ${name} file is not a ${SCHEMA} result`);
  }
  const next = new Map(after.scenarios.map((scenario) => [scenario.id, scenario]));
  const previous = new Set(before.scenarios.map((scenario) => scenario.id));
  const changes = [];
  for (const old of before.scenarios) {
    const current = next.get(old.id);
    const entry = { id: old.id, old: { status: old.status, passRate: rate(old) }, new: current ? { status: current.status, passRate: rate(current) } : null };
    const evaluated = ['pass', 'fail'].includes(old.status);
    if (!current) changes.push({ ...entry, change: evaluated ? 'regression' : 'removed', reason: 'scenario missing from new results' });
    else if (evaluated && current.status === 'invalid') changes.push({ ...entry, change: 'regression', reason: 'scenario became invalid' });
    else if (old.status === 'pass' && current.status === 'fail') changes.push({ ...entry, change: 'regression', reason: 'pass to fail' });
    else if (rate(old) !== null && rate(current) !== null && rate(current) < rate(old) - 1e-9) changes.push({ ...entry, change: 'regression', reason: 'pass rate dropped' });
    else if (rate(old) !== null && rate(current) === null) changes.push({ ...entry, change: 'lost-evidence', reason: `now ${current.status}` });
    else if (rate(old) !== null && rate(current) > rate(old) + 1e-9) changes.push({ ...entry, change: 'improved', reason: 'pass rate rose' });
    else if (old.status === 'fail' && current.status === 'pass') changes.push({ ...entry, change: 'improved', reason: 'fail to pass' });
    else changes.push({ ...entry, change: 'unchanged' });
  }
  for (const scenario of after.scenarios) {
    if (!previous.has(scenario.id)) changes.push({ id: scenario.id, old: null, new: { status: scenario.status, passRate: rate(scenario) }, change: 'added' });
  }
  const regressions = changes.filter((item) => item.change === 'regression');
  return { ok: regressions.length === 0, regressions: regressions.length, changes };
}
