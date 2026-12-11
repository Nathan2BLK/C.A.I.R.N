# Security

Cairn is open source under the Apache License 2.0. It runs locally and has no server, telemetry or network listener.

## Reporting

Report a vulnerability privately through GitHub (the repository's **Security** tab, **Report a vulnerability**). Do not open a public issue. Include the version (`cairn --version`), the command, and the smallest reproduction without real secrets.

## What Cairn protects

- **Secrets**: writes, exports, shares and ingest caches refuse content that looks like a secret. `cairn security scan` checks a directory for the same patterns; the pre-push hook and CI run it.
- **Privacy**: notes marked `privacy: red` never leave the vault through MCP, export or share. Classification is fail-closed: a missing value means restricted.
- **Installs**: Cairn never overwrites a file it does not own without `--force`, backs up before every apply, and `cairn rollback` restores it. Paths are validated against allowed roots.
- **Sharing**: the pod bridge needs a registered brain with `access: write`, refuses symlink or junction escapes, requires a clean git tree, and requires `--approve`.
- **Runtime**: `cairn install --apply` refuses Node versions below the patched floor; `cairn doctor` warns.

## Not covered

See `docs/THREAT-MODEL.md`. Notably: a compromised machine, a malicious agent already allowed to read the vault, and the behaviour of the host tools (Copilot, VS Code, Kiro).
