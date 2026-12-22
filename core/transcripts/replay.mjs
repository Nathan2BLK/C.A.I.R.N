import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { findSecretCategory } from '../brain/secrets.mjs';
import { RAW_ARGS, TOOL_PATHS, USER_TEXT, extensionOf, readCopilotSessions } from './copilot.mjs';
import { readClaudeSessions } from './claude-code.mjs';
import { readKiroSessions } from './kiro.mjs';
import { parseJson } from '../fs/json.mjs';

export const SCHEMA = 'cairn.eval-replay/1';
const EDIT_TOOLS = ['edit', 'create', 'apply_patch'];
const MATCH_KEYS = new Set(['origin', 'user_message', 'user_message_not', 'flags', 'agent', 'has_tool', 'has_tool_args', 'has_tool_failure']);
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
  max_calls_before_dispatch: { max: (value) => Number.isInteger(value) && value >= 0 },
  skill_loaded: { skill: isText },
  no_tool_after_user_match: {},
  tool_args_no_match: { tools: isList },
  tool_args_match: { tools: isList, pattern: isText },
  no_repeat_tool_args: { tools: isList },
  paths_match: { pattern: isText },
  user_asked: { pattern: isText },
  after_failure: { recover: isList },
};

const AFTER_FAILURE_KEYS = new Set(['type', 'scope', 'failed', 'failed_args', 'recover', 'ignore', 'max_retries']);
const FAILURE_MATCH_KEYS = new Set(['failed', 'failed_args', 'scope']);

// The failure definition shared by match.has_tool_failure and the after_failure
// assertion: `failed` (tool tokens) and/or `failed_args` ({tools, pattern, field?}).
function validateFailureSpec(spec, prefix) {
  const errors = [];
  if (spec.failed === undefined && spec.failed_args === undefined) errors.push(`${prefix}: needs failed or failed_args`);
  if (spec.failed !== undefined && !isList(spec.failed)) errors.push(`${prefix}: failed must be a non-empty list of names`);
  if (spec.failed_args !== undefined) {
    const rule = spec.failed_args;
    if (!isList(rule?.tools) || !isText(rule?.pattern)) errors.push(`${prefix}: failed_args needs tools and pattern`);
    else try { regex(rule.pattern); } catch { errors.push(`${prefix}: failed_args.pattern is not a valid regex`); }
    if (rule?.field !== undefined && !isText(rule.field)) errors.push(`${prefix}: failed_args.field must be a name`);
  }
  return errors;
}

function validateAfterFailure(assertion, prefix) {
  const errors = [];
  for (const key of Object.keys(assertion)) if (!AFTER_FAILURE_KEYS.has(key)) errors.push(`${prefix}: unknown field ${key}`);
  errors.push(...validateFailureSpec(assertion, prefix));
  if (assertion.ignore !== undefined && !isList(assertion.ignore)) errors.push(`${prefix}: ignore must be a non-empty list of names`);
  if (assertion.max_retries !== undefined && !(Number.isInteger(assertion.max_retries) && assertion.max_retries >= 0)) {
    errors.push(`${prefix}: max_retries must be an integer >= 0`);
  }
  const both = isList(assertion.ignore) && isList(assertion.recover) ? assertion.ignore.filter((token) => assertion.recover.includes(token)) : [];
  if (both.length > 0) errors.push(`${prefix}: ${both.join(', ')} cannot be both ignored and a recovery`);
  return errors;
}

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
    if (match.has_tool_failure !== undefined) {
      const rule = match.has_tool_failure;
      if (Array.isArray(rule)) {
        if (!isList(rule)) errors.push('match.has_tool_failure must be a non-empty list of names or an object');
      } else if (rule && typeof rule === 'object') {
        for (const key of Object.keys(rule)) if (!FAILURE_MATCH_KEYS.has(key)) errors.push(`match.has_tool_failure: unknown field ${key}`);
        errors.push(...validateFailureSpec(rule, 'match.has_tool_failure'));
        if (rule.scope !== undefined && !['all', 'main'].includes(rule.scope)) errors.push('match.has_tool_failure: scope must be all or main');
      } else errors.push('match.has_tool_failure must be a non-empty list of names or an object');
    }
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
    if (assertion.type === 'after_failure') errors.push(...validateAfterFailure(assertion, `assert[${index}] after_failure`));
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
      scenario = parseJson(readFileSync(file, 'utf8'));
    } catch (error) {
      return { id: basename(name, '.json'), errors: [`invalid JSON: ${error.message}`] };
    }
    const errors = validateScenario(scenario, file);
    return errors.length > 0 ? { ...scenario, id: scenario?.id ?? basename(name, '.json'), errors } : scenario;
  });
}

