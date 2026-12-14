// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🎯 CA Watch
 * ============================================================
 *
 * @name        caWatch.js
 * @description Watch X accounts and live searches for new crypto token contract addresses and
 *              alert the moment a new one is posted, with the author, chain and a copy button.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com/home in a tab you can leave open
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. In the panel, list what to watch, one per line, and click Save list:
 *      @handle             an account (its posts, reposts, bio, name and link)
 *      pump.fun            any other line is a live search ("Latest" tab)
 *      CA                  ... for example
 *      $TICKER
 *      from:alice OR from:bob
 *    Start a line with ! to pause it. Then click Start.
 * 5. Optional: click "Connect relay" to forward each alert to Discord,
 *    Telegram, ntfy or your own bot through https://xactions.app/relay
 *
 * Detection: EVM addresses (0x + 40 hex), Solana addresses (base58 that
 * decodes to exactly 32 bytes; "pump" suffix flagged as pump.fun), and token
 * links from pump.fun, DexScreener, Birdeye, Solscan, GMGN, Photon, Jupiter,
 * Etherscan, Basescan and BscScan, read from post text, expanded links,
 * cards, and the bios and names of watched accounts.
 *
 * The first visit to each target only records the addresses already there.
 * After that, every address not seen before raises an alert (unless your
 * filters reject the author). This script only reads and alerts: nothing on
 * the page buys, sells or touches a wallet. The relay hands the address to
 * your own software, which decides what to do with it.
 *
 * Rate limits: X does not publish its web limits, and searches tend to hit
 * them sooner than profiles. The panel estimates page loads per 15 minutes
 * and warns when a list is long. On a limit the script backs off on its own.
 *
 * Console: XActions.caWatch.start(), .stop(), .add('@alice' | 'pump.fun'),
 *          .remove(...), .addresses(), .events(), .export('json' | 'csv')
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 *
 * targets              Starting list: '@handle' for an account, any other text is a
 *                      live search. Once you click Save list, the saved list is used.
 * mode                 'auto' (hidden frame, tab mode if that fails), 'frame' or 'tab'.
 * minCycleSeconds      Shortest time from the start of one cycle to the next.
 * secondsPerTarget     A cycle lasts at least this many seconds per target, so long
 *                      lists slow down by themselves (0 = off).
 * targetDelaySeconds   Pause between two targets inside a cycle.
 * jitterSeconds        Random 0 to N extra seconds added to every pause.
 * visitTimeoutSeconds  Give up on one page visit after this long.
 * reloadFrameEveryCycles  Reload the hidden frame every N cycles so X sends fresh
 *                      results instead of its cache (0 = never).
 * ignoreReplies        Do not alert on addresses posted in replies.
 * alertOnFirstVisit    Alert on addresses found on a target's first visit too.
 * maxPostAgeMinutes    Never alert on posts older than this (0 = any age).
 * pumpfunOnly          Only alert on pump.fun addresses.
 * authorAllowlist      If not empty, only these authors can trigger an alert.
 * authorDenylist       These authors never trigger an alert.
 * minAuthorFollowers   Authors with fewer followers do not trigger an alert.
 * minAccountAgeDays    Authors whose account is younger do not trigger an alert.
 * ignoreAddresses      Addresses that never alert (wrapped SOL, stablecoins, programs).
 * sound, desktop, toast  Alert channels. Address alerts use the urgent tone.
 * pauseWhenHidden      Pause while this tab is hidden.
 * baseBackoffSeconds   First wait after X rate limits; doubles each time.
 * maxBackoffMinutes    Longest wait after a rate limit.
 * autoStart            Start watching as soon as the script is pasted.
 */
