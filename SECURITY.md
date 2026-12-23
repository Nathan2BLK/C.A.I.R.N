# Security

Cairn is open source under the Apache License 2.0. It runs on your computer and sends no telemetry.

## What listens and what goes online

- **The hub** (`cairn hub`, and the desktop app, which runs it in the background) is an HTTP server bound to `127.0.0.1` only; any other address is refused. It tries port 4777, then the next five.
  - It answers only requests whose `Host` is its own address (against DNS rebinding).
  - Every request, reads, pages and files included, is refused when the browser says it comes from another site (`Sec-Fetch-Site` present and not `same-origin` or `none`). Only a top-level navigation may open the page from elsewhere, never the API.
  - The screens open in the desktop app, which gets them from Cairn with a launch key (derived from the run token, readable only by your user). Without the key, or the HttpOnly cookie it leaves, the page holds no token and says to open Cairn from the app: a browser tab opened by hand, another page or another local program gets nothing it can act with. A browser opens them only on request: `cairn hub` on macOS and Linux (no app there), `cairn hub --browser` on Windows.
  - Every write, every Workspace route, and the reads that return what people wrote (note text, search excerpts, session traces and messages, and the session names the Usage screen shows) also need the per-run token (`X-Cairn-Token`).
  - One request guard and one route table (`core/hub/server.mjs`) decide, per API route, whether the token is needed; a route cannot be added without that decision (`test/hub-guard.test.mjs` checks every row).
  - The token is never in the environment of anything the hub starts: the hub removes `CAIRN_HUB_TOKEN` from its own environment as soon as it has read it, and every child (agent CLIs, version probes, the browser, `doctor --fix` steps) gets an environment without it.
- **The MCP server** (`cairn mcp`) talks to the AI tool that started it over standard input and output; it opens no port.
- **The tool check** (`cairn portability check`, only when you type it) starts the AI tools installed on this computer, each once, in a temporary home folder that is deleted afterwards. Cairn answers them itself on a random port of `127.0.0.1`, below a random path, and closes it when the check ends. No token of your terminal is passed on. The tools are the real programs: their own updates or telemetry may still go out. Results (levels, versions, dates) are kept in `~/.cairn/portability/checks.json`.
- **Network calls** happen only for what you start or allow: `cairn update` and the hub's update check run `git fetch` on the Cairn clone's upstream; Cairn's own jobs you turn on (Scheduled) pull connected brains, commit, merge and push the shared brains you chose on this computer (`brains-share`; chosen brain by brain in `~/.cairn/hub/shared-brains.json`, so nothing written in a brain can turn it on; privacy-red notes never leave this way), back up yours and check packs and Cairn for updates; an AI task you schedule starts that AI tool, which goes online as it does when you use it, and opens web pages only if you allowed it for the task; `cairn pack add`, `pack update` and `pack outdated` run git on the pack address you gave; the desktop app checks GitHub releases for a new version (signed updates, installed only when you click); once you allow it, the hub reads your Copilot quota from GitHub. Nothing else goes online. See the [Hub API](docs/hub/API.md) for the exact list.
- **The list of outbound calls**: each time Cairn itself goes online it writes one line on your computer (`~/.cairn/state/egress.jsonl`: the time, git or a direct request, the verb and the host; never a path, a whole address or a login). `cairn guarantees journal` shows it, `off` stops it and `clear` empties it. It does not see what the AI tools themselves send, nor the desktop app asking GitHub whether a new version exists.

## Supported versions

Security fixes go into the next release of the latest version line; older versions do not get separate fixes. Update to the latest release (the desktop app proposes it; from a clone, `cairn update`). What stays compatible when you update is in [What Cairn 1.0 keeps stable](docs/STABILITY.md).

## Reporting

