// Brain map view models (the Map tab of a brain's page): GET /api/brain/graph reshaped for the canvas,
// the filters, the local graph, the neighbourhood of a note (parents, children, friends: links read as
// ExcaliBrain does), the garden insights (orphans, wanted notes, hubs, bridges, clusters) and paths.
// Pure functions: no DOM, so `node --test` covers them.

export const MAP_PALETTE_SIZE = 8;
export const COLOR_BY = [
  { value: 'group', label: 'Zone' },
  { value: 'type', label: 'Type' },
  { value: 'cluster', label: 'Cluster' },
  { value: 'age', label: 'Age' },
];
export const AGE_BUCKETS = [
  { id: 'week', label: 'This week', days: 7 },
  { id: 'month', label: 'This month', days: 31 },
  { id: 'quarter', label: 'Last 3 months', days: 92 },
  { id: 'year', label: 'This year', days: 366 },
  { id: 'older', label: 'Older', days: Infinity },
];
const DAY = 86400000;
const typedRels = (rels) => rels.filter((rel) => rel !== 'mentions');

/** Plain words for a relation name from the frontmatter (`up` -> "up", `related` -> "related", `mentions` -> "mentions"). */
export function relWord(rel) {
  return String(rel).replace(/[_-]+/g, ' ');
}

/**
 * The graph once, before any filter: nodes with degrees, undirected edges with their direction, adjacency,
 * clusters and insights. Wanted notes (links to a note nobody wrote) are nodes with `wanted: true`.
 * @param {object} data the `data` of GET /api/brain/graph
 * @param {{now?: Date}} [options]
 */
export function graphBase(data, { now = new Date() } = {}) {
  const src = data || {};
  const nodes = [];
  const index = new Map();
  for (const n of src.nodes || []) {
    const node = { ...n, wanted: false, degree: 0, inDeg: 0, outDeg: 0, cluster: 0, ageDays: n.updated ? Math.max(0, Math.floor((now - Date.parse(n.updated)) / DAY)) : null };
    index.set(node.id, nodes.length);
    nodes.push(node);
  }
  for (const w of src.wanted || []) {
    const node = { id: w.id, title: w.title, type: 'wanted', group: '(wanted)', wanted: true, refs: w.refs, degree: 0, inDeg: 0, outDeg: 0, cluster: 0, ageDays: null, updated: null, summary: '' };
    index.set(node.id, nodes.length);
    nodes.push(node);
  }
  // Undirected edges: one per pair, with the relations each way.
  const pairs = new Map();
  const edgeOf = (a, b) => {
    const [s, t] = a < b ? [a, b] : [b, a];
    const key = `${s}:${t}`;
    let e = pairs.get(key);
    if (!e) { e = { s, t, fwd: [], back: [], weight: 0 }; pairs.set(key, e); }
    return { e, forward: a === s };
  };
  for (const l of src.links || []) {
    const a = index.get(l.source);
    const b = index.get(l.target);
    if (a === undefined || b === undefined || a === b) continue;
    const { e, forward } = edgeOf(a, b);
    (forward ? e.fwd : e.back).push(...l.rels);
    e.weight += l.weight || 1;
    nodes[a].outDeg += 1;
    nodes[b].inDeg += 1;
  }
  for (const w of src.wanted || []) {
    const b = index.get(w.id);
    for (const from of w.from || []) {
      const a = index.get(from);
      if (a === undefined) continue;
      const { e, forward } = edgeOf(a, b);
      (forward ? e.fwd : e.back).push('mentions');
      e.weight += 1;
      nodes[a].outDeg += 1;
      nodes[b].inDeg += 1;
    }
  }
  const edges = [...pairs.values()].map((e) => {
    const rels = [...new Set([...e.fwd, ...e.back])].sort();
    return { s: e.s, t: e.t, fwd: [...new Set(e.fwd)].sort(), back: [...new Set(e.back)].sort(), rels, typed: typedRels(rels).length > 0, both: e.fwd.length > 0 && e.back.length > 0, weight: e.weight };
  });
  const adj = nodes.map(() => []);
  edges.forEach((e, i) => { adj[e.s].push({ n: e.t, e: i }); adj[e.t].push({ n: e.s, e: i }); });
  nodes.forEach((n, i) => { n.degree = adj[i].length; });
  // Missing links: one note names the other in its text without linking it (never two notes already linked).
  const unlinked = [];
  const unlinkedOf = nodes.map(() => []);
  for (const u of src.unlinked || []) {
    const s = index.get(u.source);
    const t = index.get(u.target);
    if (s === undefined || t === undefined || s === t) continue;
    unlinkedOf[s].push({ n: t, u: unlinked.length });
    unlinkedOf[t].push({ n: s, u: unlinked.length });
    unlinked.push({ s, t, name: u.name, count: u.count || 1 });
  }
  // What search compares, folded once.
  for (const n of nodes) n.key = { title: foldText(n.title), topics: foldText((n.topics || []).join(' · ')), summary: foldText(n.summary), path: n.wanted ? '' : foldText(n.id) };
  const clusters = labelPropagation(nodes, adj, edges);
  nodes.forEach((n, i) => { n.cluster = clusters.of[i]; });
  const groups = [...new Set(nodes.filter((n) => !n.wanted).map((n) => n.group))].sort((a, b) => a.localeCompare(b));
  const types = [...new Set(nodes.filter((n) => !n.wanted).map((n) => n.type))].sort((a, b) => a.localeCompare(b));
  const dates = nodes.map((n) => n.updated).filter(Boolean).sort();
  return {
    nodes, edges, adj, index, groups, types, unlinked, unlinkedOf, clusters: clusters.list,
    unlinkedTotal: (src.total && src.total.unlinked) || unlinked.length,
    range: dates.length ? { from: dates[0], to: dates[dates.length - 1] } : null,
    insights: insights(nodes, adj, clusters),
    total: src.total || { notes: nodes.length, links: edges.length },
    hidden: src.hidden || { notes: 0, links: 0 },
    cut: src.cut || { notes: 0 },
  };
}

