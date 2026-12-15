# Hub performance: stress test and budgets

The hub answers every screen of the desktop app. When its server thread is busy, nothing answers: the
window stays empty or shows its loading bars. This page lists what can make it lag, how the stress test
measures it, and the budgets every release keeps.

## Run it

```sh
node scripts/hub-stress.mjs                 # default load: 30 brains x 400 notes, 2 000 own notes, 60 extra agents, 100 000 usage rows
node scripts/hub-stress.mjs --preset ci     # small load with budgets: exit 1 when one is broken (npm run stress)
node scripts/hub-stress.mjs --preset huge   # 80 brains x 1 500 notes, 8 000 own notes, 150 agents, 400 000 usage rows
node scripts/hub-stress.mjs --ui            # also open every screen in Chromium (Playwright)
node scripts/hub-stress.mjs --brains 40 --notes 1000 --ledger 0 --json report.json
```

Everything happens in a temporary folder (its own `CAIRN_HOME`, vault and brains, some with git and
uncommitted work, an unreachable one and a URL-backed one). Nothing of yours is read.

For each `GET` the screens use it reports:

| Column | Meaning |
|---|---|
| first | time to answer when every screen asks at once, as the app does when it opens |
| warm / worst | fastest and slowest of the next answers |
| stall | longest time the server's thread could not run anything during that request |
| health | slowest answer of `/api/health`, pinged every 20 ms meanwhile: what any other window waited |

With `--ui`: time until a screen has no loading bar left, the browser's longest task, its total busy
time and the number of elements.

## Budgets (`--preset ci`)

| Budget | Limit |
|---|---|
| a warm answer | 400 ms |
| a first answer | 4 000 ms |
| a stall of the server | 600 ms |
| `/api/health` while it works | 250 ms |

Generous on purpose: they catch a regression of an order of magnitude on a CI runner, not noise. CI runs
the ci preset on Ubuntu as a gate and on Windows as a report (job summary). `scripts/release.mjs` runs it
before every release.

## What made the hub lag, and the rule that keeps it away

| Cause | Rule |
|---|---|
| Doctor, `cairn check` and the install view ran on the server's thread (the worker switch compared the adapters with a fixed list that stopped matching when the Claude Code adapter shipped) | Seconds of work go to a worker (`offThread`); the switch compares with the shipped list (`usesShippedAdapters`) |
| The brains list ran about ten git commands per brain, one after the other, blocking | Four git commands per brain (`git status --branch` gives branch, upstream, ahead and behind), run as child processes awaited a few brains at a time (`brainsViewAsync`), kept 5 s |
| The search box read every note of every read-only brain at each keystroke | A read-only brain gets a search index in `~/.cairn/cache/brain-index/` (never in the brain; not for foreign, encrypted or privacy-red brains), checked for changes at most every 30 s; the search across brains uses FTS5 candidates and gives the server a turn between brains |
| Each screen parsed the date of every usage row again, and the brief read the whole ledger file again | A row's time is parsed once (`rowTime`); the brief uses the hub's cached ledger |
| A brain push, pull or fetch (network git) froze the hub | It runs in a worker; a failure is never retried inline |
| The Brains screen drew every brain three times | The picture draws at most 12 cairns; rows out of view are not laid out (`content-visibility`) |

When you add a screen or an endpoint: put it in `ENDPOINTS` (and `UI_SCREENS` for a screen) in
`scripts/hub-stress.mjs`, keep synchronous work on a request under the budgets, and move anything that
reads many files or starts processes to a worker or to awaited child processes.

## Known limits

- The first search across many read-only brains builds their indexes (seconds with tens of thousands of
  notes); later searches use them, also after a restart.
- A brain Cairn only reads shows a change made elsewhere within 30 s in the search across brains.
- The usage ledger is parsed on the server's thread when its file changes (after a collect): about one
  second per 400 000 rows.