// Tool tokens: a tool name ("edit"; "brain_get" also matches the MCP-prefixed
// "cairn-brain_get"), "task:<agent>" for a dispatch (also matches variants such
// as "<agent>-isolated"), "skill:<name>" for a skill load, or "mcp:<server>" for
// any tool of that MCP server ("<server>-<tool>"; "mcp:*" for any MCP tool).
// Built-in tool names never contain "-", MCP tool names always do.
export function matchesToken(tool, token) {
  const colon = token.indexOf(':');
  if (colon > 0) {
    const kind = token.slice(0, colon);
    const value = token.slice(colon + 1);
    if (kind === 'task') return tool.name === 'task' && (tool.args.agent === value || String(tool.args.agent).startsWith(`${value}-`));
    if (kind === 'skill') return tool.name === 'skill' && tool.args.skill === value;
    if (kind === 'mcp') return value === '*' ? /^[^-]+-./.test(tool.name) : tool.name.startsWith(`${value}-`);
  }
  return tool.name === token || tool.name.endsWith(`-${token}`);
}

const matchesAny = (tool, tokens) => tokens.some((token) => matchesToken(tool, token));

// A call the failure definition checks, whatever its outcome: a `failed` token,
// or a `failed_args` tool whose arguments match.
function checkedCall(spec) {
  const rule = spec.failed_args;
  const pattern = rule ? regex(rule.pattern) : null;
  return (tool) => (spec.failed !== undefined && matchesAny(tool, spec.failed))
    || (rule !== undefined && matchesAny(tool, rule.tools) && pattern.test(argsText(tool, rule.field)));
}

// match.has_tool_failure: a token list (any failed call of these tools) or the
// after_failure failure definition {failed?, failed_args?, scope?}.
function failureSpec(rule) {
  return Array.isArray(rule) ? { failed: rule } : rule;
}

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
  // The coordinator's dispatch gate: the calls it makes itself before its first hand-off (all of them when
  // it hands nothing off), `allow` tools not counted, stay within `max`.
  max_calls_before_dispatch(assertion, unit) {
    const first = unit.tools.findIndex((tool) => tool.name === 'task');
    const own = (first < 0 ? unit.tools : unit.tools.slice(0, first)).filter((tool) => !tool.sub && !matchesAny(tool, assertion.allow ?? []));
    if (own.length <= assertion.max) return null;
    return { detail: `${own.length} call(s) ${first < 0 ? 'and no dispatch' : 'before the first dispatch'}, max ${assertion.max}`, tools: names(own).slice(0, 8) };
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
  // After a failed call that matches `failed` (or `failed_args`), the next call must
  // match `recover`. Calls in `ignore` are skipped; up to `max_retries` retries are
  // allowed: a call to the same tool that the failure definition also checks, with
  // the same or corrected arguments. A retry that succeeds clears the failure.
  // No call after it passes (the agent stopped or reported). Once a recover call
  // follows a failure, later failures in the unit pass.
  after_failure(assertion, unit) {
    const { tools } = unit;
    const ignore = assertion.ignore ?? [];
    const maxRetries = assertion.max_retries ?? 0;
    const checked = checkedCall(assertion);
    const qualifies = (tool) => tool.ok === false && checked(tool);
    const retryOf = (candidate, failed) => candidate.name === failed.name && checked(candidate);
    const misses = [];
    let failedBefore = false;
    let recovered = false;
    for (let index = 0; index < tools.length; index += 1) {
      const tool = tools[index];
      if (failedBefore && matchesAny(tool, assertion.recover)) recovered = true;
      if (recovered || !qualifies(tool)) continue;
      failedBefore = true;
      let next = index + 1;
      let retries = 0;
      let cleared = false;
      while (next < tools.length) {
        const candidate = tools[next];
        if (matchesAny(candidate, assertion.recover)) break;
        if (matchesAny(candidate, ignore)) next += 1;
        else if (retries < maxRetries && retryOf(candidate, tool)) {
          retries += 1;
          if (candidate.ok === true) {
            cleared = true;
            break;
          }
          next += 1;
        } else break;
      }
      if (!cleared && next < tools.length && !matchesAny(tools[next], assertion.recover)) misses.push([tool, tools[next]]);
      // Retries and ignored calls were consumed by this failure; resume at the call that decided it.
      index = Math.max(index, next - 1);
    }
    if (misses.length === 0) return null;
    const [failed, then] = misses[0];
    return {
      detail: `${misses.length} failure(s) not followed by a recover call; first: ${names([failed])[0]} failed${failed.failure ? ` (${failed.failure})` : ''}, then ${names([then])[0]}`,
      tools: names(misses.flat()).slice(0, 8),
    };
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
  if (match.has_tool_failure) {
    const spec = failureSpec(match.has_tool_failure);
    const checked = checkedCall(spec);
    const tools = spec.scope === 'main' ? unit.tools.filter((tool) => !tool.sub) : unit.tools;
    if (!tools.some((tool) => tool.ok === false && checked(tool))) return false;
  }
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
    // How far to trust the rate: agent runs vary a lot from one run to the next (2 to 6 points of pass rate
    // across identical runs, arXiv 2602.07150), so a rate comes with its 95 % interval, mixed results are
    // called flaky, and a scenario that never passes is suspect before the agent is (Anthropic, Demystifying
    // evals for AI agents, 2026: 0 % over many trials usually means a broken task or grader).
    result.interval = wilsonInterval(result.pass, result.matched);
    result.consistency = result.fail === 0 ? 'stable' : result.pass === 0 ? 'always-fails' : 'flaky';
    if (result.matched < MIN_UNITS) result.evidence = 'thin';
  }
  return result;
}

