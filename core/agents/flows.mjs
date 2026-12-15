import { findSecretCategory } from '../brain/secrets.mjs';

// Mode flows: an optional, tool-neutral sequence of roles a coordinator mode can carry in pack data
// (`cairn.modes/1`, key `flow`). The coordinator keeps routing by its contract on every tool; a tool
// with a native multi-agent runner renders the flow into it (today Kiro workflows, ~/.kiro/workflows).
//
//   "flow": {
//     "description": "Plan, then implement and validate until qa says ready.",
//     "steps": [
//       { "role": "planner", "prompt": "Plan this task: {{task}}" },
//       { "repeat": { "max": 2, "until": "VERDICT: READY", "steps": [
//         { "role": "developer", "prompt": "Implement the next slice of {{planner.output}}." },
//         { "role": "qa", "prompt": "Validate {{previous.output}}. End with VERDICT: READY or VERDICT: NOT READY." }
//       ] } }
//     ]
//   }
//
// Templates: {{task}} (the request), {{previous.output}} (the step just before, never the first of a
// list) and {{<id>.output}} for an earlier step, whose id is its role (`qa`, then `qa-2`...).
// This module is pure: validation, step ids and the Kiro recipe. A flow that fails validation is not
// rendered and is reported (`cairn check`: kiro-workflow); the mode itself still routes.

export const FLOW_LIMITS = Object.freeze({ steps: 12, depth: 3, prompt: 2000, until: 80, description: 300, repeat: 5 });
export const FLOW_ON_MAX = Object.freeze(['pause', 'abort', 'continue']);
const TEMPLATE = /\{\{\s*([^{}]*?)\s*\}\}/g;
const ROLE = /^[a-z][a-z0-9-]{0,63}$/;
const MARKER = 'cairn:managed-file';
const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);

function textProblems(label, text, maximum) {
  if (typeof text !== 'string' || !text.trim()) return [`${label} must be a non-empty string`];
  const problems = [];
  if (text.length > maximum) problems.push(`${label} is over ${maximum} characters`);
  if (text.includes(MARKER)) problems.push(`${label} carries the Cairn marker`);
  const secret = findSecretCategory(text);
  if (secret) problems.push(`${label} looks like it holds a ${secret}`);
  return problems;
}

/**
 * Assigns ids and checks a flow. `roles`: the role names that can run a step (null skips that check).
 * @returns {{nodes: object[], problems: string[]}} nodes carry `id`; problems are plain messages.
 */
