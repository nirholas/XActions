// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 📈 Ticker Velocity Watch
 * ============================================================
 *
 * @name        tickerVelocityWatch.js
 * @description Measure how fast cashtags, keywords or contract addresses are being posted about
 *              in Latest search and alert on spikes against their own rolling baseline.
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
 * 4. In the panel, list the terms to measure (one per line, e.g. $WIF, a
 *    keyword, or a contract address, optional note after " # "), click Save
 *    list, then Start
 * 5. Optional: click "Connect relay" to forward alerts to Discord, Telegram,
 *    ntfy or your own webhook through https://xactions.app/relay
 *
 * Each cycle opens the Latest search for every term inside a hidden frame of
 * x.com and reads the JSON X's own web app downloads (no extra API calls,
 * nothing is clicked). It counts posts and distinct authors in the last few
 * minutes, keeps a series per term, and compares each new point with the
 * term's own recent average. If the frame cannot load X it falls back to
 * "tab mode" (this tab then moves between the searches itself).
 *
 * Alerts:
 *   velocity_spike    posts per minute jumped (a multiple of the baseline, or a z-score)
 *   authors_spike     distinct authors jumped the same way
 *   first_appearance  a term that had no results on every earlier check now has some
 *
 * The first few checks only build the baseline. One search page holds about
 * 20 posts: when a term moves faster than that between checks, the rate is
 * estimated from the time the page covers and the point is marked "saturated".
 *
 * Console: XActions.tickerVelocityWatch.start(), .stop(), .add('$WIF'),
 *          .remove('$WIF'), .series('$WIF'), .events(),
 *          .export('json' | 'csv' | 'series'), .status()
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 *
 * terms                Starting list of terms. Once you click Save in the panel, the
 *                      saved list is used instead.
 * windowMinutes        Posts and authors are counted over this many recent minutes.
 * maxPages             Search pages read per check when the first page is saturated.
 * baselinePoints       How many earlier points make the rolling baseline.
 * minBaselinePoints    No spike alert until a term has this many points.
 * spikeMultiple        Spike when the rate reaches this multiple of the baseline average.
 * zThreshold           ...or when it is this many standard deviations above it.
 * minRatePerMin        A posts spike also needs at least this many posts per minute.
 * minAuthors           An authors spike also needs at least this many distinct authors.
 * cooldownMinutes      After an alert, the same term and type stay quiet this long.
 * seriesCap            Points kept per term.
 * searchesPer15MinWarn Warn in the panel when the list would make more searches than this
 *                      per 15 minutes (X rate limits search).
 * mode                 'auto' (hidden frame, tab mode if that fails), 'frame' or 'tab'.
 * minCycleSeconds      Shortest time from the start of one full cycle to the next.
 * targetDelaySeconds   Pause between two page visits inside a cycle.
 * jitterSeconds        Random 0 to N extra seconds added to every pause.
 * visitTimeoutSeconds  Give up on one page visit after this long.
 * reloadFrameEveryCycles  Reload the hidden frame every N cycles so X sends fresh
 *                      data instead of its cache (0 = never).
 * events               Turn each event type on or off.
 * severity             info, notable or urgent for each event type.
 * quietHours           No sound, toast, desktop or relay alert between start and end
 *                      (local time). Urgent alerts still go out when allowUrgent is true.
 * sound, desktop, toast  Alert channels.
 * pauseWhenHidden      Pause the cycle while this tab is hidden.
 * baseBackoffSeconds   First wait after X rate limits; doubles each time.
 * maxBackoffMinutes    Longest wait after a rate limit.
 * autoStart            Start watching as soon as the script is pasted.
 */