/**
 * Clusters by label propagation (deterministic: nodes in index order, ties to the smallest label), then
 * numbered by size. Each cluster is named after its most linked note.
 */
export function labelPropagation(nodes, adj, edges, { rounds = 12 } = {}) {
  const label = nodes.map((_, i) => i);
  for (let r = 0; r < rounds; r++) {
    let changed = false;
    for (let i = 0; i < nodes.length; i++) {
      if (!adj[i].length) continue;
      const score = new Map();
      for (const { n, e } of adj[i]) score.set(label[n], (score.get(label[n]) || 0) + (edges[e].typed ? 2 : 1));
      let best = label[i];
      let bestScore = score.get(label[i]) || 0;
      for (const [l, s] of score) if (s > bestScore || (s === bestScore && l < best)) { best = l; bestScore = s; }
      if (best !== label[i]) { label[i] = best; changed = true; }
    }
    if (!changed) break;
  }
  const members = new Map();
  label.forEach((l, i) => { if (!members.has(l)) members.set(l, []); members.get(l).push(i); });
  const ordered = [...members.values()].sort((a, b) => b.length - a.length || a[0] - b[0]);
  const of = new Array(nodes.length).fill(0);
  const list = ordered.map((m, k) => {
    m.forEach((i) => { of[i] = k; });
    const lead = m.reduce((best, i) => (adj[i].length > adj[best].length ? i : best), m[0]);
    return { id: k, size: m.length, name: nodes[lead] ? nodes[lead].title : '', lead };
  });
  return { of, list };
}

