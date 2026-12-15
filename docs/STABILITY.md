# What Cairn 1.0 keeps stable

From 1.0, Cairn follows [Semantic Versioning](https://semver.org) for what this page lists. Within 1.x, a minor or patch release never removes or renames anything listed here, and never changes what an existing value means. It may add things: new commands, flags, fields, keys, tools and resources. Breaking one of these promises needs Cairn 2.0.

Anything not listed here is internal and may change in any release: module paths under `core/`, files under `~/.cairn/cache/`, the hub's UI markup and styles, log text, and the wording of human-readable output (read `--json` instead).

Each section says what is stable, how it is versioned, and what happens when an **older** Cairn meets data written by a **newer** one (for example after going back to an older installer). Gaps that 1.0 does not close yet are listed at the end.

## The rules that apply everywhere

- **Additive within a major.** New fields and keys can appear in any 1.x release. Readers of Cairn's files and outputs (scripts, the hub UI, your own tools) must ignore what they do not know.
- **Versioned when the meaning changes.** A format that carries a schema id (`cairn.<kind>/<n>`, `schema_version`, `schemaVersion`) changes its number only when old readers would misread the data. Where Cairn has changed a number so far (pack manifest `cairn.pack/1` to `/2`, branding `/1` to `/2`, brain layout 1 to 2), it still reads the previous one and migrates it, in memory or with a backup; a later change will do the same.
- **Fail closed on the unknown, never silently.** When Cairn meets a schema number newer than it knows, it does not guess: it skips or refuses that one thing, keeps the file as it is, and says "update Cairn". It never rewrites newer data down to the format it knows.
- **Nothing is lost on the way back.** When Cairn must replace a file it cannot read, it keeps a copy next to it first.

## Deprecation policy

- Something public is removed only in a major release.
- Before that, it is marked deprecated for at least one minor release: the `CHANGELOG.md` entry says so under **Compatibility**, and Cairn prints a warning where it is used (stderr for the CLI, a `notes` entry for the hub API, a finding in `cairn doctor` for files and packs).
- A deprecated thing keeps working, unchanged, until the major release that removes it.
- Every release states under **Compatibility** whether going back to the previous version is safe, and what to undo by hand if it is not.

## Cairn configuration (`~/.cairn/config.json`)

- **Stable**: the keys Cairn commands and the hub write (see the [User guide](USER-GUIDE.md)): `vault`, `activeBrain`, `brainsFolder`, `packs`, `enabledPacks`, `packCompat`, `personal.enabled`, `models`, `preset`, `ignoredTools`, `preferences`, `backup` and `passthrough`.
- **Versioned by**: no schema number. The file only grows: a key keeps its name and meaning for the whole major.
- **Older Cairn, newer file**: unknown keys are kept as they are and ignored, and they survive a save by `cairn config set` or the hub. Cairn 0.12 and older refuse a key they do not know ("Unknown config key"); to go back to one of them, remove the newer keys by hand (each release's Compatibility notes name them).

## `--json` outputs

- **Stable**: the field names and meaning of the `--json` output of every documented command. Fields can be added.
- **Versioned by**: a `schema` field (`cairn.<name>/<n>`) on the outputs that have one: `brief` (`cairn.brief/1`), `usage report` (`cairn.usage-report/1`), `usage whatif` (`cairn.usage-whatif/1`), `usage savings` (`cairn.usage-savings/1`), `team graph` (`cairn.team-graph/1`), `audit` (`cairn.audit/1`), `setup` (`cairn.setup/1`), `pack search` (`cairn.pack-search/1`), `pack outdated` (`cairn.pack-updates/1`) and `statusline` (`cairn.statusline/1`); the support bundle written by `cairn doctor --report` is `cairn.support-bundle/1`. A changed meaning bumps the number.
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
- **Older Cairn, newer pack**: a pack with a newer schema, or whose `cairn` range leaves this Cairn out, is skipped with a finding that says to update Cairn or the pack (`schema-unsupported`, `cairn-version-unsatisfied`); the other packs keep working. An unknown manifest field is a warning and is ignored; `x-` fields are yours and always ignored. `cairn pack enable <id> --force` loads a pack outside its range on purpose.
- **Newer Cairn, older pack**: `cairn.pack/1` is migrated in memory; `cairn pack migrate --write` rewrites it with a backup.
- **Your personal pack**: Cairn writes its `pack.json`. A range an older Cairn wrote there (`>=0.8 <1`) is raised to `>=0.8 <2` by the next `cairn install`, with a backup, so your own rules and skills keep loading on 1.0. A range you wrote yourself is never changed.

## Brains (note-v2)

- **Stable**: the note-v2 layout described in the [User guide](USER-GUIDE.md): `_brain/config.json` with `schema_version: 2`, the note frontmatter (`id`, `type`, `owner`, `privacy`, `classification` and the rest), the folders Cairn reads and writes, and the brains registry (`_brain/brains.json`, `schemaVersion: 1`).
- **Versioned by**: `schema_version` in `_brain/config.json`. A brain is your data: Cairn never changes its layout without `cairn brain migrate --apply`, which needs a clean git tree, writes a rollback manifest and can be undone with `--rollback`.
- **Older Cairn, newer brain**: `cairn brain migrate` refuses a brain whose `schema_version` is newer than it knows (dry run included), says to update Cairn and changes nothing.
- **Newer Cairn, older brain**: a v1 brain keeps being read; `cairn brain migrate --to 2` shows the plan first (`--dry-run` is the default).

## Usage ledger (`~/.cairn/usage/ledger.jsonl`)

- **Stable**: one JSON object per line, with the row fields documented in [Usage sources](usage/SOURCES.md).
- **Versioned by**: no row version. Rows only gain fields.
- **Older Cairn, newer rows**: unknown fields are ignored; a line that does not parse is kept as it is and counted, never dropped. A cleanup that removes rows (`cairn usage collect` migrations) keeps a dated backup first.

## State files in the Cairn home

| File | Format | Older Cairn meets a newer file |
| --- | --- | --- |
| `packs.lock.json` | `cairn.packs-lock/1`; `x-` keys are kept | Install reports `lock-invalid`, leaves the file as it is and writes no lock until it is fixed |
| `hub/settings.json` | `hub-settings/1` | The hub uses its defaults and says so in `notes`; the first save keeps the unreadable file as `settings.json.broken-<time>` before writing |
| `hub/service.json` (background hub) | `cairn.hub-service/1` | Read as "not running"; the next start writes it again |
| `state/changelog.json` (release notes you have read) | `schemaVersion: 1` | Ignored if unreadable; the brief then says nothing about unread notes until `cairn changelog --mark-seen` writes it again |
| `backups/<time>/manifest.json`, `rendered/install/manifest.json` | `schemaVersion: 1` | `cairn rollback` restores the files a backup lists (the version is not checked yet, see below) |

These files belong to Cairn: edit them only through Cairn commands or the hub.

## Known gaps in 1.0

These do not behave as the rules above want yet. They are tracked and will be closed in 1.x without breaking anything listed on this page.

- The hub's brain check reports a brain with a newer `schema_version` as an older layout (`VAULT_NOT_V2`, "run cairn brain migrate"), and the MCP write tools do not refuse it. `cairn brain migrate` itself refuses, so following the advice changes nothing.
- A `brains.json` with another `schemaVersion` is refused with "Unsupported brains registry", without saying whether it is newer or older.
- `doctor`, `check`, `service status`, `changelog` and `pack list` print `--json` without a `schema` id.
- The install manifest's `schemaVersion` is not checked when a backup is read.
- The MCP server does not refuse an argument it does not know; it ignores it (see MCP server above).
- Hub settings refuse unknown keys instead of keeping them: after going back to an older Cairn, its first save replaces the newer settings (the newer file is kept as a backup).