(() => {
  'use strict';

  const CONFIG = {
    terms: [],                    // Starting list, e.g. ['$WIF', 'pump.fun # launches']
    windowMinutes: 10,            // Count posts over the last N minutes
    maxPages: 2,                  // Search pages per check when the first one is saturated
    baselinePoints: 30,           // Earlier points in the rolling baseline
    minBaselinePoints: 5,         // No spike alert before this many points
    spikeMultiple: 3,             // Spike at N times the baseline average
    zThreshold: 3,                // ...or N standard deviations above it
    minRatePerMin: 0.5,           // Posts spike needs at least this many posts per minute
    minAuthors: 3,                // Authors spike needs at least this many distinct authors
    cooldownMinutes: 30,          // Quiet time per term and type after an alert
    seriesCap: 2000,              // Points kept per term
    searchesPer15MinWarn: 50,     // Warn above this many searches per 15 minutes
    minCycleSeconds: 120,         // Shortest time between the starts of two cycles
    mode: 'auto',                 // 'auto', 'frame' or 'tab'
    targetDelaySeconds: 4,        // Pause between two page visits
    jitterSeconds: 3,             // Random extra 0 to N seconds per pause
    visitTimeoutSeconds: 20,      // Give up on one page visit after this long
    reloadFrameEveryCycles: 1,    // Reload the hidden frame every N cycles (0 = never)
    quietHours: { enabled: false, start: '23:00', end: '07:00', allowUrgent: true }, // Local time
    sound: true,                  // Beep on alerts (tone depends on severity)
    desktop: true,                // Desktop notification (permission asked on Start)
    toast: true,                  // On-page toast
    pauseWhenHidden: false,       // Pause while this tab is hidden
    baseBackoffSeconds: 60,       // First wait after a rate limit, doubles each time
    maxBackoffMinutes: 30,        // Longest wait after a rate limit
    autoStart: false,             // Start as soon as the script is pasted
    events: { velocity_spike: true, authors_spike: true, first_appearance: true }, // Per-event on/off
    severity: { velocity_spike: 'urgent', authors_spike: 'notable', first_appearance: 'notable' }, // info, notable or urgent
  };

  const SCRIPT_ID = 'tickerVelocityWatch';
  const LOG_EMOJI = '📈';
  const SCRIPT_VERSION = '1.0.0';
  const LOG_PREFIX = LOG_EMOJI + ' [' + SCRIPT_ID + ']';
  const STORAGE_PREFIX = 'xactions.' + SCRIPT_ID + '.';
  const RELAY_URL = 'https://xactions.app/relay';
  const RELAY_ORIGIN = 'https://xactions.app';
  const RELAY_WINDOW_NAME = 'xactions-relay';
  const MAX_EVENTS = 5000;
  const MAX_SAVED_EVENTS = 1000; // about 1.2 MB of localStorage, shared with x.com itself
  const EVENT_TYPES = Object.keys(CONFIG.events);
  const SEVERITIES = ['info', 'notable', 'urgent'];
  const TAB_NOTE = 'Tab mode: this tab now moves between the pages it checks. Leave it open and use another tab for X.';

  if (window.XActions && window.XActions[SCRIPT_ID] && typeof window.XActions[SCRIPT_ID].destroy === 'function') {
    try { window.XActions[SCRIPT_ID].destroy(); } catch (e) { console.warn(LOG_PREFIX, 'old copy did not stop cleanly', e); }
  }
  const MIN_CYCLE_FLOOR = 30;
  const MAX_SEEN_PER_TERM = 1500;
  const SEEN_MAX_AGE_MS = 48 * 3600000;
  const FULL_PAGE = 15; // a page with at least this many posts is treated as full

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


  // ==========================================================================
  // 2. PERSISTENCE (localStorage, keys xactions.tickerVelocityWatch.*)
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



  // ==========================================================================
  // 7. RATES, BASELINE AND SPIKES (pure: no DOM, no storage)
  // ==========================================================================
  // termState = { seen: { postId: { t: ms, a: authorId } }, series: [point],
  //               polls, everHadResults, cooldown: { type: ms } }
  // point = { ts, rate, authors, newPosts, saturated, mean, z }

  const round2 = (n) => Math.round(n * 100) / 100;

  /** "term  # note", "!term" (paused). A line starting with "# " or "//" is a comment; "#tag" is a term. */
  function parseTermLine(line) {
    let s = String(line || '').trim();
    if (!s || /^#\s/.test(s) || s === '#' || s.startsWith('//')) return null;
    let enabled = true;
    if (s.startsWith('!')) { enabled = false; s = s.slice(1).trim(); }
    let note = '';
    const m = s.match(/\s+#\s+(.*)$/);
    if (m) { note = m[1].trim(); s = s.slice(0, m.index).trim(); }
    const term = s.replace(/\s+/g, ' ');
    if (!term || term.length > 200) return null;
    return { term, note, enabled };
  }
  const termLine = (t) => `${t.enabled ? '' : '!'}${t.term}${t.note ? '  # ' + t.note : ''}`;
  const termKey = (term) => String(term || '').replace(/\s+/g, ' ').trim().toLowerCase();

  function mergeTerms(current, parsed) {
    const byKey = new Map(current.map((t) => [termKey(t.term), t]));
    const out = [];
    const seen = new Set();
    for (const p of parsed) {
      const k = termKey(p.term);
      if (seen.has(k)) continue;
      seen.add(k);
      const old = byKey.get(k);
      out.push(Object.assign({ key: old ? old.key : 'k-' + randomId() }, p));
    }
    return out;
  }

  function newTermState() {
    return { seen: {}, series: [], polls: 0, everHadResults: false, cooldown: {} };
  }

  /** Mean, population standard deviation and count of `field` over the last n points. */
  function baselineStats(series, n, field) {
    const vals = series.slice(-Math.max(1, n)).map((p) => p[field]).filter(isNum);
    if (!vals.length) return { mean: 0, std: 0, n: 0 };
    const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
    const variance = vals.reduce((a, b) => a + (b - mean) * (b - mean), 0) / vals.length;
    const std = Math.sqrt(variance);
    return { mean, std: std < 1e-9 ? 0 : std, n: vals.length }; // float noise on a flat series is not spread
  }

  /** Is `value` a spike against stats? Needs value >= minValue, then a multiple or a z-score. */
  function spikeTest(value, stats, s, minValue) {
    const z = stats.std > 0 ? (value - stats.mean) / stats.std : 0;
    const multiple = stats.mean > 0 ? value / stats.mean : null;
    if (stats.n < Math.max(1, Number(s.minBaselinePoints) || 5) || value < minValue) return { spike: false, z, multiple };
    const byMultiple = value >= stats.mean * (Number(s.spikeMultiple) || 3);
    const byZ = stats.std > 0 && z >= (Number(s.zThreshold) || 3);
    return { spike: byMultiple || byZ, z, multiple, byMultiple, byZ };
  }

  /**
   * Posts per minute and distinct authors over the window, from every post
   * seen so far (this page and earlier checks). When the page is full and its
   * oldest post is newer than both the window start and the previous check,
   * posts may have been missed in between: the rate is then also estimated
   * from the page alone (posts / minutes covered) and the larger value used.
   */
  function measure(seen, pagePosts, nowMs, windowMinutes, lastPollMs) {
    const win = Math.max(1, Number(windowMinutes) || 10);
    const winStart = nowMs - win * 60000;
    const inWin = Object.values(seen).filter((p) => p.t >= winStart && p.t <= nowMs + 120000);
    let rate = inWin.length / win;
    let authors = new Set(inWin.map((p) => p.a)).size;
    const times = pagePosts.map((p) => Date.parse(p.createdAt)).filter(Number.isFinite);
    const oldest = times.length ? Math.min.apply(null, times) : nowMs;
    const coverFrom = Math.max(winStart, lastPollMs || winStart);
    const saturated = pagePosts.length >= FULL_PAGE && oldest > coverFrom;
    if (saturated) {
      const spanMin = Math.max(0.5, (nowMs - oldest) / 60000);
      const pageRate = pagePosts.length / spanMin;
      if (pageRate > rate) {
        rate = pageRate;
        const pageAuthors = new Set(pagePosts.map((p) => p.authorId || p.authorHandle)).size;
        authors = Math.max(authors, Math.min(Math.round(rate * win), Math.round(pageAuthors * win / spanMin)));
      }
    }
    return { rate: round2(rate), authors, saturated };
  }

  /**
   * Fold one search check into the term's state. Returns { point, alerts }
   * where alerts are { type, title, text, data } (the caller adds account and url).
   */
  function processPoll(state, pagePosts, nowMs, s) {
    const alerts = [];
    const lastPollMs = state.series.length ? Date.parse(state.series[state.series.length - 1].ts) : 0;
    let newPosts = 0;
    for (const p of pagePosts) {
      const t = Date.parse(p.createdAt);
      if (state.seen[p.id] || !Number.isFinite(t)) continue;
      state.seen[p.id] = { t, a: p.authorId || p.authorHandle || '' };
      newPosts++;
    }
    // Prune: drop old entries, then keep the newest MAX_SEEN_PER_TERM.
    let ids = Object.keys(state.seen).filter((id) => nowMs - state.seen[id].t <= SEEN_MAX_AGE_MS);
    if (ids.length > MAX_SEEN_PER_TERM) ids = ids.sort((a, b) => state.seen[b].t - state.seen[a].t).slice(0, MAX_SEEN_PER_TERM);
    const kept = {};
    for (const id of ids) kept[id] = state.seen[id];
    state.seen = kept;

    const m = measure(state.seen, pagePosts, nowMs, s.windowMinutes, lastPollMs);
    const rateStats = baselineStats(state.series, s.baselinePoints, 'rate');
    const authorStats = baselineStats(state.series, s.baselinePoints, 'authors');
    const rateTest = spikeTest(m.rate, rateStats, s, Number(s.minRatePerMin) || 0);
    const authorTest = spikeTest(m.authors, authorStats, s, Number(s.minAuthors) || 0);
    const cool = Math.max(0, Number(s.cooldownMinutes) || 0) * 60000;
    const ready = (type) => !state.cooldown[type] || nowMs - state.cooldown[type] >= cool;
    const fmtMult = (x) => (x === null ? 'from a zero baseline' : `${round2(x)}x the baseline`);

    if (state.polls > 0 && !state.everHadResults && pagePosts.length > 0 && ready('first_appearance')) {
      alerts.push({ type: 'first_appearance', title: `First posts for this term (${pagePosts.length})`, text: `Every earlier check found nothing. Newest: ${clip(pagePosts[0].text, 160)}`, data: { posts: pagePosts.length } });
      state.cooldown.first_appearance = nowMs;
    }
    if (rateTest.spike && ready('velocity_spike')) {
      alerts.push({
        type: 'velocity_spike',
        title: `${m.rate} posts/min (${fmtMult(rateTest.multiple)})`,
        text: `Baseline ${round2(rateStats.mean)}/min over ${rateStats.n} checks, z ${round2(rateTest.z)}. ${m.authors} distinct authors in the last ${s.windowMinutes} min${m.saturated ? ' (estimated, page saturated)' : ''}.`,
        data: { rate: m.rate, mean: round2(rateStats.mean), std: round2(rateStats.std), z: round2(rateTest.z), multiple: rateTest.multiple === null ? null : round2(rateTest.multiple), authors: m.authors, saturated: m.saturated },
      });
      state.cooldown.velocity_spike = nowMs;
    }
    if (authorTest.spike && ready('authors_spike')) {
      alerts.push({
        type: 'authors_spike',
        title: `${m.authors} distinct authors in ${s.windowMinutes} min (${fmtMult(authorTest.multiple)})`,
        text: `Baseline ${round2(authorStats.mean)} authors over ${authorStats.n} checks, z ${round2(authorTest.z)}. Rate ${m.rate} posts/min.`,
        data: { authors: m.authors, mean: round2(authorStats.mean), std: round2(authorStats.std), z: round2(authorTest.z), multiple: authorTest.multiple === null ? null : round2(authorTest.multiple), rate: m.rate, saturated: m.saturated },
      });
      state.cooldown.authors_spike = nowMs;
    }
    if (pagePosts.length) state.everHadResults = true;
    state.polls++;
    const point = { ts: new Date(nowMs).toISOString(), rate: m.rate, authors: m.authors, newPosts, saturated: m.saturated, mean: round2(rateStats.mean), z: round2(rateTest.z) };
    state.series.push(point);
    const cap = Math.max(50, Number(s.seriesCap) || 2000);
    if (state.series.length > cap) state.series.splice(0, state.series.length - cap);
    return { point, alerts };
  }

  /** Searches per 15 minutes the list makes at the current cycle length (first pages only). */
  function searchesPer15(nTerms, cycleSec) {
    return Math.round(nTerms * (900 / Math.max(1, cycleSec)));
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
        const n = new Notification(`${ev.severity === 'urgent' ? '🚨 ' : ''}${evWho(ev)}: ${ev.title}`, {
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
      log(`${ev.severity.toUpperCase()} ${evWho(ev)} ${ev.type}: ${ev.title}`, ev.url);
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

  const SERIES_CSV_COLUMNS = ['term', 'ts', 'rate', 'authors', 'new_posts', 'saturated', 'mean', 'z'];
  function seriesToCsv(rows) {
    const out = [SERIES_CSV_COLUMNS.map(csvCell).join(',')];
    for (const r of rows) out.push([r.term, r.ts, r.rate, r.authors, r.newPosts, r.saturated, r.mean, r.z].map(csvCell).join(','));
    return out.join('\r\n');
  }

  // ==========================================================================
  // 10. TERMS AND STATE
  // ==========================================================================

  let settings = loadSettings();
  const status = {}; // job or target key -> { lastChecked, state, error, mode, ... }
  const run = { running: false, token: 0, cycle: 0, nav: null, backoffLevel: 0, nextAt: 0, phase: 'stopped', modeNote: '', jobs: null };
  const saveSettings = () => saveJson('settings', settings);
  let terms = loadJson('terms', null);
  if (!Array.isArray(terms)) terms = mergeTerms([], (CONFIG.terms || []).map(parseTermLine).filter(Boolean));
  let termState = loadJson('termState', {}) || {};
  const saveTerms = () => saveJson('terms', terms);
  const saveTermState = () => saveJson('termState', termState, () => {
    for (const st of Object.values(termState)) {
      st.series = (st.series || []).slice(-Math.floor((st.series || []).length / 2));
      const ids = Object.keys(st.seen || {}).sort((a, b) => st.seen[b].t - st.seen[a].t).slice(0, 300);
      const kept = {};
      for (const id of ids) kept[id] = st.seen[id];
      st.seen = kept;
    }
  });
  const saveAll = () => { saveTerms(); saveTermState(); };
  const stateOf = (t) => termState[t.key] || (termState[t.key] = newTermState());

  function onTermsChanged() {
    const keys = new Set(terms.map((t) => t.key));
    for (const k of Object.keys(termState)) if (!keys.has(k)) delete termState[k];
    saveTermState();
    sparkDirty = true;
  }

  function rateWarning() {
    const n = terms.filter((t) => t.enabled).length;
    const per15 = searchesPer15(n, cycleSeconds());
    const limit = Number(settings.searchesPer15MinWarn) || 50;
    return per15 > limit ? `${n} terms every ${cycleSeconds()} s is about ${per15} searches per 15 min (more than ${limit}). X may rate limit search: lengthen the cycle or shorten the list.` : '';
  }

  const termUrl = (term) => 'https://x.com' + searchPath(term, 'Latest');

  // ==========================================================================
  // 11. PANEL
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

  const PANEL_TITLE = '📈 Ticker Velocity Watch';
  const PANEL_EXTRA_CSS = 'canvas.spark { display: block; width: 120px; height: 26px; background: #16181c; border-radius: 4px; }';
  const FEED_EMPTY_TEXT = 'No alerts yet. The first checks of each term build its baseline.';
  const STATUS_HEADERS = ['Term', 'Now', 'Trend', 'State'];

  function statusSummary() {
    return `${terms.filter((t) => t.enabled).length} of ${terms.length} terms on`;
  }

  // One canvas per term, reused across renders; redrawn when its series changes.
  const sparks = new Map();
  let sparkDirty = true;

  function drawSpark(canvas, series) {
    let ctx = null;
    try { ctx = canvas.getContext('2d'); } catch (e) { ctx = null; }
    if (!ctx) return false;
    const W = canvas.width;
    const H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    const pts = series.slice(-60);
    if (pts.length < 2) return true;
    const max = Math.max(0.1, ...pts.map((p) => p.rate));
    const x = (i) => (i / (pts.length - 1)) * (W - 2) + 1;
    const y = (v) => H - 2 - (v / max) * (H - 4);
    if (pts[pts.length - 1].mean > 0) {
      ctx.strokeStyle = '#3e4144';
      ctx.beginPath();
      ctx.moveTo(0, y(pts[pts.length - 1].mean));
      ctx.lineTo(W, y(pts[pts.length - 1].mean));
      ctx.stroke();
    }
    ctx.strokeStyle = '#1d9bf0';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    pts.forEach((p, i) => { if (i === 0) ctx.moveTo(x(i), y(p.rate)); else ctx.lineTo(x(i), y(p.rate)); });
    ctx.stroke();
    const last = pts[pts.length - 1];
    ctx.fillStyle = last.saturated ? '#ffad1f' : '#e7e9ea';
    ctx.beginPath();
    ctx.arc(x(pts.length - 1), y(last.rate), 2, 0, Math.PI * 2);
    ctx.fill();
    return true;
  }

  function sparkFor(t) {
    let c = sparks.get(t.key);
    if (!c) {
      c = h('canvas', { class: 'spark', width: '120', height: '26', title: 'Posts per minute, last 60 checks (grey line: baseline)' });
      sparks.set(t.key, c);
    }
    return c;
  }

  function statusRows() {
    return terms.map((t) => {
      const st = status[t.key] || {};
      const ts = termState[t.key];
      const last = ts && ts.series.length ? ts.series[ts.series.length - 1] : null;
      const text = !t.enabled ? 'paused' : st.state || (last ? 'ok' : 'not checked');
      return {
        title: [t.note, st.lastChecked ? 'checked ' + relTime(st.lastChecked) : '', st.error].filter(Boolean).join('\n'),
        cells: [
          h('a', { href: termUrl(t.term), target: '_blank', rel: 'noopener noreferrer', text: clip(t.term, 28) }),
          last ? `${last.rate}/min, ${last.authors} au${last.saturated ? ' (est.)' : ''}` : '',
          sparkFor(t),
          { text: st.error ? `${text}: ${clip(st.error, 40)}` : text, cls: stateClass(text) },
        ],
      };
    });
  }

  function renderExtra() {
    if (ui.els.rateNote) {
      const w = rateWarning();
      ui.els.rateNote.textContent = w;
      ui.els.rateNote.style.display = w ? '' : 'none';
    }
    if (!sparkDirty) return;
    sparkDirty = false;
    for (const t of terms) {
      const ts = termState[t.key];
      drawSpark(sparkFor(t), ts ? ts.series : []);
    }
  }

  function refreshTermsArea() {
    if (ui.els.termsArea) ui.els.termsArea.value = terms.map(termLine).join('\n');
  }

  function onSaveTerms() {
    terms = mergeTerms(terms, ui.els.termsArea.value.split('\n').map(parseTermLine).filter(Boolean));
    saveTerms();
    refreshTermsArea();
    onTermsChanged();
    renderStatus();
    log(`Saved ${terms.length} terms.`);
  }

  function exportTermList() {
    downloadFile(JSON.stringify({ script: SCRIPT_ID, v: 1, exportedAt: nowIso(), terms: terms.map((t) => ({ term: t.term, note: t.note, enabled: t.enabled })) }, null, 2), 'json', 'application/json');
  }

  function importTermList(text) {
    let parsed;
    try {
      const data = JSON.parse(text);
      const list = Array.isArray(data) ? data : (data && Array.isArray(data.terms) ? data.terms : []);
      parsed = list.map((x) => (typeof x === 'string' ? parseTermLine(x) : x && x.term ? parseTermLine(`${x.enabled === false ? '!' : ''}${x.term}${x.note ? ' # ' + x.note : ''}`) : null)).filter(Boolean);
    } catch (err) {
      parsed = text.split(/\r?\n/).map(parseTermLine).filter(Boolean);
    }
    if (!parsed.length) { alert('No terms found in that file.'); return; }
    terms = mergeTerms(terms, terms.map((t) => ({ term: t.term, note: t.note, enabled: t.enabled })).concat(parsed));
    saveTerms();
    refreshTermsArea();
    onTermsChanged();
    renderStatus();
    log(`Imported terms; ${terms.length} on the list.`);
  }

  function panelSections() {
    ui.els.termsArea = h('textarea', { spellcheck: 'false', placeholder: '$WIF  # meme\npump.fun\n7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr' });
    refreshTermsArea();
    ui.els.rateNote = h('div', { class: 'note', style: 'display:none' });
    return [
      ui.els.rateNote,
      h('details', { open: !terms.length },
        h('summary', { text: 'Terms' }),
        h('div', { class: 'small muted', text: 'One per line: a $cashtag, keyword, phrase or contract address, optional note after " # ". Any X search operator works. Start a line with ! to pause it.' }),
        ui.els.termsArea,
        h('div', { class: 'row' },
          h('button', { class: 'b', text: 'Save list', onclick: onSaveTerms }),
          h('button', { class: 'b ghost', text: 'Export list', onclick: exportTermList }),
          h('button', { class: 'b ghost', text: 'Import list', onclick: () => pickTextFile('.json,.txt,.csv', importTermList) }))),
    ];
  }

  function settingsRows() {
    return [
      h('div', { class: 'row' }, 'Window', numInput('windowMinutes', 1, 240), 'min, pages up to', numInput('maxPages', 1, 5)),
      h('div', { class: 'row' }, 'Baseline', numInput('baselinePoints', 3, 500), 'points, alert after', numInput('minBaselinePoints', 1, 500)),
      h('div', { class: 'row' }, 'Spike at', numInput('spikeMultiple', 1, 100), 'x or z', numInput('zThreshold', 1, 20)),
      h('div', { class: 'row' }, 'Needs', numInput('minRatePerMin', 0, 1000), 'posts/min or', numInput('minAuthors', 0, 10000), 'authors'),
      h('div', { class: 'row' }, 'Cooldown', numInput('cooldownMinutes', 0, 1440), 'min'),
    ];
  }

  function exportButtons() {
    return [h('button', { class: 'b ghost', text: 'Export series CSV', onclick: () => exportSeries() })];
  }

  function allSeriesRows() {
    const rows = [];
    for (const t of terms) for (const p of (termState[t.key] && termState[t.key].series) || []) rows.push(Object.assign({ term: t.term }, p));
    return rows;
  }

  function extraExportData() {
    return { terms: terms.map((t) => ({ term: t.term, note: t.note, enabled: t.enabled, series: ((termState[t.key] && termState[t.key].series) || []).slice() })) };
  }

  function exportSeries() {
    const csv = seriesToCsv(allSeriesRows());
    downloadFile(csv, 'csv', 'text/csv;charset=utf-8');
    return csv;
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
    textarea.short { min-height: 56px; }
    .pill { display: inline-block; padding: 0 6px; border-radius: 9px; background: #202327; color: #c4c9cc; font-size: 11px; margin-right: 4px; }
    .pill.bad { background: #3a0d11; color: #ff8a91; } .pill.warnc { background: #3a2a00; color: #ffd36b; } .pill.ok { background: #00301e; color: #4fe0a6; }
    .hist { list-style: none; margin: 4px 0; padding: 0; max-height: 260px; overflow-y: auto; }
    .hist li { padding: 4px 6px; border-bottom: 1px solid #202327; word-break: break-word; }
` + PANEL_EXTRA_CSS;

  const ui = {
    host: null, root: null, els: {}, feedLimit: 150,
    feedChanged() { renderFeed(); updateBadge(); },
    toast(ev) { showToast(ev); },
    relayChanged() { renderRelay(); },
  };

  /** Who an event is about, for one-line labels: @handle, or a name when there is no account. */
  function evWho(ev) {
    const a = ev.account || {};
    return a.handle ? '@' + a.handle : a.name || ev.script || SCRIPT_ID;
  }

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
      h('div', { class: 't', text: `${evWho(ev)}: ${ev.title}` }),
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
    if (!list.length) { ul.appendChild(h('li', { class: 'muted small', text: FEED_EMPTY_TEXT })); return; }
    for (const ev of list) {
      ul.appendChild(h('li', { class: `ev sev-${ev.severity}` },
        h('div', { class: 'meta', text: `${clockTime(ev.ts)}  ${evWho(ev)}  ${ev.type}` }),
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

  // ── Small settings controls (they write to `settings` and save at once) ──
  function numInput(key, min, max, obj) {
    const cur = obj ? settings[obj][key] : settings[key];
    return h('input', { type: 'number', min: String(min), max: String(max), value: String(cur), onchange: (e) => {
      const v = Number(e.target.value);
      if (!Number.isFinite(v)) return;
      const val = Math.min(max, Math.max(min, v));
      if (obj) settings[obj][key] = val; else settings[key] = val;
      saveSettings();
    } });
  }
  function checkBox(key, label, obj) {
    return h('label', {}, h('input', { type: 'checkbox', checked: !!(obj ? settings[obj][key] : settings[key]), onchange: (e) => { if (obj) settings[obj][key] = e.target.checked; else settings[key] = e.target.checked; saveSettings(); } }), label);
  }
  function selectInput(key, options) {
    return h('select', { onchange: (e) => { settings[key] = e.target.value; saveSettings(); } },
      options.map((o) => h('option', { value: o, text: o, selected: settings[key] === o })));
  }

  function renderStatus() {
    const els = ui.els;
    if (!els.status) return;
    const parts = [];
    parts.push(run.running ? `Running (${run.nav && run.nav.mode ? run.nav.mode + ' mode' : 'starting'})` : 'Stopped');
    if (run.running) {
      parts.push(`cycle ${run.cycle}`);
      if (run.phase) parts.push(run.phase);
      if (run.nextAt > Date.now()) parts.push(`next in ${Math.ceil((run.nextAt - Date.now()) / 1000)}s`);
    }
    parts.push(statusSummary());
    els.status.textContent = parts.filter(Boolean).join('  |  ');
    els.dot.className = 'dot' + (run.running ? (run.phase && /rate/i.test(run.phase) ? ' warn' : ' on') : '');
    els.startBtn.disabled = run.running;
    els.stopBtn.disabled = !run.running;
    els.modeNote.style.display = run.modeNote ? '' : 'none';
    els.modeNote.textContent = run.modeNote;

    const tbody = els.statusBody;
    tbody.textContent = '';
    const rows = statusRows();
    if (!rows.length) tbody.appendChild(h('tr', {}, h('td', { colspan: String(STATUS_HEADERS.length), class: 'muted', text: 'Nothing to watch yet.' })));
    for (const row of rows) {
      tbody.appendChild(h('tr', { title: row.title || '' }, row.cells.map((c) => {
        if (c && typeof c === 'object' && c.nodeType) return h('td', {}, c);
        if (c && typeof c === 'object') return h('td', { class: c.cls || '', text: String(c.text == null ? '' : c.text) });
        return h('td', { text: String(c == null ? '' : c) });
      })));
    }
    renderExtra();
  }

  /** Class for a state text in the status table. */
  function stateClass(text) {
    return /error|unavailable|rate|gone|protected/i.test(text) ? 'bad' : /^(ok|baseline)/.test(text) ? 'ok' : 'muted';
  }

  function buildPanel() {
    const hostId = `xactions-${SCRIPT_ID.toLowerCase()}-host`;
    const old = document.getElementById(hostId);
    if (old) old.remove();
    const host = document.createElement('div');
    host.id = hostId;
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
    els.toasts = h('div', { class: 'toasts' });

    const eventGrid = h('div', { class: 'grid' });
    for (const type of EVENT_TYPES) {
      eventGrid.appendChild(h('label', {}, h('input', { type: 'checkbox', checked: settings.events[type] !== false, onchange: (e) => { settings.events[type] = e.target.checked; saveSettings(); } }), type));
      if (settings.severity && type in settings.severity) {
        eventGrid.appendChild(h('select', { onchange: (e) => { settings.severity[type] = e.target.value; saveSettings(); } },
          SEVERITIES.map((s) => h('option', { value: s, text: s, selected: settings.severity[type] === s }))));
      } else {
        eventGrid.appendChild(h('span', { class: 'muted small', text: 'per rule' }));
      }
    }

    const panel = h('div', { class: 'panel' + (pos.collapsed ? ' collapsed' : '') },
      h('div', { class: 'head' },
        els.dot,
        h('span', { class: 'title', text: PANEL_TITLE }),
        els.badge,
        h('button', { class: 'icon', title: 'Collapse', text: '▁', onclick: () => { panel.classList.toggle('collapsed'); savePos(); } }),
        h('button', { class: 'icon', title: 'Stop and close', text: '✕', onclick: () => destroy() })),
      h('div', { class: 'body' },
        h('div', { class: 'row' }, els.startBtn, els.stopBtn, els.relayBtn),
        els.status,
        els.modeNote,
        panelSections(),
        h('details', { open: true },
          h('summary', { text: 'Status' }),
          h('table', {}, h('thead', {}, h('tr', {}, STATUS_HEADERS.map((t) => h('th', { text: t })))), els.statusBody)),
        h('details', {},
          h('summary', { text: 'Alerts and settings' }),
          h('div', { class: 'row' }, checkBox('sound', 'Sound'), checkBox('desktop', 'Desktop'), checkBox('toast', 'Toast'), checkBox('pauseWhenHidden', 'Pause when hidden')),
          h('div', { class: 'row' }, 'Cycle every', numInput('minCycleSeconds', MIN_CYCLE_FLOOR, 86400), 's, pause', numInput('targetDelaySeconds', 1, 120), 's + up to', numInput('jitterSeconds', 0, 60), 's'),
          h('div', { class: 'row' }, 'Mode (next start):', selectInput('mode', ['auto', 'frame', 'tab'])),
          settingsRows(),
          h('div', { class: 'row' }, checkBox('enabled', 'Quiet hours', 'quietHours'),
            h('input', { type: 'text', style: 'width:60px', value: settings.quietHours.start, onchange: (e) => { settings.quietHours.start = e.target.value.trim(); saveSettings(); } }), 'to',
            h('input', { type: 'text', style: 'width:60px', value: settings.quietHours.end, onchange: (e) => { settings.quietHours.end = e.target.value.trim(); saveSettings(); } }),
            checkBox('allowUrgent', 'urgent still alerts', 'quietHours')),
          h('div', { class: 'small muted', text: 'Events (on/off and severity):' }),
          eventGrid),
        h('details', { open: true },
          h('summary', {}, 'Events ', els.feedCount),
          h('div', { class: 'row' },
            h('button', { class: 'b ghost', text: 'Export JSON', onclick: () => exportEvents('json') }),
            h('button', { class: 'b ghost', text: 'Export CSV', onclick: () => exportEvents('csv') }),
            exportButtons(),
            h('button', { class: 'b ghost', text: 'Mark read', onclick: () => { hub.markRead(); updateBadge(); } }),
            h('button', { class: 'b ghost', text: 'Clear', onclick: () => { if (confirm('Clear the event log?')) hub.clear(); } })),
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

    // Drag by the header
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

  function exportEvents(format) {
    const events = hub.log.slice();
    if (format === 'csv') {
      const csv = eventsToCsv(events);
      downloadFile(csv, 'csv', 'text/csv;charset=utf-8');
      return csv;
    }
    const json = JSON.stringify(Object.assign({ script: SCRIPT_ID, version: SCRIPT_VERSION, exportedAt: nowIso() }, extraExportData(), { events }), null, 2);
    downloadFile(json, 'json', 'application/json');
    return json;
  }

  /** Read a text file the user picked, then call onText(text). */
  function pickTextFile(accept, onText) {
    const input = h('input', { type: 'file', accept, style: 'display:none' });
    input.addEventListener('change', () => {
      const file = input.files && input.files[0];
      input.remove();
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => onText(String(reader.result || ''));
      reader.readAsText(file);
    });
    (ui.root || document.body).appendChild(input);
    input.click();
  }
  // ==========================================================================
  // 12. WATCH LOOP
  // ==========================================================================

  const hub = createAlertHub({ script: SCRIPT_ID, getSettings: () => settings, ui });

  // ── Search pages (Latest, Top or People), and scrolling for more ──

  const sameQuery = (a, b) => String(a || '').replace(/\s+/g, ' ').trim().toLowerCase() === String(b || '').replace(/\s+/g, ' ').trim().toLowerCase();

  /** /search path for a query. product: 'Latest' (default), 'Top' or 'People'. */
  function searchPath(query, product) {
    const f = product === 'People' ? '&f=user' : product === 'Top' ? '' : '&f=live';
    return `/search?q=${encodeURIComponent(query)}&src=typed_query${f}`;
  }

  /** A SearchTimeline answer for this query (and product, when X sends it). */
  function isSearchFor(r, query, product) {
    if (r.op !== 'SearchTimeline' || !sameQuery(r.vars.rawQuery, query)) return false;
    return !product || !r.vars.product || r.vars.product === product;
  }

  /**
   * Open a search inside the watcher and return { responses, rateLimited, switchedToTab, timedOut }
   * with only the answers for this query. With pages > 1, scrolls for more.
   */
  async function visitSearch(query, product, pages) {
    const res = await run.nav.visit(searchPath(query, product), {
      ops: ['SearchTimeline'],
      isDone: (list) => list.some((r) => isSearchFor(r, query, product)),
      settleMs: 2500,
      timeoutMs: settings.visitTimeoutSeconds * 1000,
    });
    const out = { responses: res.responses.filter((r) => r.json && !r.rateLimited && isSearchFor(r, query, product)), rateLimited: res.rateLimited, switchedToTab: !!res.switchedToTab, timedOut: res.timedOut };
    for (let p = 1; p < (pages || 1) && out.responses.length && !out.rateLimited && run.running && run.nav; p++) {
      const more = await scrollForMore(['SearchTimeline'], (r) => isSearchFor(r, query, product), 8000);
      if (more.rateLimited) { out.rateLimited = true; break; }
      if (!more.responses.length) break;
      out.responses.push(...more.responses);
    }
    return out;
  }

  // Responses that arrive between visits (while scrolling) go to pager.sink.
  const pager = { sink: null };

  /**
   * Scroll the watcher's page down and collect the next answers of `ops`
   * that pass `accept`. Resolves { responses, rateLimited } 1.5 s after the
   * last match, or after timeoutMs with nothing.
   */
  function scrollForMore(ops, accept, timeoutMs) {
    const win = run.nav && run.nav.win;
    if (!win) return Promise.resolve({ responses: [], rateLimited: false });
    return new Promise((resolve) => {
      const got = [];
      let rateLimited = false;
      let timer = null;
      const finish = () => { clearTimeout(timer); pager.sink = null; resolve({ responses: got, rateLimited }); };
      pager.sink = (r) => {
        if (r.rateLimited) { rateLimited = true; return finish(); }
        if (!ops.includes(r.op) || (accept && !accept(r)) || !r.json) return;
        got.push(r);
        clearTimeout(timer);
        timer = setTimeout(finish, 1500);
      };
      timer = setTimeout(finish, timeoutMs);
      try {
        const doc = win.document;
        win.scrollTo(0, Math.max(doc.documentElement.scrollHeight, doc.body ? doc.body.scrollHeight : 0));
      } catch (e) { finish(); }
    });
  }


  /** Posts in a list of responses, normalized; `lang` and `raw` kept for rules. */
  function postsFrom(responses) {
    const out = new Map();
    for (const r of responses) {
      for (const node of collectTweets(r.json).nodes) {
        try {
          const t = normalizeTweet(node);
          t.lang = (node.legacy && node.legacy.lang) || '';
          t.raw = node;
          out.set(t.id, t);
        } catch (e) { /* skip a bad node */ }
      }
    }
    return Array.from(out.values()).sort(byIdDesc);
  }
  function onAnyResponse(r) {
    if (pager.sink) pager.sink(r);
  }

  /** Address of a term that is itself a contract address (or a token link). */
  function termAddress(term) {
    const found = detectAddresses([{ kind: 'text', value: term, source: 'term' }, { kind: 'url', value: term, source: 'term' }]);
    return found.length ? { address: found[0].address, chain: found[0].chain, source: 'term', pumpfun: found[0].pumpfun } : null;
  }

  async function checkTerm(t, st) {
    const first = await visitSearch(t.term, 'Latest', 1);
    if (stopped()) return 'stopped';
    if (first.switchedToTab) return 'retry';
    if (first.rateLimited) return 'ratelimited';
    if (!first.responses.length) { st.state = 'error'; st.error = first.timedOut ? 'X sent no search results in time' : 'No search results'; return 'error'; }
    const ts = stateOf(t);
    const nowMs = Date.now();
    let posts = postsFrom(first.responses);
    // A full first page that does not reach back to the window start (or the
    // previous check) may hide posts: read more pages, up to maxPages.
    const lastPollMs = ts.series.length ? Date.parse(ts.series[ts.series.length - 1].ts) : 0;
    const coverFrom = Math.max(nowMs - (Number(settings.windowMinutes) || 10) * 60000, lastPollMs);
    for (let p = 1; p < (Number(settings.maxPages) || 1); p++) {
      const times = posts.map((x) => Date.parse(x.createdAt)).filter(Number.isFinite);
      if (posts.length < FULL_PAGE || !times.length || Math.min.apply(null, times) <= coverFrom) break;
      run.phase = `reading page ${p + 1} of ${clip(t.term, 20)}`;
      const more = await scrollForMore(['SearchTimeline'], (r) => isSearchFor(r, t.term, 'Latest'), 8000);
      if (stopped()) return 'stopped';
      if (more.rateLimited || !more.responses.length) break;
      const ids = new Set(posts.map((x) => x.id));
      const extra = postsFrom(more.responses).filter((x) => !ids.has(x.id));
      if (!extra.length) break;
      posts = posts.concat(extra).sort(byIdDesc);
    }
    const out = processPoll(ts, posts, nowMs, settings);
    sparkDirty = true;
    const ca = termAddress(t.term);
    for (const a of out.alerts) {
      const sample = posts.slice(0, 3).map((x) => ({ url: x.url, handle: x.authorHandle, text: clip(x.text, 200), createdAt: x.createdAt }));
      const ev = {
        type: a.type,
        account: { id: '', handle: '', name: t.term },
        title: `${t.term}: ${a.title}`,
        text: a.text,
        url: termUrl(t.term),
        data: Object.assign({ term: t.term, note: t.note, windowMinutes: settings.windowMinutes, newPosts: out.point.newPosts, sample }, a.data),
      };
      if (ca) ev.ca = ca;
      hub.emit(ev);
    }
    if (out.alerts.length) updateBadge();
    const min = Math.max(1, Number(settings.minBaselinePoints) || 5);
    st.state = ts.series.length <= min ? `baseline (${ts.series.length}/${min})` : 'ok';
    return 'ok';
  }

  function planCycle() {
    return terms.filter((t) => t.enabled).map((t) => ({ key: t.key, label: `searching ${t.term}`, run: (st) => checkTerm(t, st) }));
  }

  function afterJob() { saveTermState(); }
  function afterCycle() { saveAll(); }

  function startProblem() {
    return terms.some((t) => t.enabled) ? '' : 'Add at least one term to the list and click Save list first.';
  }

  function startMessage() {
    const w = rateWarning();
    if (w) warn(w);
    return `Measuring ${terms.filter((t) => t.enabled).length} terms, one cycle at most every ${cycleSeconds()} s.`;
  }

  // ── Watch loop ──
  // Each cycle runs a list of jobs from planCycle(); a job is
  // { key, label, run: async (st) => 'ok' | 'ratelimited' | 'error' | 'retry' | 'stopped' }.
  // A job may queue follow-up jobs into the same cycle with queueJob().
  // Only one job (so one navigation) runs at a time.

  function cycleSeconds() {
    return Math.max(MIN_CYCLE_FLOOR, Number(settings.minCycleSeconds) || CONFIG.minCycleSeconds);
  }


  function statusOf(key) {
    return status[key] || (status[key] = {});
  }

  async function runJob(job) {
    const st = statusOf(job.statusKey || job.key);
    st.lastChecked = nowIso();
    st.mode = run.nav.mode;
    st.error = '';
    run.phase = clip(job.label, 40);
    let result;
    try {
      result = await job.run(st);
      if (result === 'retry' && run.running && run.nav) {
        run.modeNote = TAB_NOTE;
        result = await job.run(st);
      }
    } catch (e) {
      result = 'error';
      st.state = 'error';
      st.error = e && e.message ? e.message : String(e);
      warn(`${job.label}:`, e);
    }
    if (result === 'ratelimited') st.state = 'rate limited';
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
        if (run.nav.mode === 'tab') run.modeNote = TAB_NOTE;
      }
      let clean = true;
      const jobs = planCycle();
      run.jobs = jobs;
      if (!jobs.length) run.phase = 'nothing to check this cycle';
      for (let i = 0; i < jobs.length; i++) {
        if (!alive()) return;
        const job = jobs[i];
        while (alive() && settings.pauseWhenHidden && document.hidden) { run.phase = 'paused (tab hidden)'; await sleep(2000); }
        const result = await runJob(job);
        afterJob(job, result);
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
        if (i === jobs.length - 1) break;
        run.phase = 'short pause';
        const pause = withJitter(settings.targetDelaySeconds, settings.jitterSeconds);
        run.nextAt = Date.now() + pause;
        await sleep(pause);
      }
      run.jobs = null;
      if (clean) run.backoffLevel = 0;
      afterCycle();
      const wait = Math.max(0, cycleSeconds() * 1000 - (Date.now() - cycleStart)) + withJitter(0, settings.jitterSeconds);
      run.phase = 'waiting for next cycle';
      run.nextAt = Date.now() + wait;
      await sleep(wait);
    }
  }

  async function start() {
    if (run.running) return;
    const problem = startProblem();
    if (problem) { alert(problem); return; }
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
      onResponse: (r) => onAnyResponse(r),
      onModeChange: (mode, reason) => {
        log(`Mode: ${mode}. ${reason}`);
        if (mode === 'tab') {
          run.modeNote = TAB_NOTE;
          if (ui.els.toasts) showToast({ severity: 'notable', account: { handle: '', name: SCRIPT_ID }, title: 'Tab mode', text: `${reason} This tab is now dedicated to watching.`, url: '' });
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
      if (run.nav) { try { run.nav.destroy(); } catch (e2) { warn(e2); } }
      run.nav = null;
      renderStatus();
      return;
    }
    if (run.token !== token) return;
    log(startMessage());
    loop(token).catch((e) => { warn('watch loop stopped', e); stop(); });
  }

  function stop() {
    if (!run.running && !run.nav) return;
    run.running = false;
    run.token++;
    wakeAll();
    if (run.nav) { try { run.nav.destroy(); } catch (e) { warn(e); } }
    run.nav = null;
    run.jobs = null;
    run.phase = 'stopped';
    run.nextAt = 0;
    saveAll();
    renderStatus();
    log('Stopped.');
  }

  function destroy() {
    stop();
    hub.destroy();
    clearInterval(ui.ticker);
    if (ui.cleanupDrag) ui.cleanupDrag();
    if (ui.host) ui.host.remove();
    if (window.XActions && window.XActions[SCRIPT_ID] === api) delete window.XActions[SCRIPT_ID];
    log('Closed. Your lists, history and event log stay saved in this browser.');
  }

  /** Stop waiting when the visit was cut short by stop(). */
  const stopped = () => !run.running || !run.nav;
  // ==========================================================================
  // 13. CONSOLE API
  // ==========================================================================

  function addTerm(line) {
    const p = parseTermLine(line);
    if (!p) { warn('Nothing to add:', line); return false; }
    if (terms.some((t) => termKey(t.term) === termKey(p.term))) { warn(`${p.term} is already on the list.`); return false; }
    terms = mergeTerms(terms, terms.map((t) => ({ term: t.term, note: t.note, enabled: t.enabled })).concat([p]));
    saveTerms();
    refreshTermsArea();
    onTermsChanged();
    renderStatus();
    return true;
  }

  function removeTerm(term) {
    const k = termKey(term);
    const before = terms.length;
    terms = terms.filter((t) => termKey(t.term) !== k);
    saveTerms();
    refreshTermsArea();
    onTermsChanged();
    renderStatus();
    return terms.length < before;
  }

  const api = {
    start,
    stop,
    destroy,
    add: addTerm,
    remove: removeTerm,
    events: () => hub.log.slice(),
    series: (term) => {
      const t = terms.find((x) => termKey(x.term) === termKey(term));
      return t && termState[t.key] ? clone(termState[t.key].series) : [];
    },
    export: (format) => (format === 'series' ? exportSeries() : exportEvents(format === 'csv' ? 'csv' : 'json')),
    terms: () => clone(terms),
    status: () => ({ running: run.running, mode: run.nav ? run.nav.mode : null, cycle: run.cycle, phase: run.phase, cycleSeconds: cycleSeconds(), warning: rateWarning(), terms: terms.map((t) => Object.assign({ term: t.term, points: termState[t.key] ? termState[t.key].series.length : 0 }, status[t.key] || {})) }),
    connectRelay: () => hub.relay.connect(),
    settings: () => clone(settings),
    version: SCRIPT_VERSION,
  };
  window.XActions = window.XActions || {};
  window.XActions.tickerVelocityWatch = api;

  buildPanel();
  log(`Ready. ${terms.length} terms on the list. Click Start in the panel, or run XActions.${SCRIPT_ID}.start().`);
  if (settings.autoStart && !startProblem()) start();
})();
