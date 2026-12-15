// Diagrams for presentations (`cairn team graph`, `cairn brain map`): one small graph model rendered
// as Mermaid or Graphviz DOT. Pure functions; nothing here reads files.
//
// Graph: {title, direction: 'LR'|'TB', groups: [{id, label}], nodes: [{id, label, lines?, group?, shape?}],
//         edges: [{from, to, label?, weight?, style?: 'dashed', undirected?: boolean}]}
// `shape` is 'box' (default), 'hub' (a topic or group hub), 'coordinator' or 'note'.

const SAFE_ID = /^[A-Za-z][A-Za-z0-9_]*$/;
// Words Mermaid's flowchart grammar reads as keywords; an id is always prefixed, so none can be one.
const ID_PREFIX = { node: 'n_', group: 'g_' };

/**
 * Stable, unique Mermaid/DOT-safe ids for arbitrary keys: letters, digits and `_`, prefixed, with a
 * numeric suffix when two keys fold to the same id.
 */
export function idMaker(kind = 'node') {
  const taken = new Map();
  const used = new Set();
  return (key) => {
    if (taken.has(key)) return taken.get(key);
    const base = `${ID_PREFIX[kind] ?? 'n_'}${String(key).normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48) || 'x'}`;
    let id = base;
    for (let index = 2; used.has(id); index += 1) id = `${base}_${index}`;
    used.add(id);
    taken.set(key, id);
    return id;
  };
}

/**
 * Text inside a quoted Mermaid label: entity codes for the characters the grammar or the HTML
 * renderer would read (`"`, `<`, `>`, `&`, `|`, brackets, backticks), `#` first since codes use it.
 * Line breaks become `<br/>`; control characters are dropped.
 */
export function mermaidText(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, ' ')
    .replace(/#/g, '#35;')
    .replace(/"/g, '#quot;')
    .replace(/&/g, '#amp;')
    .replace(/</g, '#lt;')
    .replace(/>/g, '#gt;')
    .replace(/\|/g, '#124;')
    .replace(/\[/g, '#91;')
    .replace(/\]/g, '#93;')
    .replace(/\{/g, '#123;')
    .replace(/\}/g, '#125;')
    .replace(/`/g, '#96;')
    .split('\n').map((line) => line.trim()).filter(Boolean).join('<br/>');
}

const SHAPES = {
  box: (text) => `["${text}"]`,
  hub: (text) => `(["${text}"])`,
  coordinator: (text) => `{{"${text}"}}`,
  note: (text) => `[/"${text}"/]`,
};

const labelOf = ({ label, lines = [] }) => [label, ...lines].filter((line) => line !== undefined && line !== null && line !== '').join('\n');

function assertIds(graph) {
  for (const item of [...graph.nodes, ...(graph.groups ?? [])]) {
    if (!SAFE_ID.test(item.id)) throw new Error(`Diagram id is not safe: ${JSON.stringify(item.id)}`);
  }
}

/** The graph as a Mermaid flowchart (Markdown fences are the caller's choice). */
export function toMermaid(graph) {
  assertIds(graph);
  const out = [];
  if (graph.title) out.push('---', `title: "${mermaidText(graph.title).replace(/<br\/>/g, ' ')}"`, '---');
  out.push(`flowchart ${graph.direction === 'TB' ? 'TB' : 'LR'}`);
  const node = (item, indent) => `${indent}${item.id}${(SHAPES[item.shape] ?? SHAPES.box)(mermaidText(labelOf(item)))}`;
  for (const group of graph.groups ?? []) {
    const members = graph.nodes.filter((item) => item.group === group.id);
    if (members.length === 0) continue;
    out.push(`  subgraph ${group.id}["${mermaidText(group.label)}"]`);
    for (const item of members) out.push(node(item, '    '));
    out.push('  end');
  }
  const groupIds = new Set((graph.groups ?? []).map(({ id }) => id));
  for (const item of graph.nodes.filter((entry) => !groupIds.has(entry.group))) out.push(node(item, '  '));
  for (const edge of graph.edges) {
    const thick = edge.weight >= 3;
    const arrow = edge.style === 'dashed' ? '-.->' : edge.undirected ? (thick ? '===' : '---') : thick ? '==>' : '-->';
    const label = edge.label ? `|"${mermaidText(edge.label)}"|` : '';
    out.push(`  ${edge.from} ${arrow}${label} ${edge.to}`);
  }
  return `${out.join('\n')}\n`;
}

/** A DOT string literal: backslashes and quotes escaped, line breaks as `\n`. */
export function dotText(value) {
  return `"${String(value ?? '').replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, ' ').replace(/\\/g, '\\\\').replace(/"/g, '\\"').split('\n').join('\\n')}"`;
}

const DOT_SHAPES = { box: 'box', hub: 'ellipse', coordinator: 'hexagon', note: 'note' };

/** The graph as a Graphviz digraph. */
export function toDot(graph) {
  assertIds(graph);
  const out = [`digraph cairn {`, `  rankdir=${graph.direction === 'TB' ? 'TB' : 'LR'};`, '  node [fontname="Helvetica", shape=box, style=rounded];'];
  if (graph.title) out.push(`  label=${dotText(graph.title)};`, '  labelloc=t;');
  const node = (item, indent) => `${indent}${item.id} [label=${dotText(labelOf(item))}, shape=${DOT_SHAPES[item.shape] ?? 'box'}];`;
  for (const group of graph.groups ?? []) {
    const members = graph.nodes.filter((item) => item.group === group.id);
    if (members.length === 0) continue;
    out.push(`  subgraph cluster_${group.id} {`, `    label=${dotText(group.label)};`);
    for (const item of members) out.push(node(item, '    '));
    out.push('  }');
  }
  const groupIds = new Set((graph.groups ?? []).map(({ id }) => id));
  for (const item of graph.nodes.filter((entry) => !groupIds.has(entry.group))) out.push(node(item, '  '));
  for (const edge of graph.edges) {
    const attributes = [
      ...(edge.label ? [`label=${dotText(edge.label)}`] : []),
      ...(edge.weight ? [`penwidth=${Math.min(1 + edge.weight / 2, 5)}`] : []),
      ...(edge.style === 'dashed' ? ['style=dashed'] : []),
      ...(edge.undirected ? ['dir=none'] : []),
    ];
    out.push(`  ${edge.from} -> ${edge.to}${attributes.length ? ` [${attributes.join(', ')}]` : ''};`);
  }
  out.push('}');
  return `${out.join('\n')}\n`;
}

export const DIAGRAM_FORMATS = Object.freeze(['mermaid', 'dot', 'json']);