function insights(nodes, adj, clusters) {
  const notes = nodes.map((n, i) => ({ n, i })).filter(({ n }) => !n.wanted);
  const orphans = notes.filter(({ i }) => adj[i].length === 0).map(({ i }) => i);
  const wanted = nodes.map((n, i) => ({ n, i })).filter(({ n }) => n.wanted).sort((a, b) => (b.n.refs || 0) - (a.n.refs || 0)).map(({ i }) => i);
  const hubs = notes.filter(({ i }) => adj[i].length > 0).sort((a, b) => adj[b.i].length - adj[a.i].length || a.n.title.localeCompare(b.n.title)).slice(0, 8).map(({ i }) => i);
  // Bridges: notes whose neighbours sit in three or more clusters (they hold distant ideas together).
  const bridges = notes.map(({ i }) => ({ i, k: new Set(adj[i].map(({ n }) => clusters.of[n])).size }))
    .filter(({ k }) => k >= 3).sort((a, b) => b.k - a.k || adj[b.i].length - adj[a.i].length).slice(0, 8).map(({ i }) => i);
  const real = notes.length;
  const linked = real - orphans.length;
  return { orphans, wanted, hubs, bridges, linkedShare: real ? linked / real : 0, clusterCount: clusters.list.filter((c) => c.size > 1).length };
}

/** The age bucket of a note updated `ageDays` ago. */
export function ageBucket(ageDays) {
  if (ageDays === null || ageDays === undefined) return AGE_BUCKETS.length - 1;
  return AGE_BUCKETS.findIndex((b) => ageDays <= b.days);
}

/** Which colour slot (0..MAP_PALETTE_SIZE-1, or -1 for the muted colour) a node gets, and the legend. */
export function colorModel(base, colorBy) {
  if (colorBy === 'age') {
    return { slotOf: (n) => (n.wanted ? -1 : ageBucket(n.ageDays)), legend: AGE_BUCKETS.map((b, k) => ({ slot: k, label: b.label })) };
  }
  const keys = colorBy === 'type' ? base.types : colorBy === 'cluster' ? base.clusters.filter((c) => c.size > 1).map((c) => c.id) : base.groups;
  const counts = new Map(keys.map((k) => [k, 0]));
  for (const n of base.nodes) {
    if (n.wanted) continue;
    const k = colorBy === 'type' ? n.type : colorBy === 'cluster' ? n.cluster : n.group;
    if (counts.has(k)) counts.set(k, counts.get(k) + 1);
  }
  // The biggest keys get a colour of their own; the rest share the muted one.
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]))).slice(0, MAP_PALETTE_SIZE).map(([k]) => k);
  const slot = new Map(top.map((k, i) => [k, i]));
  const keyOf = (n) => (colorBy === 'type' ? n.type : colorBy === 'cluster' ? n.cluster : n.group);
  const labelOf = (k) => (colorBy === 'cluster' ? `Around “${base.clusters[k] ? base.clusters[k].name : k}”` : String(k));
  const legend = top.map((k, i) => ({ slot: i, label: labelOf(k), count: counts.get(k) }));
  if (counts.size > top.length) legend.push({ slot: -1, label: `${counts.size - top.length} more`, count: null });
  return { slotOf: (n) => (n.wanted ? -1 : slot.has(keyOf(n)) ? slot.get(keyOf(n)) : -1), legend };
}

/** Breadth-first: index -> distance from `from`, up to `depth`. */
export function neighbourhood(base, from, depth = 1) {
  const dist = new Map([[from, 0]]);
  let frontier = [from];
  for (let d = 1; d <= depth && frontier.length; d++) {
    const next = [];
    for (const i of frontier) for (const { n } of base.adj[i]) if (!dist.has(n)) { dist.set(n, d); next.push(n); }
    frontier = next;
  }
  return dist;
}

/** The shortest chain of links between two notes (indexes), or null when they are not connected. */
export function shortestPath(base, from, to) {
  if (from === to) return [from];
  const prev = new Map([[from, -1]]);
  const queue = [from];
  while (queue.length) {
    const i = queue.shift();
    for (const { n } of base.adj[i]) {
      if (prev.has(n)) continue;
      prev.set(n, i);
      if (n === to) {
        const path = [to];
        let k = i;
        while (k !== -1) { path.unshift(k); k = prev.get(k); }
        return path;
      }
      queue.push(n);
    }
  }
  return null;
}

