// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🗑️ Deleted Post Watch
 * ============================================================
 *
 * @name        deletedPostWatch.js
 * @description Keep a copy of every post the accounts you watch publish and get an alert,
 *              with the archived text and media, when one of them deletes a post.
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
 * 4. In the panel, list the accounts to watch (one per line, "handle  # note")
 *    and click Save list, then Start
 * 5. Open "Deleted posts" to see the archived copy of every post that was
 *    deleted: text, media, metrics, when it was posted, last seen and found missing
 * 6. Optional: click "Connect relay" to forward alerts to Discord, Telegram,
 *    ntfy or your own webhook through https://xactions.app/relay
 *
 * The script opens each profile inside a hidden frame of x.com and reads the
 * JSON X's own web app downloads (no extra API calls, nothing is clicked). If
 * the frame cannot load X, it falls back to "tab mode": this tab then moves
 * between the watched profiles itself, so leave it alone and use another tab.
 *
 * Every post seen is archived (full long-post text, photo and video links,
 * likes, reposts, replies, quotes, bookmarks, views, the quoted post). A post
 * counts as missing when a fresh first page of the profile no longer has it
 * while an older archived post is still there. The script then opens the
 * post's own page and only reports it deleted when X says so (a tombstone,
 * "No status found", or the "this post was deleted" page). Several deletions
 * by one account in a short window raise an urgent "deletion spree" alert.
 * Reposts are not archived, and posts older than the first page of the
 * profile cannot be checked.
 *
 * Console: XActions.deletedPostWatch.start(), .stop(), .add('nasa', 'note'),
 *          .remove('nasa'), .deleted(), .archive('nasa'), .events(),
 *          .export('json' | 'csv' | 'html' | 'events-csv'), .status()
 *
 * Chrome slows timers in background tabs. For the fastest checks keep this
 * tab in its own window, or at least do not let the browser discard it.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 *
 * accounts             Starting watch list. Once you click Save in the panel,
 *                      the saved list is used instead.
 * mode                 'auto' (hidden frame, tab mode if that fails), 'frame' or 'tab'.
 * minCycleSeconds      Shortest time from the start of one full cycle to the next.
 * targetDelaySeconds   Pause between two accounts inside a cycle.
 * jitterSeconds        Random 0 to N extra seconds added to every pause.
 * visitTimeoutSeconds  Give up on one page visit after this long.
 * reloadFrameEveryCycles  Reload the hidden frame every N cycles so X sends fresh
 *                      data instead of its cache (0 = never).
 * includeReplies       Read the Replies tab, so replies are archived as well as posts.
 * archivePerAccount    Newest posts kept in the archive per account.
 * confirmDeletes       Open a missing post's own page before reporting it deleted.
 * maxDeleteChecks      At most this many deletion checks per account visit.
 * spreeCount           Deletions by one account that make a deletion spree...
 * spreeWindowMinutes   ...when they happen within this many minutes.
 * maxDeleted           Deleted posts kept in the gallery (oldest dropped first).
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
    accounts: [],                 // Starting list, e.g. ['nasa', 'spacex # launches']
    mode: 'auto',                 // 'auto', 'frame' or 'tab'
    minCycleSeconds: 90,          // Shortest time between the starts of two cycles
    targetDelaySeconds: 4,        // Pause between two accounts
    jitterSeconds: 3,             // Random extra 0 to N seconds per pause
    visitTimeoutSeconds: 20,      // Give up on one page visit after this long
    reloadFrameEveryCycles: 1,    // Reload the hidden frame every N cycles (0 = never)
    includeReplies: true,         // Read the Replies tab too
    archivePerAccount: 200,       // Newest posts archived per account
    confirmDeletes: true,         // Open a missing post before calling it deleted
    maxDeleteChecks: 3,           // Deletion checks per account visit
    spreeCount: 3,                // Deletions that make a spree...
    spreeWindowMinutes: 60,       // ...within this many minutes
    maxDeleted: 1000,             // Deleted posts kept in the gallery
    events: {
      post_deleted: true, deletion_spree: true, handle_changed: true,
      account_unavailable: true, account_restored: true,
    },                            // Per-event on/off
    severity: {
      post_deleted: 'notable', deletion_spree: 'urgent', handle_changed: 'notable',
      account_unavailable: 'urgent', account_restored: 'notable',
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

  const SCRIPT_ID = 'deletedPostWatch';
  const SCRIPT_VERSION = '1.0.0';
  const LOG_PREFIX = '🗑️ [deletedPostWatch]';
  const STORAGE_PREFIX = 'xactions.' + SCRIPT_ID + '.';
  const RELAY_URL = 'https://xactions.app/relay';
  const RELAY_ORIGIN = 'https://xactions.app';
  const RELAY_WINDOW_NAME = 'xactions-relay';
  const MAX_EVENTS = 5000;
  const MAX_SAVED_EVENTS = 1000; // about 1.2 MB of localStorage, shared with x.com itself

  const EVENT_TYPES = Object.keys(CONFIG.events);
  const SEVERITIES = ['info', 'notable', 'urgent'];

  if (window.XActions && window.XActions.deletedPostWatch && typeof window.XActions.deletedPostWatch.destroy === 'function') {
    try { window.XActions.deletedPostWatch.destroy(); } catch (e) { console.warn(LOG_PREFIX, 'old copy did not stop cleanly', e); }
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
  // 2. PERSISTENCE (localStorage, keys xactions.deletedPostWatch.*)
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

  // ==========================================================================
  // 7. ARCHIVE AND DELETION CANDIDATES (pure: no DOM, no storage)
  // ==========================================================================
  // A record per target: { userId, handle, name, status, baselineDone,
  // timelineDone, lastPath, checkedAt, posts: { id: archived }, deletions:
  // [ts], lastSpreeAt }. An archived post is { id, url, kind, text, createdAt,
  // firstSeen, lastSeen, media, metrics, quoted, inReplyTo, urls, editIds,
  // missingSince? }.

  /** Every version id of a post, in either of the two shapes X sends edit_control in. */
  function editIdsOf(raw) {
    const ec = (raw && raw.edit_control) || {};
    const ids = Array.isArray(ec.edit_tweet_ids) ? ec.edit_tweet_ids
      : ec.edit_control_initial && Array.isArray(ec.edit_control_initial.edit_tweet_ids) ? ec.edit_control_initial.edit_tweet_ids : [];
    return ids.map(String);
  }

  /** Photos (full size link) and videos (best mp4 plus the poster image). */
  function mediaOf(raw) {
    const L = (raw && raw.legacy) || {};
    const list = (L.extended_entities && L.extended_entities.media) || (L.entities && L.entities.media) || [];
    return list.map((m) => {
      const out = { type: m.type || 'photo', url: m.media_url_https || '' };
      if (m.type === 'video' || m.type === 'animated_gif') {
        const variants = ((m.video_info && m.video_info.variants) || [])
          .filter((v) => v && v.content_type === 'video/mp4' && v.url)
          .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
        out.poster = out.url;
        if (variants[0]) out.url = variants[0].url;
      }
      if (m.ext_alt_text) out.alt = m.ext_alt_text;
      return out;
    });
  }

  function metricsOf(raw) {
    const L = (raw && raw.legacy) || {};
    const v = raw && raw.views && raw.views.count;
    return {
      likes: countOrNull(L.favorite_count),
      reposts: countOrNull(L.retweet_count),
      replies: countOrNull(L.reply_count),
      quotes: countOrNull(L.quote_count),
      bookmarks: countOrNull(L.bookmark_count),
      views: v !== undefined && v !== null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null,
    };
  }

  /** An archive entry from a raw Tweet node, or null for a repost. */
  function archiveEntry(raw, nowIsoStr) {
    const t = normalizeTweet(raw);
    if (t.kind === 'repost') return null;
    const qNode = tweetNode(raw.quoted_status_result && raw.quoted_status_result.result);
    return {
      id: t.id,
      url: t.url,
      kind: t.kind,
      thread: t.thread,
      text: t.text,
      createdAt: t.createdAt,
      firstSeen: nowIsoStr,
      lastSeen: nowIsoStr,
      media: mediaOf(raw),
      metrics: metricsOf(raw),
      quoted: t.quoted ? Object.assign({}, t.quoted, { media: qNode ? mediaOf(qNode) : [] }) : null,
      inReplyTo: t.inReplyTo,
      urls: t.urls,
      editIds: editIdsOf(raw),
    };
  }

  const sortIdsDesc = (ids) => ids.slice().sort((a, b) => (idGreater(a, b) ? -1 : idGreater(b, a) ? 1 : 0));

  /**
   * @param {object} p
   * @param {object|null} p.prev       previous record, null on the first visit
   * @param {object} p.visit           { user, unavailable, timelineSeen, timelineComplete, pinnedIds, entries (archive entries), path }
   * @param {object} p.settings        archivePerAccount
   * @param {object} p.target          { handle }
   * @param {number} [p.now]           ms, for tests
   * @returns {{ events: object[], record: object, candidates: object[] }}
   */
  function diffArchive({ prev, visit, settings, target, now }) {
    const nowMs = now || Date.now();
    const ts = new Date(nowMs).toISOString();
    const rec = prev ? clone(prev) : { userId: '', handle: target.handle, name: '', status: 'unknown', baselineDone: false, timelineDone: false, lastPath: '', posts: {}, deletions: [], firstSeen: ts };
    rec.checkedAt = ts;
    const events = [];
    const user = visit.user;
    const account = { id: (user && user.id) || rec.userId || '', handle: (user && user.handle) || rec.handle || target.handle, name: (user && user.name) || rec.name || '' };
    const profileUrl = `https://x.com/${account.handle}`;
    const push = (ev) => events.push(Object.assign({ account, text: '', url: profileUrl, data: {} }, ev));

    if (visit.unavailable) {
      if (rec.baselineDone && rec.status !== 'unavailable') {
        push({
          type: 'account_unavailable',
          title: `Account unavailable: ${visit.unavailable.reason}`,
          text: visit.unavailable.message || `@${account.handle} can no longer be loaded. Its archived posts stay here.`,
          data: { reason: visit.unavailable.reason, archived: Object.keys(rec.posts).length },
        });
      }
      rec.status = 'unavailable';
      rec.unavailableReason = visit.unavailable.reason;
      rec.baselineDone = true;
      return { events, record: rec, candidates: [] };
    }
    if (rec.baselineDone && rec.status === 'unavailable' && (user || visit.timelineSeen)) {
      push({ type: 'account_restored', title: 'Account is back', text: `@${account.handle} loads again (was: ${rec.unavailableReason || 'unavailable'}).`, data: { was: rec.unavailableReason || '' } });
    }
    if (user || visit.timelineSeen) { rec.status = 'ok'; rec.unavailableReason = null; }
    if (user) { rec.userId = user.id || rec.userId; rec.handle = user.handle || rec.handle; rec.name = user.name || rec.name; }

    let candidates = [];
    if (visit.timelineSeen) {
      const present = new Set(visit.entries.map((e) => e.id));
      // Deletion candidates: archived before this visit, gone from a complete first
      // page of the same tab, and newer than an older archived post that is still
      // there (so the post was inside the page). Pinned posts do not count as
      // "older present" because they sit at the top whatever their age.
      if (rec.timelineDone && visit.timelineComplete && rec.lastPath === visit.path) {
        const pinned = new Set(visit.pinnedIds || []);
        const editedAway = new Set();
        for (const e of visit.entries) for (const id of e.editIds || []) if (id !== e.id) editedAway.add(id);
        const presentOld = Object.keys(rec.posts).filter((id) => present.has(id) && !pinned.has(id));
        const oldestPresent = presentOld.length ? presentOld.reduce((m, id) => (idGreater(m, id) ? id : m)) : null;
        if (oldestPresent) {
          for (const id of Object.keys(rec.posts)) {
            const p = rec.posts[id];
            if (present.has(id) || editedAway.has(id) || !idGreater(id, oldestPresent)) continue;
            if (!visit.includeReplies && p.kind === 'reply') continue;
            if (!p.missingSince) p.missingSince = ts;
            candidates.push(p);
          }
        }
      }
      for (const e of visit.entries) {
        const old = rec.posts[e.id];
        if (old) {
          e.firstSeen = old.firstSeen;
          if (!e.media.length && old.media && old.media.length) e.media = old.media;
        }
        delete e.missingSince;
        rec.posts[e.id] = e;
      }
      // Posts edited into a newer version are no longer missing candidates.
      for (const e of visit.entries) for (const id of e.editIds || []) if (id !== e.id && rec.posts[id]) rec.posts[id].editedInto = e.id;
      const keepN = Math.max(20, Number(settings.archivePerAccount) || 200);
      const ids = sortIdsDesc(Object.keys(rec.posts));
      for (const id of ids.slice(keepN)) if (!rec.posts[id].missingSince) delete rec.posts[id];
      candidates = sortIdsDesc(candidates.map((p) => p.id)).map((id) => rec.posts[id]).filter(Boolean);
      rec.timelineDone = true;
      rec.lastPath = visit.path;
    }
    if (user || visit.timelineSeen) rec.baselineDone = true;
    return { events, record: rec, candidates };
  }

  /** The tombstone text in a TweetDetail answer, e.g. "This Post was deleted by the Post author." */
  function tombstoneText(json) {
    let found = '';
    const walk = (node, depth) => {
      if (found || !node || typeof node !== 'object' || depth > 40) return;
      if (Array.isArray(node)) { for (const x of node) walk(x, depth + 1); return; }
      if ((node.__typename === 'TweetTombstone' || node.tombstone) && !found) {
        const t = node.tombstone || node;
        const txt = t.text && (t.text.text || (typeof t.text === 'string' ? t.text : ''));
        if (txt) { found = String(txt); return; }
        if (node.__typename === 'TweetTombstone') { found = 'TweetTombstone'; return; }
      }
      for (const k of Object.keys(node)) walk(node[k], depth + 1);
    };
    try { walk(json, 0); } catch (e) { /* malformed: nothing found */ }
    return found;
  }

  /**
   * Read a status page answer. 'exists' | 'deleted' | 'hidden' | 'unknown' plus how we know.
   * 'hidden' = X hides the post for another reason (protected, suspended, withheld).
   */
  function judgeStatusAnswer(json, postId) {
    if (!json) return { verdict: 'unknown', how: '' };
    const nodes = collectTweets(json).nodes;
    if (nodes.some((n) => String(n.rest_id) === postId)) return { verdict: 'exists', how: 'the post loads' };
    const tomb = tombstoneText(json.data || {});
    const dataText = JSON.stringify(json.data || {});
    if (tomb || /TweetUnavailable/.test(dataText)) {
      const reason = tomb || (dataText.match(/"reason":"([^"]+)"/) || [, 'TweetUnavailable'])[1];
      if (/suspend|protect|withheld|age.restrict|limits who can|unable to view|blocked|sensitive/i.test(reason) && !/deleted/i.test(reason)) return { verdict: 'hidden', how: `X hides it: ${clip(reason, 120)}` };
      return { verdict: 'deleted', how: `status page: ${clip(reason, 120)}` };
    }
    const errText = JSON.stringify(json.errors || []);
    if (/No status found|_Missing/i.test(errText)) return { verdict: 'deleted', how: 'status page: X says no post with that id exists' };
    if (nodes.length === 0 && json.data && !json.errors) return { verdict: 'deleted', how: 'status page: X returned no post' };
    return { verdict: 'unknown', how: '' };
  }

  const DELETED_PAGE_RE = /this post was deleted|was deleted by the post author|this page doesn.t exist|this post doesn.t exist|post is unavailable|this tweet was deleted|hmm\.\.\.this page/i;

  /** "This post was deleted" style text on a status page, or ''. */
  function domDeletedText(win) {
    try {
      const col = win.document.querySelector('[data-testid="primaryColumn"]') || win.document.body;
      const m = String((col && col.textContent) || '').match(DELETED_PAGE_RE);
      return m ? m[0] : '';
    } catch (e) {
      return '';
    }
  }

  /** Deletions inside the spree window, oldest dropped. Returns the kept list. */
  function spreeWindow(list, nowMs, minutes) {
    const from = nowMs - Math.max(1, Number(minutes) || 60) * 60000;
    return (list || []).filter((ts) => Date.parse(ts) >= from);
  }

  function addressesOfPost(p) {
    const parts = [{ kind: 'text', value: p.text || '', source: 'post' }];
    for (const u of p.urls || []) parts.push({ kind: 'url', value: u, source: 'post_link' });
    if (p.quoted) {
      parts.push({ kind: 'text', value: p.quoted.text || '', source: 'quoted_post' });
      for (const u of p.quoted.urls || []) parts.push({ kind: 'url', value: u, source: 'post_link' });
    }
    return detectAddresses(parts);
  }

  /** Small version of an X image, only for pbs.twimg.com https URLs; '' otherwise. */
  function mediaThumb(u) {
    try {
      const url = new URL(String(u));
      if (url.protocol !== 'https:' || url.hostname !== 'pbs.twimg.com') return '';
      if (!url.search) url.search = '?name=small';
      return url.href;
    } catch (e) {
      return '';
    }
  }

  const fmtNum = (n) => (isNum(n) ? n.toLocaleString() : '?');
  function metricsLine(m) {
    if (!m) return '';
    return `${fmtNum(m.likes)} likes, ${fmtNum(m.reposts)} reposts, ${fmtNum(m.replies)} replies, ${fmtNum(m.quotes)} quotes, ${fmtNum(m.bookmarks)} bookmarks, ${fmtNum(m.views)} views`;
  }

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

  const DELETED_CSV_COLUMNS = ['post_id', 'handle', 'user_id', 'kind', 'posted_at', 'first_seen', 'last_seen', 'missing_since', 'detected_at', 'confirmed', 'text', 'likes', 'reposts', 'replies', 'quotes', 'bookmarks', 'views', 'media', 'quoted_url', 'quoted_text', 'addresses', 'url'];
  function deletedToCsv(list) {
    const rows = [DELETED_CSV_COLUMNS.map(csvCell).join(',')];
    for (const d of list) {
      const m = d.metrics || {};
      rows.push([d.id, d.handle, d.userId, d.kind, d.createdAt, d.firstSeen, d.lastSeen, d.missingSince, d.detectedAt, d.confirmed, d.text,
        m.likes, m.reposts, m.replies, m.quotes, m.bookmarks, m.views, (d.media || []).map((x) => x.url).join(' '),
        d.quoted ? d.quoted.url : '', d.quoted ? d.quoted.text : '', (d.cas || []).map((x) => x.address).join(' '), d.url].map(csvCell).join(','));
    }
    return rows.join('\r\n');
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  /** A standalone HTML gallery of deleted posts (all values escaped, images only from pbs.twimg.com). */
  function deletedHtml(list) {
    const parts = [];
    parts.push('<!DOCTYPE html><html><head><meta charset="utf-8"><title>Deleted posts report</title><style>',
      'body{font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;max-width:760px;margin:24px auto;padding:0 16px;color:#0f1419}',
      '.card{border:1px solid #e1e8ed;border-radius:12px;padding:12px 14px;margin:14px 0}.meta{color:#536471;font-size:13px}.text{white-space:pre-wrap;word-break:break-word;margin:8px 0;font-size:15px}',
      '.media img{max-width:220px;max-height:160px;border-radius:8px;margin:4px 6px 0 0}.quote{border:1px solid #e1e8ed;border-radius:10px;padding:8px;margin:8px 0;color:#333}.addr{font-family:Menlo,Consolas,monospace}</style></head><body>',
      `<h1>Deleted posts report</h1><p class="meta">Exported ${escapeHtml(nowIso())} by XActions ${escapeHtml(SCRIPT_ID)} ${escapeHtml(SCRIPT_VERSION)}. ${list.length} deleted posts. Times are UTC.</p>`);
    for (const d of list) {
      parts.push('<div class="card">');
      parts.push(`<div><b>@${escapeHtml(d.handle)}</b> <span class="meta">${escapeHtml(d.kind)} ${escapeHtml(d.id)}</span></div>`);
      parts.push(`<div class="text">${escapeHtml(d.text)}</div>`);
      const imgs = (d.media || []).map((m) => { const t = mediaThumb(m.poster || m.url); const link = safeUrl(m.url); return t ? `<a href="${escapeHtml(link || t)}"><img src="${escapeHtml(t)}" alt="${escapeHtml(m.alt || m.type)}"></a>` : (link ? `<a href="${escapeHtml(link)}">${escapeHtml(m.type)}</a>` : ''); }).join('');
      if (imgs) parts.push(`<div class="media">${imgs}</div>`);
      if (d.quoted) parts.push(`<div class="quote">Quoting @${escapeHtml(d.quoted.handle)}: ${escapeHtml(d.quoted.text)}</div>`);
      if (d.cas && d.cas.length) parts.push(`<div>Addresses: ${d.cas.map((x) => `<span class="addr">${escapeHtml(x.address)}</span> (${escapeHtml(x.chain)})`).join(', ')}</div>`);
      parts.push(`<div class="meta">${escapeHtml(metricsLine(d.metrics))}</div>`);
      parts.push(`<div class="meta">Posted ${escapeHtml(d.createdAt || '?')}, last seen ${escapeHtml(d.lastSeen)}, missing since ${escapeHtml(d.missingSince || '?')}, reported ${escapeHtml(d.detectedAt)}. ${escapeHtml(d.confirmed)}</div>`);
      parts.push('</div>');
    }
    parts.push('</body></html>');
    return parts.join('\n');
  }

  // ==========================================================================
  // 10. TARGETS (watch list)
  // ==========================================================================

  /** "handle  # note", "!handle" (paused), "@handle note" or a profile URL. */
  function parseTargetLine(line) {
    let s = String(line || '').trim();
    if (!s || s.startsWith('#') || s.startsWith('//')) return null;
    let enabled = true;
    if (s.startsWith('!')) { enabled = false; s = s.slice(1).trim(); }
    const token = s.split(/\s+/)[0];
    const handle = cleanHandle(token);
    if (!handle) return null;
    const note = s.slice(token.length).trim().replace(/^#\s*/, '');
    return { handle, note, enabled };
  }
  const targetLine = (t) => `${t.enabled ? '' : '!'}${t.handle}${t.note ? '  # ' + t.note : ''}`;

  /** Merge parsed lines into the current list, keeping keys and ids of handles that stay. */
  function mergeTargets(current, parsed) {
    const byHandle = new Map(current.map((t) => [t.handle.toLowerCase(), t]));
    const out = [];
    const seen = new Set();
    for (const p of parsed) {
      const k = p.handle.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      const old = byHandle.get(k);
      out.push(Object.assign({ key: old ? old.key : 't-' + randomId(), userId: old ? old.userId : '' }, p));
    }
    return out;
  }

  // ==========================================================================
  // 11. STATE
  // ==========================================================================

  let settings = loadSettings();
  let targets = loadJson('targets', null);
  if (!Array.isArray(targets)) targets = mergeTargets([], (CONFIG.accounts || []).map(parseTargetLine).filter(Boolean));
  let archive = loadJson('archive', {}) || {};
  let deleted = loadJson('deleted', []) || [];
  if (!Array.isArray(deleted)) deleted = [];
  const status = {}; // key -> { lastChecked, state, error, mode }

  const run = { running: false, token: 0, cycle: 0, nav: null, backoffLevel: 0, nextAt: 0, phase: 'stopped', modeNote: '' };

  const saveTargets = () => saveJson('targets', targets);
  const saveSettings = () => saveJson('settings', settings);
  const saveArchive = () => saveJson('archive', archive, () => {
    // Storage full: keep the 50 newest posts per account (and every pending check).
    for (const r of Object.values(archive)) {
      const ids = sortIdsDesc(Object.keys(r.posts || {}));
      for (const id of ids.slice(50)) if (!r.posts[id].missingSince) delete r.posts[id];
    }
    warn('Storage is full: the archive was cut to the 50 newest posts per account.');
  });
  const saveDeleted = () => {
    const cap = Math.max(50, Number(settings.maxDeleted) || 1000);
    if (deleted.length > cap) deleted.length = cap;
    saveJson('deleted', deleted, () => { deleted = deleted.slice(0, Math.floor(deleted.length / 2)); });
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
    .panel { width: 430px; }
    .card { border: 1px solid #2f3336; border-radius: 10px; padding: 8px 10px; margin: 0 0 8px; background: #16181c; }
    .card .meta { color: #71767b; font-size: 11px; }
    .card .txt { white-space: pre-wrap; word-break: break-word; margin: 4px 0; }
    .card .quote { border: 1px solid #2f3336; border-radius: 8px; padding: 5px 7px; margin: 4px 0; color: #c4c9cc; }
    .media { display: flex; gap: 6px; flex-wrap: wrap; margin: 4px 0; }
    .media img { width: 110px; height: 80px; object-fit: cover; border-radius: 6px; background: #202327; }
    .acts2 { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; margin-top: 4px; }
  `;

  const ui = {
    host: null, root: null, els: {}, feedLimit: 150, galleryFilter: '',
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
    if (!list.length) { ul.appendChild(h('li', { class: 'muted small', text: 'No events yet. The first visit to each account fills the archive.' })); return; }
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
    const enabled = targets.filter((t) => t.enabled).length;
    const parts = [];
    parts.push(run.running ? `Running (${run.nav && run.nav.mode ? run.nav.mode + ' mode' : 'starting'})` : 'Stopped');
    if (run.running) {
      parts.push(`cycle ${run.cycle}`);
      if (run.phase) parts.push(run.phase);
      if (run.nextAt > Date.now()) parts.push(`next in ${Math.ceil((run.nextAt - Date.now()) / 1000)}s`);
    }
    parts.push(`${enabled} of ${targets.length} accounts on`);
    els.status.textContent = parts.join('  |  ');
    els.dot.className = 'dot' + (run.running ? (run.phase && /rate/i.test(run.phase) ? ' warn' : ' on') : '');
    els.startBtn.disabled = run.running;
    els.stopBtn.disabled = !run.running;
    els.modeNote.style.display = run.modeNote ? '' : 'none';
    els.modeNote.textContent = run.modeNote;
    els.targetsSummary.textContent = `Accounts (${targets.length})`;

    const tbody = els.statusBody;
    tbody.textContent = '';
    if (!targets.length) tbody.appendChild(h('tr', {}, h('td', { colspan: '5', class: 'muted', text: 'No accounts yet.' })));
    for (const t of targets) {
      const st = status[t.key] || {};
      const rec = archive[t.key];
      const stateText = !t.enabled ? 'paused' : st.state || (rec ? 'ok' : 'not checked');
      const cls = /error|unavailable|rate/i.test(stateText) ? 'bad' : stateText === 'ok' || stateText === 'baseline' ? 'ok' : 'muted';
      const nDeleted = deleted.filter((d) => d.targetKey === t.key).length;
      tbody.appendChild(h('tr', { title: [t.note, st.error].filter(Boolean).join('\n') },
        h('td', {}, h('a', { href: `https://x.com/${t.handle}`, target: '_blank', rel: 'noopener noreferrer', text: '@' + t.handle }), t.note ? h('div', { class: 'muted small', text: clip(t.note, 40) }) : null),
        h('td', { class: 'muted', text: relTime(st.lastChecked || (rec && rec.checkedAt)) }),
        h('td', { class: cls, text: st.error ? `${stateText}: ${clip(st.error, 50)}` : stateText }),
        h('td', { class: 'muted', text: rec ? String(Object.keys(rec.posts || {}).length) : '' }),
        h('td', { class: nDeleted ? 'bad' : 'muted', text: String(nDeleted) })));
    }
  }

  function mediaNode(list) {
    if (!list || !list.length) return null;
    return h('div', { class: 'media' }, list.map((m) => {
      const src = mediaThumb(m.poster || m.url);
      const href = safeUrl(m.url);
      const inner = src ? h('img', { src, alt: m.alt || m.type, loading: 'lazy', referrerpolicy: 'no-referrer' }) : h('span', { class: 'muted small', text: m.type });
      return href ? h('a', { href, target: '_blank', rel: 'noopener noreferrer', title: m.type }, inner) : inner;
    }));
  }

  function renderGallery() {
    const els = ui.els;
    if (!els.gallery) return;
    const sel = els.galleryFilter;
    sel.textContent = '';
    sel.appendChild(h('option', { value: '', text: `All accounts (${deleted.length})`, selected: !ui.galleryFilter }));
    const handles = Array.from(new Set(deleted.map((d) => d.handle)));
    for (const hd of handles) sel.appendChild(h('option', { value: hd, text: `@${hd} (${deleted.filter((d) => d.handle === hd).length})`, selected: ui.galleryFilter === hd }));
    els.gallerySummary.textContent = `Deleted posts (${deleted.length})`;
    const box = els.gallery;
    box.textContent = '';
    const list = deleted.filter((d) => !ui.galleryFilter || d.handle === ui.galleryFilter).slice(0, 100);
    if (!list.length) { box.appendChild(h('div', { class: 'muted small', text: 'No deleted posts found yet.' })); return; }
    for (const d of list) {
      box.appendChild(h('div', { class: 'card' },
        h('div', { class: 'meta', text: `@${d.handle}  ${d.kind}  posted ${d.createdAt ? new Date(d.createdAt).toLocaleString() : '?'}` }),
        h('div', { class: 'txt', text: d.text || '(no text)' }),
        mediaNode(d.media),
        d.quoted ? h('div', { class: 'quote', text: `Quoting @${d.quoted.handle}: ${clip(d.quoted.text, 280)}` }) : null,
        (d.cas || []).map((ca) => h('div', { class: 'acts2' },
          h('span', { class: 'addr', text: `${ca.address} (${ca.chain})` }),
          h('button', { class: 'copy', text: 'Copy', onclick: (e) => copyText(ca.address, e.currentTarget) }),
          caLinks(ca).map(([label, href]) => h('a', { href, target: '_blank', rel: 'noopener noreferrer', text: label })))),
        h('div', { class: 'meta', text: metricsLine(d.metrics) }),
        h('div', { class: 'meta', text: `Last seen ${new Date(d.lastSeen).toLocaleString()}, missing since ${d.missingSince ? new Date(d.missingSince).toLocaleString() : '?'}, reported ${new Date(d.detectedAt).toLocaleString()}. ${d.confirmed}` }),
        h('div', { class: 'acts2' },
          h('a', { href: safeUrl(d.url), target: '_blank', rel: 'noopener noreferrer', text: 'Open (deleted page)' }),
          h('button', { class: 'copy', text: 'Copy text', onclick: (e) => copyText(d.text || '', e.currentTarget) }))));
    }
  }

  function buildPanel() {
    const old = document.getElementById('xactions-deletedpostwatch-host');
    if (old) old.remove();
    const host = document.createElement('div');
    host.id = 'xactions-deletedpostwatch-host';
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
    els.targetsSummary = h('summary', { text: 'Accounts' });
    els.toasts = h('div', { class: 'toasts' });
    els.gallerySummary = h('summary', { text: 'Deleted posts' });
    els.galleryFilter = h('select', { onchange: (e) => { ui.galleryFilter = e.target.value; renderGallery(); } });
    els.gallery = h('div');

    els.targetsArea = h('textarea', { spellcheck: 'false', placeholder: 'nasa  # space news\nspacex\n!paused_account' });
    els.targetsArea.value = targets.map(targetLine).join('\n');
    const importInput = h('input', { type: 'file', accept: '.json,.txt,.csv', style: 'display:none', onchange: onImportFile });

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

    const panel = h('div', { class: 'panel' + (pos.collapsed ? ' collapsed' : '') },
      h('div', { class: 'head' },
        els.dot,
        h('span', { class: 'title', text: '🗑️ Deleted Post Watch' }),
        els.badge,
        h('button', { class: 'icon', title: 'Collapse', text: '▁', onclick: () => { panel.classList.toggle('collapsed'); savePos(); } }),
        h('button', { class: 'icon', title: 'Stop and close', text: '✕', onclick: () => destroy() })),
      h('div', { class: 'body' },
        h('div', { class: 'row' }, els.startBtn, els.stopBtn, els.relayBtn),
        els.status,
        els.modeNote,
        h('details', {},
          els.targetsSummary,
          h('div', { class: 'small muted', text: 'One per line: handle, then an optional note after #. Start a line with ! to pause it.' }),
          els.targetsArea,
          h('div', { class: 'row' },
            h('button', { class: 'b', text: 'Save list', onclick: onSaveTargets }),
            h('button', { class: 'b ghost', text: 'Export list', onclick: exportWatchList }),
            h('button', { class: 'b ghost', text: 'Import list', onclick: () => importInput.click() }),
            importInput)),
        h('details', { open: true },
          h('summary', { text: 'Status' }),
          h('table', {}, h('thead', {}, h('tr', {}, h('th', { text: 'Account' }), h('th', { text: 'Checked' }), h('th', { text: 'State' }), h('th', { text: 'Archived' }), h('th', { text: 'Deleted' }))), els.statusBody)),
        h('details', { open: true },
          els.gallerySummary,
          h('div', { class: 'row' }, els.galleryFilter),
          h('div', { class: 'row' },
            h('button', { class: 'b ghost', text: 'Archive JSON', onclick: () => exportArchive('json') }),
            h('button', { class: 'b ghost', text: 'Deleted CSV', onclick: () => exportArchive('csv') }),
            h('button', { class: 'b ghost', text: 'HTML report', onclick: () => exportArchive('html') })),
          els.gallery),
        h('details', {},
          h('summary', { text: 'Alerts and settings' }),
          h('div', { class: 'row' }, chk('sound', 'Sound'), chk('desktop', 'Desktop'), chk('toast', 'Toast'), chk('pauseWhenHidden', 'Pause when hidden')),
          h('div', { class: 'row' }, chk('includeReplies', 'Archive replies'), chk('confirmDeletes', 'Confirm on the post page')),
          h('div', { class: 'row' }, 'Cycle every', num('minCycleSeconds', 30, 3600), 's, pause', num('targetDelaySeconds', 1, 120), 's + up to', num('jitterSeconds', 0, 60), 's'),
          h('div', { class: 'row' }, 'Archive', num('archivePerAccount', 20, 2000), 'posts per account, up to', num('maxDeleteChecks', 0, 20), 'checks per visit'),
          h('div', { class: 'row' }, 'Spree:', num('spreeCount', 2, 100), 'deletions within', num('spreeWindowMinutes', 1, 1440), 'min'),
          h('div', { class: 'row' }, 'Mode (next start):', modeSel),
          h('div', { class: 'row' }, chk('enabled', 'Quiet hours', 'quietHours'),
            h('input', { type: 'text', style: 'width:60px', value: settings.quietHours.start, onchange: (e) => { settings.quietHours.start = e.target.value.trim(); saveSettings(); } }), 'to',
            h('input', { type: 'text', style: 'width:60px', value: settings.quietHours.end, onchange: (e) => { settings.quietHours.end = e.target.value.trim(); saveSettings(); } }),
            chk('allowUrgent', 'urgent still alerts', 'quietHours')),
          h('div', { class: 'small muted', text: 'Events (on/off and severity):' }),
          eventGrid),
        h('details', { open: true },
          h('summary', {}, 'Events ', els.feedCount),
          h('div', { class: 'row' },
            h('button', { class: 'b ghost', text: 'Export JSON', onclick: () => exportEvents('json') }),
            h('button', { class: 'b ghost', text: 'Export CSV', onclick: () => exportEvents('csv') }),
            h('button', { class: 'b ghost', text: 'Mark read', onclick: () => { hub.markRead(); updateBadge(); } }),
            h('button', { class: 'b ghost', text: 'Clear', onclick: () => { if (confirm('Clear the event log? The archive and deleted posts stay.')) hub.clear(); } })),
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
    renderStatus();
    renderGallery();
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

  function refreshTargetsArea() {
    if (ui.els.targetsArea) ui.els.targetsArea.value = targets.map(targetLine).join('\n');
  }

  function onSaveTargets() {
    const parsed = ui.els.targetsArea.value.split('\n').map(parseTargetLine).filter(Boolean);
    targets = mergeTargets(targets, parsed);
    saveTargets();
    refreshTargetsArea();
    pruneArchive();
    renderStatus();
    log(`Saved ${targets.length} accounts.`);
  }

  /** The archive of a removed account is dropped; its deleted posts stay in the gallery. */
  function pruneArchive() {
    const keys = new Set(targets.map((t) => t.key));
    for (const k of Object.keys(archive)) if (!keys.has(k)) delete archive[k];
    saveArchive();
  }

  function exportWatchList() {
    const data = { script: SCRIPT_ID, v: 1, exportedAt: nowIso(), targets: targets.map((t) => ({ handle: t.handle, note: t.note, enabled: t.enabled, userId: t.userId || '' })) };
    downloadFile(JSON.stringify(data, null, 2), 'json', 'application/json');
  }

  function onImportFile(e) {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result || '');
      let parsed;
      try {
        const data = JSON.parse(text);
        const list = Array.isArray(data) ? data : (data && Array.isArray(data.targets) ? data.targets : []);
        parsed = list.map((x) => (typeof x === 'string' ? parseTargetLine(x) : x && cleanHandle(x.handle) ? { handle: cleanHandle(x.handle), note: String(x.note || ''), enabled: x.enabled !== false } : null)).filter(Boolean);
      } catch (err) {
        parsed = text.split(/\r?\n/).map((l) => parseTargetLine(l.replace(/^"|"$/g, '').split(',')[0])).filter(Boolean);
      }
      if (!parsed.length) { alert('No handles found in that file.'); return; }
      const existing = new Set(targets.map((t) => t.handle.toLowerCase()));
      const added = parsed.filter((p) => !existing.has(p.handle.toLowerCase()));
      targets = mergeTargets(targets, targets.map((t) => ({ handle: t.handle, note: t.note, enabled: t.enabled })).concat(added));
      saveTargets();
      refreshTargetsArea();
      renderStatus();
      log(`Imported ${added.length} new accounts (${parsed.length - added.length} already listed).`);
    };
    reader.readAsText(file);
  }

  function exportEvents(format) {
    const events = hub.log.slice();
    if (format === 'csv') {
      const csv = eventsToCsv(events);
      downloadFile(csv, 'csv', 'text/csv;charset=utf-8');
      return csv;
    }
    const json = JSON.stringify({ script: SCRIPT_ID, version: SCRIPT_VERSION, exportedAt: nowIso(), events }, null, 2);
    downloadFile(json, 'json', 'application/json');
    return json;
  }

  function exportArchive(format) {
    if (format === 'csv') { const csv = deletedToCsv(deleted); downloadFile(csv, 'csv', 'text/csv;charset=utf-8'); return csv; }
    if (format === 'html') { const html = deletedHtml(deleted); downloadFile(html, 'html', 'text/html;charset=utf-8'); return html; }
    const accounts = targets.filter((t) => archive[t.key]).map((t) => {
      const r = archive[t.key];
      return { handle: r.handle, userId: r.userId, name: r.name, checkedAt: r.checkedAt, posts: sortIdsDesc(Object.keys(r.posts)).map((id) => r.posts[id]) };
    });
    const json = JSON.stringify({ script: SCRIPT_ID, version: SCRIPT_VERSION, exportedAt: nowIso(), deleted, accounts }, null, 2);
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

  /** Visit /i/user/<id>; X answers with UserByRestId. Returns { user } | { unavailable } | {}. */
  async function lookupById(userId) {
    const res = await run.nav.visit(`/i/user/${userId}`, {
      ops: ['UserByRestId'],
      isDone: (list) => list.some((r) => String(r.vars.userId) === String(userId)),
      timeoutMs: settings.visitTimeoutSeconds * 1000,
    });
    const r = res.responses.find((x) => String(x.vars.userId) === String(userId) && x.json && !x.rateLimited);
    if (!r) return { rateLimited: res.rateLimited };
    const u = parseUser(userResultOf(r.json));
    if (u && u.available) return { user: u };
    if (u && !u.available) return { unavailable: { reason: u.reason, message: u.message } };
    if (!r.json.errors || r.json.errors.length === 0 || r.json.errors.some((e) => e && (e.code === 50 || /not found/i.test(String(e.message || ''))))) {
      return { unavailable: { reason: 'Deactivated or not found', message: 'X returned no account for the saved user id.' } };
    }
    return {};
  }

  /** Own post nodes (raw) from a visit's timeline answers, newest first. */
  function ownNodes(responses, userId, handle) {
    const own = new Map();
    for (const r of responses) {
      if (!TIMELINE_OPS.includes(r.op) || !r.json || r.rateLimited) continue;
      if (userId && r.vars.userId && String(r.vars.userId) !== userId) continue;
      for (const node of collectTweets(r.json).nodes) {
        const author = parseUser(node.core && node.core.user_results) || {};
        const mine = userId ? author.id === userId : sameHandle(author.handle, handle);
        if (mine) own.set(String(node.rest_id), node);
      }
    }
    return sortIdsDesc(Array.from(own.keys())).map((id) => own.get(id));
  }

  /** Open a missing post's own page. { verdict: 'deleted'|'exists'|'hidden'|'unknown'|'ratelimited', how }. */
  async function confirmDeleted(handle, postId) {
    const res = await run.nav.visit(`/${handle}/status/${postId}`, {
      ops: ['TweetDetail', 'TweetResultByRestId'],
      isDone: (list) => list.some((r) => String(r.vars.focalTweetId || r.vars.tweetId) === postId),
      timeoutMs: settings.visitTimeoutSeconds * 1000,
    });
    if (res.rateLimited) return { verdict: 'ratelimited', how: '' };
    const r = res.responses.find((x) => String(x.vars.focalTweetId || x.vars.tweetId) === postId && x.json);
    const fromJson = judgeStatusAnswer(r && r.json, postId);
    if (fromJson.verdict !== 'unknown') return fromJson;
    // No clear answer in the JSON: give the page a few seconds to show its message.
    for (let i = 0; i < 6 && run.running && run.nav; i++) {
      const txt = domDeletedText(run.nav.win);
      if (txt) return { verdict: 'deleted', how: `status page shows "${txt}"` };
      await sleep(500);
    }
    return { verdict: 'unknown', how: '' };
  }

  function emitAll(events) {
    for (const ev of events) hub.emit(ev);
    updateBadge();
    if (events.some((e) => e.type === 'post_deleted')) renderGallery();
  }

  /** Move a confirmed post into the gallery and return its events (deletion, maybe spree). */
  function recordDeletion(t, rec, p, how, nowMs) {
    const ts = new Date(nowMs).toISOString();
    const cas = addressesOfPost(p).map((a) => ({ address: a.address, chain: a.chain, pumpfun: a.pumpfun, source: a.source }));
    const entry = Object.assign({}, p, { handle: rec.handle || t.handle, userId: rec.userId, targetKey: t.key, detectedAt: ts, confirmed: how, cas });
    delete rec.posts[p.id];
    deleted = deleted.filter((d) => d.id !== p.id);
    deleted.unshift(entry);
    const account = { id: rec.userId, handle: rec.handle || t.handle, name: rec.name || '' };
    const events = [{
      type: 'post_deleted',
      account,
      title: `Deleted a ${p.kind === 'reply' ? 'reply' : 'post'}${p.media && p.media.length ? ` with ${p.media.length} media` : ''}`,
      text: p.text || '(no text recorded)',
      url: p.url,
      data: { postId: p.id, kind: p.kind, postedAt: p.createdAt, lastSeen: p.lastSeen, missingSince: p.missingSince, confirmed: how, metrics: p.metrics, media: p.media, quoted: p.quoted, fullText: p.text },
      ca: cas[0],
    }];
    rec.deletions = spreeWindow((rec.deletions || []).concat([ts]), nowMs, Math.max(settings.spreeWindowMinutes, 1440));
    const recent = spreeWindow(rec.deletions, nowMs, settings.spreeWindowMinutes);
    const quietSince = rec.lastSpreeAt ? nowMs - Date.parse(rec.lastSpreeAt) >= settings.spreeWindowMinutes * 60000 : true;
    if (recent.length >= Math.max(2, settings.spreeCount) && quietSince) {
      rec.lastSpreeAt = ts;
      events.push({
        type: 'deletion_spree',
        account,
        title: `Deletion spree: ${recent.length} deletions in ${settings.spreeWindowMinutes} min`,
        text: `@${account.handle} deleted ${recent.length} posts within ${settings.spreeWindowMinutes} minutes. Open the Deleted posts gallery for the archived copies.`,
        url: `https://x.com/${account.handle}`,
        data: { count: recent.length, windowMinutes: settings.spreeWindowMinutes, postIds: deleted.filter((d) => d.targetKey === t.key).slice(0, recent.length).map((d) => d.id) },
      });
    }
    return events;
  }

  /** One visit to one target. Returns 'ok' | 'ratelimited' | 'error' | 'retry' | 'stopped'. */
  async function checkTarget(t) {
    const st = status[t.key] || (status[t.key] = {});
    st.lastChecked = nowIso();
    st.mode = run.nav.mode;
    run.phase = `checking @${t.handle}`;
    const prev = archive[t.key] || null;
    const path = `/${t.handle}${settings.includeReplies ? '/with_replies' : ''}`;

    const res = await run.nav.visit(path, {
      ops: USER_OPS.concat(TIMELINE_OPS),
      isDone: (list) => profileVisitDone(list, t),
      settleMs: 6000,
      timeoutMs: settings.visitTimeoutSeconds * 1000,
    });
    if (!run.running || !run.nav) return 'stopped';
    if (res.switchedToTab) { run.modeNote = 'Tab mode: this tab now moves between the watched profiles. Leave it open and use another tab for X.'; return 'retry'; }
    if (res.rateLimited) { st.state = 'rate limited'; st.error = ''; return 'ratelimited'; }

    const visit = analyseProfileVisit(res.responses, t, prev);
    if (!visit.userSeen && !visit.timelineSeen) {
      const dom = domProfileState(run.nav.win);
      if (dom) visit.unavailable = dom;
      else { st.state = 'error'; st.error = res.timedOut ? 'X sent no profile data in time' : 'No profile data'; return 'error'; }
    }

    // A handle that stopped working: follow the saved user id to the new handle.
    const knownId = (prev && prev.userId) || t.userId;
    if (knownId && visit.unavailable && visit.unavailable.reason !== 'Suspended') {
      const found = await lookupById(knownId);
      if (!run.running || !run.nav) return 'stopped';
      if (found.rateLimited) { st.state = 'rate limited'; return 'ratelimited'; }
      if (found.user && !sameHandle(found.user.handle, t.handle)) {
        const oldHandle = t.handle;
        t.handle = found.user.handle;
        t.userId = found.user.id;
        if (!/was @/.test(t.note || '')) t.note = `${t.note ? t.note + ', ' : ''}was @${oldHandle}`;
        saveTargets();
        refreshTargetsArea();
        if (prev) { prev.handle = found.user.handle; saveArchive(); }
        emitAll([{
          type: 'handle_changed',
          account: { id: found.user.id, handle: found.user.handle, name: found.user.name || '' },
          title: `Handle changed: @${oldHandle} is now @${found.user.handle}`,
          text: 'Same account, new handle. Watching the new handle from the next cycle.',
          url: `https://x.com/${found.user.handle}`,
          data: { from: oldHandle, to: found.user.handle, userId: found.user.id },
        }]);
        st.state = 'ok';
        st.error = '';
        return 'ok';
      }
      if (found.unavailable) visit.unavailable = found.unavailable;
      // Same account, same handle by id: the handle lookup was a glitch, not a disappearance.
      else if (found.user) { visit.unavailable = null; visit.user = visit.user || found.user; }
    }

    const userId = (visit.user && visit.user.id) || knownId || '';
    const ts = nowIso();
    visit.entries = visit.timelineSeen ? ownNodes(res.responses, userId, t.handle).map((n) => { try { return archiveEntry(n, ts); } catch (e) { return null; } }).filter(Boolean) : [];
    visit.path = path.replace(`/${t.handle}`, '');
    visit.includeReplies = settings.includeReplies;
    const out = diffArchive({ prev, visit, settings, target: t, now: Date.now() });
    const rec = out.record;
    const events = out.events.slice();

    let rateLimited = false;
    for (const p of out.candidates.slice(0, Math.max(0, settings.maxDeleteChecks))) {
      let verdict = { verdict: 'deleted', how: 'Not confirmed: the post was missing from the profile (confirmation is off).' };
      if (settings.confirmDeletes) {
        verdict = await confirmDeleted(rec.handle || t.handle, p.id);
        if (!run.running || !run.nav) return 'stopped';
        if (verdict.verdict === 'ratelimited') { rateLimited = true; break; }
        if (verdict.verdict === 'unknown') { p.checks = (p.checks || 0) + 1; if (p.checks >= 5) delete p.missingSince; continue; }
      }
      if (verdict.verdict === 'deleted') events.push(...recordDeletion(t, rec, p, verdict.how, Date.now()));
      else { delete p.missingSince; delete p.checks; if (verdict.verdict === 'hidden') p.hiddenNote = verdict.how; }
    }

    archive[t.key] = rec;
    if (rec.userId && !t.userId) { t.userId = rec.userId; saveTargets(); }
    saveArchive();
    if (events.some((e) => e.type === 'post_deleted')) saveDeleted();
    emitAll(events);

    st.state = visit.unavailable ? `unavailable (${visit.unavailable.reason})` : prev && prev.baselineDone ? 'ok' : 'baseline';
    st.error = '';
    return rateLimited ? 'ratelimited' : 'ok';
  }

  function cycleSeconds() {
    return Math.max(30, Number(settings.minCycleSeconds) || 90);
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
        if (run.nav.mode === 'tab') run.modeNote = 'Tab mode: this tab now moves between the watched profiles. Leave it open and use another tab for X.';
      }
      let clean = true;
      const list = targets.filter((t) => t.enabled);
      if (!list.length) run.phase = 'no accounts switched on';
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
          warn(`@${t.handle}:`, e);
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
        run.phase = 'waiting between accounts';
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
    if (!targets.some((t) => t.enabled)) { alert('Add at least one account to the list and click Save list first.'); return; }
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
          run.modeNote = 'Tab mode: this tab now moves between the watched profiles. Leave it open and use another tab for X.';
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
    log(`Watching ${targets.filter((t) => t.enabled).length} accounts, one cycle at most every ${cycleSeconds()} s.`);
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
    saveArchive();
    renderStatus();
    log('Stopped.');
  }

  function destroy() {
    stop();
    hub.destroy();
    clearInterval(ui.ticker);
    if (ui.cleanupDrag) ui.cleanupDrag();
    if (ui.host) ui.host.remove();
    if (window.XActions && window.XActions.deletedPostWatch === api) delete window.XActions.deletedPostWatch;
    log('Closed. Your list, archive, deleted posts and event log stay saved in this browser.');
  }

  function add(handle, note) {
    const h2 = cleanHandle(handle);
    if (!h2) { warn('Not a valid handle:', handle); return false; }
    if (targets.some((t) => sameHandle(t.handle, h2))) { warn(`@${h2} is already on the list.`); return false; }
    targets = mergeTargets(targets, targets.map((t) => ({ handle: t.handle, note: t.note, enabled: t.enabled })).concat([{ handle: h2, note: String(note || ''), enabled: true }]));
    saveTargets();
    refreshTargetsArea();
    renderStatus();
    return true;
  }

  function remove(handle) {
    const h2 = cleanHandle(handle);
    const before = targets.length;
    targets = targets.filter((t) => !sameHandle(t.handle, h2));
    saveTargets();
    pruneArchive();
    refreshTargetsArea();
    renderStatus();
    return targets.length < before;
  }

  function archiveOf(handle) {
    const h2 = cleanHandle(handle);
    const t = targets.find((x) => sameHandle(x.handle, h2));
    const rec = t && archive[t.key];
    return rec ? sortIdsDesc(Object.keys(rec.posts)).map((id) => clone(rec.posts[id])) : null;
  }

  const api = {
    start,
    stop,
    destroy,
    add,
    remove,
    deleted: () => clone(deleted),
    archive: archiveOf,
    events: () => hub.log.slice(),
    export: (format) => (format === 'events-csv' ? exportEvents('csv') : format === 'events-json' ? exportEvents('json') : exportArchive(format === 'csv' || format === 'html' ? format : 'json')),
    targets: () => clone(targets),
    status: () => ({ running: run.running, mode: run.nav ? run.nav.mode : null, cycle: run.cycle, phase: run.phase, targets: targets.map((t) => Object.assign({ handle: t.handle }, status[t.key] || {})) }),
    connectRelay: () => hub.relay.connect(),
    detectAddresses: (text) => detectAddresses([{ kind: 'text', value: String(text || ''), source: 'console' }]),
    settings: () => clone(settings),
    version: SCRIPT_VERSION,
  };
  window.XActions = window.XActions || {};
  window.XActions.deletedPostWatch = api;

  buildPanel();
  log(`Ready. ${targets.length} accounts on the list. Click Start in the panel, or run XActions.deletedPostWatch.start().`);
  if (settings.autoStart && targets.some((t) => t.enabled)) start();
})();
