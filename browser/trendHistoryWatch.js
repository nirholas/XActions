// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 📈 Trend History Watch
 * ============================================================
 *
 * @name        trendHistoryWatch.js
 * @description Log X's Explore trends every few minutes into a history with first seen,
 *              peak rank and time on the list, and get an alert when a keyword, cashtag or project you watch trends or climbs fast.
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
 * 4. In the panel, list the keywords, cashtags or project names to watch
 *    (one per line, "$SOL  # note", "/regex/i" also works), click Save, then Start
 * 5. "Now" shows the current list of each tab; "History" shows every trend
 *    seen with first seen, last seen, peak rank, peak post count and time on list
 * 6. Optional: click "Connect relay" to forward alerts to Discord, Telegram,
 *    ntfy or your own webhook through https://xactions.app/relay
 *
 * The script opens the Explore tabs (Trending, For you, News by default)
 * inside a hidden frame of x.com and reads the trend lists X's own web app
 * downloads (no extra API calls, nothing is clicked). If no list comes in,
 * it reads the trend cells on the page instead. If the frame cannot load X,
 * it falls back to "tab mode": this tab then moves between the Explore tabs
 * itself, so leave it alone and use another tab.
 *
 * The first sample of a tab only starts its history. Rise and new-entry
 * alerts start from the second sample. A watched keyword alerts as soon as
 * it is on a list, the first sample included, and so does a contract
 * address used as a trend name. Trends follow the location set in your X
 * settings (Explore settings).
 *
 * Console: XActions.trendHistoryWatch.start(), .stop(), .now('trending'),
 *          .history(), .events(), .export('json' | 'csv' | 'history-csv' | 'events-csv'),
 *          .status()
 *
 * Chrome slows timers in background tabs. For the fastest checks keep this
 * tab in its own window, or at least do not let the browser discard it.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 *
 * keywords             Starting watch list (keywords, $cashtags, #hashtags, project
 *                      names or /regex/flags). Once you click Save, the saved list is used.
 * tabs                 Explore tabs to log: 'trending', 'for-you', 'news', 'sports',
 *                      'entertainment'.
 * mode                 'auto' (hidden frame, tab mode if that fails), 'frame' or 'tab'.
 * sampleMinutes        Shortest time from the start of one round of tabs to the next.
 * tabDelaySeconds      Pause between two tabs inside a round.
 * jitterSeconds        Random 0 to N extra seconds added to every pause.
 * visitTimeoutSeconds  Give up waiting for a tab's list after this long.
 * reloadFrameEveryCycles  Reload the hidden frame every N rounds so X sends fresh
 *                      lists instead of its cache (0 = never).
 * maxTrendsPerTab      Trends kept from each tab per sample.
 * riseMinPositions     A trend that climbs at least this many places between two
 *                      samples is a fast riser.
 * riseTopN             ...and only when it lands in the top N.
 * newEntryTopN         Alert when a trend that was not on the list enters the top N (0 = off).
 * keepSamples          Samples (one per tab per round) kept for the CSV export.
 * maxHistory           Trends kept in the history (least recently seen dropped first).
 * events               Turn each event type on or off.
 * severity             info, notable or urgent for each event type.
 * quietHours           No sound, toast, desktop or relay alert between start and end
 *                      (local time). Urgent alerts still go out when allowUrgent is true.
 * sound, desktop, toast  Alert channels.
 * pauseWhenHidden      Pause the rounds while this tab is hidden.
 * baseBackoffSeconds   First wait after X rate limits; doubles each time.
 * maxBackoffMinutes    Longest wait after a rate limit.
 * autoStart            Start watching as soon as the script is pasted.
 */