// Below this many recorded units a scenario's rate is shown, but called thin evidence.
export const MIN_UNITS = 3;

/** 95 % Wilson score interval of a pass rate (stays inside 0..1 and behaves at 0 or n passes). */
export function wilsonInterval(pass, total, z = 1.96) {
  if (!total) return null;
  const p = pass / total;
  const denominator = 1 + (z * z) / total;
  const centre = (p + (z * z) / (2 * total)) / denominator;
  const half = (z * Math.sqrt((p * (1 - p)) / total + (z * z) / (4 * total * total))) / denominator;
  return [Number(Math.max(0, centre - half).toFixed(4)), Number(Math.min(1, centre + half).toFixed(4))];
}

// A drop is significant when the two 95 % intervals do not overlap.
export function significantDrop(old, current) {
  const before = wilsonInterval(old.pass ?? 0, old.matched ?? 0);
  const after = wilsonInterval(current.pass ?? 0, current.matched ?? 0);
  return Boolean(before && after && after[1] < before[0]);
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
    flaky: scenarios.filter((item) => item.consistency === 'flaky').map((item) => item.id),
    alwaysFails: scenarios.filter((item) => item.consistency === 'always-fails').map((item) => item.id),
    thinEvidence: scenarios.filter((item) => item.evidence === 'thin').map((item) => item.id),
  };
}

export function defaultRoots(env = process.env) {
  return {
    copilot: env.CAIRN_COPILOT_SESSIONS ?? join(homedir(), '.copilot', 'session-state'),
    kiro: env.CAIRN_KIRO_SESSIONS ?? join(homedir(), '.kiro', 'sessions'),
    // Claude Code transcripts (replay and usage ledger).
    claudeCode: env.CAIRN_CLAUDE_PROJECTS ?? join(homedir(), '.claude', 'projects'),
    vscode: join(env.APPDATA ?? join(homedir(), '.config'), 'Code', 'User', 'workspaceStorage'),
    // Kiro's own usage and quota state (read for the hub's quota block only).
    kiroState: join(env.APPDATA ?? join(homedir(), '.config'), 'Kiro', 'User', 'globalStorage', 'state.vscdb'),
  };
}

// Harnesses without a transcript reader are reported, never left out. `notRead` gives the
// reason a supported harness was not read in this run; `roots` keys: copilot, kiro, claudeCode, vscode.
export function harnessReport(roots, { notRead = {} } = {}) {
  const supported = (harness, root) => ({
    harness,
    status: 'supported',
    detected: Boolean(root) && existsSync(root),
    ...(notRead[harness] ? { read: false, reason: notRead[harness] } : {}),
  });
  return [
    supported('copilot', roots.copilot),
    supported('kiro', roots.kiro),
    supported('claude-code', roots.claudeCode),
    { harness: 'vscode', status: 'unsupported', detected: Boolean(roots.vscode) && existsSync(roots.vscode), reason: 'no VS Code chat transcript reader yet; VS Code sessions are not replayed' },
  ];
}

export const KIRO_NOT_READ = '--sessions points at one Copilot directory; add --kiro-sessions <dir> to read Kiro too';
export const CLAUDE_NOT_READ = '--sessions points at one Copilot directory; add --claude-sessions <dir> to read Claude Code too';

