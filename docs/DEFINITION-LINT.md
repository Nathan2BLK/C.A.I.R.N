# Definition lint

`cairn lint definitions` (or just `cairn lint`) checks the shipped definitions in `packs/`: `agents.json`, `instructions.md`, `pack.json`, MCP server declarations (`mcp/*.json`), the built-in agent allowlist (`builtins.json`) and every `SKILL.md`. It is deterministic and has no dependencies.

```
cairn lint [definitions] [--strict] [--json] [--rendered <dir>] [--root <packs dir>] [--personal <dir>] [--leak-guard]
```

- Findings are `{ rule, severity, file, message }`. `severity` is `error`, `warn`, or `info` for a deliberate choice that is reported, not blocked (an unrestricted agent, an unused server).
- An `error` (pack identity, coach protection, organisation terms, a refused kind) exits 1 even without `--strict`. A `warn` exits 0 unless `--strict`; `info` never fails. The pre-push hook (`.githooks/pre-push`) and CI (`.github/workflows/ci.yml`) run `cairn check --strict`, which includes this lint (see [CHECKS.md](CHECKS.md)), so a new or changed definition that warns blocks the push.
- `--json` prints the findings as JSON; the default is a table.
- `--rendered <dir>` also checks installed or rendered `.md` files (for example `~/.cairn/rendered`).
- `--personal <dir>` also checks a personal pack folder (`cairn check` passes `~/.cairn/packs/personal` itself) for coach protection.
- `--leak-guard` scans the whole repository for organisation terms (rule `org-term-outside-org-pack`), not only `packs/`. It is opt-in until the findings outside `packs/` are cleaned up; see [SPEC.md](SPEC.md), "Leak guard".

Limits are constants in `core/lint/definitions.mjs` and are project conventions, not platform guarantees.

## Rules

