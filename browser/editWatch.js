// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * ✏️ Edit Watch
 * ============================================================
 *
 * @name        editWatch.js
 * @description Capture every version of the posts the accounts you watch edit, with
 *              word-level diffs, and an urgent alert when an edit swaps a contract address or link.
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
 * 5. Open "Edited posts" to see every version of each edited post, with the
 *    words removed and added between two versions
 * 6. Optional: click "Connect relay" to forward alerts to Discord, Telegram,
 *    ntfy or your own webhook through https://xactions.app/relay
 *
 * The script opens each profile inside a hidden frame of x.com and reads the
 * JSON X's own web app downloads (no extra API calls, nothing is clicked). If
 * the frame cannot load X, it falls back to "tab mode": this tab then moves
 * between the watched profiles itself, so leave it alone and use another tab.
 *
 * X gives every version of an edited post its own id and lists all of them
 * on the newest version (edit_control). The script keeps the text of each
 * recent post it sees, so when an edit shows up the earlier text is usually
 * already known. When it is not, the script opens the post's edit history
 * page (/status/<id>/history) and reads the versions from there. An edit
 * that adds, removes or swaps a contract address or a link is urgent.
 * X only allows edits within an hour of posting, so keep the cycle short.
 *
 * Console: XActions.editWatch.start(), .stop(), .add('nasa', 'note'),
 *          .remove('nasa'), .edits(), .events(), .wordDiff(a, b),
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
 * includeReplies       Read the Replies tab, so edited replies are caught too.
 * fetchHistory         Open a post's edit history page when an earlier version is unknown.
 * maxHistoryVisits     At most this many history pages per account visit.
 * recentPerAccount     Recent posts whose text is kept per account, to diff a later edit.
 * maxEditedPosts       Edited posts kept (the ones edited longest ago dropped first).
 * alertOnFirstVisit    Also alert on edits made in the last hour that the first visit finds.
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
    fetchHistory: true,           // Open the edit history page when an earlier version is unknown
    maxHistoryVisits: 3,          // History pages per account visit
    recentPerAccount: 150,        // Recent posts whose text is kept per account
    maxEditedPosts: 1000,         // Edited posts kept
    alertOnFirstVisit: false,     // Alert on edits from the last hour found by the first visit
    events: { post_edited: true, edit_ca_changed: true, edit_link_changed: true }, // Per-event on/off
    severity: { post_edited: 'notable', edit_ca_changed: 'urgent', edit_link_changed: 'urgent' }, // info, notable or urgent
    quietHours: { enabled: false, start: '23:00', end: '07:00', allowUrgent: true }, // Local time
    sound: true,                  // Beep on alerts (tone depends on severity)
    desktop: true,                // Desktop notification (permission asked on Start)
    toast: true,                  // On-page toast
    pauseWhenHidden: false,       // Pause while this tab is hidden
    baseBackoffSeconds: 60,       // First wait after a rate limit, doubles each time
    maxBackoffMinutes: 30,        // Longest wait after a rate limit
    autoStart: false,             // Start as soon as the script is pasted
  };

  const SCRIPT_ID = 'editWatch';
  const SCRIPT_VERSION = '1.0.0';
  const LOG_PREFIX = '✏️ [editWatch]';
  const STORAGE_PREFIX = 'xactions.' + SCRIPT_ID + '.';
  const RELAY_URL = 'https://xactions.app/relay';
  const RELAY_ORIGIN = 'https://xactions.app';
  const RELAY_WINDOW_NAME = 'xactions-relay';
  const MAX_EVENTS = 5000;
  const MAX_SAVED_EVENTS = 1000; // about 1.2 MB of localStorage, shared with x.com itself

  const EVENT_TYPES = Object.keys(CONFIG.events);
  const SEVERITIES = ['info', 'notable', 'urgent'];

  if (window.XActions && window.XActions.editWatch && typeof window.XActions.editWatch.destroy === 'function') {
    try { window.XActions.editWatch.destroy(); } catch (e) { console.warn(LOG_PREFIX, 'old copy did not stop cleanly', e); }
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
  // 2. PERSISTENCE (localStorage, keys xactions.editWatch.*)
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

  // ==========================================================================
  // 7. VERSIONS AND WORD DIFF (pure: no DOM, no storage)
  // ==========================================================================
  // An edit chain per edited post, keyed by the first version's id:
  // { initialId, handle, userId, targetKey, ids: [all version ids, oldest
  // first], versions: { id: version }, alertedUpTo, baseline, firstSeen,
  // lastEditAt, historyTried }. A version is { id, text, urls, cas,
  // createdAt (the time that version was posted), seenAt, source }.

  /** Every version id of a post, in either of the two shapes X sends edit_control in. */
  function editIdsOf(raw) {
    const ec = (raw && raw.edit_control) || {};
    const ids = Array.isArray(ec.edit_tweet_ids) ? ec.edit_tweet_ids
      : ec.edit_control_initial && Array.isArray(ec.edit_control_initial.edit_tweet_ids) ? ec.edit_control_initial.edit_tweet_ids : [];
    return ids.map(String);
  }

  /** A version record from a raw Tweet node. */
  function versionOf(raw, ts, source) {
    const t = normalizeTweet(raw);
    return {
      id: t.id,
      text: t.text,
      urls: t.urls,
      cas: detectAddresses(tweetAddressParts(t)).map((a) => ({ address: a.address, chain: a.chain, pumpfun: a.pumpfun, source: a.source })),
      createdAt: t.createdAt,
      seenAt: ts,
      source,
      kind: t.kind,
    };
  }

  /** Split into words and runs of whitespace, so joining the parts gives the text back. */
  function tokenize(s) {
    return String(s == null ? '' : s).match(/\s+|[^\s]+/g) || [];
  }

  /**
   * Word-level diff. Returns [{ op: 'eq'|'del'|'ins', text }], adjacent parts
   * of the same op merged. Very long inputs fall back to one del + one ins.
   */
  function wordDiff(a, b) {
    const A = tokenize(a);
    const B = tokenize(b);
    let p = 0;
    while (p < A.length && p < B.length && A[p] === B[p]) p++;
    let s = 0;
    while (s < A.length - p && s < B.length - p && A[A.length - 1 - s] === B[B.length - 1 - s]) s++;
    const a2 = A.slice(p, A.length - s);
    const b2 = B.slice(p, B.length - s);
    const ops = [];
    const push = (op, text) => {
      if (!text) return;
      const last = ops[ops.length - 1];
      if (last && last.op === op) last.text += text;
      else ops.push({ op, text });
    };
    push('eq', A.slice(0, p).join(''));
    if (a2.length * b2.length > 250000) {
      push('del', a2.join(''));
      push('ins', b2.join(''));
    } else {
      const n = a2.length;
      const m = b2.length;
      const dp = new Uint16Array((n + 1) * (m + 1));
      const at = (i, j) => i * (m + 1) + j;
      for (let i = n - 1; i >= 0; i--) {
        for (let j = m - 1; j >= 0; j--) {
          dp[at(i, j)] = a2[i] === b2[j] ? dp[at(i + 1, j + 1)] + 1 : Math.max(dp[at(i + 1, j)], dp[at(i, j + 1)]);
        }
      }
      let i = 0;
      let j = 0;
      while (i < n && j < m) {
        if (a2[i] === b2[j]) { push('eq', a2[i]); i++; j++; } else if (dp[at(i + 1, j)] >= dp[at(i, j + 1)]) { push('del', a2[i]); i++; } else { push('ins', b2[j]); j++; }
      }
      while (i < n) push('del', a2[i++]);
      while (j < m) push('ins', b2[j++]);
    }
    push('eq', A.slice(A.length - s).join(''));
    // A space between two changed words joins them into one removed and one
    // added phrase, so "a b" to "c d" reads as one change, not four.
    const out = [];
    let i = 0;
    while (i < ops.length) {
      if (ops[i].op === 'eq') { out.push(ops[i]); i++; continue; }
      let del = '';
      let ins = '';
      while (i < ops.length) {
        const o = ops[i];
        if (o.op === 'del') del += o.text;
        else if (o.op === 'ins') ins += o.text;
        else if (!o.text.trim() && i + 1 < ops.length && ops[i + 1].op !== 'eq') { del += o.text; ins += o.text; } else break;
        i++;
      }
      if (del) out.push({ op: 'del', text: del });
      if (ins) out.push({ op: 'ins', text: ins });
    }
    return out;
  }

  /** "removed: x y | added: z" summary of a word diff, for alert text. */
  function diffSummary(ops) {
    const del = ops.filter((o) => o.op === 'del' && o.text.trim()).map((o) => o.text.trim()).join(' ');
    const ins = ops.filter((o) => o.op === 'ins' && o.text.trim()).map((o) => o.text.trim()).join(' ');
    return [del ? `removed: ${clip(del, 120)}` : '', ins ? `added: ${clip(ins, 120)}` : ''].filter(Boolean).join('  |  ') || 'whitespace only';
  }

  /** Links compared without case in the host, a trailing slash or tracking parameters. */
  function normLink(u) {
    try {
      const url = new URL(String(u));
      for (const k of Array.from(url.searchParams.keys())) if (/^(utm_|ref$|s$|t$)/i.test(k)) url.searchParams.delete(k);
      return url.hostname.toLowerCase().replace(/^www\./, '') + url.pathname.replace(/\/+$/, '') + url.search;
    } catch (e) {
      return String(u || '');
    }
  }

  /** Add (or refresh) a version in a chain. Returns true when it was new. */
  function addVersion(chain, v) {
    if (!v || !v.id) return false;
    if (!chain.ids.includes(v.id)) return false;
    const old = chain.versions[v.id];
    if (old && old.text && old.source !== 'page') return false;
    chain.versions[v.id] = Object.assign({}, v, old ? { seenAt: old.seenAt } : {});
    return !old;
  }

  /** Merge a newer id list into a chain (X lists every version, oldest first). */
  function mergeIds(chain, ids) {
    for (const id of ids) if (!chain.ids.includes(id)) chain.ids.push(id);
    chain.ids.sort((a, b) => (idGreater(a, b) ? 1 : idGreater(b, a) ? -1 : 0));
  }

  /** Index pairs [i-1, i] of edits not alerted yet. */
  function pendingEdits(chain) {
    const out = [];
    for (let i = Math.max(1, (chain.alertedUpTo || 0) + 1); i < chain.ids.length; i++) if (chain.versions[chain.ids[i]]) out.push(i);
    return out;
  }

  /** Version index i misses the version before it. */
  const needsHistory = (chain) => pendingEdits(chain).some((i) => !(chain.versions[chain.ids[i - 1]] && chain.versions[chain.ids[i - 1]].text !== undefined));

  /**
   * Events for edit number `index` (1 = first edit) of a chain.
   * @returns {object[]} post_edited, plus edit_ca_changed / edit_link_changed when they apply
   */
  function editEvents(chain, index, account) {
    const prev = chain.versions[chain.ids[index - 1]];
    const cur = chain.versions[chain.ids[index]];
    const url = `https://x.com/${account.handle}/status/${cur.id}`;
    const total = chain.ids.length - 1;
    const title = `Edited a post${total > 1 ? ` (edit ${index} of ${total})` : ''}`;
    const base = { initialId: chain.initialId, versionId: cur.id, previousId: chain.ids[index - 1], versionNumber: index + 1, editedAt: cur.createdAt };
    const events = [];
    if (!prev) {
      events.push({ type: 'post_edited', account, title, text: `The earlier version was not captured. Now: ${clip(cur.text, 220)}`, url, data: Object.assign(base, { to: cur.text, previousMissing: true }) });
      return events;
    }
    const ops = wordDiff(prev.text, cur.text);
    const changed = ops.some((o) => o.op !== 'eq');
    events.push({ type: 'post_edited', account, title, text: changed ? diffSummary(ops) : 'Text unchanged (media, poll or other change).', url, data: Object.assign({}, base, { from: prev.text, to: cur.text, diff: ops }) });

    const a = new Map((prev.cas || []).map((x) => [caKey(x.address), x]));
    const b = new Map((cur.cas || []).map((x) => [caKey(x.address), x]));
    const added = Array.from(b.keys()).filter((k) => !a.has(k)).map((k) => b.get(k));
    const removed = Array.from(a.keys()).filter((k) => !b.has(k)).map((k) => a.get(k));
    if (added.length || removed.length) {
      const first = added[0];
      events.push({
        type: 'edit_ca_changed',
        account,
        title: added.length && removed.length ? 'Edit swapped a contract address' : added.length ? 'Edit added a contract address' : 'Edit removed a contract address',
        text: [added.length ? `added: ${added.map((x) => x.address).join(', ')}` : '', removed.length ? `removed: ${removed.map((x) => x.address).join(', ')}` : ''].filter(Boolean).join('  |  '),
        url,
        data: Object.assign({}, base, { added, removed }),
        ca: first ? { address: first.address, chain: first.chain, source: 'edit', pumpfun: first.pumpfun } : undefined,
      });
    }
    const la = new Map((prev.urls || []).map((u) => [normLink(u), u]));
    const lb = new Map((cur.urls || []).map((u) => [normLink(u), u]));
    const addedLinks = Array.from(lb.keys()).filter((k) => !la.has(k)).map((k) => lb.get(k));
    const removedLinks = Array.from(la.keys()).filter((k) => !lb.has(k)).map((k) => la.get(k));
    if (addedLinks.length || removedLinks.length) {
      events.push({
        type: 'edit_link_changed',
        account,
        title: addedLinks.length && removedLinks.length ? 'Edit swapped a link' : addedLinks.length ? 'Edit added a link' : 'Edit removed a link',
        text: [addedLinks.length ? `added: ${addedLinks.join(' ')}` : '', removedLinks.length ? `removed: ${removedLinks.join(' ')}` : ''].filter(Boolean).join('  |  '),
        url,
        data: Object.assign({}, base, { added: addedLinks, removed: removedLinks }),
      });
    }
    return events;
  }

  /**
   * Fold one profile visit into the chains. Pure apart from mutating the
   * given objects. Returns the chains it touched.
   * @param {object} p
   * @param {object} p.chains      all chains (mutated)
   * @param {object} p.recent      { id: version } recent posts of this account (mutated)
   * @param {Array}  p.items       [{ version, ids }] own posts of this visit
   * @param {object} p.acct        { baselineDone, baselineAt, handle, userId }
   * @param {object} p.target      { key, handle }
   * @param {object} p.settings    alertOnFirstVisit
   * @param {number} [p.now]       ms, for tests
   */
  function foldVisit({ chains, recent, items, acct, target, settings, now }) {
    const nowMs = now || Date.now();
    const ts = new Date(nowMs).toISOString();
    const touched = [];
    for (const { version, ids } of items) {
      recent[version.id] = version;
      if (ids.length < 2) continue;
      const initial = ids[0];
      let chain = chains[initial];
      const isNew = !chain;
      if (!chain) chain = chains[initial] = { initialId: initial, handle: acct.handle || target.handle, userId: acct.userId || '', targetKey: target.key, ids: [], versions: {}, alertedUpTo: 0, baseline: false, firstSeen: ts, lastEditAt: null, historyTried: '' };
      mergeIds(chain, ids);
      chain.handle = acct.handle || chain.handle;
      addVersion(chain, version);
      for (const id of chain.ids) if (recent[id]) addVersion(chain, recent[id]);
      const latest = chain.versions[chain.ids[chain.ids.length - 1]];
      chain.lastEditAt = (latest && latest.createdAt) || chain.lastEditAt || ts;
      if (isNew) {
        // Already edited when we first saw it: the first visit, or an old post that
        // only now scrolled into view, is a baseline unless the user asked otherwise.
        const editedAt = latest && latest.createdAt ? Date.parse(latest.createdAt) : nowMs;
        const old = !acct.baselineDone || (acct.baselineAt && editedAt < Date.parse(acct.baselineAt) - 60000); // a minute of slack: X times are whole seconds
        const recentEnough = nowMs - editedAt < 3600000;
        if (old && !(settings.alertOnFirstVisit && recentEnough)) { chain.alertedUpTo = chain.ids.length - 1; chain.baseline = true; }
      }
      if (!touched.includes(chain)) touched.push(chain);
    }
    return touched;
  }

  /** Keep the newest `n` recent posts (by id). */
  function trimRecent(recent, n) {
    const ids = Object.keys(recent).sort((a, b) => (idGreater(a, b) ? -1 : 1));
    for (const id of ids.slice(Math.max(10, n))) delete recent[id];
  }

  /** Version texts on an edit history page, when no JSON brought them. [{ id, text, createdAt }] */
  function domVersions(win) {
    const out = [];
    try {
      for (const art of win.document.querySelectorAll('article')) {
        const a = Array.from(art.querySelectorAll('a[href*="/status/"]')).find((x) => x.querySelector('time'));
        const m = a && String(a.getAttribute('href') || '').match(/\/status\/(\d+)/);
        if (!m) continue;
        const tx = art.querySelector('[data-testid="tweetText"]');
        const time = a.querySelector('time');
        out.push({ id: m[1], text: tx ? tx.textContent : '', createdAt: time ? toIso(time.getAttribute('datetime')) : null });
      }
    } catch (e) { /* no document */ }
    return out;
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

  const VERSION_CSV_COLUMNS = ['initial_id', 'handle', 'version_number', 'version_id', 'posted_at', 'seen_at', 'source', 'text', 'links', 'addresses', 'url'];
  function chainsToCsv(list) {
    const rows = [VERSION_CSV_COLUMNS.map(csvCell).join(',')];
    for (const c of list) {
      c.ids.forEach((id, i) => {
        const v = c.versions[id] || {};
        rows.push([c.initialId, c.handle, i + 1, id, v.createdAt, v.seenAt, v.source || 'not captured', v.text, (v.urls || []).join(' '), (v.cas || []).map((x) => x.address).join(' '), `https://x.com/${c.handle}/status/${id}`].map(csvCell).join(','));
      });
    }
    return rows.join('\r\n');
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function diffHtml(a, b) {
    return wordDiff(a, b).map((o) => (o.op === 'eq' ? escapeHtml(o.text) : `<${o.op}>${escapeHtml(o.text)}</${o.op}>`)).join('');
  }

  /** A standalone HTML report of every edited post (all values escaped). */
  function chainsHtml(list) {
    const parts = [];
    parts.push('<!DOCTYPE html><html><head><meta charset="utf-8"><title>Edited posts report</title><style>',
      'body{font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;max-width:800px;margin:24px auto;padding:0 16px;color:#0f1419}',
      '.card{border:1px solid #e1e8ed;border-radius:12px;padding:12px 14px;margin:14px 0}.meta{color:#536471;font-size:13px}.v{white-space:pre-wrap;word-break:break-word;margin:6px 0 12px}',
      'del{background:#ffe0e3;color:#a3141e}ins{background:#d9f7e7;color:#0b6b3a;text-decoration:none}.addr{font-family:Menlo,Consolas,monospace}</style></head><body>',
      `<h1>Edited posts report</h1><p class="meta">Exported ${escapeHtml(nowIso())} by XActions ${escapeHtml(SCRIPT_ID)} ${escapeHtml(SCRIPT_VERSION)}. ${list.length} edited posts. Times are UTC.</p>`);
    for (const c of list) {
      parts.push(`<div class="card"><div><b>@${escapeHtml(c.handle)}</b> <span class="meta">${c.ids.length} versions, first id ${escapeHtml(c.initialId)}</span></div>`);
      c.ids.forEach((id, i) => {
        const v = c.versions[id];
        const prev = i > 0 ? c.versions[c.ids[i - 1]] : null;
        parts.push(`<div class="meta">Version ${i + 1}, ${escapeHtml((v && v.createdAt) || '?')} (${escapeHtml(id)})</div>`);
        if (!v) parts.push('<div class="v meta">Not captured.</div>');
        else if (prev) parts.push(`<div class="v">${diffHtml(prev.text, v.text)}</div>`);
        else parts.push(`<div class="v">${escapeHtml(v.text)}</div>`);
        if (v && v.cas && v.cas.length) parts.push(`<div class="meta">Addresses: ${v.cas.map((x) => `<span class="addr">${escapeHtml(x.address)}</span>`).join(', ')}</div>`);
      });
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
  let chains = loadJson('chains', {}) || {};
  let recentByKey = loadJson('recent', {}) || {};
  let accounts = loadJson('accounts', {}) || {};
  const status = {}; // key -> { lastChecked, state, error, mode }

  const run = { running: false, token: 0, cycle: 0, nav: null, backoffLevel: 0, nextAt: 0, phase: 'stopped', modeNote: '' };

  const saveTargets = () => saveJson('targets', targets);
  const saveSettings = () => saveJson('settings', settings);
  function saveState() {
    const cap = Math.max(50, Number(settings.maxEditedPosts) || 1000);
    const keys = Object.keys(chains);
    if (keys.length > cap) {
      keys.sort((a, b) => String(chains[b].lastEditAt || '').localeCompare(String(chains[a].lastEditAt || '')));
      for (const k of keys.slice(cap)) delete chains[k];
    }
    saveJson('chains', chains, () => {
      const ks = Object.keys(chains).sort((a, b) => String(chains[b].lastEditAt || '').localeCompare(String(chains[a].lastEditAt || '')));
      for (const k of ks.slice(Math.floor(ks.length / 2))) delete chains[k];
    });
    saveJson('recent', recentByKey, () => { for (const r of Object.values(recentByKey)) trimRecent(r, 30); });
    saveJson('accounts', accounts);
  }

  function sortedChains() {
    return Object.values(chains).sort((a, b) => String(b.lastEditAt || '').localeCompare(String(a.lastEditAt || '')));
  }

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
    .del { background: #3d0f14; color: #ff8a93; text-decoration: line-through; border-radius: 3px; }
    .ins { background: #0d2e1f; color: #6ee7a8; border-radius: 3px; }
    .diff { white-space: pre-wrap; word-break: break-word; margin: 2px 0 6px; }
    .card { border: 1px solid #2f3336; border-radius: 10px; padding: 8px 10px; margin: 0 0 8px; background: #16181c; }
    .card .meta { color: #71767b; font-size: 11px; }
    .acts2 { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; margin-top: 4px; }
  `;

  const ui = {
    host: null, root: null, els: {}, feedLimit: 150,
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
    if (!list.length) { ul.appendChild(h('li', { class: 'muted small', text: 'No edits yet. The first visit to each account records what it has already edited.' })); return; }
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
    if (!targets.length) tbody.appendChild(h('tr', {}, h('td', { colspan: '4', class: 'muted', text: 'No accounts yet.' })));
    for (const t of targets) {
      const st = status[t.key] || {};
      const acct = accounts[t.key];
      const stateText = !t.enabled ? 'paused' : st.state || (acct ? 'ok' : 'not checked');
      const cls = /error|unavailable|rate/i.test(stateText) ? 'bad' : stateText === 'ok' || stateText === 'baseline' ? 'ok' : 'muted';
      const nEdited = Object.values(chains).filter((c) => c.targetKey === t.key).length;
      tbody.appendChild(h('tr', { title: [t.note, st.error].filter(Boolean).join('\n') },
        h('td', {}, h('a', { href: `https://x.com/${t.handle}`, target: '_blank', rel: 'noopener noreferrer', text: '@' + t.handle }), t.note ? h('div', { class: 'muted small', text: clip(t.note, 40) }) : null),
        h('td', { class: 'muted', text: relTime(st.lastChecked || (acct && acct.checkedAt)) }),
        h('td', { class: cls, text: st.error ? `${stateText}: ${clip(st.error, 50)}` : stateText }),
        h('td', { class: 'muted', text: String(nEdited) })));
    }
  }

  function diffNode(a, b) {
    const box = h('div', { class: 'diff' });
    for (const o of wordDiff(a, b)) box.appendChild(o.op === 'eq' ? document.createTextNode(o.text) : h('span', { class: o.op, text: o.text }));
    return box;
  }

  function addressRow(ca) {
    return h('div', { class: 'acts2' },
      h('span', { class: 'addr', text: `${ca.address} (${ca.chain})` }),
      h('button', { class: 'copy', text: 'Copy', onclick: (e) => copyText(ca.address, e.currentTarget) }),
      caLinks(ca).map(([label, href]) => h('a', { href, target: '_blank', rel: 'noopener noreferrer', text: label })));
  }

  function renderEdits() {
    const els = ui.els;
    if (!els.edits) return;
    const list = sortedChains();
    els.editsSummary.textContent = `Edited posts (${list.length})`;
    const box = els.edits;
    box.textContent = '';
    if (!list.length) { box.appendChild(h('div', { class: 'muted small', text: 'No edited posts seen yet.' })); return; }
    for (const c of list.slice(0, 60)) {
      const latestId = c.ids[c.ids.length - 1];
      const card = h('div', { class: 'card' },
        h('div', { class: 'meta', text: `@${c.handle}  ${c.ids.length} versions  last edit ${c.lastEditAt ? new Date(c.lastEditAt).toLocaleString() : '?'}${c.baseline ? '  (edited before watching)' : ''}` }));
      c.ids.forEach((id, i) => {
        const v = c.versions[id];
        const prev = i > 0 ? c.versions[c.ids[i - 1]] : null;
        card.appendChild(h('div', { class: 'meta', text: `Version ${i + 1}${v && v.createdAt ? ', ' + new Date(v.createdAt).toLocaleString() : ''}${v && v.source === 'history' ? ' (from the history page)' : v && v.source === 'page' ? ' (read from the page)' : ''}` }));
        if (!v) card.appendChild(h('div', { class: 'muted small', text: 'Not captured.' }));
        else if (prev) card.appendChild(diffNode(prev.text, v.text));
        else card.appendChild(h('div', { class: 'diff', text: v.text }));
        if (v && prev) {
          const before = new Set((prev.cas || []).map((x) => caKey(x.address)));
          for (const ca of (v.cas || []).filter((x) => !before.has(caKey(x.address)))) card.appendChild(addressRow(ca));
        } else if (v && !prev && i === 0) for (const ca of v.cas || []) card.appendChild(addressRow(ca));
      });
      card.appendChild(h('div', { class: 'acts2' },
        h('a', { href: `https://x.com/${c.handle}/status/${latestId}`, target: '_blank', rel: 'noopener noreferrer', text: 'Open latest' }),
        h('a', { href: `https://x.com/${c.handle}/status/${latestId}/history`, target: '_blank', rel: 'noopener noreferrer', text: 'Edit history on X' })));
      box.appendChild(card);
    }
  }

  function buildPanel() {
    const old = document.getElementById('xactions-editwatch-host');
    if (old) old.remove();
    const host = document.createElement('div');
    host.id = 'xactions-editwatch-host';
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
    els.editsSummary = h('summary', { text: 'Edited posts' });
    els.edits = h('div');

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
        h('span', { class: 'title', text: '✏️ Edit Watch' }),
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
          h('table', {}, h('thead', {}, h('tr', {}, h('th', { text: 'Account' }), h('th', { text: 'Checked' }), h('th', { text: 'State' }), h('th', { text: 'Edited' }))), els.statusBody)),
        h('details', { open: true },
          els.editsSummary,
          h('div', { class: 'row' },
            h('button', { class: 'b ghost', text: 'Versions JSON', onclick: () => exportEdits('json') }),
            h('button', { class: 'b ghost', text: 'Versions CSV', onclick: () => exportEdits('csv') }),
            h('button', { class: 'b ghost', text: 'HTML report', onclick: () => exportEdits('html') })),
          els.edits),
        h('details', {},
          h('summary', { text: 'Alerts and settings' }),
          h('div', { class: 'row' }, chk('sound', 'Sound'), chk('desktop', 'Desktop'), chk('toast', 'Toast'), chk('pauseWhenHidden', 'Pause when hidden')),
          h('div', { class: 'row' }, chk('includeReplies', 'Watch replies'), chk('fetchHistory', 'Open history page when needed'), chk('alertOnFirstVisit', 'Alert on first visit')),
          h('div', { class: 'row' }, 'Cycle every', num('minCycleSeconds', 30, 3600), 's, pause', num('targetDelaySeconds', 1, 120), 's + up to', num('jitterSeconds', 0, 60), 's'),
          h('div', { class: 'row' }, 'Up to', num('maxHistoryVisits', 0, 20), 'history pages per visit, keep', num('recentPerAccount', 10, 1000), 'recent posts'),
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
            h('button', { class: 'b ghost', text: 'Clear', onclick: () => { if (confirm('Clear the event log? The stored versions stay.')) hub.clear(); } })),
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
    renderEdits();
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
    pruneState();
    renderStatus();
    log(`Saved ${targets.length} accounts.`);
  }

  /** Recent texts of removed accounts are dropped; their edited posts stay. */
  function pruneState() {
    const keys = new Set(targets.map((t) => t.key));
    for (const k of Object.keys(recentByKey)) if (!keys.has(k)) delete recentByKey[k];
    for (const k of Object.keys(accounts)) if (!keys.has(k)) delete accounts[k];
    saveState();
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

  function exportEdits(format) {
    const list = sortedChains();
    if (format === 'csv') { const csv = chainsToCsv(list); downloadFile(csv, 'csv', 'text/csv;charset=utf-8'); return csv; }
    if (format === 'html') { const html = chainsHtml(list); downloadFile(html, 'html', 'text/html;charset=utf-8'); return html; }
    const json = JSON.stringify({ script: SCRIPT_ID, version: SCRIPT_VERSION, exportedAt: nowIso(), edited: list }, null, 2);
    downloadFile(json, 'json', 'application/json');
    return json;
  }

  // ==========================================================================
  // 13. WATCH LOOP
  // ==========================================================================

  const hub = createAlertHub({ script: SCRIPT_ID, getSettings: () => settings, ui });
  const HISTORY_OPS = ['TweetEditHistory', 'TweetDetail', 'TweetResultByRestId', 'TweetResultsByRestIds'];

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

  /** Own post nodes (raw) from a visit's timeline answers. */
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
    return Array.from(own.values());
  }

  /** Open a post's edit history page and add every version found. Returns 'ok' | 'ratelimited'. */
  async function fetchHistory(chain) {
    const latestId = chain.ids[chain.ids.length - 1];
    chain.historyTried = latestId;
    const missing = () => chain.ids.filter((id) => !chain.versions[id]);
    const res = await run.nav.visit(`/${chain.handle}/status/${latestId}/history`, {
      ops: HISTORY_OPS,
      isDone: (list) => {
        const ids = new Set();
        for (const r of list) if (r.json) for (const n of collectTweets(r.json).nodes) ids.add(String(n.rest_id));
        return missing().every((id) => ids.has(id));
      },
      settleMs: 4000,
      timeoutMs: settings.visitTimeoutSeconds * 1000,
    });
    if (res.rateLimited) return 'ratelimited';
    const ts = nowIso();
    for (const r of res.responses) {
      if (!r.json) continue;
      for (const n of collectTweets(r.json).nodes) {
        if (!chain.ids.includes(String(n.rest_id))) continue;
        try { addVersion(chain, versionOf(n, ts, 'history')); } catch (e) { /* one bad node never stops the rest */ }
      }
    }
    if (missing().length && run.running && run.nav) {
      await sleep(1500);
      for (const d of domVersions(run.nav.win)) {
        if (!chain.ids.includes(d.id) || chain.versions[d.id]) continue;
        const parts = [{ kind: 'text', value: d.text, source: 'post' }];
        chain.versions[d.id] = { id: d.id, text: d.text, urls: [], cas: detectAddresses(parts).map((a) => ({ address: a.address, chain: a.chain, pumpfun: a.pumpfun, source: a.source })), createdAt: d.createdAt, seenAt: ts, source: 'page' };
      }
    }
    return 'ok';
  }

  function emitAll(events) {
    for (const ev of events) {
      if (ev.ca === undefined) delete ev.ca;
      hub.emit(ev);
    }
    updateBadge();
    renderEdits();
  }

  /** One visit to one target. Returns 'ok' | 'ratelimited' | 'error' | 'retry' | 'stopped'. */
  async function checkTarget(t) {
    const st = status[t.key] || (status[t.key] = {});
    st.lastChecked = nowIso();
    st.mode = run.nav.mode;
    run.phase = `checking @${t.handle}`;
    const acct = accounts[t.key] || { userId: t.userId || '', handle: t.handle, baselineDone: false, baselineAt: null };

    const res = await run.nav.visit(`/${t.handle}${settings.includeReplies ? '/with_replies' : ''}`, {
      ops: USER_OPS.concat(TIMELINE_OPS),
      isDone: (list) => profileVisitDone(list, t),
      settleMs: 6000,
      timeoutMs: settings.visitTimeoutSeconds * 1000,
    });
    if (!run.running || !run.nav) return 'stopped';
    if (res.switchedToTab) { run.modeNote = 'Tab mode: this tab now moves between the watched profiles. Leave it open and use another tab for X.'; return 'retry'; }
    if (res.rateLimited) { st.state = 'rate limited'; st.error = ''; return 'ratelimited'; }

    const visit = analyseProfileVisit(res.responses, t, { userId: acct.userId });
    if (visit.unavailable) { st.state = `unavailable (${visit.unavailable.reason})`; st.error = ''; return 'ok'; }
    if (!visit.timelineSeen) { st.state = 'error'; st.error = res.timedOut ? 'X sent no posts in time' : 'No posts in the answer'; return 'error'; }
    if (visit.user) { acct.userId = visit.user.id; acct.handle = visit.user.handle || acct.handle; acct.name = visit.user.name || acct.name; }
    const ts = nowIso();
    const items = [];
    for (const n of ownNodes(res.responses, acct.userId, t.handle)) {
      try {
        const version = versionOf(n, ts, 'timeline');
        if (version.kind === 'repost') continue;
        const ids = editIdsOf(n);
        items.push({ version, ids: ids.length ? ids : [version.id] });
      } catch (e) { /* one bad node never stops the rest */ }
    }
    const recent = recentByKey[t.key] || (recentByKey[t.key] = {});
    const touched = foldVisit({ chains, recent, items, acct, target: t, settings, now: Date.now() });
    trimRecent(recent, settings.recentPerAccount);

    let rateLimited = false;
    let historyVisits = 0;
    for (const chain of touched) {
      if (!settings.fetchHistory || historyVisits >= settings.maxHistoryVisits) break;
      if (!needsHistory(chain) || chain.historyTried === chain.ids[chain.ids.length - 1]) continue;
      historyVisits++;
      run.phase = `reading edit history of a post by @${t.handle}`;
      const r = await fetchHistory(chain);
      if (!run.running || !run.nav) return 'stopped';
      if (r === 'ratelimited') { rateLimited = true; break; }
    }

    const events = [];
    const account = { id: acct.userId || '', handle: acct.handle || t.handle, name: acct.name || '' };
    for (const chain of touched) {
      // Wait one more visit for a history page that was rate limited.
      if (rateLimited && needsHistory(chain) && chain.historyTried !== chain.ids[chain.ids.length - 1]) continue;
      for (const i of pendingEdits(chain)) events.push(...editEvents(chain, i, account));
      chain.alertedUpTo = Math.max(chain.alertedUpTo || 0, chain.ids.length - 1);
    }

    if (!acct.baselineDone) { acct.baselineDone = true; acct.baselineAt = ts; }
    acct.checkedAt = ts;
    accounts[t.key] = acct;
    if (acct.userId && !t.userId) { t.userId = acct.userId; saveTargets(); }
    saveState();
    emitAll(events);

    st.state = acct.baselineAt === ts ? 'baseline' : 'ok';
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
    log(`Watching ${targets.filter((t) => t.enabled).length} accounts for edits, one cycle at most every ${cycleSeconds()} s.`);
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
    saveState();
    renderStatus();
    log('Stopped.');
  }

  function destroy() {
    stop();
    hub.destroy();
    clearInterval(ui.ticker);
    if (ui.cleanupDrag) ui.cleanupDrag();
    if (ui.host) ui.host.remove();
    if (window.XActions && window.XActions.editWatch === api) delete window.XActions.editWatch;
    log('Closed. Your list, stored versions and event log stay saved in this browser.');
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
    pruneState();
    refreshTargetsArea();
    renderStatus();
    return targets.length < before;
  }

  const api = {
    start,
    stop,
    destroy,
    add,
    remove,
    edits: () => clone(sortedChains()),
    events: () => hub.log.slice(),
    export: (format) => (format === 'events-csv' ? exportEvents('csv') : format === 'events-json' ? exportEvents('json') : exportEdits(format === 'csv' || format === 'html' ? format : 'json')),
    targets: () => clone(targets),
    status: () => ({ running: run.running, mode: run.nav ? run.nav.mode : null, cycle: run.cycle, phase: run.phase, targets: targets.map((t) => Object.assign({ handle: t.handle }, status[t.key] || {})) }),
    connectRelay: () => hub.relay.connect(),
    wordDiff,
    detectAddresses: (text) => detectAddresses([{ kind: 'text', value: String(text || ''), source: 'console' }]),
    settings: () => clone(settings),
    version: SCRIPT_VERSION,
  };
  window.XActions = window.XActions || {};
  window.XActions.editWatch = api;

  buildPanel();
  log(`Ready. ${targets.length} accounts on the list. Click Start in the panel, or run XActions.editWatch.start().`);
  if (settings.autoStart && targets.some((t) => t.enabled)) start();
})();