/** fold for matching: lower case, accents off. */
export const foldText = (s) => String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();

/**
 * What the canvas draws after the filters. Returns `visible` (Uint8Array over base.nodes), `edges` (indexes of
 * base.edges shown), `match` (search hits), `dist` (local graph distances, or null) and counts.
 * @param {ReturnType<typeof graphBase>} base
 * @param {{query?: string, hiddenTypes?: string[], showOrphans?: boolean, showWanted?: boolean, links?: 'all'|'typed',
 *   focus?: number|null, depth?: number, until?: string|null, hits?: Array<{i: number}>|null}} f
 * `hits` (lib/map-search.mjs) are the notes a search found; `query` alone looks for its words in names, topics and paths.
 */
export function filterGraph(base, f = {}) {
  const hiddenTypes = new Set(f.hiddenTypes || []);
  const typedOnly = f.links === 'typed';
  const terms = f.hits ? [] : foldText((f.query || '').trim()).split(/\s+/).filter(Boolean);
  const found = f.hits ? new Set(f.hits.map((h) => h.i)) : null;
  const matching = (n, i) => (found ? found.has(i) : terms.length > 0 && terms.every((t) => n.key.title.includes(t) || n.key.path.includes(t) || n.key.topics.includes(t)));
  const visible = new Uint8Array(base.nodes.length);
  const match = new Uint8Array(base.nodes.length);
  let matches = 0;
  base.nodes.forEach((n, i) => {
    if (n.wanted ? f.showWanted === false : hiddenTypes.has(n.type)) return;
    if (f.until && !n.wanted && n.updated && n.updated > f.until) return;
    visible[i] = 1;
  });
  let dist = null;
  if (f.focus !== null && f.focus !== undefined && base.nodes[f.focus]) {
    dist = neighbourhood(base, f.focus, Math.max(1, Math.min(3, f.depth || 1)));
    base.nodes.forEach((_, i) => { if (!dist.has(i)) visible[i] = 0; });
    visible[f.focus] = 1;
  }
  const edgeOk = (e) => visible[e.s] && visible[e.t] && (!typedOnly || e.typed);
  const edges = [];
  const deg = new Uint16Array(base.nodes.length);
  base.edges.forEach((e, k) => { if (edgeOk(e)) { edges.push(k); deg[e.s] += 1; deg[e.t] += 1; } });
  // Orphans (no link left on screen), and wanted notes left with no visible link, go when asked.
  base.nodes.forEach((n, i) => {
    if (!visible[i] || deg[i] || i === f.focus) return;
    if (n.wanted || f.showOrphans === false) visible[i] = 0;
  });
  const shownEdges = edges.filter((k) => visible[base.edges[k].s] && visible[base.edges[k].t]);
  let shown = 0;
  let wantedShown = 0;
  base.nodes.forEach((n, i) => { if (!visible[i]) return; shown += 1; if (n.wanted) wantedShown += 1; if (matching(n, i)) { match[i] = 1; matches += 1; } });
  const drawn = new Set(shownEdges);
  return { visible, match, matches, dist, edges: shownEdges, has: (edge) => drawn.has(edge), shown: shown - wantedShown, wantedShown };
}

/**
 * The neighbourhood of one note, as ExcaliBrain reads links: parents link to it, children are linked from it,
 * friends link both ways. Each entry keeps the relation names, typed relations first.
 */
