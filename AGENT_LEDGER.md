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
  `dashboard/docs.html` stops lagging (it said 165 tools and 238 scripts). 90eadaf
- Phase 1/2 security: `ci.yml` and `xspace-agents.yml` ran with the default token scope; now
  `contents: read`. `softprops/action-gh-release` pinned to a commit. Regression test
  `tests/ci/github-workflows.test.js` (fails on the old ci.yml). b206865
- Phase 1/2 correctness, browser writers (independent review, then my follow-ups):
  inactiveUnfollow and pileOnShield could act on the previous profile's button while X swapped
  pages (now matched by `<userId>-unfollow`); caps skipped unconfirmed clicks; unknown follow
  state was treated as "not followed" in leaveConversations, hideRepliesBulk, pileOnShield;
  dmRequestsCleaner whitelist bypass for senders without a handle, and it now refuses when more
  than one "Delete" button is on the page; listFromSearch/listCleaner re-toggled handled
  accounts on a second Apply and now refuse two lists with the same name; bulkWhoCanReply's
  done-set blocked a later different setting; inactiveUnfollow keeps profile-protected rows in
  the report and never caches them as inactive.
- Phase 1/2 correctness, watchers (independent review, then my follow-ups): ~1 in 850 pump.fun
  mints (all-letter body) never detected; removed fetch taps kept cloning every response; Stop
  during frame load left fetch patched for good; accountWatch false deletion candidates from a
  pinned post and false urgent account_unavailable; kolConvergenceWatch growth alert. Added:
  look-alike host guard ("notpump.fun"), `maybePair` on addresses seen only in a DexScreener or
  Photon link (usually a pool, not the token), carried through the relay; docs/watchers.md said
  `ca` only rides on ca_detected, but fake-address events carry it too (a bot following the old
  text would buy a flagged fake).
- Phase 3 tests: src/ask/actions.js typecheck regression from the previous session fixed with a
  CatalogAction typedef (baseline shrank 3748 → 3738). userscripts "never runs on load" split
  into one case per userscript (229 in one case outgrew the 60 s timeout); jobQueue import probe
  gets 50 s and a readable failure instead of "Unexpected end of JSON".

## Verified
- `npm run lint`: exit 0 (whole repo). `npm run typecheck`: no file worse, 10 errors fewer.
- `npm run docs:check`: all checks pass, site check 841 pages.
- Full `vitest run` baseline before fixes: 3 failures, all time limits on a box at load 93
  (userscripts 60 s case, two jobQueue child probes at 20 s); fixed as above.
- Address detector extracted from caWatch and run on 8 cases (pump link, look-alike host, pair
  links alone and with text, EVM explorer, unknown site): all as intended.

## Failed

## Skipped

## Awaiting owner

## Backlog

## Ideas for other repos
- A doc-count ratchet that reads counts from the generated catalog (not hand-kept numbers) and
  fails CI when prose drifts: `scripts/audit-docs.mjs` countChecks.
