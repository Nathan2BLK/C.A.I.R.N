# Hub screen: Setup

Setup is the front door for people who do not use the CLI. It replaces `cairn install`, `cairn pack`, `cairn doctor`, `cairn budget` and `cairn update --check` with one screen. Route `#/setup` (`g s`).

Code: `hub/ui/screens/setup.mjs`, `hub/ui/components/setup-*.mjs`, `hub/ui/lib/model-setup.mjs` (view models, pure), `hub/ui/styles/screens/setup.css`. Tests: `test/hub-setup-model.test.mjs`.

## Data

| Reads or calls | For |
|---|---|
| `GET /api/install` | tools (from `doctor.tools` and `harnesses`), packs, health (the doctor report), drift, pending install changes and skips, always-loaded budget |
| `GET /api/overview` | installed version |
| `POST /api/actions/doctor` | Check my setup (read only, runs at once) |
| `POST /api/actions/install` | Apply to my tools and Repair (preview first) |
| `POST /api/actions/pack-enable`, `pack-disable` | pack switches (preview first) |
| `POST /api/actions/update-check` | offline update check (read only, runs at once; the hub never fetches) |

`setupModel()` is the only place that reads these fields. Paths are shown with forward slashes; envelope notes the screen does not turn into a row are listed under Health ("Also reported").

## Sections

1. **Head**: one status sentence (installed, things to look at, or blocked), Check my setup, Apply to my tools… (the primary action when something needs installing). While the checklist shows, it owns the actions and the head has none.
2. **Get started** (first run): shown when nothing is installed or no brain folder is found, and until a started checklist is finished or hidden. The six steps are `ONBOARDING_STEPS` in `lib/model.mjs`, the same as Home shows in short form: check this laptop, install the team, connect your brain (optional, skippable: a path field with Paste and a preview of the `config-vault` action), start a session with the coordinator (ticked by the person; ticks are kept in this browser, `cairn.hub.setup-journey/1`, shared with Home), collect your usage, run the behaviour checks. `#/setup/brain` scrolls to and focuses the path field.
3. **Your tools**: Copilot app (also the CLI), VS Code (reads the Copilot files), Kiro. State: Ready, Not set up, Files changed, Update ready, Not on this laptop. Shows what is installed or what the install would add, the agent to pick, and a drawer with the start steps and every installed file (`docs/howto/*.md`).
4. **Health**: each doctor check with a status word, a one-line detail and the one-line fix; one "Apply to my tools…" or "Repair…" button in the card (none while the checklist owns the install), the CLI command otherwise. Without a brain, the Brain folder row holds the path field (connect without a terminal). Changed files are listed with "Repair vs keep". Files the install would skip are listed.
5. **Packs**: core (the base: always on, no switch), dev, creative, brain-skill, any organisation pack and the personal pack (built from accepted improvements, no switch). The switch never flips by itself: it opens the preview, and the pack changes only after "Turn on and install" or "Turn off and install".
6. **Always-loaded words**: words per tool against the 1,850 limit (`docs/CHECKS.md`), with the instructions and coordinator parts.
7. **Updates**: installed version, the last check of this session, changelog lines, and the terminal command to update (`cairn update --apply`) and undo (`cairn rollback`).

## Preview dialog

Every change goes through `SetupPreviewDialog`: preview (`preview: true`), then the same action. Files are grouped per tool; Cairn's own copies under `~/.cairn` fold away; files you edited are flagged; skipped files are listed with the reason; the dialog says a backup is kept and how to undo it, and that the change loads in a new session. After apply: toast, refresh of every `/api/` resource. In sample-data mode the applied action is replayed onto the mock install so the screen reacts.

## States

| State | What the screen does |
|---|---|
| Loading | skeleton shaped like the head, tools and two columns |
| Error | names the problem, Retry, and `cairn doctor` to copy |
| Stale (> 60 min) | amber freshness on cards and a Refresh now strip |
| First run | Get started checklist; buttons outside it are secondary |
| Sample data | dashed note under the head; previews say the file list is an example |
| No tool found | empty state in Your tools |
| Update check refused or offline | neutral "Could not compare versions" with the reason and the terminal command |
| Budget not measured | "Not measured" with the CLI fallback |

## Keyboard and access

All controls are buttons, links or `role="switch"`; the dialog and drawer are native `<dialog>` (focus trapped, Esc closes, focus returns). Busy check buttons get focus back when they finish. Status is always word plus glyph.