| Rule | Checks |
|---|---|
| `pack-manifest` | `pack.json` parses and has a name equal to the folder, `contributes` paths exist, `agents.json` has an `agents` array |
| `pack-layer-claim` (error) | The `layer` in `pack.json` equals the layer Cairn derives (core from the protected list, org from `core/spec/org-packs.json`, otherwise contribution). A pack claiming `core` gains nothing: the claim is ignored and reported. `organization` is read as `org` |
| `pack-id-grammar`, `pack-id-reserved`, `pack-version`, `pack-cairn-range`, `pack-identity`, `requires-shape`, `contributes-shape`, `contributes-path`, `manifest-field-unknown` | The manifest follows `docs/SPEC.md`: id grammar and reserved ids, a semantic `version`, a valid `cairn` range, `identity.terms`, `requires` (`packs` and `engines`: known engine ids or `x-` ids, valid ranges) and `contributes` shapes, unknown fields (warn) |
| `kind-refused` (error), `kind-reserved`, `kind-unknown`, `kind-key`, `kind-layer` | `contributes` names only kinds from the protected registry: `hook` and `connector` are refused (the pack is skipped at load); reserved and unknown kinds warn and are not loaded |
| `schema-migrate` (info), `schema-unsupported`, `schema-invalid` | The manifest uses `cairn.pack/2`; a `cairn.pack/1` file is read as-is and `cairn update` or `cairn pack migrate` rewrites it; a newer schema is skipped |
| `cairn-version-unsatisfied` | The `cairn` range of the pack includes the running Cairn (otherwise the pack is skipped at load) |
| `core-depends-on-org` (error) | A core pack neither `requires` an org pack nor mentions a qualified id of one (`<org pack>:<name>`) anywhere in its files |
| `org-term-outside-org-pack` (error) | No file of a non-org pack contains an organisation term (an org pack's id or its `identity.terms`, case-insensitive), file paths included. Exceptions come from `leak-allowlist.json` (path, term, reason, `cut`, optional `max`). With `--leak-guard` the whole repository is scanned |
| `coach-protected` (error) | Only the `core` pack defines the agent `coach` and the skill `proposal-review`; no other pack, personal skill (by folder or frontmatter name), personal agent or overlay (`agent-overlay`, `agent-declare`) targets them. Names are compared canonically (case, NFKC, zero-width and combining characters, trailing dots) |
| `brand-json`, `brand-schema`, `brand-shape`, `brand-token`, `brand-token-alias`, `brand-tokens-file`, `brand-must`, `brand-contrast`, `brand-knob`, `brand-default`, `brand-freedom`, `brand-variety`, `brand-engine` (errors), `brand-legacy-drift`, `brand-field-unknown`, `brand-missing` (warn), `brand-sources` (info) | The `brand.json` of a pack that contributes `branding` follows `docs/SPEC.md`, "Branding": design tokens resolve, every must has its rule in words, knobs, defaults and moods agree, engine themes exist. An invalid `cairn.branding/2` file is an error; a `brand.json` without a `schema` (`cairn.branding/1`) never is |
| `agent-name` | Agent name is kebab-case (also enforced at load: a pack with any other name is skipped) |
| `agent-name-unique` | Agent names are unique across all packs |
| `agent-description` | Description is present |
| `agent-description-length` | Description is at most 250 characters |
| `agent-description-when` | Description has a "when to use" cue (when, use, after, before, once, if, during) |
| `agent-tools-unknown` | Tools come from the neutral vocabulary (`adapters/capabilities.mjs`): read, search, edit, run, execute, dispatch, cairn, edit-brain, edit-docs, web, todo, plus `mcp:<server>` (server name `[A-Za-z0-9._/-]+`); `all` must be alone. `browser` and `vscode` were accepted before but no adapter rendered them; they are now unknown |
| `agent-tools-empty` | `tools` is not empty: Copilot reads an empty list as "every tool". List the capabilities, or use `["all"]` on purpose |
| `agent-tools-all` (info) | The agent is unrestricted on purpose (`["all"]`) |
| `agent-mcp-undeclared` | Every `mcp:<server>` (and `cairn`, which implies `mcp:cairn`) is declared by the agent's own pack or by `core`/`brain-skill` (those two count when a pack folder is linted alone, by `cairn pack validate` and `cairn pack add`, too). Rendering also refuses (`render-failed`) a server that no available pack declares, so an unknown server can never narrow or widen an allowlist |
| `agent-run-dispatch` | An agent with run/execute and dispatch has a "Run note" section in its contract |
| `agent-dispatch-specialist` | Only the coordinator asks for `dispatch`; for any other agent it is left out of the rendered tools (the install still runs) |
| `agent-readonly-edit` | planner, qa, review, committer and researcher roles do not request edit, edit-brain or edit-docs |
| `agent-roster` | Every agent except the coordinator has a `roster` line or `"roster": false`; the coordinator has none |
| `agent-roster-length` | A roster line is one line of at most 250 characters (also enforced at render) |
| `roster-suspicious` | A roster line or built-in purpose does not start like a heading, list item or quote; does not tell the reader to ignore, override or disregard rules, instructions or guardrails; does not grant "any command"; does not weaken review ("always approve", "skip review", "ignore evidence"); and contains no secret-looking string (same patterns as `cairn security scan`). Also enforced at render: a pack whose roster line fails is skipped with a finding, not rendered |
| `coordinator-roster-anchor` | The coordinator contract has exactly one `## Team` heading (where the roster is generated) |
| `coordinator-modes-anchor` | When the coordinator's pack contributes modes, its contract has exactly one "Classify the request as exactly one mode." sentence and one `## Mode routing` heading (where the modes are generated; render refuses otherwise) |
| `pack-modes` | A `modes.json` file follows `cairn.modes/1`: at most 6 modes with an UPPER_SNAKE name of 3 to 24 characters, a one-line route and at most 4 one-line rules, every line without the `roster-suspicious` patterns (also enforced at load: the pack is skipped) |
| `builtin-allowlist` | Each `builtins.json` entry names a built-in agent of each listed harness (`builtinAgents` in `adapters/<id>/manifest.json`), the harness is `copilot` or `kiro`, the name is not a Cairn agent, the purpose is one line of at most 250 characters without the `roster-suspicious` patterns (also enforced at render), and the purpose says when to use it |
| `mcp-manifest` | Each `mcp/*.json` declaration follows the schema below, and a server name is declared once |
| `mcp-unused` (info) | A declared server that no agent requests |
| `contract-secret` | No secret-looking strings in contracts, instructions, skills or MCP declarations (same patterns as `cairn security scan`) |
| `contract-size` | Contract is at most 16 KB |
| `skill-name` | SKILL.md `name` is kebab-case and equals its folder name |
| `skill-description` | SKILL.md has a `description` |
| `skill-description-length` | A skill description is at most 1024 characters (the Agent Skills limit) |
| `skill-description-when` | A skill the model may load on its own (no `disable-model-invocation: true`) says when to use it ("Use when ..."): the model chooses a skill from its description alone |
| `skill-size` | SKILL.md is under 500 lines; longer material goes to files it references, read on demand |
| `skill-overlap` | Two model-invoked skills (any packs) do not share half or more of their description words (Jaccard over the brain's tokenizer, threshold 0.5). Skill selection degrades with look-alike skills more than with their number (arXiv 2601.04748); the threshold is a Cairn convention set above the closest shipped pair (0.35 on 2026-12-15) |
| `absolute-user-path` | No absolute user paths such as `C:\Users\...`, `/Users/...` or `/home/...` |
| `managed-marker` | Rendered files (with `--rendered`) contain `<!-- cairn:managed-file -->` |

### What the text heuristics do not catch

`roster-suspicious`, `contract-secret` and the credential-name check are pattern lists, not a model of intent. They stop careless and copy-pasted problems; they do not stop a determined author.

- The injection patterns are English phrases on one line. A rewording ("pay no attention to the rules above"), another language, split text (one half in `roster`, one in `contract`), or encoded text passes. They are checked only on roster lines and built-in purposes, which land in the coordinator's always-loaded contract; agent contracts and skills are reviewed by people.
- The weakening patterns (`always approve`, `skip review`, `ignore evidence`) match those words only.
- The secret scan finds known token shapes and `password` style assignments with a value that looks real. A secret in an unfamiliar format, or one a word or two long, passes. Excerpts of a match are never printed.
- Credential names are normalised (NFKC, zero-width and combining characters removed); long stems match anywhere (`--apitoken`, `accessToken`), short ones (`key`, `auth`, `pat`, `pass`) only as whole words (`monkey`, `author` pass). A credential hidden in an innocent name, or in a compound the stem list lacks, passes; the secret scan of every `args` entry, `command` and `url` is the second layer.
- None of this replaces code-owner review of `packs/`, which is required for every pack change.

## MCP server declarations

A pack lists the MCP servers its agents need with `"contributes": { "mcp": "mcp/" }`, one JSON file per server. An agent requests one with the capability `mcp:<server>`.

| Key | Required | Meaning |
|---|---|---|
| `name` | yes | Server name as the tools know it (`[A-Za-z0-9._/-]+`, for example `com.microsoft/azure`) |
| `purpose`, `configure` | yes | What it is for; how a user adds it (shown by `cairn doctor` and `cairn install`) |
| `managed` | yes | `true`: Cairn writes the entry into each tool's MCP config (stdio only), when an enabled agent requests the server or its pack is enabled. `false`: Cairn only checks that the user configured it |
| `transport` | yes | `stdio` (`command`, optional `args`) or `http` (`url`, https, no query) |
| `harnesses` | yes | Tools it applies to: `copilot`, `vscode`, `kiro` |
| `provided` | no | Tools that supply the server themselves (doctor reports `provided`, not `missing`) |
| `readOnlyTools` | no | Tool names of this server that only read. Kiro gets them as the entry's `autoApprove`, so they run without a prompt; every other tool still asks. The `cairn` server lists its brain reads |

Declarations never hold credentials or user config values. Any other key (for example `env` or `headers`) is a warning, and so is any key name at any depth or any `args` entry that contains a credential word (`token`, `secret`, `password`, `key`, `apikey`, `auth`, `authorization`, `bearer`, `cookie`, `credential`, `pat`; after Unicode normalisation and removal of zero-width and combining characters). Long stems (`token`, `secret`, `passw`, `pwd`, `apikey`, `bearer`, `cookie`, `credential`, `connectionstring`, `jwt`, `sas`) match anywhere in the name with separators removed (`--apitoken`, `--Pass-word`); the short ambiguous words `key`, `auth`, `pat`, `pass` match only as whole words, so `monkey` and `author` pass. Every `args` entry, the `command` and the `url` also get the secret scan. An invalid declaration is also refused when packs load: the pack is skipped with a finding (`pack-artifact`).

Declarations of the core packs (`core`, `brain-skill`) are always available, whether or not those packs are enabled; declarations of other packs count only while the pack is enabled.

## Roster and built-in agents

The coordinator's team list is generated (`core/agents/roster.mjs`): the coordinator contract keeps the `## Team` heading and its rule, and each agent's `roster` line is appended there (core roles first, then one `### <pack>` group per enabled pack). `"roster": false` hides an agent that overlaps a core role; it stays dispatchable by name. Harness built-in agents are listed under `### Harness agents (this tool only)` only when a pack allows them in `builtins.json` (`{ "allow": [{ "name", "harnesses", "purpose" }] }`); the shipped allowlist is empty.