export function readFlow(flow, { roles = null } = {}) {
  const problems = [];
  if (!isObject(flow)) return { nodes: [], problems: ['flow must be an object with steps'] };
  for (const key of Object.keys(flow)) if (!['description', 'steps'].includes(key)) problems.push(`flow: unknown key "${key}"`);
  if (flow.description !== undefined) problems.push(...textProblems('flow description', flow.description, FLOW_LIMITS.description));
  const seen = new Map();
  const done = new Set();
  let count = 0;
  const nextId = (base) => {
    const index = (seen.get(base) ?? 0) + 1;
    seen.set(base, index);
    return index === 1 ? base : `${base}-${index}`;
  };
  const visit = (steps, depth, path) => {
    if (!Array.isArray(steps) || steps.length === 0) { problems.push(`${path}: steps must be a non-empty list`); return []; }
    if (depth > FLOW_LIMITS.depth) { problems.push(`${path}: nested deeper than ${FLOW_LIMITS.depth}`); return []; }
    return steps.map((node, index) => {
      const at = `${path}[${index}]`;
      if (!isObject(node)) { problems.push(`${at}: a step must be an object`); return null; }
      if (node.repeat !== undefined) {
        if (Object.keys(node).length !== 1) problems.push(`${at}: a repeat step holds only "repeat"`);
        const { max, until, onMax = 'pause', steps: inner, ...rest } = isObject(node.repeat) ? node.repeat : {};
        if (!isObject(node.repeat)) { problems.push(`${at}: repeat must be an object`); return null; }
        for (const key of Object.keys(rest)) problems.push(`${at}: repeat: unknown key "${key}"`);
        if (!Number.isInteger(max) || max < 1 || max > FLOW_LIMITS.repeat) problems.push(`${at}: repeat max must be a whole number from 1 to ${FLOW_LIMITS.repeat}`);
        problems.push(...textProblems(`${at}: repeat until`, until, FLOW_LIMITS.until));
        if (!FLOW_ON_MAX.includes(onMax)) problems.push(`${at}: repeat onMax must be one of ${FLOW_ON_MAX.join(', ')}`);
        const id = nextId('repeat');
        const children = visit(inner, depth + 1, `${at}.repeat.steps`);
        const last = children.filter(Boolean).at(-1);
        if (children.length && last?.kind !== 'step') problems.push(`${at}: a repeat must end with a role step (its output decides the loop)`);
        return { kind: 'repeat', id, max, until, onMax, steps: children, last: last?.kind === 'step' ? last.id : null };
      }
      for (const key of Object.keys(node)) if (!['role', 'prompt'].includes(key)) problems.push(`${at}: unknown key "${key}"`);
      count += 1;
      if (typeof node.role !== 'string' || !ROLE.test(node.role)) { problems.push(`${at}: role must be a role name`); return null; }
      if (roles && !roles.includes(node.role)) problems.push(`${at}: role "${node.role}" is not an enabled role`);
      problems.push(...textProblems(`${at}: prompt`, node.prompt, FLOW_LIMITS.prompt));
      const id = nextId(node.role);
      for (const [, name] of String(node.prompt ?? '').matchAll(TEMPLATE)) {
        if (name === 'task') continue;
        if (name === 'previous.output') {
          if (index === 0) problems.push(`${at}: {{previous.output}} cannot be used in the first step of a list`);
          continue;
        }
        const reference = /^([a-z][a-z0-9-]*)\.output$/.exec(name);
        if (!reference) problems.push(`${at}: unknown template {{${name}}} (use {{task}}, {{previous.output}} or {{<step>.output}})`);
        else if (!done.has(reference[1])) problems.push(`${at}: {{${name}}} names no earlier step`);
      }
      done.add(id);
      return { kind: 'step', id, role: node.role, prompt: node.prompt };
    });
  };
  const nodes = visit(flow.steps, 1, 'flow.steps');
  if (count > FLOW_LIMITS.steps) problems.push(`flow has ${count} role steps; at most ${FLOW_LIMITS.steps}`);
  if (count === 0 && problems.length === 0) problems.push('flow has no role step');
  return { nodes: problems.length ? [] : nodes, problems };
}

/** `IMPLEMENT` -> `implement`, `QUICK_FIX` -> `quick-fix`. */
export const flowSlug = (mode) => mode.toLowerCase().replaceAll('_', '-');

/**
 * The Kiro workflow recipe of one mode flow (kiro.dev/docs/workflows/authoring): a `*.workflow.json`
 * with one `task` input; each role step runs the role's own Kiro agent (`agentName(role)`) in its own
 * session; a repeat stops when its last step's output contains `until`, or pauses at `max`.
 */
export function kiroWorkflow(mode, nodes, { agentName, description }) {
  const render = (node) => (node.kind === 'repeat'
    ? {
      type: 'repeat',
      id: node.id,
      maxIterations: node.max,
      onMaxIterations: node.onMax,
      stopWhen: `{{${node.last}.output}} contains ${node.until}`,
      steps: node.steps.map(render),
    }
    : { type: 'step', id: node.id, agent: agentName(node.role), prompt: node.prompt });
  return {
    name: `cairn-${flowSlug(mode)}`,
    description,
    inputs: { task: 'prompt' },
    steps: nodes.map(render),
  };
}
