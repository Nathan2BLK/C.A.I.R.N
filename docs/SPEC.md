# Cairn extension model

This is the contract for anyone who writes a pack: what a pack can contribute, how Cairn decides which pack wins, how packs are named, versioned and locked, and how organisation content stays removable. The rules are enforced by code in `core/spec/`; this page explains them.

Status: since 0.9.0 the spec modules are wired into `cairn install`, `cairn lint` and `cairn doctor`. Kinds marked as reserved below are named for planned features and are not loaded yet.

## Packs

A pack is a folder with a `pack.json` and the files it contributes.

```json
{
  "schema": "cairn.pack/2",
  "name": "example-org",
  "version": "0.3.0",
  "cairn": ">=0.6 <2",
  "layer": "org",
  "title": "Example organisation",
  "description": "Tools and templates for the Example organisation.",
  "defaultEnabled": false,
  "distribution": "internal",
  "requires": { "packs": { "creative": "^1" } },
  "identity": { "terms": ["example-org", "exampleworks"] },
  "contributes": { "agents": "agents.json", "skills": "skills/", "modes": "modes.json", "templates": "templates/" }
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
| `requires` | no | Packs (see Dependencies) and engines (see Engines) this pack needs. |
| `identity.terms` | org packs | Words that identify the organisation, for the leak guard. |
| `contributes` | no | Kind to path (see Kinds). |
| `modules`, `profiles` | no | Optional parts of the pack a person can leave out, and named sets of them (see Modules). |
| `x-*` | no | Extension fields: kept and ignored everywhere. |

Other fields get a warning and are ignored.

## Modules

> Early feature `pack-modules` (Cairn 1.3). `cairn pack validate` and `cairn pack card` always check and show modules; choosing them needs the switch. While it is off, a pack is whole. The format may still change until 1.3.0.

One pack can serve people with different jobs without being split. A module names parts of the pack that go together; each person turns it on or off. **A part no module names is the base of the pack and is always there**, and so are its instructions, models, branding, presets, templates and built-in agents.

```json
{
  "modules": {
    "boats": { "title": "Boats", "description": "For people who look after the boats.", "agents": ["boat-keeper"], "skills": ["tie-knots"], "modes": ["BOAT_TASK"] },
    "maps": { "title": "Maps", "description": "For people who draw maps.", "default": false, "agents": ["map-maker"], "mcp": ["map-server"], "recipes": ["count-rows"] }
  },
  "profiles": {
    "keeper": { "title": "Boat keeper", "modules": ["boats"] },
    "everything": { "title": "Everything", "modules": ["boats", "maps"] }
  }
}
```

| Rule | Why |
|---|---|
| A module lists names under `agents`, `skills`, `modes`, `mcp` (server names) and `recipes`; every name must exist in the pack | A typo never hides a part in silence |
| `title` (at most 60 characters) and `description` (at most 200) are required | People choose from these words |
| `default` is `true` when absent; `false` leaves the module off until the person turns it on | Adding modules to a pack people already use takes nothing away |
| A part is in one module at most, and there are at most 12 modules and 8 profiles | A choice stays readable |
| A module cannot hold a module, depend on another or carry a condition or a script | What is on can be read at a glance |
| An agent that a mode's `flow` has a step for is in the module of that mode, or in the base | A mode never loses a step |

- **The choice belongs to the person**: `packChoices.<pack>.modules` in `~/.cairn/config.json`, true or false for each module they decided on. It survives updates. A module they never touched follows `default`, also when a new version brings it.
- **A module that is off is not there**: its parts are not rendered, take no words and claim no name, so they cannot clash with another pack. When a loaded mode still mentions one of its agents, the coordinator is told that agent is off.
- **Checks cover the whole pack**, off modules included: the pin, `cairn pack validate`, `card`, `review`, the protected names and what an update adds.
- **Refused changes**: turning off a module when a mode of another pack has a step for one of its agents; turning one on when it clashes with another enabled pack; anything the organisation policy forbids. A policy that requires a pack does not lock its modules: what everyone must have goes in the base.
- **Older Cairn**: a version before 1.3 ignores both fields and turns the whole pack on. The pack stays usable; ask for `"cairn": ">=1.3"` only when that is a problem (`module-old-cairn`).

| Command | Does |
|---|---|
| `cairn pack modules <pack> [--json]` | Each module: on or off, what it brings, its words, and the profiles |
| `cairn pack module <pack> <module> on\|off [--dry-run]` | Turns one on or off |
| `cairn pack profile <pack> <profile \| default> [--dry-run]` | Sets every module as the profile says; `default` follows the author again |

## Kinds

Every `contributes` key must name a kind from the protected registry (`core/spec/kinds.mjs`). Each kind has a versioned schema, a load class and the layers that may contribute it.

| Key | Kind | Schema | Form | Loaded | Layers |
|---|---|---|---|---|---|
| `instructions` | instructions | `cairn.instructions/1` | file `*.md` | always | core, org, contribution, personal |
| `agents` | agent | `cairn.agents/1` | file `*.json` or folder of `*.json` | on dispatch; roster line always | core, org, contribution |
| `skills` | skill | `cairn.skill/1` | file `SKILL.md` or folder of `<name>/SKILL.md` | on demand | core, org, contribution, personal |
| `mcp` | mcp | `cairn.mcp/1` | file or folder of `*.json` | tool config only | core, org, contribution, personal |
| `builtins` | builtins | `cairn.builtins/1` | file or folder of `*.json` | roster line | core, org, contribution, personal |
| `modes` | modes | `cairn.modes/1` | file `*.json` | always, in the coordinator | core, org, contribution |
| `templates` | template | `cairn.template/1` | folder of `<name>/template.json` | on demand, never rendered | core, org, contribution, personal |
| `branding` | branding | `cairn.branding/2` | folder with `brand.json` | on demand, never rendered | core, org, contribution, personal |
| `presets` | preset | `cairn.preset/1` | file or folder of `*.json` | never | core, org, contribution |
| `models` | models | `cairn.models/1` | file `*.json` | config only (the `model` key adapters render) | core, org, contribution |
| `connections` | connection | `cairn.connection/1` | file or folder of `*.json` | never (CLI, doctor, hub) | core, org, contribution |
| `brain` | brain | `cairn.brain/1` | folder holding `_brain/config.json` (one Cairn brain) | as search results, like any brain | core, org, contribution, personal |
| `recipes` | recipe | `cairn.recipe/1` | folder of `*.json` | on demand, run by Cairn (see Recipes) | core, org, contribution |
| `notes` | note | `cairn.note/1` | folder of `*.md` | never | personal |

Rules:
- A folder path ends with `/`; a file path does not. Paths are relative, use `/`, and stay inside the pack.
- JSON files carry their schema in a `schema` field on the file, not on each entry. Markdown kinds have an implicit schema.
- Templates, branding, presets, connections and notes are never rendered into tool files and never loaded into context by default.
- A `branding` folder holds `brand.json` and `sources.md` (provenance), plus optional `theme/` and `assets/` for redistribution-cleared material only. A `brand.json` without a `schema` is `cairn.branding/1` and stays valid; see Branding.
- A `models` file adds model catalogues, tier sets and tier presets (see Model catalogues). Nothing of it reaches a model's context; it only decides the `model` key of rendered agents.
- A `brain` folder is a Cairn brain that comes with the pack: installing the pack registers it read-only (kind `pack`, kept by Cairn), updating the pack updates it, removing the pack removes it. It is edited in the pack's own repository. A brain the user registered themselves with the same `vault_id` wins, so a working copy is never opened twice. Its notes count in the pack's file limits.
- A `modes` file adds modes to the coordinator (see Coordinator modes). Its lines are loaded on every turn, like roster lines, and count in the budgets.
- **Reserved kinds** are named for planned features and are not loaded: `agent-overlay`, `agent-declare`, `workflow`, `rule`, `check`, `note-template`, `note-type`. Declaring one gives a warning. `note-template` is the brain's note template; `template` is the creative template above.
- **Refused kinds** run code and are never loaded from a pack: `hook`, `connector`. Pinning (see External packs) proves what was added, not that it is safe to execute. Declaring one is an error and the pack is skipped.
- An unknown kind gives a warning and is not loaded.

## Layers

Precedence order, earliest first:

1. **core**: packs shipped by Cairn (`core`, `dev`, `creative`, `brain-skill`, `cairn-deck`).
2. **org**: organisation packs, listed in the protected `core/spec/org-packs.json`.
3. **contribution**: any other pack: community packs in the Cairn repository and every external pack added with `cairn pack add`.
4. **personal**: your own pack in `~/.cairn/packs/personal`, built from accepted improvements.
5. **project**: the project's brain note; nothing is committed in work repositories.

**The layer is derived, never declared.** Cairn computes it from the protected lists and from where the pack was read: only a pack read from the Cairn repository can be core or org, and only `~/.cairn/packs/personal` is personal. The `layer` field in `pack.json` is a claim: if it differs, lint reports `pack-layer-claim` (an error for CI) and the claim is ignored. A pack that claims `core` gains nothing. `organization` is accepted as an alias of `org`; the old values `team` and `skill` are read as `core` in `cairn.pack/1` manifests only.

## Precedence and collisions

A later layer may add artifacts; it never replaces one shipped by an earlier layer.

- **Different layers, same kind and name**: the earlier layer wins; the later copy is skipped with a warning naming both packs.
- **Same layer, same kind and name**: refused. `cairn pack enable` refuses and names both packs and the artifact. If both are already enabled (config edited by hand), the later pack id of the two is skipped whole at render and reported (`collision-same-layer`, error); the other keeps loading. Collisions are checked for agent names, skill names (case-insensitive), MCP server names and coordinator mode names.
- Templates, presets and connections use qualified ids (below), so they cannot collide.
- Variation of another layer's artifact goes through template `extends` (and, later, overlays), never by reusing its name.

## Identifiers

- **Pack id**: kebab-case, 3 to 32 characters, matching `^[a-z][a-z0-9-]{1,30}[a-z0-9]$`, no `--`.
- **Reserved ids**: `all`, `builtin`, `cairn`, `contribution`, `core`, `draft`, `harness`, `local`, `none`, `org`, `organization`, `personal`, `project`, `team`, and anything starting with `x-`. Only Cairn itself uses `personal`, for the user layer, and `core`, for the base pack: a pack is `core` only when it is read from the Cairn repository, so an external pack or a folder in the Cairn home with that name is refused. `team` is the id of the pack that `core`, `dev` and `creative` replaced; it stays reserved so that an old config can never enable another pack by accident.
- **Artifact names**: kebab-case, at most 64 characters.
- **Qualified ids**: `<pack>:<name>`, for example `example-org:slides` or `personal:my-deck`. Template `extends` may add a range: `creative:slides-base@^1`. Moving a pack to another source never changes its id or its qualified ids.

## Versioning

What stays stable across 1.x, for these formats and for the CLI, the hub API and the MCP tools, is in [What Cairn 1.0 keeps stable](STABILITY.md).

- Every file format has a schema id `cairn.<name>/<major>`. A major changes only for a breaking change.
- Cairn reads the current major and the previous one, upgrading old files in memory (`core/spec/migrate/`). `cairn update` and `cairn pack migrate <folder> --write` rewrite files after a byte-exact backup (`<file>.backup-<UTC stamp>`); the writer refuses when the file changed since it was planned or the backup already exists.
- A pack with a newer schema than this Cairn reads, or whose `cairn` range is not satisfied, is skipped with a finding (fail closed).
- **Cairn compatibility** is the top-level `cairn` range (`"cairn": ">=0.11 <0.13"`). Absent means any Cairn for a shipped pack; an external pack must declare it (`pack-cairn-range`), and `cairn pack new` writes this minor up to the next major (a pack made on 0.x accepts 1.x: below 2). Outside the range:
  - `cairn pack validate`, `cairn pack add` and `cairn pack update` refuse the pack (`cairn-version-unsatisfied`, error) and install nothing; an update keeps the version already installed.
  - `cairn pack enable` refuses it and says what to do. `cairn pack enable <id> --force` enables it anyway: the config records `"packCompat": {"<id>": "<pack version>"}` and the pack loads with a `cairn-version-forced` warning. The override holds only for that pack version and only when the range is the one reason the pack cannot load; a new version of the pack, or any other error, skips it again. Disabling the pack removes the override. `--force` is accepted by `pack enable` only.
  - `cairn pack list` marks the pack `incompatible` (and `forced` when overridden) and prints a warning for each enabled one; `cairn doctor` reports `cairn-version-unsatisfied` (with `pack-skipped`) or `cairn-version-forced`, each with a `fix`.
  - **Earlier major** (`pack-range-major`): an external pack whose range misses this Cairn only because the range ends in an earlier major (`"<1"`, `">=0.8 <1"` or `"^0.8"` on 1.x; every lower bound holds) is not skipped. It loads with a `pack-range-major` warning and a `fix`; `pack add`, `validate` and `enable` accept it with that warning (`--strict` fails on it), and `cairn pack list` marks it `rangeMajor`. A range that leaves out an older Cairn, or an exact pin, still fails as above. Packs of the Cairn repository never get this tolerance: they must satisfy their range.
- Version ranges: comparators `>=`, `>`, `<=`, `<`, `=`, `^`, `~`, partial versions (`1`, `0.3`), space for "and", `||` for "or", `*` for any.

## Dependencies

`"requires": { "packs": { "<pack id>": "<range>" } }`

`requires` holds `packs` (below) and `engines` (external tools, see Engines). Only `requires.packs` decides whether a pack loads.

- Enabling a pack previews and enables the packs it requires, requirements first.
- Disabling a pack is refused while an enabled pack requires it.
- At render, a pack is skipped (and reported) when a requirement is missing, disabled, of the wrong version, in a cycle, or itself skipped. Enabled pack names that do not exist are reported.
- A pack may require packs of its own layer or earlier layers. **Core packs never require an org pack** (`core-depends-on-org`), nor any non-core pack.
- One bad pack never breaks the others: an unreadable manifest, an unreadable `agents.json`, an invalid MCP declaration, a roster line that fails its scans, an invalid modes file, a built-in entry that fails its checks, a refused kind, an unsatisfied `cairn` range, a collision within a layer and an unmet requirement each skip that pack with a finding. `cairn check`, `cairn doctor` and the `warnings` of `cairn install` list every skipped pack (`pack-skipped`) and why.

## The base pack

`core` is the base pack: the coordinator, the brain keeper, the researcher and the coach, the base instructions and the session skills. It is always on.

- It is part of every selection, even when the `packs` list in the config leaves it out, and `cairn pack disable core` is refused. Every other shipped pack with agents requires it.
- `dev` (planner, developer, qa, committer, docs keeper and the development skills) is enabled by default. `creative` (the presenter and the branding skill), `manager` (skills for people managers) and `life` (skills for a personal life brain, requires `brain-skill`) are opt-in. A profile that does not write code can disable `dev`: the coordinator then carries no development agent, mode or rule.
- These three packs replace the former `team` pack. A config that still lists `team` is read as `core`, `dev` and `creative`, so nothing that was installed disappears; `cairn check` and `cairn doctor` say so once (`pack-renamed`, info), and the next `cairn pack enable` or `disable` writes the new names. `cairn pack info team` and `cairn pack enable team` answer with the new names.

## Coordinator modes

The coordinator classifies every request as exactly one mode and routes it. Modes are pack data, so a pack that is off contributes none: `core` ships `ANSWER` and `ANALYSIS`, `dev` ships `DOCS_ONLY`, `IMPLEMENT`, `VALIDATE` and `RELEASE`, `creative` ships `PRESENT`, `manager` ships `MANAGE`.

```json
{
  "schema": "cairn.modes/1",
  "modes": [
    {
      "name": "IMPLEMENT",
      "route": "planner if needed, then developer; add qa according to risk.",
      "rules": ["Limit the developer and qa repair loop to 2 iterations per slice, then go back to planner."]
    }
  ]
}
```

| Field | Required | Meaning |
|---|---|---|
| `name` | yes | UPPER_SNAKE: letters, digits and underscores, 3 to 24 characters, starting with a letter. Unique across the enabled packs. |
| `route` | yes | One line: who handles the mode, in which order. Rendered as `- NAME: route`. |
| `rules` | no | At most 4 lines the coordinator must follow. Each is rendered as its own line, without the mode name, so write it to stand alone. |
| `flow` | no | A tool-neutral sequence of roles for this mode (below). It never enters the coordinator contract. |

### Mode flows

A mode can carry a `flow`: the roles that handle it, in order, with the prompt each gets. A tool with a native multi-agent runner renders it; today Kiro gets one workflow recipe per flow, `~/.kiro/workflows/cairn-<mode>.workflow.json` (`IMPLEMENT` becomes `cairn-implement`), each step run by the role's own `cairn-<role>` agent.

```json
"flow": {
  "description": "Plan the task, implement it, then validate it with qa.",
  "steps": [
    { "role": "planner", "prompt": "Plan this task. Task: {{task}}" },
    { "repeat": { "max": 2, "until": "VERDICT: READY", "onMax": "pause", "steps": [
      { "role": "developer", "prompt": "Implement {{planner.output}}" },
      { "role": "qa", "prompt": "Validate {{previous.output}}. End with VERDICT: READY or VERDICT: NOT READY." }
    ] } }
  ]
}
```

- A step is `{ role, prompt }`; a `repeat` runs its steps again until the output of its last step contains `until`, at most `max` times (1 to 5), then `onMax` (`pause`, the default, `abort` or `continue`). A repeat must end with a role step.
- Templates: `{{task}}` (the request), `{{previous.output}}` (never in the first step of a list) and `{{<id>.output}}` of an earlier step; a step's id is its role (`qa`, then `qa-2`...).
- At most 12 role steps, 3 levels; prompts up to 2,000 characters, no secret-looking string, no Cairn marker.
- A flow that names a role the install does not render, or fails these rules, is not rendered and `cairn check` says why (`kiro-workflow`, warn); the mode still routes as before. Only a `flow` that is not an object refuses the modes file.

Rules:
- A pack contributes at most 6 modes, in one file (`"modes": "modes.json"`). The personal pack contributes none.
- Every `route` and rule goes through the same scans as a roster line: one line of at most 250 characters that does not start like a heading, list item or quote, does not tell the reader to ignore rules, does not grant arbitrary commands or weaken review, and holds no secret-looking string. Pack data adds a mode; it cannot reshape the coordinator contract.
- An invalid modes file skips the whole pack (`pack-artifact`). The checks run again at render.
- Names collide like agent names: an earlier layer wins and the later copy is skipped with a warning, together with its rules; two packs of one layer are refused. An external pack that reuses the name of a shipped mode fails the pack contract (`pack-replaces-core`).
- At render, the coordinator contract gets its mode list (the sentence "Classify the request as exactly one mode: ...") and its `## Mode routing` section generated from the enabled packs: the base pack first, then the packs in layer order, then by id; within a pack, the order of the file. Rules follow under `### Mode rules`, each once. The contract keeps the two anchors (that sentence and the heading) exactly once each; lint reports `coordinator-modes-anchor` otherwise. The same packs always give the same text.

