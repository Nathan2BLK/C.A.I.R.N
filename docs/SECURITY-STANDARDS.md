# Security standards

Every change to Cairn follows these rules. Each rule has a number, so a review, a test or a commit can point at it, and each one says what checks it. **Test** means a check in `npm test` and `npm run security` that fails the build. **Workflow** means a GitHub Actions job. **Review only** means no script can check it yet: the reviewer asks the question.

Run the automatic checks locally with:

```
npm run security
```

It runs `cairn security scan --path .`, then `test/security-standards.test.mjs` (one test per rule, named after its number), `test/workflow-security.test.mjs` and `test/hub-guard.test.mjs`. CI runs the same command as its own **Security gate** step. What Cairn protects and what it does not is in [SECURITY.md](../SECURITY.md) and the [Threat model](THREAT-MODEL.md).

## Processes

- **SEC-01 No shell.** Start a program with a program name and an argument array (`execFile`, `spawn`), never through a shell. The few reviewed exceptions (Windows `.cmd` shims) pass only constant arguments or values checked against a plain-character pattern. *Test:* `SEC-01` (finds every `shell:` option that is not `false`, and checks the arguments of each exception).
- **SEC-02 No `exec` or `execSync`.** They take a command line, which a shell parses. *Test:* `SEC-02`.
- **SEC-03 No code from strings.** No `eval`, `new Function`, `vm` compilation, or `setTimeout` with a string. *Test:* `SEC-03`.
- **SEC-04 Arguments are checked before they reach a command line.** A value that comes from a user, an agent, a file or a remote (an agent name, a model, a session id, a ref, a remote) starts with a letter or a digit, so it cannot pass for an option, and paths come after `--`. *Test:* `hub-security-c.test.mjs` "argv values"; review for new values.
- **SEC-05 Programs are found by absolute path.** Look a program up once, in absolute `PATH` entries only, never in the current folder; never start a bare name with an untrusted folder as `cwd` (on Windows that folder is searched first). Use `resolveExecutable` (`core/security/executable.mjs`). *Test:* `test/security-git-contain.test.mjs`.
- **SEC-06 Children never get Cairn's secrets.** Every process the hub, Workspace or the service starts gets its environment from `childEnv()` (`core/security/child-env.mjs`), which drops `CAIRN_HUB_TOKEN`. Never pass `process.env` itself or a copy of it. *Test:* `SEC-06`; `hub-guard.test.mjs` "childEnv".

## Git

- **SEC-07 One git runner.** Git runs only through `core/security/git.mjs`: hooks off (`core.hooksPath` to an empty folder, except the brain guard's commit), `core.fsmonitor=false`, `protocol.ext.allow=never`, no submodule recursion, a repository whose own config names a program (`core.sshCommand`, credential helper, `core.fsmonitor` set to anything but the literal switch `true` or `false` (git's built-in monitor, which Git for Windows and `feature.manyFiles` write; no program, and `-c core.fsmonitor=false` outranks it anyway), filters, `include.path`…) refused, no credential helper or `sshCommand` from the repository, `GIT_TERMINAL_PROMPT=0`, `--` before paths, refs and remotes that do not start with `-`, and the absolute git from SEC-05. *Test:* `SEC-07` (no other file starts `git`) and `test/security-git-contain.test.mjs`.
- **SEC-08 A folder's own git config is not trusted.** Brains, packs and clones Cairn did not create may carry `.git/config`, hooks or filters written by someone else. Cairn pulls in the background only from clones it made, and `core.symlinks=false` stays set in them. *Review only.*

## Files and paths

