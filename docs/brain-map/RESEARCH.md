# Brain explorer: what the best note and graph tools do

Research behind the Map tab of a brain's page in the hub (`#/brain/<id>?tab=map`). Question asked: what are the best ways to see a brain (its notes, the links between them, its shape) and which of them should Cairn take, given that Cairn's brains are folders of Markdown notes with typed frontmatter, read by agents and by people.

Read in December 2026. Sources are listed at the end.

## 1. The tools, one by one

### Obsidian graph view (core plugin)

The reference most people know. A **global graph** of every note and a **local graph** of the active note with a **depth** slider (each level adds the notes linked to the previous level). Hover lights a note's connections; a click opens it. **Filters**: search, tags, attachments, *existing files only* (hide links to notes not written yet), orphans. **Groups**: a search query gets a colour. **Display**: arrows for direction, a text fade threshold (names appear as you zoom), node size, link thickness. **Forces**: centre, repel, link force, link distance. **Animate**: a time-lapse in creation order.

What it lacks, and what its plugins add: typed links (every link looks the same), saved views, a reading pane, statistics.

### Obsidian graph plugins

- **Extended Graph**: images and shapes on nodes, filter by tags and properties, remove links by relationship type, several saved views, export to SVG, pin nodes, highlight search results and open tabs, sizes from statistics.
- **Juggl** (Cytoscape): styling per type and per link type, several layouts, expand a node on demand.
- **ExcaliBrain**: a structured map of one note instead of a hairball. Links are read as **parents** (notes that link here), **children** (notes this one links to), **friends** (both ways) and **siblings** (children of the same parents). Explicit fields (`Author:: [[…]]`) say which is which.
- **3D graph** plugins: spectacular, rarely more readable than 2D.
- **InfraNodus**: network science on the vault. **Topical clusters** (community detection), **influence** (betweenness centrality: which notes and ideas hold the others together), **gaps** (clusters that could be linked but are not), a diversity score, and an AI that proposes notes to bridge the gaps.

### Maps of the Ideaverse (Nick Milo, Obsidian plugin, MIT, local)

Many map views of one vault (Emergence, Starfield, Gravity, an improved graph, Treemap, Tree, Timeline…), **note levels** (five levels from links and from whether a note is a map or a hub), filters by year, folder, map note or property, a **time-lapse** by month or week, **Wander mode**, **Focus mode**, **"Show the way home"** (trace the links back to the home note), saved views and recorded tours, picture export. Runs locally and never changes the notes.

### Heptabase

Not a graph but **whiteboards** of cards. **Sections** group cards; their titles stay legible when you zoom out, so a crowded board still shows its structure. A mind-map view of one card's links. Its lesson for a map: let people see the big regions first, the details second.

### Logseq, Foam, Tana, Capacities

- **Logseq**: a global graph and a graph per page, like Obsidian; whiteboards.
- **Foam** (VS Code): notes and tags as nodes, size by connections, filters by type and tag, colour by the `type` frontmatter property with per-type colours. Close to Cairn's own notes, which all have a `type`.
- **Tana** and **Capacities**: typed objects first (supertags, object types); their graph is secondary. The lesson: types and fields matter more than the drawing.

### Rendering libraries

Sigma.js with graphology (WebGL, ForceAtlas2), Cytoscape.js (canvas, many layouts), cosmos.gl (GPU forces for hundreds of thousands of nodes), d3-force. Any of them would mean an npm dependency or a vendored bundle in the hub, which today has a single vendored library (Preact and htm) and no build step.

## 2. What brains need that the tools miss

1. **Typed links already exist in Cairn notes.** `topics`, `systems`, `related`, `up`, `source`… hold `[[links]]` in the frontmatter (the brain keeper writes them; `cairn brain query --rel` reads them). A mention in the text is weaker. The map should say which is which, like ExcaliBrain and Extended Graph.
2. **Privacy is part of the map.** A private (`privacy: red`) note must not appear, and neither may its name through a link that points at it. A shared brain keeps the cross-brain ceiling (public and internal only). No tool above has this; it is Cairn's rule everywhere else (search, MCP, push).
3. **Several brains.** The map must open any readable brain (life, team, pack, foreign) without switching the one the Notes tab shows.
4. **Gardening, not only looking.** Orphans, notes linked to but never written (wanted notes), hubs and bridges are the to-do list of a brain. `cairn brain garden` already proposes work; the map should show where it is.
5. **Keyboard and screen reader.** A canvas alone shuts them out. Obsidian has no answer; Cairn's design rules ask for one.
6. **Sizes.** A team brain can hold thousands of notes; the hub's performance budgets apply.

