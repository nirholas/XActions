// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🧯 Project Risk Watch
 * ============================================================
 *
 * @name        projectRiskWatch.js
 * @description Watch the X accounts of crypto projects you hold and alert on rug-style signals
 *              such as a removed website, a changed contract address or a deletion spree, with a risk score per account.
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
 * 4. In the panel, list the project accounts (one per line, "handle  # note")
 *    and click Save list, then Start
 * 5. Optional: click "Connect relay" to forward alerts to Discord, Telegram,
 *    ntfy or your own webhook through https://xactions.app/relay
 *
 * What it looks for, per account (each one is a signal with a weight):
 *   website link removed or changed, contract address in the name, bio or link
 *   removed or changed, display name changed, handle changed, account went
 *   protected or disappeared, a deletion spree (several posts deleted within a
 *   few hours, each one confirmed on the post's own page), pinned post removed
 *   or changed, followers dropping fast, a long silence after being active,
 *   replies switched off on the newest posts, and the account unfollowing
 *   many accounts at once (Following count dropping fast).
 *
 * The risk score is the sum of the weights of recent signals, each fading by
 * half every riskHalfLifeHours, capped at 100. Crossing notableScore or
 * urgentScore raises a "risk level" alert listing the reasons.
 *
 * The script visits each account inside a hidden frame of x.com and reads the
 * JSON X's own web app downloads (no extra API calls, nothing is clicked). If
 * the frame cannot load X, it falls back to "tab mode": this tab then moves
 * between the watched profiles itself, so leave it alone and use another tab.
 * The first visit to an account only records a baseline.
 *
 * None of these signals proves anything on its own. Projects rebrand, move
 * sites and tidy old posts. Use the score as a reason to look, not a verdict.
 *
 * Console: XActions.projectRiskWatch.start(), .stop(), .add('handle', 'note'),
 *          .remove('handle'), .risk(), .timeline('handle'), .events(),
 *          .export('json' | 'csv' | 'risk' | 'signals'), .status()
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 *
 * accounts             Starting watch list. Once you click Save in the panel,
 *                      the saved list is used instead.
 * snapshotPosts        Newest own posts kept per account (for deletions and silence).
 * weights              Risk points for each signal type.
 * riskHalfLifeHours    A signal's points halve every this many hours.
 * notableScore         Score at which the level becomes "elevated" (notable alert).
 * urgentScore          Score at which the level becomes "high" (urgent alert).
 * spreeCount/spreeHours  Deletion spree: at least spreeCount confirmed deletions
 *                      within spreeHours.
 * confirmDeletes       Open a missing post's own page before counting it as deleted.
 * maxDeleteChecks      At most this many deletion checks per account visit.
 * followersDropPct/Hours  Followers fell by at least this percent within these hours.
 * followingDropPct/Abs  Following count fell by this percent, or this many, within 24 hours.
 * silenceHours         No own post for this long after being active...
 * activeMinPosts       ...where active means at least this many own posts in the 7 days before.
 * repliesCheckPosts    How many of the newest own posts are checked for limited replies.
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
    accounts: [],                 // Starting list, e.g. ['someproject # my bag']
    snapshotPosts: 40,            // Newest own posts kept per account
    weights: {
      website_removed: 35, website_changed: 25, bio_ca_removed: 30, bio_ca_changed: 35,
      name_changed: 15, handle_changed: 20, went_protected: 40, account_gone: 60,
      deletion_spree: 40, post_deleted: 3, pinned_removed: 15, pinned_changed: 10,
      followers_drop: 20, silence: 20, replies_limited: 15, following_drop: 15, account_back: 0,
    },                            // Risk points per signal
    riskHalfLifeHours: 72,        // Points halve every N hours
    notableScore: 30,             // Elevated risk from this score
    urgentScore: 60,              // High risk from this score
    spreeCount: 5,                // Deletions that make a spree...
    spreeHours: 6,                // ...within this many hours
    confirmDeletes: true,         // Open a missing post before calling it deleted
    maxDeleteChecks: 3,           // Deletion checks per account visit
    followersDropPct: 5,          // Followers drop of at least N percent...
    followersDropHours: 24,       // ...within N hours
    followingDropPct: 20,         // Following drop of at least N percent...
    followingDropAbs: 200,        // ...or N accounts, within 24 hours
    silenceHours: 48,             // Silent this long after being active
    activeMinPosts: 5,            // Active = at least N own posts in the 7 days before
    repliesCheckPosts: 5,         // Newest own posts checked for limited replies
    minCycleSeconds: 180,         // Shortest time between the starts of two cycles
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
    events: {
      website_removed: true, website_changed: true, bio_ca_removed: true, bio_ca_changed: true,
      name_changed: true, handle_changed: true, went_protected: true, account_gone: true,
      deletion_spree: true, post_deleted: true, pinned_removed: true, pinned_changed: true,
      followers_drop: true, silence: true, replies_limited: true, following_drop: true,
      account_back: true, risk_level: true,
    },                            // Per-event on/off (an event switched off still counts toward the score)
    severity: {
      website_removed: 'urgent', website_changed: 'notable', bio_ca_removed: 'notable', bio_ca_changed: 'urgent',
      name_changed: 'notable', handle_changed: 'notable', went_protected: 'notable', account_gone: 'urgent',
      deletion_spree: 'urgent', post_deleted: 'info', pinned_removed: 'notable', pinned_changed: 'notable',
      followers_drop: 'notable', silence: 'notable', replies_limited: 'notable', following_drop: 'notable',
      account_back: 'info',
    },                            // info, notable or urgent per event (risk_level follows the level)
  };

  const SCRIPT_ID = 'projectRiskWatch';
  const LOG_EMOJI = '🧯';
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
  const MAX_SEEN_IDS = 500;
  const MAX_TIMELINE = 300;
  const MAX_COUNTS = 300;
  const SIGNAL_TYPES = Object.keys(CONFIG.weights);
  const LEVELS = ['low', 'elevated', 'high'];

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
  // 2. PERSISTENCE (localStorage, keys xactions.projectRiskWatch.*)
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


  function profileAddressParts(user) {
    if (!user) return [];
    return [
      { kind: 'text', value: user.name || '', source: 'name' },
      { kind: 'text', value: user.bio || '', source: 'bio' },
      { kind: 'url', value: user.url || '', source: 'profile_link' },
    ];
  }

  // ==========================================================================
  // 7. RISK SIGNALS AND SCORE (pure: no DOM, no storage)
  // ==========================================================================

  /** True when X says replies to this post are limited (who can reply, or reply disabled). */
  function repliesLimited(raw) {
    if (!raw || typeof raw !== 'object') return false;
    const L = raw.legacy || {};
    const cc = raw.conversation_control || L.conversation_control;
    if (cc && (cc.policy || cc.conversation_owner_results || Object.keys(cc).length)) {
      const policy = String(cc.policy || '').toLowerCase();
      if (policy !== 'everyone' && policy !== 'all') return true;
    }
    const lar = raw.limitedActionResults || L.limitedActionResults;
    const actions = (lar && Array.isArray(lar.limited_actions)) ? lar.limited_actions : [];
    if (actions.some((a) => a && /reply/i.test(String(a.action || '')))) return true;
    if (typeof L.limited_actions === 'string' && /reply|limit_trusted_friends|non_compliant/i.test(L.limited_actions)) return true;
    return false;
  }

  const normUrl = (u) => String(u || '').trim().replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\/+$/, '').toLowerCase();

  /** Points a timeline entry still carries at nowMs. */
  function decayed(entry, s, nowMs) {
    const half = Math.max(1, Number(s.riskHalfLifeHours) || 72) * 3600000;
    const age = Math.max(0, nowMs - Date.parse(entry.ts));
    return (Number(entry.weight) || 0) * Math.pow(0.5, age / half);
  }

  /** { score, level, reasons: [{ type, points, text }] } from a signal timeline. */
  function riskOf(timeline, s, nowMs) {
    const byType = new Map();
    let total = 0;
    for (const e of timeline || []) {
      const p = decayed(e, s, nowMs);
      if (p < 0.5) continue;
      total += p;
      const cur = byType.get(e.type) || { type: e.type, points: 0, text: e.text, count: 0 };
      cur.points += p;
      cur.count++;
      byType.set(e.type, cur);
    }
    const score = Math.min(100, Math.round(total));
    const reasons = Array.from(byType.values()).sort((a, b) => b.points - a.points).map((r) => ({ type: r.type, points: Math.round(r.points), count: r.count, text: r.text }));
    return { score, level: levelOf(score, s), reasons };
  }

  function levelOf(score, s) {
    if (score >= (Number(s.urgentScore) || 60)) return 'high';
    if (score >= (Number(s.notableScore) || 30)) return 'elevated';
    return 'low';
  }

  /** Highest value of `field` in counts within the last `hours` (before now). */
  function peakWithin(counts, field, hours, nowMs) {
    let best = null;
    for (const c of counts || []) {
      if (!isNum(c[field])) continue;
      if (nowMs - Date.parse(c.ts) > hours * 3600000) continue;
      if (best === null || c[field] > best) best = c[field];
    }
    return best;
  }

  /** True when the same signal type fired within the last `hours` (no repeats within a window). */
  function firedWithin(snap, type, hours, nowMs) {
    const at = snap.lastSignal && snap.lastSignal[type];
    return !!at && nowMs - Date.parse(at) < hours * 3600000;
  }

  const fmt = (n) => (isNum(n) ? n.toLocaleString('en-US') : String(n));

  /**
   * Compare one visit with the snapshot.
   * @param {object} p
   * @param {object|null} p.prev   previous snapshot (null on the first visit)
   * @param {object} p.visit       { user, unavailable, tweets (own, with repliesLimited), timelineSeen, timelineComplete, pinnedIds }
   * @param {object} p.settings
   * @param {object} p.target      { handle }
   * @param {number} [p.now]
   * @returns {{ signals: object[], snapshot: object, deleteCandidates: object[] }}
   */
  function diffRisk({ prev, visit, settings: s, target, now }) {
    const nowMs = now || Date.now();
    const ts = new Date(nowMs).toISOString();
    const signals = [];
    const user = visit.user;
    const baseline = !prev || !prev.baselineDone;
    const oldUser = prev && prev.user;
    const account = {
      id: (user && user.id) || (prev && prev.userId) || '',
      handle: (user && user.handle) || target.handle,
      name: (user && user.name) || (oldUser && oldUser.name) || '',
    };
    const profileUrl = `https://x.com/${account.handle}`;
    const next = prev ? clone(prev) : {
      userId: '', handle: target.handle, user: null, posts: [], seenIds: [], maxId: '0', pinnedIds: null,
      status: 'unknown', baselineDone: false, counts: [], deletions: [], timeline: [], lastSignal: {}, level: 'low',
      createdAt: ts,
    };
    next.counts = next.counts || [];
    next.deletions = next.deletions || [];
    next.timeline = next.timeline || [];
    next.lastSignal = next.lastSignal || {};
    next.checkedAt = ts;
    const push = (type, title, text, url, data) => {
      if (baseline) return;
      signals.push({ type, account, title, text, url: url || profileUrl, data: data || {} });
    };

    // Availability
    if (visit.unavailable) {
      if (!baseline && prev.status !== 'unavailable') {
        push('account_gone', `Account gone: ${visit.unavailable.reason}`, visit.unavailable.message || `@${account.handle} can no longer be loaded.`, profileUrl, { reason: visit.unavailable.reason });
      }
      next.status = 'unavailable';
      next.unavailableReason = visit.unavailable.reason;
      next.baselineDone = true;
      return { signals, snapshot: next, deleteCandidates: [] };
    }
    if (!baseline && prev.status === 'unavailable' && (user || visit.timelineSeen)) {
      push('account_back', 'Account loads again', `@${account.handle} was ${prev.unavailableReason || 'unavailable'}.`, profileUrl, { was: prev.unavailableReason || '' });
    }
    if (user || visit.timelineSeen) { next.status = 'ok'; next.unavailableReason = null; }

    // Profile fields
    if (user) {
      if (oldUser && !baseline) {
        if (oldUser.url !== null && oldUser.url !== undefined && user.url !== null && user.url !== undefined && normUrl(oldUser.url) !== normUrl(user.url)) {
          if (oldUser.url && !user.url) push('website_removed', 'Website link removed', `The profile link "${clip(oldUser.url, 100)}" is gone.`, profileUrl, { from: oldUser.url, to: '' });
          else if (oldUser.url && user.url) push('website_changed', 'Website link changed', `from "${clip(oldUser.url, 80)}" to "${clip(user.url, 80)}"`, profileUrl, { from: oldUser.url, to: user.url });
        }
        if (oldUser.bio !== null && oldUser.bio !== undefined && user.bio !== null && user.bio !== undefined) {
          const before = detectAddresses(profileAddressParts(oldUser));
          const after = detectAddresses(profileAddressParts(user));
          const bk = new Set(before.map((a) => caKey(a.address)));
          const ak = new Set(after.map((a) => caKey(a.address)));
          const removed = before.filter((a) => !ak.has(caKey(a.address)));
          const added = after.filter((a) => !bk.has(caKey(a.address)));
          if (removed.length && !after.length) {
            push('bio_ca_removed', 'Contract address removed from the profile', `Was: ${removed.map((a) => a.address).join(', ')}`, profileUrl, { removed: removed.map((a) => a.address), added: [] });
          } else if (removed.length && added.length) {
            const ev = { removed: removed.map((a) => a.address), added: added.map((a) => a.address) };
            push('bio_ca_changed', 'Contract address in the profile changed', `from ${ev.removed.join(', ')} to ${ev.added.join(', ')}`, profileUrl, ev);
            if (signals.length && signals[signals.length - 1].type === 'bio_ca_changed') signals[signals.length - 1].ca = { address: added[0].address, chain: added[0].chain, source: added[0].source, pumpfun: added[0].pumpfun };
          }
        }
        if (oldUser.name && user.name && oldUser.name.trim() !== user.name.trim()) {
          push('name_changed', 'Display name changed', `from "${clip(oldUser.name, 60)}" to "${clip(user.name, 60)}"`, profileUrl, { from: oldUser.name, to: user.name });
        }
        if (oldUser.protected === false && user.protected === true) {
          push('went_protected', 'Account went protected', `@${account.handle} now hides its posts from non-followers.`, profileUrl, {});
        }
      }
      // Count history: followers and Following drops
      const cur = { ts, followers: user.followers, following: user.following };
      if (!baseline) {
        const fHours = Math.max(1, Number(s.followersDropHours) || 24);
        const peak = peakWithin(next.counts, 'followers', fHours, nowMs);
        if (isNum(peak) && isNum(cur.followers) && peak >= 100 && peak > cur.followers && ((peak - cur.followers) / peak) * 100 >= (Number(s.followersDropPct) || 5) && !firedWithin(next, 'followers_drop', fHours, nowMs)) {
          const pct = Math.round(((peak - cur.followers) / peak) * 1000) / 10;
          push('followers_drop', `Followers down ${pct}%`, `${fmt(peak)} to ${fmt(cur.followers)} within ${fHours} h`, profileUrl, { from: peak, to: cur.followers, pct, hours: fHours });
        }
        const gPeak = peakWithin(next.counts, 'following', 24, nowMs);
        if (isNum(gPeak) && isNum(cur.following) && gPeak > cur.following && !firedWithin(next, 'following_drop', 24, nowMs)) {
          const d = gPeak - cur.following;
          const pct = gPeak ? (d / gPeak) * 100 : 0;
          if ((Number(s.followingDropAbs) > 0 && d >= Number(s.followingDropAbs)) || (Number(s.followingDropPct) > 0 && gPeak >= 20 && pct >= Number(s.followingDropPct))) {
            push('following_drop', `Unfollowed ${fmt(d)} accounts`, `Following went from ${fmt(gPeak)} to ${fmt(cur.following)} within 24 h`, profileUrl, { from: gPeak, to: cur.following, delta: d, pct: Math.round(pct * 10) / 10 });
          }
        }
      }
      if (isNum(cur.followers) || isNum(cur.following)) {
        next.counts.push(cur);
        if (next.counts.length > MAX_COUNTS) next.counts = next.counts.slice(-MAX_COUNTS);
      }
      const merged = Object.assign({}, oldUser || {});
      for (const [k, v] of Object.entries(user)) if (v !== null && v !== undefined) merged[k] = v;
      next.user = merged;
      next.userId = user.id || next.userId;
      next.handle = user.handle || next.handle;
    }

    // Pinned post
    const pinned = (user && user.pinnedIds) || visit.pinnedIds || null;
    if (pinned) {
      const a = (prev && prev.pinnedIds) || null;
      if (a && a.length && a.join(',') !== pinned.join(',')) {
        if (!pinned.length) push('pinned_removed', 'Pinned post removed', `Was pinned: ${a[0]}`, `https://x.com/${account.handle}/status/${a[0]}`, { from: a, to: [] });
        else push('pinned_changed', 'Pinned a different post', `Now pinned: ${pinned[0]} (was ${a[0]})`, `https://x.com/${account.handle}/status/${pinned[0]}`, { from: a, to: pinned });
      }
      next.pinnedIds = pinned;
    }

    // Posts
    let deleteCandidates = [];
    if (visit.timelineSeen) {
      const postBaseline = baseline || !prev.timelineDone;
      const tweets = visit.tweets.slice().sort(byIdDesc);
      const seen = new Set(next.seenIds);
      for (const t of tweets) seen.add(t.id);

      // Deletions: a recorded post missing from a complete first page while an
      // older recorded post is still there (same rule as accountWatch).
      if (!postBaseline && visit.timelineComplete && prev.posts && prev.posts.length) {
        const nowIds = new Set(tweets.map((t) => t.id));
        const editedAway = new Set();
        for (const t of tweets) for (const id of t.editIds || []) if (id !== t.id) editedAway.add(id);
        // A pinned post sits on top of the page however old it is: it never marks the page's range.
        const pinnedNow = new Set(pinned || []);
        const presentOld = prev.posts.filter((p) => nowIds.has(p.id) && !pinnedNow.has(p.id)).map((p) => p.id);
        const oldestPresent = presentOld.length ? presentOld.reduce((m, id) => (idGreater(m, id) ? id : m)) : null;
        if (oldestPresent) {
          deleteCandidates = prev.posts
            .filter((p) => p.kind !== 'repost' && !nowIds.has(p.id) && !editedAway.has(p.id) && idGreater(p.id, oldestPresent))
            .map((p) => Object.assign({}, p));
        }
      }

      // Replies limited on the newest own posts
      const checkN = Math.max(1, Number(s.repliesCheckPosts) || 5);
      const own = tweets.filter((t) => t.kind === 'post' || t.kind === 'quote').slice(0, checkN);
      if (own.length >= Math.min(3, checkN)) {
        const frac = own.filter((t) => t.repliesLimited).length / own.length;
        if (!postBaseline && isNum(prev.repliesLimitedFrac) && prev.repliesLimitedFrac <= 0.5 && frac > 0.5) {
          push('replies_limited', 'Replies limited on recent posts', `${Math.round(frac * own.length)} of the newest ${own.length} posts limit who can reply (before: ${Math.round(prev.repliesLimitedFrac * 100)}%).`, profileUrl, { fraction: frac, before: prev.repliesLimitedFrac, posts: own.map((t) => t.id) });
        }
        next.repliesLimitedFrac = frac;
      }

      const keepN = Math.max(5, Number(s.snapshotPosts) || 40);
      const summaries = tweets.map((t) => ({ id: t.id, kind: t.kind, ts: t.createdAt, text: clip(t.text, 200), repliesLimited: !!t.repliesLimited }));
      let posts;
      if (visit.timelineComplete) {
        const ids = new Set(summaries.map((p) => p.id));
        // Candidates stay until a check settles them; older posts beyond the page are kept for the silence rule.
        posts = summaries.concat(deleteCandidates).concat((prev ? prev.posts : []).filter((p) => !ids.has(p.id) && !deleteCandidates.some((c) => c.id === p.id) && (!summaries.length || !idGreater(p.id, summaries[summaries.length - 1].id))));
      } else {
        const ids = new Set(summaries.map((p) => p.id));
        posts = summaries.concat((prev ? prev.posts : []).filter((p) => !ids.has(p.id)));
      }
      next.posts = posts.sort(byIdDesc).slice(0, keepN);
      next.seenIds = Array.from(seen).sort((a, b) => (idGreater(a, b) ? -1 : 1)).slice(0, MAX_SEEN_IDS);
      next.timelineDone = true;
    }

    // Silence after being active
    const newest = (next.posts || []).filter((p) => p.ts).sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts))[0];
    if (!baseline && newest) {
      const quietMs = nowMs - Date.parse(newest.ts);
      const before = next.posts.filter((p) => p.ts && Date.parse(p.ts) <= Date.parse(newest.ts) && Date.parse(newest.ts) - Date.parse(p.ts) <= 7 * 86400000).length;
      if (quietMs >= Math.max(1, Number(s.silenceHours) || 48) * 3600000 && before >= Math.max(1, Number(s.activeMinPosts) || 5) && next.silenceFor !== newest.id) {
        next.silenceFor = newest.id;
        const hrs = Math.round(quietMs / 3600000);
        push('silence', `Silent for ${hrs} h after being active`, `${before} posts in the week before the last one (${newest.ts.slice(0, 16).replace('T', ' ')} UTC), nothing since.`, `https://x.com/${account.handle}/status/${newest.id}`, { lastPostId: newest.id, lastPostAt: newest.ts, hoursQuiet: hrs, postsWeekBefore: before });
      }
    }

    if (user || visit.timelineSeen) next.baselineDone = true;
    return { signals, snapshot: next, deleteCandidates };
  }

  /** After confirmed deletions are added to snap.deletions: a spree signal, or null. */
  function spreeSignal(snap, s, nowMs) {
    const hours = Math.max(1, Number(s.spreeHours) || 6);
    const need = Math.max(2, Number(s.spreeCount) || 5);
    const recent = (snap.deletions || []).filter((d) => nowMs - Date.parse(d.ts) <= hours * 3600000);
    if (recent.length < need || firedWithin(snap, 'deletion_spree', hours, nowMs)) return null;
    const handle = snap.handle || '';
    return {
      type: 'deletion_spree',
      account: { id: snap.userId || '', handle, name: (snap.user && snap.user.name) || '' },
      title: `Deletion spree: ${recent.length} posts deleted within ${hours} h`,
      text: recent.slice(0, 5).map((d) => `"${clip(d.text || '(no text)', 60)}"`).join(', '),
      url: `https://x.com/${handle}`,
      data: { count: recent.length, hours, posts: recent.map((d) => ({ id: d.postId, text: d.text, postedAt: d.postedAt, deletedSeenAt: d.ts })) },
    };
  }

  /**
   * Add signals to the snapshot's timeline (weights from settings), then
   * return the risk_level event when the level went up, else null.
   */
  function applySignals(snap, signals, s, nowMs) {
    const ts = new Date(nowMs).toISOString();
    for (const sig of signals) {
      const weight = Number((s.weights || {})[sig.type]) || 0;
      sig.data = Object.assign({ weight }, sig.data || {});
      snap.lastSignal[sig.type] = ts;
      snap.timeline.unshift({ ts, type: sig.type, weight, text: clip(`${sig.title}: ${sig.text}`, 220), url: sig.url });
    }
    if (snap.timeline.length > MAX_TIMELINE) snap.timeline.length = MAX_TIMELINE;
    const risk = riskOf(snap.timeline, s, nowMs);
    const was = snap.level || 'low';
    snap.level = risk.level;
    snap.score = risk.score;
    if (LEVELS.indexOf(risk.level) <= LEVELS.indexOf(was)) return null;
    const handle = snap.handle || '';
    return {
      type: 'risk_level',
      severity: risk.level === 'high' ? 'urgent' : 'notable',
      account: { id: snap.userId || '', handle, name: (snap.user && snap.user.name) || '' },
      title: `Risk ${risk.level}: score ${risk.score}`,
      text: risk.reasons.slice(0, 5).map((r) => `${r.type.replace(/_/g, ' ')} (${r.points})`).join(', '),
      url: `https://x.com/${handle}`,
      data: { score: risk.score, level: risk.level, from: was, reasons: risk.reasons },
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

  const SIGNAL_CSV_COLUMNS = ['ts', 'account_handle', 'account_id', 'type', 'weight', 'text', 'url'];
  function signalsToCsv(list) {
    const rows = [SIGNAL_CSV_COLUMNS.map(csvCell).join(',')];
    for (const x of list) rows.push([x.ts, x.handle, x.userId, x.type, x.weight, x.text, x.url].map(csvCell).join(','));
    return rows.join('\r\n');
  }

  // ==========================================================================
  // 10. TARGETS AND STATE
  // ==========================================================================

  let snapshots = loadJson('snapshots', {}) || {};
  let settings = loadSettings();
  const status = {}; // job or target key -> { lastChecked, state, error, mode, ... }
  const run = { running: false, token: 0, cycle: 0, nav: null, backoffLevel: 0, nextAt: 0, phase: 'stopped', modeNote: '', jobs: null };
  const saveSettings = () => saveJson('settings', settings);
  // ── Watch list of accounts ──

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

  let targets = loadJson('targets', null);
  if (!Array.isArray(targets)) targets = mergeTargets([], (CONFIG.accounts || []).map(parseTargetLine).filter(Boolean));
  const saveTargets = () => saveJson('targets', targets);

  function refreshTargetsArea() {
    if (ui.els.targetsArea) ui.els.targetsArea.value = targets.map(targetLine).join('\n');
  }

  /** Panel block: the account list editor with Save, Export and Import. */
  function accountsEditor(summaryText, helpText, placeholder) {
    ui.els.targetsArea = h('textarea', { spellcheck: 'false', placeholder });
    refreshTargetsArea();
    return h('details', { open: !targets.length },
      h('summary', { text: summaryText }),
      h('div', { class: 'small muted', text: helpText }),
      ui.els.targetsArea,
      h('div', { class: 'row' },
        h('button', { class: 'b', text: 'Save list', onclick: onSaveTargets }),
        h('button', { class: 'b ghost', text: 'Export list', onclick: exportWatchList }),
        h('button', { class: 'b ghost', text: 'Import list', onclick: () => pickTextFile('.json,.txt,.csv', importWatchList) })));
  }

  function onSaveTargets() {
    const parsed = ui.els.targetsArea.value.split('\n').map(parseTargetLine).filter(Boolean);
    targets = mergeTargets(targets, parsed);
    saveTargets();
    refreshTargetsArea();
    onTargetsChanged();
    renderStatus();
    log(`Saved ${targets.length} accounts.`);
  }

  function exportWatchList() {
    const data = { script: SCRIPT_ID, v: 1, exportedAt: nowIso(), targets: targets.map((t) => ({ handle: t.handle, note: t.note, enabled: t.enabled, userId: t.userId || '' })) };
    downloadFile(JSON.stringify(data, null, 2), 'json', 'application/json');
  }

  function importWatchList(text) {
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
    onTargetsChanged();
    renderStatus();
    log(`Imported ${added.length} new accounts (${parsed.length - added.length} already listed).`);
  }

  function addTarget(handle, note) {
    const h2 = cleanHandle(handle);
    if (!h2) { warn('Not a valid handle:', handle); return false; }
    if (targets.some((t) => sameHandle(t.handle, h2))) { warn(`@${h2} is already on the list.`); return false; }
    targets = mergeTargets(targets, targets.map((t) => ({ handle: t.handle, note: t.note, enabled: t.enabled })).concat([{ handle: h2, note: String(note || ''), enabled: true }]));
    saveTargets();
    refreshTargetsArea();
    onTargetsChanged();
    renderStatus();
    return true;
  }

  function removeTarget(handle) {
    const h2 = cleanHandle(handle);
    const before = targets.length;
    targets = targets.filter((t) => !sameHandle(t.handle, h2));
    saveTargets();
    refreshTargetsArea();
    onTargetsChanged();
    renderStatus();
    return targets.length < before;
  }

  const saveSnapshots = () => saveJson('snapshots', snapshots, () => {
    for (const sn of Object.values(snapshots)) { sn.seenIds = (sn.seenIds || []).slice(0, 150); sn.posts = (sn.posts || []).slice(0, 20); sn.timeline = (sn.timeline || []).slice(0, 80); sn.counts = (sn.counts || []).slice(-80); }
  });
  const saveAll = () => { saveSnapshots(); saveTargets(); };

  function onTargetsChanged() {
    const keys = new Set(targets.map((t) => t.key));
    for (const k of Object.keys(snapshots)) if (!keys.has(k)) delete snapshots[k];
    saveSnapshots();
    timelineDirty = true;
  }

  /** Every signal of every account, newest first. */
  function allSignals() {
    const out = [];
    for (const t of targets) {
      const sn = snapshots[t.key];
      for (const e of (sn && sn.timeline) || []) out.push(Object.assign({ handle: (sn && sn.handle) || t.handle, userId: (sn && sn.userId) || t.userId || '' }, e));
    }
    return out.sort((a, b) => String(b.ts).localeCompare(String(a.ts)));
  }

  function riskTable() {
    const now = Date.now();
    return targets.map((t) => {
      const sn = snapshots[t.key];
      const r = riskOf(sn && sn.timeline, settings, now);
      return { handle: (sn && sn.handle) || t.handle, userId: (sn && sn.userId) || t.userId || '', note: t.note, score: r.score, level: r.level, reasons: r.reasons, checkedAt: sn ? sn.checkedAt : null, status: sn ? sn.status : 'not checked' };
    });
  }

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

  const PANEL_TITLE = '🧯 Project Risk Watch';
  const PANEL_EXTRA_CSS = `
    .wgrid { display: grid; grid-template-columns: 1fr auto; gap: 3px 8px; align-items: center; }
    .wgrid input[type=number] { width: 60px; }
  `;
  const FEED_EMPTY_TEXT = 'No signals yet. The first visit to each account records a baseline.';
  const STATUS_HEADERS = ['Account', 'Risk', 'Top reasons', 'Checked'];

  function statusSummary() {
    const rows = riskTable();
    const high = rows.filter((r) => r.level === 'high').length;
    const elev = rows.filter((r) => r.level === 'elevated').length;
    return `${targets.filter((t) => t.enabled).length} of ${targets.length} accounts on${high ? `, ${high} high` : ''}${elev ? `, ${elev} elevated` : ''}`;
  }

  function statusRows() {
    const rows = riskTable();
    return targets.map((t, i) => {
      const r = rows[i];
      const st = status[t.key] || {};
      const state = !t.enabled ? 'paused' : st.state || (snapshots[t.key] ? 'ok' : 'not checked');
      const cls = r.level === 'high' ? 'pill bad' : r.level === 'elevated' ? 'pill warnc' : 'pill ok';
      return {
        title: [t.note, st.error, state].filter(Boolean).join('\n'),
        cells: [
          h('a', { href: `https://x.com/${r.handle}`, target: '_blank', rel: 'noopener noreferrer', text: '@' + r.handle }),
          h('span', { class: cls, text: `${r.score} ${r.level}` }),
          r.reasons.length ? r.reasons.slice(0, 3).map((x) => `${x.type.replace(/_/g, ' ')} (${x.points})`).join(', ') : { text: state === 'ok' ? 'none' : state, cls: stateClass(state) },
          `${relTime(st.lastChecked || r.checkedAt)}${st.error ? ' (' + clip(st.error, 30) + ')' : ''}`,
        ],
      };
    });
  }

  let timelineDirty = true;
  function renderTimeline() {
    const sel = ui.els.tlSelect;
    const ul = ui.els.timeline;
    if (!sel || !ul) return;
    const want = sel.value;
    sel.textContent = '';
    sel.appendChild(h('option', { value: '', text: 'All accounts' }));
    for (const t of targets) sel.appendChild(h('option', { value: t.key, text: '@' + ((snapshots[t.key] && snapshots[t.key].handle) || t.handle), selected: t.key === want }));
    ul.textContent = '';
    const list = want ? allSignals().filter((x) => { const sn = snapshots[want]; return sn && x.handle === sn.handle; }) : allSignals();
    if (!list.length) { ul.appendChild(h('li', { class: 'muted', text: 'No signals recorded yet.' })); return; }
    for (const x of list.slice(0, 200)) {
      const u = safeUrl(x.url);
      ul.appendChild(h('li', {},
        h('span', { class: 'muted small', text: `${x.ts.slice(0, 16).replace('T', ' ')}  ` }),
        h('span', { class: 'pill', text: `+${x.weight}` }),
        u ? h('a', { href: u, target: '_blank', rel: 'noopener noreferrer', text: '@' + x.handle }) : '@' + x.handle,
        h('span', { text: `  ${x.text}` })));
    }
  }
  function renderExtra() {
    if (timelineDirty) { timelineDirty = false; renderTimeline(); }
  }

  function panelSections() {
    ui.els.timeline = h('ul', { class: 'hist' });
    ui.els.tlSelect = h('select', { onchange: () => renderTimeline() });
    return [
      accountsEditor(`Accounts (${targets.length})`, 'Project accounts to watch, one per line, optional note after #. Start a line with ! to pause it.', 'someproject  # my bag\nanother_project'),
      h('details', {},
        h('summary', { text: 'Signal timeline' }),
        h('div', { class: 'row' }, 'Show', ui.els.tlSelect),
        ui.els.timeline),
    ];
  }

  function settingsRows() {
    const wgrid = h('div', { class: 'wgrid' });
    for (const type of SIGNAL_TYPES) {
      wgrid.appendChild(h('span', { text: type.replace(/_/g, ' ') }));
      wgrid.appendChild(numInput(type, 0, 100, 'weights'));
    }
    return [
      h('div', { class: 'row' }, 'Elevated from', numInput('notableScore', 1, 100), 'high from', numInput('urgentScore', 1, 100), 'half-life', numInput('riskHalfLifeHours', 1, 2000), 'h'),
      h('div', { class: 'row' }, 'Spree:', numInput('spreeCount', 2, 100), 'deletions in', numInput('spreeHours', 1, 168), 'h', checkBox('confirmDeletes', 'Confirm deletions')),
      h('div', { class: 'row' }, 'Followers drop', numInput('followersDropPct', 1, 100), '% in', numInput('followersDropHours', 1, 720), 'h'),
      h('div', { class: 'row' }, 'Following drop', numInput('followingDropPct', 0, 100), '% or', numInput('followingDropAbs', 0, 1e7), 'in 24 h'),
      h('div', { class: 'row' }, 'Silence after', numInput('silenceHours', 1, 2000), 'h, if', numInput('activeMinPosts', 1, 500), 'posts in the week before'),
      h('div', { class: 'small muted', text: 'Risk points per signal:' }),
      wgrid,
    ];
  }

  function exportButtons() {
    return [
      h('button', { class: 'b ghost', text: 'Export risk JSON', onclick: () => exportRisk('json') }),
      h('button', { class: 'b ghost', text: 'Export signals CSV', onclick: () => exportRisk('csv') }),
    ];
  }

  function extraExportData() {
    return { accounts: riskReport() };
  }

  function riskReport() {
    const rows = riskTable();
    return targets.map((t, i) => {
      const sn = snapshots[t.key] || {};
      const u = sn.user || {};
      return Object.assign({}, rows[i], {
        timeline: (sn.timeline || []).slice(),
        snapshot: { status: sn.status || 'not checked', name: u.name || '', url: u.url || '', bio: u.bio || '', protected: u.protected, followers: u.followers, following: u.following, pinnedIds: sn.pinnedIds || null, newestPost: (sn.posts || [])[0] || null, postsKept: (sn.posts || []).length, deletions: (sn.deletions || []).length },
      });
    });
  }

  function exportRisk(format) {
    if (format === 'csv') {
      const csv = signalsToCsv(allSignals());
      downloadFile(csv, 'csv', 'text/csv;charset=utf-8');
      return csv;
    }
    const json = JSON.stringify({ script: SCRIPT_ID, version: SCRIPT_VERSION, exportedAt: nowIso(), accounts: riskReport() }, null, 2);
    downloadFile(json, 'json', 'application/json');
    return json;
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

  /** Visit a post's own page. 'deleted' | 'exists' | 'unknown'. */
  async function checkPostGone(handle, postId) {
    const res = await run.nav.visit(`/${handle}/status/${postId}`, {
      ops: ['TweetDetail', 'TweetResultByRestId'],
      isDone: (list) => list.some((r) => String(r.vars.focalTweetId || r.vars.tweetId) === postId),
      timeoutMs: settings.visitTimeoutSeconds * 1000,
    });
    const r = res.responses.find((x) => String(x.vars.focalTweetId || x.vars.tweetId) === postId && x.json);
    if (!r || r.rateLimited) return 'unknown';
    const nodes = collectTweets(r.json).nodes;
    if (nodes.some((n) => String(n.rest_id) === postId)) return 'exists';
    // Deleted only when X says so: a tombstone, a "No status found" error, or
    // an answer with no posts at all. Other posts without this one = unsure.
    const errText = JSON.stringify(r.json.errors || []);
    const tombstone = /TweetTombstone|TweetUnavailable/.test(JSON.stringify(r.json.data || {}));
    if (tombstone || /No status found|_Missing/i.test(errText)) return 'deleted';
    if (nodes.length === 0 && r.json.data && !r.json.errors) return 'deleted';
    return 'unknown';
  }

  /** repliesLimited for every own post in the timeline responses, by id. */
  function repliesLimitedMap(responses) {
    const out = new Map();
    for (const r of responses) {
      if (!TIMELINE_OPS.includes(r.op) || !r.json || r.rateLimited) continue;
      for (const node of collectTweets(r.json).nodes) {
        try { out.set(String(node.rest_id), repliesLimited(node)); } catch (e) { /* skip a bad node */ }
      }
    }
    return out;
  }

  function onAnyResponse() { /* every visit's responses are read in checkTarget */ }

  function emitAll(events) {
    for (const ev of events) hub.emit(ev);
    if (events.length) { timelineDirty = true; updateBadge(); }
  }

  /** One visit to one account. */
  async function checkTarget(t, st) {
    const prev = snapshots[t.key] || null;
    const res = await run.nav.visit(`/${t.handle}`, {
      ops: USER_OPS.concat(TIMELINE_OPS),
      isDone: (list) => profileVisitDone(list, t),
      settleMs: 6000,
      timeoutMs: settings.visitTimeoutSeconds * 1000,
    });
    if (stopped()) return 'stopped';
    if (res.switchedToTab) return 'retry';
    if (res.rateLimited) return 'ratelimited';

    const visit = analyseProfileVisit(res.responses, t, prev);
    if (!visit.userSeen && !visit.timelineSeen) {
      const dom = domProfileState(run.nav.win);
      if (dom) visit.unavailable = dom;
      else { st.state = 'error'; st.error = res.timedOut ? 'X sent no profile data in time' : 'No profile data'; return 'error'; }
    }
    const limited = repliesLimitedMap(res.responses);
    for (const tw of visit.tweets) tw.repliesLimited = !!limited.get(tw.id);

    const now = Date.now();
    const signals = [];
    // A handle that stopped working, or now belongs to another account: follow the saved user id.
    const knownId = (prev && prev.userId) || t.userId;
    const idMismatch = visit.user && knownId && visit.user.id !== knownId;
    if (knownId && ((visit.unavailable && visit.unavailable.reason !== 'Suspended') || idMismatch)) {
      const found = await lookupById(knownId);
      if (stopped()) return 'stopped';
      if (found.rateLimited) return 'ratelimited';
      if (found.user && !sameHandle(found.user.handle, t.handle)) {
        const oldHandle = t.handle;
        t.handle = found.user.handle;
        t.userId = found.user.id;
        if (!/was @/.test(t.note || '')) t.note = `${t.note ? t.note + ', ' : ''}was @${oldHandle}`;
        saveTargets();
        refreshTargetsArea();
        const snap = prev ? clone(prev) : null;
        if (snap) {
          snap.handle = found.user.handle;
          const sig = {
            type: 'handle_changed',
            account: { id: found.user.id, handle: found.user.handle, name: found.user.name || '' },
            title: `Handle changed: @${oldHandle} is now @${found.user.handle}`,
            text: idMismatch ? `@${oldHandle} now belongs to a different account (id ${visit.user.id}).` : `Same account (id ${found.user.id}), new handle.`,
            url: `https://x.com/${found.user.handle}`,
            data: { from: oldHandle, to: found.user.handle, userId: found.user.id, oldHandleTakenBy: idMismatch ? visit.user.id : null },
          };
          const lvl = applySignals(snap, [sig], settings, now);
          snapshots[t.key] = snap;
          saveSnapshots();
          emitAll(lvl ? [sig, lvl] : [sig]);
        }
        st.state = 'ok';
        return 'ok'; // the new handle is checked on the next cycle
      }
      if (found.unavailable) visit.unavailable = found.unavailable;
      if (idMismatch && !found.user) { visit.user = null; visit.unavailable = visit.unavailable || { reason: 'Handle reused', message: `@${t.handle} now belongs to another account.` }; }
      // Same account, same handle by id: the handle lookup was a glitch, not a disappearance.
      if (found.user && !idMismatch) { visit.unavailable = null; visit.user = visit.user || found.user; }
    }

    const out = diffRisk({ prev, visit, settings, target: t, now });
    signals.push(...out.signals);
    const snap = out.snapshot;

    // Confirm deletions on the post's own page before counting them.
    if (out.deleteCandidates.length) {
      for (const p of out.deleteCandidates.slice(0, Math.max(0, settings.maxDeleteChecks))) {
        let verdict = 'deleted';
        if (settings.confirmDeletes) {
          verdict = await checkPostGone(snap.handle || t.handle, p.id);
          if (stopped()) return 'stopped';
          if (verdict === 'unknown') continue; // stays a candidate, retried next visit
        }
        snap.posts = snap.posts.filter((x) => x.id !== p.id);
        if (verdict === 'deleted') {
          snap.deletions.push({ ts: new Date(now).toISOString(), postId: p.id, text: p.text || '', postedAt: p.ts || null });
          if (snap.deletions.length > 200) snap.deletions = snap.deletions.slice(-200);
          signals.push({
            type: 'post_deleted',
            account: { id: snap.userId, handle: snap.handle || t.handle, name: (snap.user && snap.user.name) || '' },
            title: `Deleted a ${p.kind === 'reply' ? 'reply' : 'post'}`,
            text: p.text || '(no text recorded)',
            url: `https://x.com/${snap.handle || t.handle}/status/${p.id}`,
            data: { postId: p.id, kind: p.kind, postedAt: p.ts, confirmed: settings.confirmDeletes },
          });
        }
      }
      const spree = spreeSignal(snap, settings, now);
      if (spree) signals.push(spree);
    }

    const lvl = applySignals(snap, signals, settings, now);
    snapshots[t.key] = snap;
    if (snap.userId && !t.userId) { t.userId = snap.userId; saveTargets(); }
    saveSnapshots();
    emitAll(lvl ? signals.concat([lvl]) : signals);

    st.state = visit.unavailable ? `unavailable (${visit.unavailable.reason})` : prev && prev.baselineDone ? 'ok' : 'baseline';
    return 'ok';
  }

  function planCycle() {
    return targets.filter((t) => t.enabled).map((t) => ({ key: t.key, label: `checking @${t.handle}`, run: (st) => checkTarget(t, st) }));
  }

  function afterJob() { timelineDirty = true; }
  function afterCycle() {
    // Scores fade over time: record the level drop so a later rise alerts again.
    const now = Date.now();
    for (const sn of Object.values(snapshots)) {
      const r = riskOf(sn.timeline, settings, now);
      sn.level = r.level;
      sn.score = r.score;
    }
    saveAll();
  }

  function startProblem() {
    return targets.some((t) => t.enabled) ? '' : 'Add at least one account to the list and click Save list first.';
  }

  function startMessage() {
    return `Watching ${targets.filter((t) => t.enabled).length} project accounts, one cycle at most every ${cycleSeconds()} s.`;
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

  const api = {
    start,
    stop,
    destroy,
    add: (handle, note) => addTarget(handle, note),
    remove: (handle) => removeTarget(handle),
    events: () => hub.log.slice(),
    risk: () => riskTable(),
    timeline: (handle) => (handle ? allSignals().filter((x) => sameHandle(x.handle, cleanHandle(handle))) : allSignals()),
    export: (format) => (format === 'risk' ? exportRisk('json') : format === 'signals' ? exportRisk('csv') : exportEvents(format === 'csv' ? 'csv' : 'json')),
    targets: () => clone(targets),
    snapshots: () => clone(snapshots),
    status: () => ({ running: run.running, mode: run.nav ? run.nav.mode : null, cycle: run.cycle, phase: run.phase, targets: targets.map((t) => Object.assign({ handle: t.handle }, status[t.key] || {})) }),
    connectRelay: () => hub.relay.connect(),
    settings: () => clone(settings),
    version: SCRIPT_VERSION,
  };
  window.XActions = window.XActions || {};
  window.XActions.projectRiskWatch = api;

  buildPanel();
  log(`Ready. ${targets.length} accounts on the list. Click Start in the panel, or run XActions.${SCRIPT_ID}.start().`);
  if (settings.autoStart && !startProblem()) start();
})();
