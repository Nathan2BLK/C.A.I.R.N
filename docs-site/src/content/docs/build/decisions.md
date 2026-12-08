---
title: Decisions
description: The design decisions you meet in the code and docs, what each one means in practice, and where it is applied.
---

The full decision log lives in the author's design vault. These are the decisions the repository refers to, with the page where each one is applied.

| Decision | In one line | Applied in |
|---|---|---|
| Zero runtime dependencies | Cairn runs on Node built-ins only; installing it is cloning it | `package.json`; this site's build tool is isolated in `docs-site/` |
| User-level and reversible | Install writes only in user folders, backs up first, rolls back exactly; work repositories get nothing | [Architecture](/docs/build/architecture/#flow-1-install) |
| Provider-neutral core | Packs are neutral; adapters translate per tool; core never writes tool formats | [Packs and adapters](/docs/build/packs-and-adapters/) |
| D14: budgets warn first | Word budgets warn, and block only with `--strict` | [Checks and budgets](/docs/reference/checks/#budgets) |
| D53: cost is alert-only | Missing the cost goal never blocks; only a quality regression fails `--strict` | [Replay and baseline](/docs/reference/replay/#baseline) |
| D54: a local hub | The hub is a local companion app on `127.0.0.1` with a versioned API | [The hub](/docs/build/hub/) |
| D57: label or skip unconfirmed usage | A usage surface without a confirmed source is labelled estimated or skipped | [Usage sources](/docs/reference/usage-sources/) |
| D63: compare is the promotion gate | A change to agents or prompts must not make a replay scenario regress | [Transcript replay](/docs/reference/replay/) |
| Every feature ships its guardrail | A test pins the contract; nothing is skipped silently | [Guardrails](/docs/build/guardrails/) |

## This site

| Decision | Why |
|---|---|
| Astro Starlight as a dev-only tool, `dist/` committed | Users never build and Cairn keeps zero runtime dependencies; contributors who change the site install it with its lockfile |
| Markdown in the repository stays the source of truth | `scripts/gen-docs.mjs` (Node only) generates reference pages from `docs/`, `cairn help` and `packs/`; `docs:check` fails when they are stale |
| Served by the hub at `/docs`, offline | One local place for the product and its manual; same security headers, per-page script and style hashes instead of `unsafe-inline` |
| Mermaid rendered at build time | No browser at build time and no network or extra script at view time; diagrams follow the theme |
| English first, French-ready | Starlight locales: a French tree can be added without moving pages |
