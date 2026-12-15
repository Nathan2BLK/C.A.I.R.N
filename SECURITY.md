# Security

Cairn is open source under the Apache License 2.0. It runs on your computer and sends no telemetry.

## What listens and what goes online

- **The hub** (`cairn hub`, and the desktop app, which runs it in the background) is an HTTP server bound to `127.0.0.1` only; any other address is refused. It answers only requests whose `Host` is its own address (against DNS rebinding), and every `POST` or `PUT` needs the per-run token it puts in its page (`X-Cairn-Token`) and a same-origin request. It tries port 4777, then the next five.
- **The MCP server** (`cairn mcp`) talks to the AI tool that started it over standard input and output; it opens no port.
- **Network calls** happen only for what you start or allow: `cairn update` and the hub's update check run `git fetch` on the Cairn clone's upstream; `cairn pack add`, `pack update` and `pack outdated` run git on the pack address you gave; the desktop app checks GitHub releases for a new version (signed updates, installed only when you click); once you allow it, the hub reads your Copilot quota from GitHub. Nothing else goes online. See the [Hub API](docs/hub/API.md) for the exact list.

## Supported versions

Security fixes go into the next release of the latest version line; older versions do not get separate fixes. Update to the latest release (the desktop app proposes it; from a clone, `cairn update`). What stays compatible when you update is in [What Cairn 1.0 keeps stable](docs/STABILITY.md).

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
