# Definition lint

`cairn lint definitions` (or just `cairn lint`) checks the shipped definitions in `packs/`: `agents.json`, `instructions.md`, `pack.json` and every `SKILL.md`. It is deterministic and has no dependencies.

```
cairn lint [definitions] [--strict] [--json] [--rendered <dir>] [--root <packs dir>]
```

- Findings are warnings: `{ rule, severity: "warn", file, message }`. The exit code is 0.
- `--strict` exits 1 when there is any warning. The pre-push hook (`.githooks/pre-push`) and CI (`.github/workflows/ci.yml`) run `cairn check --strict`, which includes this lint (see [CHECKS.md](CHECKS.md)), so a new or changed definition that warns blocks the push.
- `--json` prints the findings as JSON; the default is a table.
- `--rendered <dir>` also checks installed or rendered `.md` files (for example `~/.cairn/rendered`).

Limits are constants in `core/lint/definitions.mjs` and are project conventions, not platform guarantees.

## Rules

| Rule | Checks |
|---|---|
| `pack-manifest` | `pack.json` parses, its name equals the folder, `contributes` paths exist, `agents.json` has an `agents` array |
| `agent-name` | Agent name is kebab-case |
| `agent-name-unique` | Agent names are unique across all packs |
| `agent-description` | Description is present |
| `agent-description-length` | Description is at most 250 characters |
| `agent-description-when` | Description has a "when to use" cue (when, use, after, before, once, if, during) |
| `agent-tools-unknown` | Tools come from the neutral vocabulary: read, search, edit, run, execute, dispatch, cairn, edit-brain, edit-docs, web, browser, vscode, todo |
| `agent-run-dispatch` | An agent with run/execute and dispatch has a "Run note" section in its contract |
| `agent-readonly-edit` | planner, qa, review and committer roles do not request edit, edit-brain or edit-docs |
| `contract-secret` | No secret-looking strings in contracts, instructions or skills (same patterns as `cairn security scan`) |
| `contract-size` | Contract is at most 16 KB |
| `skill-name` | SKILL.md `name` is kebab-case and equals its folder name |
| `skill-description` | SKILL.md has a `description` |
| `absolute-user-path` | No absolute user paths such as `C:\Users\...`, `/Users/...` or `/home/...` |
| `managed-marker` | Rendered files (with `--rendered`) contain `<!-- cairn:managed-file -->` |
