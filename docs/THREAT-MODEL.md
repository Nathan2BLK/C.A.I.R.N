# Threat model

Scope: Cairn CLI, the MCP server, the installed adapters, and the share bridge. Untrusted input = ingested Confluence/Jira content, notes from other brains, and anything an agent writes.

| Asset | Threat | Control | Residual risk |
|---|---|---|---|
| Vault secrets | Agent or user writes a token into a note | Secret guard on write, export, share, ingest cache; `cairn security scan`; pre-push hook | New secret formats are not detected until a rule is added |
| Private notes | Leak to an agent, export or pod | `privacy: red` hidden from MCP, export and share; fail-closed classification | Restricted notes stay readable by the owner's own agent by design |
| User config files | Install clobbers hand-written files | Ownership markers, no overwrite without `--force`, backup, `cairn rollback` | A user can force an overwrite |
| Filesystem | Path traversal or symlink escape in share/import/rollback | Allowed roots, junction guard, rollback path validation | Race between check and write on a shared machine |
| Pod brains | Writing to a brain you do not own | Registry `access: write`, clean git check (fails closed), mandatory `--approve`, share log | Trust in the pod's reviewers |
| Ingested content | Prompt injection in Confluence/Jira pages | Treated as data (vault contract rule 10); cached, not executed. `brain_ask` excerpts and `brain_get` sections carry `flags` when the text reads like instructions to an AI (ignore-instructions phrasing in English or French, role tags, send-to-URL, hidden characters) and are followed by a `dataNotice` that restates the user's task | Agents may still follow injected text; the patterns catch the blatant cases only (rule detectors measure near-perfect precision but single-digit recall), so a note without flags is not proven clean; human review stays the control |
| Network | SSRF or redirect abuse in ingest | Configured hosts only, `redirect: 'error'`, tokens from env, never stored in the vault | No redirect-hop allow-list beyond refusing redirects |
| Runtime | Vulnerable Node | Patched-version floor: doctor warns, install refuses | Floor must be updated by hand |
| Supply chain | Dependencies | No runtime npm dependencies; CI on GitHub-hosted runners (Ubuntu on Node 22 and 24, Windows before merge to main) | Actions are pinned by major version; review updates |

## Out of scope

Compromised workstation or account, malicious host tools, physical access, and the confidentiality of the OneDrive/git remote that stores the vault.

## Known open items

- The e2e real-home guard compares only top-level mtimes.
- Cached ingest sources are written without the secret guard.
- Real behaviour of hooks and MCP in each host tool is verified by handshake only, not in a live session.
