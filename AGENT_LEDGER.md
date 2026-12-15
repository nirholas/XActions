# XActions — agent ledger
Last run: 2026-12-15 (backlog closed) · Status: done for now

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
  gets 50 s and a readable failure instead of "Unexpected end of JSON". 34a0efa, 341972a, dc3a030
- Same all-letter pump.fun filter fixed in contractAddressScanner, calloutLedger,
  predictionTracker, shillWaveDetector and feedFilter. 9cdc628
- A2A: agent card also served at `/.well-known/agent-card.json` (A2A 0.3 path); remote cards
  fetched from either path; docs and the a2a-multi-agent skill updated; test added. ad7cc27
- Phase 6 run-it: `xactions tweets` returned reposts cut at 140 characters ("…and…"); the
  repost now carries the original's whole text. Regression test built from a real UserTweets
  response captured 2026-12-14; fails on the old parser. CHANGELOG Unreleased/Fixed updated.
  9923a57

- Backlog pass (owner asked to complete everything):
  - bulkWhoCanReply, leaveConversations, hideRepliesBulk report success only when X confirms:
    their taps record POST GraphQL answers (X reads with GET, writes with POST), and a click is
    `changed`/`left`/`hidden` only if a write answer without errors follows; otherwise
    `unconfirmed` (counts toward the cap) or `refused by X (<op>: <message>)`.
  - relay.html: the first ntfy POST carries a `Priority` header, so it is preflighted and a
    CORS-refusing server cannot receive it twice.
  - All 19 watchers save only the newest 1,000 events to localStorage (was 5,000, about 6 MB,
    more than the quota x.com itself shares); a full quota shrinks the saved copy, never the
    log in memory.
  - Opt-in auto-start for the feed-control userscripts (`scripts/lib/userscript-runtime.js`
    canAutoStart): a menu toggle per tool, off by default, never offered to a writer, and an
    auto-start never answers a confirmation (wrong page means it stays off). Documented in
    docs/browser-scripts.md; tests in tests/scripts/userscripts.test.js.

- GPC (owner rule 2026-12-15, every nirholas site honors Global Privacy Control): xactions.app
  loads no third-party trackers (checked in code and in the live HTML of /, /scripts, /ask; the
  sweep's earlier commit 2e4258b covered the Xeepy MkDocs site). Added
  `public/.well-known/gpc.json`, a "Global Privacy Control" section in the privacy policy, and the
  "Opt-out preference signal honored" line on that page when the browser sends the signal. The
  policy's hosting list now names Cloudflare, which serves xactions.app.

## Verified
- `npm run lint`: exit 0 (whole repo). `npm run typecheck`: no file worse, 10 errors fewer.
- `npm run docs:check`: all checks pass, site check 841 pages.
- Full `vitest run` baseline before fixes: 3 failures, all time limits on a box at load 93
  (userscripts 60 s case, two jobQueue child probes at 20 s); fixed as above.
- Address detector extracted from caWatch and run on 8 cases (pump link, look-alike host, pair
  links alone and with text, EVM explorer, unknown site): all as intended; now a permanent
  test (tests/scripts/contract-address-detection.test.js, 23 cases, also checks the 15 copies
  are identical).
- `npm audit` (prod and dev): 0 vulnerabilities.
- CLI as a new user, no login: `--version`, `--help`, `doctor` (guest reads of @NASA live),
  `profile nasa --json`, `tweets nasa --json`, `ask "<x.com search link>"`: all work.
- Suites after fixes: tests/client, http-scraper, scrapers, cli, mcp: 1473 passed, 8 skipped
  (live tests, opt-in). tests/a2a: 129 passed. tests/scripts + ask + ci + docs: all passed.
- Final full `vitest run` (aa39ac2): 3748 passed, 42 skipped, 5 failed. All 5 are the box, not
  the code: four took ~400 s each under load average ~70 and pass alone (accountVault, api/authz,
  api/contract, one userscript case); webhookTrigger hit ENOSPC because /home is 100% full and
  passes 14/14 with HOME on /tmp.

## Failed
- Nothing failed outright. Test timing on this shared Cloud Shell box is unreliable: other
  sessions push the load average to 50–90, and single cases that take 0.4 s alone took
  150–300 s in a full run. Timeouts raised where a case genuinely grew; the rest is the box.

## Skipped
- EVM checksum (EIP-55) validation of mixed-case addresses: needs keccak-256 copied into each of
  the 15 self-contained detectors for a rare typo case; a bot should checksum before trading.
- Live use of the 99 new browser scripts on x.com: needs a logged-in browser; reviewed and fixed by
  reading instead (two independent reviews), see Done.
- Screenshots / visual checks: no Chrome on this box.
- Plugin/registry files: already present (`.claude-plugin/marketplace.json`, `plugins/xactions`,
  `server.json`, `smithery.yaml`, `glama.json`); plugin version 4.0.1 is deliberately independent
  of the package (scripts/sync-registry.mjs).
- README rewrite / translations / launch kit: README is long, current and audited by
  `docs:check`; a rewrite without the owner's direction would be churn.
- Userscript auto-start for the feed-control scripts: the userscript build deliberately never
  runs on load (tested); changing that is a product decision (Backlog).

## Awaiting owner
- **The site has not deployed since about 2026-12-10.** No GitHub Actions run other than
  Dependabot has happened (Actions appear billing-locked), so `deploy-cloudflare.yml` never
  fires: live xactions.app lacks `/relay`, `/.well-known/security.txt`, the 99 new script
  pages and every docs change since. Fix Actions billing, or deploy by hand with Cloudflare
  credentials, the same steps the workflow runs:
  `npm ci && npm run ask:index && bash deploy/cloudflare/build.sh && CLOUDFLARE_API_TOKEN=…
  CLOUDFLARE_ACCOUNT_ID=… npx wrangler pages deploy pages-out --project-name=xactions --branch=main`.
- The deploy could not be run from the agent session: looking up Cloudflare credentials is
  blocked by the session's permission rules. It needs the owner's token and account id.
- Try the new scripts on live x.com (selectors, menu labels and response shapes are unconfirmed):
  first caWatch + Connect relay + a test alert, then searchDateSlicer, then one writer in dry run.

## Backlog
1. (high/low) After the first live run, fix selectors and response shapes the scripts got wrong;
   the watcher parsers for edit history, poll cards, Explore trends, AudioSpace and Community
   Notes are written from memory.
2. (low/low) The write confirmation accepts any POST GraphQL answer after the click; a background
   write X happens to send in the same 6 s would count. Name the operations once seen live.
3. Done 2026-12-15: auto-start in the combined "all tools" userscript (an Auto-start button
   per feed-control tool in the picker; same rules).
4. Won't fix: the watchers read X's `Retry` button as a rate limit even after a generic error.
   X often shows that same generic error screen while rate limiting, so backing off is the
   safe reading for the account; the cost is an occasional extra wait.

## Ideas for other repos
- A doc-count ratchet that reads counts from the generated catalog (not hand-kept numbers) and
  fails CI when prose drifts: `scripts/audit-docs.mjs` countChecks.
- tests/ci/github-workflows.test.js: fails when a workflow leaves a job's token unscoped or uses
  a third-party action by tag. Drop-in for any repo with js-yaml.
- For self-contained copies of shared code (no modules allowed): a test that loads the code from
  one file as written and asserts every other copy is byte-identical.