Report a vulnerability privately through GitHub (the repository's **Security** tab, **Report a vulnerability**). Do not open a public issue. Include the version (`cairn --version`), your operating system, the command or screen, and the smallest reproduction without real secrets.

Reports the maintainer most wants:

- a web page, another local program or an agent that gets past the hub guard or approves its own Workspace requests;
- a `privacy: red` note, a secret or a path reaching an agent, an export, a share or a backup remote;
- a pack, a brain, a cloned repository or a note that makes Cairn run code or write outside its folder;
- anything that weakens the signed update path or the release workflow.

Reports that need an already compromised machine or account, or that are about the host tools themselves (Copilot, VS Code, Kiro, Claude Code), are out of scope; see [Not covered](#not-covered).

## What Cairn protects

- **Secrets**: one set of rules (`core/security/secrets.mjs`) finds secrets everywhere Cairn looks: writes, exports, shares, ingest caches, `cairn brain sync --push`, `cairn backup run`, and every brain MCP answer, which is redacted. `cairn security scan` checks a directory with the same rules; the pre-push hook and CI run it.
- **Privacy**: notes marked `privacy: red` never leave the vault through MCP, export or share, however the label is written (case, quotes, comments, lists and duplicate keys are folded). Classification is fail-closed: a missing or unknown value means restricted.
- **Untrusted text**: note text that reads like instructions to an AI is flagged and followed by a data notice in MCP answers. Shipped packs, adapters and templates cannot contain hidden Unicode characters.
- **Agent sessions**: at "Accept edits", Cairn accepts an edit on its own only for an absolute path that really leads inside the session folder (links, junctions, hard links, Windows long-path, UNC, stream and short-name forms checked), and never for files that run code or configure a tool (`.git/`, `.claude/`, `.kiro/`, `.vscode/`, `.github/workflows/`, `.husky/`, `.mcp.json`, `.env*`, `package.json`, `.npmrc` and similar); those are asked at Accept edits and Assisted. **Assisted** lets Cairn answer only what fixed rules find low risk; **Full trust** lets everything through for one session and at most one hour, after a warning, with a stop button. In both, your *Ask me* and *Never* rules hold, a command Cairn cannot read is asked when one of them could apply, and an action on Cairn's own settings is always asked. Neither is a sandbox: an allowed command runs with your rights, a disguised command can look harmless, and what a tool's own settings allow is not asked to Cairn. Approval cards show the whole command, and the agent's own description is labelled as written by the agent. Agent and model names and resumed session ids are checked before they reach a command line.
- **Creations**: the Workspace shows and opens only files listed as made or changed by a session, asked for by id and never by path, checked on their real path inside the session's folder at the listing and again at each read or open. Secret-like values are masked in what is shown, a web page an agent wrote is shown as text, and code files cannot be opened from there. Opening starts the system's own opener without a shell. The list is cached in `~/.cairn/workspace/creations.json`; project names and colours are in `projects.json` beside it.
- **Paths**: brain folders (add, brains folder, relink) and session folders are checked on their real paths: a link or junction to the main vault or to `~/.cairn` is treated as the vault or `~/.cairn`.
- **GitHub account**: Cairn holds no GitHub account, OAuth app or token. Besides git it does two things with GitHub. It asks the GitHub CLI already signed in on the computer (`gh api`, github.com only, fixed arguments, no shell, no Cairn secret in its environment, token never read) to make an empty private repository for a brain backup, after a preview you confirm. A repository that comes back public is reported at once; nothing of your notes is sent by that step. And, only once you allow it on the Usage screen, it reads your Copilot quota: for that one request the GitHub CLI's token is read at call time (`gh auth token`), sent to api.github.com over HTTPS only, and never stored or logged.
- **Workspace copies**: a session started "on a separate copy" works in a git worktree Cairn makes in `~/.cairn/workspace/copies/<session id>`, on a branch `cairn/<session id>` of the person's repository (plus `refs/cairn/brought/<id>`); git runs through the safe wrapper (no hooks, repository config checked). A copy is **not a sandbox** and no text presents it as one: the tool can still read other folders and go online within the approvals. Cairn writes to the person's folder only on their click (**Bring back**, all or nothing, no commit), files in that work that run commands or steer a tool (tool settings, CI workflows, hooks, env files) and links are named first and need a second confirmation. It never removes a copy that holds work not brought back, or files git ignores that exist only there, without an explicit confirmation. Each Bring back keeps the exact change it applied in `~/.cairn/workspace/landings/` (a patch of the person's own files, readable by them only, with its SHA-256), so **Undo** can take it out of the folder again; a patch whose content changed is refused, and the last 40 are kept. A closed room (operating-system isolation) is not offered: the server refuses it.
- **Sign-in of the AI tools**: when you press Sign in, Cairn runs the tool's own login command (`claude auth login`, `copilot login`, `kiro-cli login`, `codex login`; fixed arguments, no shell, no Cairn secret in its environment). The tool opens the browser and keeps the sign-in. Cairn reads no credential file and asks for no password, token or code. The address and short code the tool prints are shown to you, kept in memory while the sign-in runs, and never logged or written. `~/.cairn/workspace/signin.json` holds only "in" or "out" and a time per tool.
- **Installs**: Cairn never overwrites a file it does not own without `--force`, backs up before every apply, and `cairn rollback` restores it. Paths are validated against allowed roots.
- **Sharing**: the pod bridge needs a registered brain with `access: write`, refuses symlink or junction escapes, requires a clean git tree, and requires `--approve`.
- **Desktop app**: its pages are bundled, have a strict Content Security Policy and can call only the app commands they need; the hub page gets none. Updates are signed, bound to their version, and installed only when you click. Developer switches do not work in the installed app.
- **Runtime**: `cairn install --apply` refuses Node versions below the patched floor; `cairn doctor` warns.

## How this is checked

- [What Cairn guarantees](docs/GUARANTEES.md): every promise on this page and the front page, with how it is held. `cairn guarantees` checks them on your own installation (read-only, offline, no model) and says which ones are words only.
- [Security standards](docs/SECURITY-STANDARDS.md): numbered rules every change follows, each with the check that enforces it. `npm run security` runs the secret scan and those checks; CI runs it as its own step.
- CodeQL (JavaScript, Actions and Rust), zizmor on the workflows, cargo-deny on the desktop app's Rust crates, dependency review on pull requests, OpenSSF Scorecard, and Dependabot for actions, crates and the documentation tools.
- Every GitHub Action is pinned to a commit SHA, workflows have a read-only token by default, and the update signing key is available to one step of a job that runs only for version tags, in a protected `release` environment.
- Cairn has no runtime npm dependencies.
- The latest security review is summarised in [Security audit 2026-12](docs/security/AUDIT-2026-12.md).

## Not covered

See the [Threat model](docs/THREAT-MODEL.md). Notably: a compromised machine, another person with an account on the same computer, a malicious agent already allowed to read the vault, and the behaviour of the host tools (Copilot, VS Code, Kiro, Claude Code).
