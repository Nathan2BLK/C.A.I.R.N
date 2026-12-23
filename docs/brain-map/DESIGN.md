# Brain explorer: design of the Map tab

What was built from [the research](RESEARCH.md), for developers. The user documentation is the *Map* paragraph of [the hub how-to](../howto/hub.md).

## Where it lives

- **Address**: `#/brain/<id>?tab=map`, a tab of every brain's page, after *Notes*. Every setting is in the address (`note`, `local`, `depth`, `color`, `layout`, `view`, `q`, `wanted`, `orphans`, `links`, `hide`, `labels`), so a view can be bookmarked or pasted.
- **Data**: `GET /api/brain/graph?brain=<id|own>` ([Hub API](../hub/API.md)), built by `core/brain/graph.mjs` (`cairn.brain-graph/1`) in a worker, kept 20 seconds per brain and dropped when a brain action runs. Any readable brain, without switching the active one.
- **View models**: `hub/ui/lib/model-graph.mjs` (pure): `graphBase` (undirected edges with their direction and relations, adjacency, degrees, clusters by label propagation, insights), `filterGraph`, `colorModel`, `notePanel` (links here and links to, grouped by relation; parents, children, friends), `neighbourhood`, `shortestPath`, `monthSteps`, `listRows`.
- **Layout**: `hub/ui/lib/graph-layout.mjs`, `ForceLayout` (Barnes-Hut repulsion, springs, centre or zone gravity, pinning while dragging). Deterministic; `run()` settles it at once for reduced motion and tests.
- **UI**: `hub/ui/components/brain-map.mjs` (canvas, panels, toolbar), `hub/ui/styles/screens/brain-map.css`, colours as component tokens `--map-1..8`, `--map-muted`, `--map-line`, `--map-zone`, `--map-halo`, `--map-bg` in `tokens.css` (dark and light), read by the canvas.

## Finding a note

`hub/ui/lib/map-search.mjs` ranks the notes already on screen (name, topics, summary, folder; every word must be found), then adds what `GET /api/brain/search?brain=` finds in the text, in its order. A note found only in the text says so; one that is not on the map (over the size limit) is listed and opens in the reader. The box is a combobox (`components/map-search.mjs`): the arrow keys ring the note on the map without selecting it, Enter glides to it. Notes visited are kept for *Back*.

## Missing links

`core/brain/unlinked.mjs`: a note whose text names another note, with no link between them either way. Plain matching on titles, file names and aliases, folded; the longest name wins. Left out on purpose, because a short right list beats a long doubtful one: code, existing links and addresses; a name two notes share; a one-word name unless it is written like a name (`PoseidonDB`, or a capital inside a sentence); a one-word name that over 5% of the notes use. Only notes on the map take part, so the name of a hidden note cannot come back through a text. The API gives names and counts, never an excerpt: the sentence around a name may hold the name of a private note.

Cairn does not write the link. The panel copies `[[the link]]`, or a request that an agent can carry out with its own approvals.

## The canvas and the shared gestures

An invisible element (`.bm-spot`) follows the note under the pointer and carries its `thing()` mark, so the preview card, the right-click menu and *Keep aside* of the hub work on the canvas as in a list (`noteThing` in `components/thing-kinds.mjs`).

## Rules kept

- **Privacy.** The graph is built under the same rules as the brain scan: privacy red behind `showRestricted` for a brain of your own, the cross-brain ceiling (public, internal) for a shared brain, the declared floor for a foreign brain. A link to a note the reader may not see is dropped and counted (`hidden.links`), never turned into a wanted note, so the name of a private note never reaches the screen.
- **Read only.** Nothing is written into the brain; *Read* opens the note in the drawer, step by step (`GET /api/brain/note?brain=`); Obsidian stays the editor.
- **What counts as a link.** `[[wikilinks]]` in the text and in any frontmatter property (the property name is the relation: `topics`, `related`, `up`…; `mentions` for the text), and relative Markdown links to `.md` files. Not a link: code (fences and backticks), web addresses, attachments (counted in `skipped.attachments`). Names resolve by title, file name, path or `aliases`, accents folded.
- **Size.** At most 4,000 notes (topics first, then the most linked; `cut.notes` says how many were left out). The canvas sleeps once the layout has settled and only draws again on a change. `lib/map-draw.mjs` paints two layers: the quiet one (all links and notes) is kept as a picture until something moves, the lit one goes on top, so moving the pointer repaints a few notes, not thousands. Above 800 notes the layout takes as many steps as 9 ms allow per frame and is drawn a few times a second while it settles. Seen from far, notes shrink with their number and names follow the room there is. Measured on 4,000 notes and 8,000 links in headless Chromium without a graphics card: pointer frames went from 50 ms to 17 ms, a layout step from 15 ms to 5 ms.
- **Accessibility.** The canvas is focusable with a label that says what it shows; arrow keys walk from the selected note to the linked note in that direction, Enter reads it, `+` `-` `0` zoom and fit, Escape clears. *List* shows the same notes as a table. Reduced motion settles the layout before showing it.

## Later

Several brains on one map; gaps between clusters with a proposed bridge note (a `garden` proposal); saved named views; a WebGL renderer for brains far above 4,000 notes; note levels and tours (Ideaverse).
