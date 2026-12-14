# Watchers: get alerted the moment an account changes

A watcher is a browser script you leave running in one x.com tab. It visits
the accounts and searches you give it, compares each visit with the last one,
and raises an alert when something changes: a new post, a new bio, a contract
address, a deleted post, an account that vanished.

Watchers need no API key and no server. They read the same data the X web app
downloads for itself, so they see what you would see if you refreshed each
profile by hand, only faster and without missing anything.

## Run one

1. Open `https://x.com/home` in a tab you can leave open. A separate browser
   window is best, so the tab is not throttled while you work elsewhere.
2. Open DevTools (<kbd>F12</kbd>, or <kbd>Cmd</kbd>+<kbd>Option</kbd>+<kbd>I</kbd> on
   macOS), click **Console**, paste the script and press <kbd>Enter</kbd>.
3. A panel appears. Add the accounts (and, for some watchers, searches), choose
   which events you care about, and press **Start**. Allow desktop
   notifications when the browser asks.

The first visit to each account is the baseline: nothing alerts until the
second visit finds a difference. Your list, the snapshots and the event log
stay saved in that browser, so pasting the script again picks up where it left
off.

Behind the scenes the watcher loads x.com in a hidden frame inside the tab and
moves it from account to account, reading X's responses as they arrive. If the
frame cannot load, it switches to driving the tab itself and tells you; leave
that tab alone while it watches.

## Get alerts on your phone, Discord, Telegram or your own bot

x.com does not let a script running on its pages contact any other site, so a
watcher cannot call a webhook directly. The relay solves that:

1. In the watcher's panel, click **Connect relay**. This opens
   [xactions.app/relay](https://xactions.app/relay) in a new window. Keep it
   open.
2. In the relay, add one or more destinations: a Discord webhook URL, a
   Telegram bot token and chat id, an [ntfy](https://ntfy.sh) topic URL, or any
   webhook of your own. Each can be filtered by severity, watcher and event
   type. **Send test alert** checks the setup.
3. Every alert the watcher raises is passed to the relay window, which forwards
   it. Your webhook addresses are stored in the relay page only, never on
   x.com.

If you reload the x.com tab, the watcher finds the open relay again on its own.

## Feed a sniper bot

Point the relay's **generic webhook** at your own service. Each alert arrives
as JSON:

```json
{
  "source": "xactions",
  "v": 1,
  "kind": "alert",
  "script": "caWatch",
  "event": {
    "id": "caWatch-m4x2k1-8f3a1c",
    "ts": "2026-12-13T14:02:11.512Z",
    "type": "ca_detected",
    "severity": "urgent",
    "account": { "id": "1234567890", "handle": "someone", "name": "Some One" },
    "title": "New Solana address (pump.fun) from @someone",
    "url": "https://x.com/someone/status/1867000000000000000",
    "data": { "author": { "followers": 20000, "verified": true, "accountAgeDays": 900 }, "mentions": 1 },
    "ca": { "address": "<mint address>", "chain": "solana", "source": "post", "pumpfun": true }
  }
}
```

`ca` is present on every event that carries an address, not only
`ca_detected`: also `kol_mention`, `convergence`, `convergence_grew`,
`ca_trending` and `match`, and on `fake_ca_reply`, `fake_ca_post` and
`official_new_ca`, where the address is a **suspected fake**. Always check
`type` before acting on `ca`.

`chain` is `solana`, `ethereum`, `base`, `bsc`, another chain named by a link,
or `evm` when unknown. `source` says where the address was found: `post`,
`post_link`, `quoted_post`, `reposted_post`, `bio`, `name` or `profile_link`.
`pumpfun` is true for addresses ending in `pump` or taken from a pump.fun link.
`maybePair` is true when the address was only seen in a DexScreener or Photon
link, which usually names the trading pair or pool rather than the token:
resolve it to the token before trading.

The watchers and the relay only report. Nothing in the browser buys, sells or
touches a wallet, and nothing should: keep keys and trading logic in your own
software, and treat every alert as untrusted input (anyone can post an
address, including impersonators replying under a real project's posts).

## The watchers

| Script | What it alerts on |
|---|---|
| [Account Watch](https://xactions.app/scripts/account-watch) (`browser/accountWatch.js`) | New posts, replies, reposts and quotes; pinned post, name, bio, photo, banner, link and location changes; follower jumps; verification and protection changes; renamed handles; suspended, deactivated and restored accounts; deleted posts; contract addresses in posts, bios, names and links |
| [CA Watch](https://xactions.app/scripts/ca-watch) (`browser/caWatch.js`) | Every new contract address posted by the accounts and live searches you watch: Solana (validated), EVM, and pump.fun, DexScreener, Birdeye, GMGN, Photon, Jupiter and explorer links, with copy and lookup buttons |
| [KOL Convergence Watch](https://xactions.app/scripts/kol-convergence-watch) (`browser/kolConvergenceWatch.js`) | K of N watched accounts mentioning the same contract address, $TICKER or link within T minutes, with who posted first |
| [Fake CA Reply Watch](https://xactions.app/scripts/fake-ca-reply-watch) (`browser/fakeCaReplyWatch.js`) | Replies and posts around a project that carry a contract address other than the official one, and look-alike accounts posting addresses. Never hides or reports |
| [Project Risk Watch](https://xactions.app/scripts/project-risk-watch) (`browser/projectRiskWatch.js`) | Rug-style signals per project account (website or bio address removed, renamed, went private, deletion spree, pinned post changed, followers or following dropping, silence, replies limited) rolled into a risk score |
| [Follow Watch](https://xactions.app/scripts/follow-watch) (`browser/followWatch.js`) | Who watched accounts newly follow or unfollow, and "smart money" alerts when two or more of them follow the same account |
| [Follower Watch](https://xactions.app/scripts/follower-watch) (`browser/followerWatch.js`) | Notable new followers (big, verified, or on your VIP list) and follower spikes or drops |
| [Profile Change Watch](https://xactions.app/scripts/profile-change-watch) (`browser/profileChangeWatch.js`) | A full history of every name, bio, location, link, photo and banner, with word-level diffs and addresses appearing in profiles |
| [Deleted Post Watch](https://xactions.app/scripts/deleted-post-watch) (`browser/deletedPostWatch.js`) | Deleted posts, with the archived copy, and deletion sprees |
| [Edit Watch](https://xactions.app/scripts/edit-watch) (`browser/editWatch.js`) | Every version of edited posts, urgent when an edit changes an address or link |
| [Handle Change Watch](https://xactions.app/scripts/handle-change-watch) (`browser/handleChangeWatch.js`) | Accounts (by user id) that switch handle or name, including handles reused by another account |
| [Space Live Watch](https://xactions.app/scripts/space-live-watch) (`browser/spaceLiveWatch.js`) | Spaces that watched accounts schedule, start, end or cancel |
| [Ticker Velocity Watch](https://xactions.app/scripts/ticker-velocity-watch) (`browser/tickerVelocityWatch.js`) | Mention spikes and first appearances of cashtags, keywords or addresses in Latest search |
| [Search Watch](https://xactions.app/scripts/search-watch) (`browser/searchWatch.js`) | Every new match of saved searches, each with its own rules and severity |
| [Impersonator Watch](https://xactions.app/scripts/impersonator-watch) (`browser/impersonatorWatch.js`) | New look-alike accounts for a project or person, scored with reasons. Never reports |
| [Community Notes Watch](https://xactions.app/scripts/community-notes-watch) (`browser/communityNotesWatch.js`) | Community Notes added, changed or removed on watched accounts' posts or posts you paste |
| [Post Velocity Watch](https://xactions.app/scripts/post-velocity-watch) (`browser/postVelocityWatch.js`) | A post's likes, reposts, replies and views over time, with milestone, surge and stall alerts |
| [Poll Watch](https://xactions.app/scripts/poll-watch) (`browser/pollWatch.js`) | Poll shares over time, lead changes and the final result |
| [Trend History Watch](https://xactions.app/scripts/trend-history-watch) (`browser/trendHistoryWatch.js`) | A history of Explore trends, and alerts when your keywords, cashtags or project names trend or rise fast |

## Limits

- The tab has to stay open, and the computer awake. Browsers slow timers in
  background tabs; a dedicated window keeps the watcher on schedule.
- X rate limits heavy use. Each visit is a page view, so long lists and short
  cycles hit limits sooner, searches especially. Watchers back off on their
  own when X says to slow down, and warn you when a list looks too long for its
  cycle.
- A watcher sees what your account can see. Protected accounts you do not
  follow stay invisible.
