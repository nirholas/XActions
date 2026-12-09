# XActions for agents

X/Twitter automation with no X API key: a 61-command CLI, a Node library, 165
MCP tools, 50 agent skills, 208 browser console scripts, and a web dashboard.
Apache-2.0, by nichxbt.

It also carries an optional keyed lane: the official X API v2 with the user's
own developer credentials, every published operation by id (`xactions xapi`,
`xactions/xapi`, the `xapi` MCP group). Nothing below needs it. See
[`docs/x-api/README.md`](docs/x-api/README.md).

This file is for the agent, not the human. It answers one question first,
because getting it wrong costs the whole session: **do you shell out to the
CLI, or do you load the MCP server?**

---

## Two lanes into the same engine

XActions ships both lanes from one install, and they call the same code. The
difference is what each costs you before you have read a single tweet.

| | CLI lane | MCP lane |
|---|---|---|
| How you call it | one Bash call, `xactions <cmd> --compact` | a tool call, after the client connects the server |
| What loads into context up front | nothing | the whole tool list |
| What comes back | the rows you asked for, one per line | a JSON result object |
| Writes | reads, plus `engage` and `bulk` | every write tool, with an approval gate |
| Usable without client configuration | yes, it is just a process | no, the client must be configured first |

The tool list is not small. The server advertises 165 tools, and the
`tools/list` payload it serves is about 75 KB of JSON before you have done any
work at all. Measure it yourself:

```bash
node -e "import('./src/mcp/server.js').then(m => console.log(JSON.stringify(m.TOOLS).length, 'bytes,', m.TOOLS.length, 'tools'))"
```

That cost is worth paying when you are going to make many calls in a session,
keep state between them, or write. It is not worth paying to answer "how many
followers does this account have."

### The rule

**Reading a handful of things? Shell out. Working a long session, or writing?
Load the server.**

Concretely, prefer the CLI when:

- You need one or two facts and then you are done.
- You are inside a larger task where X is a detail, not the subject.
- You want to pipe, filter, or count the result with `jq`, `grep`, `sort`,
  `wc`, or feed it to another command in the same Bash call.
- The client has no MCP configuration and you are not going to add one.

Prefer the MCP server when:

- You are posting, replying, following, muting, or deleting, and you want the
  draft-approval gate to hold each write for a human.
- The session will make many calls and the per-call schema cost amortises.
- You want the structured error objects and the session state the server keeps
  across calls.

Nothing stops you from using both. `xactions mcp-config` writes the client
config, and the CLI keeps working next to it.

---

## The CLI lane

### The output contract

Two flags, and they are global, so every read command takes them:

- `--compact` prints one record per line as tab-separated `key=value` pairs,
  essential fields only, no colours and no spinners.
- `--fields <list>` narrows that to exactly the columns you name, in the order
  you name them.

`--json` is per command and prints the full structured object.

**`--compact` wins when both are passed.** They are alternatives, not a pair:
pick `--compact` when you are going to read the answer yourself, and `--json`
when you are going to pipe it into `jq`.

Field names are shared across commands, so `--fields likes` means the same
thing everywhere. The defaults per record kind:

| Record kind | Default columns |
|---|---|
| tweet | `id username date likes retweets replies views text` |
| profile | `id username name followers following tweets verified bio` |
| user | `id username name followers verified bio` |
| media | `type url tweetUrl` |
| report | `username followers following postsPerDay engagementRate medianEngagement mediaShare bestHourUTC bestWeekday` |

Anything else the record carried can still be named in `--fields`.

### Recipes

Read a profile:

```bash
xactions profile NASA --compact
xactions profile NASA --fields username,followers,verified --compact
```

Read someone's posts:

```bash
xactions tweets NASA --limit 50 --compact
xactions tweets NASA --limit 200 --fields id,date,likes,text --compact
xactions tweets NASA --limit 50 --json | jq '[.[] | select(.likes > 1000)] | length'
```

Search:

```bash
xactions search "agent skills" --limit 40 --compact
xactions search "mcp server" --filter top --limit 25 --fields username,likes,text --compact
```

`--filter` takes `latest` (the default), `top`, `people`, `photos`, `videos`.

Followers, and who does not follow back:

```bash
xactions followers nichxbt --limit 500 --compact
xactions following nichxbt --limit 500 --fields username,followers --compact
xactions non-followers nichxbt --limit 500 --compact
```

Account report, and comparisons:

```bash
xactions analyze NASA --compact
xactions analyze NASA SpaceX --fields username,followers,engagementRate,bestHourUTC --compact
```

`analyze` takes several usernames and samples `--limit` posts from each
(default 50, clamped to the 5 to 200 range).

Research accounts before posting about them (recent posts, the figures they
publish with source links, their stats, who they tag, and who else the list
keeps mentioning):

```bash
xactions brief base CoinbaseDev --topic x402
xactions brief --file accounts.txt --topic "x402,agent payments" -o brief.md
xactions brief --file accounts.txt --json | jq -r '.alsoTag[].username'
```

Timelines are cached for six hours under `XACTIONS_HOME`, so re-running a list
only fetches new or stale accounts. Logged out, X may return an account's
popular posts instead of its latest; the brief flags it. See
[`docs/brief.md`](docs/brief.md).

The rest of the read surface, same flags:

```bash
xactions hashtag ai --limit 50 --compact
xactions thread https://x.com/NASA/status/1234567890 --compact
xactions article https://x.com/nichxbt/status/1234567890 --json | jq -r .text
xactions media NASA --limit 30 --compact
```

### One Bash call, whole answer

The point of the lane is that the shell does the second half of the work, so
nothing intermediate has to pass through the context window:

```bash
# Top five posts by likes, text only
xactions tweets NASA --limit 200 --json | jq -r 'sort_by(-.likes) | .[:5] | .[] | "\(.likes)\t\(.text)"'

# How many of the accounts I follow do not follow back
xactions non-followers nichxbt --limit 1000 --compact | wc -l

# Accounts above 100k followers, from a follower list
xactions followers nichxbt --limit 1000 --json | jq -r '.[] | select(.followers > 100000) | .username'
```

### What needs a login

Public reads work with no account: `profile`, `tweets`, `thread`, `media`,
`analyze`, `hashtag`. Search, `article`, `followers`, `following`,
`non-followers`, likes, bookmarks and DMs need a session.

```bash
xactions doctor    # what works right now, and what each failure needs
xactions doctor --json     # the same checks as JSON with stable ids; exits 1 on any failure
xactions doctor --offline --json   # the same as data, without calling x.com
xactions connect   # log in through a real browser and save the session
xactions login     # or paste an auth_token cookie
```

If the machine already has a logged-in browser, do not make the user copy a
cookie out of DevTools:

```bash
xactions login --from-browser chrome        # or chromium, brave, edge, arc, firefox
xactions login --cookies-file cookies.txt   # Netscape cookies.txt
xactions login --cookies-file cookies.json  # Cookie-Editor / EditThisCookie export
xactions login --cookies-file state.json    # Playwright / Puppeteer storageState
```

`--cookies-file` also takes a raw `auth_token=...; ct0=...` string in a file.
Prefer a full cookie jar over a bare `auth_token`: it carries `ct0`, which
every write needs.

### Long jobs, and the accounts that survive them

One X session is worth roughly 50 GraphQL calls per operation per 15 minutes,
so a follower scrape of any real size needs more than one:

- **Account pool.** Sessions live in a SQLite database with their cookies,
  optional proxy, lock state and a per-operation rate-limit window read from
  X's own `x-rate-limit-*` response headers. The pooled client looks like a
  single client and rotates on its own: a 429 or a spent window moves the call
  to the next account, a 401 or 403 locks the account.
  `src/scrapers/twitter/http/accountPool.js`.
- **Resumable scrapes.** A checkpoint JSON file is written after every page. A
  `--limit 50000` scrape that dies at page 400 restarts from the saved cursor
  with the collected count already subtracted, so re-running the same command
  finishes the job. `src/scrapers/twitter/http/checkpoint.js`.

Neither needs configuring for a small read. Reach for them when a job is large
enough that a rate-limit wall is a matter of when, not if.

`xactions doctor` is the first command to run when something returns nothing:
it reports the guest tier, the saved session, the query-ID cache and the
installed skills, with the fix next to each failure. When the user needs to
file a bug, `xactions doctor --report` prints a redacted Markdown block for
the issue and `xactions doctor --issue` adds a prefilled new-issue link;
neither sends anything.

---

## The MCP lane

```bash
xactions mcp-config                     # print the config for Claude Desktop
xactions mcp-config --client cursor     # or cursor, windsurf, vscode
xactions mcp-config --write             # write it into Claude Desktop's config file
xactions mcp-config --preset research   # start the server for one job (see Presets)
node src/mcp/server.js                  # run it directly over stdio
node src/mcp/server.js --http --port 3000   # Streamable HTTP on /mcp instead
```