## 3. What Cairn takes, and where it comes from

| Feature | From | In the first version |
|---|---|---|
| Global graph, hover lights the neighbours, click opens a panel | Obsidian | Yes |
| Local graph with depth 1 to 3 | Obsidian | Yes |
| Names appear as you zoom, never on top of each other | Obsidian text fade, plus collision | Yes |
| Arrows once zoomed in (who links to whom) | Obsidian | Yes |
| Wanted notes (links to a note not written yet), shown dashed, can be hidden | Obsidian "existing files only" | Yes |
| Orphans, can be hidden | Obsidian | Yes |
| Colour by zone, type, cluster or age | Obsidian groups, Foam types, InfraNodus clusters | Yes |
| Typed links stronger than mentions; *typed links only* filter | ExcaliBrain, Extended Graph | Yes |
| Links of a note as **links here / links to**, grouped by relation; parents, children and friends | ExcaliBrain | Yes |
| **Zones** layout: each zone gets its own region, its title above it, legible from afar | Heptabase sections, Ideaverse | Yes |
| Time-lapse by month, with a slider | Obsidian animate, Ideaverse | Yes |
| Path between two notes (the chain of links) | Ideaverse "the way home" | Yes |
| At a glance: hubs, bridges (notes joining 3 clusters or more), wanted notes, orphans, share of linked notes | InfraNodus, Graph Analysis | Yes |
| Search lights the matches | Extended Graph | Yes |
| Read the note in a drawer, step by step, without leaving the map | Cairn's reader | Yes |
| A list twin of the canvas (table, keyboard, screen reader); arrows walk from note to linked note | Cairn's rules | Yes |
| Save the map as a picture | Ideaverse, Extended Graph | Yes (PNG) |
| Saved views | Extended Graph, Ideaverse | The address keeps every setting (`?tab=map&color=type&layout=zones&note=…`): bookmark it |
| Several brains on one map, links across brains | none | Later: no cross-brain links exist yet |
| Gaps between clusters with proposed bridge notes | InfraNodus | Later, as a `garden` proposal (needs a model or embeddings) |
| Note levels, Wander mode, recorded tours, 3D | Ideaverse, 3D plugins | Later, if asked |
| Edit links on the map, canvases | Obsidian Canvas, Heptabase | No: Obsidian stays the editor |

## 4. Rendering choice

A small canvas renderer and force layout written for Cairn (about 700 lines in `hub/ui/lib/graph-layout.mjs` and `hub/ui/components/brain-map.mjs`): Barnes-Hut repulsion (a quadtree, so a few thousand notes stay smooth), springs along links, a pull to the centre or to each zone's place, a deterministic start (the same brain lands in the same place). Why not a library: the hub has no build step and one vendored library; d3-force or Sigma would add a dependency and a licence review for features we use a fraction of; the layout is testable with `node --test` without a browser. If a brain of tens of thousands of notes ever needs it, WebGL (Sigma.js or cosmos.gl) is the path, behind the same view models.

## Sources

- [Obsidian Help: Graph view](https://obsidian.md/help/plugins/graph)
- [Extended Graph](https://community.obsidian.md/plugins/extended-graph), [Juggl](https://github.com/ooker777/juggl), [ExcaliBrain](https://community.obsidian.md/plugins/excalibrain), [Local graph depth](https://community.obsidian.md/plugins/local-graph-depth)
- [InfraNodus for PKM graphs](https://infranodus.com/use-case/visualize-knowledge-graphs-pkm)
- [Maps of the Ideaverse](https://community.obsidian.md/plugins/ideaverse-maps)
- [Heptabase: Sections](https://wiki.heptabase.com/section)
- [Foam: Graph visualization](https://foambubble.github.io/foam/user/features/graph-visualization)
- [Tana vs Capacities vs Logseq](https://www.asianefficiency.com/technology/tana-vs-capacities-vs-logseq/)
- [Sigma.js](https://v4.sigmajs.org/), [Cytoscape.js library comparison](https://github.com/cytoscape/js-graph-lib-comparison/blob/master/README.md)