(() => {
  'use strict';

  const CONFIG = {
    keywords: [],                 // e.g. ['$SOL', 'solana', 'pump.fun # launchpad', '/\\bairdrop\\b/i']
    tabs: ['trending', 'for-you', 'news'], // Explore tabs to log
    mode: 'auto',                 // 'auto', 'frame' or 'tab'
    sampleMinutes: 10,            // Shortest time between the starts of two rounds
    tabDelaySeconds: 4,           // Pause between two tabs
    jitterSeconds: 3,             // Random extra 0 to N seconds per pause
    visitTimeoutSeconds: 15,      // Give up waiting for one tab after this long
    reloadFrameEveryCycles: 1,    // Reload the hidden frame every N rounds (0 = never)
    maxTrendsPerTab: 50,          // Trends kept per tab per sample
    riseMinPositions: 10,         // Climb of at least this many places...
    riseTopN: 15,                 // ...into the top N is a fast riser
    newEntryTopN: 5,              // New trend straight into the top N (0 = off)
    keepSamples: 400,             // Samples kept for export
    maxHistory: 3000,             // Trends kept in the history
    events: {
      watched_trend: true, watched_rising: true, fast_riser: true, new_top_trend: true, ca_trending: true,
    },                            // Per-event on/off
    severity: {
      watched_trend: 'urgent', watched_rising: 'notable', fast_riser: 'notable', new_top_trend: 'info', ca_trending: 'urgent',
    },                            // info, notable or urgent per event
    quietHours: { enabled: false, start: '23:00', end: '07:00', allowUrgent: true }, // Local time
    sound: true,                  // Beep on alerts (tone depends on severity)
    desktop: true,                // Desktop notification (permission asked on Start)
    toast: true,                  // On-page toast
    pauseWhenHidden: false,       // Pause while this tab is hidden
    baseBackoffSeconds: 60,       // First wait after a rate limit, doubles each time
    maxBackoffMinutes: 30,        // Longest wait after a rate limit
    autoStart: false,             // Start as soon as the script is pasted
  };

  const SCRIPT_ID = 'trendHistoryWatch';
  const SCRIPT_VERSION = '1.0.0';
  const LOG_PREFIX = '📈 [trendHistoryWatch]';
  const STORAGE_PREFIX = 'xactions.' + SCRIPT_ID + '.';
  const RELAY_URL = 'https://xactions.app/relay';
  const RELAY_ORIGIN = 'https://xactions.app';
  const RELAY_WINDOW_NAME = 'xactions-relay';
  const MAX_EVENTS = 5000;
  const MAX_SAVED_EVENTS = 1000; // about 1.2 MB of localStorage, shared with x.com itself
  const KNOWN_TABS = ['trending', 'for-you', 'news', 'sports', 'entertainment'];

  const EVENT_TYPES = Object.keys(CONFIG.events);
  const SEVERITIES = ['info', 'notable', 'urgent'];

  if (window.XActions && window.XActions.trendHistoryWatch && typeof window.XActions.trendHistoryWatch.destroy === 'function') {
    try { window.XActions.trendHistoryWatch.destroy(); } catch (e) { console.warn(LOG_PREFIX, 'old copy did not stop cleanly', e); }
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

  // ==========================================================================
  // 2. PERSISTENCE (localStorage, keys xactions.trendHistoryWatch.*)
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

  // ==========================================================================
  // 7. TRENDS: parse, match keywords, build the history (pure)
  // ==========================================================================
  // A sample is { ts, tab, source: 'json'|'page', items: [{ rank, name, posts,
  // postsText, category }] }. The history maps "tab|name" to { tab, name,
  // category, firstSeen, lastSeen, lastRank, peakRank, peakAt, posts,
  // peakPosts, minutesOnList, samples, stints, ranks: [[ts, rank]] }.

  /** "12.3K posts" / "1,234 posts" / "2M Tweets" to a number, or null. */
  function parsePostCount(text) {
    const m = String(text || '').match(/([\d][\d.,]*)\s*([KMB])?\s*(?:posts?|tweets?)/i);
    if (!m) return null;
    const base = Number(m[1].replace(/,/g, ''));
    if (!Number.isFinite(base)) return null;
    const mult = { k: 1e3, m: 1e6, b: 1e9 }[String(m[2] || '').toLowerCase()] || 1;
    return Math.round(base * mult);
  }

  /** "Business & finance · Trending" to "Business & finance"; "Trending in Germany" to "Trending in Germany". */
  function cleanCategory(text) {
    const s = String(text || '').replace(/\s+/g, ' ').trim();
    if (!s) return '';
    const parts = s.split('·').map((x) => x.trim()).filter(Boolean);
    const kept = parts.filter((x) => !/^trending$/i.test(x));
    return (kept.length ? kept : parts).join(' · ');
  }

  /** One trend object from a GraphQL TimelineTrend or a guide.json trend; null when it is not one. */
  function parseTrendItem(raw, position) {
    if (!raw || typeof raw !== 'object') return null;
    const name = raw.name || raw.trend_name;
    if (!name || typeof name !== 'string') return null;
    if (raw.promoted_content || raw.promotedMetadata || (raw.trend_metadata && raw.trend_metadata.promoted)) return null;
    const meta = raw.trend_metadata || raw.trendMetadata || {};
    const postsText = meta.meta_description || meta.metaDescription || (raw.social_context && raw.social_context.text) || '';
    const rankNum = Number(raw.rank || meta.rank);
    return {
      rank: Number.isFinite(rankNum) && rankNum > 0 ? rankNum : position,
      name: name.trim(),
      posts: isNum(raw.tweet_volume) ? raw.tweet_volume : parsePostCount(postsText),
      postsText: String(postsText || ''),
      category: cleanCategory(meta.domain_context || meta.domainContext || ''),
    };
  }

  /** Every trend in a GraphQL / guide.json answer, in list order, de-duplicated by name. */
  function trendsFromJson(json) {
    const out = [];
    const seen = new Set();
    const walk = (node) => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) { for (const x of node) walk(x); return; }
      if (typeof node.entryId === 'string' && /promoted/i.test(node.entryId)) return;
      const isTrend = node.__typename === 'TimelineTrend' || node.itemType === 'TimelineTrend' || (node.trend_metadata && typeof node.name === 'string');
      const candidate = isTrend ? node : node.trend && typeof node.trend === 'object' && typeof node.trend.name === 'string' ? node.trend : null;
      if (candidate) {
        const t = parseTrendItem(candidate, out.length + 1);
        if (t && !seen.has(t.name.toLowerCase())) { seen.add(t.name.toLowerCase()); out.push(t); }
        return;
      }
      for (const k of Object.keys(node)) walk(node[k]);
    };
    try { walk(json); } catch (e) { /* a malformed answer yields what was found */ }
    return out; // X sends ranks only on some lists; parseTrendItem numbers the rest by position
  }

  /** Trend cells on the Explore page, for when no list came in over the network. */
  function trendsFromDom(doc) {
    const out = [];
    const seen = new Set();
    let cells;
    try { cells = Array.from(doc.querySelectorAll('[data-testid="trend"]')); } catch (e) { return out; }
    for (const cell of cells) {
      const texts = [];
      for (const el of cell.querySelectorAll('span, div[dir]')) {
        if (el.children.length) continue;
        const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
        if (t && t !== '·' && !texts.includes(t)) texts.push(t);
      }
      let rank = null;
      let category = '';
      let postsText = '';
      let name = '';
      for (const t of texts) {
        if (/^\d{1,3}$/.test(t) && rank === null) rank = Number(t);
        else if (/trending/i.test(t) || / · /.test(t)) category = category || t;
        else if (parsePostCount(t) !== null) postsText = postsText || t;
        else if (!name && t.length <= 100) name = t;
      }
      if (!name || seen.has(name.toLowerCase())) continue;
      seen.add(name.toLowerCase());
      out.push({ rank: rank || out.length + 1, name, posts: parsePostCount(postsText), postsText, category: cleanCategory(category) });
    }
    return out;
  }

  /** "keyword  # note" lines. A keyword is a word, $cashtag, #hashtag, phrase or /regex/flags. */
  function parseKeywordLine(line) {
    const s = String(line || '').trim();
    if (!s || s.startsWith('//')) return null; // '#' starts a hashtag here, not a comment
    const m = s.match(/^(.*?)(?:\s+#\s+(.*))?$/);
    const term = (m ? m[1] : s).trim();
    if (!term) return null;
    return { term, note: m && m[2] ? m[2].trim() : '' };
  }
  const keywordLine = (k) => `${k.term}${k.note ? '  # ' + k.note : ''}`;

  /**
   * A matcher for one keyword. Words match whole words of the trend name,
   * also inside camel-case hashtags (#SolanaSummer matches "solana").
   */
  function keywordMatcher(term) {
    const re = String(term).match(/^\/(.+)\/([a-z]*)$/i);
    if (re) {
      try { const rx = new RegExp(re[1], re[2].replace(/g/g, '')); return (name) => rx.test(name); } catch (e) { warn('Bad keyword regex, skipped:', term); return () => false; }
    }
    const t = String(term).toLowerCase().trim();
    if (!t) return () => false;
    const esc = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const word = new RegExp(`(^|[^a-z0-9_])${esc}($|[^a-z0-9_])`, 'i');
    return (name) => {
      const n = String(name || '');
      const spaced = n.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');
      return word.test(n) || word.test(spaced) || word.test(n.replace(/^[#$]/, '')) || n.toLowerCase() === t;
    };
  }

  /** The keywords (terms) that match a trend name. */
  function matchKeywords(name, keywords) {
    return (keywords || []).filter((k) => keywordMatcher(k.term)(name)).map((k) => k.term);
  }

  const trendKey = (tab, name) => `${tab}|${String(name).toLowerCase()}`;

  /**
   * Fold one sample into the history and work out the alerts.
   * @param {object} p
   * @param {object} p.history       history map (copied, not changed)
   * @param {object|null} p.prev     previous sample of the same tab, null for the first
   * @param {object} p.sample        the new sample
   * @param {object} p.settings      riseMinPositions, riseTopN, newEntryTopN, sampleMinutes, maxHistory
   * @param {Array} p.keywords       [{ term, note }]
   * @returns {{ events: object[], history: object }}
   */
  function applySample({ history, prev, sample, settings, keywords }) {
    const next = Object.assign({}, history);
    const events = [];
    const ts = sample.ts;
    const tab = sample.tab;
    const prevRanks = new Map(((prev && prev.items) || []).map((t) => [t.name.toLowerCase(), t.rank]));
    const gapMin = prev ? (Date.parse(ts) - Date.parse(prev.ts)) / 60000 : 0;
    const creditMin = prev && gapMin > 0 ? Math.min(gapMin, Math.max(1, Number(settings.sampleMinutes) || 10) * 2) : 0;
    const account = { id: '', handle: tab, name: `Explore: ${tab}` };
    for (const t of sample.items) {
      const key = trendKey(tab, t.name);
      const old = next[key];
      const rec = old ? Object.assign({}, old, { ranks: old.ranks.slice() }) : {
        tab, name: t.name, category: '', firstSeen: ts, lastSeen: ts, lastRank: null, peakRank: t.rank, peakAt: ts,
        posts: null, peakPosts: null, minutesOnList: 0, samples: 0, stints: 0, ranks: [],
      };
      const was = prevRanks.get(t.name.toLowerCase());
      if (was === undefined) rec.stints++;
      else rec.minutesOnList = Math.round((rec.minutesOnList + creditMin) * 1000) / 1000;
      rec.samples++;
      rec.lastSeen = ts;
      rec.lastRank = t.rank;
      if (t.category) rec.category = t.category;
      if (t.rank < rec.peakRank) { rec.peakRank = t.rank; rec.peakAt = ts; }
      if (isNum(t.posts)) { rec.posts = t.posts; if (!isNum(rec.peakPosts) || t.posts > rec.peakPosts) rec.peakPosts = t.posts; }
      rec.ranks.push([ts, t.rank]);
      if (rec.ranks.length > 200) rec.ranks.splice(0, rec.ranks.length - 200);
      next[key] = rec;

      const matched = matchKeywords(t.name, keywords);
      const url = `https://x.com/search?q=${encodeURIComponent(t.name)}&src=trend_click&vertical=trends`;
      const data = { tab, name: t.name, rank: t.rank, previousRank: was === undefined ? null : was, posts: t.posts, postsText: t.postsText, category: t.category, keywords: matched };
      const ctx = `${t.category ? t.category + ', ' : ''}${t.postsText || 'post count not shown'}`;
      if (was === undefined) {
        for (const a of detectAddresses([{ kind: 'text', value: t.name, source: 'trend' }])) {
          events.push({ type: 'ca_trending', account, title: `Contract address trending in ${tab} (#${t.rank})`, text: `${a.address} (${a.chain}${a.pumpfun ? ', pump.fun' : ''})`, url, data, ca: { address: a.address, chain: a.chain, source: 'trend', pumpfun: a.pumpfun, maybePair: !!a.maybePair } });
        }
      }
      if (matched.length && was === undefined) {
        events.push({ type: 'watched_trend', account, title: `Watched trend: ${t.name} is #${t.rank} in ${tab}`, text: `Matches ${matched.join(', ')}. ${ctx}`, url, data });
        continue;
      }
      if (!prev) continue;
      const climb = was === undefined ? 0 : was - t.rank;
      if (matched.length && climb >= Math.max(1, Math.ceil((Number(settings.riseMinPositions) || 10) / 2))) {
        events.push({ type: 'watched_rising', account, title: `Watched trend rising: ${t.name} #${was} to #${t.rank}`, text: `Matches ${matched.join(', ')}. ${ctx}`, url, data });
      } else if (climb >= (Number(settings.riseMinPositions) || 10) && t.rank <= (Number(settings.riseTopN) || 15)) {
        events.push({ type: 'fast_riser', account, title: `Fast riser: ${t.name} #${was} to #${t.rank} in ${tab}`, text: ctx, url, data });
      } else if (was === undefined && t.rank <= (Number(settings.newEntryTopN) || 0)) {
        events.push({ type: 'new_top_trend', account, title: `New in the top ${settings.newEntryTopN}: ${t.name} (#${t.rank}, ${tab})`, text: ctx, url, data });
      }
    }
    const cap = Math.max(100, Number(settings.maxHistory) || 3000);
    const keys = Object.keys(next);
    if (keys.length > cap) {
      keys.sort((a, b) => String(next[a].lastSeen).localeCompare(String(next[b].lastSeen)));
      for (const k of keys.slice(0, keys.length - cap)) delete next[k];
    }
    return { events, history: next };
  }

  function fmtMinutes(min) {
    if (!isNum(min) || min <= 0) return '<1 sample';
    if (min < 60) return Math.round(min) + 'm';
    if (min < 1440) return (Math.round(min / 6) / 10) + 'h';
    return (Math.round(min / 144) / 10) + 'd';
  }
  const fmtCount = (n) => (isNum(n) ? n.toLocaleString() : '');

  // ==========================================================================
  // 8. ALERT HUB + RELAY
  // ==========================================================================
  // createAlertHub({ script, getSettings, ui }) returns
  //   { emit(raw), log, markRead(), clear(), relay: { connect, reconnect, state }, prime(), destroy() }
  //
  // emit() finishes an event (id, ts, script, severity), stores it (cap
  // MAX_EVENTS), and unless the type is switched off sends it to: the panel
  // feed, a toast, a beep, a desktop notification, the tab title and the relay
  // window. Quiet hours mute everything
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

  const SAMPLE_CSV_COLUMNS = ['ts', 'tab', 'source', 'rank', 'name', 'posts', 'posts_text', 'category'];
  function samplesToCsv(samples) {
    const rows = [SAMPLE_CSV_COLUMNS.map(csvCell).join(',')];
    for (const s of samples) for (const t of s.items) rows.push([s.ts, s.tab, s.source, t.rank, t.name, t.posts, t.postsText, t.category].map(csvCell).join(','));
    return rows.join('\r\n');
  }
  const HISTORY_CSV_COLUMNS = ['tab', 'name', 'category', 'first_seen', 'last_seen', 'peak_rank', 'peak_at', 'last_rank', 'posts', 'peak_posts', 'minutes_on_list', 'samples', 'stints'];
  function historyToCsv(list) {
    const rows = [HISTORY_CSV_COLUMNS.map(csvCell).join(',')];
    for (const r of list) rows.push([r.tab, r.name, r.category, r.firstSeen, r.lastSeen, r.peakRank, r.peakAt, r.lastRank, r.posts, r.peakPosts, r.minutesOnList, r.samples, r.stints].map(csvCell).join(','));
    return rows.join('\r\n');
  }

  // ==========================================================================
  // 11. STATE
  // ==========================================================================

  let settings = loadSettings();
  let keywords = loadJson('keywords', null);
  if (!Array.isArray(keywords)) keywords = (CONFIG.keywords || []).map(parseKeywordLine).filter(Boolean);
  let history = loadJson('history', {}) || {};
  let samples = loadJson('samples', []) || [];
  if (!Array.isArray(samples)) samples = [];
  const latest = {}; // tab -> last sample (also rebuilt from samples)
  for (const s of samples) latest[s.tab] = s;
  const status = {}; // tab -> { lastChecked, state, error, mode, count, source }

  const run = { running: false, token: 0, cycle: 0, nav: null, backoffLevel: 0, nextAt: 0, phase: 'stopped', modeNote: '' };

  const tabsOn = () => (Array.isArray(settings.tabs) ? settings.tabs : []).filter((t) => KNOWN_TABS.includes(t));
  const saveSettings = () => saveJson('settings', settings);
  const saveKeywords = () => saveJson('keywords', keywords);
  const saveHistory = () => saveJson('history', history, () => {
    for (const r of Object.values(history)) r.ranks = r.ranks.slice(-20);
  });
  const saveSamples = () => {
    const cap = Math.max(10, Number(settings.keepSamples) || 400);
    if (samples.length > cap) samples.splice(0, samples.length - cap);
    saveJson('samples', samples, () => { samples.splice(0, Math.floor(samples.length / 2)); });
  };

  // ==========================================================================
  // 12. PANEL (Shadow DOM, draggable, collapsible)
  // ==========================================================================
  // Every string from X goes in through textContent. h() never parses HTML.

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
    .panel { position: fixed; z-index: 2147483000; width: 390px; max-height: 82vh; display: flex; flex-direction: column;
      background: #0f1419; color: #e7e9ea; border: 1px solid #2f3336; border-radius: 14px; box-shadow: 0 12px 40px rgba(0,0,0,.55); font-size: 12.5px; }
    .head { display: flex; align-items: center; gap: 8px; padding: 9px 12px; cursor: move; border-bottom: 1px solid #2f3336; user-select: none; }
    .head .title { font-weight: 700; font-size: 14px; flex: 1; }
    .dot { width: 9px; height: 9px; border-radius: 50%; background: #71767b; }
    .dot.on { background: #00ba7c; } .dot.warn { background: #ffad1f; } .dot.err { background: #f4212e; }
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
    textarea, input[type=text], input[type=number], select { background: #000; color: #e7e9ea; border: 1px solid #2f3336; border-radius: 6px; padding: 5px 6px; font-size: 12px; }
    textarea { width: 100%; min-height: 90px; font-family: ui-monospace, Menlo, Consolas, monospace; resize: vertical; }
    input[type=number] { width: 70px; } input[type=text] { width: 100%; }
    label { display: inline-flex; align-items: center; gap: 4px; cursor: pointer; }
    table { width: 100%; border-collapse: collapse; font-size: 11.5px; }
    td, th { text-align: left; padding: 3px 4px; border-bottom: 1px solid #202327; vertical-align: top; }
    th { color: #71767b; font-weight: 600; }
    .ok { color: #00ba7c; } .bad { color: #f4212e; } .warnc { color: #ffad1f; }
    .grid { display: grid; grid-template-columns: 1fr auto; gap: 3px 8px; align-items: center; }
    .grid select { padding: 2px 4px; font-size: 11px; }
    ul.feed { list-style: none; margin: 6px 0 0; padding: 0; }
    .ev { border-left: 3px solid #71767b; padding: 5px 8px; margin: 0 0 6px; background: #16181c; border-radius: 0 8px 8px 0; }
    .ev.sev-notable { border-left-color: #1d9bf0; } .ev.sev-urgent { border-left-color: #f4212e; background: #2a0e10; }
    .ev .meta { color: #71767b; font-size: 11px; }
    .ev .t { font-weight: 700; margin: 2px 0; }
    .ev .x { white-space: pre-wrap; word-break: break-word; max-height: 4.5em; overflow: hidden; }
    .ev .acts { margin-top: 4px; display: flex; gap: 8px; flex-wrap: wrap; }
    a { color: #1d9bf0; text-decoration: none; } a:hover { text-decoration: underline; }
    .addr { font-family: ui-monospace, Menlo, Consolas, monospace; word-break: break-all; }
    .copy { background: #00ba7c; color: #001b10; border: 0; border-radius: 6px; padding: 2px 8px; font-weight: 700; cursor: pointer; font-size: 11px; }
    .toasts { position: fixed; right: 16px; bottom: 16px; z-index: 2147483001; display: flex; flex-direction: column; gap: 8px; width: 340px; }
    .toast { background: #16181c; border: 1px solid #2f3336; border-left: 4px solid #1d9bf0; border-radius: 10px; padding: 9px 11px; box-shadow: 0 8px 28px rgba(0,0,0,.5); color: #e7e9ea; cursor: pointer; }
    .toast.sev-urgent { border-left-color: #f4212e; } .toast.sev-info { border-left-color: #71767b; }
    .toast .t { font-weight: 700; } .toast .x { color: #c4c9cc; margin-top: 2px; word-break: break-word; }
    .panel { width: 440px; }
    tr.watched td { background: #2a0e10; }
    tr.pick { cursor: pointer; } tr.pick:hover td { background: #16181c; }
    td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
    .up { color: #00ba7c; } .down { color: #f4212e; } .new { color: #ffad1f; }
    .ranks { font-size: 11px; color: #c4c9cc; padding: 4px 6px; background: #16181c; border-radius: 6px; margin: 4px 0; word-break: break-word; }
    .scroll { max-height: 320px; overflow-y: auto; }
  `;

  const ui = {
    host: null, root: null, els: {}, feedLimit: 150, nowTab: '', sortBy: 'lastSeen', filter: '', openKey: '',
    feedChanged() { renderFeed(); updateBadge(); },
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

  function eventActions(ev) {
    const acts = h('div', { class: 'acts' });
    const u = safeUrl(ev.url);
    if (u) acts.appendChild(h('a', { href: u, target: '_blank', rel: 'noopener noreferrer', text: 'Open' }));
    if (ev.ca) {
      acts.appendChild(h('button', { class: 'copy', text: 'Copy address', onclick: (e) => { e.stopPropagation(); copyText(ev.ca.address, e.currentTarget); } }));
      for (const [label, href] of caLinks(ev.ca)) acts.appendChild(h('a', { href, target: '_blank', rel: 'noopener noreferrer', text: label, onclick: (e) => e.stopPropagation() }));
    }
    return acts;
  }

  function showToast(ev) {
    if (!ui.els.toasts) return;
    const el = h('div', { class: `toast sev-${ev.severity}` },
      h('div', { class: 't', text: `@${ev.account.handle}: ${ev.title}` }),
      h('div', { class: 'x', text: clip(ev.text, 160) }),
      eventActions(ev));
    el.addEventListener('click', () => { const u = safeUrl(ev.url); if (u) window.open(u, '_blank', 'noopener'); el.remove(); });
    ui.els.toasts.prepend(el);
    while (ui.els.toasts.children.length > 4) ui.els.toasts.lastChild.remove();
    setTimeout(() => el.remove(), ev.severity === 'urgent' ? 30000 : 9000);
  }

  function renderFeed() {
    const ul = ui.els.feed;
    if (!ul) return;
    ul.textContent = '';
    const list = hub.log.slice(0, ui.feedLimit);
    if (!list.length) { ul.appendChild(h('li', { class: 'muted small', text: 'No alerts yet. The first sample of each tab starts its history.' })); return; }
    for (const ev of list) {
      ul.appendChild(h('li', { class: `ev sev-${ev.severity}` },
        h('div', { class: 'meta', text: `${clockTime(ev.ts)}  @${ev.account.handle}  ${ev.type}` }),
        h('div', { class: 't', text: ev.title }),
        ev.text ? h('div', { class: ev.ca ? 'x addr' : 'x', text: ev.text }) : null,
        eventActions(ev)));
    }
    ui.els.feedCount.textContent = `(${hub.log.length})`;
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
    const parts = [];
    parts.push(run.running ? `Running (${run.nav && run.nav.mode ? run.nav.mode + ' mode' : 'starting'})` : 'Stopped');
    if (run.running) {
      parts.push(`round ${run.cycle}`);
      if (run.phase) parts.push(run.phase);
      if (run.nextAt > Date.now()) parts.push(`next in ${Math.ceil((run.nextAt - Date.now()) / 1000)}s`);
    }
    parts.push(`${tabsOn().length} tabs, ${keywords.length} keywords, ${Object.keys(history).length} trends in history`);
    els.status.textContent = parts.join('  |  ');
    els.dot.className = 'dot' + (run.running ? (run.phase && /rate/i.test(run.phase) ? ' warn' : ' on') : '');
    els.startBtn.disabled = run.running;
    els.stopBtn.disabled = !run.running;
    els.modeNote.style.display = run.modeNote ? '' : 'none';
    els.modeNote.textContent = run.modeNote;
    els.keywordsSummary.textContent = `Watched keywords (${keywords.length})`;

    const tbody = els.statusBody;
    tbody.textContent = '';
    for (const tab of KNOWN_TABS) {
      const on = tabsOn().includes(tab);
      const st = status[tab] || {};
      const last = latest[tab];
      const stateText = !on ? 'off' : st.state || (last ? 'ok' : 'not checked');
      const cls = /error|rate|empty/i.test(stateText) ? 'bad' : stateText === 'ok' ? 'ok' : 'muted';
      tbody.appendChild(h('tr', {},
        h('td', {}, h('label', {}, h('input', { type: 'checkbox', checked: on, onchange: (e) => toggleTab(tab, e.target.checked) }), tab)),
        h('td', { class: 'muted', text: relTime(st.lastChecked || (last && last.ts)) }),
        h('td', { class: cls, text: st.error ? `${stateText}: ${clip(st.error, 40)}` : stateText }),
        h('td', { class: 'muted', text: last ? `${last.items.length} (${last.source})` : '' })));
    }
  }

  function toggleTab(tab, on) {
    const list = tabsOn().filter((t) => t !== tab);
    if (on) list.push(tab);
    settings.tabs = KNOWN_TABS.filter((t) => list.includes(t));
    saveSettings();
    renderStatus();
  }

  function searchLink(name, text) {
    return h('a', { href: `https://x.com/search?q=${encodeURIComponent(name)}&src=trend_click&vertical=trends`, target: '_blank', rel: 'noopener noreferrer', text: text || name, onclick: (e) => e.stopPropagation() });
  }

  function rankHistoryNode(rec) {
    const list = rec.ranks.slice(-40).map(([ts, r]) => `${new Date(ts).toLocaleString([], { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} #${r}`);
    return h('div', { class: 'ranks', text: `Rank history (${rec.ranks.length} samples, newest last): ${list.join(',  ')}` });
  }

  function renderNow() {
    const els = ui.els;
    if (!els.nowBody) return;
    const tabs = tabsOn().length ? tabsOn() : KNOWN_TABS;
    if (!ui.nowTab || !latest[ui.nowTab]) ui.nowTab = tabs.find((t) => latest[t]) || tabs[0];
    els.nowSelect.textContent = '';
    for (const t of KNOWN_TABS) els.nowSelect.appendChild(h('option', { value: t, text: `${t}${latest[t] ? ` (${relTime(latest[t].ts)})` : ''}`, selected: ui.nowTab === t }));
    const body = els.nowBody;
    body.textContent = '';
    const s = latest[ui.nowTab];
    if (!s) { body.appendChild(h('tr', {}, h('td', { colspan: '5', class: 'muted', text: 'No sample of this tab yet.' }))); return; }
    const prev = previousSample(ui.nowTab);
    const prevRanks = new Map(((prev && prev.items) || []).map((t) => [t.name.toLowerCase(), t.rank]));
    for (const t of s.items) {
      const rec = history[trendKey(s.tab, t.name)];
      const was = prevRanks.get(t.name.toLowerCase());
      const move = !prev ? '' : was === undefined ? 'new' : was > t.rank ? `+${was - t.rank}` : was < t.rank ? `-${t.rank - was}` : '';
      const watched = matchKeywords(t.name, keywords).length > 0;
      body.appendChild(h('tr', { class: watched ? 'watched' : '', title: rec ? `First seen ${new Date(rec.firstSeen).toLocaleString()}, peak #${rec.peakRank}` : '' },
        h('td', { class: 'num', text: String(t.rank) }),
        h('td', {}, searchLink(t.name), t.category ? h('div', { class: 'muted small', text: t.category }) : null),
        h('td', { class: 'num', text: t.postsText ? fmtCount(t.posts) || t.postsText : '' }),
        h('td', { class: move === 'new' ? 'new' : move.startsWith('+') ? 'up' : move.startsWith('-') ? 'down' : 'muted', text: move }),
        h('td', { class: 'muted', text: rec ? fmtMinutes(rec.minutesOnList) : '' })));
    }
  }

  function previousSample(tab) {
    let seenLatest = false;
    for (let i = samples.length - 1; i >= 0; i--) {
      if (samples[i].tab !== tab) continue;
      if (!seenLatest) { seenLatest = true; continue; }
      return samples[i];
    }
    return null;
  }

  function historyList() {
    const f = ui.filter.trim().toLowerCase();
    const list = Object.values(history).filter((r) => !f || r.name.toLowerCase().includes(f) || (r.category || '').toLowerCase().includes(f) || r.tab === f);
    const by = {
      lastSeen: (a, b) => String(b.lastSeen).localeCompare(String(a.lastSeen)),
      firstSeen: (a, b) => String(b.firstSeen).localeCompare(String(a.firstSeen)),
      peakRank: (a, b) => a.peakRank - b.peakRank || String(b.lastSeen).localeCompare(String(a.lastSeen)),
      minutesOnList: (a, b) => b.minutesOnList - a.minutesOnList,
      peakPosts: (a, b) => (b.peakPosts || 0) - (a.peakPosts || 0),
    }[ui.sortBy] || ((a, b) => String(b.lastSeen).localeCompare(String(a.lastSeen)));
    return list.sort(by);
  }

  function renderHistory() {
    const els = ui.els;
    if (!els.histBody) return;
    const body = els.histBody;
    body.textContent = '';
    const list = historyList();
    els.histCount.textContent = `(${list.length})`;
    if (!list.length) { body.appendChild(h('tr', {}, h('td', { colspan: '5', class: 'muted', text: 'Nothing yet.' }))); return; }
    for (const r of list.slice(0, 150)) {
      const key = trendKey(r.tab, r.name);
      const watched = matchKeywords(r.name, keywords).length > 0;
      body.appendChild(h('tr', { class: 'pick' + (watched ? ' watched' : ''), title: 'Click for the rank history', onclick: () => { ui.openKey = ui.openKey === key ? '' : key; renderHistory(); } },
        h('td', {}, searchLink(r.name), h('div', { class: 'muted small', text: `${r.tab}${r.category ? ', ' + r.category : ''}` })),
        h('td', { class: 'num', text: `#${r.peakRank}` }),
        h('td', { class: 'num', text: fmtCount(r.peakPosts) }),
        h('td', { class: 'muted', text: fmtMinutes(r.minutesOnList) }),
        h('td', { class: 'muted small', text: `${new Date(r.firstSeen).toLocaleString()} to ${relTime(r.lastSeen)}` })));
      if (ui.openKey === key) body.appendChild(h('tr', {}, h('td', { colspan: '5' }, rankHistoryNode(r))));
    }
  }

  function renderViews() { renderNow(); renderHistory(); renderStatus(); }

  function buildPanel() {
    const old = document.getElementById('xactions-trendhistorywatch-host');
    if (old) old.remove();
    const host = document.createElement('div');
    host.id = 'xactions-trendhistorywatch-host';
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
    els.feed = h('ul', { class: 'feed' });
    els.feedCount = h('span', { class: 'muted' });
    els.statusBody = h('tbody');
    els.keywordsSummary = h('summary', { text: 'Watched keywords' });
    els.toasts = h('div', { class: 'toasts' });
    els.nowSelect = h('select', { onchange: (e) => { ui.nowTab = e.target.value; renderNow(); } });
    els.nowBody = h('tbody');
    els.histBody = h('tbody');
    els.histCount = h('span', { class: 'muted' });

    els.keywordsArea = h('textarea', { spellcheck: 'false', placeholder: '$SOL\nsolana  # chain\npump.fun\n/\\bairdrop\\b/i' });
    els.keywordsArea.value = keywords.map(keywordLine).join('\n');

    const num = (key, min, max) => h('input', { type: 'number', min: String(min), max: String(max), value: String(settings[key]), onchange: (e) => { const v = Number(e.target.value); if (Number.isFinite(v)) { settings[key] = Math.min(max, Math.max(min, v)); saveSettings(); } } });
    const chk = (key, label, obj) => h('label', {}, h('input', { type: 'checkbox', checked: !!(obj ? settings[obj][key] : settings[key]), onchange: (e) => { if (obj) settings[obj][key] = e.target.checked; else settings[key] = e.target.checked; saveSettings(); } }), label);

    const eventGrid = h('div', { class: 'grid' });
    for (const type of EVENT_TYPES) {
      eventGrid.appendChild(h('label', {}, h('input', { type: 'checkbox', checked: settings.events[type] !== false, onchange: (e) => { settings.events[type] = e.target.checked; saveSettings(); } }), type));
      eventGrid.appendChild(h('select', { onchange: (e) => { settings.severity[type] = e.target.value; saveSettings(); } },
        SEVERITIES.map((s) => h('option', { value: s, text: s, selected: settings.severity[type] === s }))));
    }
    const modeSel = h('select', { onchange: (e) => { settings.mode = e.target.value; saveSettings(); } },
      ['auto', 'frame', 'tab'].map((m) => h('option', { value: m, text: m, selected: settings.mode === m })));
    const sortSel = h('select', { onchange: (e) => { ui.sortBy = e.target.value; renderHistory(); } },
      [['lastSeen', 'Last seen'], ['firstSeen', 'First seen'], ['peakRank', 'Peak rank'], ['minutesOnList', 'Time on list'], ['peakPosts', 'Peak posts']].map(([v, l]) => h('option', { value: v, text: l, selected: ui.sortBy === v })));
    const filterInput = h('input', { type: 'text', placeholder: 'Filter by name, category or tab', oninput: (e) => { ui.filter = e.target.value; renderHistory(); } });

    const panel = h('div', { class: 'panel' + (pos.collapsed ? ' collapsed' : '') },
      h('div', { class: 'head' },
        els.dot,
        h('span', { class: 'title', text: '📈 Trend History Watch' }),
        els.badge,
        h('button', { class: 'icon', title: 'Collapse', text: '▁', onclick: () => { panel.classList.toggle('collapsed'); savePos(); } }),
        h('button', { class: 'icon', title: 'Stop and close', text: '✕', onclick: () => destroy() })),
      h('div', { class: 'body' },
        h('div', { class: 'row' }, els.startBtn, els.stopBtn, els.relayBtn),
        els.status,
        els.modeNote,
        h('details', {},
          els.keywordsSummary,
          h('div', { class: 'small muted', text: 'One per line: a word, $cashtag, #hashtag, project name or /regex/i, then an optional note after " # ".' }),
          els.keywordsArea,
          h('div', { class: 'row' }, h('button', { class: 'b', text: 'Save keywords', onclick: onSaveKeywords }))),
        h('details', { open: true },
          h('summary', { text: 'Tabs' }),
          h('table', {}, h('thead', {}, h('tr', {}, h('th', { text: 'Tab' }), h('th', { text: 'Checked' }), h('th', { text: 'State' }), h('th', { text: 'Trends' }))), els.statusBody)),
        h('details', { open: true },
          h('summary', { text: 'Now' }),
          h('div', { class: 'row' }, 'Tab:', els.nowSelect),
          h('div', { class: 'scroll' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', { class: 'num', text: '#' }), h('th', { text: 'Trend' }), h('th', { class: 'num', text: 'Posts' }), h('th', { text: 'Move' }), h('th', { text: 'On list' }))), els.nowBody))),
        h('details', {},
          h('summary', {}, 'History ', els.histCount),
          h('div', { class: 'row' }, 'Sort:', sortSel),
          filterInput,
          h('div', { class: 'row' },
            h('button', { class: 'b ghost', text: 'History CSV', onclick: () => exportData('history-csv') }),
            h('button', { class: 'b ghost', text: 'Samples CSV', onclick: () => exportData('csv') }),
            h('button', { class: 'b ghost', text: 'All JSON', onclick: () => exportData('json') }),
            h('button', { class: 'b ghost red', text: 'Clear history', onclick: onClearHistory })),
          h('div', { class: 'scroll' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', { text: 'Trend' }), h('th', { class: 'num', text: 'Peak' }), h('th', { class: 'num', text: 'Peak posts' }), h('th', { text: 'On list' }), h('th', { text: 'Seen' }))), els.histBody))),
        h('details', {},
          h('summary', { text: 'Alerts and settings' }),
          h('div', { class: 'row' }, chk('sound', 'Sound'), chk('desktop', 'Desktop'), chk('toast', 'Toast'), chk('pauseWhenHidden', 'Pause when hidden')),
          h('div', { class: 'row' }, 'Sample every', num('sampleMinutes', 1, 1440), 'min, pause', num('tabDelaySeconds', 1, 120), 's + up to', num('jitterSeconds', 0, 60), 's'),
          h('div', { class: 'row' }, 'Fast riser: up', num('riseMinPositions', 1, 50), 'places into the top', num('riseTopN', 1, 50)),
          h('div', { class: 'row' }, 'New entry straight into the top', num('newEntryTopN', 0, 50), '(0 = off)'),
          h('div', { class: 'row' }, 'Keep', num('keepSamples', 10, 5000), 'samples and', num('maxHistory', 100, 20000), 'trends'),
          h('div', { class: 'row' }, 'Mode (next start):', modeSel),
          h('div', { class: 'row' }, chk('enabled', 'Quiet hours', 'quietHours'),
            h('input', { type: 'text', style: 'width:60px', value: settings.quietHours.start, onchange: (e) => { settings.quietHours.start = e.target.value.trim(); saveSettings(); } }), 'to',
            h('input', { type: 'text', style: 'width:60px', value: settings.quietHours.end, onchange: (e) => { settings.quietHours.end = e.target.value.trim(); saveSettings(); } }),
            chk('allowUrgent', 'urgent still alerts', 'quietHours')),
          h('div', { class: 'small muted', text: 'Events (on/off and severity):' }),
          eventGrid),
        h('details', { open: true },
          h('summary', {}, 'Alerts ', els.feedCount),
          h('div', { class: 'row' },
            h('button', { class: 'b ghost', text: 'Export JSON', onclick: () => exportEvents('json') }),
            h('button', { class: 'b ghost', text: 'Export CSV', onclick: () => exportEvents('csv') }),
            h('button', { class: 'b ghost', text: 'Mark read', onclick: () => { hub.markRead(); updateBadge(); } }),
            h('button', { class: 'b ghost', text: 'Clear', onclick: () => { if (confirm('Clear the alert log? The trend history stays.')) hub.clear(); } })),
          els.feed)));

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
    renderFeed();
    renderRelay();
    renderViews();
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

  function setKeywords(lines) {
    const seen = new Set();
    keywords = lines.map(parseKeywordLine).filter((k) => k && !seen.has(k.term.toLowerCase()) && seen.add(k.term.toLowerCase()));
    saveKeywords();
    if (ui.els.keywordsArea) ui.els.keywordsArea.value = keywords.map(keywordLine).join('\n');
    renderViews();
  }

  function onSaveKeywords() {
    setKeywords(ui.els.keywordsArea.value.split('\n'));
    log(`Saved ${keywords.length} keywords.`);
  }

  function onClearHistory() {
    if (!confirm('Clear the trend history and samples? The alert log stays.')) return;
    history = {};
    samples = [];
    for (const k of Object.keys(latest)) delete latest[k];
    saveHistory();
    saveSamples();
    renderViews();
  }

  function exportEvents(format) {
    const events = hub.log.slice();
    if (format === 'csv') {
      const csv = eventsToCsv(events);
      downloadFile(csv, 'csv', 'text/csv;charset=utf-8');
      return csv;
    }
    const json = JSON.stringify({ script: SCRIPT_ID, version: SCRIPT_VERSION, exportedAt: nowIso(), keywords, events }, null, 2);
    downloadFile(json, 'json', 'application/json');
    return json;
  }

  function exportData(format) {
    if (format === 'csv') { const csv = samplesToCsv(samples); downloadFile(csv, 'csv', 'text/csv;charset=utf-8'); return csv; }
    if (format === 'history-csv') { const csv = historyToCsv(Object.values(history).sort((a, b) => a.peakRank - b.peakRank)); downloadFile(csv, 'csv', 'text/csv;charset=utf-8'); return csv; }
    if (format === 'events-csv') return exportEvents('csv');
    const json = JSON.stringify({ script: SCRIPT_ID, version: SCRIPT_VERSION, exportedAt: nowIso(), keywords, history: Object.values(history), samples, events: hub.log.slice() }, null, 2);
    downloadFile(json, 'json', 'application/json');
    return json;
  }

  // ==========================================================================
  // 13. WATCH LOOP
  // ==========================================================================

  const hub = createAlertHub({ script: SCRIPT_ID, getSettings: () => settings, ui });

  // X has renamed the Explore requests more than once (guide.json, ExplorePage,
  // GenericTimelineById), so every GraphQL answer is collected and searched for
  // trend items instead of matching one operation name.
  const ANY_OP = { includes: (op) => !!op };

  /** Visit one Explore tab and return { items, source } or a status string. */
  async function sampleTab(tab) {
    const st = status[tab] || (status[tab] = {});
    st.lastChecked = nowIso();
    st.mode = run.nav.mode;
    run.phase = `reading ${tab}`;
    const res = await run.nav.visit(`/explore/tabs/${tab}`, {
      ops: ANY_OP,
      isDone: (list) => list.some((r) => r.json && trendsFromJson(r.json).length >= 5),
      settleMs: 0,
      timeoutMs: settings.visitTimeoutSeconds * 1000,
    });
    if (!run.running || !run.nav) return 'stopped';
    if (res.switchedToTab) { run.modeNote = 'Tab mode: this tab now moves between the Explore tabs. Leave it open and use another tab for X.'; return 'retry'; }
    if (res.rateLimited) { st.state = 'rate limited'; st.error = ''; return 'ratelimited'; }
    let items = [];
    let source = 'json';
    for (const r of res.responses) {
      if (!r.json || r.rateLimited) continue;
      const found = trendsFromJson(r.json);
      if (found.length > items.length) items = found;
    }
    if (!items.length) {
      items = trendsFromDom(run.nav.win.document);
      source = 'page';
    }
    if (!items.length) { st.state = 'empty'; st.error = res.timedOut ? 'No trend list arrived in time' : 'No trends found'; return 'error'; }
    items = items.slice(0, Math.max(5, Number(settings.maxTrendsPerTab) || 50));
    const sample = { ts: nowIso(), tab, source, items };
    const prev = latest[tab] || null;
    const out = applySample({ history, prev, sample, settings, keywords });
    history = out.history;
    samples.push(sample);
    latest[tab] = sample;
    saveHistory();
    saveSamples();
    for (const ev of out.events) hub.emit(ev);
    updateBadge();
    st.state = 'ok';
    st.error = '';
    st.count = items.length;
    renderViews();
    return 'ok';
  }

  function cycleSeconds() {
    return Math.max(60, (Number(settings.sampleMinutes) || 10) * 60);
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
        if (run.nav.mode === 'tab') run.modeNote = 'Tab mode: this tab now moves between the Explore tabs. Leave it open and use another tab for X.';
      }
      let clean = true;
      const list = tabsOn();
      if (!list.length) run.phase = 'no tabs switched on';
      for (const tab of list) {
        if (!alive()) return;
        if (!tabsOn().includes(tab)) continue;
        while (alive() && settings.pauseWhenHidden && document.hidden) { run.phase = 'paused (tab hidden)'; await sleep(2000); }
        let result;
        try {
          result = await sampleTab(tab);
          if (result === 'retry' && alive()) result = await sampleTab(tab);
        } catch (e) {
          result = 'error';
          const st = status[tab] || (status[tab] = {});
          st.state = 'error';
          st.error = e && e.message ? e.message : String(e);
          warn(`${tab}:`, e);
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
        run.phase = 'waiting between tabs';
        const pause = withJitter(settings.tabDelaySeconds, settings.jitterSeconds);
        run.nextAt = Date.now() + pause;
        await sleep(pause);
      }
      if (clean) run.backoffLevel = 0;
      const wait = Math.max(0, cycleSeconds() * 1000 - (Date.now() - cycleStart)) + withJitter(0, settings.jitterSeconds);
      run.phase = 'waiting for next round';
      run.nextAt = Date.now() + wait;
      await sleep(wait);
    }
  }

  // ==========================================================================
  // 14. CONSOLE API, start / stop
  // ==========================================================================

  async function start() {
    if (run.running) return;
    if (!tabsOn().length) { alert('Switch on at least one Explore tab first.'); return; }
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
        if (mode === 'tab') {
          run.modeNote = 'Tab mode: this tab now moves between the Explore tabs. Leave it open and use another tab for X.';
          if (ui.els.toasts) showToast({ severity: 'notable', account: { handle: SCRIPT_ID }, title: 'Tab mode', text: `${reason} This tab is now dedicated to watching.`, url: '' });
        }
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
    log(`Logging ${tabsOn().join(', ')} every ${Math.round(cycleSeconds() / 60)} min, watching ${keywords.length} keywords.`);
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
    saveHistory();
    renderStatus();
    log('Stopped.');
  }

  function destroy() {
    stop();
    hub.destroy();
    clearInterval(ui.ticker);
    if (ui.cleanupDrag) ui.cleanupDrag();
    if (ui.host) ui.host.remove();
    if (window.XActions && window.XActions.trendHistoryWatch === api) delete window.XActions.trendHistoryWatch;
    log('Closed. Your keywords, trend history and alert log stay saved in this browser.');
  }

  const api = {
    start,
    stop,
    destroy,
    keywords: (list) => { if (Array.isArray(list)) setKeywords(list); return clone(keywords); },
    now: (tab) => clone(latest[tab || ui.nowTab || 'trending'] || null),
    history: () => clone(Object.values(history)),
    samples: () => clone(samples),
    events: () => hub.log.slice(),
    export: (format) => exportData(format === 'csv' || format === 'history-csv' || format === 'events-csv' ? format : 'json'),
    status: () => ({ running: run.running, mode: run.nav ? run.nav.mode : null, cycle: run.cycle, phase: run.phase, tabs: tabsOn().map((t) => Object.assign({ tab: t }, status[t] || {})) }),
    connectRelay: () => hub.relay.connect(),
    matchKeywords: (name) => matchKeywords(name, keywords),
    parsePostCount,
    settings: () => clone(settings),
    version: SCRIPT_VERSION,
  };
  window.XActions = window.XActions || {};
  window.XActions.trendHistoryWatch = api;

  buildPanel();
  log(`Ready. ${keywords.length} keywords, tabs: ${tabsOn().join(', ') || 'none'}. Click Start in the panel, or run XActions.trendHistoryWatch.start().`);
  if (settings.autoStart && tabsOn().length) start();
})();