stdio is the default and is what a local client wants. `--http` (or
`MCP_TRANSPORT=http`) serves the Streamable HTTP transport on `/mcp` for a
remote or hosted client; set `XACTIONS_MCP_TOKEN` and send
`Authorization: Bearer <token>` to require auth on it.

### Start for a job: presets

The quickest way not to load everything is a preset, a named selection of
groups for one job:

```bash
node src/mcp/server.js --preset research     # or XACTIONS_MCP_PRESET=research
node src/mcp/server.js --list-presets        # every preset with its size
claude mcp add xactions -- npx -y xactions-mcp --preset research
```

<!-- mcp-presets:start (generated by scripts/sync-mcp-presets.mjs) -->
| Preset | For | Selects | Tools listed | Schema | Approval default |
|---|---|---|---|---|---|
| `research` | Reading accounts, posts, threads and search results, and analysing them. Nothing is posted. | `read`, `analytics` | 56 | 26 KB (33%) | off |
| `monitor` | Watching accounts, keywords and followers over time, with alerts and reports. | `read`, `monitoring`, `analytics` | 70 | 32 KB (41%) | on |
| `community-manager` | Running an account day to day: replies, posts, DMs and lists, every write held for approval. | `read`, `write`, `dm`, `lists`, `drafts`, `x_detect_unfollowers`, `x_analyze_sentiment` | 58 | 25 KB (32%) | on |
| `growth` | Growing an account: posting, engagement automation and personas, with timing data. | `read`, `write`, `automation`, `persona`, `drafts`, `x_best_time_to_post`, `x_growth_rate` | 69 | 35 KB (45%) | on |
| `data` | Exporting, converting and analysing account data and follower graphs. | `read`, `data`, `graph` | 49 | 21 KB (26%) | on |
| `read-only` | Every tool without a side effect on the account, across all groups. | everything minus `writes` | 129 | 57 KB (72%) | off |
| `full` | Every tool. The largest context cost; writes are held for approval by default. | everything | 164 | 78 KB (99%) | on |
<!-- mcp-presets:end -->

Composition, in order: the preset resolves to its tools; `--tools` /
`XACTIONS_MCP_TOOLS` adds to it (even a tool the preset left out);
`--exclude` / `XACTIONS_MCP_EXCLUDE` removes from the result and always wins;
the draft tools stay. A preset that includes any write tool turns
`XACTIONS_MCP_REQUIRE_APPROVAL` on unless it was set explicitly
(`--no-require-approval`, or the variable set to `0`). No preset and no filter
serves the full list with approval off, exactly as before. The definitions are
data in `src/mcp/presets.js`.

### Do not load all 165 tools

The tool list is filterable by group, and a filtered tool is neither advertised
nor callable, so the schema cost drops with it. Groups: `read`, `write`, `dm`,
`lists`, `spaces`, `analytics`, `ai`, `grok`, `automation`, `monitoring`,
`workflows`, `persona`, `orgs`, `graph`, `data`, `x402`, `drafts`, `auth`,
`xapi`.

```bash
XACTIONS_MCP_TOOLS=read,analytics node src/mcp/server.js
XACTIONS_MCP_EXCLUDE=writes node src/mcp/server.js
node src/mcp/server.js --tools read,analytics
node src/mcp/server.js --exclude writes
```

`write` is a group, not every write: automation, DMs, lists, scheduling and
personas write too. To take away every tool with a side effect, exclude
`writes` (plural), which selects all of them across groups.

If a session is only ever going to read, `XACTIONS_MCP_TOOLS=read` is the
closest the MCP lane gets to the CLI lane's context cost.

### Prompts and resources

Every skill in `skills/` is also an MCP prompt, so any MCP client gets the
skills, not only clients that install skill directories. In Claude Code each
one is a slash command such as `/mcp__xactions__competitor-intelligence`.
Name and description come from the `SKILL.md` frontmatter. A skill that takes a
target takes the optional `account` or `topic` argument. A prompt is listed
only when every MCP tool its skill names is loaded under the current filter.

Resources: every skill file (`xactions://skills/<id>/SKILL.md` and its
`references/`), the skills index, the browser script manifest when
`browser/index.json` exists, and the session status: `xactions://status` is
`xactions doctor --offline --json` plus the running server's preset, tool
count and approval mode, and `xactions://status/live` adds the checks that
call x.com. Cookie values are never in it. `src/mcp/catalog.js`.

