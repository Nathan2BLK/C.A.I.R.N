### Why update
- **See every AI session on one page and answer all their questions there.** Work is sorted by project, with one plain meaning: a folder and everything your sessions did in it. **Creations** shows what they made: documents, tables, pictures and code, ready to open. See Added.

### Compatibility
- Your Workspace sessions show up in projects and Creations by themselves; nothing is moved or copied. On a new install the session list starts grouped by project; a grouping already saved with your Workspace settings is kept (Customize changes it). Names and colours of projects are stored in `~/.cairn/workspace/projects.json`, which an older Cairn ignores.

### Added
- **All sessions, projects and Creations in the Workspace.** *All sessions* puts the questions of every session first, each shown whole and answered in place with the tool's own options (no "allow all"; an answered card keeps its place so a click never lands on the next one), then every session by project or by state. A *project* is a folder and everything your sessions did in it: give it a name and a colour, start a session in it, or add a folder before you work there. *Creations* lists the documents, pages, tables, pictures, diagrams, slides and code changes your sessions made, with a real preview (secrets masked), and opens the file or its folder; it says what it cannot know (files made by a command). The side panel's *Files* tab is now *Creations*. New routes under `/api/workspace/projects` and `/api/workspace/creations`.
