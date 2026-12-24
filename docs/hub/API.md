# Cairn Hub API (`cairn.hub/1`)

The contract between `cairn hub` (the local server) and the hub UI. The UI reads only this API; it never reads files. All examples use invented data.

## Server

```
cairn hub [--port 4777] [--no-open] [--browser] [--home <dir>] [--vault <dir>]
```

- Binds `127.0.0.1` only. Any other `--host` is refused. A busy port is reported and the next 5 ports are tried.
- Serves the prebuilt UI from `hub/ui/` in the Cairn install. When `hub/ui/index.html` is missing, it serves a built-in page that lists the endpoints.
- `index.html` gets a per-run random token, `<meta name="cairn-token" content="...">`, only when Cairn itself sent the client: `GET /?launch=<key>` (the address the desktop app opens, and `cairn hub` opens in a browser; `cairn service status --json` gives it as `openUrl`) answers 303 to the same page without the key and sets the cookie `cairn_hub` (HttpOnly, SameSite=Strict, the key, never the token). The page with the cookie gets the token; without it, a short page that says to open Cairn from the app, and no token. A wrong key is 403 `bad_launch`. The key is derived from the token (`core/hub/launch.mjs`), so it changes when the token does.
- Send the token back as `X-Cairn-Token`. The UI sends it on every call.
- Serves the documentation site from `docs-site/dist` at `/docs/` (built at each release and committed; `/docs` redirects to `/docs/`, a missing page gets the site's 404 page, and without a built site `/docs/` answers 404 with how to build it). When the site was built for another Cairn version than the one running, each page starts with a short notice saying both versions.
- Paths without an extension that are not files return `index.html`, so client-side routes work. A missing asset returns 404. Dot segments, backslashes, NUL bytes and links leading outside `hub/ui/` are refused.
- Opens the default browser unless you pass `--no-open`. Ctrl+C stops the server and any running jobs.
- The vault is resolved in this order: `--vault`, then `CAIRN_BRAIN`, then `vault` in the Cairn config, then the current directory.
- The server makes no outbound network call of its own, with exceptions you trigger yourself: once you allow it (`usage-quota-access`), it reads the Copilot quota from `https://api.github.com/copilot_internal/user` on an explicit refresh or at most every 15 minutes (off by default; see [Copilot quota from GitHub](#copilot-quota-from-github-opt-in)); and `pack-add` or `pack-update` with a git source runs `git fetch` on the https address you typed, only when you press **Check the pack** or confirm (see [Packs from a repository](#packs-from-a-repository)); `pack-check` (Setup › Packs › **Check for updates**) runs `git ls-remote` on the address of each pack you added; `brain-remote` with `create: true`, `GET /api/github` and `GET /api/github/repos` start the GitHub CLI of this computer (`gh api` to `github.com`, see [`GET /api/github`](#get-apigithub)), and `POST /api/github/signin` starts its own sign-in; and `update-check` with `fetch: true` (Setup › Updates › **Check for updates**) runs `git fetch` on the upstream of the Cairn clone. Without `fetch`, `update-check` compares with the upstream as last fetched, and `update-apply` never fetches.

## Packs from a repository

Setup › Packs › **Add a pack…** does what `cairn pack add <url> --ref <tag> [--org]` does, with the same checks (core/pack-source/add.mjs, run in a worker so the hub keeps answering during the fetch):

1. You paste the https address of the pack repository, a tag or full commit id (recommended; empty takes the default branch), and tick **Organization pack** only for your organization's pack (`--org`).
2. **Check the pack** previews: git fetches the pack shallowly (no hooks, submodules or links), Cairn runs the pack contract and shows the id, version, agents, skills, the commit read and the content hash. Nothing is written.
3. **Add the pack** fetches again with the previewed content hash as `sha256`: if the repository changed in between, it is refused (`hash-mismatch`) and nothing is installed. The pack is added turned off; its switch then previews the files it writes, like any pack.

A private repository is read with your git credential manager: the hub never asks for, receives or stores a password, and URLs with credentials are refused. Refusals keep their reason: `error.reason` is the core code (`fetch-failed`, `pack-invalid`, `hash-mismatch`, `pack-exists`, `pack-enabled`...), `error.hint` says why a fetch failed (`auth`: not signed in, or no access; `ref`: no such tag or commit; `network`: host, VPN or proxy), and `error.findings` lists the contract errors. HTTP status: 400 bad arguments, 404 unknown pack, 409 refused, 422 contract or hash, 502 fetch.

`GET /api/install` marks each added pack in `packs.available` with `origin: "external"`, `source`, `ref`, `commit`, and `skipped` with `problems` when Cairn does not load it (changed since it was pinned): the row offers **Update…** (git sources) and **Remove…** (when off).

## Security

| Measure | Rule |
|---|---|
| Bind | `127.0.0.1` only |
| Host check (DNS rebinding) | `Host` must be `127.0.0.1:<port>` or `localhost:<port>`; otherwise 403 `bad_host` |
| Every request (pages, files, `/docs`, the API) | One guard (`guardRequest` in `core/hub/server.mjs`). `Sec-Fetch-Site`, if present, must be `same-origin` or `none`, reads included (403 `bad_origin`); only a top-level navigation (`Sec-Fetch-Mode: navigate`) from elsewhere may open a page, never the API. On the API, `Origin`, if present, must be the hub origin (403 `bad_origin`). Each API route has a row in the server's route table saying whether it needs the token; a request matching no row is 404, or 405 when only the method differs |
| Reads (`GET`) | No token, except reads that return what people wrote: `/api/brain/note`, `/api/brain/search`, `/api/brain/search/all`, `/api/agents/work/session`, `/api/agents/work/messages`, `/api/usage/session-titles`, `/api/schedules`, `/api/learning` and `/api/workspace/**` (403 `bad_token` without it). The UI sends the token on every call |
| Writes (`POST`, `PUT`) | `X-Cairn-Token` must equal the run token (403 `bad_token`); `Origin`, if present, must be the hub origin, and `Sec-Fetch-Site`, if present, must be `same-origin` or `none` (403 `bad_origin`); body must be a JSON object (400 `invalid_json`; a non-JSON `Content-Type` gets 415) of at most 64 KB, 1 MB under `/api/workspace` (413 `body_too_large`) |
| Headers on every response | `Content-Security-Policy: default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cross-Origin-Resource-Policy: same-origin`, `X-Frame-Options: DENY` |
| Documentation (`/docs`) | Same headers and path rules (no dot segment, backslash or NUL; nothing outside `docs-site/dist`). The app's CSP above is unchanged; `/docs` responses get their own policy: `default-src 'self'; img-src 'self' data:; style-src 'self'; style-src-attr 'unsafe-hashes' <hashes>; script-src 'self' 'wasm-unsafe-eval' <hashes>; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`. The hashes are the `sha256` of each inline script and inline style attribute of that page, computed when it is served (the site generator inlines a few). Never `'unsafe-inline'`. `'wasm-unsafe-eval'` lets the search compile its WebAssembly; it does not allow JavaScript `eval`. Other files under `/docs` get the same policy without hashes (the search runs in a worker, which takes its policy from its own response). Pages never receive the run token |
| Caching | `Cache-Control: no-store` on `/api/*` and `index.html` |
| Shared screens | Paths under the user profile are shown as `~`. Notes with `privacy: red` are hidden unless the `showRestricted` setting is true, and each hidden note is counted in `notes`. |
| Shells | Actions call core functions directly, and no user input reaches a shell. Long actions run in a worker thread. |

## Envelope

Success (`GET` and actions):

```json
{ "schema": "cairn.hub/1", "resource": "overview", "generatedAt": "2026-12-08T09:00:00.000Z", "data": {}, "notes": [] }
```

`notes` lists anything skipped, missing, stale (with its age) or hidden. Nothing is dropped silently.

Error:

```json
{ "schema": "cairn.hub/1", "error": { "code": "not_found", "message": "No API resource at /api/nope" } }
```

| Status | Codes |
|---|---|
| 400 | `invalid_query`, `invalid_arguments`, `invalid_json`, `invalid_settings`, `bad_path` |
| 403 | `bad_host`, `bad_token`, `bad_origin`, `bad_launch`, `restricted` |
| 404 | `not_found`, `unknown_action`, `no_vault` |
| 405 | `method_not_allowed` |
| 409 | `refused` (a core safety refusal, for example a proposal in the wrong state or a link under the Cairn home), `job_running` (also carries `jobId`), `update_check_failed`, `config_unreadable` (a Cairn file such as `~/.cairn/config.json` or the install manifest is not valid JSON; the message names the file and says to fix or remove it; the `repair-file` action can move it aside), `nothing_to_repair` (`repair-file` on a file that is missing or reads fine) |
| 413 | `body_too_large` |
| 415 | `unsupported_media_type` |
| 500 | `internal`, `brain_scan_failed`, `install_failed`, `audit_unreadable` |

## Freshness

`GET` endpoints never run audit, replay or baseline. They read the saved results. The overview answers from caches that are warmed at start:

| Source | Cache | Stale note after |
|---|---|---|
| brain scan (notes, lint, skipped) | 60 s, refreshed after the request | n/a |
| doctor | 60 s, computed in a worker thread (the server keeps answering). The programs packs need (`requires.engines`) are looked up at most every 10 minutes, never because of a change made in the app; the `doctor` and `doctor-fix` actions look again at once | n/a |
| `cairn check` | 10 min, computed in a worker thread in the background; `health.check` is `null` until the first run ends | n/a |
| install state (rendered artifacts, budget, pending install) | 30 s; warmed at start with the brain scan and doctor, in parallel | n/a |
| ledger, session summary, audit, replay, baseline files | re-read when size or mtime changes | ledger 1 day, audit 7 days, replay 7 days, baseline 30 days |

## GET endpoints

### `GET /api/overview`

The aggregate for the first screen. It answers in less than a second from cached results.

- `usage.week.units[unit].exact`: true for the exact Copilot unit (`nano_aiu`).
- `trend`: the last 7 UTC days in `trendUnit`. Units are never converted.
- `owner`: the vault owner (`owner` in `_brain/config.json`), or the login id of this laptop when there is no vault. `displayName`: the hub greeting's first name, resolved server-side: the hub-settings `displayName` override when set, else the vault's `display_name` when it reads like a real name, else `git config user.name`, else the OS login id cleaned up (a `DOMAIN\` prefix stripped, split on `. _ -`, title-cased) — never `null`-looking text. The Home greeting uses `displayName` as-is (already a first name).
- `quality.gates.g1.pct`: the change of credits per session as a **ratio** (`-0.628` = 62.8% fewer), as `cairn eval baseline` writes it. The UI shows it as a percent.
- `quality.gates.g2.regressions`: the behaviour checks that got worse, `{ id, title }` with the one display name of each check (the shared catalog `hub/ui/lib/scenarios.mjs`, else the replay result title, else `null`). The Home tile says "97.5% · 2 checks got worse".
- `health.installed`: `true` when Cairn is installed in at least one tool (a configured tool or install-tracked files), `false` when not, `null` when doctor has not run. The top bar says "Not installed" instead of a doctor verdict.
- `tools`: the AI tools really on this laptop, or `null` when doctor has not run. `present` lists the tool ids whose own program was found (on PATH, in its install folder, the Start menu, an app package or the installed programs; Cairn's own `~/.copilot`, `~/.kiro` and `~/.claude` files never count), `lead` the tool put forward, or `null`: the only present tool, or the present tool with strictly the most sessions in the last 7 days; no tool comes first by a fixed order, `configured` the present tools with Cairn's files, `names` each tool's display name (the Copilot row is named after what was found: app, CLI or both).
- `usage.week.tools`: per usage record (`copilot`, which VS Code shares, `kiro`, ...) its `sessions`, main `unit` and `units` (never added across tools). `usage.week.trendUnit` follows the lead tool when there is one, else an exact unit with the most rows.
- `health.issues`: what doctor wants looked at, as ids (`node`, `config` = the Cairn config cannot be read, `drift`, `blocks`, `vault`, `search`, `tools` = a tool on this laptop without Cairn while another has it), or `null` when doctor has not run. The top bar turns it into "2 to fix" or "Connect brain".
- `alerts[].level`: `attention` (needs the person: Cairn is not installed in any AI tool yet), `error` (something blocks Cairn: the setup check failed, the config or the install record cannot be read, an unsupported Node.js), `warn` or `info`. `health.doctor` is `error` when the config cannot be read.
- `alerts[].action`: the name of a `POST /api/actions/<name>` action that addresses the alert, or `null`. An alert that leads to a screen instead has `route` and `routeId` (a configured brain that is not reachable: `route: "setup"`, `routeId: "brain"`). An alert raised by a background job's `attention` also has `maintenance` (the job id); it stays while that job is on and its last run asked for attention. A latest audit that cannot be read is a `warn` alert ("run it again"), not "No audit yet".
- `sources`: when each input was generated.
- `coordinatorAnswered`: `true` once a session of the Workspace run as the coordinator has an answer. The guided setup ticks its first session from it; a session in the tool itself is still ticked by the person.

```json
{
  "schema": "cairn.hub/1", "resource": "overview", "generatedAt": "2026-12-08T09:00:00.000Z",
  "data": {
    "version": "0.8.0",
    "owner": "alex",
    "displayName": "Alex",
    "health": { "doctor": "ok", "drift": 0, "check": "warn", "installed": true, "issues": [] },
    "usage": {
      "week": {
        "units": { "nano_aiu": { "total": 4200000000000, "exact": true }, "credit": { "total": 1.25, "exact": false } },
        "sessions": 12,
        "trendUnit": "nano_aiu",
        "trend": [{ "day": "2026-12-02", "value": 600000000000 }, { "day": "2026-12-03", "value": 0 }]
      },
      "topSessions": [
        { "harness": "copilot", "session": "3f2a...", "start": "2026-12-03T08:10:00.000Z", "agent": "coordinator", "dispatches": 4,
          "unit": "nano_aiu", "cost": 900000000000, "exact": true, "precision": "exact" }
      ]
    },
    "quality": {
      "replay": { "passRate": 0.95, "pass": 6, "fail": 1, "noEvidence": 3, "generatedAt": "2026-12-07T18:00:00.000Z" },
      "gates": { "g1": { "status": "met", "pct": -0.348 }, "g2": { "status": "met", "regressions": [] } }
    },
    "proposals": { "pending": 1 },
    "brain": {
      "notes": 420,
      "recent": [{ "title": "Retry budgets", "type": "concept", "summary": "Why retries need a budget per caller.", "path": "Knowledge/Retry budgets.md", "updated": "2026-12-07" }],
      "lint": { "errors": 2, "warnings": 0 }
    },
    "alerts": [{ "level": "warn", "message": "1 replay scenario(s) failing", "action": "replay" }],
    "automations": [],
    "sources": { "doctor": "2026-12-08T08:59:30.000Z", "ledger": "2026-12-08T08:40:00.000Z", "replay": "2026-12-07T18:00:00.000Z", "audit": "2026-12-06T10:00:00.000Z", "brain": "2026-12-08T08:59:30.000Z" },
    "coordinatorAnswered": true
  },
  "notes": ["no baseline report yet; run the baseline action", "3 restricted note(s) (privacy: red) hidden; set showRestricted in the hub settings to show them", "automations are not recorded yet (no `cairn runs`); automations is empty"]
}
```

### `GET /api/brief`

The same brief as `cairn brief --json` (schema `cairn.brief/1`; see the user guide, *Today brief*), computed from the cached doctor report and saved files. It never goes online: the update section reads the last cached check of the background job.

- `sections`: always the nine sections, in this order: `setup`, `brain`, `proposals`, `audit`, `replay`, `baseline`, `usage`, `updates`, `maintenance`. Each has `id`, `title`, `status` (`ok`, `attention`, or `none` when there is no data; its `text` then starts with *No data* and says why), a one-line `text`, the `command` that shows more, `at` (when its source was generated, or `null`) and, for most, small `data` counts.
- `status`: `attention` when any section needs attention, else `ok`, else `none`; `counts` per status.
- `brain` counts notes created or updated since yesterday from their own dates; no titles.
- `updates.data.releaseNotes`: `{ current, lastSeen, unread }` when this Cairn is newer than the version marked by `cairn changelog --mark-seen` (`unread` counts the versions in its local CHANGELOG.md, `null` if it cannot be read), else `null` (also before any `--mark-seen`). Read only; the brief never writes it.

```json
{ "schema": "cairn.hub/1", "resource": "brief", "generatedAt": "2026-12-14T08:00:00.000Z",
  "data": { "schema": "cairn.brief/1", "generatedAt": "2026-12-14T08:00:00.000Z", "day": "2026-12-14", "status": "attention",
    "counts": { "ok": 5, "attention": 2, "none": 2 },
    "sections": [
      { "id": "setup", "title": "Setup health", "status": "ok", "text": "Healthy: Cairn set up in 1 AI tool(s), nothing drifted.", "command": "cairn doctor", "at": null, "data": { "issues": 0, "tools": 1, "configured": 1, "drift": 0 } },
      { "id": "proposals", "title": "Pending proposals", "status": "attention", "text": "1 proposal(s) waiting for your review.", "command": "cairn propose list", "at": null, "data": { "pending": 1, "total": 3, "unreadable": 0 } },
      { "id": "baseline", "title": "Last baseline", "status": "none", "text": "No data: no baseline report saved yet.", "command": "cairn eval baseline --split YYYY-MM-DD", "at": null }
    ] },
  "notes": [] }
```

### `GET /api/usage?days=7..90`

Returns ledger rows for the window by day, model and tool, plus the 50 most recent sessions. `days` defaults to 7, and a value outside 7..90 returns 400.

- `agent`, `dispatches` and `turns` come from the session summary that the `collect` action writes. They are `null` when a session is not in that summary, and `notes` says so.
- `precision` is `exact`, `estimated` or `mixed`.
- Kiro: a specialist runs in a Kiro session of its own. Its ledger rows count under the session that started it (the session summary's `parent`), so it is not listed and not counted as a session; that session's `calls[]` carry `child` and, from the ledger, the specialist's `cost` by unit, which `byAgent` moves to the agent called. A specialist whose parent session was not found stays listed with `subagent: true`.
- `droppedAgent` names an agent picked at start that the tool dropped before the first message (the session ran as the default chat; Copilot only). `null` otherwise.
- `byAgent` is the cost by agent over **every** session of the window (not only the 50 listed): `[{ key, rows, sessions, dispatches, called, cost: { unit: value }, harnesses: { tool: sessions }, dropped: { agent: sessions } }]`. `key` is an agent name, `(default)` (log read, no agent picked), `(dropped)` (agent picked, dropped by the tool) or `(unknown)` (no session summary for the session: its log is no longer on this computer, or it was collected by a Cairn that did not read that tool's sessions; the Usage screen shows it as "No session log on this computer (N sessions)" and asks to update Cairn and run Collect). Hand-offs whose cost the tool recorded move that share to the agent called. `null` without a session summary. See `hub/ui/lib/agent-cost.mjs`.

```json
{
  "data": {
    "days": 7, "since": "2026-12-01T09:00:00.000Z",
    "ledger": { "path": "~/.cairn/usage/ledger.jsonl", "exists": true, "rows": 310, "invalidRows": 0, "updated": "2026-12-08T08:40:00.000Z" },
    "units": { "nano_aiu": { "total": 4200000000000, "exact": true } },
    "byDay": [{ "key": "2026-12-02", "rows": 40, "input_tokens": 0, "output_tokens": 0, "cached": 0, "cost": { "nano_aiu": 600000000000 } }],
    "byModel": [{ "key": "model-a", "rows": 200, "input_tokens": 0, "output_tokens": 0, "cached": 0, "cost": { "nano_aiu": 3000000000000 } }],
    "byTool": [{ "key": "copilot", "rows": 300, "input_tokens": 0, "output_tokens": 0, "cached": 0, "cost": { "nano_aiu": 4200000000000 } }],
    "sessions": [{ "harness": "copilot", "session": "3f2a...", "start": "2026-12-03T08:10:00.000Z", "lastActivity": "2026-12-03T09:40:00.000Z",
      "models": ["model-a"], "agent": "coordinator", "dispatches": 4, "turns": 9, "cost": { "nano_aiu": 900000000000 }, "precision": "exact", "rows": 31 }],
    "sessionCount": 12,
    "byAgent": [{ "key": "coordinator", "rows": 120, "sessions": 9, "dispatches": 30, "called": 0, "cost": { "nano_aiu": 3100000000000 }, "harnesses": { "copilot": 9 }, "dropped": {} }],
    "summaryGenerated": "2026-12-08T08:40:05.000Z",
    "quota": { "copilot": { "...": "see below" }, "kiro": { "...": "see below" }, "thresholds": { "orange": 0.8, "red": 1 },
      "note": "Copilot and Kiro credits are different units and are never added together" }
  },
  "notes": ["native units are kept separate; no currency conversion is inferred"]
}
```

#### `quota`: one block per tool, current cycle

The quota block always covers the current billing cycle, whatever `days` is. Copilot and Kiro have separate blocks and are never added together. Credits: Copilot 1 credit = 1 AIU = `nano_aiu / 1e9`; Kiro credits are Kiro's own unit.

| Field | Meaning |
|---|---|
| `available` | `false` (with `reason`) when the tool has neither a quota source nor usage on this laptop |
| `used` | credits used this cycle. Copilot: ledger rows from `session-store.db` (exact, this laptop), or GitHub's figure plus the calls recorded here since the fetch. Kiro: Kiro's own count plus the session credits recorded since Kiro last refreshed it |
| `usedReported`, `recent` | the figure the tool reported (`null` when none) and `{ credits, since }` added from the ledger after it (rows of this cycle only). Their sum is a lower bound while the tool's own count lags. A snapshot whose reset has passed is **stale and dropped**: Kiro falls back to this cycle's session credits on a calendar month (no limit until Kiro refreshes), Copilot to the values you entered, and `notes` says "snapshot stale" |
| `limit`, `needsQuota` | the monthly quota, or `null` with `needsQuota: true`. Without a limit there is no `pct`, no `projectionPct` and the level is `unknown`: the UI shows the pace and asks for the quota |
| `cycleStart`, `reset` | cycle bounds (UTC); `daysLeft` |
| `pacePerDay` | credits per day since the cycle started (the first day counts as one full day); per working day when `usage.calendar` leaves days out |
| `workdays` | `null`, or `{ elapsed, left, skippedLeft }` in days when `usage.calendar` leaves days out: working days since the cycle started and before the reset, and days off before the reset. Only working days ahead add to `projection`. Local days (the hub computer's time zone) |
| `projection`, `projectionPct` | credits at the reset at the current pace, and as a share of the limit |
| `pct` | `used / limit` (ratio) |
| `level` | `ok`, `orange` (projection above 80 %), `red` (projection or use above 100 %), `early` (first 2 days of the cycle: the projection is not trusted; red only if use is already over the limit), `unknown` (no limit) |
| `lowConfidence` | `true` during the first 2 days of the cycle |
| `source` | `{ used, limit, reset }`: `ledger`, `github`, `github+ledger`, `kiro`, `kiro+ledger`, `user-entered`, `default` (calendar month assumed) |
| `freshness` | `{ asOf, fetchedAt, ledgerUpdated }`: latest usage row counted, when the tool's quota was read, ledger file time |
| `rate`, `money` | the rate you entered (`{ amount, currency }`) and `{ currency, perCredit, used, projection }`. `null` without a rate: no money is ever inferred |
| `overage` (Kiro) | Kiro's own overage rate, currency, cap, current overages and the charge projected at this pace |
| `github` (Copilot) | `{ enabled, grantedAt, undocumented: true, autoRefreshMinutes: 15, lastAttempt: { at, ok, error }, lastSuccessAt }` |
| `notes` | how the block was computed, and why a source was not used |

```json
{ "copilot": { "tool": "copilot", "label": "GitHub Copilot", "available": true, "unit": "credit", "used": 21241.2, "usedReported": null, "recent": null,
    "limit": 50000, "needsQuota": false, "cycleStart": "2026-12-01T00:00:00.000Z", "reset": "2027-01-01T00:00:00.000Z", "daysLeft": 23.5,
    "pacePerDay": 2832.2, "projection": 87798.3, "pct": 0.4248, "projectionPct": 1.756, "level": "red",
    "source": { "used": "ledger", "limit": "user-entered", "reset": "user-entered" },
    "freshness": { "asOf": "2026-12-08T12:10:00.000Z", "fetchedAt": null, "ledgerUpdated": "2026-12-08T12:10:05.000Z" },
    "rate": { "amount": 0.01, "currency": "EUR" }, "money": { "currency": "EUR", "perCredit": 0.01, "used": 212.41, "projection": 877.98 },
    "github": { "enabled": false, "grantedAt": null, "undocumented": true, "autoRefreshMinutes": 15, "lastAttempt": null, "lastSuccessAt": null },
    "notes": ["used counts the Copilot calls recorded on this laptop (session-store.db); GitHub shows the same within minutes, plus any other machine"] },
  "kiro": { "tool": "kiro", "label": "Kiro", "available": true, "unit": "credit", "used": 0.9315, "usedReported": 0.91, "recent": { "credits": 0.0215, "since": "2026-12-08T12:01:27.326Z" },
    "limit": 50, "needsQuota": false, "reset": "2027-01-01T00:00:00.000Z", "pct": 0.0186, "projection": 3.8, "projectionPct": 0.076, "level": "ok",
    "source": { "used": "kiro+ledger", "limit": "kiro", "reset": "kiro" }, "rate": null, "money": null,
    "overage": { "perCredit": 0.04, "currency": "USD", "cap": 10000, "current": 0, "projectedCharge": 0 } } }
```

#### Copilot quota from GitHub (opt-in)

No local file holds a fresh Copilot quota, so the quota comes from one of two places, chosen by the user in the hub:

1. **Entered by hand** (default): `usage.copilot.entitlement` and `usage.copilot.resetDay` in the settings.
2. **From GitHub**, only after `usage-quota-access` with `grant: true`. The hub then calls `GET https://api.github.com/copilot_internal/user`, an undocumented GitHub API, with the token of the signed-in GitHub CLI.
   - The token is read at each call with `gh auth token --hostname github.com`, without a shell. `gh` is the `gh.exe` found on `PATH`: relative entries and the current folder are skipped, so a `gh` planted in a project folder is never run. The token is never stored, logged or returned, and it is sent only to `api.github.com` over HTTPS. Any other host is refused in code.
   - `HTTPS_PROXY` (or `ALL_PROXY`) is honoured with a CONNECT tunnel, and `NO_PROXY` is honoured. Redirects are not followed.
   - **One 10 s deadline covers the whole fetch**: reading the token, the proxy tunnel and the request. A fetch that gives up reports "no answer within 10 s".
   - Calls happen only on `usage-quota-refresh`, on the grant itself, or in the background when `GET /api/usage` is read and the last attempt is at least 15 minutes old (failures included).
   - Only numbers and dates are cached, in `~/.cairn/usage/github-quota.json`: entitlement, remaining, used, reset, plan, unlimited and overage. The login is not cached.
   - On any failure (gh missing or signed out, HTTP 401/403/404, network, proxy, timeout, unexpected answer), the last good GitHub quota is kept, or else the hand-entered values are used. The reason is in `github.lastAttempt.error` and `notes`.
   - Revoking (`grant: false`) turns it off, waits for a fetch in flight, and deletes the cache. That fetch's answer is never written.

### `GET /api/usage/session-titles?days=7..90` (token)

The name each tool shows for the sessions `GET /api/usage` lists for the same `days` (at most 50), so the Usage screen can show it beside the session id. A name is text the person wrote or the tool derived from it, so this read needs the token, like the other reads of what people wrote, and `GET /api/usage` never carries it.

- Read from the tools' own files when asked (in a worker), never stored: not in the usage ledger, `hub/sessions.json`, reports (`cairn usage agents`, `--explain`), exports, audit or eval files, or the journal. Only title fields are read, never a message.
- `titles` maps `"<tool>:<session id>"` to the name, at most 80 characters (cut with `…`), secrets masked. A session without a usable name is absent from `titles`: a placeholder ("New Session"), context a hook injected, an empty value, or a name the tool derived that is longer than 80 characters (that is the start of a prompt, not a name).
- `counts` accounts for every session asked about: `requested = named + noName + skipped + unsupported + invalid`. `notes` says in words how many have no name, how many names were left out and why. A tool Cairn reads no names for is `unsupported`; an id that is not a plain session id is `invalid` and never used in a path.
- Sources per tool: [Usage sources](../usage/SOURCES.md#session-names-hub-only).

```json
{
  "data": {
    "schema": "cairn.usage-session-titles/1", "days": 7,
    "titles": { "copilot:3f2a...": "Plan the release checklist" },
    "counts": { "requested": 12, "named": 1, "noName": 10, "skipped": 1, "unsupported": 0, "invalid": 0 }
  },
  "notes": ["10 sessions have no name recorded by their tool", "1 name left out: a placeholder, injected context or text too long to be a name"]
}
```

### `GET /api/usage/savings?days=1..365`

What the brain saved, the same estimate as `cairn usage savings --json` (schema `cairn.usage-savings/1`), read from the retrieval ledger next to the usage ledger (`retrieval.jsonl`; `CAIRN_RETRIEVAL_LEDGER` moves it). `days` defaults to 30; a value outside 1..365 returns 400. No UI reads it yet.

- `questions`: brain `ask` and `search` calls in the window; `answered`: those that returned results. `query` calls are counted apart in `otherOperations`.
- `measured`: only rows that record the size of their source notes. `tokensServed` (tokens the answers returned), `tokensOfSources` (tokens of the full notes they came from, each note once per answer), `tokensAvoided` (per answer, sources minus served, never below 0), `ratio` (sources ÷ served, `null` when nothing is measurable), `sourceNotes`, `sourcesUnreadable` (counted as 0, so the estimate is low).
- `notMeasurable`: rows written before source sizes were recorded. They are counted, never estimated.
- `estimate` is always `true` and `method` says how in one line; `notes` repeats it.

```json
{
  "data": {
    "schema": "cairn.usage-savings/1", "estimate": true,
    "method": "Estimate: for each brain ask or search, tokens of the full source notes ... minus the tokens the answer returned; not billed tokens.",
    "ledger": "~/.cairn/usage/retrieval.jsonl", "exists": true, "days": 30, "since": "2026-11-14T09:00:00.000Z",
    "questions": 42, "answered": 39,
    "measured": { "questions": 30, "tokensServed": 36000, "tokensOfSources": 210000, "tokensAvoided": 175000, "ratio": 5.8, "sourceNotes": 120, "sourcesUnreadable": 0 },
    "notMeasurable": { "questions": 12, "tokensServed": 14000, "reason": "rows written before Cairn recorded source note sizes" },
    "otherOperations": { "query": 3 }, "invalidRows": 0
  },
  "notes": ["Estimate: ...", "12 question(s) recorded before source note sizes were kept are not measurable and not estimated"]
}
```

### `GET /api/quality`

Returns the latest saved replay result, the history of the last 30 replay files, and the latest baseline report (`~/.cairn/evals/results/baseline-<date>.json`, which the `baseline` action writes). Nothing is recomputed.

- `baseline.likeForLike` (absent from a report saved by an older Cairn): the change per unit for sessions of the same size, with its range (`pct`, `low`, `high`), the sizes, the weeks and the coordinator-led sessions of each window; see [Like for like](../REPLAY.md#like-for-like). A gate with `unclear: true` is shown as "No clear change".
- `starts`: from the session summary, `{ firstCoordinator, days: [{ day, tools }] }`: the first day the coordinator led a session, and the sessions started per day and tool (specialists and ignored tools left out). The form uses it to suggest a start day and count both sides. `null` without a summary.
- Each scenario carries its `title` and `proves` sentence from the scenario file.
- `failures` lists at most 50 failed cases per scenario with `session`, `harness`, `userIndex` (0-based request number), `assert` (the rule type) and `tools` (tool names) only. The assertion `detail`, message text and argument values never leave the server. `failuresOmitted` counts the rest, and `notes` says when a list was cut.

```json
{
  "data": {
    "replay": { "file": "replay-2026-12-07.json", "generatedAt": "2026-12-07T18:00:00.000Z", "since": null,
      "summary": { "scenarios": 12, "pass": 6, "fail": 1, "noEvidence": 3, "manual": 2, "invalid": 0, "units": 200, "unitsPassed": 190, "passRate": 0.95 },
      "harnesses": [{ "harness": "copilot", "status": "supported", "detected": true }],
      "scenarios": [{ "id": "01-analysis-no-implement", "title": "Analysis does not implement", "proves": "...", "status": "fail", "matchedSessions": 8, "matched": 20, "pass": 19, "fail": 1, "passRate": 0.95,
        "failures": [{ "session": "3f2a...", "harness": "copilot", "userIndex": 2, "assert": "no_tool", "tools": ["edit"] }], "failuresOmitted": 0 }] },
    "replayHistory": [{ "file": "replay-2026-12-06.json", "generatedAt": "2026-12-06T18:00:00.000Z", "passRate": 0.93, "fail": 2 }],
    "baseline": { "file": "baseline-2026-12-05.json", "generatedAt": "2026-12-05T10:00:00.000Z",
      "windows": { "before": { "from": "2026-11-05", "to": "2026-11-30" }, "after": { "from": "2026-12-01", "to": "2026-12-05" }, "basis": "session start time, whole UTC days" },
      "gates": { "g1": { "verdict": "insufficient data" }, "g2": { "verdict": "met" }, "costAlertOnly": true }, "deltas": {} }
  },
  "notes": []
}
```

### `GET /api/audit`

Returns the saved `~/.cairn/audit/latest.json` as is (schema `cairn.audit/1`, see `docs/AUDIT.md`). When there is no audit yet, `data` is `null`. Checks that did not run and an audit older than 7 days are listed in `notes`.

```json
{ "data": { "schema": "cairn.audit/1", "generated": "2026-12-06T10:00:00.000Z", "days": 30, "packs": ["brain-skill", "core", "dev"],
    "checks": [{ "check": "budgets", "status": "ran", "findings": 0, "summary": {} }], "notRun": [], "counts": { "warn": 1, "info": 4 }, "findings": [] },
  "notes": ["audit check unused (kiro) not run: no Kiro transcripts at ~/.kiro/sessions"] }
```

### `GET /api/proposals` and `GET /api/proposals/:id`

The list carries no content. An unknown id answers 404 `not_found`, and an id with a malformed `%` sequence 400 `bad_path`. The detail endpoint adds the content (preview of up to 8000 characters) with `contentLength` and `contentTruncated`.
A proposal drafted from a behaviour check (`evidence.check: "replay"`) also carries `scenario: { id, title }`: the same display name the Quality screen shows (shared catalog, else the replay result title, else `null`; the hub never makes a title up from the id).

New proposals are `cairn.proposal/2` (`history`, `author`, `protected`, `checks`, `config`, `bytesHash` are added; older `/1` files are served as before). In the list, `files` is still the list of files accept wrote. The detail endpoint adds `proposedFiles` (paths only) and `preview`, the frozen preview descriptor `cairn.proposal-preview/1` (summary, `changes`, `touches`, `checks`, `blocked`, `protected`, `undo`; see `docs/AUDIT.md`), or `null` with a note when the kind cannot be described. The `proposal-accept` preview carries the same descriptor as `plan.preview`; `plan.files` keeps its shape.

```json
{ "data": { "pending": 1, "proposals": [{ "schema": "cairn.proposal/2", "id": "20261208091914-e545eb0e", "kind": "instruction-add", "status": "proposed",
    "created": "2026-12-08T09:19:14.000Z", "decided": null, "reverted": null, "reason": null, "contentHash": "ab12...", "target": {},
    "evidence": { "findingId": "unused-1a2b3c", "check": "unused", "rule": "agent-unused", "severity": "info", "subject": "agent:core/coach", "message": "..." }, "files": [] }] },
  "notes": [] }
```

### `GET /api/install`

Returns the enabled packs and the available packs, the artifacts rendered per harness (the install targets: agents, skills, instructions, MCP, hooks), the always-loaded budget, drift, the pending install changes and the doctor report.

- `description` comes from `pack.json` when it has one. Otherwise it is derived from the pack contents (`descriptionSource: "derived"`).
- `contents` says what the pack holds, read from its folder whether it is on or off, so Setup can show it before the pack is turned on: `agents` (`name`, `tier`, `description`), `skills` (`name`, `description` from the SKILL.md frontmatter), `modes` (`name`, `route`), `mcp` (`name`, `purpose`), `instructions` (true when it adds base rules), `presets` (`name`, `title`), `branding` (its name or null), `templates` (a count), `models` (null, or `tools` with `tool` and `count`, `tierSets` and `presets` with `name` and `title`), `requires` (`packs` with `name` and `range`, `engines` with `name`, `range`, `optional`) and `problems` (parts that could not be read, or why a pack does not load). Texts are one line of at most 240 characters. Each agent also has `off` (the person turned it off: config `packChoices.<pack>.agentsOff`), `named` when coordinator modes only mention it (their names: it can still be turned off) and, when it cannot be turned off, `lock`: `{ kind: 'core' | 'policy' | 'mode', names }` (`names`: the coordinator modes it is a flow step of).
- `choice` is there only for a pack with optional modules, while the early feature `pack-modules` is on: `modules` (`id`, `title`, `description`, `default`, `on`, `chosen` when the person decided, `parts` by name and `counts` under `agents`, `skills`, `modes`, `mcp`, `recipes`, `words` it adds to every turn, `needed`: modes outside it with a step for one of its agents), `profiles` (`id`, `title`, `description`, `modules`) and `profile` (the one the choice matches, or null). `contents` always lists the whole pack.

```json
{
  "data": {
    "packs": { "enabled": ["brain-skill", "core", "dev"], "personal": false,
      "available": [{ "name": "core", "version": "0.1.0", "layer": "core", "enabled": true, "defaultEnabled": true, "contributes": ["agents", "instructions", "skills", "builtins", "modes"],
        "description": "The coordinator, the brain keeper, the researcher and the coach, with the base rules and session skills. Always on.", "descriptionSource": "pack.json",
        "contents": { "agents": [{ "name": "coordinator", "tier": "standard", "description": "..." }], "skills": [{ "name": "session-start", "description": "..." }], "modes": [{ "name": "ANSWER", "route": "..." }],
          "mcp": [], "instructions": true, "presets": [{ "name": "manager", "title": "People manager" }], "branding": null, "templates": 0, "requires": { "packs": [], "engines": [] }, "problems": [] } }] },
    "harnesses": [{ "harness": "copilot", "artifacts": { "agents": [{ "path": "~/.copilot/agents/coordinator.agent.md", "operation": "file", "name": "file:agents/coordinator.agent.md" }],
      "skills": [], "instructions": [], "mcp": [{ "path": "~/.copilot/mcp-config.json", "operation": "mcp", "name": "cairn" }], "hooks": [] },
      "counts": { "agents": 8, "skills": 5, "instructions": 1, "mcp": 1, "hooks": 0 } }],
    "budget": { "packs": ["brain-skill", "core", "dev"], "budgets": {}, "findings": [], "harnesses": [{ "harness": "copilot", "alwaysLoaded": { "words": 1800, "limit": 2500, "status": "ok" } }] },
    "drift": { "checked": 40, "drifted": [] },
    "pending": { "changed": [], "skipped": [] },
    "doctor": { "node": { "version": "22.12.0", "supported": true }, "drift": { "count": 0, "files": [], "checked": 40 } },
    "doctorStatus": "ok"
  },
  "notes": ["vscode renders no files of its own for this selection (it reads what another harness installs)"]
}
```

### `GET /api/portability`

Needs the token (it can name folders of this computer). What the team keeps in each AI tool, the same answer as `cairn portability --json` (`cairn.portability/1`): `tools[]` with `id`, `title`, `present`, `ignored` (the person told Cairn to leave it alone), `installed`, `start`, `check` (`state`: `current`, `changed`, `never` or `impossible`; `version`, `at`, `installedVersion`, `reason`), `documentedOn`, `counts`, `warnings[]` and `promises[]` (`id`, `title`, `level`: `applied`, `asked` or `missing`; `note`, `basis`: `seen`, `seen-before-update` or `documented`; `broken` and `expected` when the real tool applied less than it documents). Read-only: it starts no tool, and no route does. The check itself is a command: `cairn portability check`.

### `GET /api/packs/item?pack=&kind=&name=`

One part of a pack, opened, whether the pack is on or off (`core/pack-item.mjs`). Needs the token: it returns text people wrote. `kind` is `agent`, `skill`, `mode`, `mcp`, `rules`, `preset`, `branding`, `templates`, `models` or `recipe`; `name` is the part's name in `contents` (empty for the kinds a pack holds once: `rules`, `branding`, `templates`, `models`). `data` has `pack`, `kind`, `name` and:

- `agent`: `description`, `tier`, `tools`, `text` (its contract); `skill`: `text` (SKILL.md without its frontmatter), `files` (the other files of its folder, at most 60); `rules`: `text`. A text is cut at 60,000 characters (`cut: true`).
- `mode`: `route`, `rules`, `steps` (`role`, `prompt`); `mcp`: `purpose`, `transport`, `command` (with its arguments), `url`, `managed`, `configure`, `readOnlyTools`, `harnesses`; `preset`: `title`, `description`, `packs`, `highlight`.
- `branding`: `title`, `colors`, `fonts`, `logos`, `voice` (each a list of `name`, `value`); `templates`: `items`; `models`: `catalogs` (`tool`, `models`), `tierSets` (`id`, `title`, `tools`), `presets` (`id`, `title`, `tiers`).
- `recipe`: `description`, `inputs` (`name`, `type`, `description`, `optional`, and `default`, `choices` or `extensions` when set), `steps` (one plain sentence each), `examples` (how many).

An unknown `kind` is 400; an unknown pack or part is 404. A name is looked up among what the pack contributes, never used as a path.

### `GET /api/agents`

Returns the team roster from the enabled packs, without the agents the person turned off (those are in `turnedOff`: `[{ name, pack }]`): name, description, tier, tools, user-invocable and contract text, with usage counts per harness taken from the `unused` checks of the latest audit. It also lists skills with their load counts, and a `models` block for the Team screen's model tiers: `tierOverrides` (agent -> tier; `*` is every agent not named, as the built-in `economy` and `max-quality` presets set it), `modelMappings` (tool -> tier -> model id, or an ordered list of up to 5 ids: first choice, then fallbacks), `available` (tool -> the models the user says that tool offers, each an id or `{ id, cost }` with a short free cost note; no list means no filtering), `agentModels` (agent -> tool -> model id, an agent's own model that bypasses its tier), `presets` (built-in `balanced`/`economy`/`max-quality`, any the user saved, and the tier presets of enabled packs as `<pack>:<name>`), `activePreset`, `tierSet` (the chosen pack tier set, `<pack>:<name>` or null), `packTierSets` (`[{ id, title, pack, mappings }]`), `packPresets` (`[{ id, title, pack }]`), `packCatalogs` (tool -> the models the packs list), `tierSetMissing` (true when the chosen tier set's pack is off), `packSources` (`[{ pack, enabled, loads, ships, tierSets, presets }]`, one per pack added from outside Cairn: whether it is on, whether it can load, whether it ships a `models.json`, and how many tier sets and presets it gives), `tools` and `tiers`, and an honest `quotaSuggestion` (a plain note when a tool's quota is running high, never an automatic switch). Each agent carries `effectiveTier`, `models` (tool -> the model rendered, or null for the tool default) and `modelSources` (tool -> `{ source: 'agent' | 'tier' | null, skipped }`, where `skipped` names the earlier choices of the tier that the tool does not offer). A model id is free text the user enters (no control characters, no U+2028/U+2029 line/paragraph separators, at most 200 characters); Cairn itself ships no catalogue, a pack may (see `core/config/models.mjs` and `core/config/pack-models.mjs`). `POST /api/actions/team-model` previews or applies a patch: `tierOverrides`, `modelMappings`, `agentModels` (`null` for a tool clears it, `null` for an agent clears all of its own models), `available` (a list replaces the tool's, `null` removes it), `tierSet` (a pack tier set's qualified name, or `null` to stop using one), `preset` (applies a preset's tiers, a pack preset included, layered with any other edits in the same request — nothing is dropped), `savePreset: { name, overrides? }` (saves the current, or given, tier overrides under a name) and `deletePreset: name` (a built-in preset can only be "deleted" to remove the user's own override of it; the built-in itself always remains). The plan and result count `tierChanges`, `mappingChanges`, `agentModelChanges`, `availableChanges` and `tierSetChanged`. Agents resolve against the user's config layered on the chosen tier set and the packs' catalogues (docs/SPEC.md, "Model catalogues"). Applying writes `~/.cairn/config.json` and re-renders Copilot (`model:` frontmatter on every agent) and Kiro (`model` in every role's agent JSON). `cairn team model <list|set-tier|set-model|set-available|set-agent-model|use-tiers|preset|save-preset|delete-preset|apply>` is the CLI equivalent.

```json
{ "data": { "packs": ["brain-skill", "core", "dev"], "auditGenerated": "2026-12-06T10:00:00.000Z",
    "turnedOff": [{ "name": "docs-keeper", "pack": "dev" }],
    "agents": [{ "name": "coordinator", "pack": "core", "description": "Own the conversation...", "tier": "standard", "tools": ["read", "search", "dispatch"],
      "userInvocable": true, "contract": "You are the team lead...", "usage": { "copilot": { "dispatches": 0, "selected": 14, "loads": 0, "sessions": 14 } },
      "effectiveTier": "standard", "models": { "copilot": null, "kiro": "claude-sonnet-5.5" },
      "modelSources": { "copilot": { "source": null, "skipped": [] }, "kiro": { "source": "tier", "skipped": [] } } }],
    "skills": [{ "name": "feature", "pack": "dev", "installed": true, "description": "Use when...", "usage": { "copilot": { "dispatches": 0, "selected": 0, "loads": 3, "sessions": 3 } } }],
    "models": { "tierOverrides": {}, "modelMappings": { "kiro": { "standard": "claude-sonnet-5.5", "deep": ["claude-opus-5.5", "claude-sonnet-5.5"] } },
      "agentModels": {}, "available": { "kiro": [{ "id": "claude-sonnet-5.5", "cost": "1.3x" }] }, "presets": { "balanced": {}, "economy": { "developer": "light" }, "max-quality": { "developer": "deep" } },
      "activePreset": null, "tools": ["copilot", "kiro"], "tiers": ["light", "standard", "deep"], "quotaSuggestion": null } },
  "notes": [] }
```

### `GET /api/author`

What you can create in Team › Create and what you already made (the same core as `cairn new`, `core/author/`): `kinds` (skill, agent, mode, rule, brain-template, pack, each with `label`, `what`, `pick`, `cost`, `targets` and `fields`: `id`, `type` text|long|list|choice|choices|boolean, `required`, `advanced`, `label`, `help`, `example`, `options`, `explain`), `targets`, `limits` (the word and line limits the checks use), `creations` (`personal`: your personal skills and rules; `packs`: each pack in the workshop `~/.cairn/workshop/<id>` with its `items` whether it is `added` and whether it has a `card` (`card.json`)), `words` (what the coordinator, the instructions and the skill list load on every turn now) and `packs` (your workshop pack ids). Open like `/api/agents`: names and descriptions only.

### `GET /api/agents/work?days=1..90&tool=all|claude-code|copilot|kiro`

How the agents shared the work (Team › Work), from the session summary the `collect` job writes (`~/.cairn/hub/sessions.json`, every 6 hours by the maintenance job `usage-collect`). It never reads a transcript and holds names, times, outcomes and counts only. `days` defaults to 30. Sessions of a tool switched off in Setup are left out.

`data`: `schema` (`cairn.hub-work/1`), `days`, `since`, `tool`, `tools` (tools with sessions in the period), `summaryGenerated`; `stats` (`sessions`, `withHandoffs`, `handoffs`, `nested` (handed out by an agent, not the main one), `failed`, `medianMs` (hand-off to answer), `loops` (a `qa` run followed by a `developer` run in the same request)); `edges` (`from` → `to` with `count`, `failed`, `nested`, `medianMs`); `agents` (per agent that got work: `runs`, `failed`, `unreported`, `medianMs`, `medianTokens`, `sessions`, `kinds`: tool calls by kind `read`, `edit`, `run`, `web`, `brain`, `mcp`, `skill`, `ask`, `other`); `routes` (the six most frequent routes: per request, the agents the main agent handed work to in order, repeats folded as `times`); `sessions` (the 120 most recent with a hand-off: `harness`, `id`, `started`, `ended`, `spanMs`, `lead`, `turns`, `handoffs`, `nested`, `failed`, `open`, `agents`, `route`, `loops`, `traced`). A summary written by an older Cairn has no trace: a note says to collect again.

### `GET /api/agents/work/session?tool=&id=`

One session's trace: the fields of a `sessions` row, plus `turnsAt` (`ts`, `origin`, the main agent's own `kinds`), `mainKinds`, `calls` (per hand-off: `order`, `agent`, `parent` (the `order` of the run that handed it out, null for the main agent), `turn`, `ts`, `doneTs`, `ok`, `ms`, `model`, `tokens`, `toolCalls`, `kinds`) and `messages` (true when the tool's messages can be read). 400 for an id that is not a session id, 404 for a session not in the summary.

### `GET /api/agents/work/messages?tool=&id=`

What the agents said to each other in one session, read **on request** from the session file on this computer (in a worker), shown and never stored or logged. `data`: `schema` (`cairn.work-messages/1`), `available`, `reason` when not (`not-supported` for Kiro, which runs each sub-agent in its own session; `not-found`; `too-large` over 64 MB; `invalid-id`), `lead`, `messages` and `omitted` (over 400 messages). Each message: `kind` (`ask` you to the main agent, `brief` the work handed to an agent, `result` its answer with `ok`, `reply` the main agent's last text of a request), `from`, `to`, `n` (the hand-off it belongs to), `ts`, `text` (cut at 4,000 characters, `cut`, `length`) and `masked` (how many secret-like strings were replaced, with the rules of `core/brain/secrets.mjs`). Claude Code reads `<session>.jsonl` and its `subagents/`; Copilot reads `events.jsonl`.

### `GET /api/brain/context`

Returns note counts by type, top topics and the 10 most recent notes, after the privacy filter, for the **active brain** (the own vault, or a registered brain switched to with the `brain-use` action or `cairn brain use`; see `GET /api/brain/brains` below). Without a vault it returns 404 `no_vault`. If the active brain was removed from the registry or is no longer reachable, it returns 409 `active_brain_missing` or `active_brain_unreachable` with a message naming the recovery step (`cairn brain use own`) — never a silent fall-back to the own vault, and never a silent empty result.

```json
{ "data": { "vault": { "id": "team-brain", "owner": "alex", "displayName": "Alex", "schemaVersion": 2, "configError": null }, "notes": 420,
    "counts": { "concept": 120, "decision": 40 }, "topTopics": [{ "topic": "Reliability", "count": 22 }],
    "recent": [{ "title": "Retry budgets", "type": "concept", "summary": "...", "path": "Knowledge/Retry budgets.md", "updated": "2026-12-07" }],
    "scannedAt": "2026-12-08T08:59:30.000Z",
    "activeBrain": { "id": null, "kind": "own", "access": "write" } },
  "notes": ["3 restricted note(s) (privacy: red) hidden; set showRestricted in the hub settings to show them"] }
```

`activeBrain.id` is `null` for the own vault, otherwise the registered brain's id, `kind` and `access`. `GET /api/brain/health` carries the same field. When a brain other than the own vault is active, every field above describes **that brain**: its own `vault.id`/`owner`, its own notes, counts and topics — read-only (no search-index cache is written into it) and under the same classification ceiling MCP applies (only `classification: public` or `internal` with `privacy` other than `red` crosses the boundary; `showRestricted` does not apply to another brain).

### `GET /api/brain/search?q=&type=&limit=&brain=`

Searches through the core brain index of the **active brain** (own vault, or a registered brain; see above). For the own vault, each search first refreshes the index for notes changed since the last one (the first search builds it in `_brain/cache`); for another brain the index cache is always bypassed (never built or reused there).

- `q` is required and limited to 200 characters.
- `type` must be a note type.
- `limit` is 1..50, default 10.
- `brain` (optional) is a registered brain id or `own`: that brain is searched, under its own rules, without switching the active one (the *Map* tab searches the brain it shows). `updated` is then `null` unless it is the active brain. An unknown id is 404 `brain_not_found`, an unreachable one 409 `brain_unreachable`.
- Red results are removed and counted; for another brain, so is anything that fails the classification ceiling.
- `updated` and `privacy` come from the latest brain scan (the index does not store them). A result that is not in the scan yet has `null` for both, and `notes` says how many.
- `brain` on each result is the active brain's id, or `null` for the own vault.

```json
{ "data": { "query": "retry", "type": null, "limit": 10,
    "results": [{ "title": "Retry budgets", "type": "concept", "summary": "...", "path": "Knowledge/Retry budgets.md", "classification": "internal", "score": 21.4, "updated": "2026-12-07", "privacy": "green", "brain": null }] },
  "notes": ["1 restricted result(s) (privacy: red) hidden; set showRestricted in the hub settings to show them"] }
```

### `GET /api/brain/search/all?q=&type=&limit=`

One search across **every readable brain**: the own vault plus each registered, reachable, local brain (the command palette's note search). Each brain is searched under exactly the rules of `GET /api/brain/search` when that brain is active: for the own vault and brains of your own (`kind: own`), red notes are removed unless `showRestricted` is true; shared brains keep the cross-brain classification ceiling (`showRestricted` never applies to them); foreign brains keep their declared floor. A shared brain's index cache is never written. URL-backed, missing or unreadable brains are not searched and are listed in `skipped` (`id`, `reason`, no paths).

- `q` is required and limited to 200 characters; `type` must be a note type; `limit` is 1..50, default 20.
- Results from all brains are merged by `score` (highest first). `brain` is the brain's id (`null` for the own vault); `activeBrain` is true when it is the active brain. `summary` is the excerpt shown under the title.
- `brains` lists each searched brain with its hit count, hidden count and whether it is active; `active` is the active brain's id (`null` = own vault).

```json
{ "data": { "query": "retry", "type": null, "limit": 20, "active": null,
    "brains": [{ "id": null, "kind": "own", "hits": 2, "hidden": 1, "active": true }, { "id": "data-pod", "kind": "pod", "hits": 1, "hidden": 0, "active": false }],
    "skipped": [{ "id": "remote", "reason": "Brain remote is URL-backed and is not supported (file-only, local brains only)." }],
    "results": [{ "title": "Retry budgets", "type": "concept", "summary": "...", "path": "Knowledge/Retry budgets.md", "classification": "internal", "score": 21.4, "brain": null, "activeBrain": true }] },
  "notes": ["1 restricted result(s) hidden across brains (privacy: red, or above a shared brain's ceiling)", "1 brain(s) not searched: remote"] }
```

### `GET /api/brain/note?path=&mode=summary|outline|section&section=&brain=`

Returns one note by path, id or alias from the **active brain**, as `cairn brain get` does. `mode=section` needs `section`. A red note returns 403 `restricted` unless `showRestricted` is true (own vault only: another brain's excluded note reads as a plain 404, matching MCP). `brain` names the brain read, or `null` for the own vault.

The optional `brain` parameter (a registered brain id, or `own`) reads that brain instead of the active one, without switching it, under that brain's own rules (as above). An unknown id is 404 `brain_not_found`; a URL-backed or unreachable brain is 409 `brain_unreachable`.

`obsidianUri` opens the note in Obsidian: `obsidian://open?vault=<vault folder name>&file=<path without .md>`, both URL-encoded (Obsidian names a vault after its folder).

```json
{ "data": { "title": "Retry budgets", "type": "concept", "summary": "...", "path": "Knowledge/Retry budgets.md", "classification": "internal",
    "outline": [{ "depth": 1, "title": "Retry budgets", "line": 1 }, { "depth": 2, "title": "Why", "line": 3 }],
    "obsidianUri": "obsidian://open?vault=team-brain&file=Knowledge%2FRetry%20budgets", "brain": null }, "notes": [] }
```

### `GET /api/brain/health`

Returns lint counts and the first 100 findings (findings on hidden notes are left out of the list, but the counts include them), notes skipped from the index (raw layer), index stats and the time of the last scan, for the **active brain** (same resolution, same 409 refusals, as `GET /api/brain/context` above).

```json
{ "data": { "vault": { "id": "team-brain", "owner": "alex", "displayName": "Alex", "schemaVersion": 2, "configError": null }, "files": 900,
    "notes": { "visible": 417, "eligible": 420, "skippedRawLayer": 35, "skipped": [{ "path": "Inbox/capture.md", "type": "concept" }] },
    "lint": { "errors": 2, "warnings": 0, "findings": [{ "code": "MISSING_REQUIRED", "severity": "error", "field": "owner", "path": "Knowledge/Old note.md" }] },
    "index": { "backend": "sqlite", "indexedNotes": 420, "lastIndexed": "2026-12-08T07:00:00.000Z" },
    "scannedAt": "2026-12-08T08:59:30.000Z", "scanMs": 610,
    "activeBrain": { "id": null, "kind": "own", "access": "write" } },
  "notes": [] }
```

### `GET /api/brain/brains`

Lists every brain the hub knows, own vault first (`id: "own"`, `own: true`), then every brain in the registry (added with the `brain-add` action or `cairn brain brains add`), personal first then shared, as `cairn brain doctor` orders them. Each brain carries `kind`, `access`, `location`, `encryption`, `privacyCeiling`, `policy`, `repo`, `path` (or `url`), `state` (`ok`, `missing`, `locked`, `remote`) with `reachable`, `reason` and `fix` when it cannot be read, `cardProblems` (what is wrong with its card, one sentence each; `[]` when nothing) and `cardFix` (where to fix it, `null` when nothing is wrong), `files` (Markdown files counted without reading them; `null` when it cannot be read), whether it is the `active` one, its `git` backup state, read locally without the network (`isRepo`, `summary` one of `clean`, `changes`, `ahead`, `behind`, `diverged`, `no-upstream`, `no-remote`, `not-repo`; `remote` without any login, `remoteName`, `branch`, `upstream`, `ahead`, `behind`, `changes` (up to 200: `path`, `op`, `from`), `changeCount`, `lastCommit`, `upstreamCommit`, `unpushed`, `fetchedAt`, `canPush`, `pushRefusal`, `canPull`; for a brain folder inside a bigger git repository `isRepo` stays `false` and `enclosing` carries that repository's state limited to the folder: `name`, `top`, `branch`, `remoteName`, `remote`, `upstream`, `ahead` and `behind` (commits that touch the folder), `repoAhead` and `repoBehind` (the whole repository), `changes`, `changeCount`, `lastCommit`, `upstreamCommit`, `unpushed`, `fetchedAt`; `summary` is read from it, and `canPush` and `canPull` stay `false`; `null` for a brain not on this computer), and its `card` (from the brain itself when readable, else the registry's copy; `cardSource` says which): `scope`, `topics`, `languages`, `vocabulary` (a count), `template`, and `zones` (`folder`, `title`, `purpose`, default `privacy`, `files` in that zone). Paths are shown because the hub is local to the owner; nothing here goes to a model. Each brain also carries `privateNotes` (its push rule), `vaultId` (recorded when registered), `canBeMain` (it can take the main vault's place: `config-vault` with its `path`) and, when its folder is missing, `movedTo` (up to 5 `{ path, match, strong }` where it may be now: `brain-relink`); the own vault carries `registry` (`source`: `vault`, `copy` or `none`, `problem` when its `brains.json` cannot be read). Without a vault it returns 200 with `brains: []`, `active: null` and `connected: false` (the Brains screen then invites the first brain: from GitHub with `config-vault` `repo`, or from a folder). When the config names a main vault that is not on this computer, it returns 200 with `connected: false`, `mainMissing` (`path`, `listFrom`, `savedAt`) and the brains from this computer's copy of the list, the own vault first with `state: missing`.

```json
{ "data": { "active": { "id": null, "kind": "own", "access": "write" },
    "brains": [
      { "id": "own", "own": true, "kind": "own", "access": "write", "location": "local", "state": "ok", "reachable": true, "files": 438, "card": null, "cardSource": "none", "active": true },
      { "id": "life", "own": false, "kind": "own", "access": "write", "location": "git", "policy": "confirm", "privacyCeiling": "orange",
        "repo": "https://github.com/example/life-brain.git", "path": "C:/Users/alex/Documents/life-brain", "state": "ok", "reachable": true, "files": 96,
        "cardSource": "brain", "card": { "scope": "One person's private life…", "template": { "id": "life", "version": "1.0.0" },
          "zones": [ { "folder": "Health", "title": "Health", "privacy": "orange", "files": 8 } ] }, "active": false }
    ] }, "notes": [] }
```

A brain of kind `own` (yours: a life brain, a finance brain) is read like the own vault once it is active: every classification, with privacy red still behind `showRestricted`. Shared kinds (`team`, `pod`, `provider`) keep the cross-brain ceiling (`public` and `internal` only).

`folder` is the saved brains folder, or `null`: `path`, `reachable`, `brains` (how many it holds), `waiting` (names not connected yet), `skipped` (names you removed from the list), and `reason` when it cannot be read.

### `GET /api/brain/templates`

The brain templates a new brain can start from (`brain-add` with `template`), shipped ones first, then those of enabled packs: `id` (for a pack template whose id is taken, `<pack>:<id>`), `pack` (the pack that offers it, null for Cairn's), `title`, `description`, `version`, `extends`, `privacyCeiling` (of the card it makes), routable `zones` (`folder`, `title`, `purpose`, default `privacy`) and `usable`.

### `GET /api/brain/tend`

Needs `X-Cairn-Token`. Today's notes to look at in the brain shown, three at most (`cairn brain tend`): `items[]` with `path`, `title`, `rule` (a [`cairn brain garden`](../USER-GUIDE.md#cairn-brain-garden) finding), `severity`, `why`, `action`, `command`, `canCheck` (reading the note again and finding it true settles it) and `others` (more findings on that note). `mine` counts the notes in your share, `total` those of the brain, `people` how many share it (1 unless the brain is `shared`); no name is returned. Lines that name a privacy-red note are left out unless `showRestricted` (`hidden` counts those notes). `canWrite` is `false` for a brain you only read; a brain in another format (`foreign`) has no list.

### `GET /api/brain/timeline`

The shown brain's history, as `cairn brain timeline --json` gives it (read-only, no model): `entries` (`date`, `kind` of `decision`, `release` or `milestone`, `title`, `path`, `status`, `retired`, `replaced` [`title`, `path`], `replacedBy`), oldest first; `chains` (which note replaced which, and when); `cut` (`count`, `from`, `to`, `max`: the newest 50 are kept); `skipped` (`hiddenByClassification`, `undated` paths, `beforeSince`, `unreadable`); `classes` (`public` and `internal` only) and `activeBrain`. Without a vault: 404 `no_vault`. The brain page's *Decisions* tab reads it.

### `GET /api/brain/route?q=`

Which brains an agent would open for a question, with the same rules as MCP `brain_route` (no model; a privacy-red brain opens only when named): `question`, `selected` (`id`, `kind`, `score`, `why`), `confirm` (matches, but its policy asks first), `unreachable` (`state`, `reason`, `fix`) and `skipped` (`reason`). An empty `q` returns empty lists. The Brains screen's *Which brain answers?* reads it.

### `GET /api/brain/adaptation?brain=`

How Cairn reads a registered brain that does not follow its format (`cairn.brain-adaptation/1`, `core/brain/adaptation.mjs`), measured in a worker from up to 2,000 of its pages; no model, nothing written. `data`: `brain`, `format`, `formatName`, `evidence`, `level` (`good`, `partial`, `poor`), `pages` (`total`, `measured`, `withFrontMatter`), `fields` (per role `title`, `summary`, `type`, `tags`, `updated`: `field`, `pages`, `by` = `measured` or `you`; a role read from its usual names is absent), `read` (pages where each role is found), `available` (up to 60 fields to choose from: `name`, `pages`; a field that may be a privacy label is left out), `links`, `folders`, `otherFiles`, `limits` (`id`, `text`: what is not read) and `inUse` (false when Cairn found fields the registry does not keep yet). A brain in Cairn's format is 409 `refused`, an unknown id 404 `brain_not_found`, an unreachable one 409 `brain_unreachable`. The *How it is read* tab of a brain's page reads it.

### `GET /api/brain/graph?brain=`

The brain explorer's map (`cairn.brain-graph/1`, built by `core/brain/graph.mjs` in a worker, kept 20 seconds per brain, dropped by any brain action). `brain` is a registered brain id or `own` (the main vault); without it, the active brain. Any readable brain answers without switching the active one; an unknown id is 404 `brain_not_found`, an unreachable one 409 `brain_unreachable`. Visibility is that brain's own: privacy red behind `showRestricted` for a brain of your own, only `public` and `internal` for a shared brain, the declared floor for a foreign brain. `data`: `nodes` (`id` = path, `title`, `type`, `group` = zone or top folder, `updated`, `created`, `summary` cut at 280 characters, `topics`, `privacy`, `classification`), `links` (directed: `source`, `target`, `rels` = frontmatter property names or `mentions`, `weight`), `wanted` (links to a note nobody wrote: `id` `?<name>`, `title`, `refs`, `from`), `unlinked` (missing links: `source` names `target` in its text without a link between the two either way; `name`, `count`; at most 2,000, most named first, among the notes on the map only), `groups` (`name`, `zone`, `notes`), `total` (`notes`, `links`, `unlinked`), `cut` (`notes` over `max`, 4,000), `hidden` (`notes`, and `links` to them: dropped, never shown as wanted), `skipped` (`files`, `attachments`), `brain` (`id`, `kind`). The *Map* tab of a brain's page reads it.

### `GET /api/changelog` and `POST /api/changelog/seen`

What's new (`cairn.whats-new/1`, built by `core/release/whats-new.mjs` from the `CHANGELOG.md` of the running Cairn; no network). `data`: `current`, `lastSeen` (the version last read: `cairn changelog --mark-seen` or this page; null when never), `unread` (versions newer than `lastSeen`; with no `lastSeen`, the running version), `newerInFile` (versions in the file above the running one, left out), `docs` (`local` when links lead to this hub's `/docs/`, `github` otherwise), `repository`, `versions` (newest first: `version`, `date`, `installed`, `isNew`, `prerelease`, `intro`, `highlights` = the *Why update* bullets as `{title, body}` with the bold lead as `title`, `compatibility` = strings, `sections` = `{title, kind: added|changed|fixed|security|removed|docs|other, items: [{title, body}]}`, `total`, `story` = the release story of `hub/ui/releases/<version>.json` or null: `headline`, `summary`, `highlights` = `{id, title, pitch, image?: {alt, dark, light} (paths under the hub UI), figures, chart?: {label, items}, try?: {label, href}, docs?}`), `upcoming` (Unreleased shaped the same, with the story of `next.json`, minus every line already in a released version; null when nothing is left). Text is the changelog's Markdown with links to repository files rewritten. The *What's new* page and the top bar's spark button read it.

`POST /api/changelog/seen` (token): marks the running version's notes read (`~/.cairn/state/changelog.json`, the file `cairn changelog --mark-seen` writes). `data`: `lastSeen`, `previous`, `changed` (false when it was already marked). The *What's new* page calls it when it opens.

### `GET /api/settings` and `PUT /api/settings`

Hub preferences use schema `hub-settings/1`. They are stored in `~/.cairn/hub/settings.json`, and every write goes through the safe-path check, so a link under the Cairn home is refused with 409 `refused`.

`PUT` takes a partial or full object. It is merged onto the current settings and validated as a whole, and unknown keys are refused with 400 `invalid_settings`. It needs the token. An invalid stored file is reported in `notes`, and the defaults are used until the settings are saved again. The first save over an invalid file first keeps it as `settings.json.broken-<UTC time>` next to it (never overwriting an earlier copy), and that save's `notes` name the copy. Keys are checked as own keys: inherited names such as `toString` or `__proto__` are unknown keys (400).

| Key | Values | Default |
|---|---|---|
| `theme` | `dark`, `light`, `system` | `system` |
| `density` | `comfortable`, `compact` | `comfortable` |
| `accent` | `null` (brand default) or `#rrggbb` (stored lowercase) | `null` |
| `look` | `null` (every choice at its default) or `{ "motion"?: "full"\|"calm"\|"still", "text"?: "small"\|"default"\|"large", "corners"?: "sharp"\|"stone"\|"round", "rail"?: "labels"\|"icons", "previews"?: "hover"\|"key" }` (Settings › Appearance; an unknown key or value is 400). `motion`: `full` = transitions and pointer effects, `calm` = transitions only, `still` = nothing moves; the system's reduce-motion setting always counts as `still`. `previews`: `hover` = resting the pointer on a thing shows its card, `key` = only Space does. Optional: a file without it reads as `null` | `null` |
| `layoutPreset` | `focus`, `overview`, `ops`, `custom` | `overview` |
| `layout` | at most 50 `{ "card": "<kebab-id>", "size": "S"\|"M"\|"L", "hidden"?: bool }`, order = display order, no duplicate card | `[]` |
| `showRestricted` | boolean | `false` |
| `showCommands` | boolean; shows the terminal command behind each hub card (card footers). Optional: a file without it reads as `false` | `false` |
| `displayName` | `null`, or a string trimmed and capped at 80 characters (an empty or whitespace-only string stores as `null`); overrides the greeting's first name (see `GET /api/overview` `displayName`) | `null` |
| `feedbackTerms` | at most 50 words of 2 to 60 characters, no repeats (case aside): names the Feedback screen takes out of every report. They stay in this file and are never sent. Optional: a file without it reads as `[]` | `[]` |
| `tour` | `null` (never offered), `offered` (Home offered the 60-second tour once), `done` (taken or dismissed: never offered again; it can still be started from Settings › Help and support, the palette and the shortcuts sheet). Optional: a file without it reads as `null` | `null` |
| `guide` | `null` (the guided setup was never opened: a first run opens it by itself) or `{ "state": "started" \| "later" \| "done", "step": "welcome" \| "tools" \| "install" \| "brain" \| "session" \| "measure" \| "done" }`: where the person is in it. `started` shows a line on the other screens that brings them back; `later` and `done` do not. Optional: a file without it reads as `null` | `null` |
| `usage.copilot.entitlement` | `null` or the monthly Copilot quota in credits (above 0, at most 10,000,000) | `null` |
| `usage.copilot.resetDay` | `null` or 1..31 (clamped to short months; 00:00 UTC). `resetDate: "YYYY-MM-DD"` is accepted and stored as its day | `null` (calendar month) |
| `usage.copilot.rate`, `usage.kiro.rate` | `null` or `{ "amount": >0..1000, "currency": "EUR" }` per credit; money is shown only when set | `null` |
| `usage.copilot.github` | `{ enabled, grantedAt }`, written only by the `usage-quota-access` action; a `PUT` that changes it gets 400 `invalid_settings` | `{ "enabled": false, "grantedAt": null }` |
| `usage.calendar` | `{ skipWeekdays, skipDates }`: days left out of the quota forecast. `skipWeekdays`: weekdays 0 (Sunday) to 6 (Saturday), at most 6. `skipDates`: at most 60 `{ from, to, label }` (`YYYY-MM-DD`, `to` defaults to `from`, a year at most, `label` up to 60 characters or `null`). A `PUT` with `usage.calendar` replaces it whole; `quota.calendar` echoes it (or `null` when nothing is left out) | `{ "skipWeekdays": [], "skipDates": [] }` |

`usage` is merged one level deep, so `{ "usage": { "copilot": { "entitlement": 50000 } } }` keeps the Kiro rate, and a `PUT` without `usage` keeps it whole. A settings file written before `usage` existed loads with the defaults.

```json
{ "resource": "settings", "data": { "schema": "hub-settings/1", "theme": "dark", "density": "compact", "accent": "#3366ff", "layoutPreset": "ops",
    "layout": [{ "card": "usage", "size": "L" }, { "card": "brain", "size": "S", "hidden": true }], "showRestricted": false }, "notes": [] }
```

### `GET /api/health`

The running hub process: `version` (the code it runs), `installedVersion` (the code on disk now; differs after an update until the next restart), `bootId` (new at every start: the page reloads when it changes), `startedAt`, `pid` and `supervised` (`true` when it runs under `cairn service`, which restarts it).

### `GET /api/github`

Needs `X-Cairn-Token` (it names your GitHub account). Which GitHub account the GitHub CLI on this computer is signed in to, read with `gh api --hostname github.com user` (the CLI found on `PATH`, current folder skipped, no shell, no prompt, 15 s limit; no token is read or returned): `gh` (`installed`, `signedIn`, `login`, `host`, `hint`: what to do next when it is missing or signed out; `unreachable` when GitHub could not be asked) and `links` (`newRepo`: GitHub's new-repository page with Private selected, `install`). Never an error for a missing or signed-out CLI: that is the answer. The guided setup, **Brain › Add** and a brain's Backup tab use it to offer **Make it for me…**.

### `GET /api/github/repos`

Needs `X-Cairn-Token`. The repositories that account can use, last changed first, for **Choose from my GitHub** when adding a brain: one read of `user/repos` through the GitHub CLI, made only when the person opens the list. `repos[]`: `name` (`owner/name`), `private`, `pushedAt`, `canPush`, `archived`; `more` is `true` when GitHub holds older ones than these 100. Not cached, logged or written. 409 `gh_missing` or `gh_signed_out`, 502 `gh_network`, `gh_timeout` or `gh_failed`.

### `GET /api/github/signin`

Needs `X-Cairn-Token`. The GitHub sign-in started from Cairn: `signin` is `null` or `{ state, url, code, message }`, `state` being `waiting`, `done`, `failed` or `cancelled`. While it waits, `code` is the one-time code the GitHub CLI printed and `url` GitHub's own page to type it on (always `https://github.com/login/device`). Both are kept in memory only and dropped when it ends.

### `POST /api/github/signin`

Starts it: Cairn runs `gh auth login --hostname github.com --git-protocol https --web` (fixed arguments, no shell). The GitHub CLI keeps the sign-in; Cairn never receives the token. The body is `{}`: any argument is refused (400). A second call joins the sign-in under way; it stops after 10 minutes or when the hub stops. 409 `gh_missing`, or `gh_env_token` when `GH_TOKEN` or `GITHUB_TOKEN` is set on the computer, since the GitHub CLI then uses that variable.

### `POST /api/github/signin/cancel`

Stops a sign-in under way. The body is `{}`.

### `GET /api/features`

The feature switches (`core/features.mjs`): features that are finished but presented in a later version. `features[]`: `name`, `title`, `summary`, `target` (the version that brings it), `early` (turned on by the person, `preferences.earlyFeatures` in `config.json`, or by `CAIRN_FEATURES`) and `on`. A switched-off feature's own resources and actions answer 404 `feature_off` with `error.feature`; with `forecast-calendar` off, `usage.calendar` in the settings is kept but the forecast counts every day. An entry leaves the list in the release that brings its feature: from then on the feature is always there and has no switch. Change one with the `feature-set` action.

### `GET /api/guarantees`

Needs the token. What Cairn promises, each promise checked on this computer (`cairn guarantees --json`, kept for 15 seconds): `version`, `ok` (false when a promise is broken here), `summary` (a count per status), `totals` (`held`, `attention`, `broken`, `declared`, `unchecked`, `total`, `worst`) and `guarantees[]`: `id`, `title`, `promise`, `why`, `basis` (`checked-here`, `tests` or `declared`), `status` (`held`, `attention`, `broken`, `proven`, `declared` or `unchecked`), `evidence[]` (plain sentences; places and kinds, never a secret's value), `fix` (when there is something to do), `adjust`, `limits`, `proof[]` (`file`, `test`) and `said[]`. Read-only: nothing is written, nothing goes online and no model is called. See [What Cairn guarantees](../GUARANTEES.md).

### `GET /api/diagnostics`

The diagnostic journal (`~/.cairn/logs`, see [Troubleshooting](../TROUBLESHOOTING.md#the-diagnostic-journal)): `enabled`, `disabledBy` (`config` or `CAIRN_LOG`), `detailed`, `detailedUntil`, `files`, `bytes`, `oldest`, `retentionDays`, `maxBytes`, `path`, and `summary` (`cairn.log-summary/1`: counts per level, versions seen, `findings` `LOG-01`... with event, subject, error code, count, first and last time, and `recentErrors`). Event codes and numbers only: no note, path or message.

### `GET /api/schedules`

The tasks the person scheduled ([how-to](../howto/schedule.md)). Needs the token: it returns prompts and what runs said. `paused`, `aiRunsPerDay`, `aiRunsToday`, `limits` (the ranges the form uses), `running` (`{ id, at, sessionId }` or `null`), and `tasks[]`: `id`, `name`, `kind` (`ai` or `script`), `enabled`, `cron`, `catchUp`, `ai` (`tool`, `text`, `level` = `read` or `edits`, `folder`, `agent`, `options`, `web`, `skipDirty`, `maxMinutes`, `maxBudgetUsd`) or `script` (`path`, `args`, `folder`, `sha256`, `maxMinutes`), `pausedWhy` (`failures`, `script-changed` or `null`), `failures`, `next[]` (the next three times) and `runs[]`, newest first, at most 20: `id`, `at`, `endedAt`, `trigger` (`schedule`, `catch-up`, `manual`), `status` (`running`, `done`, `failed`, `timeout`, `stopped`, `skipped`, `missed`, `interrupted`), `summary`, `error`, `refused` (requests refused), `costUsd` (or `null`), `sessionId`, `ms`. Stored in `~/.cairn/hub/schedules.json` and `schedules-state.json`; `notes` names a file or a task that cannot be used.

### `GET /api/learning`

What the person's sessions taught, for the Learning screen. Needs the token: it returns sentences the person typed. `on` and `everyHours` (the `learn-sessions` job), `lookedAt`, `last` (`messages`, `found`, `again`, `unreadable`, and `skipped`: how many messages were left out as `secret`, `pasted` or `instructions`), and:

- `waiting[]`, most repeated first, at most 60, each at most 60 days: `id`, `kind` (`correction`, `preference`, `decision`, `gotcha`), `rule` (the fixed rule that found it), `text` (the sentence, never the message around it), `wording` and `title` (a first wording), `type`, `remind`, `firstAt`, `lastAt`, `times`, `sessions`, `tools`, `projects` (folder names) and `already` (a note of your brain that may say the same, or `null`).
- `reminders[]`: the notes of your own brain that come back at the start of each session, or could: `note`, `title`, `text`, `project`, `state` (`on`; `changed` since you agreed, so held back; `elsewhere`: not agreed to on this computer; `off`; `missing`; `retired`; `reads-as-orders`), `again` (how often it was said once more after it was kept).
- `doubts[]`: the notes a newer one seems to have overtaken, as `cairn brain garden` finds them (`out-of-date`): `path`, `title`, `quote`, `date`, `ageDays`, `newer`.
- `kept` (`count`, `again`), `brains[]` a proposal can be kept in (`id`, `name`, `shared`) and `types`.

Stored in `~/.cairn/learn/lessons.json`, readable by its owner only, on this computer only. No CLI command and no MCP tool reads or changes it: a tool cannot answer in the person's place.

### `GET /api/maintenance`

The background maintenance jobs and how the hub runs. `jobs[]`: `id`, `title`, `detail`, `enabled`, `everyHours` (one of `intervals`), `cron` (a five-field expression, or `null`: then `everyHours` applies) and its plain `words`, `lastRun`, `lastStatus` (`running`, `done`, `failed`, or `interrupted` when the hub stopped during the run), `summary`, `error`, `attention` (a job that ran but asks for you, such as `backup-watch` finding an old backup; `null` once a later run finds nothing), `nextRun`, and for a job with settings `settings` (the values in use) and `settingsSpec` (each setting's `default`, `min`, `max`, `label`). `service`: `supervised`, `version`, `startedAt`, `autostart` (`available`, `kind` = `registry-run`, `launch-agent` or `systemd-user`, `enabled`). Config is `~/.cairn/hub/maintenance.json`, last runs `~/.cairn/hub/maintenance-state.json`; every job is off until turned on. When the config is not valid JSON, `notes` names it, every job reads as off, and the next `maintenance-set` keeps the old file as `maintenance.json.broken-<UTC time>` before writing.

| Job | Runs |
|---|---|
| `brains-pull` | for the main brain and each registered brain on disk: a Cairn clone (`brain add --git`) moves to its newest commit; any other git folder only fast-forwards to its upstream, and is skipped when it has local changes, diverged or has no upstream |
| `brains-share` | off by default, every hour: for each brain whose `_brain/config.json` says `collaboration: "shared"` and that this computer chose to share (`~/.cairn/hub/shared-brains.json`: `path`, `since`, `ignore`, the `.gitignore` files accepted here), commits the files, merges the remote's note by note and pushes, with the checks of `brain-sync`. Privacy-red notes never leave this way, files that a `.gitignore` changed by someone else uncovers are held back (`heldBack`); never a force-push, never a first push. Result: `shared`, `unchanged`, `skipped`, `brains[]` (`id`, `status`: `shared`, `unchanged`, `skipped` or `needs-you`, `reason`, `sent`, `received`, `conflicts`), and `attention` when a check stopped a push or a passage has two versions |
| `brains-index` | `cairn brain index` for the main brain and each registered brain with write access (read-only brains and clones are skipped: a cache there would be a local change) |
| `usage-collect` | the `collect` job |
| `architecture-check` | doctor and the definition checks; summary of problems and warnings |
| `backup-run` | the brain backup, with the checks of a backup started by hand; skipped while backup is not set up |
| `audit` | the `audit` job over the last `days` (setting, 30 by default) |
| `packs-update` | `cairn pack outdated`: `git ls-remote` on each pack added from a git repository; the result shows in Setup › Packs; downloads and changes nothing |
| `packs-apply` | `cairn pack update` for each pack the check finds newer, except what needs your review: a new major version, a tag moved to another commit than the one pinned, and an update that can do more than the installed version (capabilities, as for `pack-update`). Those are listed in `held` (ids) and `review` (`id`, `code`: `pack-tag-moved`, `pack-capabilities-grew` or `pack-commit-moved`, `message`, `added`) and wait for **Update** in Setup › Packs. Each update is fetched at the commit the check saw. Then `cairn install --apply` with backup when a pack that is on changed |
| `update-check` | `cairn update --check` with a fetch; changes nothing |
| `update-apply` | `cairn update --apply` (fast-forward, then install with backup); a background hub then restarts on the new version |
| `brain-digest-weekly` | every 168 h by default: writes `Journal/Weekly digest YYYY-Www.md` into the main brain for the last complete ISO week (Monday to Sunday): notes created and updated that week by type, from their `created`/`updated` front matter, and the titles of the new decisions and gotchas (one labelled privacy red is counted, not named). Once per week: when the note exists nothing is written. Only into the main brain when it is a Cairn brain (schema 2); otherwise skipped with a reason. Through the brain's safe write path (secret guard, log line) |
| `backup-watch` | every 24 h by default: reads the `cairn-backup` branch of the private brain backup remote (`cairn backup init`; `git ls-remote` and a depth-1 fetch for its date, the same remote `cairn backup run` pushes to) and sets `attention` when the last backup is older than `settings.maxAgeDays` (default 7, 1 to 90), when there is none, or when the remote cannot be read. Skipped with a reason when backup is not configured. Changes nothing |
| `learn-sessions` | every 6 h by default: reads the messages the person typed to Claude Code, Copilot and Kiro on this computer since the last look (the last 14 days the first time) and puts what sounds lasting in the list of `GET /api/learning`. Fixed rules, no model. The switch is asked on every pass: off, no session file is opened |

The scheduler checks once a minute, starts two minutes after the hub, runs one job at a time and never while another hub job runs; a job runs at most once per interval, also across restarts.

### `GET /api/jobs` and `GET /api/jobs/:id`

Returns the job state (`running`, `done` or `failed`), the result or error, and the last 50 log lines (`logOmitted` counts older lines). The last 20 jobs are kept in memory.

The `collect` result also has these fields:
- `sources`: `sessionStore`, `eventsFallback` (rows, sessions, copies skipped) and `kiro` (rows).
  - `sessionStore` gives path, rows and sessions.
  - `coveredFromLedger` counts sessions covered only by `session-store` rows already in the ledger, because the store is missing, unreadable or changed schema. Those sessions are never read again from `events.jsonl`, so the total does not move.
  - `skippedRows` counts rows without a session id or with an invalid `created_at`.
- `migration`: `removed`, `backup`, `pruned` (older backups deleted; the oldest, from before the first migration, and the last 3 are kept) and `byReason`.
  - `byReason` gives `{ rows, aiu }` for each reason: `store` (copies of a store call), `copy` (fork copies of another session's call) and `afterStore` (after the store's first call of the session, with no matching store call).
  - One writer at a time: a collect running at the same moment as a migration could lose the rows it appends.
- `notes`: the same lines as the job log.

```json
{ "resource": "job", "data": { "id": "6f1c...", "kind": "collect", "args": {}, "status": "done", "startedAt": "2026-12-08T09:00:00.000Z", "finishedAt": "2026-12-08T09:00:09.000Z",
    "result": { "scanned": 900, "added": 12, "total": 30324, "ledger": "~/.cairn/usage/ledger.jsonl", "sessionsSummarized": 61, "summaryFile": "~/.cairn/hub/sessions.json",
      "skipped": { "copilot": { "unreadable": 0, "missingEvents": 2, "malformedLines": 0 }, "kiro": null } },
    "error": null, "log": ["Collecting usage rows from the Copilot and Kiro session roots.", "Usage collected: 12 new row(s) (900 scanned); the ledger has 30324 row(s)."], "logOmitted": 0 },
  "notes": [] }
```

## Actions: `POST /api/actions/<name>`

The body is `{ "preview"?: true, ...args }`. Unknown arguments return 400.

- With `preview: true`, nothing changes. The response says what would run or change.
- Jobs return `202` with `{ jobId, kind, status: "running", poll: "/api/jobs/<id>" }`.
- Only one job of a kind runs at a time. Otherwise the response is 409 `job_running` with the `jobId` of the running job.

| Action | Args | Runs | Preview returns |
|---|---|---|---|
| `audit` | `days` 1..365 (30) | job: `cairn audit` (collect, then audit, then `~/.cairn/audit/latest.json`) | command and files written |
| `replay` | `since` YYYY-MM-DD (optional) | job: `cairn eval replay`, then `~/.cairn/evals/results/replay-<date>.json` | command and files written |
| `baseline` | `split` YYYY-MM-DD (required, today or earlier in UTC; a later day is refused with 400 at the preview) | job: `cairn eval baseline --split`, then `~/.cairn/evals/results/baseline-<date>.json` | command and files written |
| `collect` | none | job: `cairn usage collect` plus the session summary `~/.cairn/hub/sessions.json` (agent names and counts only) | command and files written |
| `brain-index` | none | job: `cairn brain index` (rebuilds the search index in `<vault>/_brain/cache`; notes are only read). Without a vault: 404 `no_vault` | command and files written |
| `doctor` | none | `cairn doctor --json` (refreshes the cached doctor) | command |
| `proposal-accept` | `id` | accept into `~/.cairn/packs/personal` | plan: files and operations, `blocked` reason if accept would be refused |
| `proposal-reject` | `id`, `reason` (500 characters at most) | reject | plan |
| `proposal-revert` | `id` | revert what accept wrote | plan: files to remove |
| `pack-enable`, `pack-disable` | `name` | write the config, then `cairn install --apply` (with backup) | the next `packs` list and the install changes it implies |
| `pack-agent` | `pack`, `agent`, `enabled` (boolean) | `cairn pack agent <pack> <agent> on|off`: writes `packChoices.<pack>.agentsOff` in the config, then, when the pack is on, `cairn install --apply` (with backup). Needs the `packs` feature (404 `feature_off`). Refused with 409 `refused` and `reason`: `agent-core` (the coordinator or the coach), `agent-policy` (an organisation policy requires the pack), `agent-needed` (it is a flow step of a coordinator mode; `needs` lists `{ kind, pack, name, where }`); unknown pack or agent is 404 | `pack`, `agent`, `enabled`, `unchanged`, `enabledPack`, `named` (modes that mention the agent and keep working without it) and the install changes it implies |
| `pack-modules` | `pack`, and `module` with `enabled` (boolean), or `profile` (`default` follows the author) | `cairn pack module <pack> <module> on|off` or `cairn pack profile <pack> <profile>`: writes `packChoices.<pack>.modules` in the config, then, when the pack is on and something changed, `cairn install --apply` (with backup). Needs the `pack-modules` feature (404 `feature_off`). Refused with 409 `refused` and `reason`: `agent-needed` (a mode of another pack has a step for one of its agents; `needs`), `pack-refused` (it clashes with another pack, or the pack does not load), `policy-refused`; unknown pack, module or profile is 404 | `pack`, `module` and `enabled` or `profile`, `modules` (each module: on or off), `changed` (ids), `unchanged`, `enabledPack`, `brings` when what turns on has some (`mcp`: `name`, `managed`, `runs` or `url`; `recipes`: names) and the install changes it implies |
| `author-check` | `kind` (skill, agent, mode, rule, brain-template, pack), `draft` (the kind's fields; text, lists of text, booleans; 16 KB per field), `target` (`{ kind: 'personal' }` or `{ kind: 'pack', pack: '<id>' }`), `editing` (the name being changed) | nothing: the live checks of Team › Create, the rules `cairn lint` and `cairn pack validate` apply plus required fields, taken names, look-alike skills and the every-turn cost | `ok` (no error), `clean` (no warning), `findings` (`severity`, `rule`, `field`, `message`), `file` (`file`: where it goes, `content`: what goes in it), `impact` (words now, added, limit), `card` (for a pack or a brain template: what people will read on its card, `title` and `rows` of `label` and `value`; else null) |
| `author-save` | as `author-check`, plus `force` (boolean: save with warnings on purpose) | `cairn new <kind>`: writes the personal pack, or a workshop pack (made on first use) which is then validated, added or updated, pinned and turned on. Errors return the plan with `ok: false`; warnings without `force` are 409 `author_not_clean` with `findings` | the plan: `check`, `target`, `writes` |
| `author-load` | `kind`, `name`, `target` | nothing: reads a creation back as a draft for editing | `draft`, `editing`, `target` |
| `author-remove` | `kind`, `name`, `target` | `cairn new remove`: removes it and publishes the pack again | `changes` |
| `pack-add` | `source` (git https URL or folder, 1024 characters at most), `ref`, `sha256`, `org` (boolean) | `cairn pack add`: fetch, check against the pack contract, copy to `~/.cairn/packs/<id>` and pin in `packs.lock.json`. The pack starts off | `cairn pack add --dry-run` result: `added` (id, version, content hash, agents, skills, `capabilities`), `ref`, `commit`, `layer`, warnings; and `capabilities`: what the pack can make your tools do once enabled, `{ mcp: [{ name, command or url }], autoApprove: [{ server, tools }], skills: [{ name, allowedTools?, hooks?, shell? }], agents: [{ name, tools }], facts: [one sentence each] }` |
| `pack-update` | `id`, `ref`, `sha256`, `yes` (boolean: you confirm what the preview's `capabilities.added` lists) | `cairn pack update` from the pinned git source; when the pack is on and changed, `cairn install --apply` (with backup). An update that can do more than the installed version (a new MCP command, auto-approve request, skill that pre-approves tools or runs commands, agent tool) is refused with 409 `needs_review` (`reason: pack-capabilities-grew`, `capabilities`) unless `yes` is true | `from`, `to`, `changed`, and `capabilities`: `{ added, removed, grew }` (facts, as for `pack-add`) |
| `pack-remove` | `id` | `cairn pack remove` (refused while the pack is on) | what is removed |
| `pack-check` | `id` (optional; every git pack when absent) | `cairn pack outdated`: `git ls-remote` on each pack repository, answer kept in `~/.cairn/packs-updates.json` and shown on the pack rows of `GET /api/install` (`update`); downloads and changes nothing | the command |
| `install` | none | `cairn install --apply` (with backup) | `cairn install --dry-run` result |
| `verify` | `tool` (optional: `copilot`, `vscode`, `kiro`, `claude-code` or `codex`) | `cairn verify [tool] --json`: reads the installed files only (agents rendered and parseable, coordinator roster, `cairn` MCP entry, models per tier, drift); writes nothing | command |
| `uninstall` | `tool` (required: `copilot`, `vscode`, `kiro` or `claude-code`) | `cairn uninstall --tool <tool> --apply`: removes what the install wrote for that tool only (files, Cairn blocks, the `cairn` MCP entry) after the install backup (`cairn rollback` restores it). A file or block edited since the install is kept (no `--force` from the hub); brains, config, packs and backups are never touched | plan: `remove` (path, `tool`, `kind`: `file`, `block`, `mcp entry` or `state`), `keep` (with `reason`), `gone`, `folders`, `never` |
| `doctor-fix` | none | `cairn doctor --fix --apply`: runs only the allowlisted Cairn commands (`install --apply`, `pack sync`, `brain card sync`, `brain index`) one by one, then checks again. Runs as a `doctor-fix` job (202 + `jobId`, like `collect`; the job log has one line per step); the job result: `command`, `results` (id, command, status, exitCode, ms, output tail) and `after` (`findings`, `fixable`, `manual`) | plan: `findings`, `steps` (title, command, what each fixes and writes, `network`), `manual` (finding, fix, `why`) |
| `diagnostics-set` | `enabled` (boolean), `detailedHours` (0 to 72; 0 ends detailed mode) | `cairn logs on`, `off` or `detailed --hours N`: writes `~/.cairn/logs/config.json`. Result: the journal status | the command and the file it writes |
| `feature-set` | `feature` (a name from `GET /api/features`), `on` (boolean) | Turns a switched-off feature on early, or back off: writes `preferences.earlyFeatures` in `~/.cairn/config.json`. Result: `features[]` as `GET /api/features` | the command and the file it writes |
| `support-report` | none | `cairn doctor --report`: writes one redacted JSON file in `~/.cairn/support/` (brain names and folders, packs not shipped with Cairn and their agents, skills and MCP servers as aliases; home, user and machine names, emails, tokens replaced; scanned for secrets, a finding refuses with 409 `report_refused`). Nothing is sent. Result: `path`, `bytes`, `redaction` counts, `contains` | plan: `contains`, `never`, `where` |
| `support-open` | `file` (a report file name, `cairn-report-<time>.json`, in `~/.cairn/support/`), `open` (`folder` or `file`) | Shows the report in its folder with the file selected (Explorer, Finder, or the file manager on Linux) or opens it with the system's app for `.json`. Writes nothing; 404 `not_found` when the file is gone, 409 `no_program` when the system program is missing | the command it would run |
| `tool-ignore` | `tool` (`copilot`, `vscode`, `kiro`, `claude-code`), `ignore` (true or false) | Leave one tool alone, or use it again: writes `ignoredTools` in `~/.cairn/config.json` (`cairn config set ignoredTools`). Nothing is removed at once; the next install renders nothing for an ignored tool and takes back what Cairn wrote there. Result: `ignored` (the new list) | `command`, `writes`, `ignored` |
| `update-check` | `fetch` (boolean, default false) | `cairn update --check`: with `fetch: true`, git fetches the clone's upstream first (no password prompt; a failure is 502 `fetch_failed` with `hint`); otherwise offline. The result adds `upstreamCommit` and `incoming` (up to 30 commits: `id`, `subject`) | command |
| `update-apply` | `target` (the `upstreamCommit` that was checked; required to apply) | fast-forward the Cairn clone to `target` with `git merge --ff-only` (no fetch; refused if the upstream moved since the check, the clone has local changes or commits of its own), then `cairn install --apply` (with backup). A hub started by hand keeps the old code: the result says `restart: true`; under `cairn service` it restarts on the new version by itself: `restart: "automatic"` | plan: `current`, `available`, `upstream`, `behind`, `ahead`, `target`, `incoming`, `changelog`, `blocked` |
| `config-vault` | `path` (absolute, 1024 characters at most) | connect the brain: write `vault` in `~/.cairn/config.json` (every other key kept; temporary file, then rename; refused if the file changed meanwhile). The running hub reads the new brain at once, no restart | plan: `path`, `kind` (`cairn`, `obsidian` or `empty`), `configFile`, `before`, `after`, `unchanged`, `notes` (for example a `CAIRN_BRAIN` override) |
| `brain-use` | `id` (a registered brain id, or `own`) | switch the active brain: write `activeBrain` in `~/.cairn/config.json` (0600, every other key kept; `own` writes `null`). Every brain read (`GET /api/brain/context`, `/search`, `/note`, `/health`) uses it at once, no restart | `result.activeBrain`: `id`, `kind`, `access` |
| `brain-add` | `id`, `source` (`folder`, default, or `git`), `path` (absolute; for `source: git` Cairn uses `~/.cairn/brains/<id>`), `url` and `ref` (with `source: git`: https address without credentials, and an optional tag, branch or commit), `format` (`auto`, default, `cairn` or `foreign`: a folder that does not follow Cairn's format is registered read-only, with best-effort parsing), `classification` (a foreign brain's default, `confidential` when absent: fail closed), `template` (a shipped brain template: create the brain), `kind` (default `own`), `access` (default `write` for a new brain, `read` for an existing folder), `policy`, `privacyCeiling`, `location`, `encryption`, `repo` (no credentials in it), `git` (boolean, with `template`: `git init`, plus `remote add origin <repo>` when given), `owner` | with `template`: `cairn init --template <id> --vault <path>` into an empty or new folder; with `source: git`: a read-only clone pinned at the commit read (its format detected after the clone); without either: a Cairn brain, an Obsidian vault or a foreign brain (read-only; its privacy ceiling defaults to `red`). Then `cairn brain brains add` with a copy of the brain's card. Nothing is pushed: `next` lists the git commands to run yourself | plan: `mode` (`create`, `register` or `clone`), `folderKind` (`foreign` for a foreign brain), `format`, `foreign`, `template`, `card`, `entry` (the registry line), `git`, `next`, `notes` |
| `brain-remove` | `id` (not `own`) | `cairn brain brains remove <id>`; when it was the active brain, `activeBrain` goes back to `null`. The folder and its notes are never touched | plan: `path`, `active`, files written |
| `brains-folder` | `path` (absolute: the folder that holds the brains), `main` (a subfolder name; only when no main brain is connected), `keepRemoved` (boolean, default false: leave the brains removed from the list off) | `cairn brain brains folder <path> --apply`: registers every direct subfolder with `_brain/config.json` or `.obsidian` (kind `own`, access `read`), finds again the ones listed under a missing path, writes `brainsFolder` (and `vault` with a new main brain) in `~/.cairn/config.json`. The hub repeats it when it starts, without the brains removed from the list (`brainsFolder.skip`). Refuses with 400 `no_brain`, `is_a_brain`, `not_found`, `not_absolute`, `not_a_folder` or `refused` | plan: `found` (each `name`, `path`, `id`, `state`: `main`, `connected`, `new`, `moved`, `refused`), `main`, `mainOptions`, `others`; result: `added`, `moved`, `failed`, `main` |
| `brain-settings` | `id`, and any of `scope` (400 characters at most), `topics`, `vocabulary`, `languages` (lists, or comma-separated text), `policy`, `privacyCeiling`, `encryption`, `privateNotes` (`auto`, `local`, `block`), `access`, `kind` (`own`, `team`, `pod`, `provider`; refused for the main vault and for a brain that comes with a pack), `collaboration` (`solo`, `shared`; written in the brain's `_brain/config.json`; refused for a brain Cairn may not write), `sharesHere` (boolean, a shared brain only: this computer sends it by itself; written in `~/.cairn/hub/shared-brains.json`, and `true` also turns the `brains-share` job on; `true` by default when `collaboration` becomes `shared`) | The card fields go into the brain's `_brain/card.json` when Cairn may write there (your main vault, a registered brain with `access: write`), else into the registry's copy of the card (foreign, cloned or read-only brains). A brain without a card gets one suggested from its notes, with the changes on top; template zones are kept. `policy` and `access` are refused for your main vault (it is always read first); `access: write` is refused for a foreign or cloned brain | plan: `diff` (`field`, `before`, `after`), `card`, `cardTarget` (`brain` or `registry`), `registry`, `writes`, `notes`; result: `changed`, `cardTarget` |
| `config-vault` (a new brain) | `template` (a shipped brain template: `base`, `life`, `work`, `product`), `name` (the folder: lowercase letters, digits and dashes, 40 at most; default `my-brain`), `into` (absolute parent folder, default `~/Cairn/brains`), `owner` (80 characters at most, default `me`) | make a first brain: the template's files in `<into>/<name>` (which must not exist, or be empty), `git init` there (branch `main`), then `vault` in the config as above. A missing git leaves the brain made, without a history, and says so. Not with `path`, `repo`, `ref` or `keepPulled` | plan: `mode: "create"`, `path`, `name`, `owner`, `template` (`id`, `title`, `version`, `files`, `zones`), `configFile`, `before`, `after`, `notes`; result: `created`, `template`, `files`, `repository`, `after` |
| `brain-remote` | `id`, then `repo` (`owner/name` on GitHub, or an https address without credentials) **or** `create: true` with an optional `name` (default: the brain's folder name): the signed-in GitHub CLI makes that private, empty repository in your account (`gh api -X POST user/repos`, `private=true`, no README, no licence), checked first that the name is free, then the same as `repo`. Never both | where a brain is backed up: `git remote add origin <address>` in its folder (after `git init` when it is a plain folder). Checked on preview and again on apply: git can read the repository (`git ls-remote`, with the person's own sign-in), it holds no commit, and an anonymous read fails (it is not public). Nothing is pushed: the first backup is `brain-sync` | plan: `id`, `path`, `repo` (`url`, `path`, `host`), `init`, `unchanged`, `identity` (false when git has no `user.email` yet: the notes give the commands), `visibility`, `notes`; result: `remote`, `changed`, `initialised`, `state` |
| `brain-sync` | `id`, `op` (`push`, default, `pull` or `fetch`), `reason` (the commit message, optional), `keepPrivateLocal` (boolean: this push leaves privacy-red notes out of the commit and keeps them on this computer), `trustEncryption` (boolean: the person confirms, for this push, a `sops`, `age` or `other` label Cairn cannot check) | `push`: `git add -A`, `git commit`, `git push` (`-u <remote> HEAD` the first time), only after every outgoing file passed the checks (secret-looking lines, key and `.env` files, privacy-red notes per the brain's `privateNotes` rule: to a remote an anonymous `git ls-remote` cannot read, or encrypted, or kept here); commits not pushed yet are checked too. When the remote has commits this brain lacks, they are merged in first, note by note, and the merged notes are checked again; a push another one overtakes is merged and tried again (4 times at most), never forced. `pull`: fetch, then fast-forward, or the same merge when both sides have new commits; refused with unsaved notes. `fetch`: refreshes ahead/behind only. Read-only clones made by Cairn, foreign brains and read-only team brains are refused | plan: `op`, `state`, `files`, `commits`, `target`, `message`, `problems` (file, line, rule, message; never the secret), `checked`, `blocked`, `notes`, `privateNotes` (`rule`, `count`, `encrypted`, `keptLocal`, `remote.visibility`, `canKeepLocal`, `canTrustEncryption`, `encryption`); result: `committed`, `commits`, `target`, `keptLocal` or `pulled`, `merge` (null, or `before` (the commit before it), `files`, `merged`, `conflicts` (`path`, `count`), `clashes` (`path`, `keys`), `copies` (`path`, `copy`), `kept`), and the new `state` |
| `brain-note-checked` | `path` (a note of the brain shown, as `GET /api/brain/tend` or the garden gives it) | `cairn brain set "<path>" verified=<today>`: records that a person read the note again and it is still true. Only a note the garden asks to read again; anything else is 404. Refused (409) in a read-only brain, or when another field of the note must be fixed first |
| `brain-relink` | `id`, `path` (absolute: the brain's new folder) | `cairn brain brains relink <id> --path <folder> --apply`: points the registry line at the new folder; refused for another brain's folder, the main vault, a folder whose `vault_id` differs, a cloned or URL-backed brain. No note changes | plan: `from`, `to`, `match` (`vault-id`, `repo`, `name` or null), `writes`, `notes`; result: `from`, `to` |
| `brain-adopt` | `id`, `privacyCeiling`, `classification` (the floor for its older notes; red and confidential when omitted) | `cairn brain brains adopt <id> --apply`: writes `_brain/config.json` (`conformance: tolerant`) and `_brain/card.json` into a brain in another format, nothing else; the registry line is no longer `foreign`. Refused for a Cairn brain, a cloned or URL-backed one | plan: `config`, `card`, `counts` (`notes`, `legacy`), `writes`, `notes`; result: `vaultId`, `written` |
| `brain-adaptation` | `id`, `map` (optional: a front matter field for `title`, `summary`, `type`, `tags` or `updated`; `null` gives the choice back to Cairn; never a privacy label) | `cairn brain adaptation <id> --map <role>=<field> --write`: keeps the fields Cairn reads on the brain's line of the brains registry, nothing in the brain; its card is suggested again unless somebody edited it. Part of the `brain-adaptation` feature | plan: `diff` (`role`, `before`, `after`), `read` (`role`, `before`, `after`, in percent of pages), `limits`, `unchanged`, `writes`, `notes`; result: `id`, `written`, `cardKept` |
| `repair-file` | `file` (`config` for `~/.cairn/config.json`, `settings` for `~/.cairn/hub/settings.json`, `maintenance` for `~/.cairn/hub/maintenance.json`, `schedules` for `~/.cairn/hub/schedules.json`) | Moves an unreadable file aside as `<file>.broken-<UTC time>` (never deleted, never overwritten: `-1`, `-2` when that second is taken), under the file's lock, and Cairn starts from the defaults for that file; nothing else changes. Unreadable means: not valid JSON or not a JSON object (and for the hub settings, any value they refuse). A config with a key this version does not know reads fine and is never moved. A file that is missing, reads fine, or was fixed by hand between the preview and the apply answers 409 `nothing_to_repair`. With `config`, the doctor and the install view are read again. Result: `file`, `label`, `path`, `movedTo`, `after` | plan: `file`, `label`, `path`, `exists`, `broken`, `reason`, `moveTo`, `after` (what the defaults mean), `unchanged`; `writes` |
| `maintenance-set` | `job` (a maintenance job id), `enabled` (boolean), `everyHours` (one of 1, 3, 6, 12, 24, 72, 168), `cron` (a five-field expression with at least an hour between two runs, in local time; `null` goes back to `everyHours`), `settings` (object; only the job's own settings, whole numbers within their `min`/`max`, e.g. `{ "maxAgeDays": 14 }` for `backup-watch`) | write the job's choice in `~/.cairn/hub/maintenance.json` | file written |
| `schedule-save` | `task` (`name`, `kind`, `cron`, `enabled`, `catchUp`, and `ai` or `script` as in `GET /api/schedules`), `id` to change one | make or change a scheduled task. The preview adds `plan`: `schedule`, `next`, `command`, `folder`, `can`, `limits`, `warnings`. 400 `invalid_task` names the `field`: an AI task more than once an hour, a script more than every 5 minutes, a wider level than `edits`, a secret in the text, a script that needs a shell | file written |
| `schedule-set` | `id`, `enabled` | turn a task on or off; turning a script on approves it as it is now (`scriptChanged` in the preview) | file written |
| `schedule-delete` | `id` | delete a task and its list of runs (409 `task_running`) | file written |
| `schedule-run` | `id` | start a task now (202); one at a time | file written |
| `schedule-stop` | `id` | stop the run of this task | file written |
| `schedule-limits` | `paused`, `aiRunsPerDay` (1 to 48) | pause every task, or set how many scheduled AI runs a day are allowed | file written |
| `maintenance-run` | `job` | job: run that maintenance job now (202, poll `/api/jobs/<id>`) | file written |
| `learn-keep` | `id` (a proposal of `GET /api/learning`), `title` (100 characters at most), `text` (600 at most), `type` (`decision`, `gotcha`, `procedure`, `concept`, `reference`), `brain` (default `own`), `remind` (boolean, your own unshared brain only), `project` (one it was said in, or `null`) | keep a proposal as one note, through the same safe path as `cairn brain new`. The preview's `plan` holds `path`, `also` and `text`, the whole note (its id comes when it is written). Refused: hidden characters, a secret, text that reads like orders to an AI, a very similar note (409 `already_there`), a proposal already handled (404 `not_waiting`) | file written |
| `learn-drop` | `ids` (100 at most) | never propose these again; only hashes of their words are kept | file written |
| `learn-clear` | none | empty the list without deciding; works with the job off | file written |
| `learn-remind` | `note` (a path in your own brain), `on` | bring a note's summary back at the start of each session, as it reads now, or stop | file written |
| `note-still-true` | `note` | write today as the note's `verified` date | command, file written |
| `service-autostart` | `enabled` (boolean) | turn start at sign-in on or off (`cairn service install`/`uninstall` without starting or stopping the hub). 409 `autostart_failed` with the reason | command, kind |
| `hub-restart` | none | under `cairn service` only (else 409 `not_supervised`): the hub exits with code 75 and the supervisor starts it again with the same token | command |
| `hub-stop` | none | stop this hub; under `cairn service`, the supervisor stops too | command |
| `usage-quota-access` | `grant` true or false | allow (then fetch once) or revoke reading the Copilot quota from GitHub; revoke deletes the cache | the plan: URL called, undocumented API, token handling, frequency, proxy, what is stored, fallback, how to revoke, files written |
| `usage-quota-refresh` | none | fetch the Copilot quota from GitHub now; 409 `refused` while access is off. A failure answers 200 with the reason in `notes` and `result.lastAttempt` | command and file written |

With `template`, `config-vault` refuses an unknown template or a name that is not a plain folder name (400 `invalid_arguments`), a relative `into` (`not_absolute`), a folder that already holds files (409 `target_taken`) and the Cairn home (`refused`). `brain-remote` with `create` refuses a GitHub CLI that is missing (409 `gh_missing`), signed out (409 `gh_signed_out`), without the permission to create a repository (409 `gh_denied`), a name already taken (409 `repo_exists`, `gh_exists`), a name GitHub does not accept (409 `gh_name`), and answers 502 when GitHub cannot be reached; if the repository was made but the remote could not be set, the message says where it is (409 `git_failed`). `brain-remote` refuses an address that is not a repository or holds credentials (400), a repository git cannot read (502 `repo_auth` or `repo_network`), one that already holds commits (409 `repo_not_empty`), one anyone can read (409 `repo_public`), a brain already tied to another repository (409 `remote_exists`), a brain folder inside another git repository, which that repository already versions (409 `refused`; no `git init` is run inside it), and a read-only brain (409 `refused`).

`config-vault` refuses with 400 and a plain message: no path (`invalid_arguments`), a relative path (`not_absolute`), a missing folder (`not_found`), a file (`not_a_folder`), the Cairn home or a folder around it (`refused`), and a non-empty folder with neither `.obsidian` nor `_brain/config.json` (`not_a_vault`). An unreadable config answers 409 `config_unreadable` and is never overwritten.

`brain-add` refuses with 400 and a plain message: an invalid id or `own`, a relative path, a folder that is the own vault or inside or around it (or around the Cairn home), a non-empty folder for a new brain, an empty folder or one that is not a brain to register, an unknown template, an address with a password, or `git` without `template`. An id or a folder already registered answers 409 `exists`. `brain-remove` refuses `own` with 400 and an unknown id with 404.

`brain-use` refuses with 404 `not_found` for an id not in the registry, and 400 `url_unsupported` for a URL-backed brain (not reachable in this release); `id` must match the same pattern every registered brain id does, or it is refused with 400 before the registry is even checked.

Example: proposal preview, then apply.

```json
{ "resource": "actions/proposal-accept", "data": { "action": "proposal-accept", "preview": true,
    "plan": { "id": "20261208091914-e545eb0e", "kind": "instruction-add", "from": "proposed", "to": "accepted", "root": "~/.cairn/packs/personal",
      "files": [{ "file": "instructions.md", "operation": "append-block" }], "blocked": null, "followUp": "run the install action to render the personal pack" } }, "notes": [] }
```

```json
{ "resource": "actions/proposal-accept", "data": { "action": "proposal-accept", "preview": false, "result": { "id": "20261208091914-e545eb0e", "status": "accepted", "decided": "2026-12-08T09:30:00.000Z" } },
  "notes": ["run the install action to update the rendered files"] }
```

Example: start a job.

```json
{ "resource": "actions/audit", "data": { "action": "audit", "preview": false, "jobId": "6f1c...", "kind": "audit", "status": "running", "poll": "/api/jobs/6f1c..." }, "notes": [] }
```

## Workspace

Agent sessions driven through each tool's CLI ([how-to](../howto/workspace.md); design in `docs/workspace/DESIGN.md`). Every route, reads included, needs `X-Cairn-Token` and the same origin: sessions hold code, prompts and answers. A read without the token is 403.

| Route | Body or query | Returns |
|---|---|---|
| `GET /api/workspace` | | `{ tools, sessions, projects, levels: ["ask","edits","plan"], places: [{ id: folder\|copy\|room, label, available, hint }], limits: { live } }`; `places` says where a session can work on this computer (`room` is listed and never available); tools switched off in Setup are left out. A session has `project` (a project id, null for a chat without a folder); a running one also has `asks` (its open permission requests as the conversation shows them, with `agentName`; one over 8,000 characters comes with `long: true` and no options, so it is answered in its session), `doing` (the title of its running step) and `plan` (the state of each part). These are never stored. `projects`: `[{ id, folder, name, named, added, color, sessions, live, needs, lastAt }]`, last used first: every folder a session worked in, plus the ones added by hand. Each tool has `options` (`[{ id, name, category: model\|effort\|speed\|mode\|other, value, live, choices: [{ value, name, description, group }] }]`): Claude Code's are known; an ACP tool's are the last ones it offered (`optionsAt`), empty before its first session |
| `GET /api/workspace/signin` | | `{ tools: [{ id, name, state: "in"\|"out"\|"unknown", at, asks, canSignIn, canUseCode, command, job }] }`: is each found tool signed in, by the tool's own status command. `asks: false` (Copilot has no such command): the state is what Cairn last saw in a session, a check or a sign-in. No account name is returned. Not part of `GET /api/workspace`, so opening the Workspace never waits for it |
| `GET /api/workspace/signin/<tool>` | | `{ tool }`: one tool. While a sign-in runs, `job` is `{ state: "waiting", url, code, command, startedAt }`; it ends as `done`, `failed` (`message`, `stillIn`) or `cancelled`, without `url` or `code` |
| `POST /api/workspace/signin/<tool>/check` | | asks the tool again, without the cache. For Copilot this opens an empty session and closes it (no model runs) |
| `POST /api/workspace/signin/<tool>/start` | `{ useCode?, again? }` | runs the tool's own login command; the tool opens the browser and keeps the sign-in. `useCode`: with a code to confirm on any device. `again`: signs out first (Kiro), for a stale sign-in. 409 `tool_not_found`, 400 `no_code` |
| `POST /api/workspace/signin/<tool>/cancel` | | stops the login command |
| `GET /api/workspace/folders` | `path=<absolute folder>` (none: the home folder) | `{ path, parent, name, home, folders: [names], more, usable, why, roots }`: folder names only, for the folder picker. Hidden folders, `node_modules` and Cairn's state are left out; `usable` says whether a session may run in `path` (`why` when not) |
| `POST /api/workspace/sessions` | `{ preview?, tool, cwd?, text?, agent?, level?, model?, options?: { <option id>: <value> }, maxBudgetUsd?, place?: "folder"\|"copy", copy?: <copy id> }` | preview: `{ command, cwd, chat, options, warnings, launcher, place, source }`, nothing starts and no copy is made; else 201 `{ session }`. `place: "copy"` runs the session on a separate copy of `cwd` (a git worktree in `<Cairn home>/workspace/copies/<id>`, on no branch): its summary has `place: "copy"`, `source` (the person's folder) and `cwd` (the copy). 409 `copy_needs_git` or `copy_needs_commit` when the folder cannot have one, 409 `place_unavailable` for `room`, 400 `invalid_place`. `copy` reuses the copy of a linked session (409 `copy_gone`, `copy_mismatch`). No `cwd` (or null) is a chat without a project folder: it runs in `<Cairn home>/workspace/chats/<id>` and its summary has `scratch: true`. `options` are choices among what the tool offers (see `tools[].options`) |
| `POST /api/workspace/sessions` (compare) | `{ preview?, tools: [2 to 4 ids], cwd, text, level: "plan", agents?: { <tool>: <agent> } }` | preview: `{ compare: true, runs: [{ tool, command, agent, warnings }] }`; else 201 `{ group, sessions }`; every tool is checked before any starts, and only Plan only is accepted |
| `GET /api/workspace/comparisons` | `{ comparisons: [{ id, at, kind, folder, level, copies, task, decision, runs }], past: [{ kind, a, b, neither, total, clear, says }] }`: the same task on several tools or models, newest first, and what the person kept so far |
| `POST /api/workspace/comparisons` | `{ preview?, runs: [2 to 4 of { tool, agent?, model?, options? }], cwd?, level, text }`. Levels `plan`, `ask`, `auto` or `edits` (Full trust is refused). With a level other than `plan`, a `cwd` in a git repository with a commit is needed: every run gets its own copy, all from one commit. Everything is checked before any copy is made |
| `GET /api/workspace/comparisons/<id>` | `{ comparison }`: `runs` (state, `ms` worked, `waitedMs`, `usage`, `answer`, `files`, `check`), `files` (one row per path with each version), `decision` (with its `landing`), `check`, `working`, `live` |
| `GET /api/workspace/comparisons/<id>/file?path=` | each version of one file as lines, secrets masked; only a path among the changes of its copies |
| `POST /api/workspace/comparisons/<id>/keep` | `{ picks: [{ run, paths? }], confirm? }`: brings a whole result or chosen files to the folder, all or nothing. 409 `copy_needs_look` names the files to look at first, `still_working`, `already_kept`, `copy_conflict`; 400 `file_twice`. Undo with the landings routes |
| `POST /api/workspace/comparisons/<id>/check` | `{ command, seen: true }`: runs the command on each copy, one after the other. Without `seen`, 400 `check_needs_yes`: it executes what the agents wrote. A command is never kept to be run again |
| `POST /api/workspace/comparisons/<id>/{decide,retry,stop,copies,forget}` | `decide` `{ none } \| { prefer: <run> } \| { kind }`; `retry` `{ run }`; `stop` ends its sessions and its check; `copies` `{ action: "remove", discard? }`, 409 `copy_has_work` while they hold work not brought back; `forget` takes it off the list |
| `GET /api/workspace/sessions/<id>` | | `{ summary, state }`: the session folded by `hub/ui/lib/workspace-events.mjs`. `toolTitle` is the name the tool gave the session, when it gave one (`title` stays Cairn's: the first message). `state.context` says what fills the conversation: `{ used, size, limit, percent, exact, model, parts: [{ id, tokens, items, more }], turns: [{ turn, used, costUsd }], calledAt, cacheTtl, summaries }`; a value the tool does not give is null (see `docs/workspace/CONTEXT.md`). In the list, `context` has the numbers without the names |
| `GET /api/workspace/sessions/<id>/events` | `after=<seq>&wait=<ms ≤ 25000>` | `{ events, lastSeq, reset, status, live }`; waits until an event arrives or `wait` ends (long poll) |
| `POST /api/workspace/sessions/<id>/prompt` | `{ text }` | queued when a turn is running (`queued: true`) |
| `POST /api/workspace/sessions/<id>/answer` | `{ request, option }` | answers a permission request with one of the tool's options. A `permission.request` event carries `title` (Cairn's words), `pagesOnly` (true when the whole call is a web page to open or a web search), `command` (the tool's whole command or input, never cut), `agentNote` (the agent's own description, shown as written by the agent), `detail`, `risk` (`{ level, reason, actions }`, by Cairn's fixed rules) and `why` (what made Cairn ask or answer) |
| `POST /api/workspace/sessions/<id>/settings` | `{ level?, confirm?, model?, option?: { id, value } }` | changes approvals (every tool; `level`: `ask`, `edits`, `plan`, `auto` or `full`. `full` needs `confirm: true`, else 400 `confirm_full_trust`, also when starting a session; it ends after an hour and `state.trustUntil` says when), the model, or one of the options the session's tool offers (`state.options`) while it runs; returns the summary. 400 `nothing_to_change` with none, 409 `unknown_option` (not offered in this session) or `option_fixed` (set when the session starts), 400 `invalid_option` (not one of its choices). The trail gets a `session.settings` or `session.options` event |
| `GET`, `POST /api/workspace/rules` | `{ rules: { all: { <action>: "alone"\|"ask"\|"never" }, agents: { <agent>: { … } } } }` | the person's rules for agents: `{ rules, minutes }` (`minutes`: how long Full trust lasts). Actions: `outside`, `edit`, `run`, `online`, `install`, `delete`, `send`; one left out is decided by Cairn. 400 `invalid_rules` for an unknown action, answer or agent name. Stricter rules reach running sessions at once, looser ones the next time a level is chosen |
| `GET /api/workspace/sessions/<id>/proof?turn=` | | what a finished turn claims, set against what the session shows (`cairn.proof/1`, the same as `cairn workspace proof --json`): `{ schema, session, tool, turn, finished, verdict, claims, checks, changed, allChecks, turns, limits }`. `turn`: the last finished turn when left out; 400 `invalid_turn` for one the session does not have. `verdict`: `proved`, `unverified`, `contradicted`, or `none` when the turn claims nothing. `claims`: `[{ kind: tests\|build\|lint\|types\|commit\|push\|done\|unchecked, label, quote, verdict, reason, checks: [id] }]` (`quote`: the agent's sentence; `reason`: plain words). `checks` (those the claims rest on) and `allChecks` (every check of the session up to that turn): `[{ id, callId, kind: test\|build\|lint\|types\|commit\|push, command, line, agent, turn, at, endedAt, partial, result: passed\|failed\|unknown, how: exit\|summary\|null, why, counts: { passed, failed }\|null, changedAfter: { count, files, command }\|null }]`. `turns`: `[{ turn, verdict }]` for every turn with a proof. Read only: nothing is run. Each session row of `GET /api/workspace` carries `proof`: `{ turn, verdict, text }` for its last finished turn, or `null` |
| `GET /api/workspace/machine` | | `{ memory: { total, free, cairn }, limit, sleepAfter, sessions }`: the open sessions, each with its summary, `bytes` (its tool and the programs it started; null when the system does not say), `programs` and `canSleep`. Measured on request only |
| `POST /api/workspace/sessions/<id>/sleep` | | closes the tool of a session that waits (`status: "asleep"`); the next `prompt` opens it again and answers `woken: true`. 409 `cannot_sleep` while it works, asks, runs in Full trust, or when its tool cannot reopen it |
| `POST /api/workspace/sessions/<id>/interrupt` | | ends the current turn |
| `POST /api/workspace/sessions/<id>/stop` | | stops the process tree; the history stays |
| `POST /api/workspace/sessions/<id>/continue` | `{ text? }` | reopens an ended session in its tool (Claude Code `--resume`, ACP `session/load`) |
| `POST /api/workspace/sessions/<id>/switch` | `{ tool, text, agent?, preview?, fresh?, option? }` | `preview: true` starts nothing and returns `{ brief, passed: { messages, left, cut, files, plan } }`, the exact text the tool would be told and what it holds. Else carries the conversation on in another tool: `{ session }`, a new session in the same folder with the same approvals, told what was said so far and `text`. `agent` left out: the Cairn coordinator when installed there. Both sessions get a `session.linked` event (`from` or `to`); the earlier one stops once the new tool answers. The same tool is accepted only with another agent or when its agent did not start (400 `same_tool`); 409 `working` while a turn runs. `fresh: true` starts again in the same tool (`tool` may be left out) with an empty context, the same agent, model, settings and spending cap; `option: { id, value }` changes one setting this session's tool offered (400 `invalid_option`). 400 `not_fresh` with another tool |
| `POST /api/workspace/sessions/<id>/switch` | `{ tool, text, agent?, preview? }` | `preview: true` starts nothing and returns `{ brief, passed: { messages, left, cut, files, plan } }`, the exact text the tool would be told and what it holds. Else carries the conversation on in another tool: `{ session }`, a new session in the same folder with the same approvals, told what was said so far and `text`. `agent` left out: the Cairn coordinator when installed there. Both sessions get a `session.linked` event (`from` or `to`); the earlier one stops once the new tool answers. The same tool is accepted only with another agent or when its agent did not start (400 `same_tool`); 409 `working` while a turn runs |
| `GET /api/workspace/sessions/<id>/copy` | | what the session's separate copy holds: `{ exists, known, busy, path, source, branch, changed, unrecovered, care, ignored, ignoredFiles, files: [{ change: added\|changed\|deleted, path, care?: steers\|link }], more, broughtAt }`. `unrecovered` counts files whose latest state is not in the person's folder; `care` counts those to look at before bringing back (they run commands or steer a tool in the folder, or are links; listed first); `ignored` counts files and folders git ignores, and git projects of their own, that exist only on the copy (never brought back); `known: false` (with `why`) means Cairn could not tell and treats the copy as holding work. 404 `no_copy` for a session without one |
| `GET /api/workspace/sessions/<id>/review` | `?path=` | without `path`: `{ tree, busy, files, more, path }`, the files waiting on the copy with `add`, `del`, `binary` and a `version`. With it: `{ tree, busy, file }`, that file's change as `lines` (`add`, `del`, `ctx`, `gap`), secrets masked (`masked`), `cut` lines left out, `more` on a line for the characters missing at its end (`long` counts those lines), `hidden` characters written as their code, `endings` when line endings are mixed, `program` when it is marked as one that can be run. 404 `not_on_copy` for any other path |
| `POST /api/workspace/sessions/<id>/copy` | `{ action: "bring", paths?, seen?, confirm? }` or `{ action: "remove", discard? }` | `bring` applies the copy's changes since the last time to the person's folder as uncommitted changes, all or nothing: 409 `copy_needs_look` while `care` is not 0 and `confirm` is not true (folder untouched), 409 `copy_conflict` when they no longer fit (folder untouched), 409 `copy_busy` while the agent is mid-turn. `paths` brings those files only (409 `not_on_copy`; 409 `copy_goes_together` names the files the choice would also change, when a file and a folder of the same name replace each other), the rest waits on the copy; `seen` (the `tree` of a review) refuses with 409 `copy_moved` when the copy is no longer in that state. `remove` deletes the copy and its branch and keeps the history: 409 `copy_has_work` while work was not brought back or ignored files exist only on the copy, unless `discard: true`; 500 `copy_remove_failed` when the folder could not be deleted (the copy stays listed); 409 `running` while a session runs on it |
| `POST /api/workspace/landings/<id>/undo` | `{}` | takes one landing (what one Bring back added; its id is `landing.id` in the answer of `bring` and in `GET .../copy`) out of the person's folder: exactly those changes, all or nothing. 200 `{ landing: { id, at, state: landed\|undone, count, files, source, canUndo, canPutBack } }`; the work then counts as `unrecovered` on its copy again. 409 `undo_conflict` when the same lines changed since (folder untouched), 409 `landing_not_last` when more was brought from the same copy after it, 409 `landing_state`, 409 `landing_lost` when the kept change is missing or was modified, 404 `unknown_landing`. `bring` answers `undoWhy` instead of `landing` when it could not be kept (over 64 MB) |
| `POST /api/workspace/landings/<id>/redo` | `{}` | puts an undone landing back, also when its copy was removed since: 409 `copy_conflict` when it no longer fits (folder untouched) |
| `GET /api/workspace/copies` | | `{ copies }`: every separate copy on this computer with the same fields, including those whose session history is gone |
| `POST /api/workspace/copies` | `{ tidy: true }` | removes the copies that hold nothing to lose and have no session left: `{ removed: [ids], kept: [...] }`. A copy with work that was not brought back is never removed here |
| `POST /api/workspace/sessions/<id>/forget` | `{ discard? }` | deletes a stopped session's history from this computer. Its separate copy goes with it when no other session uses it: 409 `copy_has_work`, with nothing deleted, while the copy holds work that was not brought back and `discard` is not true. A chat's own folder goes with it when empty; when the agent left files there they stay and the answer has `kept: <folder>` |
| `POST /api/workspace/projects` | `{ folder, name?, color? }` | 201 `{ project }`: lists a folder before any session works in it. Same folder rules as a session. `color` is one of `lichen`, `tarn`, `heather`, `ochre`, `slate`, `quartz` |
| `POST /api/workspace/projects/<id>/edit` | `{ name?, color? }` | `{ project }`; null takes the name or colour off again. Kept in `<Cairn home>/workspace/projects.json`; the folder is never written to |
| `POST /api/workspace/projects/<id>/remove` | | `{ id, removed }`: forgets the name and colour. `removed: false` when sessions worked there, so it stays listed under its folder's name |
| `GET /api/workspace/creations` | `project=<id\|none>&session=<id>&kind=<kind>&limit=<1 to 300>` | `{ creations, total, counts, outside }`, newest first. A creation: `{ id, kind, name, rel, project, isNew, at, sessions: [{ id, name, tool }], size, excerpt, missing, picture }`; `kind` is `document`, `page`, `table`, `picture`, `diagram`, `slides` or `code` (one per session: `files`, `fileCount`). From the edits a tool reported as done, plus the files in a chat's own folder. `isNew` only when the tool said it made the file; `outside` counts files left out because they are not in the folder of their session. No full path is returned |
| `GET /api/workspace/creations/<id>` | | `{ creation, content: { as: markdown\|table\|text\|picture\|none, text?, data?, cut?, masked?, why? } }`: at most 200,000 bytes of text with secret-like values masked, or a picture up to 5 MB. `why` is `missing`, `large` or `format` |
| `POST /api/workspace/creations/<id>/open` | `{ open: "file" \| "folder" }` | opens the file in its own app, or its folder. Only a listed creation can be opened, by id; code has no file to open. 409 `missing` when it is no longer in the folder of its session |

Agent and model names start with a letter or digit (`--x` is refused). A session is continued only when the tool's session id matches `^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$`. At level `edits`, ACP edits are accepted without asking only for absolute paths that really lead inside the session folder (links and junctions followed) and never for `.git/`, `.claude/`, `.kiro/`, `.vscode/`, `.github/workflows/`, `.husky/`, `.mcp.json`, `.env*`, `package.json` and similar tool config files (`core/security/edit-scope.mjs`); those are asked. Agent processes, git and every other child get an environment without the hub token.

Errors: 400 for a bad folder (relative, missing, the home folder or a folder that contains it, a drive root, Cairn's state), tool, level, agent, model or budget; 404 for an unknown session; 409 when the tool is not found, the session is not running or cannot continue; 429 past the open sessions allowed (`workspace.openLimit` in the hub settings: 4, 8, 12 or 16; 8 at first).

## Tests

`test/hub.test.mjs` pins this contract, and `test/hub-integration.test.mjs` pins what the UI reads from it (the `g1.pct` ratio shown as a percent, replay failures without `detail`). They check:

- the server binds only 127.0.0.1;
- the Host check;
- token, origin and body-size checks;
- that static path traversal is blocked;
- the security headers;
- the envelope of every GET and of errors;
- the overview shape and its response under one second;
- that red notes are hidden and counted;
- settings validation and the link refusal;
- proposal preview and accept;
- the job lifecycle and one job per kind;
- the `brain-index` job and its preview;
- search `updated` and `privacy`, the note `obsidianUri` and the greeting name;
- that pack and install previews change nothing;
- that no outbound network call is made (socket stub and source scan; `core/usage/github-quota.mjs` is the only module allowed a client API, pinned to `api.github.com`);
- pack add, update and remove from a local folder: preview writes nothing, apply pins the previewed hash, refusals keep their reason;
- the busy-port fallback;
- that the CLI starts and stops cleanly.

`test/hub-vault.test.mjs` pins `config-vault`: every refusal in words, the safe write that keeps other keys and leaves no temporary file, the preview that writes nothing, and the running hub reading the new brain without a restart. `test/hub-polish.test.mjs` pins the status chips, the one name per behaviour check (server and UI), the "(s)"-free copy and the glossary, the quality tile reason and the shared page anatomy.

`test/hub-quota.test.mjs` pins the quota block and the opt-in: with access off, no token is read and nothing is called. With access on, only `api.github.com` is dialled, including through the real HTTPS transport with sockets stubbed. It also checks the previews, revoke, the 409 refresh while off, the settings validation and merge, older settings files, and that no token appears in any answer or file. `test/usage-github-quota.test.mjs` covers the token, proxy, failure reasons and the 15-minute throttle.