### Hold writes for a human

```bash
XACTIONS_MCP_REQUIRE_APPROVAL=1 node src/mcp/server.js
```

Every tool that posts, deletes, follows, mutes or sends is then saved as a
draft instead of running. Release or bin them with the `x_list_drafts`,
`x_approve_draft` and `x_discard_draft` tools, or from the shell:

```bash
xactions drafts list
xactions drafts show <id>
xactions drafts approve <id>
xactions drafts discard <id>
```

### Daily action caps

Separate from approval, and always on. Every write tool call is charged
against a rolling 24 hour per-account budget for its action class, and a call
that would go over is refused before anything reaches X. The ledger is a JSON
file under `XACTIONS_HOME` (default `~/.xactions`), so the budget survives a
restart, a crash, and a fresh `npx xactions-mcp`. Defaults follow X's own
published limits. `src/mcp/action-caps.js`.

### Environment

| Variable | Effect |
|---|---|
| `XACTIONS_SESSION_COOKIE` | The `auth_token` cookie, used ahead of a saved session by the server and the CLI's reads. Without either the server runs the guest tier |
| `XACTIONS_CSRF_TOKEN` | The matching `ct0` cookie, which search, followers and every write need |
| `XACTIONS_MODE` | `local` (default, free, Puppeteer) or `remote` |
| `XACTIONS_MCP_PRESET` | Start for a job: `research`, `monitor`, `community-manager`, `growth`, `data`, `read-only`, `full` |
| `XACTIONS_MCP_TOOLS` | Allowlist of tool names or groups; with a preset, added to it |
| `XACTIONS_MCP_EXCLUDE` | Denylist, applied last |
| `XACTIONS_MCP_REQUIRE_APPROVAL` | Hold every write tool as a draft. Unset, a preset with writes turns it on |
| `XACTIONS_MCP_TOKEN` | Bearer token required by the `--http` transport |
| `XACTIONS_HOME` | Where sessions, checkpoints, the action ledger and the query-ID cache live (default `~/.xactions`) |
| `XACTIONS_WEBHOOK_SECRET` | Signing key for outbound webhook deliveries |
| `X_BEARER_TOKEN`, `X_API_KEY`, `X_CLIENT_ID` and the rest of `X_*` | Credentials for the official X API tools (`x_api_*`) only. The full list is in [`docs/x-api/README.md`](docs/x-api/README.md#credentials) |

### Installing without a config file

`.mcpb` is a bundle the user drags onto Claude Desktop > Settings > Extensions.
It carries the server, its dependencies and the skills, and its manifest
prompts for the session cookie, a preset and the tool groups at install time, so nothing is typed into a
config file. Built with `node scripts/build-mcpb.mjs`, attached to each release
by `.github/workflows/release-mcpb.yml`.

---

## Straight to the file

The requests that come up most, and what answers them. Every path is real; if one
is not, that is a bug in this table.

| Request | Answer |
|---|---|
| Find a browser script by what it does, the page it runs on, or its options | [`browser/index.json`](browser/index.json), one entry per script. See [`docs/browser-scripts.md`](docs/browser-scripts.md) |
| Unfollow everyone | `browser/unfollowEveryone.js` |
| Unfollow people who do not follow back | `browser/unfollowback.js`, or `xactions non-followers` |
| Who unfollowed me | `browser/detectUnfollowers.js` |
| Download a video | `browser/videoDownloader.js` |
| Like, repost and reply to every post on a profile | `browser/engageProfile.js` (browser panel) or `xactions engage <user> --like --repost --comment --prompt "..."`. See [`docs/engage.md`](docs/engage.md) |
| Act on every result of a search | `browser/searchSweep.js`. See [`docs/search-sweep.md`](docs/search-sweep.md) |
| Train the algorithm for a niche | `browser/algorithmBuilder.js`, or `xactions persona create` |
| Grow an account over time | [`skills/algorithm-cultivation/SKILL.md`](skills/algorithm-cultivation/SKILL.md) |
| Run a long-lived LLM-driven agent | `src/algorithmBuilder.js` with `src/personaEngine.js`, via `xactions persona run <id>` |
| Read an account without logging in | `xactions profile <user>`, `xactions tweets <user>` |
| Run the CLI or MCP server on a machine without Node | `docker run --rm ghcr.io/nirholas/xactions-cli profile nasa`; `xactions mcp-config --docker` for a client. Image: `deploy/docker/cli.Dockerfile`. See [`docs/docker.md`](docs/docker.md) |
| Research accounts before tagging them in a post | `xactions brief --file accounts.txt --topic x402`, or the `x_account_brief` MCP tool. See [`docs/brief.md`](docs/brief.md) |
| Read the full text of a long-form Article | `xactions article <url>`, the `x_get_article` MCP tool, or `scrapeArticle` in `src/scrapers/twitter/http/tweets.js` |
| Import an official X archive | `xactions archive <path-to-zip>` |
| Hold agent writes for human approval | set `XACTIONS_MCP_REQUIRE_APPROVAL=1`, then `xactions drafts` |
| Run a family of accounts as a team (newsroom, company main/dev/status, brand affiliates) | `xactions org`, library in `src/orgs/`. Agents draft with the `orgs` MCP group; people approve. See [`docs/orgs.md`](docs/orgs.md) |
| Log in from a browser already signed in to x.com | `xactions login --from-browser`, or `--cookies-file` for an export |
| Watch an account in real time | `xactions stream start tweet <user>`, or `src/streaming/livePipeline.js` for x.com's own event pipeline |
| Send an event to another service | `src/notifications/webhook.js`, signed with `XACTIONS_WEBHOOK_SECRET` |
| Keep a big scrape alive across rate limits | `src/scrapers/twitter/http/accountPool.js` and `checkpoint.js` |
| Call the official X API with the user's own keys | `xactions xapi call <operationId> key=value`, `XApiClient` in `src/xapi/client.js`, or the `x_api_get` / `x_api_write` MCP tools. See [`docs/x-api/README.md`](docs/x-api/README.md) |
| Find which official X API endpoint does something | `xactions xapi list <words>` then `xactions xapi describe <operationId>`, or [`docs/x-api/endpoints.md`](docs/x-api/endpoints.md) |
| Report a bug with the facts a maintainer needs | `xactions doctor --issue`. The report is redacted; the forms are in `.github/ISSUE_TEMPLATE/` |
| Receive X webhooks (CRC check and signature) | `createWebhookHandler` in `src/xapi/webhooks.js`. See [`docs/x-api/guides/webhooks-and-activity.md`](docs/x-api/guides/webhooks-and-activity.md) |

---

## Skills

50 skills live in [`skills/`](skills/), one directory each, following the
[Agent Skills specification](https://agentskills.io/specification): a
`SKILL.md` with `name` and `description` frontmatter, plus `references/` where
a skill needs more than one file. Read the one that matches the request before
you start; each names the exact script, page and arguments for its job, and the
mistakes to avoid.

```bash
xactions skills list                    # every skill, and where each is installed
xactions skills show follower-monitoring
xactions skills install --all --global  # ~/.claude/skills/<id>/
xactions skills install --all --target cursor
```

Any third-party installer that follows the spec resolves the same tree:

```bash
npx skills add nirholas/XActions
```

The catalogue and what each skill covers: [`docs/skills.md`](docs/skills.md).
The machine-readable index: [`skills/index.json`](skills/index.json).

---

## Where things live

```
src/cli/          The xactions command. index.js registers most commands,
                  commands/ holds the ones with their own modules
src/mcp/          MCP server, tool groups, draft-approval gate
src/scrapers/     HTTP and browser scrapers
src/client/       The low-level HTTP Twitter client
src/xapi/         The official X API v2 client, generated from X's OpenAPI
                  document by scripts/sync-x-api.mjs (needs developer keys)
src/automation/   Old home of the automation suite: generated copies of browser/
                  scripts, plus two Node modules (rssMonitor, evergreenRecycler)
src/a2a/          Agent-to-Agent protocol server
src/*.js          Node modules only: index.js (the library entry), version.js,
                  and the Puppeteer *Manager.js-style modules index.js re-exports
browser/          The 208 browser console scripts (IIFEs you paste into DevTools
                  on x.com), one canonical file per tool, and index.json, the
                  manifest every other script list reads. Not in the npm
                  package; linted with browser globals only, so `process` or
                  `require` there is an error
skills/           50 Agent Skills, one directory each
api/              Express backend (routes/, services/, middleware/). Its
                  dependencies are in api/package.json, an npm workspace:
                  the root `npm ci` installs them, `npm install xactions`
                  never does
dashboard/        Static frontend
scripts/          Build and maintenance tools. The console scripts that used to
                  live here and in scripts/twitter/ are generated copies of
                  browser/ files, kept so saved raw URLs still work
docs/             Documentation
extension/        Browser extension
prisma/           Database schema
```

The three runtime contexts, because code that is correct in one is broken in another:

| Context | Runs in | Entry point | Hard constraint |
|---|---|---|---|
| Browser scripts | the DevTools console on x.com | an IIFE you paste from `browser/`, listed in `browser/index.json` | no Node APIs; DOM and `sessionStorage` only |
| Library, CLI, MCP | your machine | `src/cli/index.js`, `src/mcp/server.js` | Node >= 22.19, ESM throughout |
| API server | an Express process | `api/server.js` | PostgreSQL via Prisma, Redis for the queue |

Stack: Node >= 22.19 ESM (CI runs 22 and 24), Express with Helmet and rate limiting, Prisma, Bull on Redis,
Puppeteer with the stealth plugin, Vitest, `@modelcontextprotocol/sdk`, Socket.io.

Deeper map: [`docs/`](docs/), starting with
[`docs/mcp-setup.md`](docs/mcp-setup.md) and [`docs/skills.md`](docs/skills.md).

---

## Things that will bite you

- **Browser scripts run in the DevTools console on x.com**, not in Node. A few
  (`needsCore: true` in `browser/index.json`) need `browser/core.js` pasted
  first; it provides the config, selectors, utilities and rate limiting they
  assume. The rest stand alone.
- **Edit the browser/ file, never a copy.** Each script has one source,
  `browser/<id>.js`. The same file under `scripts/`, `scripts/twitter/` or
  `src/automation/` is a generated mirror (its first line says so), rewritten
  by `npm run browser:build`. A new script goes in `browser/` with the header
  tags `@name @title @description @category @page @writes`; `npm run
  browser:check` (part of `docs:check`) fails on a missing tag, a drifted
  mirror, or a console script added anywhere else.
- **X's DOM changes often.** Prefer `data-testid` selectors. Current ones:
  [`docs/agents/selectors.md`](docs/agents/selectors.md).
- **Rate limits are real.** Every automation path keeps delays between actions.
  Do not remove them to go faster; the account pays for it.
- **An empty result is an error, not a zero.** The read commands throw rather
  than reporting "0 results", because a silent zero is indistinguishable from
  an account that genuinely has nothing.
- **GraphQL query IDs are refreshed from x.com's own bundles**, not pinned. If
  every read breaks at once, `xactions doctor` reports the cache age.
- **Requests are signed.** Every GraphQL call carries an
  `x-client-transaction-id` header computed the way x.com's own client computes
  it (`src/scrapers/twitter/http/transactionId.js`). A hand-rolled request that
  omits it gets a different, worse answer from X than the client does.
- **The live pipeline is not a WebSocket.** x.com answers an `Upgrade` request
  with the same HTTP/2 response it gives a plain GET, never a 101. It is a
  streaming GET whose body is newline-delimited JSON read line by line. Do not
  "fix" it into a WebSocket client.
- **Lint, types and coverage are ratchets.** `eslint-suppressions.json`,
  `config/typecheck-baseline.json` and the coverage `thresholds` in
  `vitest.config.js` record old debt so new code has to be clean. When
  `npm run lint` or `npm run typecheck` fails on your change, fix your code. Do
  not regenerate the baseline (`--suppress-all`, `--update --allow-increase`)
  to make it pass. When you fix old problems, shrink the baseline: see
  [CONTRIBUTING.md](CONTRIBUTING.md#-before-you-open-a-pr).

## House style

- ES modules, `const` over `let`, async/await.
- Errors handled at the boundaries: network, user input, and the CLI surface.
- No mocks, no stubs, no placeholder data anywhere in committed work.
- Every file carries `@author nich (@nichxbt)` and the Apache-2.0 notice.
- Third-party code is attributed in
  [`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md) before it is merged. Read
  the licence table there before adapting anything from another project.
- People are credited where readers see it. When a fix comes from someone's
  issue or PR, add them to [`CONTRIBUTORS.md`](CONTRIBUTORS.md) in the same
  change, name them in the CHANGELOG entry, and add a `Reported-by:` (or
  `Co-authored-by:` for their code) trailer to the commit. The rules are in
  [CONTRIBUTING.md](CONTRIBUTING.md#credit).
