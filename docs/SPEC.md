# Cairn extension model

This is the contract for anyone who writes a pack: what a pack can contribute, how Cairn decides which pack wins, how packs are named, versioned and locked, and how organisation content stays removable. The rules are enforced by code in `core/spec/`; this page explains them.

Status: the spec modules ship first; wiring them into `cairn install`, `cairn lint` and `cairn doctor` comes next. Until then, a rule listed here can be one that is not enforced yet.

## Packs

A pack is a folder with a `pack.json` and the files it contributes.

```json
{
  "schema": "cairn.pack/2",
  "name": "example-org",
  "version": "0.3.0",
  "cairn": ">=0.6 <1",
  "layer": "org",
  "title": "Example organisation",
  "description": "Tools and templates for the Example organisation.",
  "defaultEnabled": false,
  "distribution": "internal",
  "requires": { "packs": { "creative": "^1" } },
  "identity": { "terms": ["example-org", "exampleworks"] },
  "contributes": { "agents": "agents.json", "skills": "skills/", "templates": "templates/" }
}
```

| Field | Required | Meaning |
|---|---|---|
| `schema` | yes (`cairn.pack/2`) | Manifest version. A manifest without it is read as `cairn.pack/1` and upgraded in memory. |
| `name` | yes | The pack id; must equal the folder name (see Identifiers). |
| `version` | yes | Semantic version `x.y.z`. |
| `cairn` | no | Range of Cairn versions the pack works with. If this Cairn is outside it, the pack is skipped. |
| `layer` | no | A claim only, checked against the derived layer (see Layers). |
| `title`, `description` | no | Shown in the hub; at most 60 and 200 characters. |
| `defaultEnabled` | no | `false` makes the pack opt-in. |
| `distribution` | no | `public` or `internal`. |
| `requires` | no | Packs this pack needs (see Dependencies). |
| `identity.terms` | org packs | Words that identify the organisation, for the leak guard. |
| `contributes` | no | Kind to path (see Kinds). |
| `x-*` | no | Extension fields: kept and ignored everywhere. |

Other fields get a warning and are ignored.

## Kinds

Every `contributes` key must name a kind from the protected registry (`core/spec/kinds.mjs`). Each kind has a versioned schema, a load class and the layers that may contribute it.

| Key | Kind | Schema | Form | Loaded | Layers |
|---|---|---|---|---|---|
| `instructions` | instructions | `cairn.instructions/1` | file `*.md` | always | core, org, contribution, personal |
| `agents` | agent | `cairn.agents/1` | file `*.json` or folder of `*.json` | on dispatch; roster line always | core, org, contribution |
| `skills` | skill | `cairn.skill/1` | file `SKILL.md` or folder of `<name>/SKILL.md` | on demand | core, org, contribution, personal |
| `mcp` | mcp | `cairn.mcp/1` | file or folder of `*.json` | tool config only | core, org, contribution, personal |
| `builtins` | builtins | `cairn.builtins/1` | file or folder of `*.json` | roster line | core, org, contribution, personal |
| `templates` | template | `cairn.template/1` | folder of `<name>/template.json` | on demand, never rendered | core, org, contribution, personal |
| `branding` | branding | `cairn.branding/1` | folder with `brand.json` | on demand, never rendered | core, org, contribution, personal |
| `presets` | preset | `cairn.preset/1` | file or folder of `*.json` | never | core, org, contribution |
| `connections` | connection | `cairn.connection/1` | file or folder of `*.json` | never (CLI, doctor, hub) | core, org, contribution |
| `notes` | note | `cairn.note/1` | folder of `*.md` | never | personal |

