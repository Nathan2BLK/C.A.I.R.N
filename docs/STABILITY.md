# What Cairn 1.0 keeps stable

From 1.0, Cairn follows [Semantic Versioning](https://semver.org) for what this page lists. Within 1.x, a minor or patch release never removes or renames anything listed here, and never changes what an existing value means. It may add things: new commands, flags, fields, keys, tools and resources. Breaking one of these promises needs Cairn 2.0.

Anything not listed here is internal and may change in any release: module paths under `core/`, files under `~/.cairn/cache/`, the hub's UI markup and styles, log text, and the wording of human-readable output (read `--json` instead).

Each section says what is stable, how it is versioned, and what happens when an **older** Cairn meets data written by a **newer** one (for example after going back to an older installer). Gaps that 1.0 does not close yet are listed at the end.

## The rules that apply everywhere

- **Additive within a major.** New fields and keys can appear in any 1.x release. Readers of Cairn's files and outputs (scripts, the hub UI, your own tools) must ignore what they do not know.
- **Versioned when the meaning changes.** A format that carries a schema id (`cairn.<kind>/<n>`, `schema_version`, `schemaVersion`) changes its number only when old readers would misread the data. Where Cairn has changed a number so far (pack manifest `cairn.pack/1` to `/2`, branding `/1` to `/2`, brain layout 1 to 2), it still reads the previous one and migrates it, in memory or with a backup; a later change will do the same.
- **Fail closed on the unknown, never silently.** When Cairn meets a schema number newer than it knows, it does not guess: it skips or refuses that one thing, keeps the file as it is, and says "update Cairn". It never rewrites newer data down to the format it knows.
- **Nothing is lost on the way back.** When Cairn must replace a file it cannot read, it keeps a copy next to it first.

## Before and after an update: `cairn compat`

`cairn compat` lists every pack you added and every brain you connected with one status: `ok`, `converted` (made for an earlier format or major: it works, Cairn adapts it as it reads), `blocked` (Cairn will not use it, or only to read, until you run the command shown) or `unknown` (it cannot be read now). `cairn compat --for 1.2.0` answers for a version you do not have yet, from the versions your packs declare. It is read-only and offline.

The app does the same check when it proposes a new version: the update window says, above the release notes, whether your packs and brains work with it. It never holds the update back.

To bring your own work up to date:

| What | See what changes | Do it | Undo it |
| --- | --- | --- | --- |
| A pack you write | `cairn pack migrate <folder>` | the same with `--write`, then widen `cairn` in `pack.json` once you tried it | the `.backup-<time>` copy next to each file |
| A pack you added | `cairn pack outdated` | `cairn pack update <name>` | `cairn pack update <name> --ref <earlier tag>` |
| A brain in an older layout | `cairn brain migrate --to 2` | the same with `--apply` | `cairn brain migrate --rollback` |
| A brain in another format | `cairn brain brains adopt <id>` | the same with `--apply` | delete its `_brain` folder |

## Deprecation policy

- Something public is removed only in a major release.
- Before that, it is marked deprecated for at least one minor release: the `CHANGELOG.md` entry says so under **Compatibility**, and Cairn prints a warning where it is used (stderr for the CLI, a `notes` entry for the hub API, a finding in `cairn doctor` for files and packs).
- A deprecated thing keeps working, unchanged, until the major release that removes it.
- Every release states under **Compatibility** whether going back to the previous version is safe, and what to undo by hand if it is not.

## Cairn configuration (`~/.cairn/config.json`)

- **Stable**: the keys Cairn commands and the hub write (see the [User guide](USER-GUIDE.md)): `schema`, `vault`, `activeBrain`, `brainsFolder`, `packs`, `enabledPacks`, `packCompat`, `personal.enabled`, `models`, `preset`, `ignoredTools`, `preferences`, `backup` and `passthrough`.
- **Versioned by**: `"schema": "cairn.config/1"`, written first on every save (a file without it reads as `cairn.config/1`). The file only grows: a key keeps its name and meaning for the whole major.
- **Older Cairn, newer file**: unknown keys are kept as they are and ignored, and they survive a save by `cairn config set` or the hub. A file that names a newer schema (`cairn.config/2`) is still read for the keys this Cairn knows, keeps its schema id when saved (never rewritten down), and `cairn doctor` warns `config-newer` ("written by a newer Cairn"); it is never an error. Cairn 0.12 and older refuse a key they do not know ("Unknown config key"), `schema` included; to go back to one of them, remove the newer keys by hand ([Troubleshooting](TROUBLESHOOTING.md#going-back-to-an-older-version) has the commands, and each release's Compatibility notes name the keys).

## `--json` outputs

- **Stable**: the field names and meaning of the `--json` output of every documented command. Fields can be added.
- **Versioned by**: a `schema` field (`cairn.<name>/<n>`, the first key) on every documented `--json` output: `setup` (`cairn.setup/1`), `doctor` (`cairn.doctor/1`), `doctor --report` (`cairn.doctor-report/1`), `doctor --fix` (`cairn.doctor-fix/1`), `brief` (`cairn.brief/1`), `changelog` (`cairn.changelog/1`; `--mark-seen`: `cairn.changelog-seen/1`), `security scan` (`cairn.security-scan/1`), `lint` (`cairn.lint/1`), `budget` (`cairn.budget/1`), `check` (`cairn.check/1`), `eval replay` (`cairn.eval-replay/1`), `audit` (`cairn.audit/1`), `propose list` (`cairn.proposals/1`) and the other `propose` commands (`cairn.proposal/1`), `service status` (`cairn.service-status/1`), `statusline` (`cairn.statusline/1`), `demo` (`cairn.demo/1`), `showcase` (`cairn.showcase/1`), `install` (`cairn.install/1`), `rollback` (`cairn.rollback/1`), `update` (`cairn.update/1`), `verify` (`cairn.verify/1`; `--live`: `cairn.verify-live/1`), `backup <init|run|status|restore>` (`cairn.backup-<name>/1`), `brand list` and `brand show` (`cairn.brand-list/1`, `cairn.brand-show/1`), `pack list --json` (`cairn.pack-list/1`, the packs under `packs`), `pack validate` (`cairn.pack-validate/1`), `pack outdated` (`cairn.pack-updates/1`), `pack search` (`cairn.pack-search/1`), the other `pack` commands (`cairn.pack-<command>/1`), `preset list`, `show`, `apply` and `revert` (`cairn.preset-<name>/1`), `policy` (`cairn.org-policy/1`), `compat` (`cairn.compat/1`), `guarantees` (`cairn.guarantees/1`; `journal`: `cairn.guarantees-journal/1`), `uninstall` (`cairn.uninstall/1`), `team graph` (`cairn.team-graph/1`), `workspace proof` (`cairn.proof/1`), `logs` (`cairn.logs/1`; `status`, `on`, `off`, `detailed`: `cairn.logs-status/1`; `summary`: `cairn.log-summary/1`; `path`: `cairn.logs-path/1`) and the `usage` reports (`cairn.usage-report/1`, `cairn.usage-whatif/1`, `cairn.usage-savings/1`). A failure with `--json` prints `{ "schema": "cairn.error/1", "error": { "message", "exitCode" } }`. The support bundle written by `cairn doctor --report` is `cairn.support-bundle/1`. Each line of the diagnostic journal (`~/.cairn/logs/*.jsonl`) is `cairn.event/1`: events and fields are only added, never renamed. A changed meaning bumps the number; `test/json-schema-ids.test.mjs` runs every usage line of `cairn --help` that takes `--json` and fails on an output without a schema.
- Two exceptions kept from 0.x: `cairn pack list` without `--json` prints the bare array it always printed (pass `--json` for the versioned object), and in `brand check --json` the `schema` field is the brand file's own schema (`cairn.branding/2`), as before.
- **Older Cairn, newer reader**: a script written for a newer output must treat a missing field as "not known by this Cairn".
- Exit codes keep their meaning: 0 is success; anything else is a failure, a refusal or findings at the level you asked for (`--strict`). Where a command documents a specific code (`pack outdated` returns 2 when a check failed), it keeps it.

## Hub API (`cairn.hub/1`)

- **Stable**: the resources and actions listed in the [Hub API](hub/API.md), their envelope `{ schema, resource, generatedAt, data, notes }` and the error shape `{ schema, error: { code, message } }`. Error codes keep their meaning.
- **Versioned by**: the `schema` of every answer, `cairn.hub/1` for all of 1.x. Resources and fields are added without changing it; a breaking change would be `cairn.hub/2`.
- **Security contract**: the hub binds `127.0.0.1` only, refuses other `Host` headers, and needs the per-run token (`X-Cairn-Token`) and a same-origin request for every `POST` and `PUT`. These do not loosen within 1.x.
- **Older or newer hub**: the hub UI and the hub ship together. A browser tab left open across an update may meet another schema; it says so and a reload fixes it.

## MCP server (`cairn-brain`)

- **Stable**: the tool names `brain_context`, `brain_search`, `brain_get`, `brain_ask`, `brain_new`, `brain_append`, `brain_capture`, `brain_link`, `brain_log`, `brain_digest`, `brain_handoff_write` and `brain_handoff_latest`, their arguments, and what they refuse (red privacy, secrets, writes outside the brain).
- **Versioned by**: the server reports the Cairn version in `serverInfo.version`. Within 1.x a tool keeps its name, a required argument is never added to an existing tool, and new arguments are optional.
- **Older Cairn, newer agent definition**: the tool list an older server announces has only the arguments it knows (each schema says `additionalProperties: false`, so a client that validates refuses the call). The server itself ignores an argument it does not know and answers with its own behaviour, so an agent must not rely on an argument the server did not announce.

## Pack manifest (`cairn.pack/2`) and pack artifacts

- **Stable**: the manifest fields and artifact formats in the [Extension spec](SPEC.md): `pack.json` (`cairn.pack/2`), `agents.json` (`cairn.agents/1`), skills, MCP declarations (`cairn.mcp/1`), built-ins, modes, models, presets (`cairn.preset/1`) and branding (`cairn.branding/2`), and the finding rules they produce.
- **Versioned by**: the `schema` of each file, and the pack's own `cairn` range, which says which Cairn versions it is made for. Shipped packs and packs made by `cairn pack new` on 0.x declare `<2`, so they keep loading on 1.x; packs made on 1.x declare `<2` too.
- **Older Cairn, newer pack**: a pack with a newer schema, or whose `cairn` range leaves this Cairn out, is skipped with a finding that says to update Cairn or the pack (`schema-unsupported`, `cairn-version-unsatisfied`); the other packs keep working.
- **Newer Cairn, pack made for an earlier major**: a third-party pack whose range misses this Cairn only because it ends in an earlier major (`"<1"` or `"^0.8"` on 1.x) still loads, with a `pack-range-major` warning and a fix (update the pack, or disable it if it misbehaves); `pack add`, `validate` and `enable` accept it the same way. Any other range failure (a Cairn too old for the pack, an exact pin) still skips it. Packs shipped with Cairn are never loaded this way: they must satisfy their range. An unknown manifest field is a warning and is ignored; `x-` fields are yours and always ignored. `cairn pack enable <id> --force` loads a pack outside its range on purpose.
- **Newer Cairn, older pack**: `cairn.pack/1` is migrated in memory, so an installed pack keeps working; its author runs `cairn pack migrate <folder>` to see what the current formats change and `--write` to apply it, with a backup of each file.
- **Your personal pack**: Cairn writes its `pack.json`. A range an older Cairn wrote there (`>=0.8 <1`) is raised to `>=0.8 <2` by the next `cairn install`, with a backup, so your own rules and skills keep loading on 1.0. A range you wrote yourself is never changed.

## Brains (note-v2)

- **Stable**: the note-v2 layout described in the [User guide](USER-GUIDE.md): `_brain/config.json` with `schema_version: 2`, the note frontmatter (`id`, `type`, `owner`, `privacy`, `classification` and the rest), the folders Cairn reads and writes, and the brains registry (`_brain/brains.json`, `schemaVersion: 1`).
- **Versioned by**: `schema_version` in `_brain/config.json`. A brain is your data: Cairn never changes its layout without `cairn brain migrate --apply`, which needs a clean git tree, writes a rollback manifest and can be undone with `--rollback`.
- **Older Cairn, newer brain**: the brain stays readable. Every write is refused (CLI, hub and MCP tools), and `cairn brain migrate` too (dry run included): each says to update Cairn and changes nothing. The hub's brain check and `cairn brain doctor` name it as written by a newer Cairn. A `brains.json` with a newer `schemaVersion` is refused the same way.
- **Newer Cairn, older brain**: a v1 brain keeps being read; `cairn brain migrate --to 2` shows the plan first (`--dry-run` is the default).

## Usage ledger (`~/.cairn/usage/ledger.jsonl`)

- **Stable**: one JSON object per line, with the row fields documented in [Usage sources](usage/SOURCES.md).
- **Versioned by**: no row version. Rows only gain fields.
- **Older Cairn, newer rows**: unknown fields are ignored; a line that does not parse is kept as it is and counted, never dropped. A cleanup that removes rows (`cairn usage collect` migrations) keeps a dated backup first.

## State files in the Cairn home

| File | Format | Older Cairn meets a newer file |
| --- | --- | --- |
| `packs.lock.json` | `cairn.packs-lock/1`; `x-` keys are kept | Install reports `lock-invalid`, leaves the file as it is and writes no lock until it is fixed |
| `hub/settings.json` | `hub-settings/1` | Keys and `usage` blocks it does not know are kept on every save and named in `notes` (a client still cannot send them: `PUT /api/settings` refuses unknown keys). A newer schema id it cannot read: the hub uses its defaults, says the file was probably written by a newer Cairn, and the first save keeps it as `settings.json.broken-<time>` before writing |
| `state/egress.jsonl` (the list of outbound calls) | `cairn.egress/1` per line; `state/egress-config.json` is `cairn.egress-config/1` | A line it cannot read is counted and left as it is, never shown |
| `hub/service.json` (background hub) | `cairn.hub-service/1` | Read as "not running"; the next start writes it again |
| `state/changelog.json` (release notes you have read) | `schemaVersion: 1` | Ignored if unreadable; the brief then says nothing about unread notes until `cairn changelog --mark-seen` writes it again |
| `backups/<time>/manifest.json`, `rendered/install/manifest.json` | `schemaVersion: 1`, and `cairnVersion` (the Cairn that wrote it) | A newer install manifest is read for the files it lists, with an `install-manifest-newer` warning (install plan and doctor); `cairn install --apply` replaces it only through its backup, which `cairn rollback` restores. `cairn rollback` restores a newer backup whose records it can read, with a warning, and refuses any other before changing a file |

These files belong to Cairn: edit them only through Cairn commands or the hub.

## Known gaps in 1.0

These do not behave as the rules above want yet. They are tracked and will be closed in 1.x without breaking anything listed on this page.

- The MCP server does not refuse an argument it does not know; it ignores it (see MCP server above).
