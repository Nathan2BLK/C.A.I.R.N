# Retrieval evaluation

For behavior evaluation over recorded agent sessions (`cairn eval replay`, `cairn eval compare`, `cairn eval baseline`), see [REPLAY.md](REPLAY.md).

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

The report includes recall at k, mean reciprocal rank (MRR), latency p50/p95, and incomplete queries. `--min` makes the command exit 1 when recall is lower than the threshold.

To build a personal set, collect 20–50 real questions you ask of the vault. For each one, list the note paths or frontmatter IDs that a good result should contain. Include exact titles, paraphrases, acronyms and common aliases, light typos, and queries combining several terms. Review misses after meaningful retrieval or note metadata changes, but keep the set local when questions could expose private topics.