Rules:
- A folder path ends with `/`; a file path does not. Paths are relative, use `/`, and stay inside the pack.
- JSON files carry their schema in a `schema` field on the file, not on each entry. Markdown kinds have an implicit schema.
- Templates, branding, presets, connections and notes are never rendered into tool files and never loaded into context by default.
- A `branding` folder holds `brand.json` (`{ name, colors, fonts, logos, voice }`) and `sources.md` (provenance), plus optional `theme/` and `assets/` for redistribution-cleared material only; `core/packs.mjs` exposes it as `packBranding`/`selectedBranding` for an agent such as `presenter` to load when the contributing pack is enabled.
- **Reserved kinds** are named for planned features and are not loaded: `agent-overlay`, `agent-declare`, `workflow`, `rule`, `check`, `note-template`, `note-type`. Declaring one gives a warning. `note-template` is the brain's note template; `template` is the creative template above.
- **Refused kinds** run code and are never loaded from a pack until pack sources can be pinned: `hook`, `connector`. Declaring one is an error and the pack is skipped.
- An unknown kind gives a warning and is not loaded.

## Layers

Precedence order, earliest first:

1. **core**: packs shipped by Cairn (`brain-skill`, `team`, `creative`).
2. **org**: organisation packs, listed in the protected `core/spec/org-packs.json`.
3. **contribution**: any other pack (community packs, packs from other sources).
4. **personal**: your own pack in `~/.cairn/packs/personal`, built from accepted improvements.
5. **project**: the project's brain note; nothing is committed in work repositories.

**The layer is derived, never declared.** Cairn computes it from the protected lists and from where the pack was read: only a pack read from the Cairn repository can be core or org, and only `~/.cairn/packs/personal` is personal. The `layer` field in `pack.json` is a claim: if it differs, lint reports `pack-layer-claim` (an error for CI) and the claim is ignored. A pack that claims `core` gains nothing. `organization` is accepted as an alias of `org`; the old values `team` and `skill` are read as `core` in `cairn.pack/1` manifests only.

## Precedence and collisions

A later layer may add artifacts; it never replaces one shipped by an earlier layer.

- **Different layers, same kind and name**: the earlier layer wins; the later copy is skipped with a warning naming both packs.
- **Same layer, same kind and name**: refused. `cairn pack enable` refuses and names both packs and the artifact. If both are already enabled (config edited by hand), the later pack id of the two is skipped whole at render and reported (`collision-same-layer`, error); the other keeps loading. Collisions are checked for agent names, skill names (case-insensitive) and MCP server names.
- Templates, presets and connections use qualified ids (below), so they cannot collide.
- Variation of another layer's artifact goes through template `extends` (and, later, overlays), never by reusing its name.

## Identifiers

- **Pack id**: kebab-case, 3 to 32 characters, matching `^[a-z][a-z0-9-]{1,30}[a-z0-9]$`, no `--`.
- **Reserved ids**: `all`, `builtin`, `cairn`, `contribution`, `core`, `draft`, `harness`, `local`, `none`, `org`, `organization`, `personal`, `project`, and anything starting with `x-`. Only Cairn itself uses `personal`, for the user layer.
- **Artifact names**: kebab-case, at most 64 characters.
- **Qualified ids**: `<pack>:<name>`, for example `example-org:slides` or `personal:my-deck`. Template `extends` may add a range: `creative:slides-base@^1`. Moving a pack to another source never changes its id or its qualified ids.

## Versioning

- Every file format has a schema id `cairn.<name>/<major>`. A major changes only for a breaking change.
- Cairn reads the current major and the previous one, upgrading old files in memory (`core/spec/migrate/`). `cairn update` and `cairn pack migrate --write` rewrite files after a byte-exact backup (`<file>.backup-<UTC stamp>`); the writer refuses when the file changed since it was planned or the backup already exists.
- A pack with a newer schema than this Cairn reads, or whose `cairn` range is not satisfied, is skipped with a finding (fail closed).
- Version ranges: comparators `>=`, `>`, `<=`, `<`, `=`, `^`, `~`, partial versions (`1`, `0.3`), space for "and", `||` for "or", `*` for any.

## Dependencies

`"requires": { "packs": { "<pack id>": "<range>" } }`