(() => {
  'use strict';

  const CONFIG = {
    targets: [],                  // e.g. ['@alice', 'pump.fun', '$TICKER', 'from:a OR from:b']
    mode: 'auto',                 // 'auto', 'frame' or 'tab'
    minCycleSeconds: 30,          // Shortest time between the starts of two cycles
    secondsPerTarget: 8,          // Long lists: a cycle lasts at least N s per target (0 = off)
    targetDelaySeconds: 2,        // Pause between two targets
    jitterSeconds: 2,             // Random extra 0 to N seconds per pause
    visitTimeoutSeconds: 15,      // Give up on one page visit after this long
    reloadFrameEveryCycles: 1,    // Reload the hidden frame every N cycles (0 = never)
    ignoreReplies: false,         // Skip addresses posted in replies
    alertOnFirstVisit: false,     // Alert on what the first visit finds instead of recording it as known
    maxPostAgeMinutes: 60,        // Never alert on older posts (0 = any age)
    pumpfunOnly: false,           // Only pump.fun addresses
    authorAllowlist: [],          // Only these authors alert (empty = everyone)
    authorDenylist: [],           // These authors never alert
    minAuthorFollowers: 0,        // Minimum author followers
    minAccountAgeDays: 0,         // Minimum author account age in days
    ignoreAddresses: [
      'So11111111111111111111111111111111111111112',
      'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
      'Es9vMFrzaCERmJfrF4H2FYD4KjNBVyT3T5MNgSmh7KA',
      'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
      'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
      '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P',
      'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4',
      '0x0000000000000000000000000000000000000000',
      '0x000000000000000000000000000000000000dEaD',
      '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',
      '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
      '0xdAC17F958D2ee523a2206206994597C13D831ec7',
    ],                            // Never alert on these (wrapped SOL, USDC, USDT, programs, WETH)
    sound: true,                  // Beep on alerts (urgent tone)
    desktop: true,                // Desktop notification (permission asked on Start)
    toast: true,                  // On-page toast with a Copy button
    pauseWhenHidden: false,       // Pause while this tab is hidden
    baseBackoffSeconds: 60,       // First wait after a rate limit, doubles each time
    maxBackoffMinutes: 30,        // Longest wait after a rate limit
    autoStart: false,             // Start as soon as the script is pasted
  };

  const SCRIPT_ID = 'caWatch';
  const SCRIPT_VERSION = '1.0.0';
  const LOG_PREFIX = '🎯 [caWatch]';
  const STORAGE_PREFIX = 'xactions.' + SCRIPT_ID + '.';
  const RELAY_URL = 'https://xactions.app/relay';
  const RELAY_ORIGIN = 'https://xactions.app';
  const RELAY_WINDOW_NAME = 'xactions-relay';
  const MAX_EVENTS = 5000;
  const MAX_SAVED_EVENTS = 1000; // about 1.2 MB of localStorage, shared with x.com itself
  const MAX_SEEN_POSTS = 5000;
  const MAX_ADDRESSES = 3000;
  const SEVERITIES = ['info', 'notable', 'urgent'];

  if (window.XActions && window.XActions.caWatch && typeof window.XActions.caWatch.destroy === 'function') {
    try { window.XActions.caWatch.destroy(); } catch (e) { console.warn(LOG_PREFIX, 'old copy did not stop cleanly', e); }
  }

  // ==========================================================================
  // 1. SMALL UTILITIES
  // ==========================================================================

  const log = (...args) => console.log(LOG_PREFIX, ...args);
  const warn = (...args) => console.warn(LOG_PREFIX, ...args);
  const nowIso = () => new Date().toISOString();
  const clip = (s, n) => { const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
  const randomId = () => Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);

  /** Sleeps that stop() can cut short. `sleep(ms)` resolves early when wakeAll() runs. */
  const sleepers = new Set();
  function sleep(ms) {
    return new Promise((resolve) => {
      const entry = { resolve, timer: null };
      entry.timer = setTimeout(() => { sleepers.delete(entry); resolve(); }, Math.max(0, ms));
      sleepers.add(entry);
    });
  }
  function wakeAll() {
    for (const s of sleepers) { clearTimeout(s.timer); s.resolve(); }
    sleepers.clear();
  }

  /** Base delay plus 0 to jitter seconds, in ms. */
  function withJitter(baseSeconds, jitterSeconds) {
    return Math.round((Math.max(0, baseSeconds) + Math.random() * Math.max(0, jitterSeconds)) * 1000);
  }

  /** Compare two numeric id strings (X snowflakes) without losing precision. */
  function idGreater(a, b) {
    try { return BigInt(String(a || '0')) > BigInt(String(b || '0')); } catch (e) { return false; }
  }
  const byIdDesc = (a, b) => (idGreater(a.id, b.id) ? -1 : idGreater(b.id, a.id) ? 1 : 0);

  /** Only http(s) links reach an href. */
  function safeUrl(u) {
    try { const url = new URL(String(u)); return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : ''; } catch (e) { return ''; }
  }

  function relTime(iso) {
    if (!iso) return 'never';
    const s = Math.round((Date.now() - Date.parse(iso)) / 1000);
    if (s < 60) return s + 's ago';
    if (s < 3600) return Math.round(s / 60) + 'm ago';
    if (s < 86400) return Math.round(s / 3600) + 'h ago';
    return Math.round(s / 86400) + 'd ago';
  }
  const clockTime = (iso) => { try { return new Date(iso).toLocaleTimeString(); } catch (e) { return ''; } };

  /** Normalize a handle from "@Name", "x.com/Name" or "https://twitter.com/Name". */
  function cleanHandle(raw) {
    let s = String(raw || '').trim();
    const m = s.match(/(?:x|twitter)\.com\/(?:#!\/)?@?([A-Za-z0-9_]{1,15})/i);
    if (m) s = m[1];
    s = s.replace(/^@/, '');
    return /^[A-Za-z0-9_]{1,15}$/.test(s) ? s : '';
  }
  const sameHandle = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();

  // ==========================================================================
  // 2. PERSISTENCE (localStorage, keys xactions.accountWatch.*)
  // ==========================================================================

  function loadJson(name, fallback) {
    try {
      const raw = localStorage.getItem(STORAGE_PREFIX + name);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) {
      return fallback;
    }
  }

  /** Save JSON; on QuotaExceededError call onFull() once (which should shrink something) and retry. */
  function saveJson(name, value, onFull) {
    const raw = JSON.stringify(value);
    try {
      localStorage.setItem(STORAGE_PREFIX + name, raw);
      return true;
    } catch (e) {
      if (onFull && /quota/i.test(String(e && (e.name || e.message)))) {
        try { onFull(); localStorage.setItem(STORAGE_PREFIX + name, JSON.stringify(value)); return true; } catch (e2) { /* still full: fall through to the warning */ }
      }
      warn('Could not save', name, '(storage full?)', e && e.message);
      return false;
    }
  }

  /** Settings = CONFIG defaults with the panel's saved values on top (nested objects merged one level). */
  function loadSettings() {
    const saved = loadJson('settings', {}) || {};
    const out = clone(CONFIG);
    for (const key of Object.keys(out)) {
      if (!(key in saved)) continue;
      if (out[key] && typeof out[key] === 'object' && !Array.isArray(out[key])) out[key] = Object.assign({}, out[key], saved[key]);
      else out[key] = saved[key];
    }
    return out;
  }

  // ==========================================================================
  // 3. TAP: read X's own GraphQL responses (fetch + XHR) in any window
  // ==========================================================================
  // installTap(win, onResponse) patches win.fetch and win.XMLHttpRequest so a
  // copy of every GraphQL answer reaches onResponse. X's own request is never
  // delayed or changed: we clone the response and read the copy. remove()
  // restores the originals if nobody patched over us since.
  //
  // onResponse receives { op, url, status, vars, json, rateLimited } where
  // `op` is the operation name ("UserByScreenName", "UserTweets", ...), `vars`
  // the request variables and `json` the parsed body (null when not JSON).

  const GQL_URL = /\/graphql\/[^/?]+\/[A-Za-z0-9_]+/;

  /** "UserTweets" from ".../graphql/abc123/UserTweets?variables=...". */
  function operationName(url) {
    const m = String(url || '').match(/\/graphql\/[^/?]+\/([A-Za-z0-9_]+)/);
    return m ? m[1] : '';
  }

  /** Request variables from the URL query, or from a JSON request body. */
  function requestVariables(url, body) {
    try {
      const v = new URL(String(url), 'https://x.com').searchParams.get('variables');
      if (v) return JSON.parse(v) || {};
    } catch (e) { /* fall through to the body */ }
    try {
      if (typeof body === 'string' && body.charAt(0) === '{') {
        const parsed = JSON.parse(body);
        return (parsed && parsed.variables) || {};
      }
    } catch (e) { /* not JSON */ }
    return {};
  }

  /** True when a GraphQL body says the account hit a rate limit. */
  function isRateLimitBody(json) {
    const errors = json && Array.isArray(json.errors) ? json.errors : [];
    return errors.some((e) => e && (e.code === 88 || /rate limit/i.test(String(e.message || ''))));
  }

  function installTap(win, onResponse) {
    const origFetch = win.fetch;
    const XHR = win.XMLHttpRequest;
    const origOpen = XHR && XHR.prototype.open;
    const origSend = XHR && XHR.prototype.send;
    let active = true;

    const deliver = (url, status, text, reqBody) => {
      if (!active) return;
      let json;
      try { json = text ? JSON.parse(text) : null; } catch (e) { json = null; }
      const r = {
        op: operationName(url),
        url,
        status,
        vars: requestVariables(url, reqBody),
        json,
        rateLimited: status === 429 || isRateLimitBody(json),
      };
      try { onResponse(r); } catch (e) { warn('response handler failed', e); }
    };

    const patchedFetch = function xactionsTapFetch(input, init) {
      const promise = origFetch.apply(this, arguments);
      try {
        const url = typeof input === 'string' ? input : (input && input.url) || String(input || '');
        if (active && GQL_URL.test(url)) {
          const reqBody = init && init.body;
          promise.then((res) => {
            const status = res.status;
            res.clone().text().then((txt) => deliver(url, status, txt, reqBody), () => deliver(url, status, '', reqBody));
          }, () => { /* network error: X handles it */ });
        }
      } catch (e) { /* never break X's own request */ }
      return promise;
    };
    win.fetch = patchedFetch;

    let patchedOpen = null;
    let patchedSend = null;
    if (XHR) {
      patchedOpen = function xactionsTapOpen(method, url) {
        try { this.__xawUrl = String(url); } catch (e) { /* read-only object: skip */ }
        return origOpen.apply(this, arguments);
      };
      patchedSend = function xactionsTapSend(body) {
        try {
          const url = this.__xawUrl;
          if (active && url && GQL_URL.test(url)) {
            const xhr = this;
            xhr.addEventListener('load', () => {
              let txt = '';
              try {
                if (xhr.responseType === '' || xhr.responseType === 'text') txt = xhr.responseText;
                else if (xhr.responseType === 'json') txt = JSON.stringify(xhr.response);
              } catch (e) { txt = ''; }
              deliver(url, xhr.status, txt, body);
            });
          }
        } catch (e) { /* never break X's own request */ }
        return origSend.apply(this, arguments);
      };
      XHR.prototype.open = patchedOpen;
      XHR.prototype.send = patchedSend;
    }
    try { win.__xactionsTap = (win.__xactionsTap || 0) + 1; } catch (e) { /* frame gone */ }

    return {
      win,
      remove() {
        active = false;
        try {
          if (win.fetch === patchedFetch) win.fetch = origFetch;
          if (XHR && XHR.prototype.open === patchedOpen) XHR.prototype.open = origOpen;
          if (XHR && XHR.prototype.send === patchedSend) XHR.prototype.send = origSend;
        } catch (e) { /* the frame document is already gone */ }
      },
    };
  }

  // ==========================================================================
  // 4. NAVIGATOR: hidden same-origin frame, with tab-mode fallback
  // ==========================================================================
  // createNavigator(opts) returns { init, visit, reload, destroy, mode }.
  //
  //   opts.mode         'auto' | 'frame' | 'tab'
  //   opts.startPath    first page of the frame, e.g. '/home'
  //   opts.onModeChange (mode, reason) => void
  //   opts.onResponse   optional (r) => void for every tapped response
  //
  //   visit(path, { ops, isDone, settleMs, timeoutMs })
  //     Moves the app to `path` by in-app navigation (pushState + popstate),
  //     collects every tapped response whose op is in `ops`, and resolves with
  //     { responses, rateLimited, timedOut, switchedToTab } when isDone(list)
  //     is true, `settleMs` after the first matching response, or on timeout.
  //     Only one visit runs at a time.
  //
  // Waits are driven by the responses themselves, not by polling, so a
  // background tab's slowed timers delay them as little as possible.

  function createNavigator(opts) {
    const nav = {
      mode: null,
      frame: null,
      win: null,
      tap: null,
      busy: false,
      collector: null,
      abortVisit: null,
      emptyStreak: 0,
      tabReturnPath: null,
      destroyed: false,
    };

    const handle = (r) => {
      if (opts.onResponse) { try { opts.onResponse(r); } catch (e) { warn(e); } }
      if (nav.collector) nav.collector(r);
    };

    function spaNavigate(win, path) {
      win.history.pushState({}, '', path);
      const Ev = win.PopStateEvent || PopStateEvent;
      win.dispatchEvent(new Ev('popstate', { state: {} }));
    }

    /** Resolve when one of `selectors` exists in doc, or false after timeoutMs. */
    function waitForSelector(doc, selectors, timeoutMs) {
      return new Promise((resolve) => {
        const found = () => { try { return !!doc.querySelector(selectors); } catch (e) { return false; } };
        if (found()) return resolve(true);
        let obs = null;
        const timer = setTimeout(() => { if (obs) obs.disconnect(); resolve(found()); }, timeoutMs);
        try {
          obs = new MutationObserver(() => {
            if (found()) { obs.disconnect(); clearTimeout(timer); resolve(true); }
          });
          obs.observe(doc.documentElement || doc, { childList: true, subtree: true });
        } catch (e) { /* the timeout still answers */ }
      });
    }

    function removeTap() {
      if (nav.tap) nav.tap.remove();
      nav.tap = null;
    }

    function destroyFrame() {
      if (nav.frame) {
        removeTap();
        try { nav.frame.remove(); } catch (e) { /* already removed */ }
      }
      nav.frame = null;
    }

    /** Load (or reload) the hidden frame at `path`; true when X's app is up and tapped. */
    async function loadFrame(path) {
      removeTap();
      if (!nav.frame) {
        const f = document.createElement('iframe');
        f.setAttribute('aria-hidden', 'true');
        f.tabIndex = -1;
        f.title = 'XActions watcher frame';
        // No allow-top-navigation: whatever runs in the frame cannot move this tab.
        f.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-popups');
        // Off-screen but full size, so X lays out and loads like a normal page.
        f.style.cssText = 'position:fixed;left:-12000px;top:0;width:1280px;height:900px;border:0;opacity:0;pointer-events:none;';
        document.body.appendChild(f);
        nav.frame = f;
      }
      const f = nav.frame;
      const loaded = new Promise((resolve) => {
        const timer = setTimeout(() => resolve(false), 30000);
        f.addEventListener('load', () => { clearTimeout(timer); resolve(true); }, { once: true });
      });
      f.src = location.origin + path;
      if (!(await loaded)) return false;
      let win;
      try {
        win = f.contentWindow;
        if (!win || win.location.origin !== location.origin) return false;
      } catch (e) {
        return false; // cross-origin or blocked
      }
      const ready = await waitForSelector(win.document, '[data-testid="primaryColumn"], [data-testid="AppTabBar_Home_Link"], main[role="main"]', 25000);
      if (!ready || nav.destroyed) return false;
      if (win.document.querySelector('[data-testid="loginButton"], a[href="/login"]') && !win.document.querySelector('[data-testid="AppTabBar_Home_Link"]')) {
        warn('The frame shows the login page. Log in to X in this browser first.');
        return false;
      }
      nav.win = win;
      nav.tap = installTap(win, handle);
      return true;
    }

    function useTab(reason) {
      if (nav.destroyed) return;
      destroyFrame();
      nav.win = window;
      nav.tabReturnPath = location.pathname + location.search;
      nav.tap = installTap(window, handle);
      nav.mode = 'tab';
      nav.emptyStreak = 0;
      if (opts.onModeChange) opts.onModeChange('tab', reason);
    }

    async function init() {
      if (opts.mode === 'tab') return useTab('Tab mode is selected in the settings.');
      const ok = await loadFrame(opts.startPath || '/home');
      if (ok) {
        nav.mode = 'frame';
        if (opts.onModeChange) opts.onModeChange('frame', 'Hidden frame loaded.');
        return;
      }
      if (opts.mode === 'frame') throw new Error('The hidden frame did not load X and mode is "frame".');
      useTab('The hidden frame did not load X.');
    }

    async function reload() {
      if (nav.mode !== 'frame' || nav.busy) return;
      nav.busy = true;
      try {
        const ok = await loadFrame(opts.startPath || '/home');
        if (!ok) {
          if (opts.mode === 'frame') throw new Error('The hidden frame stopped loading X.');
          useTab('The hidden frame stopped loading X.');
        }
      } finally {
        nav.busy = false;
      }
    }

    /** X's "Retry" button or a rate-limit toast in the visited document. */
    function domRateLimited(win) {
      try {
        const doc = win.document;
        const toast = doc.querySelector('[data-testid="toast"], [role="alert"]');
        if (toast && /rate limit|try again later/i.test(toast.textContent || '')) return true;
        const col = doc.querySelector('[data-testid="primaryColumn"]') || doc.body;
        return Array.from(col.querySelectorAll('button, [role="button"]'))
          .some((b) => /^(retry|try again)$/i.test((b.textContent || '').trim()));
      } catch (e) {
        return false;
      }
    }

    async function visit(path, spec) {
      if (nav.busy) throw new Error('A navigation is already in flight.');
      if (!nav.win) throw new Error('Navigator not started.');
      nav.busy = true;
      let result;
      try {
        const win = nav.win;
        // The router ignores a push to the page it is already on: hop away first.
        if ((win.location.pathname + win.location.search).toLowerCase() === path.toLowerCase()) {
          spaNavigate(win, spec.hopPath || '/explore');
          await sleep(1500);
        }
        result = await new Promise((resolve) => {
          const list = [];
          let rateLimited = false;
          let settleTimer = null;
          let done = false;
          const finish = (why) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            clearTimeout(settleTimer);
            nav.collector = null;
            nav.abortVisit = null;
            resolve({ responses: list, rateLimited: rateLimited || (why !== 'error' && domRateLimited(win)), timedOut: why === 'timeout', error: why === 'error' });
          };
          nav.collector = (r) => {
            if (r.rateLimited) rateLimited = true;
            if (!spec.ops.includes(r.op)) return;
            list.push(r);
            if (spec.isDone && spec.isDone(list)) return finish('done');
            if (!settleTimer && spec.settleMs) settleTimer = setTimeout(() => finish('settled'), spec.settleMs);
          };
          const timer = setTimeout(() => finish('timeout'), spec.timeoutMs || 20000);
          nav.abortVisit = () => finish('error');
          try { spaNavigate(win, path); } catch (e) { warn('navigation failed', e); finish('error'); }
        });
      } finally {
        nav.busy = false;
        nav.collector = null;
      }
      if (result.responses.length === 0 && !result.rateLimited) nav.emptyStreak++;
      else nav.emptyStreak = 0;
      if (nav.mode === 'frame' && nav.emptyStreak >= 2 && opts.mode === 'auto') {
        useTab('The hidden frame returned nothing for two pages in a row.');
        result.switchedToTab = true;
      }
      return result;
    }

    function destroy() {
      nav.destroyed = true;
      if (nav.abortVisit) nav.abortVisit();
      removeTap();
      destroyFrame();
      if (nav.mode === 'tab' && nav.tabReturnPath) {
        try { spaNavigate(window, nav.tabReturnPath); } catch (e) { /* stay where we are */ }
      }
      nav.mode = null;
      nav.win = null;
    }

    return {
      init,
      visit,
      reload,
      destroy,
      get mode() { return nav.mode; },
      get win() { return nav.win; },
    };
  }

  // ==========================================================================
  // 5. PARSERS: X GraphQL users and posts
  // ==========================================================================
  // X is moving user fields out of `legacy` into `core`, `avatar`, `location`,
  // `privacy` and `verification`, and sends either shape depending on the
  // endpoint, so both are read. A field X did not send is null (unknown),
  // never '' or 0, so a missing field is never reported as a change.

  const pick = (...vals) => { for (const v of vals) if (v !== undefined && v !== null) return v; return null; };
  const countOrNull = (...vals) => { for (const v of vals) if (isNum(v)) return v; return null; };
  const toIso = (s) => { if (!s) return null; const t = Date.parse(s); return Number.isFinite(t) ? new Date(t).toISOString() : null; };

  /** Same photo at any size: drop X's _normal / _400x400 suffix. */
  const normAvatar = (u) => (u ? String(u).replace(/_(normal|bigger|mini|reasonably_small|\d+x\d+)(\.[a-z]+)$/i, '$2') : u);
  const normBanner = (u) => (u ? String(u).replace(/\/\d+x\d+$/, '') : u);

  /** Replace t.co links in a text with their expanded form. */
  function expandLinks(text, urlEntities) {
    let out = String(text == null ? '' : text);
    for (const u of urlEntities || []) {
      if (u && u.url && u.expanded_url) out = out.split(u.url).join(u.expanded_url);
    }
    return out;
  }

  /** The user `result` inside a UserByScreenName / UserByRestId answer. */
  function userResultOf(json) {
    const d = json && json.data;
    if (!d) return undefined;
    if (d.user) return d.user.result;
    if (d.user_result) return d.user_result.result;
    if (d.user_result_by_screen_name) return d.user_result_by_screen_name.result;
    return undefined;
  }

  /**
   * A GraphQL user result as a flat record, { available: false, reason } for
   * a suspended or unavailable account, or null when there is no user at all.
   */
  function parseUser(result) {
    const r = result && result.result ? result.result : result;
    if (!r || typeof r !== 'object') return null;
    if (r.__typename === 'UserUnavailable') {
      const msg = r.unavailable_message && r.unavailable_message.text;
      return { available: false, reason: r.reason || 'Unavailable', message: msg || r.message || '' };
    }
    if (!r.rest_id) return null;
    const L = r.legacy || {};
    const core = r.core || {};
    const ent = L.entities || {};
    const bioUrls = ent.description && ent.description.urls;
    const linkEntity = ent.url && ent.url.urls && ent.url.urls[0];
    const verifiedKnown = r.is_blue_verified !== undefined || r.verification !== undefined || L.verified !== undefined;
    const protectedRaw = pick(r.privacy && r.privacy.protected, L.protected);
    return {
      available: true,
      id: String(r.rest_id),
      handle: pick(core.screen_name, L.screen_name) || '',
      name: pick(core.name, L.name),
      bio: L.description === undefined ? null : expandLinks(L.description, bioUrls),
      location: pick(r.location && r.location.location, L.location),
      url: linkEntity ? (linkEntity.expanded_url || linkEntity.url || '') : (L.url === undefined ? null : (L.url || '')),
      avatar: normAvatar(pick(r.avatar && r.avatar.image_url, L.profile_image_url_https)),
      banner: L.profile_banner_url === undefined ? null : normBanner(L.profile_banner_url || ''),
      verified: verifiedKnown ? !!(r.is_blue_verified || (r.verification && r.verification.verified) || L.verified) : null,
      verifiedType: pick(r.verification && r.verification.verified_type, L.verified_type),
      protected: protectedRaw === null ? null : !!protectedRaw,
      followers: countOrNull(L.followers_count, r.relationship_counts && r.relationship_counts.followers),
      following: countOrNull(L.friends_count, r.relationship_counts && r.relationship_counts.following),
      statuses: countOrNull(L.statuses_count),
      createdAt: toIso(pick(core.created_at, L.created_at)),
      pinnedIds: Array.isArray(L.pinned_tweet_ids_str) ? L.pinned_tweet_ids_str.map(String) : null,
    };
  }

  /** Unwrap TweetWithVisibilityResults; null for tombstones and unavailable posts. */
  function tweetNode(result) {
    if (!result) return null;
    const node = result.__typename === 'TweetWithVisibilityResults' ? result.tweet : result;
    return node && node.rest_id && node.legacy ? node : null;
  }

  /**
   * Walk a timeline payload and return { nodes, pinnedIds }: every Tweet node
   * (promoted entries skipped, recursion stops at each post so quoted and
   * reposted copies are not counted twice) and the ids under a pin entry.
   */
  function collectTweets(payload) {
    const nodes = [];
    const pinnedIds = [];
    const walk = (node, inPin) => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) { for (const item of node) walk(item, inPin); return; }
      if (typeof node.entryId === 'string' && node.entryId.includes('promoted')) return;
      const pin = inPin || node.type === 'TimelinePinEntry';
      const candidate = node.__typename === 'TweetWithVisibilityResults' ? node.tweet : node;
      if (candidate && candidate.rest_id && candidate.legacy && typeof candidate.legacy.full_text === 'string') {
        nodes.push(candidate);
        if (pin) pinnedIds.push(String(candidate.rest_id));
        return;
      }
      for (const key of Object.keys(node)) walk(node[key], pin);
    };
    try { walk(payload, false); } catch (e) { /* a malformed payload yields what was found */ }
    return { nodes, pinnedIds };
  }

  /** Expanded links of a post: entities, long-post entities and card links (t.co is never fetched). */
  function tweetUrls(raw) {
    const L = raw.legacy || {};
    const out = [];
    const add = (u) => { if (u && typeof u === 'string' && !/^https?:\/\/t\.co\//i.test(u) && !out.includes(u)) out.push(u); };
    for (const u of (L.entities && L.entities.urls) || []) add(u.expanded_url);
    const note = raw.note_tweet && raw.note_tweet.note_tweet_results && raw.note_tweet.note_tweet_results.result;
    for (const u of (note && note.entity_set && note.entity_set.urls) || []) add(u.expanded_url);
    const card = raw.card && raw.card.legacy;
    if (card) {
      add(card.url);
      for (const b of card.binding_values || []) {
        const v = b && b.value && b.value.string_value;
        if (v && /^https?:\/\//i.test(v)) add(v);
      }
    }
    return out;
  }

  /**
   * A post as a flat record. kind: 'post' | 'reply' | 'repost' | 'quote';
   * a reply to the author's own post (a thread) counts as 'post' with thread: true.
   */
  function normalizeTweet(raw, nested) {
    const L = raw.legacy || {};
    const author = parseUser(raw.core && raw.core.user_results) || {};
    const note = raw.note_tweet && raw.note_tweet.note_tweet_results && raw.note_tweet.note_tweet_results.result;
    const urlEntities = ((L.entities && L.entities.urls) || []).concat((note && note.entity_set && note.entity_set.urls) || []);
    const text = expandLinks((note && note.text) || L.full_text || '', urlEntities);
    const rtNode = nested ? null : tweetNode(L.retweeted_status_result && L.retweeted_status_result.result);
    const qNode = nested ? null : tweetNode(raw.quoted_status_result && raw.quoted_status_result.result);
    const retweetOf = rtNode ? normalizeTweet(rtNode, true) : null;
    const quoted = qNode ? normalizeTweet(qNode, true) : null;
    const replyTo = L.in_reply_to_status_id_str || null;
    const thread = !!replyTo && !!author.id && L.in_reply_to_user_id_str === author.id;
    let kind = 'post';
    if (retweetOf) kind = 'repost';
    else if (replyTo && !thread) kind = 'reply';
    else if (L.is_quote_status) kind = 'quote';
    const handle = author.handle || '';
    const editIds = raw.edit_control && Array.isArray(raw.edit_control.edit_tweet_ids) ? raw.edit_control.edit_tweet_ids.map(String) : [];
    return {
      id: String(raw.rest_id),
      url: handle ? `https://x.com/${handle}/status/${raw.rest_id}` : `https://x.com/i/status/${raw.rest_id}`,
      authorId: author.id || '',
      authorHandle: handle,
      authorName: author.name || '',
      author,
      text,
      createdAt: toIso(L.created_at),
      kind,
      thread,
      inReplyTo: replyTo ? { id: replyTo, handle: L.in_reply_to_screen_name || '', userId: L.in_reply_to_user_id_str || '' } : null,
      retweetOf: retweetOf ? { id: retweetOf.id, url: retweetOf.url, handle: retweetOf.authorHandle, text: retweetOf.text, urls: retweetOf.urls } : null,
      quoted: quoted ? { id: quoted.id, url: quoted.url, handle: quoted.authorHandle, text: quoted.text, urls: quoted.urls } : null,
      urls: tweetUrls(raw),
      media: (((L.extended_entities && L.extended_entities.media) || []).map((m) => m.type)),
      editIds,
    };
  }

  // ==========================================================================
  // 6. CONTRACT ADDRESS DETECTION (EVM + Solana base58, known token URLs)
  // ==========================================================================

  const B58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  const B58_MAP = new Map(Array.from(B58_ALPHABET).map((c, i) => [c, i]));
  const EVM_RE = /\b0x[a-fA-F0-9]{40}\b/g;
  const SOL_CANDIDATE_RE = /\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/g;

  /** Base58 (Bitcoin alphabet) to bytes, or null on a bad character. */
  function base58Decode(str) {
    const bytes = [];
    for (const ch of str) {
      const v = B58_MAP.get(ch);
      if (v === undefined) return null;
      let carry = v;
      for (let i = 0; i < bytes.length; i++) {
        carry += bytes[i] * 58;
        bytes[i] = carry & 0xff;
        carry >>= 8;
      }
      while (carry > 0) { bytes.push(carry & 0xff); carry >>= 8; }
    }
    for (const ch of str) { if (ch === '1') bytes.push(0); else break; }
    return Uint8Array.from(bytes.reverse());
  }

  /** A Solana public key: base58 that decodes to exactly 32 bytes, not all letters or all digits. */
  function isSolanaAddress(s) {
    if (!s || s.length < 32 || s.length > 44) return false;
    if ((/^[A-Za-z]+$/.test(s) && !s.endsWith('pump')) || /^\d+$/.test(s)) return false; // pump.fun mints may be all letters
    const bytes = base58Decode(s);
    return !!bytes && bytes.length === 32;
  }
  const isEvmAddress = (s) => /^0x[a-fA-F0-9]{40}$/.test(s || '');

  /** Dedupe key: EVM addresses are case-insensitive, Solana ones are not. */
  const caKey = (address) => (isEvmAddress(address) ? address.toLowerCase() : address);

  const CHAIN_ALIASES = {
    sol: 'solana', solana: 'solana', eth: 'ethereum', ethereum: 'ethereum', base: 'base', bsc: 'bsc', bnb: 'bsc',
    arbitrum: 'arbitrum', arb: 'arbitrum', polygon: 'polygon', matic: 'polygon', avalanche: 'avalanche', avax: 'avalanche',
    optimism: 'optimism', op: 'optimism', blast: 'blast', linea: 'linea', sonic: 'sonic', abstract: 'abstract',
  };
  const chainName = (s) => CHAIN_ALIASES[String(s || '').toLowerCase()] || String(s || '').toLowerCase() || null;

  /**
   * Known token pages. `path` is matched against the URL path (case kept,
   * because base58 is case-sensitive); `chain` is fixed or read from a group.
   */
  const URL_RULES = [
    { host: 'pump.fun', path: /^\/(?:coin\/|advanced\/coin\/)?([1-9A-HJ-NP-Za-km-z]{32,44})(?:[/?#]|$)/, chain: 'solana', via: 'pump.fun', pumpfun: true },
    { host: 'dexscreener.com', path: /^\/([a-z0-9-]+)\/(0x[a-fA-F0-9]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})(?:[/?#]|$)/, chainGroup: 1, addrGroup: 2, via: 'dexscreener', pair: true },
    { host: 'birdeye.so', path: /^\/token\/(0x[a-fA-F0-9]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})(?:[/?#]|$)/, chain: 'solana', chainParam: 'chain', via: 'birdeye' },
    { host: 'solscan.io', path: /^\/token\/([1-9A-HJ-NP-Za-km-z]{32,44})(?:[/?#]|$)/, chain: 'solana', via: 'solscan' },
    { host: 'gmgn.ai', path: /^\/([a-z]+)\/token\/(?:[A-Za-z0-9]+_)?(0x[a-fA-F0-9]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})(?:[/?#]|$)/, chainGroup: 1, addrGroup: 2, via: 'gmgn' },
    { host: 'photon-sol.tinyastro.io', path: /^\/[^/]+\/lp\/([1-9A-HJ-NP-Za-km-z]{32,44})(?:[/?#]|$)/, chain: 'solana', via: 'photon', pair: true },
    { host: 'jup.ag', path: /^\/swap\/[^/?#]*-([1-9A-HJ-NP-Za-km-z]{32,44})(?:[/?#]|$)/, chain: 'solana', via: 'jupiter' },
    { host: 'etherscan.io', path: /^\/token\/(0x[a-fA-F0-9]{40})/, chain: 'ethereum', via: 'etherscan' },
    { host: 'basescan.org', path: /^\/token\/(0x[a-fA-F0-9]{40})/, chain: 'base', via: 'basescan' },
    { host: 'bscscan.com', path: /^\/token\/(0x[a-fA-F0-9]{40})/, chain: 'bsc', via: 'bscscan' },
  ];

  /** Known token-site links inside free text, with or without https://. */
  // The lookbehind keeps "notpump.fun/coin/..." from reading as a pump.fun link.
  const TEXT_LINK_RE = new RegExp('(?<![\\w.-])(?:https?://)?(?:www\\.)?(?:' + URL_RULES.map((r) => r.host.replace(/\./g, '\\.')).join('|') + ')/[^\\s"\'<>]+', 'gi');

  /**
   * Find contract addresses in a list of parts.
   * @param {Array<{kind: 'text'|'url', value: string, source: string}>} parts
   *   source says where the part came from: 'post', 'post_link', 'bio', 'name', 'profile_link', ...
   * @returns {Array<{address, chain, pumpfun, source, via}>} one entry per address, first source wins
   */
  function detectAddresses(parts) {
    const found = new Map();
    // pairHint: the address came from a DexScreener or Photon link, which usually names the
    // trading pair or pool, not the token. Seen any other way, it is the token itself.
    const add = (address, chain, source, via, pumpfunHint, pairHint) => {
      const valid = address.startsWith('0x') ? isEvmAddress(address) : isSolanaAddress(address);
      if (!valid) return;
      const key = caKey(address);
      const isSol = !address.startsWith('0x');
      const resolvedChain = isSol ? (chain && chain !== 'evm' && chain !== 'solana' ? chain : 'solana') : (chain || 'evm');
      const pumpfun = isSol && (address.endsWith('pump') || !!pumpfunHint);
      const prev = found.get(key);
      if (prev) {
        if (prev.chain === 'evm' && resolvedChain !== 'evm') prev.chain = resolvedChain;
        if (pumpfun) prev.pumpfun = true;
        if (!prev.via && via) prev.via = via;
        if (!pairHint) prev.maybePair = false;
        return;
      }
      found.set(key, { address, chain: resolvedChain, pumpfun, source, via: via || '', maybePair: !!pairHint && !pumpfun });
    };
    const applyUrlRules = (value, source) => {
      let matched = false;
      try {
        const u = new URL(/^https?:\/\//i.test(value) ? value : 'https://' + value);
        const host = u.hostname.toLowerCase().replace(/^www\./, '');
        for (const rule of URL_RULES) {
          if (host !== rule.host) continue;
          const m = u.pathname.match(rule.path);
          if (!m) continue;
          const addr = m[rule.addrGroup || 1];
          let chain = rule.chainGroup ? chainName(m[rule.chainGroup]) : rule.chain;
          if (rule.chainParam && u.searchParams.get(rule.chainParam)) chain = chainName(u.searchParams.get(rule.chainParam));
          add(addr, chain, source, rule.via, rule.pumpfun, rule.pair);
          matched = true;
        }
      } catch (e) { /* not a URL: still scanned as text */ }
      return matched;
    };
    for (const part of parts || []) {
      const value = String((part && part.value) || '');
      if (!value) continue;
      // A link a rule understood is fully read by that rule: scanning it again as plain
      // text would lose what the rule knows (chain, pump.fun, that it names a pair).
      if (part.kind === 'url' && applyUrlRules(value, part.source)) continue;
      // Token links written inside a text (bio, long post) get the same rules first,
      // so their chain and pump.fun hints win over the plain text scan below.
      let rest = value;
      for (const m of value.matchAll(TEXT_LINK_RE)) if (applyUrlRules(m[0], part.source)) rest = rest.replace(m[0], ' ');
      for (const m of rest.matchAll(EVM_RE)) add(m[0], 'evm', part.source, '', false);
      for (const m of rest.matchAll(SOL_CANDIDATE_RE)) add(m[0], 'solana', part.source, '', false);
    }
    return Array.from(found.values());
  }

  /** Address parts of a normalized post: text, links, and the quoted or reposted post. */
  function tweetAddressParts(t) {
    const parts = [{ kind: 'text', value: t.text, source: 'post' }];
    for (const u of t.urls || []) parts.push({ kind: 'url', value: u, source: 'post_link' });
    for (const inner of [t.quoted, t.retweetOf]) {
      if (!inner) continue;
      parts.push({ kind: 'text', value: inner.text, source: inner === t.quoted ? 'quoted_post' : 'reposted_post' });
      for (const u of inner.urls || []) parts.push({ kind: 'url', value: u, source: 'post_link' });
    }
    return parts;
  }

  function profileAddressParts(user) {
    if (!user) return [];
    return [
      { kind: 'text', value: user.name || '', source: 'name' },
      { kind: 'text', value: user.bio || '', source: 'bio' },
      { kind: 'url', value: user.url || '', source: 'profile_link' },
    ];
  }

  // ==========================================================================
  // 7. ADDRESS REGISTRY AND FILTERS (pure helpers)
  // ==========================================================================
  // Every address ever seen is kept in a registry keyed by caKey(address):
  // first sighting (time, author, post), which watch targets mentioned it,
  // how many posts, whether it alerted, and why not (baseline or a filter).
  // An address alerts once: the first time it is seen outside a baseline
  // visit by an author who passes the filters.

  const lowerList = (arr) => (Array.isArray(arr) ? arr : String(arr || '').split(/[\s,]+/)).map((x) => cleanHandle(x).toLowerCase()).filter(Boolean);

  function accountAgeDays(createdAt, nowMs) {
    const t = Date.parse(createdAt || '');
    return Number.isFinite(t) ? Math.floor(((nowMs || Date.now()) - t) / 86400000) : null;
  }

  /**
   * Why a sighting may not alert, or '' when it may.
   * @param {object} a    detected address { address, chain, pumpfun }
   * @param {object} ctx  { post: normalized post | null, author: parsed user }
   * @param {object} s    settings
   */
  function filterReason(a, ctx, s, nowMs) {
    const now = nowMs || Date.now();
    const author = ctx.author || {};
    const handle = String(author.handle || '').toLowerCase();
    if (s.pumpfunOnly && !a.pumpfun) return 'not a pump.fun address';
    if (ctx.post && s.ignoreReplies && ctx.post.kind === 'reply') return 'posted in a reply';
    if (ctx.post && s.maxPostAgeMinutes > 0 && ctx.post.createdAt && now - Date.parse(ctx.post.createdAt) > s.maxPostAgeMinutes * 60000) return 'post is older than ' + s.maxPostAgeMinutes + ' min';
    const allow = lowerList(s.authorAllowlist);
    if (allow.length && !allow.includes(handle)) return `@${handle || '?'} is not on the allowlist`;
    if (lowerList(s.authorDenylist).includes(handle)) return `@${handle} is on the denylist`;
    if (s.minAuthorFollowers > 0 && isNum(author.followers) && author.followers < s.minAuthorFollowers) return `@${handle} has ${author.followers} followers`;
    const age = accountAgeDays(author.createdAt, now);
    if (s.minAccountAgeDays > 0 && age !== null && age < s.minAccountAgeDays) return `@${handle} account is ${age} days old`;
    return '';
  }

  /**
   * Record one sighting in the registry and decide whether it alerts.
   * @returns {{rec: object, alert: boolean, isNew: boolean}}
   */
  function recordSighting(registry, a, ctx, s, nowMs) {
    const key = caKey(a.address);
    const nowIsoStr = new Date(nowMs || Date.now()).toISOString();
    let rec = registry[key];
    const isNew = !rec;
    if (!rec) {
      rec = registry[key] = {
        address: a.address, chain: a.chain, pumpfun: !!a.pumpfun,
        firstSeen: nowIsoStr, lastSeen: nowIsoStr,
        firstUrl: ctx.url || '', firstSource: a.source, firstVia: a.via || '',
        firstAuthor: ctx.author ? { id: ctx.author.id || '', handle: ctx.author.handle || '', name: ctx.author.name || '', followers: isNum(ctx.author.followers) ? ctx.author.followers : null, verified: ctx.author.verified === true, createdAt: ctx.author.createdAt || null } : null,
        sources: [], authors: [], posts: 0, postIds: [],
        baseline: !!ctx.baseline, alerted: false, alertedAt: null, filtered: '',
      };
    }
    rec.lastSeen = nowIsoStr;
    if (a.pumpfun) rec.pumpfun = true;
    if (rec.chain === 'evm' && a.chain !== 'evm') rec.chain = a.chain;
    if (ctx.target && !rec.sources.includes(ctx.target)) rec.sources.push(ctx.target);
    const h = ctx.author && ctx.author.handle;
    if (h && !rec.authors.includes(h)) rec.authors.push(h);
    if (ctx.post) {
      if (!Array.isArray(rec.postIds)) rec.postIds = [];
      if (!rec.postIds.includes(ctx.post.id)) {
        rec.postIds.push(ctx.post.id);
        if (rec.postIds.length > 50) rec.postIds.shift();
        rec.posts++;
      }
    }
    if (rec.alerted || rec.baseline) return { rec, alert: false, isNew };
    const why = filterReason(a, ctx, s, nowMs);
    if (why) { rec.filtered = why; return { rec, alert: false, isNew }; }
    rec.filtered = '';
    rec.alerted = true;
    rec.alertedAt = nowIsoStr;
    return { rec, alert: true, isNew };
  }

  /** The alert event for an address (the hub adds id, ts, script, severity). */
  function addressEvent(a, ctx, rec, nowMs) {
    const author = ctx.author || {};
    const chainLabel = a.chain === 'evm' ? 'EVM' : a.chain.charAt(0).toUpperCase() + a.chain.slice(1);
    return {
      type: 'ca_detected',
      severity: 'urgent',
      account: { id: author.id || '', handle: author.handle || '', name: author.name || '' },
      title: `New ${chainLabel} address${a.pumpfun ? ' (pump.fun)' : ''} from @${author.handle || '?'}`,
      text: a.address,
      url: ctx.url || '',
      data: {
        address: a.address, chain: a.chain, pumpfun: !!a.pumpfun, where: a.source, via: a.via || '',
        target: ctx.target, targetKind: ctx.targetKind,
        author: {
          id: author.id || '', handle: author.handle || '', name: author.name || '',
          followers: isNum(author.followers) ? author.followers : null,
          verified: author.verified === true,
          createdAt: author.createdAt || null,
          accountAgeDays: accountAgeDays(author.createdAt, nowMs),
        },
        postId: ctx.post ? ctx.post.id : null,
        postUrl: ctx.post ? ctx.post.url : null,
        postText: ctx.post ? clip(ctx.post.text, 500) : null,
        postedAt: ctx.post ? ctx.post.createdAt : null,
        postKind: ctx.post ? ctx.post.kind : null,
        firstSeen: rec.firstSeen,
        mentions: rec.sources.length,
        posts: rec.posts,
      },
      ca: { address: a.address, chain: a.chain, source: a.source, pumpfun: !!a.pumpfun, maybePair: !!a.maybePair },
    };
  }

  // ==========================================================================
  // 8. ALERT HUB + RELAY
  // ==========================================================================
  // createAlertHub({ script, getSettings, ui }) returns
  //   { emit(raw), log, markRead(), clear(), relay: { connect, reconnect, state }, prime(), destroy() }
  //
  // emit() finishes an event (id, ts, script, severity), stores it (cap
  // MAX_EVENTS), and unless the type is switched off sends it to: the panel
  // feed, a toast, a beep, a desktop notification, the tab title, the relay
  // window (which forwards to your webhooks). Quiet hours mute everything
  // except the feed (and urgent alerts when allowUrgent is on).
  //
  // ui adapter: { feedChanged(), toast(ev), relayChanged(state) }

  function createAlertHub({ script, getSettings, ui }) {
    const hub = {
      log: loadJson('events', []) || [],
      unread: 0,
      audio: null,
      saveTimer: null,
      relay: { win: null, wanted: !!loadJson('relay', {}).wanted, acked: false, silent: false, lastAck: 0, helloTimer: null },
    };
    if (!Array.isArray(hub.log)) hub.log = [];

    const persist = () => {
      clearTimeout(hub.saveTimer);
      hub.saveTimer = setTimeout(() => {
        // Only the newest MAX_SAVED_EVENTS go to localStorage, which x.com's own data shares; a
        // full quota shrinks that copy, never the log in memory (exports still have everything).
        const saved = hub.log.slice(0, MAX_SAVED_EVENTS);
        saveJson('events', saved, () => { saved.length = Math.floor(saved.length / 2); });
      }, 800);
    };

    function inQuietHours(s) {
      const q = s.quietHours || {};
      if (!q.enabled) return false;
      const toMin = (hhmm) => { const m = String(hhmm || '').match(/^(\d{1,2}):(\d{2})$/); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
      const a = toMin(q.start);
      const b = toMin(q.end);
      if (a === null || b === null || a === b) return false;
      const d = new Date();
      const n = d.getHours() * 60 + d.getMinutes();
      return a < b ? n >= a && n < b : n >= a || n < b;
    }

    // ── Sound: WebAudio beeps, a different pattern per severity ──
    function prime() {
      try {
        if (!hub.audio) {
          const Ctx = window.AudioContext || window.webkitAudioContext;
          if (Ctx) hub.audio = new Ctx();
        }
        if (hub.audio && hub.audio.state === 'suspended') hub.audio.resume();
      } catch (e) { /* no audio */ }
    }
    function beep(severity) {
      const ctx = hub.audio;
      if (!ctx) return;
      const patterns = {
        info: [[660, 0, 0.12]],
        notable: [[880, 0, 0.12], [880, 0.18, 0.12]],
        urgent: [[988, 0, 0.1], [1319, 0.13, 0.1], [1760, 0.26, 0.18], [1319, 0.5, 0.1], [1760, 0.63, 0.22]],
      };
      try {
        const t0 = ctx.currentTime + 0.02;
        for (const [freq, at, dur] of patterns[severity] || patterns.info) {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = severity === 'urgent' ? 'square' : 'sine';
          osc.frequency.value = freq;
          gain.gain.setValueAtTime(0.0001, t0 + at);
          gain.gain.exponentialRampToValueAtTime(severity === 'urgent' ? 0.12 : 0.2, t0 + at + 0.01);
          gain.gain.exponentialRampToValueAtTime(0.0001, t0 + at + dur);
          osc.connect(gain).connect(ctx.destination);
          osc.start(t0 + at);
          osc.stop(t0 + at + dur + 0.02);
        }
      } catch (e) { /* audio blocked */ }
    }

    // ── Desktop notification ──
    function requestDesktopPermission() {
      try {
        if (typeof Notification !== 'undefined' && Notification.permission === 'default') Notification.requestPermission();
      } catch (e) { /* not supported */ }
    }
    function desktop(ev) {
      try {
        if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
        const n = new Notification(`${ev.severity === 'urgent' ? '🚨 ' : ''}@${ev.account.handle}: ${ev.title}`, {
          body: clip(ev.text, 180),
          tag: ev.id,
          requireInteraction: ev.severity === 'urgent',
        });
        n.onclick = () => { try { window.focus(); const u = safeUrl(ev.url); if (u) window.open(u, '_blank', 'noopener'); n.close(); } catch (e) { /* ignore */ } };
      } catch (e) { /* not supported */ }
    }

    // ── Tab title: "[3] Home / X" while there are unread alerts ──
    const TITLE_RE = /^\[\d+\] /;
    function applyTitle() {
      const base = document.title.replace(TITLE_RE, '');
      const want = hub.unread ? `[${hub.unread}] ${base}` : base;
      if (document.title !== want) document.title = want;
    }
    let titleObserver = null;
    try {
      const titleEl = document.querySelector('title');
      if (titleEl) {
        titleObserver = new MutationObserver(() => { if (hub.unread && !TITLE_RE.test(document.title)) applyTitle(); });
        titleObserver.observe(titleEl, { childList: true, characterData: true, subtree: true });
      }
    } catch (e) { /* title stays as X sets it */ }
    function markRead() { hub.unread = 0; applyTitle(); }

    // ── Relay window (https://xactions.app/relay) ──
    function relayState() {
      const r = hub.relay;
      let open;
      try { open = !!(r.win && !r.win.closed); } catch (e) { open = false; }
      if (open && r.acked) return 'connected';
      if (open) return r.silent ? 'silent' : 'waiting';
      return r.wanted ? 'lost' : 'off';
    }
    const relayChanged = () => { if (ui && ui.relayChanged) ui.relayChanged(relayState()); };
    function relayPost(msg) {
      try {
        if (hub.relay.win && !hub.relay.win.closed) { hub.relay.win.postMessage(msg, RELAY_ORIGIN); return true; }
      } catch (e) { /* window gone */ }
      return false;
    }
    function startHello() {
      clearInterval(hub.relay.helloTimer);
      hub.relay.silent = false;
      let tries = 0;
      hub.relay.helloTimer = setInterval(() => {
        tries++;
        if (hub.relay.acked || tries > 20) {
          clearInterval(hub.relay.helloTimer);
          if (!hub.relay.acked) {
            hub.relay.silent = true;
            warn('The relay window opened but never answered. If it shows a page, the browser may have cut the link between the two windows; alerts still show here.');
          }
          relayChanged();
          return;
        }
        relayPost({ source: 'xactions', v: 1, kind: 'hello', script });
      }, 1000);
    }
    /** Must run inside a click handler, or the browser blocks the popup. */
    function relayConnect() {
      hub.relay.wanted = true;
      hub.relay.acked = false;
      saveJson('relay', { wanted: true });
      hub.relay.win = window.open(RELAY_URL, RELAY_WINDOW_NAME);
      startHello();
      relayChanged();
    }
    /** Reacquire an already open relay window without reloading it (click handler too). */
    function relayReconnect() {
      const w = window.open('', RELAY_WINDOW_NAME);
      if (!w) return relayChanged();
      let blank;
      try { blank = w.location.href === 'about:blank'; } catch (e) { blank = false; } // cross-origin = the relay page
      if (blank) w.location.href = RELAY_URL;
      hub.relay.win = w;
      hub.relay.wanted = true;
      hub.relay.acked = false;
      saveJson('relay', { wanted: true });
      startHello();
      relayChanged();
    }
    function relayDisconnect() {
      hub.relay.wanted = false;
      hub.relay.win = null;
      hub.relay.acked = false;
      saveJson('relay', { wanted: false });
      relayChanged();
    }
    // The relay answers hello with 'ack' and announces itself with 'ready'
    // every few seconds to its opener, so after a reload of this tab the link
    // comes back on its own as long as the relay window stayed open.
    const onMessage = (e) => {
      if (e.origin !== RELAY_ORIGIN) return;
      const d = e.data;
      if (!d || d.source !== 'xactions-relay' || d.v !== 1) return;
      if (d.kind !== 'ack' && d.kind !== 'ready') return;
      if (!hub.relay.wanted && d.kind === 'ready') return;
      if (e.source && (!hub.relay.win || hub.relay.win.closed)) hub.relay.win = e.source;
      const was = relayState();
      hub.relay.acked = true;
      hub.relay.lastAck = Date.now();
      if (relayState() !== was) relayChanged();
    };
    window.addEventListener('message', onMessage);

    function finalize(raw) {
      const s = getSettings();
      const ev = {
        id: `${script}-${randomId()}`,
        ts: nowIso(),
        script,
        type: raw.type,
        severity: SEVERITIES.includes((s.severity || {})[raw.type]) ? s.severity[raw.type] : (raw.severity || 'info'),
        account: raw.account || { id: '', handle: '', name: '' },
        title: raw.title || raw.type,
        text: raw.text || '',
        url: raw.url || '',
        data: raw.data || {},
      };
      if (raw.ca) ev.ca = raw.ca;
      return ev;
    }

    /** Record and deliver one event. Returns the event, or null when its type is off. */
    function emit(raw) {
      const s = getSettings();
      if (s.events && s.events[raw.type] === false) return null;
      const ev = finalize(raw);
      hub.log.unshift(ev);
      if (hub.log.length > MAX_EVENTS) hub.log.length = MAX_EVENTS;
      persist();
      log(`${ev.severity.toUpperCase()} @${ev.account.handle} ${ev.type}: ${ev.title}`, ev.url);
      if (ui && ui.feedChanged) ui.feedChanged();
      const quiet = inQuietHours(s) && !(ev.severity === 'urgent' && s.quietHours && s.quietHours.allowUrgent);
      if (quiet) return ev;
      hub.unread++;
      applyTitle();
      if (s.toast && ui && ui.toast) ui.toast(ev);
      if (s.sound) beep(ev.severity);
      if (s.desktop) desktop(ev);
      relayPost({ source: 'xactions', v: 1, kind: 'alert', script, event: ev });
      return ev;
    }

    function clear() { hub.log = []; persist(); markRead(); if (ui && ui.feedChanged) ui.feedChanged(); }

    function destroy() {
      window.removeEventListener('message', onMessage);
      clearInterval(hub.relay.helloTimer);
      if (titleObserver) titleObserver.disconnect();
      clearTimeout(hub.saveTimer);
      saveJson('events', hub.log.slice(0, MAX_SAVED_EVENTS));
      hub.unread = 0;
      applyTitle();
    }

    return {
      emit,
      clear,
      markRead,
      prime,
      requestDesktopPermission,
      beep,
      destroy,
      get log() { return hub.log; },
      get unread() { return hub.unread; },
      relay: { connect: relayConnect, reconnect: relayReconnect, disconnect: relayDisconnect, state: relayState },
    };
  }

  // ==========================================================================
  // 9. EXPORT (JSON / CSV download)
  // ==========================================================================

  function csvCell(v) {
    let s = v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
    if (/^[=+\-@]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }

  const EVENT_CSV_COLUMNS = ['id', 'ts', 'script', 'type', 'severity', 'account_id', 'account_handle', 'account_name', 'title', 'text', 'url', 'ca_address', 'ca_chain', 'ca_source', 'ca_pumpfun'];
  function eventsToCsv(events) {
    const rows = [EVENT_CSV_COLUMNS.map(csvCell).join(',')];
    for (const e of events) {
      const a = e.account || {};
      const ca = e.ca || {};
      rows.push([e.id, e.ts, e.script, e.type, e.severity, a.id, a.handle, a.name, e.title, e.text, e.url, ca.address, ca.chain, ca.source, ca.pumpfun === undefined ? '' : ca.pumpfun].map(csvCell).join(','));
    }
    return rows.join('\r\n');
  }

  function downloadFile(content, ext, mime) {
    const day = new Date().toISOString().slice(0, 10);
    const blob = new Blob([content], { type: mime });
    const href = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = href;
    anchor.download = `xactions-${SCRIPT_ID}-${day}.${ext}`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(href), 5000);
  }

  const ADDRESS_CSV_COLUMNS = ['address', 'chain', 'pumpfun', 'first_seen', 'first_author', 'first_author_followers', 'first_url', 'first_source', 'sources', 'mentions', 'posts', 'alerted', 'baseline', 'filtered'];
  function addressesToCsv(list) {
    const rows = [ADDRESS_CSV_COLUMNS.map(csvCell).join(',')];
    for (const r of list) {
      const fa = r.firstAuthor || {};
      rows.push([r.address, r.chain, r.pumpfun, r.firstSeen, fa.handle, fa.followers, r.firstUrl, r.firstSource, (r.sources || []).join(' | '), (r.sources || []).length, r.posts, r.alerted, r.baseline, r.filtered].map(csvCell).join(','));
    }
    return rows.join('\r\n');
  }

  // ==========================================================================
  // 10. TARGETS: accounts (@handle) and live searches (anything else)
  // ==========================================================================

  function parseTargetLine(line) {
    let s = String(line || '').trim();
    if (!s || s.startsWith('//')) return null;
    let enabled = true;
    if (s.startsWith('!')) { enabled = false; s = s.slice(1).trim(); }
    if (!s) return null;
    const isAccount = /^@[A-Za-z0-9_]{1,15}$/.test(s) || /^(?:https?:\/\/)?(?:www\.)?(?:x|twitter)\.com\/[A-Za-z0-9_]{1,15}\/?$/i.test(s);
    if (isAccount) return { kind: 'account', handle: cleanHandle(s), query: '', enabled };
    return { kind: 'search', handle: '', query: s.replace(/\s+/g, ' '), enabled };
  }
  const targetLabel = (t) => (t.kind === 'account' ? '@' + t.handle : 'search: ' + t.query);
  const targetLine = (t) => `${t.enabled ? '' : '!'}${t.kind === 'account' ? '@' + t.handle : t.query}`;
  const targetId = (t) => (t.kind === 'account' ? 'a:' + t.handle.toLowerCase() : 's:' + t.query.toLowerCase());

  function mergeTargets(current, parsed) {
    const old = new Map(current.map((t) => [targetId(t), t]));
    const out = [];
    const seen = new Set();
    for (const p of parsed) {
      const id = targetId(p);
      if (seen.has(id)) continue;
      seen.add(id);
      const prev = old.get(id);
      out.push(Object.assign({ key: prev ? prev.key : 't-' + randomId(), userId: prev ? prev.userId || '' : '' }, p));
    }
    return out;
  }

  const sameQuery = (a, b) => String(a || '').replace(/\s+/g, ' ').trim().toLowerCase() === String(b || '').replace(/\s+/g, ' ').trim().toLowerCase();

  // ==========================================================================
  // 11. STATE
  // ==========================================================================

  let settings = loadSettings();
  let targets = loadJson('targets', null);
  if (!Array.isArray(targets)) targets = mergeTargets([], (CONFIG.targets || []).map(parseTargetLine).filter(Boolean));
  const registry = loadJson('addresses', {}) || {};
  let tstate = loadJson('targetState', {}) || {};
  const seenPosts = new Set(loadJson('seenPosts', []) || []);
  const status = {}; // key -> { lastChecked, state, error, mode, found }

  const run = { running: false, token: 0, cycle: 0, nav: null, backoffLevel: 0, nextAt: 0, phase: 'stopped', modeNote: '' };

  const saveTargets = () => saveJson('targets', targets);
  const saveSettings = () => saveJson('settings', settings);
  const saveTstate = () => saveJson('targetState', tstate);
  const saveSeen = () => {
    const arr = Array.from(seenPosts);
    const keep = arr.slice(Math.max(0, arr.length - MAX_SEEN_POSTS));
    if (keep.length < arr.length) { seenPosts.clear(); keep.forEach((x) => seenPosts.add(x)); }
    saveJson('seenPosts', keep, () => { const half = keep.slice(Math.floor(keep.length / 2)); seenPosts.clear(); half.forEach((x) => seenPosts.add(x)); keep.length = 0; half.forEach((x) => keep.push(x)); });
  };
  const saveRegistry = () => {
    const keys = Object.keys(registry);
    if (keys.length > MAX_ADDRESSES) {
      keys.sort((a, b) => String(registry[a].lastSeen).localeCompare(String(registry[b].lastSeen)))
        .slice(0, keys.length - MAX_ADDRESSES).forEach((k) => delete registry[k]);
    }
    saveJson('addresses', registry);
  };

  function ignoreSet() {
    const list = Array.isArray(settings.ignoreAddresses) ? settings.ignoreAddresses : String(settings.ignoreAddresses || '').split(/[\s,]+/);
    return new Set(list.map((x) => String(x).trim()).filter(Boolean).map(caKey));
  }

  /** Cycle length: minCycleSeconds, stretched for long lists. */
  function cycleSeconds() {
    const n = targets.filter((t) => t.enabled).length;
    return Math.max(10, Number(settings.minCycleSeconds) || 30, n * (Number(settings.secondsPerTarget) || 0));
  }

  /** Page loads per 15 minutes, and a warning when that looks like too much. */
  function rateEstimate() {
    const on = targets.filter((t) => t.enabled);
    const searches = on.filter((t) => t.kind === 'search').length;
    const accounts = on.length - searches;
    const perWindow = 900 / cycleSeconds();
    const searchLoads = Math.round(searches * perWindow);
    const profileLoads = Math.round(accounts * perWindow);
    let warning = '';
    if (searchLoads > 50) warning = `About ${searchLoads} searches per 15 min. X tends to rate limit searches sooner than profiles: use fewer searches (combine them with OR) or a longer cycle.`;
    else if (searchLoads + profileLoads > 250) warning = `About ${searchLoads + profileLoads} page loads per 15 min. That is a lot for one account; expect rate limits. Raise the cycle time or shorten the list.`;
    return { searches, accounts, searchLoads, profileLoads, warning };
  }

  // ==========================================================================
  // 12. PANEL (Shadow DOM, draggable, collapsible)
  // ==========================================================================

  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (k === 'checked' || k === 'value' || k === 'disabled' || k === 'selected') el[k] = v;
      else el.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of children.flat()) {
      if (c === null || c === undefined || c === false) continue;
      el.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
    }
    return el;
  }

  const PANEL_CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }
    .panel { position: fixed; z-index: 2147483000; width: 420px; max-height: 84vh; display: flex; flex-direction: column;
      background: #0f1419; color: #e7e9ea; border: 1px solid #2f3336; border-radius: 14px; box-shadow: 0 12px 40px rgba(0,0,0,.55); font-size: 12.5px; }
    .head { display: flex; align-items: center; gap: 8px; padding: 9px 12px; cursor: move; border-bottom: 1px solid #2f3336; user-select: none; }
    .head .title { font-weight: 700; font-size: 14px; flex: 1; }
    .dot { width: 9px; height: 9px; border-radius: 50%; background: #71767b; }
    .dot.on { background: #00ba7c; } .dot.warn { background: #ffad1f; }
    .badge { background: #f4212e; color: #fff; border-radius: 9px; padding: 0 6px; font-size: 11px; font-weight: 700; }
    .icon { background: none; border: 0; color: #71767b; cursor: pointer; font-size: 15px; padding: 2px 5px; }
    .icon:hover { color: #e7e9ea; }
    .body { overflow-y: auto; padding: 10px 12px 12px; }
    .collapsed .body { display: none; }
    .row { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; margin: 6px 0; }
    button.b { background: #1d9bf0; color: #fff; border: 0; border-radius: 999px; padding: 6px 12px; font-weight: 700; cursor: pointer; font-size: 12px; }
    button.b:hover { background: #1a8cd8; } button.b.ghost { background: #202327; color: #e7e9ea; border: 1px solid #2f3336; }
    button.b.red { background: #f4212e; } button.b:disabled { opacity: .5; cursor: default; }
    .muted { color: #71767b; } .small { font-size: 11px; }
    .status { padding: 6px 8px; background: #16181c; border-radius: 8px; margin: 6px 0; line-height: 1.45; }
    .note { padding: 6px 8px; background: #2a1f00; border: 1px solid #5c4400; color: #ffd36b; border-radius: 8px; margin: 6px 0; }
    details { border-top: 1px solid #2f3336; padding: 6px 0; }
    summary { cursor: pointer; font-weight: 700; padding: 3px 0; }
    textarea, input[type=text], input[type=number] { background: #000; color: #e7e9ea; border: 1px solid #2f3336; border-radius: 6px; padding: 5px 6px; font-size: 12px; }
    textarea { width: 100%; min-height: 80px; font-family: ui-monospace, Menlo, Consolas, monospace; resize: vertical; }
    input[type=number] { width: 70px; }
    select { background: #000; color: #e7e9ea; border: 1px solid #2f3336; border-radius: 6px; padding: 4px; }
    label { display: inline-flex; align-items: center; gap: 4px; cursor: pointer; }
    table { width: 100%; border-collapse: collapse; font-size: 11.5px; }
    td, th { text-align: left; padding: 3px 4px; border-bottom: 1px solid #202327; vertical-align: top; }
    th { color: #71767b; font-weight: 600; }
    .ok { color: #00ba7c; } .bad { color: #f4212e; }
    a { color: #1d9bf0; text-decoration: none; } a:hover { text-decoration: underline; }
    .cards { list-style: none; margin: 6px 0 0; padding: 0; }
    .card { border: 1px solid #2f3336; border-left: 4px solid #f4212e; border-radius: 10px; padding: 8px 10px; margin: 0 0 8px; background: #16181c; }
    .card.known { border-left-color: #71767b; opacity: .75; }
    .card .addr { font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 13px; word-break: break-all; font-weight: 700; margin: 4px 0; }
    .card .meta { color: #8b98a5; font-size: 11.5px; }
    .chip { display: inline-block; border-radius: 999px; padding: 0 7px; font-size: 10.5px; font-weight: 700; background: #202327; color: #e7e9ea; margin-right: 4px; }
    .chip.pump { background: #00ba7c; color: #001b10; } .chip.sol { background: #5b3df5; color: #fff; } .chip.evm { background: #3a4a5c; color: #fff; }
    .bigcopy { background: #00ba7c; color: #001b10; border: 0; border-radius: 8px; padding: 7px 14px; font-weight: 800; font-size: 13px; cursor: pointer; }
    .bigcopy:hover { background: #00a36d; }
    .acts { margin-top: 6px; display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
    .copy { background: #00ba7c; color: #001b10; border: 0; border-radius: 6px; padding: 2px 8px; font-weight: 700; cursor: pointer; font-size: 11px; }
    .toasts { position: fixed; right: 16px; bottom: 16px; z-index: 2147483001; display: flex; flex-direction: column; gap: 8px; width: 380px; }
    .toast { background: #16181c; border: 1px solid #2f3336; border-left: 5px solid #f4212e; border-radius: 10px; padding: 10px 12px; box-shadow: 0 8px 28px rgba(0,0,0,.5); color: #e7e9ea; }
    .toast .t { font-weight: 700; } .toast .addr { font-family: ui-monospace, Menlo, Consolas, monospace; word-break: break-all; font-size: 13px; margin: 4px 0; }
    .toast .x { color: #c4c9cc; margin-top: 2px; word-break: break-word; }
  `;

  const ui = {
    host: null, root: null, els: {}, showKnown: false,
    feedChanged() { renderCards(); updateBadge(); },
    toast(ev) { showToast(ev); },
    relayChanged() { renderRelay(); },
  };

  function copyText(text, btn) {
    const done = () => { if (btn) { const old = btn.textContent; btn.textContent = 'Copied'; setTimeout(() => { btn.textContent = old; }, 1200); } };
    const fallback = () => {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); done(); } catch (e) { warn('copy failed', e); }
      ta.remove();
    };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, fallback);
      else fallback();
    } catch (e) { fallback(); }
  }

  /** Action links for an address (opened by the user; nothing here trades). */
  function caLinks(ca) {
    const a = encodeURIComponent(ca.address);
    const links = [['DexScreener', `https://dexscreener.com/search?q=${a}`]];
    if (ca.chain === 'solana') {
      if (ca.pumpfun) links.push(['pump.fun', `https://pump.fun/coin/${a}`]);
      links.push(['Solscan', `https://solscan.io/token/${a}`]);
    } else if (ca.chain === 'base') links.push(['Basescan', `https://basescan.org/token/${a}`]);
    else if (ca.chain === 'bsc') links.push(['BscScan', `https://bscscan.com/token/${a}`]);
    else links.push(['Etherscan', `https://etherscan.io/token/${a}`]);
    return links;
  }

  function chainChips(rec) {
    const chips = [h('span', { class: 'chip ' + (rec.chain === 'solana' ? 'sol' : 'evm'), text: rec.chain })];
    if (rec.pumpfun) chips.push(h('span', { class: 'chip pump', text: 'pump.fun' }));
    return chips;
  }

  function authorLine(a) {
    if (!a) return '';
    const bits = ['@' + (a.handle || '?')];
    if (a.verified) bits.push('verified');
    if (isNum(a.followers)) bits.push(a.followers.toLocaleString() + ' followers');
    const age = accountAgeDays(a.createdAt);
    if (age !== null) bits.push(age + ' days old');
    return bits.join(', ');
  }

  function addressActions(rec, postUrl) {
    const acts = h('div', { class: 'acts' },
      h('button', { class: 'bigcopy', text: 'Copy', onclick: (e) => { e.stopPropagation(); copyText(rec.address, e.currentTarget); } }));
    const u = safeUrl(postUrl);
    if (u) acts.appendChild(h('a', { href: u, target: '_blank', rel: 'noopener noreferrer', text: 'Post' }));
    for (const [label, href] of caLinks(rec)) acts.appendChild(h('a', { href, target: '_blank', rel: 'noopener noreferrer', text: label }));
    return acts;
  }

  function showToast(ev) {
    if (!ui.els.toasts) return;
    const rec = ev.ca ? Object.assign({}, ev.ca) : null;
    const el = h('div', { class: 'toast' },
      h('div', { class: 't', text: ev.title }),
      rec ? h('div', { class: 'addr', text: rec.address }) : null,
      h('div', { class: 'x', text: ev.data && ev.data.author ? authorLine(ev.data.author) : clip(ev.text, 160) }),
      ev.data && ev.data.postText ? h('div', { class: 'x', text: clip(ev.data.postText, 140) }) : null,
      rec ? addressActions(rec, ev.url) : null,
      h('div', { class: 'row' }, h('button', { class: 'b ghost', text: 'Dismiss', onclick: () => el.remove() })));
    ui.els.toasts.prepend(el);
    while (ui.els.toasts.children.length > 4) ui.els.toasts.lastChild.remove();
    setTimeout(() => el.remove(), ev.severity === 'urgent' ? 60000 : 10000);
  }

  function renderCards() {
    const ul = ui.els.cards;
    if (!ul) return;
    ul.textContent = '';
    const list = Object.values(registry)
      .filter((r) => ui.showKnown || r.alerted)
      .sort((a, b) => String(b.alertedAt || b.firstSeen).localeCompare(String(a.alertedAt || a.firstSeen)))
      .slice(0, 120);
    ui.els.cardCount.textContent = `(${Object.values(registry).filter((r) => r.alerted).length} alerted, ${Object.keys(registry).length} seen)`;
    if (!list.length) {
      ul.appendChild(h('li', { class: 'muted small', text: ui.showKnown ? 'No addresses seen yet.' : 'No new addresses yet. The first visit to each target records what is already there.' }));
      return;
    }
    for (const r of list) {
      const known = !r.alerted;
      ul.appendChild(h('li', { class: 'card' + (known ? ' known' : '') },
        h('div', {}, chainChips(r), h('span', { class: 'muted small', text: `${known ? (r.baseline ? 'known (first visit)' : 'not alerted: ' + (r.filtered || 'filtered')) : 'first seen ' + clockTime(r.firstSeen)}` })),
        h('div', { class: 'addr', text: r.address }),
        h('div', { class: 'meta', text: `by ${authorLine(r.firstAuthor)}` }),
        h('div', { class: 'meta', text: `${r.sources.length} watched source${r.sources.length === 1 ? '' : 's'}: ${r.sources.join(', ')}  |  ${r.posts} post${r.posts === 1 ? '' : 's'}` }),
        addressActions(r, r.firstUrl)));
    }
  }

  function updateBadge() {
    if (!ui.els.badge) return;
    ui.els.badge.textContent = hub.unread ? String(hub.unread) : '';
    ui.els.badge.style.display = hub.unread ? '' : 'none';
  }

  function renderRelay() {
    const b = ui.els.relayBtn;
    if (!b) return;
    const st = hub.relay.state();
    const labels = {
      off: 'Connect relay',
      waiting: 'Relay opened, waiting for it to answer',
      silent: 'Relay not answering, click to retry',
      connected: 'Relay connected',
      lost: 'Relay disconnected, click to reconnect',
    };
    b.textContent = labels[st] || 'Connect relay';
    b.className = st === 'connected' ? 'b' : st === 'lost' || st === 'silent' ? 'b red' : 'b ghost';
  }

  function renderStatus() {
    const els = ui.els;
    if (!els.status) return;
    const est = rateEstimate();
    const parts = [];
    parts.push(run.running ? `Running (${run.nav && run.nav.mode ? run.nav.mode + ' mode' : 'starting'})` : 'Stopped');
    if (run.running) {
      parts.push(`cycle ${run.cycle}`);
      if (run.phase) parts.push(run.phase);
      if (run.nextAt > Date.now()) parts.push(`next in ${Math.ceil((run.nextAt - Date.now()) / 1000)}s`);
    }
    parts.push(`${est.accounts} accounts, ${est.searches} searches, cycle ${cycleSeconds()}s`);
    els.status.textContent = parts.join('  |  ');
    els.dot.className = 'dot' + (run.running ? (run.phase && /rate/i.test(run.phase) ? ' warn' : ' on') : '');
    els.startBtn.disabled = run.running;
    els.stopBtn.disabled = !run.running;
    const notes = [run.modeNote, est.warning].filter(Boolean);
    els.modeNote.style.display = notes.length ? '' : 'none';
    els.modeNote.textContent = notes.join('  ');
    els.targetsSummary.textContent = `Targets (${targets.length})`;

    const tbody = els.statusBody;
    tbody.textContent = '';
    if (!targets.length) tbody.appendChild(h('tr', {}, h('td', { colspan: '4', class: 'muted', text: 'No targets yet.' })));
    for (const t of targets) {
      const st = status[t.key] || {};
      const ts = tstate[t.key] || {};
      const stateText = !t.enabled ? 'paused' : st.state || (ts.baselineDone ? 'ok' : 'not checked');
      const cls = /error|unavailable|rate/i.test(stateText) ? 'bad' : stateText === 'ok' || stateText === 'baseline' ? 'ok' : 'muted';
      const href = t.kind === 'account' ? `https://x.com/${t.handle}` : `https://x.com/search?q=${encodeURIComponent(t.query)}&f=live`;
      tbody.appendChild(h('tr', { title: st.error || '' },
        h('td', {}, h('a', { href, target: '_blank', rel: 'noopener noreferrer', text: clip(targetLabel(t), 40) })),
        h('td', { class: 'muted', text: relTime(st.lastChecked || ts.checkedAt) }),
        h('td', { class: cls, text: st.error ? `${stateText}: ${clip(st.error, 50)}` : stateText }),
        h('td', { class: 'muted', text: st.mode || '' })));
    }
  }

  function buildPanel() {
    const old = document.getElementById('xactions-cawatch-host');
    if (old) old.remove();
    const host = document.createElement('div');
    host.id = 'xactions-cawatch-host';
    document.body.appendChild(host);
    const root = host.attachShadow({ mode: 'open' });
    root.appendChild(h('style', { text: PANEL_CSS }));
    ui.host = host;
    ui.root = root;
    const els = ui.els;
    const pos = loadJson('ui', {}) || {};

    els.badge = h('span', { class: 'badge', style: 'display:none' });
    els.dot = h('span', { class: 'dot' });
    els.status = h('div', { class: 'status' });
    els.modeNote = h('div', { class: 'note', style: 'display:none' });
    els.startBtn = h('button', { class: 'b', text: 'Start', onclick: () => start() });
    els.stopBtn = h('button', { class: 'b ghost', text: 'Stop', onclick: () => stop() });
    els.relayBtn = h('button', { class: 'b ghost', text: 'Connect relay', onclick: onRelayClick });
    els.cards = h('ul', { class: 'cards' });
    els.cardCount = h('span', { class: 'muted' });
    els.statusBody = h('tbody');
    els.targetsSummary = h('summary', { text: 'Targets' });
    els.toasts = h('div', { class: 'toasts' });

    els.targetsArea = h('textarea', { spellcheck: 'false', placeholder: '@alice\npump.fun\nCA\n$TICKER\nfrom:alice OR from:bob' });
    els.targetsArea.value = targets.map(targetLine).join('\n');
    const importInput = h('input', { type: 'file', accept: '.json,.txt', style: 'display:none', onchange: onImportFile });

    const num = (key, min, max) => h('input', { type: 'number', min: String(min), max: String(max), value: String(settings[key]), onchange: (e) => { const v = Number(e.target.value); if (Number.isFinite(v)) { settings[key] = Math.min(max, Math.max(min, v)); saveSettings(); renderStatus(); } } });
    const chk = (key, label) => h('label', {}, h('input', { type: 'checkbox', checked: !!settings[key], onchange: (e) => { settings[key] = e.target.checked; saveSettings(); } }), label);
    const listArea = (key, placeholder) => {
      const ta = h('textarea', { spellcheck: 'false', placeholder, style: 'min-height:46px' });
      ta.value = (Array.isArray(settings[key]) ? settings[key] : []).join('\n');
      ta.addEventListener('change', () => { settings[key] = ta.value.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean); saveSettings(); });
      return ta;
    };

    const panel = h('div', { class: 'panel' + (pos.collapsed ? ' collapsed' : '') },
      h('div', { class: 'head' },
        els.dot,
        h('span', { class: 'title', text: '🎯 CA Watch' }),
        els.badge,
        h('button', { class: 'icon', title: 'Collapse', text: '▁', onclick: () => { panel.classList.toggle('collapsed'); savePos(); } }),
        h('button', { class: 'icon', title: 'Stop and close', text: '✕', onclick: () => destroy() })),
      h('div', { class: 'body' },
        h('div', { class: 'row' }, els.startBtn, els.stopBtn, els.relayBtn),
        els.status,
        els.modeNote,
        h('details', { open: !targets.length },
          els.targetsSummary,
          h('div', { class: 'small muted', text: '@handle watches an account. Any other line is a live search, e.g. pump.fun, CA, $TICKER, from:a OR from:b. Start a line with ! to pause it.' }),
          els.targetsArea,
          h('div', { class: 'row' },
            h('button', { class: 'b', text: 'Save list', onclick: onSaveTargets }),
            h('button', { class: 'b ghost', text: 'Export list', onclick: exportWatchList }),
            h('button', { class: 'b ghost', text: 'Import list', onclick: () => importInput.click() }),
            importInput)),
        h('details', {},
          h('summary', { text: 'Status' }),
          h('table', {}, h('thead', {}, h('tr', {}, h('th', { text: 'Target' }), h('th', { text: 'Checked' }), h('th', { text: 'State' }), h('th', { text: 'Mode' }))), els.statusBody)),
        h('details', {},
          h('summary', { text: 'Filters and settings' }),
          h('div', { class: 'row' }, chk('sound', 'Sound'), chk('desktop', 'Desktop'), chk('toast', 'Toast'), chk('pauseWhenHidden', 'Pause when hidden')),
          h('div', { class: 'row' }, chk('ignoreReplies', 'Ignore replies'), chk('pumpfunOnly', 'pump.fun only'), chk('alertOnFirstVisit', 'Alert on first visit')),
          h('div', { class: 'row' }, 'Min followers', num('minAuthorFollowers', 0, 1e9), 'Min account age', num('minAccountAgeDays', 0, 10000), 'days'),
          h('div', { class: 'row' }, 'Ignore posts older than', num('maxPostAgeMinutes', 0, 100000), 'min (0 = any)'),
          h('div', { class: 'row' }, 'Cycle at least', num('minCycleSeconds', 10, 3600), 's, plus', num('secondsPerTarget', 0, 120), 's per target'),
          h('div', { class: 'row' }, 'Pause', num('targetDelaySeconds', 0, 120), 's + up to', num('jitterSeconds', 0, 60), 's between targets'),
          h('div', { class: 'row' }, 'Mode (next start):', h('select', { onchange: (e) => { settings.mode = e.target.value; saveSettings(); } },
            ['auto', 'frame', 'tab'].map((m) => h('option', { value: m, text: m, selected: settings.mode === m })))),
          h('div', { class: 'small muted', text: 'Only these authors alert (handles, empty = everyone):' }),
          listArea('authorAllowlist', 'alice bob'),
          h('div', { class: 'small muted', text: 'Never alert for these authors:' }),
          listArea('authorDenylist', 'spammer1'),
          h('div', { class: 'small muted', text: 'Addresses that never alert (one per line):' }),
          listArea('ignoreAddresses', 'So11111111111111111111111111111111111111112')),
        h('details', { open: true },
          h('summary', {}, 'Addresses ', els.cardCount),
          h('div', { class: 'row' },
            h('label', {}, h('input', { type: 'checkbox', checked: ui.showKnown, onchange: (e) => { ui.showKnown = e.target.checked; renderCards(); } }), 'Show known and filtered'),
            h('button', { class: 'b ghost', text: 'Export JSON', onclick: () => exportAll('json') }),
            h('button', { class: 'b ghost', text: 'Events CSV', onclick: () => exportAll('csv') }),
            h('button', { class: 'b ghost', text: 'Addresses CSV', onclick: () => exportAll('addresses') }),
            h('button', { class: 'b ghost', text: 'Clear', onclick: onClear })),
          els.cards)));

    root.appendChild(panel);
    root.appendChild(els.toasts);
    ui.panel = panel;

    if (isNum(pos.left) && isNum(pos.top)) {
      panel.style.left = Math.min(window.innerWidth - 80, Math.max(0, pos.left)) + 'px';
      panel.style.top = Math.min(window.innerHeight - 40, Math.max(0, pos.top)) + 'px';
    } else {
      panel.style.right = '18px';
      panel.style.top = '70px';
    }
    panel.addEventListener('mousedown', () => { if (hub.unread) { hub.markRead(); updateBadge(); } });

    const head = panel.querySelector('.head');
    let drag = null;
    head.addEventListener('mousedown', (e) => {
      if (e.target.tagName === 'BUTTON') return;
      const r = panel.getBoundingClientRect();
      drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
      e.preventDefault();
    });
    const onMove = (e) => {
      if (!drag) return;
      panel.style.left = Math.max(0, Math.min(window.innerWidth - 80, e.clientX - drag.dx)) + 'px';
      panel.style.top = Math.max(0, Math.min(window.innerHeight - 40, e.clientY - drag.dy)) + 'px';
      panel.style.right = 'auto';
    };
    const onUp = () => { if (drag) { drag = null; savePos(); } };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
    ui.cleanupDrag = () => { document.removeEventListener('mousemove', onMove); document.removeEventListener('mouseup', onUp); };

    function savePos() {
      const r = panel.getBoundingClientRect();
      saveJson('ui', { left: Math.round(r.left), top: Math.round(r.top), collapsed: panel.classList.contains('collapsed') });
    }

    ui.ticker = setInterval(renderStatus, 1000);
    renderCards();
    renderRelay();
    renderStatus();
  }

  function onRelayClick() {
    const st = hub.relay.state();
    if (st === 'connected') {
      if (confirm('Disconnect the relay? (The relay window stays open; close it yourself if you want.)')) hub.relay.disconnect();
      return;
    }
    if (st === 'lost' || st === 'silent' || st === 'waiting') hub.relay.reconnect();
    else hub.relay.connect();
  }

  function onSaveTargets() {
    const parsed = ui.els.targetsArea.value.split('\n').map(parseTargetLine).filter(Boolean);
    targets = mergeTargets(targets, parsed);
    saveTargets();
    const keys = new Set(targets.map((t) => t.key));
    for (const k of Object.keys(tstate)) if (!keys.has(k)) delete tstate[k];
    saveTstate();
    ui.els.targetsArea.value = targets.map(targetLine).join('\n');
    renderStatus();
    log(`Saved ${targets.length} targets.`);
  }

  function onClear() {
    if (!confirm('Clear the alert log and the address registry? Addresses seen before will count as new again.')) return;
    hub.clear();
    for (const k of Object.keys(registry)) delete registry[k];
    saveRegistry();
    renderCards();
  }

  function exportWatchList() {
    const data = { script: SCRIPT_ID, v: 1, exportedAt: nowIso(), targets: targets.map((t) => ({ kind: t.kind, handle: t.handle, query: t.query, enabled: t.enabled })) };
    downloadFile(JSON.stringify(data, null, 2), 'json', 'application/json');
  }

  function onImportFile(e) {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result || '');
      let lines;
      try {
        const data = JSON.parse(text);
        const list = Array.isArray(data) ? data : (data && Array.isArray(data.targets) ? data.targets : []);
        lines = list.map((x) => (typeof x === 'string' ? x : x && x.kind === 'account' ? '@' + x.handle : x && x.query ? x.query : '')).filter(Boolean);
      } catch (err) {
        lines = text.split(/\r?\n/);
      }
      const parsed = lines.map(parseTargetLine).filter(Boolean);
      if (!parsed.length) { alert('No targets found in that file.'); return; }
      const before = targets.length;
      targets = mergeTargets(targets, targets.map((t) => ({ kind: t.kind, handle: t.handle, query: t.query, enabled: t.enabled })).concat(parsed));
      saveTargets();
      ui.els.targetsArea.value = targets.map(targetLine).join('\n');
      renderStatus();
      log(`Imported ${targets.length - before} new targets.`);
    };
    reader.readAsText(file);
  }

  function exportAll(format) {
    if (format === 'csv') { const csv = eventsToCsv(hub.log); downloadFile(csv, 'csv', 'text/csv;charset=utf-8'); return csv; }
    if (format === 'addresses') {
      const csv = addressesToCsv(Object.values(registry).sort((a, b) => String(b.firstSeen).localeCompare(String(a.firstSeen))));
      downloadFile(csv, 'csv', 'text/csv;charset=utf-8');
      return csv;
    }
    const json = JSON.stringify({ script: SCRIPT_ID, version: SCRIPT_VERSION, exportedAt: nowIso(), targets: targets.map((t) => ({ kind: t.kind, handle: t.handle, query: t.query, enabled: t.enabled })), addresses: Object.values(registry), events: hub.log }, null, 2);
    downloadFile(json, 'json', 'application/json');
    return json;
  }

  // ==========================================================================
  // 13. WATCH LOOP
  // ==========================================================================

  const hub = createAlertHub({ script: SCRIPT_ID, getSettings: () => settings, ui });

  const USER_OPS = ['UserByScreenName', 'UserByRestId'];
  const TIMELINE_OPS = ['UserTweets', 'UserTweetsAndReplies'];

  /** Pull the user, availability and own posts for one target out of a visit's responses. */
  function analyseProfileVisit(responses, target, prev) {
    const out = { user: null, unavailable: null, userSeen: false, tweets: [], timelineSeen: false, timelineComplete: false, pinnedIds: null };
    for (const r of responses) {
      if (!USER_OPS.includes(r.op) || !r.json || r.rateLimited) continue;
      if (r.op === 'UserByScreenName' && r.vars.screen_name && !sameHandle(r.vars.screen_name, target.handle)) continue;
      const result = userResultOf(r.json);
      const u = parseUser(result);
      if (u && u.available) { out.user = u; out.userSeen = true; continue; }
      if (u && !u.available) { out.unavailable = { reason: u.reason, message: u.message }; out.userSeen = true; continue; }
      // No user at all: "not found" only when X said so, not on a server error.
      const errors = Array.isArray(r.json.errors) ? r.json.errors : [];
      const notFound = errors.length === 0 ? !!r.json.data : errors.some((e) => e && (e.code === 50 || e.code === 63 || /not found|suspend/i.test(String(e.message || ''))));
      if (notFound) {
        const suspended = errors.some((e) => e && (e.code === 63 || /suspend/i.test(String(e.message || ''))));
        out.unavailable = { reason: suspended ? 'Suspended' : 'Not found', message: suspended ? 'X says this account is suspended.' : 'X returned no account for this handle (deactivated, renamed or never existed).' };
        out.userSeen = true;
      }
    }
    const userId = (out.user && out.user.id) || (prev && prev.userId) || target.userId || '';
    const own = new Map();
    let ownRaw = null;
    for (const r of responses) {
      if (!TIMELINE_OPS.includes(r.op) || !r.json || r.rateLimited) continue;
      if (userId && r.vars.userId && String(r.vars.userId) !== userId) continue;
      out.timelineSeen = true;
      if (!r.vars.cursor) out.timelineComplete = true;
      const { nodes, pinnedIds } = collectTweets(r.json);
      if (r.op === 'UserTweets' && !r.vars.cursor) out.pinnedIds = pinnedIds.slice(0, 1);
      for (const node of nodes) {
        try {
          const t = normalizeTweet(node);
          const mine = userId ? t.authorId === userId : sameHandle(t.authorHandle, target.handle);
          if (!mine) continue;
          if (!ownRaw) ownRaw = node;
          own.set(t.id, t);
        } catch (e) { /* one bad node never stops the rest */ }
      }
    }
    out.tweets = Array.from(own.values()).sort(byIdDesc);
    // X served the profile from cache and skipped UserByScreenName: the
    // author record on the account's own posts carries the same fields.
    if (!out.user && !out.unavailable && ownRaw) {
      const u = parseUser(ownRaw.core && ownRaw.core.user_results);
      if (u && u.available) { out.user = u; out.user.fromTimeline = true; }
    }
    return out;
  }

  /** "This account doesn't exist" / "Account suspended" on the page, when no JSON came. */
  function domProfileState(win) {
    try {
      const col = win.document.querySelector('[data-testid="primaryColumn"]');
      const text = (col && col.textContent) || '';
      if (/account suspended/i.test(text)) return { reason: 'Suspended', message: 'The profile page says the account is suspended.' };
      if (/this account doesn.t exist/i.test(text)) return { reason: 'Not found', message: 'The profile page says this account does not exist.' };
    } catch (e) { /* no document */ }
    return null;
  }

  function profileVisitDone(list, target) {
    let userDone = false;
    for (const r of list) {
      if (r.op !== 'UserByScreenName' || (r.vars.screen_name && !sameHandle(r.vars.screen_name, target.handle))) continue;
      userDone = true;
      const u = parseUser(userResultOf(r.json));
      if (!u || !u.available) return true; // nothing more will come
    }
    const timelineDone = list.some((r) => TIMELINE_OPS.includes(r.op) && !r.vars.cursor);
    return userDone && timelineDone;
  }

  /** Run every address in `parts` through the registry; emit alerts. Returns how many alerted. */
  function handleAddresses(found, ctx) {
    const ignore = ignoreSet();
    let alerted = 0;
    for (const a of found) {
      if (ignore.has(caKey(a.address))) continue;
      const { rec, alert } = recordSighting(registry, a, ctx, settings, Date.now());
      if (alert) {
        hub.emit(addressEvent(a, ctx, rec, Date.now()));
        alerted++;
      }
    }
    return alerted;
  }

  /**
   * Scan posts this target has not shown before. Keys are per target, so a
   * post that two searches both return counts as a mention for each; the
   * registry counts distinct posts separately.
   */
  function handlePosts(tweets, t, baseline) {
    let alerted = 0;
    for (const post of tweets.slice().sort(byIdDesc).reverse()) {
      const seenKey = t.key + ':' + post.id;
      if (seenPosts.has(seenKey)) continue;
      seenPosts.add(seenKey);
      const found = detectAddresses(tweetAddressParts(post));
      if (!found.length) continue;
      alerted += handleAddresses(found, { post, author: post.author, url: post.url, target: targetLabel(t), targetKind: t.kind, baseline });
    }
    return alerted;
  }

  async function checkSearch(t, st) {
    const path = `/search?q=${encodeURIComponent(t.query)}&src=typed_query&f=live`;
    const res = await run.nav.visit(path, {
      ops: ['SearchTimeline'],
      isDone: (list) => list.some((r) => sameQuery(r.vars.rawQuery, t.query)),
      settleMs: 3000,
      timeoutMs: settings.visitTimeoutSeconds * 1000,
    });
    if (!run.running || !run.nav) return 'stopped';
    if (res.switchedToTab) return 'retry';
    if (res.rateLimited) { st.state = 'rate limited'; return 'ratelimited'; }
    const tweets = [];
    let seen = false;
    for (const r of res.responses) {
      if (!r.json || !sameQuery(r.vars.rawQuery, t.query)) continue;
      seen = true;
      for (const node of collectTweets(r.json).nodes) {
        try { tweets.push(normalizeTweet(node)); } catch (e) { /* skip a bad node */ }
      }
    }
    if (!seen) { st.state = 'error'; st.error = 'X sent no search results in time'; return 'error'; }
    const ts = tstate[t.key] || (tstate[t.key] = {});
    const n = handlePosts(tweets, t, !ts.baselineDone && !settings.alertOnFirstVisit);
    st.state = ts.baselineDone ? 'ok' : 'baseline';
    st.found = n;
    ts.baselineDone = true;
    ts.checkedAt = nowIso();
    return 'ok';
  }

  async function checkAccount(t, st) {
    const res = await run.nav.visit(`/${t.handle}${settings.ignoreReplies ? '' : '/with_replies'}`, {
      ops: USER_OPS.concat(TIMELINE_OPS),
      isDone: (list) => profileVisitDone(list, t),
      settleMs: 5000,
      timeoutMs: settings.visitTimeoutSeconds * 1000,
    });
    if (!run.running || !run.nav) return 'stopped';
    if (res.switchedToTab) return 'retry';
    if (res.rateLimited) { st.state = 'rate limited'; return 'ratelimited'; }
    const ts = tstate[t.key] || (tstate[t.key] = {});
    const visit = analyseProfileVisit(res.responses, t, { userId: t.userId });
    if (visit.unavailable) { st.state = `unavailable (${visit.unavailable.reason})`; ts.checkedAt = nowIso(); return 'ok'; }
    if (!visit.userSeen && !visit.timelineSeen) {
      const dom = domProfileState(run.nav.win);
      st.state = dom ? `unavailable (${dom.reason})` : 'error';
      st.error = dom ? '' : 'X sent no profile data in time';
      return dom ? 'ok' : 'error';
    }
    const baseline = !ts.baselineDone && !settings.alertOnFirstVisit;
    let n = 0;
    if (visit.user) {
      if (!t.userId) { t.userId = visit.user.id; saveTargets(); }
      // Profile addresses: count each one once per target, alert when it is new.
      const found = detectAddresses(profileAddressParts(visit.user));
      const before = new Set(ts.profileAddrs || []);
      const fresh = found.filter((a) => !before.has(caKey(a.address)));
      n += handleAddresses(fresh, { post: null, author: visit.user, url: `https://x.com/${visit.user.handle}`, target: targetLabel(t), targetKind: 'account', baseline });
      ts.profileAddrs = found.map((a) => caKey(a.address));
    }
    n += handlePosts(visit.tweets, t, baseline);
    st.state = ts.baselineDone ? 'ok' : 'baseline';
    st.found = n;
    ts.baselineDone = true;
    ts.checkedAt = nowIso();
    return 'ok';
  }

  async function checkTarget(t) {
    const st = status[t.key] || (status[t.key] = {});
    st.lastChecked = nowIso();
    st.mode = run.nav.mode;
    st.error = '';
    run.phase = `checking ${clip(targetLabel(t), 30)}`;
    const result = t.kind === 'search' ? await checkSearch(t, st) : await checkAccount(t, st);
    if (result === 'retry') run.modeNote = 'Tab mode: this tab now moves between the watched pages. Leave it open and use another tab for X.';
    saveTstate();
    saveSeen();
    saveRegistry();
    renderCards();
    updateBadge();
    return result;
  }

  async function loop(token) {
    const alive = () => run.running && run.token === token;
    while (alive()) {
      run.cycle++;
      const cycleStart = Date.now();
      const every = Number(settings.reloadFrameEveryCycles) || 0;
      if (run.cycle > 1 && every > 0 && run.nav.mode === 'frame' && (run.cycle - 1) % every === 0) {
        run.phase = 'refreshing frame';
        try { await run.nav.reload(); } catch (e) { if (alive()) { warn(e.message); stop(); } return; }
        if (!alive()) return;
        if (run.nav.mode === 'tab') run.modeNote = 'Tab mode: this tab now moves between the watched pages. Leave it open and use another tab for X.';
      }
      let clean = true;
      const list = targets.filter((t) => t.enabled);
      if (!list.length) run.phase = 'no targets switched on';
      for (const t of list) {
        if (!alive()) return;
        if (!targets.includes(t) || !t.enabled) continue;
        while (alive() && settings.pauseWhenHidden && document.hidden) { run.phase = 'paused (tab hidden)'; await sleep(2000); }
        let result;
        try {
          result = await checkTarget(t);
          if (result === 'retry' && alive()) result = await checkTarget(t);
        } catch (e) {
          result = 'error';
          const st = status[t.key] || (status[t.key] = {});
          st.state = 'error';
          st.error = e && e.message ? e.message : String(e);
          warn(`${targetLabel(t)}:`, e);
        }
        if (!alive()) return;
        if (result === 'ratelimited') {
          clean = false;
          const waitMs = Math.min(settings.maxBackoffMinutes * 60000, settings.baseBackoffSeconds * 1000 * Math.pow(2, run.backoffLevel));
          run.backoffLevel++;
          run.phase = `rate limited, waiting ${Math.round(waitMs / 1000)}s`;
          run.nextAt = Date.now() + waitMs;
          warn(`X is rate limiting. Waiting ${Math.round(waitMs / 1000)} s before going on.`);
          await sleep(waitMs);
          continue;
        }
        run.phase = 'waiting between targets';
        const pause = withJitter(settings.targetDelaySeconds, settings.jitterSeconds);
        run.nextAt = Date.now() + pause;
        await sleep(pause);
      }
      if (clean) run.backoffLevel = 0;
      const wait = Math.max(0, cycleSeconds() * 1000 - (Date.now() - cycleStart)) + withJitter(0, settings.jitterSeconds);
      run.phase = 'waiting for next cycle';
      run.nextAt = Date.now() + wait;
      await sleep(wait);
    }
  }

  // ==========================================================================
  // 14. CONSOLE API, start / stop
  // ==========================================================================

  async function start() {
    if (run.running) return;
    if (!targets.some((t) => t.enabled)) { alert('Add at least one account or search and click Save list first.'); return; }
    hub.prime();
    if (settings.desktop) hub.requestDesktopPermission();
    run.running = true;
    run.cycle = 0;
    run.modeNote = '';
    const token = ++run.token;
    run.phase = 'loading hidden frame';
    renderStatus();
    run.nav = createNavigator({
      mode: settings.mode,
      startPath: '/home',
      onModeChange: (mode, reason) => {
        log(`Mode: ${mode}. ${reason}`);
        if (mode === 'tab') run.modeNote = `Tab mode (${reason}) This tab now moves between the watched pages. Leave it open and use another tab for X.`;
      },
    });
    try {
      await run.nav.init();
    } catch (e) {
      if (run.token !== token) return; // stopped (and maybe restarted) while loading
      warn(e.message);
      run.running = false;
      run.phase = 'stopped';
      run.modeNote = e.message;
      renderStatus();
      return;
    }
    if (run.token !== token) return;
    const est = rateEstimate();
    log(`Watching ${est.accounts} accounts and ${est.searches} searches, one cycle at most every ${cycleSeconds()} s.`);
    if (est.warning) warn(est.warning);
    loop(token).catch((e) => { warn('watch loop stopped', e); stop(); });
  }

  function stop() {
    if (!run.running && !run.nav) return;
    run.running = false;
    run.token++;
    wakeAll();
    if (run.nav) { try { run.nav.destroy(); } catch (e) { warn(e); } }
    run.nav = null;
    run.phase = 'stopped';
    run.nextAt = 0;
    saveTstate();
    saveSeen();
    saveRegistry();
    renderStatus();
    log('Stopped.');
  }

  function destroy() {
    stop();
    hub.destroy();
    clearInterval(ui.ticker);
    if (ui.cleanupDrag) ui.cleanupDrag();
    if (ui.host) ui.host.remove();
    if (window.XActions && window.XActions.caWatch === api) delete window.XActions.caWatch;
    log('Closed. Targets, addresses and the alert log stay saved in this browser.');
  }

  function add(line) {
    const p = parseTargetLine(line);
    if (!p) { warn('Nothing to add:', line); return false; }
    if (targets.some((t) => targetId(t) === targetId(p))) { warn(`${targetLabel(p)} is already on the list.`); return false; }
    targets = mergeTargets(targets, targets.map((t) => ({ kind: t.kind, handle: t.handle, query: t.query, enabled: t.enabled })).concat([p]));
    saveTargets();
    if (ui.els.targetsArea) ui.els.targetsArea.value = targets.map(targetLine).join('\n');
    renderStatus();
    return true;
  }

  function remove(line) {
    const p = parseTargetLine(line);
    if (!p) return false;
    const before = targets.length;
    targets = targets.filter((t) => targetId(t) !== targetId(p));
    saveTargets();
    if (ui.els.targetsArea) ui.els.targetsArea.value = targets.map(targetLine).join('\n');
    renderStatus();
    return targets.length < before;
  }

  const api = {
    start,
    stop,
    destroy,
    add,
    remove,
    events: () => hub.log.slice(),
    addresses: () => Object.values(registry).map((r) => clone(r)),
    export: (format) => exportAll(format === 'csv' ? 'csv' : format === 'addresses' ? 'addresses' : 'json'),
    targets: () => clone(targets),
    status: () => ({ running: run.running, mode: run.nav ? run.nav.mode : null, cycle: run.cycle, phase: run.phase, cycleSeconds: cycleSeconds(), rate: rateEstimate(), targets: targets.map((t) => Object.assign({ target: targetLabel(t) }, status[t.key] || {})) }),
    connectRelay: () => hub.relay.connect(),
    detect: (text) => detectAddresses([{ kind: 'text', value: String(text || ''), source: 'console' }, { kind: 'url', value: String(text || '').trim(), source: 'console' }]),
    settings: () => clone(settings),
    version: SCRIPT_VERSION,
  };
  window.XActions = window.XActions || {};
  window.XActions.caWatch = api;

  buildPanel();
  log(`Ready. ${targets.length} targets on the list. Click Start in the panel, or run XActions.caWatch.start().`);
  if (settings.autoStart && targets.some((t) => t.enabled)) start();
})();