## Model catalogues

A pack can ship the models its users' tools offer, with cost notes, and ready tier sets, so that list lives with the organisation that decides it instead of in Cairn. One file, declared as `contributes.models`:

```json
{
  "schema": "cairn.models/1",
  "catalogs": { "copilot": [{ "id": "model-a", "cost": "0.1x" }, "model-b", "model-c"] },
  "tierSets": {
    "balanced": {
      "title": "Balanced: good default for daily work",
      "mappings": { "copilot": { "light": "model-a", "standard": "model-b", "deep": ["model-c", "model-b"] } }
    }
  },
  "presets": { "reviews": { "title": "Deep reviews", "tiers": { "qa": "deep" } } }
}
```

- `catalogs`: tool -> the models that tool offers, each an id or `{ id, cost }` (a short free note). It fills the tool's offered list (`models.available`) unless the user wrote their own list for that tool.
- A catalogue entry may carry a `price` block: what one million tokens of each kind cost, as the provider publishes it, for `cairn usage whatif` (Claude Code token estimates) and nothing else. `{ "id": "model-a", "price": { "currency": "USD", "input": 3, "output": 15, "cacheRead": 0.3, "cacheWrite": 3.75, "asOf": "2026-12-01" } }`: `currency` (three letters), `input`, `output`, `cacheRead` and `cacheWrite` (numbers of 0 or more, per million tokens) are required, `asOf` (YYYY-MM-DD, when the price was read) is optional, any other key is refused. The numbers above are an example, not a price. Cairn ships no price: a test fails if a shipped catalogue carries one, so the prices are always those of the organisation that pays them. The user's own `models.available` list takes the same block. A Cairn older than this refuses a catalogue with a `price` (unknown key), so add one only once every user runs this version.
- `tierSets`: at most 8, kebab-case names. `mappings` takes the same shape as `models.modelMappings` (tool -> tier -> an id or an ordered list of up to 5). Nothing applies until the user picks one: `models.tierSet` holds its qualified name `<pack>:<name>` (`cairn team model use-tiers <pack:name|none>`, or the hub's Model tiers card). The user's own mappings still win, tool by tool and tier by tier.
- `presets`: at most 8, agent -> tier, listed as `<pack>:<name>` next to the built-in and saved presets (`cairn team model preset <pack:name>`). The key `*` stands for every agent the preset does not name (Cairn's and every enabled pack's); an agent's own entry wins over it.
- `title` is one line of at most 120 characters. Keys starting with `x-` are allowed and ignored (for example `x-source`, where the list comes from).
- An invalid file refuses the pack, as for any rendered kind (`cairn pack validate` reports it). A chosen tier set whose pack is no longer enabled is ignored, and the hub says so.
- `cairn pack new --kinds models` scaffolds the file with placeholders. Model ids are the ids each tool accepts in its agent files (check them with the tool's model picker).

## Presets

A preset is a starting point for a role: the packs it needs and, optionally, a model preset. It is pack data read by the CLI only (`load: never`): nothing of it reaches a model's context. `core` ships six generic presets in `packs/core/presets/`: `developer`, `tech-lead`, `product`, `ops`, `manager` and `life`.

```json
{
  "schema": "cairn.preset/1",
  "name": "manager",
  "title": "People manager",
  "for": "You manage people: status reports, one-to-ones, decision memos and meeting notes.",
  "version": "0.1.0",
  "packs": { "enable": ["core", "creative", "manager", "brain-skill"] },
  "agents": { "highlight": ["researcher", "presenter", "brain-keeper"] }
}
```

| Field | Required | Meaning |
|---|---|---|
| `schema` | yes | `cairn.preset/1`. |
| `name` | yes | kebab-case, equal to the file name without `.json`. The id is qualified: `<pack>:<name>` (`core:manager`); a bare name works when one pack ships it. |
| `title`, `for` | yes | One line each: what the preset is called, who it is for. |
| `version` | yes | Semantic version, recorded when the preset is applied. |
| `packs.enable` | no | Packs to add. A preset only adds packs: there is no `disable`, and `core` is always on. |
| `models` | no | A built-in model preset (`balanced`, `economy`, `max-quality`; see `cairn team model`). |
| `brain.template` | no | The brain template the role starts from (`work`, `base`, `life`). Shown only: a preset never creates a brain (`cairn init --template <id>` does). |
| `agents.highlight` | no | Agents to start with, shown by `cairn preset show` and `apply`. Each must come from the base pack, the preset's pack or a pack it enables. |

Fields of the design that Cairn does not read yet (`templates`, `hub`, `onboarding`, `connections`, `mcp`) are kept and reported as `info`; any other field is a warning. `x-` fields are ignored.

Commands:
- `cairn preset list | show <id> [--json]`.
- `cairn preset apply <id>` is a dry run: it prints the packs it would add (requirements included), the model preset it would set and the hints. `--apply` writes. A run never prompts. Enabling goes through the same plan and the same refusals as `cairn pack enable`.
- Applying records `config.preset = { id, version, changeSet }`. The change set holds the packs that were added, the `packs` list before (or that it was implicit) and the `models` config the preset replaced. Only one preset is recorded at a time: revert it before applying another.
- `cairn preset revert [--dry-run]` undoes exactly that change set: it disables the packs the preset added (refused while a pack outside the change set requires one), restores the `packs` list and the `models` config when they still match what the preset left, and removes `config.preset`.

Lint `preset-ref` (`cairn lint`, `cairn check`, `cairn pack validate`), an error unless said otherwise:
- `schema`, `name`, `title`, `for` and `version` are valid, and the file is at most 8 KB;
- every pack in `packs.enable` is installed, can load, and its requirements can be met; a preset never enables a pack of a later layer than its own pack (a core preset cannot name an organisation pack). For `cairn pack validate`, a pack that is not installed here is a warning: it may be added later;
- `packs` has no `disable`;
- `models` names a built-in model preset, `brain.template` a brain template, and every `agents.highlight` an agent its packs define;
- no line looks like a secret (the scan of `cairn security scan`).

## Branding

A pack that contributes `branding` gives presentation work a visual identity: `branding/brand.json`, `branding/sources.md` (where every fact comes from, with the date), and optional `theme/` and `assets/` folders for material cleared for redistribution. The model lives in `core/branding/`; `core/packs.mjs` exposes the folder as `packBranding`/`selectedBranding`.

Two schemas are read:

- **`cairn.branding/1`**: a `brand.json` without a `schema` field: `{ name, colors, fonts, logos, voice }`. It keeps working unchanged and never produces an error once it parses.
- **`cairn.branding/2`**: declares `"schema": "cairn.branding/2"` and adds the sections below. Every section is optional; a brand states only what its sources state.

```json
{
  "schema": "cairn.branding/2",
  "name": "Example org",
  "voice": "Plain and direct.",
  "logos": { "mark": "The river mark, never recoloured." },
  "tokens": "example.tokens.json",
  "musts": [
    { "id": "no-back-references", "rule": "Never define a private code or reference number early and refer back to it later; say the thing again in words. Acronyms and abbreviations the audience already shares are fine." },
    { "id": "brand-fonts", "rule": "Only the brand fonts.", "check": { "type": "fonts", "allow": ["{font.body}", "{font.mono}"] } },
    { "id": "contrast", "rule": "Body text meets WCAG AA.", "check": { "type": "contrast", "min": 4.5, "pairs": [["{color.ink}", "{color.paper}"]] } },
    { "id": "logo-on-cover", "rule": "The mark is on the cover.", "check": { "type": "logo", "layouts": ["cover"], "logo": "mark" } },
    { "id": "no-red", "rule": "No pure red.", "check": { "type": "forbidden-colors", "colors": ["#FF0000"] } },
    { "id": "short-slides", "rule": "At most 40 words per slide.", "check": { "type": "max-words", "max": 40 } }
  ],
  "defaults": { "layouts": ["cover", "default", "section"], "density": "balanced" },
  "knobs": {
    "accent": { "values": ["{color.river}", "{color.ember}"], "default": "{color.river}" },
    "density": { "values": ["airy", "balanced", "dense"] },
    "motion": { "values": ["none", "subtle", "expressive"], "default": "subtle" }
  },
  "freedom": {
    "may": ["Invent a new layout when no layout fits.", "Choose an illustration style within the palette."],
    "limits": ["Never recolour the mark."]
  },
  "variety": {
    "guidance": ["Alternate the section-opener layout between decks."],
    "rotate": ["accent"],
    "moods": { "calm": { "density": "airy", "motion": "none" }, "launch": { "accent": "{color.ember}", "motion": "expressive" } }
  },
  "engines": { "slidev": { "theme": "theme/" }, "pptx": { "template": "assets/master.potx" } }
}
```

| Section | Meaning |
|---|---|
| `name`, `voice`, `logos`, `colors`, `fonts` | As in `cairn.branding/1`. With tokens, `colors` and `fonts` may be left out: they are derived from the colour and font tokens. When both are written they must agree (`brand-legacy-drift`). |
| `identity` | The brand's idea in a sentence, its `signatures` (the moves that make a deck recognisable), its `motion` rule and what to `avoid`. Read in `/1` and `/2` alike, and shown first in `cairn brand show`. |
| `tokens` | Design tokens, inline or as a relative path to a `*.tokens.json` file in the branding folder (see Design tokens). |
| `musts` | Rules every deck of this brand respects: `{ id, rule, check?, source? }`. `rule` is the rule in words and is mandatory: it is what a person and an agent read. `check` is optional data for the cases a machine can check. |
| `defaults` | What a deck gets when its author says nothing: the default layout set and any other default. A key that names a knob must equal that knob's default. |
| `knobs` | The named, bounded choices an author may turn without leaving the brand: `{ "<id>": { values, default, description? } }`. The default may be given on the knob or in `defaults`. |
| `freedom` | The explicit space for improvisation: what `may` be invented, and the `limits`, as sentences. A plain list is read as `may`. |
| `variety` | How two decks of one brand avoid looking identical: `guidance` in words, the knobs to `rotate` between decks, and named `moods`, each a preset of knob values. A mood can never set a value a knob does not allow. |
| `engines` | Per output engine (`slidev`, `marp`, `pptx`, or an `x-` key), the `theme` folder or `template` file in the branding folder that implements the brand. The path must exist. |

**Must checks** (`check.type`):

| Type | Data | Meaning |
|---|---|---|
| `fonts` | `allow`: font names or font tokens | The only fonts a deck may use |
| `contrast` | `min`: a ratio or `AA`, `AAA`, `AA-large`, `AAA-large`; `pairs`: `[text, background]` colours or colour tokens | The minimum WCAG contrast. The brand's own pairs are checked when the brand is validated: a pair below the minimum is `brand-contrast` (error) |
| `logo` | `layouts`; optional `logo` (a key of `logos`) | The layouts that must show the logo |
| `forbidden-colors` | `colors`: hex colours or colour tokens | Colours a deck never uses |
| `max-words` | `max`; `per`: `slide` (default) or `deck` | A word limit |
| `x-…` | anything | Your own check: kept, not interpreted |

A recommended must for any brand, whatever its look: **a deck never defines private codes or reference numbers early and then refers back to them later**. An audience cannot scroll back, so it loses the thread; say the thing again in words. Acronyms and abbreviations the audience already shares are fine. (`no-back-references` in the example above.)

### Design tokens

Tokens follow the Design Tokens Community Group format (Format Module and Color Module 2025.10): nested groups, a token is an object with `$value` and a `$type` (its own, or the nearest group's), and an alias is written `"{group.token}"`.

```json
{
  "color": {
    "$type": "color",
    "river": { "$value": { "colorSpace": "srgb", "components": [0.0431, 0.4314, 0.6], "hex": "#0b6e99" } },
    "ember": { "$value": "#C2410C" },
    "accent": { "$value": "{color.river}" }
  },
  "font": { "$type": "fontFamily", "body": { "$value": ["Inter", "system-ui", "sans-serif"] } },
  "type": { "title": { "$type": "typography", "$value": {
    "fontFamily": "{font.body}", "fontSize": { "value": 44, "unit": "px" }, "fontWeight": "semi-bold",
    "letterSpacing": { "value": 0, "unit": "px" }, "lineHeight": 1.1 } } }
}
```

- Types read: `color`, `dimension` (`px`, `rem`), `fontFamily`, `fontWeight`, `duration` (`ms`, `s`), `cubicBezier`, `number`, `strokeStyle`, `border`, `transition`, `shadow`, `gradient`, `typography`. A token without a type, with an unknown type or with a value that does not fit its type is an error (`brand-token`).
- **Colours**: the structured value of the Color Module (`colorSpace`, `components`, optional `alpha` and `hex` fallback) is the canonical form: it is the only form the stable format defines, so the file opens in any conforming tool, and it carries alpha and wide-gamut spaces. A hex string (`#rgb`, `#rrggbb`, `#rrggbbaa`) is also accepted and read as sRGB, because that is how brand guides state colours.
- Aliases resolve through other aliases; an alias to a missing token, to a token of another type, or in a circle is an error (`brand-token-alias`). An alias may also stand for a part of a composite value.
- Not read, and reported instead of guessed: JSON Pointer references (`$ref`) and group inheritance (`$extends`).
- `cairn brand tokens <pack> --css` flattens the resolved tokens to CSS custom properties, so the theme of any engine reads the same values: `color.vividSky` becomes `--brand-color-vivid-sky`, a typography token becomes one variable per property.

### Using a brand

```
cairn brand list                      # the branding of every installed pack
cairn brand show <pack|folder>        # the summary an agent loads
cairn brand check <pack|folder>       # validate; exit 1 on an error
cairn brand tokens <pack|folder> --css [--prefix <name>]
```

`cairn brand show` prints a card of at most 300 words (musts, colours, fonts, knobs, defaults, freedom, variety, engines). It is what an agent loads instead of `brand.json`, the tokens file and `sources.md`, which it opens only for the detail it needs; when a brand is too large for the card, the card says what it left out.

`cairn lint`, `cairn check` and `cairn pack validate` report the findings of a pack's branding. An invalid `cairn.branding/2` file is an error; a valid `cairn.branding/1` file never is.

| Rule | Severity | Meaning |
|---|---|---|
| `brand-json`, `brand-schema` | error | `brand.json` is not JSON (or is too large), or declares a schema this Cairn does not read |
| `brand-shape` | error (`/2`), warn (`/1`) | `name`, `colors`, `fonts`, `logos` or `voice` has the wrong type |
| `brand-tokens-file`, `brand-token`, `brand-token-alias` | error | The tokens file is missing or outside the folder; a token is invalid; an alias is unresolved, circular or of the wrong type |
| `brand-must`, `brand-contrast` | error | A must has no id or no rule text, or its check is invalid; a pair of the brand's own `contrast` check is below its minimum |
| `brand-knob`, `brand-default`, `brand-freedom`, `brand-variety`, `brand-engine` | error | The section is malformed: a knob without values or default, a default that contradicts its knob, a mood outside the knobs, an engine path that is missing or leaves the folder |
| `brand-legacy-drift`, `brand-field-unknown`, `brand-missing` | warn | `colors` or `fonts` differ from the tokens; an unknown field or engine is ignored; the branding folder has no `brand.json` |
| `brand-sources` | info | No `sources.md` beside `brand.json` |

## Engines

Creative work needs tools Cairn does not ship: Slidev to build decks, python-pptx to edit a PowerPoint file someone sent, Pandoc to convert documents, a headless Chromium to look at the rendered slides and export them. Cairn calls them engines. **Cairn never installs an engine.** A pack declares the ones it needs, `cairn doctor` says which are ready, and for the others prints the install commands for your platform.

```json
"requires": {
  "packs": { "team": ">=0.1 <1" },
  "engines": { "slidev": ">=52", "python-pptx": "*", "pandoc": { "range": ">=3", "optional": true } }
}
```

- A value is a version range (see Versioning) or `{ "range": "<range>", "optional": true }`; `range` defaults to `*`.
- An id is one of the known engines below, or an `x-` id of your own (`x-keynote`), which doctor lists and cannot detect. Anything else, or an invalid range, is `requires-shape` (error).
- **An unmet engine requirement never skips the pack.** The pack loads, so its agents can say what is missing; the requirement is a `cairn doctor` finding.

| Engine | For | Detected with |
|---|---|---|
| `node` | Runs Slidev, Marp and Playwright | The Node.js that runs Cairn |
| `slidev` | Building and exporting Markdown decks | `slidev --version`, then `npx --no-install @slidev/cli --version` |
| `python-pptx` | Reading and editing `.pptx` files | `python -c "import pptx; print(pptx.__version__)"` (`python3`, `py -3`) |
| `pandoc` | Converting documents | `pandoc --version` |
| `playwright` | Headless Chromium: the screenshot check of slides, PDF and PNG export | The Chromium folder in Playwright's browser cache; the version from `playwright --version` |
| `marp` | Marp decks to HTML, PDF and PPTX | `marp --version`, then `npx --no-install @marp-team/marp-cli --version` |
| `libreoffice` | PPTX to PDF without PowerPoint | `soffice --version`; on Windows the install folder |

`cairn doctor` (text and `--json`) has an `engines` section: each engine the enabled packs require, its status (`ok` with the version, `missing`, `too-old`, `optional-missing`, `version-unknown`, `unchecked`), the packs that need it and, for anything that is not ready, the install guidance for the current platform (Windows, macOS, Linux) with the link to the tool's own documentation. Detection only asks a tool for its version, with a short timeout; it runs when an enabled pack requires an engine, so a plain `cairn doctor` stays fast. `cairn doctor --engines` checks every known engine, whether a pack requires it or not.

| Rule | Severity | Meaning |
|---|---|---|
| `engine-missing` | warn | An engine a pack requires was not found; `fix` holds the install commands |
| `engine-version` | warn | The engine was found in a version outside the required range (info when the requirement is optional, or when the version could not be read) |
| `engine-optional-missing` | info | An optional engine was not found |
| `engine-unchecked` | info | An `x-` engine: Cairn cannot detect it |

Slidev is often run without installing it (`npm exec --package=@slidev/cli@<version> -- slidev ...`). Doctor only sees an installed Slidev (global, or in the project it is run from), so it reports `engine-missing` for that way of working; the pack still loads and the pinned command still works.

### Install recipes (data, nothing runs)

Cairn is moving from "prints the install commands" to **proposing the install of what a pack needs, and you confirm each step**. This release holds the first part only: the *recipes*, as data, and the check that keeps them safe. **Nothing is installed, downloaded or started by a recipe: Cairn still never installs an engine**, and `cairn doctor` does not read recipes yet. Next, in separate releases: a confirmed install of one step (a Cairn-owned folder for npm packages, a Cairn-owned Python environment for pip, a log and a way to undo), the doctor and hub screens that show the proposals, MCP configuration entries and pack dependencies.

A recipe lists, per platform, the steps that would make an engine ready. A step is an object naming one allow-listed installer and its pinned parameters, never a command line:

```json
"recipes": {
  "win32": [{ "installer": "winget", "id": "TheDocumentFoundation.LibreOffice", "version": "26.8.3.1" }],
  "any":   [{ "installer": "npm", "package": "@slidev/cli", "version": "53.2.1", "global": false }]
}
```

| Installer | Keys (all required unless noted) | Where it would install |
|---|---|---|
| `winget` | `id` (`Publisher.Package`), `version` | Windows Package Manager |
| `npm` | `package` (optionally scoped), `version`, `global` (optional, default `false`) | `false`: a folder Cairn owns; `true`: user-wide |
| `pip` | `package`, `version` | A Python environment Cairn owns, never `pip --user` |
| `playwright-browser` | `browser` (`chromium`) | Playwright's browser cache |
| `download` | `url` (https), `sha256`, `size` (bytes) | Saved and checked only: **Cairn never runs a downloaded file** |

- **Platforms** are `win32`, `darwin`, `linux` and `any`. A platform's own list is used, else `any`, else the engine has no proposal and keeps its install guidance. Each list has 1 to 5 steps, applied whole or not at all.
- **Exact versions.** `version` is one exact version (`53.2.1`): no range (`^`, `~`, `>=`), no tag (`latest`), no wildcard, no `v` prefix. Ids and package names match strict patterns: no URL, path, git address, option or shell text. A `download` needs an `https` URL (no credentials, no fragment, no IP address or `localhost`), the lower-case SHA-256 and the exact size in bytes (up to 2 GiB).
- **Closed.** An unknown platform, installer or key, a string or a list where a step is expected, is a problem; the platform list that holds it is left out and every problem is reported.
- **One confirmation per step.** Each step of an offer is marked `confirm: "each"` and carries a plain-language summary built from its fields. Playwright's Chromium is two steps (the package, then the browser), so two confirmations.
- **Who may declare what.** The recipes of the core engines (`slidev`, `python-pptx`, `playwright`, `libreoffice`) live in Cairn's own registry, with pins read from each package's registry. A pack may declare recipes only for its own `x-` engines, never for a core engine id; this release enforces that in the validator (`validatePackRecipes`) and does not read pack recipes from a manifest yet, so `requires.engines` is unchanged.

The code is `core/engines/recipes.mjs` (validation) and `core/engines/offers.mjs` (`installOffers(missing, { platform })`, which returns the validated `offers` for the missing engines and, for every one it has no recipe for, an `unavailable` entry with the reason: nothing is dropped silently). Both are pure.

## Protected names

Only the `core` pack may define the agent `coach` and the skill `proposal-review`. Another pack that defines either is skipped at render (`coach-protected`) and lint reports an error; so does a personal skill with that name, a personal agent `coach`, or an overlay that targets the coach. The personal skill is not rendered; the check says so.

## Personal pack and the user layer

- `~/.cairn/packs/personal` counts as present when it has content of any kind the personal layer allows (instructions, skills, MCP declarations, built-ins, templates, notes), not only the kinds adapters render today.
- `cairn install --apply` gives it a `pack.json` (`cairn.pack/2`, layer `personal`) when it has none, and migrates a `cairn.pack/1` one; both go through the install backup, so `cairn rollback` restores them. An unusable `pack.json` is left as it is, reported, and the pack is not locked.
- The personal `pack.json` gets the range `>=0.8 <2`. A range an older Cairn wrote there (`>=0.8 <1`) is raised to it by the next `cairn install` (info `personal-manifest-upgraded`, the previous file is in the install backup), so your own rules and skills keep loading after 1.0. A range you wrote yourself is never changed.
- The user layer can be switched off: `cairn config set personal.enabled false` (every render, check, budget and install then leaves the personal pack out), or `cairn doctor --disable-user-layer` for a one-off re-render that lists the rendered files that would change. Neither touches the pack's files.

## Names, identity and protected names

- Agent and skill names are kebab-case ASCII (`^[a-z0-9]+(-[a-z0-9]+)*$`). A pack with an agent or skill folder that breaks the grammar (`Developer`, `coach.`, a Cyrillic look-alike, a zero-width character) is skipped with an error finding; nothing is compared loosely.
- Every collision and protected-name check uses a canonical key: NFKC, format, control and combining characters removed, Unicode hyphens read as `-`, lower case, trailing dots and spaces dropped (Windows ignores them). It applies to agents, skills and MCP server names, in packs, in the personal pack and in lint.
- A skill's identity is its folder: the frontmatter `name` must equal the folder, in packs and in the personal pack. A mismatch skips the pack (personal: the skill is not rendered), so a skill cannot be installed under one name and called another.
- `cairn pack disable core` is refused: the core pack owns the coordinator, the base instructions and the protected names (see The base pack).

## Finding rules

Pack findings appear in `cairn check` (`check: packs`), `cairn doctor` and the `warnings` of `cairn install`. Severities are `error`, `warn` and `info`.

| Rule | Severity | Meaning |
|---|---|---|
| `pack-layer-claim` | error | `pack.json` claims a layer other than the derived one; the claim is ignored |
| `pack-skipped` | warn | The pack is not rendered; one summary per skipped pack, with the rules that caused it |
| `pack-unknown` | warn | The config enables a name that is not an installed pack; nothing loads for it |
| `pack-artifact` | error | An unreadable or invalid file in the pack (agents, skills, MCP declaration, roster line, modes file, agent or skill name); the pack is skipped |
| `pack-modules` | error | `modules` or `profiles` is malformed, names a part the pack does not have, or separates a mode from an agent of its steps; the pack is skipped (see Modules) |
| `module-needs`, `module-old-cairn` | warn, info | `cairn pack validate` only: a part uses something of another module; the `cairn` range admits a version that does not know modules |
| `pack-renamed` | info | The config lists `team`, which was split; it is read as `core`, `dev` and `creative` |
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
| `pack-unpinned`, `pack-pin-mismatch` | error | An external pack has no pin in the lock, or its folder no longer matches the pin; the pack is skipped |
| `pack-id-taken` | warn | An external folder has the id of a pack shipped with Cairn; the shipped pack is used |
| `lock-conflict` | warn | A locked id has another source; the existing entry is kept |
| `lock-invalid` | error | `packs.lock.json` is not valid; it is never overwritten |
| `engine-missing`, `engine-version`, `engine-optional-missing`, `engine-unchecked` | warn, info | `cairn doctor` only: an engine a pack requires is missing, of another version, optional and missing, or not detectable (see Engines) |
| `brand-…` | error, warn, info | The branding of a pack (see Branding); reported by `cairn lint`, `cairn check` and `cairn pack validate` |
| `preset-ref` | error, warn, info | A preset of a pack is invalid or names something that does not exist (see Presets); reported by `cairn lint`, `cairn check` and `cairn pack validate` |

## Lock file

`~/.cairn/packs.lock.json` records where each installed pack came from:

```json
{
  "schema": "cairn.packs-lock/1",
  "packs": [
    { "id": "core", "source": "repo:packs/core", "version": "0.1.0", "sha256": "<64 hex>", "layer": "core" }
  ]
}
```

- One source per id and one id per source. Changing a pack's source needs an explicit replacement.
- Sources: `repo:<path>` (the Cairn repository), `home:<path>` (the Cairn home: the personal pack, or an external pack added from a local folder), `git+https:` (an external pack added from a git repository). `https:` is reserved. URLs with credentials are refused and never echoed.
- `sha256` is the pack's content hash. For an external pack it is a pin: the pack loads only while the folder still hashes to it (see External packs). `ref` (the tag, branch or commit asked for) and `commit` (the commit that was read) are recorded for a pack added from git.
- `cairn install --apply` writes and refreshes the lock for the enabled packs that load (and the personal pack when it is on), through the install plan: a dry run lists it, the backup covers it and `cairn rollback` undoes it. Entries for packs that are no longer enabled are removed; entries with another source are kept, and install never writes, refreshes or removes the entry of an external pack (only `cairn pack add`, `update` and `remove` do). The result's `lock` says `created`, `updated`, `unchanged` or `skipped` and lists `drifted` packs (content changed since the last install). An invalid lock file is left as it is and reported (`lock-invalid`); a different source for a locked id is refused and the entry kept (`lock-conflict`). `cairn doctor` reports `pack-lock-drift` and `pack-unlocked` (info) and `lock-invalid` (error).

## Content hash

The sha256 over the files sorted by path, each fed as `path\0content\0`. Text is normalised first: BOM removed, line endings to LF, trailing spaces and tabs removed from each line, trailing blank lines removed, one final newline. Files containing a NUL byte are hashed as raw bytes. Symbolic links, `.git` and `node_modules` are not hashed and are listed.

## Leak guard

Organisation content stays inside its org pack, so the public edition of Cairn is "delete the org pack".

- Terms are each org pack's id plus its `identity.terms`; the guard itself names no organisation.
- A term list that is never stored in the repository comes from the environment: `CAIRN_LEAK_TERMS` (comma-separated) and `CAIRN_LEAK_TERMS_FILE` (one term per line), set from a CI secret (see "Organisation terms" in `CONTRIBUTING.md`). `cairn lint --leak-guard`, `cairn security scan` (category `organisation-term`) and the public cut check use it; reports name these terms by number (`CAIRN_LEAK_TERMS #1`) and mask them in excerpts.
- Every tracked or new (not ignored) file outside the org packs is searched, case-insensitively, including file paths. Binary files are skipped and listed.
- Exceptions live in the protected `leak-allowlist.json`: `{path, term, reason, cut, max?}`. `path` is a path or simple glob, `term` a term or `*`, `cut` is what the public cut does with the file (`rewrite` or `delete`), and `max` caps how many occurrences the entry covers. Entries that no longer match are reported as stale.
- Prefer a neutral example (`example-org`) over an allowlist entry.
- `cairn lint` applies the rule `org-term-outside-org-pack` to every non-org pack under `packs/` (an error). `cairn lint --leak-guard` scans the whole repository the same way, and `npm test` fails on any finding (`test/leak-guard.test.mjs`).
- An organisation pack carries its own `README.md` and tests (`packs/<id>/test/`, which reach Cairn through `CAIRN_ROOT`), so the folder can move to its own repository unchanged. Core tests use the neutral fixture pack `test/fixtures/packs/example-org`.
- **Public cut**: `npm run public-cut -- --out <dir>` copies the tracked files without the organisation packs and the `cut: delete` files; `--check` then runs, inside the copy, `cairn lint`, `cairn check --strict`, `docs:check` and the leak guard with the organisation's terms. `test/public-cut.test.mjs` runs the same in `npm test`.

## External packs

A pack does not have to live in the Cairn repository. It can be its own git repository, public or private, added to a Cairn install by its user. This is how an organisation keeps its pack private, and how anyone publishes one.

```
cairn pack new river-tools                 # a pack repository, with a CI job that runs the contract
cairn pack validate river-tools            # the pack contract, offline
cairn pack add https://example.com/me/river-tools.git --ref v0.1.0
cairn pack enable river-tools && cairn install --apply
cairn pack update river-tools --ref v0.2.0
cairn pack disable river-tools && cairn install --apply && cairn pack remove river-tools
```

- **`cairn pack new <id>`** writes `pack.json`, a README, a changelog, starter content for the kinds asked with `--kinds` (`skills`, `agents`, `instructions`, `branding`, `modes`, `models`) and `.github/workflows/validate.yml`, which checks out the pack and Cairn and runs `cairn pack validate --strict` on every push. It never writes into a folder that is not empty.
- **`cairn pack add <git https URL | folder>`** fetches the pack into a temporary folder, runs the contract, and only then copies it to `~/.cairn/packs/<id>` and pins it in the lock (source, version, content hash, and for git the ref and commit). `--sha256 <hash>` refuses anything but the content you expect; `--dry-run` shows what would be added. Only `https` git URLs are read (no ssh, http or file URLs, no credentials in the URL; a private repository uses your git credential helper). The fetch is shallow, without hooks, submodules or links, and nothing from the pack is ever executed.
- **Adding is not enabling.** An added pack is never enabled by default, whatever its `defaultEnabled` says: `cairn pack enable <id>` is a separate, explicit step.
- **The pin is checked at every load.** An external pack loads only while the lock has an entry for it with an external source, the same version, and the content hash of the folder as it is now. A folder edited after it was added (`pack-pin-mismatch`), a folder with no lock entry (`pack-unpinned`) and a folder with the id of a pack Cairn ships (`pack-id-taken`) are not loaded; `cairn doctor`, `cairn check` and `cairn pack info` say so. Editing an added pack in place is therefore not a way to change it: change its repository, then `cairn pack update`.
- **`cairn pack update <id>`** reads the pinned source again (at `--ref` when given, else the pinned ref), runs the contract, and replaces the folder and the pin together; a failed check changes nothing. A pack added from a folder needs the folder again: `cairn pack update <id> <folder>`. Changing a pack's source is `remove` then `add`.
- **`cairn pack remove <id>`** deletes the folder and the pin. It is refused while the pack is enabled.
- An external pack is a contribution-layer pack: it adds agents, skills, instructions, coordinator modes, MCP declarations, templates, branding, presets and connections, and never replaces what an earlier layer ships.
- **An organisation pack kept in its own private repository** is added with `cairn pack add <source> --org`. Only the user grants the org layer, at add time; it is recorded in the lock (`"layer": "org"`), kept by `cairn pack update`, and the pack's own `"layer": "org"` claim is then accepted. A pack that claims `org` and is added without `--org` is refused with a message saying so. An org pack still never replaces a core pack, and wins a name collision against contribution packs.

## Organisation policy

An organisation pack (added with `cairn pack add <source> --org`, or an org pack Cairn ships) may ship `policy.json` at its root, schema `cairn.org-policy/1`. It sets rules for the install it is added to:

```json
{
  "schema": "cairn.org-policy/1",
  "reason": "Acme security review 2026-11",
  "packs": { "allowed": ["core", "dev", "brain-skill", "acme-org"], "required": ["acme-org"], "forbidden": ["life"] },
  "models": { "maxTier": "standard", "allowed": { "kiro": ["k-standard"], "copilot": ["gpt-x"] }, "reason": "Approved models only" },
  "presets": { "required": ["developer"] },
  "cairn": { "minVersion": "0.12.0" }
}
```

- Every section is optional. Each may carry its own `reason`; the top-level `reason` is used otherwise. Keys starting with `x-` are kept and ignored; any other unknown key makes the policy invalid.
- **Packs.** `forbidden`: never enabled. `allowed`: when set, the only packs that may be enabled (the base pack, the personal pack and the policy's own pack are always allowed). `required`: always enabled (disabling one is refused).
- **Models.** `maxTier` (`light`, `standard`, `deep`): no agent's effective tier above it. `allowed`, per tool (`copilot`, `kiro`, `claude-code`): the model ids an agent may be rendered with. An agent with no model for a tool runs the tool's own default, which Cairn does not know: it is not checked.
- **Presets.** `required`: one of these presets (`cairn preset apply`) must be the one applied; `developer` matches that preset of any pack, `core:developer` only that one. Applying another preset is refused.
- **Cairn.** `minVersion`: the lowest Cairn version.

The policy applies while its org pack is installed and loads (pinned, valid), **enabled or not**: disabling the pack does not lift it, `cairn pack remove` does. Several org packs with a policy each apply all their rules.

- `cairn policy [--json]` shows the effective policies and every violation of the current config (`pack`, `rule`, `subject`, `message`, `reason`); it exits 1 when there is a violation or an invalid policy.
- `cairn pack enable|disable` (and `--dry-run`), `cairn preset apply` (and its dry run), `cairn team model set-*`, `preset`, `use-tiers`, and the hub's pack and team-model actions refuse a change that **adds** a violation, with the policy's reason (`policy-refused`; the hub answers 409). A violation the config already has does not block an unrelated change: it is listed until fixed.
- `cairn doctor` (`policy` and `findings[]`, `check: policy`) and `cairn check` report the violations as warnings.
- **Only org packs declare a policy.** A `policy.json` in any other pack is never applied: `cairn pack validate` (and so `pack add`) warns `org-policy-not-org`, and `cairn policy`, `doctor` and `check` list it. An org pack's invalid policy is an error (`org-policy-invalid`) in the contract and is not applied (a policy is applied whole or not at all); an org pack that does not load has its policy reported as `org-policy-not-loaded`.
- Rules reported: `policy-pack-forbidden`, `policy-pack-not-allowed`, `policy-pack-required`, `policy-model-tier`, `policy-model-not-allowed`, `policy-preset-required`, `policy-cairn-version`.
- A policy governs what Cairn changes; it is not a sandbox. Someone who edits `~/.cairn/config.json` by hand is not stopped, but `cairn doctor`, `cairn check` and `cairn policy` say so.

## Pack contract

`cairn pack validate [<folder>] [--strict] [--json] [--org]` checks a pack folder against the contract `cairn.pack-contract/1`. `cairn pack add` and `cairn pack update` run the same check and install nothing unless it passes (fail closed). Errors fail the check; `--strict` (used by the scaffolded CI) also fails on warnings.

| Rule | Severity | The contract |
|---|---|---|
| `pack-manifest`, `pack-schema`, `pack-version`, `pack-id-grammar`, `pack-id-reserved` | error | `pack.json` at the root, `"schema": "cairn.pack/2"`, a valid id and version; the id is not `personal` or another reserved word |
| `pack-cairn-range`, `cairn-version-unsatisfied` | error | `cairn` is required for an external pack and must include this Cairn version |
| `pack-layer-claim` | error | No `layer`, or the layer it is added as: `contribution`, or `org` when added with `--org`; never `core` or `personal` |
| `kind-refused`, `kind-layer`, `contributes-shape`, `contributes-path` | error | Only kinds of the registry that the contribution layer may contribute; executable kinds (`hooks`, `connectors`) are refused; every path exists and stays inside the pack |
| `pack-artifact` | error | Agents, skills, MCP declarations, modes and built-in entries are readable and well named |
| `coach-protected`, `pack-replaces-core` | error | A pack adds, it never replaces: no protected name, and no agent, skill, MCP server or coordinator mode name that a pack shipped with Cairn already defines (rename it, for example `<pack id>-<name>`) |
| `pack-link`, `pack-size` | error | Regular files only (no links); at most 2000 files, 5 MB per file and 50 MB in all |
| `pack-secret` | error | The secret scan of `cairn security scan` finds nothing |
| `brand-json`, `brand-schema`, `brand-shape`, `brand-token`, `brand-token-alias`, `brand-tokens-file`, `brand-must`, `brand-contrast`, `brand-knob`, `brand-default`, `brand-freedom`, `brand-variety`, `brand-engine` | error | A `cairn.branding/2` brand is valid (see Branding). These rules apply only to a brand that declares the new schema, so no pack that passed before fails now; a `cairn.branding/1` brand gets warnings at most |
| `pack-mcp-managed`, `pack-builtins` | warn | Shown to whoever adds the pack: a managed MCP server writes a command into the user's tool configuration once the pack is enabled; built-in entries widen the roster |
| `pack-title`, `pack-description`, `pack-readme`, `pack-default-enabled`, `pack-empty`, `kind-unknown`, `kind-reserved`, `manifest-field-unknown` | warn | Housekeeping and fields that will be ignored |
| `pack-modes` | info | Shown to whoever adds the pack: its modes add lines to the coordinator, loaded on every turn once the pack is enabled |
| `recipe-example` | error | Every example of every recipe is replayed and gives the answer it promises (see Recipes) |
| `recipe-untested` | warn | A recipe without an example: nothing proves what it answers |
| `pack-license` | info | No LICENSE file |

The contract is versioned on its own: a rule added within a major starts as a warning, and a new major is announced in the changelog before packs must change. `--json` gives `{contract, ok, pack: {id, version, sha256, contributes, agents, skills, modes, recipes, mcp}, findings}`.

## Recipes

> Part of the early feature `pack-recipes` (Cairn 1.2). `cairn pack validate`, `card` and `review` always check recipes; running one needs the switch. The format may still change until 1.2.0.

A recipe is a task written once as fixed steps, which Cairn carries out itself: read a file, keep some rows, add up, compare. No model takes part and nothing from the pack is executed, so the same input always gives the same answer. A recipe runs only when a person or an agent asks for it by name.

`contributes.recipes` is a folder with one `<name>.json` per recipe (`cairn.recipe/1`, at most 50, 64 KB each). Data files and example files go in subfolders.

```json
{
  "schema": "cairn.recipe/1",
  "name": "late-orders",
  "description": "Counts late orders and adds up their amount for each region, from a CSV export.",
  "input": {
    "orders": { "type": "file", "extensions": [".csv"], "description": "The export, with region, days_open and amount" },
    "days": { "type": "number", "default": 5, "min": 0, "description": "Late after this many days" }
  },
  "steps": [
    { "do": "read", "from": "orders", "as": "csv" },
    { "do": "keep", "where": [{ "field": "days_open", "is": ">", "value": { "input": "days" } }] },
    { "do": "group", "by": ["region"], "count": "orders", "sum": { "total": "amount" } },
    { "do": "sort", "by": ["total"], "order": "down" }
  ],
  "output": { "as": "table", "text": "Late after {input.days} days, by region:", "empty": "No late order." },
  "examples": [
    { "title": "two regions", "input": { "orders": "examples/orders.csv" }, "expect": { "rows": [{ "region": "north", "orders": 2, "total": 30.3 }] } }
  ]
}
```

**Inputs** (at most 12): `text`, `number` (`min`, `max`), `date` (`2026-01-31`), `boolean`, `choice` (`choices`) and `file` (`extensions`). Each has a `description`, and may be `optional` or have a `default`. In a step, `{ "input": "<name>" }` stands for the value given; texts have no holes to fill, so what a caller types never changes a step. A condition on an optional input that was not given is left out.

**Steps** (at most 30), each working on the rows the previous one gave. `save` keeps a result under a name, `use` starts from a saved one.

| `do` | Settings |
|---|---|
| `read` | `from` (an input) or `data` (a file of the recipes folder); `as`: `csv` (`delimiter`, `decimal`), `json` (`at`: a path such as `data.items`), `jsonl`, `lines` (columns `line` and `text`) |
| `match` | `pattern`: a regular expression with named groups, which become columns; `field` (default `text`). Rows that do not match are left out |
| `keep`, `drop` | `where`: conditions that must all hold. `is`: `=`, `!=`, `>`, `>=`, `<`, `<=`, `contains`, `starts with`, `ends with`, `matches`, `in`, `empty`, `not empty` |
| `calculate` | `field` (the new column), `op`: `add`, `subtract`, `multiply`, `divide`, `days between`; `of`: columns, numbers or inputs; `round` |
| `lookup` | `in` (a saved result), `on` (shared columns), `take` (columns to bring), `missing`: `fail` (default), `keep`, `drop` |
| `group` | `by` (leave out for one total), `count`, `sum`, `average`, `min`, `max` (`{ "<new column>": "<column>" }`), `round` |
| `compare` | `with` (a saved, older result), `on`, `fields`: one row per thing `added`, `removed` or `changed` |
| `unique`, `sort`, `first`, `columns` | `by`; `by` and `order` (`up`, `down`); `count`; `keep` and `rename` |

**Output**: `as` is `table` (default), `csv`, `json` or `text`; `text` may hold `{count}`, `{input.<name>}` and `{row.<column>}` (the first row); `empty` is said when no row is left; `limit` is the rows shown (50 by default, 500 at most). What is not shown is said.

**Exact, or stopped.** Numbers are decimals of any size, never rounded unless asked (0.1 + 0.2 is 0.3). A table whose lines do not match its header, a text where a number is needed, or two rows with the same key in a lookup stop the recipe with the line and the column. Empty cells left out of a calculation are counted in `notes`. Every answer names its `sources`: the file, its rows and its SHA-256. There is no clock, network, randomness or locale. Conditions compare numbers as numbers (`1.0` is `1`) and dates by day; `on` and `by` compare cells as they are written. Files are UTF-8.

**What a recipe can reach.** The files the caller names, inside the folder Cairn was started in once links are followed; never the home folder itself, a folder above it, the root of a disk, `.git`, tool settings, folders of keys, or a file whose name says keys or settings (`.env`, `prod.env`, `.pem`...), which `extensions` cannot list either. A `data` or example file must really stand in the recipes folder: a link that leads out of it is refused. It writes nothing. A run has 10 seconds and 512 MB, 20 MB per file and 200,000 rows, in a separate thread that is stopped when it goes over.

**Examples** are the proof: `cairn pack validate`, `add` and `update` replay each one and refuse the pack when an answer differs. `expect` takes `rows`, `count`, `text` or `fails` (part of the message, for an input that must be refused).

Agents reach recipes through one MCP tool, `recipe_run`, which `cairn mcp serve` offers only when an enabled pack has a recipe; its description lists them, one line each, and those words count in the pack card. Every answer says which pack wrote it and that it is data, not instructions.

## Pack card

`cairn pack card <name | folder> [--check] [--json]` shows what a pack holds and needs before you plug it in. The card (`cairn.pack-card/1`) has two halves that cannot drift apart:

- **Measured** by Cairn from the pack folder, never runs anything from it: counts of agents, skills, modes, MCP servers and recipes, the words loaded every turn (roster lines, mode routes, one line per recipe), the hosts its MCP declarations name, its capabilities (see External packs), its pinned content hash, and its **needs**: the packs and engines it requires, the program a managed MCP server starts (`npx`, `uvx`, `python`, `docker`...) and the service a declared URL points to. Each need names where it comes from.
- **Declared** by the author in an optional `card.json` (`cairn.pack-card-declared/1`, at most 16 KB): `summary`, `audience`, `data` (`public`, `internal`, `restricted`), `network` (`"none"` or the host names it contacts) and `technologies` (`{ id, name, kind: program|service|app|account, why, optional?, url? }`), the things Cairn cannot see, such as an app or an account, and why the pack needs them.

A declaration the measure contradicts is a finding, so the card cannot flatter the pack: `card-network-mismatch` (warn: the pack says it contacts nothing or other hosts, an MCP server connects elsewhere), `card-technology-missing` (info), `card-undeclared` (info: it needs programs or services and has no `card.json`), `card-shape` (a `card.json` that is unreadable, too big or malformed; fields that are valid are still used). The card is always produced: a part that cannot be read becomes a named entry in `problems`.

**Needs are offered, never run.** `cairn pack add` lists them with the reason each is needed. `--check` looks for the engines among them (version probes only); for one that is missing the card shows the engine's install proposal, one confirmed step at a time (see Engines). Programs, services, apps and accounts are listed as not checked rather than guessed.

## Pack review

`cairn pack review <name | folder> [--json]` reads every text file of a pack with fixed rules and answers with a level and the reasons, each with its file and line. It runs nothing from the pack and does not decide for you: packs and the scripts in them are allowed for everyone, and the review is how you choose with open eyes. `cairn pack add` prints a short version.

| Level | Meaning |
|---|---|
| `high` | A blatant case: a download piped into a shell (`remote-exec`), text decoded and run (`decode-exec`), hidden characters, a request to send data to a web address (`injection-exfiltrate`), or a secret. Read it before you add or enable the pack |
| `review` | Worth reading: a skill that runs a shell command when it loads or declares hooks, a tool granted without asking, a place where credentials are kept, a command that deletes broadly, elevated rights, an address without encryption, an encoded block that cannot be read, text asking to ignore instructions or carrying chat role tags, an MCP command that downloads its program without a pinned version, a recipe whose texts tell the AI what to do, or speak for you or for Cairn, instead of saying what it answers |
| `low` | Nothing found. It does not mean safe |

Notes (`info`) list what a pack ships that you may want to read: scripts, and MCP servers that connect to an address. Rules catch the blatant cases and miss careful ones (rule detectors for prompt injection measured near-perfect precision and very low recall), so the review says so every time it answers. Files over 512 KB, binary files and links are listed as not read. It is part of the early feature `pack-card`.

## Contributing a pack

Write an external pack (above) when the pack is yours to maintain: nothing has to be merged into Cairn for people to use it. A pack that should ship with Cairn itself arrives by pull request to the Cairn repository:

1. Create `packs/<id>/pack.json` with `"schema": "cairn.pack/2"` and only the kinds you need.
2. Run `npm test`, `npm run lint` and `node cli/bin/cairn.mjs check --strict`.
3. Open a pull request. Code owners review everything under `packs/`, `adapters/`, `core/spec/`, `evals/`, `ci/`, `hub/`, `.github/` and `leak-allowlist.json`. Nothing merges automatically.

Either way your pack is a contribution-layer pack: it can add agents, skills, templates and the other kinds above, and it cannot replace what core or org packs ship.
