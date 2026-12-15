// Cairn usage probe: STRUCTURE ONLY. Reads Copilot and Claude Code session logs and Cairn's own
// hub files, prints event types, field names and agent/mode names. Never prints message text,
// prompts, tool arguments or file paths inside logs.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
const H = homedir();
const AGENTISH = /agent|mode|persona|chatmode|custom|subagent|role/i;
const out = { generated: new Date().toISOString(), copilot: {}, claude: {}, cairn: {} };
const short = (v) => (typeof v === 'string' ? v.slice(0, 80) : typeof v);
const bump = (m, k, n = 1) => { m[k] = (m[k] || 0) + n; };
function keysDeep(obj, prefix = '', acc = new Set(), depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 3) return acc;
  for (const [k, v] of Object.entries(obj)) {
    if (Array.isArray(obj)) { keysDeep(v, prefix + '[]', acc, depth + 1); break; }
    acc.add(prefix + k);
    if (v && typeof v === 'object') keysDeep(v, prefix + k + '.', acc, depth + 1);
  }
  return acc;
}
function agentValues(obj, prefix = '', acc = {}, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 4) return acc;
  for (const [k, v] of Object.entries(obj)) {
    const p = Array.isArray(obj) ? prefix + '[]' : prefix + k;
    if (/^(content|text|prompt|arguments|input|result|message|transformedContent|detailedContent)$/i.test(k) && typeof v === 'string') continue;
    if (AGENTISH.test(k) && (typeof v === 'string' || typeof v === 'boolean' || v === null)) { acc[p] ??= {}; bump(acc[p], short(String(v))); }
    if (v && typeof v === 'object') agentValues(v, p + '.', acc, depth + 1);
  }
  return acc;
}
const ls = (d) => { try { return readdirSync(d, { withFileTypes: true }); } catch { return []; } };
// ---- Copilot
const cRoot = process.env.CAIRN_COPILOT_SESSIONS || join(H, '.copilot', 'session-state');
out.copilot.root = existsSync(cRoot);
if (out.copilot.root) {
  const dirs = ls(cRoot).filter((e) => e.isDirectory()).map((e) => join(cRoot, e.name))
    .map((d) => ({ d, t: existsSync(join(d, 'events.jsonl')) ? statSync(join(d, 'events.jsonl')).mtimeMs : 0 }))
    .filter((x) => x.t).sort((a, b) => b.t - a.t).slice(0, 60);
  const types = {}; const keysByType = {}; const agentVals = {}; const ws = {}; const wsAgent = {}; const perSession = [];
  for (const { d } of dirs) {
    const lines = readFileSync(join(d, 'events.jsonl'), 'utf8').split(/\r?\n/);
    const seen = {}; let selected = 0; let tasks = 0;
    for (const line of lines) {
      if (!line.trim()) continue; let e; try { e = JSON.parse(line); } catch { continue; }
      bump(types, e.type); bump(seen, e.type);
      if (e.type === 'subagent.selected') selected++;
      if (e.type === 'tool.execution_start' && e.data?.toolName === 'task') tasks++;
      const ks = (keysByType[e.type] ??= new Set()); for (const k of keysDeep(e)) ks.add(k);
      const av = agentValues({ ...e, data: e.data && { ...e.data } });
      for (const [p, vals] of Object.entries(av)) { const t = (agentVals[`${e.type} ${p}`] ??= {}); for (const [v, n] of Object.entries(vals)) bump(t, v, n); }
    }
    let client = null;
    const y = join(d, 'workspace.yaml');
    if (existsSync(y)) for (const l of readFileSync(y, 'utf8').split(/\r?\n/)) {
      const m = /^([\w.-]+):\s*(.*)$/.exec(l); if (!m) continue; bump(ws, m[1]);
      if (/client_name/.test(m[1])) client = m[2].replace(/['"]/g, '');
      if (AGENTISH.test(m[1])) { (wsAgent[m[1]] ??= {}); bump(wsAgent[m[1]], short(m[2])); }
    }
    const other = ls(d).map((e) => e.name + (e.isDirectory() ? '/' : '')).filter((n) => n !== 'events.jsonl' && n !== 'workspace.yaml');
    perSession.push({ client, events: lines.length, selected, tasks, userMessages: seen['user.message'] || 0, files: other.slice(0, 12) });
  }
  out.copilot = { root: true, sessionsScanned: dirs.length, types, keysByType: Object.fromEntries(Object.entries(keysByType).map(([k, v]) => [k, [...v].sort()])), agentValues: agentVals, workspaceKeys: ws, workspaceAgentValues: wsAgent, perSession };
  const agentsDir = join(H, '.copilot', 'agents'); out.copilot.userAgents = ls(agentsDir).map((e) => e.name);
}
// ---- Claude Code
const pRoot = process.env.CAIRN_CLAUDE_PROJECTS || join(H, '.claude', 'projects');
out.claude.root = existsSync(pRoot);
if (out.claude.root) {
  const files = [];
  for (const p of ls(pRoot).filter((e) => e.isDirectory())) for (const f of ls(join(pRoot, p.name))) {
    const full = join(pRoot, p.name, f.name);
    if (f.isFile() && f.name.endsWith('.jsonl')) files.push({ full, t: statSync(full).mtimeMs, sub: false });
    else if (f.isDirectory()) for (const s of ls(join(full, 'subagents'))) if (s.name.endsWith('.jsonl')) files.push({ full: join(full, 'subagents', s.name), t: 0, sub: true });
  }
  const tops = files.filter((f) => !f.sub).sort((a, b) => b.t - a.t);
  out.claude.files = { sessions: tops.length, subagentFiles: files.filter((f) => f.sub).length,
    byDay: tops.reduce((m, f) => (bump(m, new Date(f.t).toISOString().slice(0, 10)), m), {}) };
  const types = {}; const keysByType = {}; const agentVals = {}; const perSession = [];
  for (const f of tops.slice(0, 60)) {
    let assistant = 0; let agentLines = 0;
    for (const line of readFileSync(f.full, 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue; let e; try { e = JSON.parse(line); } catch { continue; }
      bump(types, e.type);
      if (e.type === 'assistant') assistant++;
      const ks = (keysByType[e.type] ??= new Set()); for (const k of keysDeep({ ...e, message: e.message && { role: e.message.role, model: e.message.model, usage: e.message.usage } })) ks.add(k);
      const av = agentValues({ ...e, message: undefined, toolUseResult: e.toolUseResult && { agentId: e.toolUseResult.agentId, agentType: e.toolUseResult.agentType } });
      for (const [p, vals] of Object.entries(av)) { agentLines++; const t = (agentVals[`${e.type} ${p}`] ??= {}); for (const [v, n] of Object.entries(vals)) bump(t, v, n); }
      if (e.type === 'assistant') for (const b of e.message?.content ?? []) if (b?.type === 'tool_use' && (b.name === 'Task' || b.name === 'Agent')) { const t = (agentVals[`tool_use ${b.name}.subagent_type`] ??= {}); bump(t, short(String(b.input?.subagent_type))); }
    }
    perSession.push({ day: new Date(f.t).toISOString().slice(0, 10), assistant, agentLines });
  }
  const metas = {}; for (const f of files.filter((x) => x.sub).slice(0, 200)) { try { const m = JSON.parse(readFileSync(f.full.replace(/\.jsonl$/, '.meta.json'), 'utf8')); bump(metas, short(String(m.agentType))); } catch { bump(metas, '(no meta)'); } }
  out.claude = { ...out.claude, types, keysByType: Object.fromEntries(Object.entries(keysByType).map(([k, v]) => [k, [...v].sort()])), agentValues: agentVals, subagentMetaTypes: metas, perSession };
  try { const s = JSON.parse(readFileSync(join(H, '.claude', 'settings.json'), 'utf8')); out.claude.settingsAgent = s.agent ?? null; out.claude.settingsKeys = Object.keys(s); } catch { out.claude.settingsAgent = 'unreadable'; }
  out.claude.userAgents = ls(join(H, '.claude', 'agents')).map((e) => e.name);
}
// ---- Cairn's own files
const cairn = process.env.CAIRN_HOME || join(H, '.cairn');
try {
  const s = JSON.parse(readFileSync(join(cairn, 'hub', 'sessions.json'), 'utf8'));
  const by = {}; for (const v of Object.values(s.sessions || {})) bump(by, `${v.harness} agent=${v.agent ?? 'null'}`);
  out.cairn.sessionsSummary = { generated: s.generated, byHarnessAgent: by };
} catch (e) { out.cairn.sessionsSummary = String(e.code || e.message); }
try {
  const dir = join(cairn, 'evals', 'results');
  const name = readdirSync(dir).filter((n) => n.startsWith('baseline-')).sort().at(-1);
  const b = JSON.parse(readFileSync(join(dir, name), 'utf8'));
  const side = (w) => ({ sessions: w.sessions, credits: w.credits, gaps: Object.fromEntries(Object.entries(w.gaps).map(([k, v]) => [k, v.length + ' e.g. ' + v.slice(0, 3).join(',').replace(/:[\w-]{9,}/g, ':…')])) });
  out.cairn.baseline = { file: name, windows: b.windows, g1: b.gates?.g1 && { verdict: b.gates.g1.verdict, reason: b.gates.g1.reason, units: b.gates.g1.units, coverage: b.gates.g1.coverage && { before: { ...b.gates.g1.coverage.before, zeroUsage: undefined }, after: { ...b.gates.g1.coverage.after, zeroUsage: undefined } } }, g2: b.gates?.g2 && { verdict: b.gates.g2.verdict, reason: b.gates.g2.reason, beforePassRate: b.gates.g2.beforePassRate, afterPassRate: b.gates.g2.afterPassRate }, before: side(b.before), after: side(b.after), harnesses: b.skipped?.harnesses };
} catch (e) { out.cairn.baseline = String(e.code || e.message); }
try {
  const lines = readFileSync(join(cairn, 'usage', 'ledger.jsonl'), 'utf8').split(/\n/).filter(Boolean);
  const by = {}; for (const l of lines) { try { const r = JSON.parse(l); bump(by, `${r.tool} ${r.unit} agent=${r.agent ? 'yes' : 'no'}`); } catch {} }
  out.cairn.ledger = by;
} catch (e) { out.cairn.ledger = String(e.code || e.message); }
console.log(JSON.stringify(out, null, 1));
