# Troubleshooting

## Start with a report

```powershell
cairn --version
cairn doctor --json
cairn brain info --json
```

Do not include credentials, tokens, private note bodies, or full private config files when sharing diagnostics.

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