- Enabling a pack previews and enables the packs it requires, requirements first.
- Disabling a pack is refused while an enabled pack requires it.
- At render, a pack is skipped (and reported) when a requirement is missing, disabled, of the wrong version, in a cycle, or itself skipped. Enabled pack names that do not exist are reported.
- A pack may require packs of its own layer or earlier layers. **Core packs never require an org pack** (`core-depends-on-org`), nor any non-core pack.
- One bad pack never breaks the others: an unreadable manifest, an unreadable `agents.json`, an invalid MCP declaration, a roster line that fails its scans, a built-in entry that fails its checks, a refused kind, an unsatisfied `cairn` range, a collision within a layer and an unmet requirement each skip that pack with a finding. `cairn check`, `cairn doctor` and the `warnings` of `cairn install` list every skipped pack (`pack-skipped`) and why.

## Protected names

Only the `team` pack may define the agent `coach` and the skill `proposal-review`. Another pack that defines either is skipped at render (`coach-protected`) and lint reports an error; so does a personal skill with that name, a personal agent `coach`, or an overlay that targets the coach. The personal skill is not rendered; the check says so.

## Personal pack and the user layer

- `~/.cairn/packs/personal` counts as present when it has content of any kind the personal layer allows (instructions, skills, MCP declarations, built-ins, templates, notes), not only the kinds adapters render today.
- `cairn install --apply` gives it a `pack.json` (`cairn.pack/2`, layer `personal`) when it has none, and migrates a `cairn.pack/1` one; both go through the install backup, so `cairn rollback` restores them. An unusable `pack.json` is left as it is, reported, and the pack is not locked.
- The user layer can be switched off: `cairn config set personal.enabled false` (every render, check, budget and install then leaves the personal pack out), or `cairn doctor --disable-user-layer` for a one-off re-render that lists the rendered files that would change. Neither touches the pack's files.

## Names, identity and protected names

- Agent and skill names are kebab-case ASCII (`^[a-z0-9]+(-[a-z0-9]+)*$`). A pack with an agent or skill folder that breaks the grammar (`Developer`, `coach.`, a Cyrillic look-alike, a zero-width character) is skipped with an error finding; nothing is compared loosely.
- Every collision and protected-name check uses a canonical key: NFKC, format, control and combining characters removed, Unicode hyphens read as `-`, lower case, trailing dots and spaces dropped (Windows ignores them). It applies to agents, skills and MCP server names, in packs, in the personal pack and in lint.
- A skill's identity is its folder: the frontmatter `name` must equal the folder, in packs and in the personal pack. A mismatch skips the pack (personal: the skill is not rendered), so a skill cannot be installed under one name and called another.
- `cairn pack disable team` is refused: the team pack owns the coordinator, the base instructions and the protected names.

## Finding rules

Pack findings appear in `cairn check` (`check: packs`), `cairn doctor` and the `warnings` of `cairn install`. Severities are `error`, `warn` and `info`.

| Rule | Severity | Meaning |
|---|---|---|
| `pack-layer-claim` | error | `pack.json` claims a layer other than the derived one; the claim is ignored |
| `pack-skipped` | warn | The pack is not rendered; one summary per skipped pack, with the rules that caused it |
| `pack-unknown` | warn | The config enables a name that is not an installed pack; nothing loads for it |
| `pack-artifact` | error | An unreadable or invalid file in the pack (agents, skills, MCP declaration, roster line, agent or skill name); the pack is skipped |
| `requires-disabled`, `requires-missing`, `requires-version`, `requires-cycle`, `requires-later-layer` | error | A requirement is not met; the pack is skipped |
| `requires-skipped` | error | A required pack was itself skipped |
| `collision-cross-layer` | warn | Same name in two layers: the earlier layer wins, the later copy is skipped |
| `collision-same-layer` | error | Same name in one layer: the later pack id is skipped whole; `pack enable` refuses |
| `coach-protected` | error | A pack, personal skill, personal agent or overlay uses a protected name; the pack is skipped |
| `builtins-invalid` | error | A built-in agent entry fails its checks; the pack is skipped |
| `config-packs-invalid` | error | The `packs` setting is not an array of names; the defaults apply |
| `personal-manifest-invalid` | warn | The personal `pack.json` is unusable (or could not be read); it is left as it is and the pack is not locked |
| `personal-manifest-link-refused`, `lock-link-refused` | warn | The personal pack or the lock path is, or sits below, a link; nothing is written through it |
| `personal-pack-unreadable` | warn | A kind in the personal pack is the wrong type (a file where a folder belongs) or unreadable; that kind is left out |
| `lock-conflict` | warn | A locked id has another source; the existing entry is kept |
| `lock-invalid` | error | `packs.lock.json` is not valid; it is never overwritten |
## Lock file

