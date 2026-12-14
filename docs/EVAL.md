# Retrieval evaluation

For behavior evaluation over recorded agent sessions (`cairn eval replay`, `cairn eval compare`, `cairn eval baseline`), see [REPLAY.md](REPLAY.md). For speed and answer size on 10 000 and 50 000 notes, see the [big-brain benchmark](BENCHMARK.md).

`cairn brain eval` measures the vault retrieval index with a JSON query set:

```json
[
  {
    "query": "how to restore a backup",
    "expect": ["Procedures/Restore From Backup.md", "note-restore"],
    "notes": "optional context for maintainers"
  }
]
```

The query set must match the vault it runs against (the repo's `evals/brain/queries.json` targets `test/fixtures/eval-vault`, so set `CAIRN_BRAIN` to that path; against your real vault it scores 0%). Run it from the vault or with `CAIRN_BRAIN` set:

```sh
cairn brain eval --set evals/brain/queries.json --k 5
cairn brain eval --set evals/brain/queries.json --k 5 --min 0.85 --json
```

The report includes recall at k, mean reciprocal rank (MRR), nDCG at k (binary relevance), a 95 % bootstrap interval for each of the three (`interval`, fixed seed, 2000 resamples over questions), latency p50/p95, and incomplete queries. Compare two runs by their intervals: when they overlap, the change is not shown to be real. Below 40 questions the report adds a note that the interval is wide; about 40 labelled questions are what IR studies need for a trustworthy 95 % interval (arXiv 2407.02464). `--min` makes the command exit 1 when recall is lower than the threshold.

To build a personal set, collect 20–50 real questions you ask of the vault and save them as `_brain/eval/queries.json` in the brain: `cairn brain eval` then uses that file when `--set` is not given. For each one, list the note paths or frontmatter IDs that a good result should contain. Include exact titles, paraphrases, acronyms and common aliases, light typos, and queries combining several terms. Review misses after meaningful retrieval or note metadata changes, but keep the set local when questions could expose private topics.

## Question kinds and the multilingual set

An entry may carry a `kind`. The report then adds `byKind` (recall and MRR per kind), so one weak family of questions cannot hide behind a good average:

```json
{ "query": "tax return", "expect": ["fr-impots"], "kind": "cross-language" }
```

An entry may also carry `also`, the other phrasings an agent would pass (`brain search --also`): `evals/brain/queries-multilingual-also.json` is the cross-language family with the question added in the other language (recall at 5: 100 %, against 42 % for the same questions alone).

`evals/brain/queries-multilingual.json` (50 questions) targets `test/fixtures/eval-vault-multilingual` (28 invented notes in French, English, Chinese and Japanese). Its kinds: `fr-same`, `en-same`, `fr-no-accents`, `fr-morphology`, `no-space` (Chinese and Japanese) and `cross-language` (a question in one language, the note in another). `--strategy scan|fts` runs the set on one retrieval path. Measured on this set, recall at 5:

| Kind | Lexical only | With `glossary.sample.json` as `_brain/glossary.json` |
|---|---|---|
| Same language, accent-free, morphology, no-space | 100% | 100% |
| Cross-language | 42% (scan), 25% (FTS candidates) | 92% |

`test/brain-ladder.test.mjs` pins these floors, including the cross-language gap: it is the number an optional semantic index provider has to beat before it is worth its cost.