- **SEC-09 Containment is checked on real paths.** Whether a path is inside a folder is decided by one helper on real paths (links and junctions resolved; on Windows also `\\?\`, UNC, streams, short names and trailing dots), never by comparing text. *Test:* `hub-security-c.test.mjs` "edits level", "brain folders"; review for new callers.
- **SEC-10 Writes are atomic and keep their modes.** State and configuration files are written to a temporary file, then renamed (`core/fs/atomic.mjs`). A rewritten file keeps its original mode; files that can hold secrets are `0600` and their folders `0700`. Never write through a symbolic link. *Review only.*
- **SEC-11 Temporary folders come from `mkdtemp`.** Never build a predictable name in the shared temp folder, and never use the temp folder itself as a working folder: another local user can create it first. *Test:* `SEC-11`.
- **SEC-12 Walks and copies do not follow links.** Listing, copying and scanning use `lstat` and skip links, so a link cannot pull files from outside into a backup, an export or a share. *Review only.*

## Network

- **SEC-13 Servers listen on 127.0.0.1 only.** *Test:* `SEC-13`; `hub.test.mjs` "no outbound network".
- **SEC-14 Every hub request goes through the one guard.** It checks `Host` (against DNS rebinding), refuses a request another site's page makes (`Sec-Fetch-Site`, `Origin`), and asks for the per-run token on every write and every Workspace route. A route is added to the route table with its decision, or it does not exist. *Test:* `hub-guard.test.mjs`.
- **SEC-15 Outbound requests are HTTPS, refuse redirects and have a timeout.** `fetch` calls pass `redirect: 'error'`. Plain `http://` is for loopback only. *Test:* `SEC-15` (redirects and plain http); timeouts are review only.
- **SEC-16 TLS is always verified.** No `rejectUnauthorized: false`, no `NODE_TLS_REJECT_UNAUTHORIZED`. *Test:* `SEC-16`.
- **SEC-17 Nothing goes online unless the user started it or allowed it.** A new network call is listed in [SECURITY.md](../SECURITY.md) and the [Hub API](hub/API.md), its file is added to `EGRESS_MAP` (`core/guarantees/registry.mjs`) with its reason, and it writes its line in the list of outbound calls (`noteEgress`; git commands do it in the one git runner). A file that starts programs is classified in `PROGRAM_MAP`; only three may start an AI tool. *Test:* `hub.test.mjs` "no outbound network"; `guarantees-egress.test.mjs` "egress map", "AI tools are started from a closed list of files".
- **SEC-18 Secrets, tokens and nonces come from `node:crypto`.** Never `Math.random`. *Test:* `SEC-18`.

## Data

- **SEC-19 Labels are read by one module.** A note's `privacy` and `classification` are read only through `core/brain/labels.mjs`: case, quotes, comments, lists and duplicate keys are folded, and an unknown value counts as red or restricted (fail closed). *Test:* `SEC-19`; `brain-labels.test.mjs`.
- **SEC-20 One secret rule set.** Every check that looks for secrets (writes, export, share, ingest, sync, backup, the guard, `cairn security scan`, MCP answers) uses `core/security/secrets.mjs`. A new rule comes with a positive and a negative sample and runs in linear time. *Test:* `secret-rules.test.mjs`.
- **SEC-21 MCP answers are filtered, and untrusted text is labelled.** Every brain MCP answer goes through secret redaction; absolute paths and raw errors never leave the server. Note text that reads like instructions to an AI carries `flags`, followed by a `dataNotice`. *Test:* `brain-write-safety.test.mjs` "MCP answers never carry a secret"; `brain-ladder.test.mjs` "injection".
- **SEC-22 Merges refuse unsafe keys.** A JSON merge of a request body or a file refuses `__proto__`, `constructor` and `prototype` (`core/security/safe-keys.mjs`) or uses own-property lookups only. *Test:* `SEC-22`; `hub-security-c.test.mjs` "refuse __proto__".
- **SEC-23 Untrusted content is data.** Text from notes, foreign brains, packs, ingested pages and agents never becomes a command line, a path outside its folder, a front-matter key or a trusted instruction. Serialized values are quoted when they hold a line break or a control character. *Test:* `brain-write-safety.test.mjs`; review.
- **SEC-24 No hidden Unicode in what agents read.** Zero-width characters, bidirectional controls and Unicode tag characters are refused in shipped packs, adapters, brain templates, the vault template, the hub and app pages, and the MCP tool definitions (the "Rules File Backdoor" class). A byte order mark at the very start of a file is allowed. *Test:* `SEC-24`.
- **SEC-25 MCP tools change only on purpose.** The names, descriptions, input schemas and annotations of the MCP tools are compared with `test/fixtures/mcp-tools.snapshot.json`, so any change shows in review. After a deliberate change, run `UPDATE_SNAPSHOTS=1 node --test test/security-standards.test.mjs` and commit the new snapshot. *Test:* `SEC-25`.
- **SEC-26 MCP input schemas are closed.** Every object in a tool's input schema has `additionalProperties: false`, or is a map with typed values and a `maxProperties` bound. Every tool says whether it is read-only, and a write tool says whether it is destructive. *Test:* `SEC-26`.

## UI (hub and desktop pages)

- **SEC-27 No markup from strings.** No `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `dangerouslySetInnerHTML`, `srcdoc` or `document.write`. Text goes through Preact text and attribute binding. *Test:* `SEC-27`; `desktop-app.test.mjs` "never build markup from strings".
- **SEC-28 Links keep only safe schemes.** Links rendered from notes keep `https:`, `http:` and `mailto:` only and open with `rel="noopener noreferrer"`; app routes are constant `#/` paths. *Test:* `SEC-28`.
- **SEC-29 A strict Content Security Policy.** The hub, its `/docs` and the desktop pages load nothing from the network and run no inline script. *Test:* `hub-ui.test.mjs` "CSP"; `docs-site.test.mjs` "docs CSP"; `SEC-33`.

## Packs and adapters

- **SEC-30 What a pack can do is shown and reviewed.** Managed MCP commands, tools it calls read-only, skill and agent capabilities (`allowed-tools`, `hooks`, commands that run when a skill loads) are shown when a pack is added, updated or enabled. An unattended update never brings a new capability or follows a moved tag: it waits for the user. *Test:* `test/security-install-e.test.mjs`. A recipe is data that Cairn carries out: a step that runs a program, writes a file or contacts an address is never added to that list. *Test:* `test/recipes.test.mjs`.
- **SEC-31 Every hook and MCP entry starts Cairn by absolute path.** A bare `cairn` lets a repository's own `cairn.cmd` run on Windows. *Test:* `SEC-31` (the remaining bare entries are in the allowlist until they move).
- **SEC-32 Cairn never approves a third party's tool for the user.** Kiro `autoApprove` lists come only from shipped or organisation packs; Workspace "Accept edits" approves only edits inside the session folder that are not code or tool configuration, and asks for everything else. "Assisted" approves only what the fixed rules of `core/workspace/autonomy.mjs` find low risk. "Full trust" is the person's own choice: confirmed for each session (400 `confirm_full_trust` without it), one hour at most, never stored, inherited or offered by the CLI; the person's "ask me" and "never" rules win at every level. *Test:* `hub-security-c.test.mjs` "edits level"; `workspace-autonomy.test.mjs`; review for packs.

## Desktop app

- **SEC-33 The app's pages stay local.** `tauri.conf.json` has a CSP with `script-src 'self'` and `object-src 'none'`, no `dangerous*` switch set, and capabilities for named windows only, with no `remote` origin, no wildcard and no shell, file system or HTTP plugin. `withGlobalTauri` is allowed only while that holds. *Test:* `SEC-33`; `desktop-app.test.mjs`.
- **SEC-34 Developer switches do not work in the installed app.** `CAIRN_REPO` and `CAIRN_NODE` are compiled out of release builds; the DevTools port also needs a machine setting only an administrator can write. *Test:* `SEC-34`.
- **SEC-35 Navigation is locked.** The window goes only to the bundled pages and the hub's own address; new windows are refused, and other links open in the system browser from Rust. *Review only* (`desktop/src-tauri/src/main.rs`).

## CI and supply chain

- **SEC-36 Workflows are least privilege.** Every action pinned to a full commit SHA with its version in a comment; read-only default token, with write permissions per job; `persist-credentials: false` on every checkout; no `${{ }}` expression inside a `run:` script (values go through `env:`). *Test:* `workflow-security.test.mjs`. *Workflow:* zizmor (`security.yml`), CodeQL for Actions (`codeql.yml`).
- **SEC-37 Secrets are scoped to one step.** A secret is set on the step that needs it, and the update signing key only on the signing step of the tag-only `sign` job, in the `release` environment. *Test:* `workflow-security.test.mjs` "desktop workflow".
- **SEC-38 No runtime dependencies.** `package.json` has no `dependencies`, no install scripts, and runtime code imports only Node built-ins and its own files. Build tools have committed lockfiles (`desktop/src-tauri/Cargo.lock`, `docs-site/package-lock.json`) or exact versions installed with `--ignore-scripts`. *Test:* `SEC-38`. *Workflow:* dependency review, cargo-deny, Dependabot (7-day cooldown).
- **SEC-39 Static analysis stays green.** CodeQL (JavaScript, Actions, Rust), zizmor, cargo-deny and OpenSSF Scorecard run in CI; a new high finding blocks the merge or gets a written dismissal reason. *Workflow:* `codeql.yml`, `security.yml`.

## Release

- **SEC-40 The security gate runs before every merge and push.** CI runs `npm run security`; the pre-push hook runs the secret scan (with the leak guard) and `npm test`, which includes these checks. *Test:* `SEC-40`.
- **SEC-41 Updates are signed and tags are the owner's.** App updates are signed (minisign key compiled in, signature bound to the version, HTTPS endpoint), installed only when the user clicks, and signed only by the tag-only release job. Only the owner can create `v*` tags (repository ruleset). *Test:* `workflow-security.test.mjs`, `desktop-app.test.mjs`; the ruleset is a repository setting, *review only*.

## Exceptions

An exception is an entry in [`test/fixtures/security-allowlist.json`](../test/fixtures/security-allowlist.json), under its rule number:

```json
{ "file": "core/verify/live.mjs", "match": "text on the line", "reason": "why this is safe, or what removes it" }
```

- The reason says why the code is safe, or what change will remove the entry. An entry without a reason fails.
- An entry that no longer matches anything fails too, so the list only shrinks: remove it when the code moves.
- An exception is reviewed like code: the pull request says which rule it bends and why.
- A rule that a check cannot see (review only) is bent in the pull request description, with the same kind of reason.

Report a problem with these rules, or a way around them, as described in [SECURITY.md](../SECURITY.md#reporting).
