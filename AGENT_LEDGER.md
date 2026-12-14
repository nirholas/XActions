# XActions — agent ledger
Last run: 2026-12-14 · Status: in progress

## Project
XActions is an X/Twitter automation toolkit that needs no paid API: a Node 22.20+/24.5+ ESM
library and `xactions` CLI (`src/cli`), an MCP server with 170 tools (`src/mcp`), an Express API
(`api/`, Prisma + Redis), an MV3 extension, a static site at xactions.app (`dashboard/`, built by
the `scripts/build-*` generators), 50 agent skills, and 337 browser console scripts across
`browser/`, `scripts/`, `scripts/twitter/` and `src/automation/`. Install `npm ci`; test
`npm test` (Vitest); lint `npm run lint`; types `npm run typecheck`; docs/site checks
`npm run docs:check`; rebuild the docs site `npm run site:docs`. Rules for agents live in
AGENTS.md (source of truth) and CLAUDE.md; this ledger only records runs.

## Done
- Phase 0/7: browser-script counts in README, AGENTS.md, llms.txt, llms-full.txt and five docs
  said 95 or 112 (the site shows 337). Fixed, folder lines made numberless, and
  `scripts/audit-docs.mjs` now fails on a stale browser-script count (same ratchet as skills,
  routes and commands). `npm run site:docs` now also runs `build-index-pages.mjs`, so
  `dashboard/docs.html` stops lagging (it said 165 tools and 238 scripts).

## Verified

## Failed

## Skipped

## Awaiting owner

## Backlog

## Ideas for other repos
- A doc-count ratchet that reads counts from the generated catalog (not hand-kept numbers) and
  fails CI when prose drifts: `scripts/audit-docs.mjs` countChecks.