// The transcript roots a run reads. An explicit Copilot directory (`sessionsDir`) means only that
// directory, unless a Kiro or Claude Code directory is given too; `kiro` / `claude` are then null
// and the skipped default root is reported in `harnesses`, never dropped silently.
export function transcriptRoots({ sessionsDir, kiroSessionsDir, claudeSessionsDir, roots = defaultRoots() }) {
  return {
    copilot: sessionsDir ?? roots.copilot,
    kiro: kiroSessionsDir ?? (sessionsDir ? null : roots.kiro),
    claude: claudeSessionsDir ?? (sessionsDir ? null : roots.claudeCode ?? null),
  };
}

// Reads Copilot, Kiro and Claude Code transcripts into one session list.
export function readTranscripts({ sessionsDir, kiroSessionsDir, claudeSessionsDir, since, roots = defaultRoots() }) {
  const { copilot: copilotRoot, kiro: kiroRoot, claude: claudeRoot } = transcriptRoots({ sessionsDir, kiroSessionsDir, claudeSessionsDir, roots });
  const copilot = readCopilotSessions({ root: copilotRoot, since });
  const kiro = kiroRoot ? readKiroSessions({ root: kiroRoot, since }) : null;
  const claude = claudeRoot ? readClaudeSessions({ root: claudeRoot, since }) : null;
  const notRead = {
    ...(kiro ? {} : { kiro: KIRO_NOT_READ }),
    ...(claude ? {} : { 'claude-code': roots.claudeCode || sessionsDir ? CLAUDE_NOT_READ : 'no Claude Code projects root configured' }),
  };
  return {
    sessions: [...copilot.sessions, ...(kiro?.sessions ?? []), ...(claude?.sessions ?? [])],
    copilot: copilot.report,
    kiro: kiro?.report ?? null,
    claude: claude?.report ?? null,
    // Harnesses whose transcripts were read in this run.
    read: ['copilot', ...(kiro ? ['kiro'] : []), ...(claude ? ['claude-code'] : [])],
    harnesses: harnessReport({ ...roots, copilot: copilotRoot, kiro: kiroRoot ?? roots.kiro, claudeCode: claudeRoot ?? roots.claudeCode }, { notRead }),
  };
}

export function runReplay({ sessionsDir, kiroSessionsDir, claudeSessionsDir, scenariosDir, only, since, roots = defaultRoots() }) {
  let scenarios = loadScenarios(scenariosDir);
  if (only) {
    scenarios = scenarios.filter((scenario) => scenario.id === only);
    if (scenarios.length === 0) throw new Error(`Unknown scenario: ${only}`);
  }
  const transcripts = readTranscripts({ sessionsDir, kiroSessionsDir, claudeSessionsDir, since, roots });
  const results = scenarios.map((scenario) => evaluateScenario(scenario, transcripts.sessions, { since }));
  return {
    schema: SCHEMA,
    generated: new Date().toISOString(),
    since: since ? since.toISOString().slice(0, 10) : null,
    sessions: transcripts.copilot,
    kiroSessions: transcripts.kiro,
    claudeSessions: transcripts.claude,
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
    else if (rate(old) !== null && rate(current) !== null && rate(current) < rate(old) - 1e-9) {
      const significant = significantDrop(old, current);
      changes.push({ ...entry, change: 'regression', reason: significant ? 'pass rate dropped' : 'pass rate dropped (within noise: the 95 % intervals overlap)', significant });
    }
    else if (rate(old) !== null && rate(current) === null) changes.push({ ...entry, change: 'lost-evidence', reason: `now ${current.status}` });
    else if (rate(old) !== null && rate(current) > rate(old) + 1e-9) changes.push({ ...entry, change: 'improved', reason: 'pass rate rose' });
    else if (old.status === 'fail' && current.status === 'pass') changes.push({ ...entry, change: 'improved', reason: 'fail to pass' });
    else changes.push({ ...entry, change: 'unchanged' });
  }
  for (const scenario of after.scenarios) {
    if (!previous.has(scenario.id)) changes.push({ id: scenario.id, old: null, new: { status: scenario.status, passRate: rate(scenario) }, change: 'added' });
  }
  const regressions = changes.filter((item) => item.change === 'regression');
  // A drop inside overlapping intervals still counts as a regression (the gate stays strict); this count
  // says how many of them more recorded sessions could still turn out to be noise.
  const withinNoise = regressions.filter((item) => item.significant === false).length;
  return { ok: regressions.length === 0, regressions: regressions.length, withinNoise, changes };
}
