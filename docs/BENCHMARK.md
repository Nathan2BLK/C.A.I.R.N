# Big-brain benchmark

How Cairn's brain behaves with 10 000 and 50 000 notes: index build, incremental index, `brain ask` latency, routing and the size of the answer in tokens. The numbers below are one dated run on one machine; run it on yours to compare.

```sh
node scripts/brain-bench.mjs                    # 10 000 notes, 40 questions
node scripts/brain-bench.mjs --notes 50000 --json
```

Options: `--notes N` (default 10 000), `--queries N` (default 40), `--seed N` (default 7), `--json` (every number, machine-readable), `--keep` (keep the generated brain and print its folder).

## What it does

1. **Generates a synthetic brain** from a fixed seed in a temporary folder: notes of six types (concept, reference, decision, gotcha, procedure, system) of about 1.9 KB each, in English (55 %), French with accents (30 %), Chinese (10 %) and Japanese (5 %, both written without spaces), 5 % of them superseded. The same seed always writes the same files. Four small pod brains (300 notes each, with cards) are registered for routing. `CAIRN_HOME` points into the temporary folder, so nothing of yours is read or written.
2. **Index build**: `buildBrainIndex`, what `cairn brain index` runs (every note re-read and re-hashed).
3. **Incremental index**: 1 % of the notes are edited, then re-indexed through the write path (`indexWrittenNotes`, what `brain new`/`set`/`append` run after a write).
4. **`brain ask`**: one context pack per question (freshness check, search, pack), p50 / p95 / max. Each question is written from one note's words; *source note in the pack* is how often that note is among the answer's notes (a sanity check, not a quality score: see [retrieval evaluation](EVAL.md)).
   - from a watching process (the MCP server or the hub watch the brain, so a search refreshes only changed paths);
   - with `--also` (a second phrasing);
   - on another registered brain with `--brain ID`: read directly, never indexed by Cairn.
5. **Route**: choosing brains from their cards (`routeQuestion`), and a routed ask (`--route`).
6. **Pack tokens**: the pack's own estimate (about four characters per token, one per character for Chinese and Japanese) against the brain's budget (2 000 by default).

## Results

Run on 2026-12-14: Intel Xeon @ 2.30 GHz, 4 cores, 16 GB, Linux x64, Node v22.23.5, SQLite (node:sqlite, FTS5 with trigram). Seed 7, 40 questions.

| | 10 000 notes (18.4 MB) | 50 000 notes (92.6 MB) |
|---|---|---|
| Index build | 1.1 s | 6.2 s |
| Index on disk | 66.7 MB | 330.5 MB |
| Incremental index, 1 % of notes edited | 79 ms (100 notes) | 530 ms (500 notes) |
| `brain ask` p50 / p95 / max | 122 / 210 / 258 ms | 530 / 793 / 1 363 ms |
| `brain ask` from a watching process, p50 / p95 | 111 / 144 ms | 556 / 677 ms |
| `brain ask --also`, p50 / p95 | 124 / 180 ms | 697 / 758 ms |
| `brain ask --brain ID` on another brain of that size (read directly), p50 / p95 | 1.4 / 1.7 s | 6.6 / 8.8 s |
| Route, p50 / p95 | 0.5 / 0.8 ms | 0.5 / 0.8 ms |
| Routed ask (`--route`), p50 / p95 | 40 / 131 ms | 588 / 1 454 ms |
| Search strategy | FTS5 candidates (40 of 40) | FTS5 candidates (40 of 40) |
| Source note in the pack | 95 % | 88 % |
| Pack tokens p50 / p95 / max (budget 2 000) | 1 330 / 1 885 / 1 889 | 1 385 / 1 886 / 1 890 |
| Packs over budget | 0 | 0 |

The whole run takes about 20 s at 10 000 notes and under 2 minutes at 50 000 here.

## What the numbers say

- **The token budget holds at any size**: the answer is bounded by the budget, not by the brain (largest pack 1 890 of 2 000 at 50 000 notes).
- **Routing costs nothing measurable**: it reads cards, never notes.
- **`brain ask` grows about linearly with the number of notes** (122 ms at 10 000, 530 ms at 50 000), even from a watching process. A CPU profile at 20 000 notes puts most of the time in the index refresh that runs before every search: the size-and-time check of every note file (CLI), and loading the whole `file_state` and `note_index` tables into memory even when only a few paths changed (watching process, write path). The search itself (FTS5 candidates, then scoring) is a smaller share.
- **Another brain asked with `--brain` is read note by note on every question** (no index is written into a brain Cairn does not own): fine for a few hundred notes, seconds for tens of thousands.
- **The index is about 3.6 times the size of the notes**, most of it the trigram table that finds words in text written without spaces.
- At 2 000 notes, every note is scored (below `SCAN_MAX_NOTES`), which here takes about 240 ms per ask, more than the FTS5 path at 10 000 notes.

These are reported, not changed, by the benchmark: the retrieval code is unchanged.

## Kept in CI

`test/brain-bench.test.mjs` runs the same benchmark on a 2 000-note brain (15 questions, 2 pods) in every `npm test` and fails when:

| Measure | Budget |
|---|---|
| Index build | under 30 s |
| Incremental index (20 notes) | under 10 s |
| `brain ask` p95, CLI and watching process | under 5 s |
| Route p95 | under 500 ms |
| Source note in the pack | at least 70 % of questions |
| Largest pack | within the brain's token budget, no pack over it |
| Indexed notes | every generated note, none skipped |

The time budgets are about ten times what a shared CI runner takes, so only a real regression trips them (an index that rescans everything per note, a search that reads every note). It also checks that the same seed writes the same brain.