`~/.cairn/packs.lock.json` records where each installed pack came from:

```json
{
  "schema": "cairn.packs-lock/1",
  "packs": [
    { "id": "team", "source": "repo:packs/team", "version": "0.1.0", "sha256": "<64 hex>", "layer": "core" }
  ]
}
```

- One source per id and one id per source. Changing a pack's source needs an explicit replacement.
- Sources: `repo:<path>` (the Cairn repository), `home:<path>` (the Cairn home). `git+https:` and `https:` are reserved for `cairn pack add`; URLs with credentials are refused and never echoed.
- `sha256` is the pack's content hash. Pinning external sources is not a guardrail yet: it arrives with `cairn pack add`.
- `cairn install --apply` writes and refreshes the lock for the enabled packs that load (and the personal pack when it is on), through the install plan: a dry run lists it, the backup covers it and `cairn rollback` undoes it. Entries for packs that are no longer enabled are removed; entries with another source are kept. The result's `lock` says `created`, `updated`, `unchanged` or `skipped` and lists `drifted` packs (content changed since the last install). An invalid lock file is left as it is and reported (`lock-invalid`); a different source for a locked id is refused and the entry kept (`lock-conflict`). `cairn doctor` reports `pack-lock-drift` and `pack-unlocked` (info) and `lock-invalid` (error).

## Content hash

The sha256 over the files sorted by path, each fed as `path\0content\0`. Text is normalised first: BOM removed, line endings to LF, trailing spaces and tabs removed from each line, trailing blank lines removed, one final newline. Files containing a NUL byte are hashed as raw bytes. Symbolic links, `.git` and `node_modules` are not hashed and are listed.

## Leak guard

Organisation content stays inside its org pack, so the public edition of Cairn is "delete the org pack".

- Terms are each org pack's id plus its `identity.terms`; the guard itself names no organisation.
- Every tracked or new (not ignored) file outside the org packs is searched, case-insensitively, including file paths. Binary files are skipped and listed.
- Exceptions live in the protected `leak-allowlist.json`: `{path, term, reason, cut, max?}`. `path` is a path or simple glob, `term` a term or `*`, `cut` is what the public cut does with the file (`rewrite` or `delete`), and `max` caps how many occurrences the entry covers. Entries that no longer match are reported as stale.
- Prefer a neutral example (`example-org`) over an allowlist entry.
- `cairn lint` applies the rule `org-term-outside-org-pack` to every non-org pack under `packs/` (an error). `cairn lint --leak-guard` scans the whole repository the same way; it becomes part of the default lint once the findings outside `packs/` are cleaned up.

## Contributing a pack

Community packs arrive by pull request to the Cairn repository until `cairn pack add` exists.

1. Create `packs/<id>/pack.json` with `"schema": "cairn.pack/2"` and only the kinds you need.
2. Run `npm test`, `npm run lint` and `node cli/bin/cairn.mjs check --strict`.
3. Open a pull request. Code owners review everything under `packs/`, `adapters/`, `core/spec/`, `evals/`, `ci/`, `hub/`, `.github/` and `leak-allowlist.json`. Nothing merges automatically during the pilot.

Your pack is a contribution-layer pack: it can add agents, skills, templates and the other kinds above, and it cannot replace what core or org packs ship.