export function notePanel(base, i) {
  const n = base.nodes[i];
  if (!n) return null;
  const parents = [];
  const children = [];
  const friends = [];
  for (const { n: j, e: k } of base.adj[i]) {
    const e = base.edges[k];
    const out = e.s === i ? e.fwd : e.back; // what i says about j
    const inn = e.s === i ? e.back : e.fwd; // what j says about i
    const entry = { i: j, title: base.nodes[j].title, type: base.nodes[j].type, wanted: base.nodes[j].wanted, out: out.slice(), in: inn.slice(), typed: e.typed };
    if (out.length && inn.length) friends.push(entry);
    else if (out.length) children.push(entry);
    else parents.push(entry);
  }
  const order = (a, b) => Number(b.typed) - Number(a.typed) || a.title.localeCompare(b.title);
  parents.sort(order);
  children.sort(order);
  friends.sort(order);
  const relGroups = (list, key) => {
    const by = new Map();
    for (const x of list) for (const rel of (x[key].length ? x[key] : ['mentions'])) { if (!by.has(rel)) by.set(rel, []); by.get(rel).push(x); }
    return [...by.entries()].sort((a, b) => Number(a[0] === 'mentions') - Number(b[0] === 'mentions') || a[0].localeCompare(b[0])).map(([rel, items]) => ({ rel, label: relWord(rel), items }));
  };
  return {
    node: n,
    parents, children, friends,
    // Grouped by relation for the side panel: "links here" (backlinks) and "links to".
    linksTo: relGroups([...children, ...friends], 'out'),
    linkedFrom: relGroups([...parents, ...friends], 'in'),
    // Notes this one names without linking them, and notes that name this one.
    names: gaps(base, i, 's'),
    namedBy: gaps(base, i, 't'),
    cluster: base.clusters[n.cluster] || null,
  };
}

function gaps(base, i, side) {
  return base.unlinkedOf[i].map(({ n: j, u }) => ({ i: j, title: base.nodes[j].title, type: base.nodes[j].type, name: base.unlinked[u].name, count: base.unlinked[u].count, mine: base.unlinked[u][side] === i }))
    .filter((g) => g.mine).sort((a, b) => b.count - a.count || a.title.localeCompare(b.title));
}

/** The link to type in Obsidian: by file name when the title is not one (Obsidian resolves files), title kept as the text shown. */
export function wikiLink(n) {
  const file = n.wanted ? n.title : n.id.split('/').pop().replace(/\.md$/i, '');
  return file === n.title ? `[[${file}]]` : `[[${file}|${n.title.replace(/[[\]|]/g, ' ')}]]`;
}

/** The request to give an agent so it adds the missing links of a note, or of the brain. Names and paths only. */
export function linkRequest(base, list, max = 25) {
  const shown = list.slice(0, max);
  return ['Add the missing links between these notes of my brain. In each note, turn the first place that names the other note into a [[link]] and change nothing else. Skip a line when the words do not mean that note.', '',
    ...shown.map((g) => `- ${base.nodes[g.s].id}: “${g.name}” -> ${wikiLink(base.nodes[g.t])}`)].join('\n');
}

/** Months between two YYYY-MM-DD dates, as YYYY-MM-DD month ends, for the time-lapse slider. */
export function monthSteps(range) {
  if (!range) return [];
  const [fy, fm] = range.from.split('-').map(Number);
  const [ty, tm] = range.to.split('-').map(Number);
  const out = [];
  let y = fy;
  let m = fm;
  for (let guard = 0; guard < 600 && (y < ty || (y === ty && m <= tm)); guard++) {
    const end = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    out.push(end);
    m += 1;
    if (m > 12) { m = 1; y += 1; }
  }
  if (out.length && out[out.length - 1] < range.to) out.push(range.to);
  return out;
}

/** The accessible list behind the canvas: notes shown, what a search found first, then most linked, with their link counts. */
export function listRows(base, view, limit = 400) {
  const rows = [];
  base.nodes.forEach((n, i) => { if (view.visible[i]) rows.push({ i, title: n.title, type: n.wanted ? 'wanted note' : n.type, group: n.wanted ? '' : n.group, links: n.degree, inDeg: n.inDeg, outDeg: n.outDeg, wanted: n.wanted, match: view.match[i] }); });
  rows.sort((a, b) => b.match - a.match || b.links - a.links || a.title.localeCompare(b.title));
  return { rows: rows.slice(0, limit), more: Math.max(0, rows.length - limit) };
}
