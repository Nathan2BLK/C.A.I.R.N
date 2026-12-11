# Obsidian with Cairn

A Cairn vault is a folder of Markdown notes, so it opens in [Obsidian](https://obsidian.md) as it is. `cairn init` also gives the vault a curated `.obsidian/` baseline, so the vault looks right the first time: typed properties, a coloured graph, one callout per note type, and ready-made table views.

Obsidian is optional. Cairn, the agents and the MCP tools never need it, and nothing here changes your notes.

## Open the vault

1. Run `cairn init --vault <folder>` (see [Getting started](GETTING-STARTED.md)).
2. In Obsidian choose **Open folder as vault** and select that folder.
3. Open `Home` (bookmarked), then the views in `Maps/`.

When Obsidian asks whether to trust the vault's author, you are the author; the baseline contains no plugin code.

## What the baseline contains

| File | What it does and why |
|---|---|
| `.obsidian/app.json` | New notes go to `Inbox/` (capture first, then promote), attachments to `Attachments/`, links are wikilinks in shortest form and are updated on rename, properties are shown at the top of each note, the inline title is hidden (every note has its own `# Heading`), `_brain/` (Cairn's config and cache) is hidden from search and the graph. |
| `.obsidian/core-plugins.json` | On: properties, Bases, templates, daily notes, backlinks, outgoing links, graph, outline, page preview, command palette, bookmarks, file recovery, plus the file explorer, search, quick switcher, tags, canvas, note composer and word count, and four small helpers: random note, slash commands (`/` in the editor), the editor status bar and the audio recorder (it records only when you press its ribbon button; recordings go to `Attachments/`). Off: Sync, Publish, Slides and Web viewer (they send notes elsewhere or are not needed; turn them on in Settings if you want them). |
| `.obsidian/hotkeys.json` | `Alt+T` insert template, `Mod+N` new note (in `Inbox/`), `Alt+H` bookmarks, `Alt+G` graph, `Alt+R` random note. Obsidian merges these with its defaults; change them in Settings, Hotkeys. |
| `.obsidian/templates.json`, `daily-notes.json` | `Templates/` holds one template per note type; the daily note goes to `Journal/` from `Templates/daily.md`. |
| `.obsidian/types.json` | Property types (text, list, date, tags) so the properties panel edits values properly. **Generated** from Cairn's note schema. |
| `.obsidian/graph.json` | One graph colour per note type from the vault palette (the same pastels colour the file explorer; a ticket is a `work-item`, peach, a workstream is pink and a person is maroon, a warmer and stronger colour than pink), tuned forces (short links, strong repel, a moderate centre pull, larger nodes, thin lines, labels shown without zooming, orphans hidden: `Maps/Orphans.base` lists them instead) so a vault reads as clusters around its systems and teams, and a filter that hides what is not knowledge: `Templates/` (they carry a note type), `Maps/` (Bases and topic hubs), `_brain/`, `AGENTS`, `Home`, `log` and `Journal/` (they only list or link every note and would sit at the centre of the graph). **Generated** from the same schema. Obsidian keeps its own copy while it runs and rewrites this file, so close the vault before editing it by hand. |
| `.obsidian/appearance.json` | The default Obsidian theme (follows your system light or dark mode) and the five Cairn snippets enabled. |
| `.obsidian/snippets/cairn-callouts.css` | One callout per note type: `decision`, `gotcha`, `concept`, `reference`, `procedure`, `system`, `team`, `person`, `topic`, `work-item`, `workstream`, `source`, `daily`, plus `context`, `cairn` and `brain` (used by Home). Write `> [!gotcha] Title` to use one. Callouts share a softer shape: rounded, a hairline in the callout colour and a faint tint. |
| `.obsidian/snippets/cairn-properties.css`, `cairn-bases.css` | A quieter properties panel (list values as pills), and Bases tables with rounded corners, an accent header, row hover, status, state and confidence columns as pills, and cards that lift on hover. The pill colour is one accent, not one colour per value: CSS cannot read a cell's text. |
| `.obsidian/snippets/cairn-explorer.css` | Top-level folders in the file explorer coloured by vault layer, with indent guides in the same colour: Journal blue, Knowledge mauve, Maps yellow, People flamingo, Procedures green, Sources sky, Systems teal, Teams lavender, Work (tickets and workstreams) peach, Inbox red; `_brain` and `en-us` are muted. The colours are Cairn's own variables with a deeper set for light themes, so it works on any theme. |
| `.obsidian/snippets/cairn-home.css` | The Home dashboard (`cssclasses: brain-home`): section headings, pill links in the Start-here callout, and the Properties block collapsed to a thin strip so the dashboard shows on the first screen (it opens on hover or focus and stays open in the editor; it is collapsed, not removed, because the snippet lint refuses hiding properties). |
| `.obsidian/bookmarks.json` | Four groups: **Start** (Home, the AGENTS contract, a graph bookmark with the same hide filter as `graph.json`), **Work** (the Work Base, Inbox, Needs attention, Orphans, Journal), **Wiki** (Knowledge, Procedures, Systems, Teams, People folders) and **Maps** (the reference Bases). Every path exists in the template; a test checks it. `log` is not bookmarked because it only exists once the CLI writes it. |
| `_brain/obsidian/workspace.default.json` | The window layout that opens `Home` (and a graph tab) at startup, without a plugin. `cairn init` copies it to `.obsidian/workspace.json`. See "Open Home at startup". |
| `Home.md` | A dashboard: a Start-here callout with pill links, open tickets and open workstreams, what needs attention (low confidence or stale), orphan notes and what to verify, recently learned, and the maps. Its embeds name Base views that exist; a test checks it. |
| `Maps/*.base` | [Bases](https://help.obsidian.md/bases) views, each with sorted or grouped views and cards where you browse: Knowledge (recent, to verify, decisions, gotchas), Procedures, Systems, Teams, People, Sources, Work (open tickets, open workstreams, workstream cards, done), Topics (hub cards), Inbox (triage) and Needs attention (low confidence or stale notes) and Orphans (notes with no links in and none out). |
| `.gitignore` | Adds `.obsidian/workspace*.json`: window layout is per machine. |
| `_brain/obsidian/recommended.json` | The optional community-plugin allowlist (below). |

## Other brain templates

The table above describes the default `work` vault. A vault created with `cairn init --template <id>` (see [Brain templates](USER-GUIDE.md#brain-templates)) keeps the same baseline with three differences:

- `.obsidian/snippets/cairn-explorer.css` is generated from the template's zones: each zone folder takes the palette colour its manifest names, with the deeper tone of the same hue on light themes. The palette and the graph colours per note type do not change.
- `Home.md`, `.obsidian/bookmarks.json` and the views in `Maps/` are the template's own. The `life` template has a dashboard of overdue and upcoming deadlines, open projects, what needs attention and recent notes, one index note per zone, and the views `Deadlines` (notes with a `due` date: upcoming, overdue, next 60 days, by zone), `Zones` (recent, by zone, one view per zone), `Projects`, `Procedures`, `Assets` (`system` notes: homes, vehicles, accounts) and `People`.
- The `life` template adds one property type, `due` (date), to `.obsidian/types.json`.

Life explorer colours: Admin lavender, Health green, Finances peach, Housing teal, Vehicles sapphire, Family maroon, Projects pink, Career mauve, Leisure rosewater; Inbox, Maps, Sources and Journal keep theirs. The date filters of `Deadlines` use the Bases functions `today()` and durations such as `"60d"`; like the rest of the look, they are checked as files, not on screen.

## Orphans

`Maps/Orphans.base` filters on `file.backlinks.length == 0` and `file.links.length == 0` (both properties are in the Bases syntax reference), and leaves out Templates, Maps, Journal, Attachments, Home, AGENTS and log. `file.links` includes links in the properties, so a note whose `topics` or `related` names another note is not an orphan, which matches the graph. Obsidian documents `file.backlinks` as performance heavy and not refreshed when the vault changes, so reopen the view after linking; on a very large vault, turn the Orphans embed on Home into a link.

## Raw working files in the graph

Notes without front matter (drafts and analysis under `Tickets/` and `Workstreams/`) are real files but have no links, so they float as dots, and the machine logs agents write under `docs/agent/` (ACTIVITY_LOG, DECISIONS, ROADMAP, ...) link everything. Two things handle this:

- The graph filter and the Start graph bookmark both hide `docs/agent` (`-path:docs/agent`); a test keeps the two equal.
- `cairn brain link-raw` (dry run by default, `--write` to apply) lists unlinked raw files in the `## Working files` section of their ticket or workstream hub note, so they cluster around the hub. Back up first. See the user guide, "Link raw working files into the graph". It skips files matched by the vault's own Obsidian "Excluded files" filters (`--exclude` adds more). It counts a file as linked when any note links to it; `Maps/Orphans.base` is stricter (no links in and none out).

## Open Home at startup

Obsidian has no core setting for a start page, but it reopens the layout it last saved. `cairn init` copies `_brain/obsidian/workspace.default.json` to `.obsidian/workspace.json`, so a new vault opens on `Home` with the graph in the next tab. The file is git-ignored in the vault because the layout is per machine; if you copied the template by hand, copy that file to `.obsidian/workspace.json` while Obsidian is closed. The optional Homepage plugin does the same thing with more options (below).

`Work/` is now a real folder, and `Home` links to the Inbox view instead of a folder name that did not resolve.

The snippets use only Obsidian's own CSS variables (`--color-*-rgb`, `--background-*`, `--text-*`) and built-in Lucide icons, so they follow whichever theme you use. They never use a theme's private variables.

## Generated files

`types.json` and `graph.json` are produced by `core/brain/obsidian/generate.mjs` from `NOTE_TYPES` and the required properties in `core/brain/validate.mjs`. A test fails when the template differs from the generated output, so adding a note type without a graph colour is caught. To regenerate after changing the schema:

```powershell
node core/brain/obsidian/generate.mjs --write
```

Run it without `--write` to check only.

## Community plugins and consent

Cairn works without any community plugin and never installs one. It does not ship plugin code and it does not write `community-plugins.json`. Turning community plugins on is your decision in Obsidian (Settings, Community plugins), because a plugin runs with full access to your vault.

`_brain/obsidian/recommended.json` (schema `cairn.obsidian-plugins/1`) lists the plugins Cairn has tested, each with its repository, tested version and licence:

| Plugin | Why | Licence (read from the repository) |
|---|---|---|
| [Homepage](https://github.com/mirnovov/obsidian-homepage) 4.6.0 | Opens `Home` when the vault starts. | MIT |
| [Style Settings](https://github.com/mgmeyers/obsidian-style-settings) 1.0.9 | Only for themes that expose settings. | GPL-3.0 |

Install them yourself from Obsidian's browser if you want them. A plugin that is not on the list is not recommended by Cairn, which is not a judgement on it.

## Themes

The baseline uses the default theme on purpose: it works everywhere and is the one the snippets are tested against. Community themes (for example AnuPpuccin) are opt-in: choose one in Settings, Appearance. The Cairn snippets keep working because they do not depend on a theme. A theme can restyle the callouts' colours, never the note content.

### Optional: the AnuPpuccin look (opt-in, not enabled by default)

Cairn ships none of this. It is a documented recipe, and it uses only what is already reviewed: the theme is installed from Obsidian's own theme browser (Settings, Appearance, Themes, Manage), and the two plugins are the ones in `_brain/obsidian/recommended.json` (Homepage and Style Settings, installed by you after turning community plugins on). Nothing is vendored: the theme and plugin binaries are large (hundreds of KB) and are not ours to redistribute.

1. Install the **AnuPpuccin** theme and select it. Keep the five Cairn snippets on.
2. Install **Style Settings** and **Homepage**. Homepage: open `Home` at startup (this replaces the default `workspace.json` approach if you prefer it).
3. In Style Settings, search "AnuPpuccin" and set what the maintainer's vault uses (Catppuccin Mocha for dark, Latte for light, lavender accent):

| Setting | Value |
|---|---|
| Dark / light flavour | `ctp-mocha` / `ctp-latte` |
| Dark / light accent | `ctp-accent-lavender` / `ctp-accent-light-lavender` |
| Colour transition | on |
| Active line | `anp-current-line` |
| Callouts | `anp-callout-sleek`, radius 8 |
| Checkboxes, list toggles | on |
| Tables | on; header highlight on; row highlight `anp-table-row-alt`, opacity 0.3 |
| Heading colours | on; H1 mauve, H2 lavender, H3 blue, H4 teal, H5 green, H6 peach; dividers on H1 and H2 |
| Layout | `anp-card-layout`, card shadows on, card layout for the file browser and actions on |
| Tabs and status bar | `anp-safari-tab-toggle`; `anp-floating-status-bar` |
| Folders and icons | custom vault toggle on, file icons on, collapse folders on, default rainbow style |

These are the keys of the theme's Style Settings data (`anuppuccin-theme-settings@@...`), so they can also be set by editing `.obsidian/plugins/obsidian-style-settings/data.json` with Obsidian closed. The Catppuccin accents match the vault palette, so the explorer and graph colours sit naturally on it. Remove it by selecting the default theme again.

## Demo vault

To preview the baseline with a vault that looks lived in, generate the demo:

```powershell
node scripts/obsidian-demo.mjs <new-folder>
```

It runs `cairn init` and adds about 70 invented notes of every type (a fictional platform organisation: topics, systems, teams, people, decisions, gotchas, concepts, references, procedures, sources, tickets, workstreams, daily notes) with dense links, so the graph shows clusters and the Bases views have rows, including some needing attention. Nothing in it is real, and a test runs `cairn brain lint` and the security scan on it. The content lives in `core/brain/obsidian/demo.mjs`.

## What the tests do not see

The tests check files, not pixels. Whether the colours look good, whether the Bases class names (`.bases-*`) still match your Obsidian version, and whether Obsidian honours the shipped layout are things to confirm by opening a vault. If a Bases selector stops matching after an Obsidian update, the table falls back to the default look.

## Personalise

- Edit the files in `.obsidian/snippets/` or add your own (`cairn-personal-<name>.css`) and enable them in Appearance. Keep snippets self-contained.
- Copy a `.base` file in `Maps/` to make your own view; the file is plain YAML.
- Change graph colours in the graph view's Groups panel. Obsidian then writes `graph.json`; a later `generate.mjs --write` would restore the defaults, so keep your edit in a separate vault copy if you want both.

Snippet rules (checked by the Cairn tests and `core/brain/obsidian/lint.mjs`): at most 32 KB, no `@import`, no `url()` except small inline `data:image/*` (4 KB), no `http:` or `https:`, `javascript:` or `expression(`, no `display: none` on note content, callouts or properties, no secrets, and text and background colours that are written out must meet WCAG AA contrast (4.5:1). Colours given by variables are not computed, and the lint says how many rules it skipped.

## Remove it

The baseline is plain files. To drop it, delete the `.obsidian/` folder and `Maps/*.base`; notes, Cairn and the agents are unaffected. To keep Obsidian but opt out of one part, delete that file (for example `.obsidian/graph.json`) or untick the snippet in Appearance. Obsidian recreates its own defaults.

## Not yet covered

Checking an existing vault against this baseline, applying it to a vault created earlier, and the guided setup step in the hub come in later slices. For now, a vault made with `cairn init` has the baseline from the start; an older vault can copy the files it wants.
