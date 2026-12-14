// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 📝 Community Notes Watch
 * ============================================================
 *
 * @name        communityNotesWatch.js
 * @description Alert when a Community Note appears on, changes on or disappears from posts by the
 *              accounts you watch or posts you paste, with the note text and a history.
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
 * 4. In the panel, list what to watch, one per line, and click Save list,
 *    then Start:
 *      someproject                          (an account: its recent posts)
 *      https://x.com/someone/status/12345   (one post)
 *    An optional note can follow " # ". Start a line with ! to pause it.
 * 5. Optional: click "Connect relay" to forward alerts to Discord, Telegram,
 *    ntfy or your own webhook through https://xactions.app/relay
 *
 * The script opens each account's profile and each pasted post inside a
 * hidden frame of x.com and reads the JSON X's own web app downloads (no
 * extra API calls, nothing is clicked). Notes often arrive hours after a post,
 * when it is no longer on the first page of the profile, so a few tracked
 * posts per cycle are also opened on their own page. If the frame cannot load
 * X it falls back to "tab mode" (this tab then moves between pages itself).
 *
 * Notes already on a post the first time it is seen are recorded, not
 * alerted (the status table and "Posts with notes" show them). A note that
 * seems gone is confirmed on the post's own page before it is reported.
 *
 * Console: XActions.communityNotesWatch.start(), .stop(), .add('handle or post URL'),
 *          .remove('handle or post URL'), .notes(), .events(),
 *          .export('json' | 'csv' | 'notes'), .status()
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 *
 * targets              Starting list (handles and post URLs). Once you click Save in the
 *                      panel, the saved list is used instead.
 * trackPostsDays       Keep re-checking an account's posts for this many days after posting.
 * maxTrackedPerAccount Tracked posts per account (newest kept).
 * maxDetailChecks      Tracked posts opened on their own page per account per cycle.
 * includeReplies       Track the accounts' replies too (visits the Replies tab).
 * alertOnFirstVisit    Also alert on notes that are already there on the first visit.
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
    targets: [],                  // e.g. ['someproject', 'https://x.com/someone/status/123 # claim']
    trackPostsDays: 7,            // Re-check an account's posts this many days after posting
    maxTrackedPerAccount: 40,     // Tracked posts per account
    maxDetailChecks: 2,           // Posts opened on their own page per account per cycle
    includeReplies: false,        // Also track replies (Replies tab)
    alertOnFirstVisit: false,     // Alert on notes already there on the first visit
    minCycleSeconds: 300,         // Shortest time between the starts of two cycles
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
    events: { note_added: true, note_changed: true, note_removed: true }, // Per-event on/off
    severity: { note_added: 'urgent', note_changed: 'notable', note_removed: 'info' }, // info, notable or urgent
  };

  const SCRIPT_ID = 'communityNotesWatch';
  const LOG_EMOJI = '📝';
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
  const MIN_CYCLE_FLOOR = 60;
  const MAX_POSTS = 2000;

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
  // 2. PERSISTENCE (localStorage, keys xactions.communityNotesWatch.*)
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
  // 6. NOTES: parsing and diffing (pure: no DOM, no storage)
  // ==========================================================================
  // X attaches a shown Community Note to a post result as `birdwatch_pivot`
  // ({ title, shorttitle, subtitle: { text }, note: { rest_id }, destinationUrl })
  // and sets `has_birdwatch_notes`. Both are read; the shape varies, so every
  // field is optional.

  const textOf = (x) => (typeof x === 'string' ? x : x && typeof x.text === 'string' ? x.text : '');

  /** A note from one post result (or its visibility wrapper), or null. shown: false = flag only. */
  function noteOf(node) {
    if (!node || typeof node !== 'object') return null;
    const inner = node.__typename === 'TweetWithVisibilityResults' ? node.tweet : null;
    const bp = node.birdwatch_pivot || (inner && inner.birdwatch_pivot);
    if (bp && typeof bp === 'object') {
      const fromUrl = String(bp.destinationUrl || '').match(/birdwatch\/n\/(\d+)/);
      const noteId = String((bp.note && (bp.note.rest_id || bp.note.id)) || (fromUrl && fromUrl[1]) || '');
      const text = textOf(bp.subtitle) || textOf(bp.note && bp.note.summary) || textOf(bp.shorttitle) || '';
      const dest = safeUrl(String(bp.destinationUrl || '').replace(/^https?:\/\/twitter\.com\//i, 'https://x.com/'));
      return { noteId, title: textOf(bp.title) || 'Readers added context', text, url: dest || (noteId ? `https://x.com/i/birdwatch/n/${noteId}` : ''), shown: true };
    }
    if (node.has_birdwatch_notes || (inner && inner.has_birdwatch_notes)) return { noteId: '', title: '', text: '', url: '', shown: false };
    return null;
  }

  /** postId -> note for every post result in a payload that carries a note or the note flag. */
  function collectNotes(payload) {
    const out = new Map();
    const walk = (node, depth) => {
      if (!node || typeof node !== 'object' || depth > 80) return;
      if (Array.isArray(node)) { for (const item of node) walk(item, depth + 1); return; }
      const id = node.rest_id || (node.__typename === 'TweetWithVisibilityResults' && node.tweet && node.tweet.rest_id);
      if (id && (node.legacy || node.tweet)) {
        const n = noteOf(node);
        if (n && !(out.has(String(id)) && out.get(String(id)).shown && !n.shown)) out.set(String(id), n);
      }
      for (const key of Object.keys(node)) walk(node[key], depth + 1);
    };
    try { walk(payload, 0); } catch (e) { /* a malformed payload yields what was found */ }
    return out;
  }

  /**
   * Compare a post's stored note with what X shows now.
   * @param {object|null} prev   stored { noteId, text, title, url } or null (no note)
   * @param {object|null} note   from noteOf (shown notes only count; flag-only is "unsure")
   * @param {object} ctx         { baseline: bool, confirmed: bool (seen on the post's own page) }
   * @returns {{ type: string|null, next: object|null, verify: boolean }}
   *   verify = open the post's own page before deciding (flag only, or a note that seems gone)
   */
  function diffNote(prev, note, ctx) {
    const shown = note && note.shown ? note : null;
    if (!prev && !shown) return { type: null, next: null, verify: !!(note && !note.shown && !ctx.confirmed) };
    if (!prev && shown) return { type: ctx.baseline ? null : 'note_added', next: shown, verify: false };
    if (prev && !shown) {
      if (!ctx.confirmed) return { type: null, next: prev, verify: true };
      return { type: 'note_removed', next: null, verify: false };
    }
    const changed = (prev.noteId && shown.noteId && prev.noteId !== shown.noteId) || (shown.text && prev.text !== shown.text);
    return { type: changed && !ctx.baseline ? 'note_changed' : null, next: shown, verify: false };
  }

  /** "handle", "@handle  # note", a post URL or a bare post id. */
  function parseTargetLine(line) {
    let s = String(line || '').trim();
    if (!s || s.startsWith('#') || s.startsWith('//')) return null;
    let enabled = true;
    if (s.startsWith('!')) { enabled = false; s = s.slice(1).trim(); }
    let note = '';
    const m = s.match(/\s+#\s*(.*)$/);
    if (m) { note = m[1].trim(); s = s.slice(0, m.index).trim(); }
    const token = s.split(/\s+/)[0];
    if (!note && s.length > token.length) note = s.slice(token.length).trim();
    const post = token.match(/(?:(?:x|twitter)\.com\/(?:([A-Za-z0-9_]{1,15})|i(?:\/web)?)\/status(?:es)?\/)?(\d{8,25})(?:[/?#]|$)/i);
    if (post && (/status/.test(token) || /^\d{8,25}$/.test(token))) {
      const handle = post[1] && post[1].toLowerCase() !== 'i' ? post[1] : '';
      return { kind: 'post', postId: post[2], handle, note, enabled };
    }
    const handle = cleanHandle(token);
    if (!handle) return null;
    return { kind: 'account', handle, postId: '', note, enabled };
  }
  const targetId = (t) => (t.kind === 'post' ? 'p:' + t.postId : 'a:' + t.handle.toLowerCase());
  const targetLine = (t) => `${t.enabled ? '' : '!'}${t.kind === 'post' ? (t.handle ? `https://x.com/${t.handle}/status/${t.postId}` : `https://x.com/i/status/${t.postId}`) : t.handle}${t.note ? '  # ' + t.note : ''}`;
  const targetLabel = (t) => (t.kind === 'post' ? `post ${t.postId}` : '@' + t.handle);

  function mergeTargets(current, parsed) {
    const byId = new Map(current.map((t) => [targetId(t), t]));
    const out = [];
    const seen = new Set();
    for (const p of parsed) {
      const k = targetId(p);
      if (seen.has(k)) continue;
      seen.add(k);
      const old = byId.get(k);
      out.push(Object.assign({ key: old ? old.key : 't-' + randomId(), userId: old ? old.userId || '' : '' }, p));
    }
    return out;
  }

  // ==========================================================================
  // 7. ALERT HUB + RELAY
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
  // 8. EXPORT (JSON / CSV download)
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

  const NOTES_CSV_COLUMNS = ['post_id', 'post_url', 'author', 'posted_at', 'note_id', 'note_title', 'note_text', 'note_url', 'noted_since', 'last_checked', 'post_text'];
  function notesToCsv(list) {
    const rows = [NOTES_CSV_COLUMNS.map(csvCell).join(',')];
    for (const p of list) rows.push([p.postId, p.url, p.handle, p.createdAt, p.note && p.note.noteId, p.note && p.note.title, p.note && p.note.text, p.note && p.note.url, p.notedSince, p.lastChecked, p.text].map(csvCell).join(','));
    return rows.join('\r\n');
  }

  // ==========================================================================
  // 9. TARGETS AND STATE
  // ==========================================================================

  let settings = loadSettings();
  const status = {}; // job or target key -> { lastChecked, state, error, mode, ... }
  const run = { running: false, token: 0, cycle: 0, nav: null, backoffLevel: 0, nextAt: 0, phase: 'stopped', modeNote: '', jobs: null };
  const saveSettings = () => saveJson('settings', settings);
  let targets = loadJson('targets', null);
  if (!Array.isArray(targets)) targets = mergeTargets([], (CONFIG.targets || []).map(parseTargetLine).filter(Boolean));
  // posts[postId] = { postId, url, handle, authorId, text, createdAt, targetKey, firstSeen, lastChecked, note, notedSince, history: [] }
  let posts = loadJson('posts', {}) || {};
  let tstate = loadJson('targetState', {}) || {}; // key -> { baselineDone, rot }
  const pendingVerify = new Set(); // post ids to open on their own page next
  const saveTargets = () => saveJson('targets', targets);
  const savePosts = () => {
    const ids = Object.keys(posts);
    if (ids.length > MAX_POSTS) {
      ids.filter((id) => !posts[id].note).sort((a, b) => String(posts[a].firstSeen).localeCompare(String(posts[b].firstSeen)))
        .slice(0, ids.length - MAX_POSTS).forEach((id) => delete posts[id]);
    }
    saveJson('posts', posts, () => { for (const p of Object.values(posts)) { p.text = clip(p.text, 120); p.history = (p.history || []).slice(0, 3); } });
  };
  const saveAll = () => { saveTargets(); savePosts(); saveJson('targetState', tstate); };
  const tstateOf = (t) => tstate[t.key] || (tstate[t.key] = { baselineDone: false, rot: 0 });

  function onTargetsChanged() {
    const keys = new Set(targets.map((t) => t.key));
    for (const k of Object.keys(tstate)) if (!keys.has(k)) delete tstate[k];
    for (const [id, p] of Object.entries(posts)) if (!keys.has(p.targetKey) && !p.note) delete posts[id];
    saveAll();
    notesDirty = true;
  }

  const postsOf = (t) => Object.values(posts).filter((p) => p.targetKey === t.key);
  const notedPosts = () => Object.values(posts).filter((p) => p.note).sort((a, b) => String(b.notedSince || '').localeCompare(String(a.notedSince || '')));

  // ==========================================================================
  // 10. PANEL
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

  const PANEL_TITLE = '📝 Community Notes Watch';
  const PANEL_EXTRA_CSS = '';
  const FEED_EMPTY_TEXT = 'No note changes yet. Notes already there on the first visit are recorded, not alerted.';
  const STATUS_HEADERS = ['Target', 'Posts', 'Noted', 'State'];

  function statusSummary() {
    return `${targets.filter((t) => t.enabled).length} of ${targets.length} on, ${notedPosts().length} posts with notes`;
  }

  function statusRows() {
    return targets.map((t) => {
      const st = status[t.key] || {};
      const mine = postsOf(t);
      const text = !t.enabled ? 'paused' : st.state || 'not checked';
      const href = t.kind === 'post' ? `https://x.com/${t.handle || 'i'}/status/${t.postId}` : `https://x.com/${t.handle}`;
      return {
        title: [t.note, st.lastChecked ? 'checked ' + relTime(st.lastChecked) : '', st.error].filter(Boolean).join('\n'),
        cells: [
          h('a', { href, target: '_blank', rel: 'noopener noreferrer', text: clip(targetLabel(t), 26) }),
          String(mine.length),
          { text: String(mine.filter((p) => p.note).length), cls: mine.some((p) => p.note) ? 'warnc' : 'muted' },
          { text: st.error ? `${text}: ${clip(st.error, 40)}` : text, cls: stateClass(text) },
        ],
      };
    });
  }

  let notesDirty = true;
  function renderNotes() {
    const ul = ui.els.notes;
    if (!ul) return;
    ul.textContent = '';
    const list = notedPosts().slice(0, 100);
    if (!list.length) { ul.appendChild(h('li', { class: 'muted', text: 'No watched post has a note right now.' })); return; }
    for (const p of list) {
      ul.appendChild(h('li', {},
        h('div', {}, h('a', { href: safeUrl(p.url) || 'https://x.com', target: '_blank', rel: 'noopener noreferrer', text: `@${p.handle || '?'} ${p.postId}` }),
          h('span', { class: 'muted small', text: `  noted ${relTime(p.notedSince)}` })),
        h('div', { class: 'small', text: clip(p.note.text || p.note.title, 300) }),
        p.note.url ? h('a', { class: 'small', href: safeUrl(p.note.url) || 'https://x.com', target: '_blank', rel: 'noopener noreferrer', text: 'Open note' }) : null));
    }
  }
  function renderExtra() {
    if (notesDirty) { notesDirty = false; renderNotes(); }
  }

  function refreshTargetsArea() {
    if (ui.els.targetsArea) ui.els.targetsArea.value = targets.map(targetLine).join('\n');
  }

  function onSaveTargets() {
    targets = mergeTargets(targets, ui.els.targetsArea.value.split('\n').map(parseTargetLine).filter(Boolean));
    saveTargets();
    refreshTargetsArea();
    onTargetsChanged();
    renderStatus();
    log(`Saved ${targets.length} targets.`);
  }

  function exportWatchList() {
    downloadFile(JSON.stringify({ script: SCRIPT_ID, v: 1, exportedAt: nowIso(), targets: targets.map((t) => ({ line: targetLine(t), kind: t.kind, handle: t.handle, postId: t.postId, note: t.note, enabled: t.enabled })) }, null, 2), 'json', 'application/json');
  }

  function importWatchList(text) {
    let parsed;
    try {
      const data = JSON.parse(text);
      const list = Array.isArray(data) ? data : (data && Array.isArray(data.targets) ? data.targets : []);
      parsed = list.map((x) => parseTargetLine(typeof x === 'string' ? x : x && (x.line || x.handle || x.postId) ? String(x.line || x.handle || x.postId) : '')).filter(Boolean);
    } catch (err) {
      parsed = text.split(/\r?\n/).map((l) => parseTargetLine(l.replace(/^"|"$/g, '').split(',')[0])).filter(Boolean);
    }
    if (!parsed.length) { alert('No handles or post links found in that file.'); return; }
    targets = mergeTargets(targets, targets.map((t) => parseTargetLine(targetLine(t))).concat(parsed));
    saveTargets();
    refreshTargetsArea();
    onTargetsChanged();
    renderStatus();
    log(`Imported; ${targets.length} targets on the list.`);
  }

  function panelSections() {
    ui.els.targetsArea = h('textarea', { spellcheck: 'false', placeholder: 'someproject  # team account\nhttps://x.com/someone/status/1234567890123456789' });
    refreshTargetsArea();
    ui.els.notes = h('ul', { class: 'hist' });
    return [
      h('details', { open: !targets.length },
        h('summary', { text: 'Accounts and posts' }),
        h('div', { class: 'small muted', text: 'One per line: a handle (its recent posts) or a post link, optional note after " # ". Start a line with ! to pause it.' }),
        ui.els.targetsArea,
        h('div', { class: 'row' },
          h('button', { class: 'b', text: 'Save list', onclick: onSaveTargets }),
          h('button', { class: 'b ghost', text: 'Export list', onclick: exportWatchList }),
          h('button', { class: 'b ghost', text: 'Import list', onclick: () => pickTextFile('.json,.txt,.csv', importWatchList) }))),
      h('details', {},
        h('summary', { text: 'Posts with notes' }),
        ui.els.notes),
    ];
  }

  function settingsRows() {
    return [
      h('div', { class: 'row' }, checkBox('includeReplies', 'Track replies'), checkBox('alertOnFirstVisit', 'Alert on first visit')),
      h('div', { class: 'row' }, 'Track posts for', numInput('trackPostsDays', 1, 60), 'days, up to', numInput('maxTrackedPerAccount', 5, 200), 'per account'),
      h('div', { class: 'row' }, 'Open', numInput('maxDetailChecks', 0, 20), 'tracked posts per account per cycle'),
    ];
  }

  function exportButtons() {
    return [h('button', { class: 'b ghost', text: 'Export notes CSV', onclick: () => exportNotes() })];
  }

  function extraExportData() {
    return { targets: targets.map((t) => ({ line: targetLine(t), kind: t.kind, enabled: t.enabled })), postsWithNotes: notedPosts(), history: Object.values(posts).filter((p) => p.history && p.history.length).map((p) => ({ postId: p.postId, url: p.url, history: p.history })) };
  }

  function exportNotes() {
    const csv = notesToCsv(notedPosts());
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
  // 11. WATCH LOOP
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

  function onAnyResponse() { /* every read goes through visit() here */ }

  /** Store a sighting of a post and its note; emit when the note changed. Returns true when it should be verified. */
  function recordPost(t, tw, note, ctx) {
    const nowIsoStr = nowIso();
    let p = posts[tw.id];
    const isNew = !p;
    if (!p) {
      p = posts[tw.id] = { postId: tw.id, url: tw.url, handle: tw.authorHandle, authorId: tw.authorId, text: clip(tw.text, 400), createdAt: tw.createdAt, targetKey: t.key, firstSeen: nowIsoStr, lastChecked: null, note: null, notedSince: null, history: [] };
    }
    if (tw.text) p.text = clip(tw.text, 400);
    if (tw.authorHandle) { p.handle = tw.authorHandle; p.url = tw.url; }
    p.lastChecked = nowIsoStr;
    const d = diffNote(p.note, note, { baseline: isNew && ctx.baseline, confirmed: ctx.confirmed });
    const prevNote = p.note;
    if (d.type) {
      p.history.unshift({ ts: nowIsoStr, type: d.type, noteId: (d.next || prevNote || {}).noteId || '', text: clip((d.next || prevNote || {}).text, 300) });
      p.history.length = Math.min(p.history.length, 10);
      const titles = { note_added: 'Community note added', note_changed: 'Community note changed', note_removed: 'Community note gone' };
      const n = d.next || prevNote || {};
      hub.emit({
        type: d.type,
        account: { id: p.authorId || '', handle: p.handle || '', name: tw.authorName || '' },
        title: titles[d.type],
        text: d.type === 'note_removed' ? `The note is no longer shown. It said: ${clip(prevNote && prevNote.text, 220)}` : clip(n.text || n.title, 280),
        url: p.url,
        data: { postId: p.postId, postText: p.text, postCreatedAt: p.createdAt, noteId: n.noteId || '', noteTitle: n.title || '', noteText: n.text || '', noteUrl: n.url || '', previousNoteText: d.type === 'note_changed' && prevNote ? prevNote.text : undefined, confirmedOnPostPage: !!ctx.confirmed },
      });
      notesDirty = true;
      updateBadge();
    }
    if (d.next && !prevNote) { p.notedSince = nowIsoStr; notesDirty = true; }
    if (!d.next && prevNote) { p.notedSince = null; notesDirty = true; }
    p.note = d.next ? { noteId: d.next.noteId, title: d.next.title, text: d.next.text, url: d.next.url } : null;
    return d.verify;
  }

  /** Open one post on its own page and settle its note. */
  async function checkPost(t, postId, handle, st) {
    const res = await run.nav.visit(handle ? `/${handle}/status/${postId}` : `/i/status/${postId}`, {
      ops: ['TweetDetail', 'TweetResultByRestId'],
      isDone: (list) => list.some((r) => String(r.vars.focalTweetId || r.vars.tweetId) === postId),
      settleMs: 2500,
      timeoutMs: settings.visitTimeoutSeconds * 1000,
    });
    if (stopped()) return 'stopped';
    if (res.switchedToTab) return 'retry';
    if (res.rateLimited) return 'ratelimited';
    const r = res.responses.find((x) => String(x.vars.focalTweetId || x.vars.tweetId) === postId && x.json && !x.rateLimited);
    if (!r) { st.state = 'error'; st.error = 'X sent no post data in time'; return 'error'; }
    const node = collectTweets(r.json).nodes.find((n) => String(n.rest_id) === postId);
    pendingVerify.delete(postId);
    if (!node) { st.state = 'post unavailable'; if (posts[postId]) posts[postId].lastChecked = nowIso(); return 'ok'; }
    const tw = normalizeTweet(node);
    const notes = collectNotes(r.json);
    const ts = tstateOf(t);
    recordPost(t, tw, notes.get(postId) || null, { baseline: t.kind === 'post' ? !ts.baselineDone && !settings.alertOnFirstVisit : false, confirmed: true });
    if (t.kind === 'post') {
      ts.baselineDone = true;
      st.state = posts[postId] && posts[postId].note ? 'ok, has a note' : 'ok';
    }
    return 'ok';
  }

  async function checkAccount(t, st) {
    const res = await run.nav.visit(`/${t.handle}${settings.includeReplies ? '/with_replies' : ''}`, {
      ops: USER_OPS.concat(TIMELINE_OPS),
      isDone: (list) => profileVisitDone(list, t),
      settleMs: 5000,
      timeoutMs: settings.visitTimeoutSeconds * 1000,
    });
    if (stopped()) return 'stopped';
    if (res.switchedToTab) return 'retry';
    if (res.rateLimited) return 'ratelimited';
    const visit = analyseProfileVisit(res.responses, t, { userId: t.userId });
    if (visit.unavailable) { st.state = `unavailable (${visit.unavailable.reason})`; return 'ok'; }
    if (!visit.timelineSeen) {
      const dom = domProfileState(run.nav.win);
      st.state = dom ? `unavailable (${dom.reason})` : 'error';
      st.error = dom ? '' : 'X sent no posts in time';
      return dom ? 'ok' : 'error';
    }
    if (visit.user && !t.userId) { t.userId = visit.user.id; saveTargets(); }
    const notes = new Map();
    for (const r of res.responses) if (TIMELINE_OPS.includes(r.op) && r.json) for (const [k, v] of collectNotes(r.json)) notes.set(k, v);
    const ts = tstateOf(t);
    const baseline = !ts.baselineDone && !settings.alertOnFirstVisit;
    const cutoff = Date.now() - Math.max(1, Number(settings.trackPostsDays) || 7) * 86400000;
    const onPage = new Set();
    for (const tw of visit.tweets) {
      if (tw.kind === 'repost') continue;
      onPage.add(tw.id);
      if (tw.createdAt && Date.parse(tw.createdAt) < cutoff && !posts[tw.id]) continue;
      if (recordPost(t, tw, notes.get(tw.id) || null, { baseline, confirmed: false })) pendingVerify.add(tw.id);
    }
    ts.baselineDone = true;
    // Keep the newest tracked posts within the age limit.
    const mine = postsOf(t).sort((a, b) => (idGreater(a.postId, b.postId) ? -1 : idGreater(b.postId, a.postId) ? 1 : 0));
    const keepN = Math.max(5, Number(settings.maxTrackedPerAccount) || 40);
    mine.forEach((p, i) => { if ((i >= keepN || (p.createdAt && Date.parse(p.createdAt) < cutoff)) && !p.note) delete posts[p.postId]; });
    // Posts no longer on the first page (or flagged for a check) get opened on their own page.
    const limit = Math.max(0, Number(settings.maxDetailChecks) || 0);
    const list = postsOf(t).filter((p) => !onPage.has(p.postId) || pendingVerify.has(p.postId)).sort((a, b) => (pendingVerify.has(b.postId) ? 1 : 0) - (pendingVerify.has(a.postId) ? 1 : 0));
    const urgent = list.filter((p) => pendingVerify.has(p.postId));
    const rest = list.filter((p) => !pendingVerify.has(p.postId));
    const picks = urgent.slice(0, limit);
    for (let i = 0; picks.length < limit && i < rest.length; i++) picks.push(rest[(ts.rot + i) % rest.length]);
    ts.rot = rest.length ? (ts.rot + Math.max(0, limit - urgent.length)) % rest.length : 0;
    for (const p of picks) queueJob({ key: `d:${p.postId}`, statusKey: t.key, label: `opening post ${p.postId}`, run: (s2) => checkPost(t, p.postId, p.handle || t.handle, s2) });
    st.state = baseline ? 'baseline' : 'ok';
    notesDirty = true;
    return 'ok';
  }

  function planCycle() {
    return targets.filter((t) => t.enabled).map((t) => ({
      key: t.key,
      label: `checking ${targetLabel(t)}`,
      run: (st) => (t.kind === 'post' ? checkPost(t, t.postId, t.handle, st) : checkAccount(t, st)),
    }));
  }

  function afterJob() { savePosts(); }
  function afterCycle() { saveAll(); }

  function startProblem() {
    return targets.some((t) => t.enabled) ? '' : 'Add at least one account or post link and click Save list first.';
  }

  function startMessage() {
    const a = targets.filter((t) => t.enabled && t.kind === 'account').length;
    const p = targets.filter((t) => t.enabled && t.kind === 'post').length;
    return `Watching ${a} accounts and ${p} posts, one cycle at most every ${cycleSeconds()} s.`;
  }

  // ── Watch loop ──
  // Each cycle runs a list of jobs from planCycle(); a job is
  // { key, label, run: async (st) => 'ok' | 'ratelimited' | 'error' | 'retry' | 'stopped' }.
  // A job may queue follow-up jobs into the same cycle with queueJob().
  // Only one job (so one navigation) runs at a time.

  function cycleSeconds() {
    return Math.max(MIN_CYCLE_FLOOR, Number(settings.minCycleSeconds) || CONFIG.minCycleSeconds);
  }

  function queueJob(job) {
    if (run.jobs && !run.jobs.some((j) => j.key === job.key)) run.jobs.push(job);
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
  // 12. CONSOLE API
  // ==========================================================================

  function addTarget(line) {
    const p = parseTargetLine(line);
    if (!p) { warn('Not a handle or post link:', line); return false; }
    if (targets.some((t) => targetId(t) === targetId(p))) { warn(`${targetLabel(p)} is already on the list.`); return false; }
    targets = mergeTargets(targets, targets.map((t) => parseTargetLine(targetLine(t))).concat([p]));
    saveTargets();
    refreshTargetsArea();
    onTargetsChanged();
    renderStatus();
    return true;
  }

  function removeTarget(line) {
    const p = parseTargetLine(line);
    if (!p) return false;
    const before = targets.length;
    targets = targets.filter((t) => targetId(t) !== targetId(p));
    saveTargets();
    refreshTargetsArea();
    onTargetsChanged();
    renderStatus();
    return targets.length < before;
  }

  const api = {
    start,
    stop,
    destroy,
    add: addTarget,
    remove: removeTarget,
    events: () => hub.log.slice(),
    notes: () => clone(notedPosts()),
    posts: () => clone(posts),
    export: (format) => (format === 'notes' ? exportNotes() : exportEvents(format === 'csv' ? 'csv' : 'json')),
    targets: () => clone(targets),
    status: () => ({ running: run.running, mode: run.nav ? run.nav.mode : null, cycle: run.cycle, phase: run.phase, targets: targets.map((t) => Object.assign({ target: targetLabel(t) }, status[t.key] || {})) }),
    connectRelay: () => hub.relay.connect(),
    settings: () => clone(settings),
    version: SCRIPT_VERSION,
  };
  window.XActions = window.XActions || {};
  window.XActions.communityNotesWatch = api;

  buildPanel();
  log(`Ready. ${targets.length} targets on the list. Click Start in the panel, or run XActions.${SCRIPT_ID}.start().`);
  if (settings.autoStart && !startProblem()) start();
})();
