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

`ca` is present on `ca_detected` events. `chain` is `solana`, `ethereum`,
`base`, `bsc`, another chain named by a link, or `evm` when unknown. `source`
says where the address was found: `post`, `post_link`, `quoted_post`,
`reposted_post`, `bio`, `name` or `profile_link`.

The watchers and the relay only report. Nothing in the browser buys, sells or
touches a wallet, and nothing should: keep keys and trading logic in your own
software, and treat every alert as untrusted input (anyone can post an
address, including impersonators replying under a real project's posts).

## The watchers

| Script | What it alerts on |
|---|---|
| [Account Watch](https://xactions.app/scripts/account-watch) (`browser/accountWatch.js`) | New posts, replies, reposts and quotes; pinned post, name, bio, photo, banner, link and location changes; follower jumps; verification and protection changes; renamed handles; suspended, deactivated and restored accounts; deleted posts; contract addresses in posts, bios, names and links |
| [CA Watch](https://xactions.app/scripts/ca-watch) (`browser/caWatch.js`) | Every new contract address posted by the accounts and live searches you watch: Solana (validated), EVM, and pump.fun, DexScreener, Birdeye, GMGN, Photon, Jupiter and explorer links, with copy and lookup buttons |

## Limits

- The tab has to stay open, and the computer awake. Browsers slow timers in
  background tabs; a dedicated window keeps the watcher on schedule.
- X rate limits heavy use. Each visit is a page view, so long lists and short
  cycles hit limits sooner, searches especially. Watchers back off on their
  own when X says to slow down, and warn you when a list looks too long for its
  cycle.
- A watcher sees what your account can see. Protected accounts you do not
  follow stay invisible.
