# Troubleshooting

## Start with a report

```powershell
cairn --version
cairn doctor --json
cairn brain info --json
```

Do not include credentials, tokens, private note bodies, or full private config files when sharing diagnostics.

To send everything at once, write a support bundle:

```powershell
cairn doctor --report                      # ~/.cairn/support/cairn-report-<time>.json
cairn doctor --report --out report.json    # or a file you choose; --json prints where and what was redacted
```

It is one JSON file (schema `cairn.support-bundle/1`): Cairn, Node and OS versions, the `cairn doctor --json` report, the install state (installed files, changed blocks, drift, lock, tools present and configured), the enabled packs with their versions, a brain summary (registered brain ids, kinds, access, location, note counts; never note titles, bodies or brain paths), the last 50 lines of the hub service log (and of its previous file) and the last background job results (`hub/maintenance-state.json`). Hub job logs live in memory only and are not in it. What it could not include is listed in `omitted`.

Everything is redacted before it is written: your home folder becomes `~` (a Cairn home outside it `<cairn-home>`), your user name `<user>` (a common account name such as `user` or `admin` only inside paths), the machine name `<machine>`, emails `<email>`, and every match of Cairn's secret rules (tokens, keys, connection strings, URL logins) `[redacted: <kind>]`. The file is then scanned again with `cairn security scan`'s rules, and a leftover finding refuses the write. `redaction` in the file counts what was replaced. Read it before you share it: only you know what else in it is private, such as a project name in a folder.

## Let doctor fix what is safe

```powershell
cairn doctor --fix            # the plan: what would run, what it fixes, what it writes; nothing is changed
cairn doctor --fix --apply    # runs the safe steps one by one and reports each result
```

`--fix` gathers the findings of `cairn doctor` and, when a brain is found (or given with `--vault`), of `cairn brain doctor`. Only these Cairn commands are ever run for you, in this order:

| Step | Fixes | Writes | Network |
|---|---|---|---|
| `cairn install --apply` | installed files missing or changed (`installed-drift`, `installed-blocks-changed`), `pack-lock-drift`, `pack-unlocked`, `mcp-missing` for a server Cairn manages | rendered tool files, manifest, `packs.lock.json`; every changed file is backed up first (`cairn rollback`) | no |
| `cairn pack sync` | an external pack that no longer matches its pin (`pack-pin-mismatch`) | the pack's folder, replaced by the pinned content (to keep your changes, run `cairn pack update <id>` instead) | yes: git download from the pack's repository, no paid service |
| `cairn brain card sync` | `card-copy-stale` | the brain's `_brain/brains.json` | no |
| `cairn brain index` | `index-missing`, `index-outdated` | the brain's `_brain/cache/` | no |

Everything else is listed under **Manual** with its `fix` line and why Cairn does not run it (not on the allowlist, no automatic fix, or needs a brain). A failing step is reported with its exit code and output, and the next step still runs; the command then exits 1. After `--apply`, doctor runs again and reports how many findings are left and how many still have a safe fix. `--json` gives `steps`, `manual`, `results` and `after`.

## Common problems

| Symptom | Action |
|---|---|
| `cairn` is not found | Run `node <clone>\cli\bin\cairn.mjs ...`, or add a local launcher to `PATH`. |
| `Vault: ...` missing or wrong | Set `CAIRN_BRAIN` to the vault root and restart the terminal/editor, or run inside that vault. Verify with `cairn brain info`. |
| Vault is not v2 | Preview `cairn brain migrate --to 2`, then apply on a clean git tree. Use `migrate --rollback` if needed. |
| Search returns nothing | Check note eligibility and privacy filters (`cairn brain index` lists typed notes left out). Read the stderr of `cairn brain search`: `Index may be stale: <reason>` means the index could not be refreshed (often another process holding `_brain/cache/index.sqlite`); retry, or run `cairn brain index`. |
| `cairn` MCP is not listed | Run `cairn install --apply`, restart or reload the agent tool, and check its MCP panel. |
| Copilot or Kiro says the command is missing | Ensure the same `cairn` launcher visible in the terminal is also visible to the desktop process; restart it after changing `PATH`. |
| Install reports an unowned conflict | Inspect the existing file. Only use `--force` if overwriting it is intentional. |
| A tool does not show a Cairn agent, or the coordinator cannot start a role | Run `cairn verify` (or `cairn verify <tool>`): each failing row names the file and the fix, usually `cairn install --apply`. |
| You lost a brain, or set up a new computer | `cairn backup restore --to <empty folder>` (add `--from <remote>` on a computer without your Cairn config) rebuilds it from its last backup and lints it; `cairn backup status --vault <brain>` shows what the last backup lacks. |
| An install changed the wrong thing | Run `cairn rollback`, or target a known timestamp with `rollback --to <timestamp>`. |
| You want Cairn out of your tools | `cairn uninstall` lists what it wrote; `cairn uninstall --apply` removes it after a backup (`cairn rollback` undoes it). Edited files are kept unless `--force`. |
| `cairn doctor` shows a `Drift` row | An installed file was modified or removed since Cairn wrote it (warning only). Review the diff against the rendered copy under `rendered/`, then run `cairn install --apply` to restore it; the previous bytes are backed up. |
| `cairn doctor` reports `engine-missing` or `engine-version` | A tool an enabled pack needs (Slidev, python-pptx, Pandoc, Playwright's Chromium) is absent or outside the required versions. Cairn installs nothing: run the commands on the `fix` line, then `cairn doctor` again. `cairn doctor --engines` lists every known engine. |
| Update reports a dirty clone | Commit or stash Cairn clone changes. `cairn update --apply` never commits or discards them. |
| Update cannot fast-forward | The local clone is ahead or diverged. Reconcile the branch manually, then rerun `cairn update --check`. |
| Share apply is refused | Confirm the proposal still matches, the target is clean, the selected brain is registered with write access, and `--approve` names proposal IDs or `all`. |
| Ingest cannot authenticate | Keep credentials in environment variables named by the connector config; do not put tokens in `_brain/config.json`. |
| MCP cannot read a note | Personal-visibility and red-privacy notes are intentionally hidden from MCP. Try the local CLI if the vault owner should see them. |

## Narrow the failure

Test MCP with a fresh agent session and one simple prompt: “Use Cairn to show the brain context.” If that fails, test the command directly:

```powershell
cairn mcp serve --vault C:\path\brain
```

That command waits for MCP JSON-RPC on standard input, so no prompt or normal shell output is expected. Stop it with Ctrl+C.
