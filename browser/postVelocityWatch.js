// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 📈 Post Velocity Watch
 * ============================================================
 *
 * @name        postVelocityWatch.js
 * @description Track how fast one or more posts gain likes, reposts, quotes, replies, bookmarks
 *              and views, with a live chart and alerts on milestones, sudden surges and stalls.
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
 * 4. In the panel, paste the posts to track (one link per line, an optional
 *    note after #) and click Save list, then Start
 * 5. Open "Chart" and pick a post and a metric: the blue line is the running
 *    total, the green bars are the gain per minute between two samples
 * 6. Optional: click "Connect relay" to forward alerts to Discord, Telegram,
 *    ntfy or your own webhook through https://xactions.app/relay
 *
 * Every few minutes the script opens each post inside a hidden frame of x.com
 * and reads the counts from the JSON X's own web app downloads (no extra API
 * calls, nothing is clicked). If the frame cannot load X, it falls back to
 * "tab mode": this tab then moves between the posts itself, so leave it alone
 * and use another tab.
 *
 * Velocity is the gain per minute between two samples, acceleration the change
 * of that velocity per minute. A surge is a velocity several times the median
 * of the last few velocities (a bot wave, a big account quoting the post); a
 * stall is several samples in a row with almost no new likes after the post
 * was moving. A deleted post raises an alert and is no longer sampled.
 *
 * Console: XActions.postVelocityWatch.start(), .stop(), .add('https://x.com/a/status/1', 'note'),
 *          .remove('1'), .series('1'), .rates('1', 'likes'), .events(),
 *          .export('json' | 'csv' | 'events-csv'), .status()
 *
 * Chrome slows timers in background tabs. For steady sampling keep this tab in
 * its own window, or at least do not let the browser discard it.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 *
 * posts                Starting list of post links or ids. Once you click Save in the
 *                      panel, the saved list is used instead.
 * mode                 'auto' (hidden frame, tab mode if that fails), 'frame' or 'tab'.
 * sampleMinutes        Minutes between two samples of the same post (1 or more).
 * targetDelaySeconds   Pause between two posts sampled in the same round.
 * jitterSeconds        Random 0 to N extra seconds added to every pause and sample time.
 * visitTimeoutSeconds  Give up on one page visit after this long.
 * maxHours             Stop sampling a post this many hours after its first sample.
 * maxSamplesPerPost    Samples kept per post (oldest dropped first).
 * milestones           Totals that raise a milestone alert, per metric.
 * surgeMetrics         Metrics checked for surges.
 * surgeFactor          Surge when the latest per-minute gain is this many times the median
 *                      of the previous ones.
 * surgeUrgentFactor    A surge this many times the median is urgent (surge_strong).
 * surgeWindow          How many previous velocities the median uses.
 * surgeMinPerMinute    Per-minute gain a metric must reach before it can count as a surge.
 * stallMetric          Metric watched for stalls.
 * stallActivePerMinute The post counts as moving once this metric gained this much per minute.
 * stallMaxPerMinute    A velocity at or under this counts as stalled.
 * stallSamples         Stalled velocities in a row before the stall alert.
 * events               Turn each event type on or off.
 * severity             info, notable or urgent for each event type.
 * quietHours           No sound, toast, desktop or relay alert between start and end
 *                      (local time). Urgent alerts still go out when allowUrgent is true.
 * sound, desktop, toast  Alert channels.
 * pauseWhenHidden      Pause sampling while this tab is hidden.
 * baseBackoffSeconds   First wait after X rate limits; doubles each time.
 * maxBackoffMinutes    Longest wait after a rate limit.
 * autoStart            Start sampling as soon as the script is pasted.
 */
(() => {
  'use strict';

  const CONFIG = {
    posts: [],                    // Starting list, e.g. ['https://x.com/nasa/status/123 # launch post']
    mode: 'auto',                 // 'auto', 'frame' or 'tab'
    sampleMinutes: 5,             // Minutes between two samples of one post
    targetDelaySeconds: 4,        // Pause between two posts in a round
    jitterSeconds: 15,            // Random extra 0 to N seconds
    visitTimeoutSeconds: 20,      // Give up on one page visit after this long
    maxHours: 48,                 // Stop sampling a post after this many hours
    maxSamplesPerPost: 1500,      // Samples kept per post
    milestones: {
      likes: [100, 500, 1000, 5000, 10000, 50000, 100000, 500000, 1000000],
      reposts: [50, 100, 500, 1000, 5000, 10000, 50000],
      quotes: [50, 100, 500, 1000, 5000],
      replies: [100, 500, 1000, 5000, 10000],
      bookmarks: [100, 500, 1000, 5000, 10000],
      views: [10000, 100000, 1000000, 10000000, 100000000],
    },                            // Totals that alert, per metric
    surgeMetrics: ['likes', 'reposts', 'quotes', 'replies', 'views'], // Metrics checked for surges
    surgeFactor: 4,               // Surge at this many times the recent median velocity
    surgeUrgentFactor: 10,        // Urgent surge at this many times the median
    surgeWindow: 6,               // Previous velocities in the median
    surgeMinPerMinute: { likes: 5, reposts: 2, quotes: 1, replies: 2, bookmarks: 2, views: 300 }, // Floor per metric
    stallMetric: 'likes',         // Metric watched for stalls
    stallActivePerMinute: 1,      // Moving once this metric gains this much per minute
    stallMaxPerMinute: 0.1,       // At or under this per minute counts as stalled
    stallSamples: 3,              // Stalled velocities in a row before the alert
    events: {
      milestone: true, surge: true, surge_strong: true, stall: true, post_deleted: true, tracking_done: true,
    },                            // Per-event on/off
    severity: {
      milestone: 'notable', surge: 'notable', surge_strong: 'urgent', stall: 'info', post_deleted: 'notable', tracking_done: 'info',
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

  const SCRIPT_ID = 'postVelocityWatch';
  const SCRIPT_VERSION = '1.0.0';
  const LOG_PREFIX = '📈 [postVelocityWatch]';
  const STORAGE_PREFIX = 'xactions.' + SCRIPT_ID + '.';
  const RELAY_URL = 'https://xactions.app/relay';
  const RELAY_ORIGIN = 'https://xactions.app';
  const RELAY_WINDOW_NAME = 'xactions-relay';
  const MAX_EVENTS = 5000;
  const MAX_SAVED_EVENTS = 1000; // about 1.2 MB of localStorage, shared with x.com itself

  const EVENT_TYPES = Object.keys(CONFIG.events);
  const SEVERITIES = ['info', 'notable', 'urgent'];
  const METRICS = ['likes', 'reposts', 'quotes', 'replies', 'bookmarks', 'views'];

  if (window.XActions && window.XActions.postVelocityWatch && typeof window.XActions.postVelocityWatch.destroy === 'function') {
    try { window.XActions.postVelocityWatch.destroy(); } catch (e) { console.warn(LOG_PREFIX, 'old copy did not stop cleanly', e); }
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
  // 2. PERSISTENCE (localStorage, keys xactions.postVelocityWatch.*)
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
  // 7. SAMPLES, VELOCITY AND ALERT RULES (pure: no DOM, no storage)
  // ==========================================================================
  // A series per post: { id, handle, authorId, authorName, text, createdAt,
  // firstSampled, samples: [{ ts, likes, reposts, quotes, replies, bookmarks,
  // views }], hit: { metric: highest milestone passed }, surging: { metric:
  // bool }, active, stalled, done, doneReason }. A count X did not send is null.

  const COMPACT = (() => { try { return new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }); } catch (e) { return null; } })();
  function fmtNum(n) {
    if (!isNum(n)) return '?';
    return COMPACT && Math.abs(n) >= 10000 ? COMPACT.format(n) : Math.round(n).toLocaleString('en');
  }
  function fmtRate(n) {
    if (!isNum(n)) return '?';
    const a = Math.abs(n);
    return a >= 100 ? fmtNum(n) : a >= 10 ? n.toFixed(1) : n.toFixed(2);
  }

  /** The counts of a post node; null for any count X did not send. */
  function metricsOf(node) {
    const L = (node && node.legacy) || {};
    const v = node && node.views ? node.views.count : null;
    const views = v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null;
    return {
      likes: countOrNull(L.favorite_count),
      reposts: countOrNull(L.retweet_count),
      quotes: countOrNull(L.quote_count),
      replies: countOrNull(L.reply_count),
      bookmarks: countOrNull(L.bookmark_count),
      views,
    };
  }

  /** Per-minute gains between consecutive samples: [{ ts, perMin, minutes, accel }]. */
  function rateSeries(samples, metric) {
    const out = [];
    let prev = null;
    for (const s of samples || []) {
      if (!isNum(s[metric])) continue;
      if (prev) {
        const minutes = (Date.parse(s.ts) - Date.parse(prev.ts)) / 60000;
        if (minutes > 0) out.push({ ts: s.ts, perMin: (s[metric] - prev[metric]) / minutes, minutes, accel: null });
      }
      prev = s;
    }
    for (let i = 1; i < out.length; i++) out[i].accel = (out[i].perMin - out[i - 1].perMin) / out[i].minutes;
    return out;
  }

  function median(list) {
    const a = list.filter(isNum).slice().sort((x, y) => x - y);
    if (!a.length) return 0;
    const m = Math.floor(a.length / 2);
    return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
  }

  function newSeries(target) {
    return {
      id: target.id, handle: target.handle || '', authorId: '', authorName: '', text: '', createdAt: null,
      firstSampled: null, samples: [], hit: {}, surging: {}, active: false, stalled: false, done: false, doneReason: '',
    };
  }

  /**
   * Add one sample and work out the alerts it causes.
   * @param {object} p
   * @param {object} p.rec        series so far (newSeries() for a new post)
   * @param {object} p.sample     { ts, likes, reposts, ... }
   * @param {object} p.settings   milestones, surge and stall settings, maxSamplesPerPost
   * @returns {{ events: object[], rec: object }} events without account (added by the caller)
   */
  function analyseSample({ rec, sample, settings }) {
    const next = clone(rec);
    const first = next.samples.length === 0;
    next.samples.push(sample);
    if (!next.firstSampled) next.firstSampled = sample.ts;
    const cap = Math.max(20, Number(settings.maxSamplesPerPost) || 1500);
    if (next.samples.length > cap) next.samples.splice(0, next.samples.length - cap);
    const events = [];

    // Milestones: only the highest one crossed since the last sample, never on the first sample.
    for (const m of METRICS) {
      const v = sample[m];
      if (!isNum(v)) continue;
      const list = ((settings.milestones || {})[m] || []).filter(isNum);
      const crossed = list.filter((th) => v >= th && th > (next.hit[m] || 0));
      if (!crossed.length) continue;
      const top = Math.max(...crossed);
      if (!first) events.push({ type: 'milestone', title: `${fmtNum(top)} ${m}`, text: `Now ${v.toLocaleString('en')} ${m}.`, data: { metric: m, threshold: top, value: v } });
      next.hit[m] = top;
    }

    // Surges: latest velocity far above the median of the previous ones.
    const factor = Math.max(1.1, Number(settings.surgeFactor) || 4);
    const strongFactor = Math.max(factor, Number(settings.surgeUrgentFactor) || 10);
    const windowN = Math.max(3, Number(settings.surgeWindow) || 6);
    for (const m of settings.surgeMetrics || []) {
      const rates = rateSeries(next.samples, m);
      if (rates.length < 4) continue;
      const last = rates[rates.length - 1];
      const base = rates.slice(-1 - windowN, -1).map((r) => r.perMin);
      const floor = Math.max(0, Number((settings.surgeMinPerMinute || {})[m]) || 1);
      const med = median(base);
      const eff = Math.max(med, floor / factor, 1e-9);
      const surge = last.perMin >= floor && last.perMin >= eff * factor;
      const strong = surge && last.perMin >= eff * strongFactor;
      if (surge && !next.surging[m]) {
        events.push({
          type: strong ? 'surge_strong' : 'surge',
          title: `${m} surging: ${fmtRate(last.perMin)}/min`,
          text: `${fmtRate(last.perMin)} ${m} per minute, ${(last.perMin / eff).toFixed(1)}x the recent median of ${fmtRate(med)}/min. Total ${fmtNum(sample[m])}.`,
          data: { metric: m, perMin: last.perMin, medianPerMin: med, factor: last.perMin / eff, total: sample[m] },
        });
      }
      next.surging[m] = surge;
    }

    // Stall: the post was moving, then several velocities in a row near zero.
    const sm = settings.stallMetric || 'likes';
    const srates = rateSeries(next.samples, sm);
    if (srates.length) {
      const last = srates[srates.length - 1].perMin;
      if (last >= (Number(settings.stallActivePerMinute) || 1)) next.active = true;
      const n = Math.max(1, Number(settings.stallSamples) || 3);
      const tail = srates.slice(-n);
      const maxPm = Number(settings.stallMaxPerMinute) || 0;
      const stalled = next.active && tail.length >= n && tail.every((r) => r.perMin <= maxPm);
      if (stalled && !next.stalled) {
        const minutes = Math.round(tail.reduce((s, r) => s + r.minutes, 0));
        events.push({ type: 'stall', title: `${sm} stalled`, text: `About ${minutes} minutes with ${fmtRate(maxPm)} or fewer ${sm} per minute. Total ${fmtNum(sample[sm])}.`, data: { metric: sm, minutes, total: sample[sm] } });
      }
      next.stalled = stalled;
    }
    return { events, rec: next };
  }

  /**
   * Read one post visit's responses for post `id`.
   * Returns { node, seen, deleted }: node is the post when X sent it; deleted
   * is true only when X said so (tombstone, "No status found", or an answer
   * without any post).
   */
  function readPostVisit(responses, id) {
    const out = { node: null, seen: false, deleted: false };
    for (const r of responses) {
      const rid = String(r.vars.focalTweetId || r.vars.tweetId || r.vars.rest_id || '');
      if (rid !== id || !r.json || r.rateLimited) continue;
      out.seen = true;
      const nodes = collectTweets(r.json).nodes;
      const node = nodes.find((n) => String(n.rest_id) === id);
      if (node) { out.node = node; continue; }
      const errText = JSON.stringify(r.json.errors || []);
      const tombstone = /TweetTombstone|TweetUnavailable/.test(JSON.stringify(r.json.data || {}));
      if (tombstone || /No status found|_Missing/i.test(errText) || (nodes.length === 0 && r.json.data && !r.json.errors)) out.deleted = true;
    }
    if (out.node) out.deleted = false;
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

  const SERIES_CSV_COLUMNS = ['post_id', 'url', 'note', 'author', 'ts', 'likes', 'reposts', 'quotes', 'replies', 'bookmarks', 'views',
    'likes_per_min', 'reposts_per_min', 'quotes_per_min', 'replies_per_min', 'bookmarks_per_min', 'views_per_min'];
  /** One row per sample per post, with the per-minute gain since the previous sample. */
  function seriesToCsv(list) {
    const rows = [SERIES_CSV_COLUMNS.map(csvCell).join(',')];
    for (const { rec, note } of list) {
      const url = postUrl(rec);
      for (let i = 0; i < rec.samples.length; i++) {
        const s = rec.samples[i];
        const p = rec.samples[i - 1];
        const minutes = p ? (Date.parse(s.ts) - Date.parse(p.ts)) / 60000 : 0;
        const rate = (m) => (p && minutes > 0 && isNum(s[m]) && isNum(p[m]) ? Math.round(((s[m] - p[m]) / minutes) * 1000) / 1000 : '');
        rows.push([rec.id, url, note || '', rec.handle, s.ts].concat(METRICS.map((m) => s[m])).concat(METRICS.map(rate)).map(csvCell).join(','));
      }
    }
    return rows.join('\r\n');
  }

  // ==========================================================================
  // 10. TARGETS (posts to track)
  // ==========================================================================

  /** "https://x.com/user/status/123  # note", "123", "!123" (paused). */
  function parsePostLine(line) {
    let s = String(line || '').trim();
    if (!s || s.startsWith('#') || s.startsWith('//')) return null;
    let enabled = true;
    if (s.startsWith('!')) { enabled = false; s = s.slice(1).trim(); }
    const token = s.split(/\s+/)[0];
    const m = token.match(/(?:^|\/)status(?:es)?\/(\d{5,25})/) || token.match(/^(\d{5,25})$/);
    if (!m) return null;
    const hm = token.match(/(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/status/i);
    const handle = hm && hm[1].toLowerCase() !== 'i' ? hm[1] : '';
    const note = s.slice(token.length).trim().replace(/^#\s*/, '');
    return { id: m[1], handle, note, enabled };
  }
  const postLine = (t) => `${t.enabled ? '' : '!'}${t.handle ? `https://x.com/${t.handle}/status/${t.id}` : t.id}${t.note ? '  # ' + t.note : ''}`;
  const postUrl = (t) => (t.handle ? `https://x.com/${t.handle}/status/${t.id}` : `https://x.com/i/status/${t.id}`);

  /** Merge parsed lines into the current list, keeping keys and known handles. */
  function mergePosts(current, parsed) {
    const byId = new Map(current.map((t) => [t.id, t]));
    const out = [];
    const seen = new Set();
    for (const p of parsed) {
      if (seen.has(p.id)) continue;
      seen.add(p.id);
      const old = byId.get(p.id);
      out.push(Object.assign({ key: 'p-' + p.id }, p, { handle: p.handle || (old && old.handle) || '' }));
    }
    return out;
  }

  // ==========================================================================
  // 11. STATE
  // ==========================================================================

  let settings = loadSettings();
  let targets = loadJson('targets', null);
  if (!Array.isArray(targets)) targets = mergePosts([], (CONFIG.posts || []).map(parsePostLine).filter(Boolean));
  let seriesMap = loadJson('series', {}) || {};
  const status = {}; // key -> { lastChecked, state, error, mode }
  const due = {}; // key -> ms of the next sample (in memory: a restart samples at once)

  const run = { running: false, token: 0, nav: null, backoffLevel: 0, nextAt: 0, phase: 'stopped', modeNote: '', usedSinceReload: false, rounds: 0 };

  const saveTargets = () => saveJson('targets', targets);
  const saveSettings = () => saveJson('settings', settings);
  const saveSeries = () => saveJson('series', seriesMap, () => {
    // Storage full: keep every other sample of the older half of each series.
    for (const r of Object.values(seriesMap)) {
      const half = Math.floor(r.samples.length / 2);
      r.samples = r.samples.slice(0, half).filter((_s, i) => i % 2 === 0).concat(r.samples.slice(half));
    }
  });
  const isDone = (t) => !!(seriesMap[t.key] && seriesMap[t.key].done);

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
    canvas.chart { width: 100%; height: 170px; display: block; background: #000; border: 1px solid #2f3336; border-radius: 8px; margin: 6px 0; }
    .legend { display: flex; gap: 12px; flex-wrap: wrap; font-size: 11px; color: #8b98a5; }
    .sw { display: inline-block; width: 10px; height: 10px; border-radius: 2px; margin-right: 4px; vertical-align: -1px; }
    .stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 4px 8px; font-size: 11.5px; margin: 4px 0; }
    .stats b { color: #e7e9ea; } .stats span { color: #71767b; }
    tr.pick { cursor: pointer; } tr.pick:hover td { background: #16181c; } tr.sel td { background: #10202e; }
    td.num { text-align: right; font-variant-numeric: tabular-nums; }
    .ms { display: grid; grid-template-columns: 70px 1fr; gap: 3px 6px; align-items: center; }
  `;

  const ui = {
    host: null, root: null, els: {}, feedLimit: 150, selected: '', metric: 'likes',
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
    if (!list.length) { ul.appendChild(h('li', { class: 'muted small', text: 'No events yet. Add posts, click Start, and alerts show up here.' })); return; }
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

  function lastRate(rec, metric) {
    const r = rateSeries(rec ? rec.samples : [], metric);
    return r.length ? r[r.length - 1].perMin : null;
  }

  function renderStatus() {
    const els = ui.els;
    if (!els.status) return;
    const enabled = targets.filter((t) => t.enabled && !isDone(t)).length;
    const parts = [];
    parts.push(run.running ? `Running (${run.nav && run.nav.mode ? run.nav.mode + ' mode' : 'starting'})` : 'Stopped');
    if (run.running) {
      if (run.phase) parts.push(run.phase);
      if (run.nextAt > Date.now()) parts.push(`next in ${Math.ceil((run.nextAt - Date.now()) / 1000)}s`);
    }
    parts.push(`${enabled} of ${targets.length} posts sampling`);
    els.status.textContent = parts.join('  |  ');
    els.dot.className = 'dot' + (run.running ? (run.phase && /rate/i.test(run.phase) ? ' warn' : ' on') : '');
    els.startBtn.disabled = run.running;
    els.stopBtn.disabled = !run.running;
    els.modeNote.style.display = run.modeNote ? '' : 'none';
    els.modeNote.textContent = run.modeNote;
    els.targetsSummary.textContent = `Posts (${targets.length})`;

    const tbody = els.statusBody;
    tbody.textContent = '';
    if (!targets.length) tbody.appendChild(h('tr', {}, h('td', { colspan: '5', class: 'muted', text: 'No posts yet.' })));
    for (const t of targets) {
      const st = status[t.key] || {};
      const rec = seriesMap[t.key];
      const last = rec && rec.samples.length ? rec.samples[rec.samples.length - 1] : null;
      const stateText = !t.enabled ? 'paused' : rec && rec.done ? rec.doneReason || 'done' : st.state || (rec ? 'ok' : 'not sampled');
      const cls = /error|deleted|rate/i.test(stateText) ? 'bad' : stateText === 'ok' ? 'ok' : 'muted';
      const label = t.note || (rec && rec.text ? clip(rec.text, 40) : t.id);
      const lr = lastRate(rec, 'likes');
      tbody.appendChild(h('tr', { class: 'pick' + (ui.selected === t.key ? ' sel' : ''), title: [rec && rec.text ? clip(rec.text, 200) : '', st.error, 'Click to chart'].filter(Boolean).join('\n'), onclick: () => selectPost(t.key) },
        h('td', {}, h('a', { href: postUrl(t), target: '_blank', rel: 'noopener noreferrer', text: clip(label, 34), onclick: (e) => e.stopPropagation() }),
          h('div', { class: 'muted small', text: `${t.handle ? '@' + t.handle + ', ' : ''}${rec ? rec.samples.length : 0} samples, ${relTime(st.lastChecked || (last && last.ts))}` })),
        h('td', { class: 'num', text: last ? fmtNum(last.likes) : '' }),
        h('td', { class: 'num', text: last ? fmtNum(last.views) : '' }),
        h('td', { class: 'num', text: isNum(lr) ? fmtRate(lr) : '' }),
        h('td', { class: cls, text: st.error && !(rec && rec.done) ? `${stateText}: ${clip(st.error, 40)}` : stateText })));
    }
  }

  function selectPost(key) {
    ui.selected = key;
    if (ui.els.chartDetails) ui.els.chartDetails.open = true;
    renderChart();
    renderStatus();
  }

  /** Running total as a line, gain per minute as bars, on a devicePixelRatio-sharp canvas. */
  function drawChart(canvas, samples, metric) {
    const dpr = window.devicePixelRatio || 1;
    const cssW = canvas.clientWidth || 410;
    const cssH = 170;
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    const ctx = canvas.getContext && canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    ctx.font = '10px -apple-system, Segoe UI, Roboto, sans-serif';
    const pts = (samples || []).filter((s) => isNum(s[metric])).map((s) => ({ t: Date.parse(s.ts), v: s[metric] }));
    if (!pts.length) { ctx.fillStyle = '#71767b'; ctx.fillText('No samples for this metric yet.', 12, 22); return; }
    const pad = { l: 48, r: 44, t: 10, b: 18 };
    const W = cssW - pad.l - pad.r;
    const H = cssH - pad.t - pad.b;
    const t0 = pts[0].t;
    const t1 = Math.max(pts[pts.length - 1].t, t0 + 60000);
    let vmin = Math.min(...pts.map((p) => p.v));
    let vmax = Math.max(...pts.map((p) => p.v));
    if (vmax === vmin) { vmax += 1; vmin = Math.max(0, vmin - 1); }
    const rates = rateSeries(samples, metric);
    const rmax = Math.max(1e-9, ...rates.map((r) => Math.max(0, r.perMin)));
    const x = (t) => pad.l + ((t - t0) / (t1 - t0)) * W;
    const y = (v) => pad.t + H - ((v - vmin) / (vmax - vmin)) * H;

    ctx.strokeStyle = '#2f3336';
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const gy = Math.round(pad.t + (H * i) / 4) + 0.5;
      ctx.beginPath(); ctx.moveTo(pad.l, gy); ctx.lineTo(pad.l + W, gy); ctx.stroke();
    }
    ctx.fillStyle = 'rgba(0, 186, 124, 0.45)';
    for (const r of rates) {
      if (r.perMin <= 0) continue;
      const xe = x(Date.parse(r.ts));
      const xs = x(Date.parse(r.ts) - r.minutes * 60000);
      const bh = (r.perMin / rmax) * H;
      ctx.fillRect(xs + 1, pad.t + H - bh, Math.max(1, xe - xs - 2), bh);
    }
    ctx.strokeStyle = '#1d9bf0';
    ctx.lineWidth = 2;
    ctx.beginPath();
    pts.forEach((p, i) => { if (i) ctx.lineTo(x(p.t), y(p.v)); else ctx.moveTo(x(p.t), y(p.v)); });
    ctx.stroke();
    if (pts.length === 1) { ctx.fillStyle = '#1d9bf0'; ctx.fillRect(x(pts[0].t) - 2, y(pts[0].v) - 2, 4, 4); }

    ctx.fillStyle = '#8b98a5';
    ctx.textAlign = 'right';
    ctx.fillText(fmtNum(vmax), pad.l - 5, pad.t + 8);
    ctx.fillText(fmtNum(vmin), pad.l - 5, pad.t + H);
    ctx.textAlign = 'left';
    ctx.fillStyle = '#00ba7c';
    ctx.fillText(fmtRate(rmax) + '/m', pad.l + W + 4, pad.t + 8);
    ctx.fillText('0', pad.l + W + 4, pad.t + H);
    ctx.fillStyle = '#8b98a5';
    ctx.fillText(clockTime(new Date(t0).toISOString()), pad.l, cssH - 4);
    ctx.textAlign = 'right';
    ctx.fillText(clockTime(new Date(t1).toISOString()), pad.l + W, cssH - 4);
    ctx.textAlign = 'left';
  }

  function renderChart() {
    const els = ui.els;
    if (!els.chartSelect) return;
    const sel = els.chartSelect;
    sel.textContent = '';
    sel.appendChild(h('option', { value: '', text: 'Pick a post', selected: !ui.selected }));
    for (const t of targets) {
      const rec = seriesMap[t.key];
      sel.appendChild(h('option', { value: t.key, text: clip(`${t.handle ? '@' + t.handle + ': ' : ''}${t.note || (rec && rec.text) || t.id}`, 60), selected: ui.selected === t.key }));
    }
    const rec = ui.selected && seriesMap[ui.selected];
    const m = ui.metric;
    els.legend.textContent = '';
    els.legend.appendChild(h('span', {}, h('span', { class: 'sw', style: 'background:#1d9bf0' }), `total ${m}`));
    els.legend.appendChild(h('span', {}, h('span', { class: 'sw', style: 'background:#00ba7c' }), `${m} per minute`));
    drawChart(els.canvas, rec ? rec.samples : [], m);
    els.stats.textContent = '';
    els.cas.textContent = '';
    if (!rec || !rec.samples.length) { els.stats.appendChild(h('span', { text: ui.selected ? 'Not sampled yet.' : 'Pick a post, or click one in the Status table.' })); return; }
    const last = rec.samples[rec.samples.length - 1];
    const rates = rateSeries(rec.samples, m);
    const lr = rates.length ? rates[rates.length - 1] : null;
    const peak = rates.length ? Math.max(...rates.map((r) => r.perMin)) : null;
    const stat = (label, value) => h('div', {}, h('span', { text: label + ' ' }), h('b', { text: value }));
    els.stats.appendChild(stat('total', fmtNum(last[m])));
    els.stats.appendChild(stat('per min', lr ? fmtRate(lr.perMin) : '?'));
    els.stats.appendChild(stat('accel', lr && isNum(lr.accel) ? fmtRate(lr.accel) + '/m²' : '?'));
    els.stats.appendChild(stat('peak/min', isNum(peak) ? fmtRate(peak) : '?'));
    els.stats.appendChild(stat('samples', String(rec.samples.length)));
    els.stats.appendChild(stat('since', relTime(rec.firstSampled)));
    for (const k of METRICS) if (k !== m) els.stats.appendChild(stat(k, fmtNum(last[k])));
    els.cas.textContent = '';
    for (const ca of rec.cas || []) {
      els.cas.appendChild(h('div', { class: 'acts' },
        h('span', { class: 'addr', text: `${ca.address} (${ca.chain}${ca.pumpfun ? ', pump.fun' : ''})` }),
        h('button', { class: 'copy', text: 'Copy', onclick: (e) => copyText(ca.address, e.currentTarget) }),
        caLinks(ca).map(([label, href]) => h('a', { href, target: '_blank', rel: 'noopener noreferrer', text: label }))));
    }
  }

  function buildPanel() {
    const old = document.getElementById('xactions-postvelocitywatch-host');
    if (old) old.remove();
    const host = document.createElement('div');
    host.id = 'xactions-postvelocitywatch-host';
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
    els.targetsSummary = h('summary', { text: 'Posts' });
    els.toasts = h('div', { class: 'toasts' });
    els.chartSelect = h('select', { onchange: (e) => { ui.selected = e.target.value; renderChart(); renderStatus(); } });
    els.metricSelect = h('select', { onchange: (e) => { ui.metric = e.target.value; renderChart(); } },
      METRICS.map((m) => h('option', { value: m, text: m, selected: ui.metric === m })));
    els.canvas = h('canvas', { class: 'chart' });
    els.legend = h('div', { class: 'legend' });
    els.stats = h('div', { class: 'stats' });
    els.cas = h('div', { class: 'small' });

    els.targetsArea = h('textarea', { spellcheck: 'false', placeholder: 'https://x.com/nasa/status/1234567890  # launch post\n1234567890123456789' });
    els.targetsArea.value = targets.map(postLine).join('\n');

    const num = (key, min, max, step) => h('input', { type: 'number', min: String(min), max: String(max), step: step ? String(step) : undefined, value: String(settings[key]), onchange: (e) => { const v = Number(e.target.value); if (Number.isFinite(v)) { settings[key] = Math.min(max, Math.max(min, v)); saveSettings(); } } });
    const chk = (key, label, obj) => h('label', {}, h('input', { type: 'checkbox', checked: !!(obj ? settings[obj][key] : settings[key]), onchange: (e) => { if (obj) settings[obj][key] = e.target.checked; else settings[key] = e.target.checked; saveSettings(); } }), label);

    const msGrid = h('div', { class: 'ms' });
    for (const m of METRICS) {
      msGrid.appendChild(h('span', { class: 'small', text: m }));
      msGrid.appendChild(h('input', { type: 'text', value: ((settings.milestones || {})[m] || []).join(', '), onchange: (e) => {
        settings.milestones = Object.assign({}, settings.milestones, { [m]: e.target.value.split(/[\s,]+/).map(Number).filter((n) => Number.isFinite(n) && n > 0).sort((a, b) => a - b) });
        e.target.value = settings.milestones[m].join(', ');
        saveSettings();
      } }));
    }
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
        h('span', { class: 'title', text: '📈 Post Velocity Watch' }),
        els.badge,
        h('button', { class: 'icon', title: 'Collapse', text: '▁', onclick: () => { panel.classList.toggle('collapsed'); savePos(); } }),
        h('button', { class: 'icon', title: 'Stop and close', text: '✕', onclick: () => destroy() })),
      h('div', { class: 'body' },
        h('div', { class: 'row' }, els.startBtn, els.stopBtn, els.relayBtn),
        els.status,
        els.modeNote,
        h('details', { open: !targets.length },
          els.targetsSummary,
          h('div', { class: 'small muted', text: 'One post link (or id) per line, then an optional note after #. Start a line with ! to pause it.' }),
          els.targetsArea,
          h('div', { class: 'row' },
            h('button', { class: 'b', text: 'Save list', onclick: onSaveTargets }),
            h('button', { class: 'b ghost', text: 'Restart finished posts', onclick: onRestartDone }))),
        h('details', { open: true },
          h('summary', { text: 'Status' }),
          h('table', {}, h('thead', {}, h('tr', {}, h('th', { text: 'Post' }), h('th', { text: 'Likes' }), h('th', { text: 'Views' }), h('th', { text: 'Likes/min' }), h('th', { text: 'State' }))), els.statusBody)),
        els.chartDetails = h('details', { ontoggle: () => renderChart() },
          h('summary', { text: 'Chart' }),
          h('div', { class: 'row' }, els.chartSelect, els.metricSelect),
          els.canvas,
          els.legend,
          els.stats,
          els.cas,
          h('div', { class: 'row' },
            h('button', { class: 'b ghost', text: 'Series CSV', onclick: () => exportSeries('csv') }),
            h('button', { class: 'b ghost', text: 'Series JSON', onclick: () => exportSeries('json') }))),
        h('details', {},
          h('summary', { text: 'Alerts and settings' }),
          h('div', { class: 'row' }, chk('sound', 'Sound'), chk('desktop', 'Desktop'), chk('toast', 'Toast'), chk('pauseWhenHidden', 'Pause when hidden')),
          h('div', { class: 'row' }, 'Sample every', num('sampleMinutes', 1, 1440), 'min, stop after', num('maxHours', 1, 720), 'h'),
          h('div', { class: 'row' }, 'Pause', num('targetDelaySeconds', 1, 120), 's + up to', num('jitterSeconds', 0, 120), 's between posts'),
          h('div', { class: 'row' }, 'Surge at', num('surgeFactor', 1.5, 100, 0.5), 'x median, urgent at', num('surgeUrgentFactor', 2, 1000, 1), 'x, median of last', num('surgeWindow', 3, 50)),
          h('div', { class: 'row' }, 'Stall after', num('stallSamples', 1, 50), 'samples at or under', num('stallMaxPerMinute', 0, 1000, 0.1), 'likes/min'),
          h('div', { class: 'row' }, 'Mode (next start):', modeSel),
          h('div', { class: 'row' }, chk('enabled', 'Quiet hours', 'quietHours'),
            h('input', { type: 'text', style: 'width:60px', value: settings.quietHours.start, onchange: (e) => { settings.quietHours.start = e.target.value.trim(); saveSettings(); } }), 'to',
            h('input', { type: 'text', style: 'width:60px', value: settings.quietHours.end, onchange: (e) => { settings.quietHours.end = e.target.value.trim(); saveSettings(); } }),
            chk('allowUrgent', 'urgent still alerts', 'quietHours')),
          h('div', { class: 'small muted', text: 'Milestones (totals, separated by commas):' }),
          msGrid,
          h('div', { class: 'small muted', text: 'Events (on/off and severity):' }),
          eventGrid),
        h('details', { open: true },
          h('summary', {}, 'Events ', els.feedCount),
          h('div', { class: 'row' },
            h('button', { class: 'b ghost', text: 'Export JSON', onclick: () => exportEvents('json') }),
            h('button', { class: 'b ghost', text: 'Export CSV', onclick: () => exportEvents('csv') }),
            h('button', { class: 'b ghost', text: 'Mark read', onclick: () => { hub.markRead(); updateBadge(); } }),
            h('button', { class: 'b ghost', text: 'Clear', onclick: () => { if (confirm('Clear the event log? The samples stay.')) hub.clear(); } })),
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
    renderChart();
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
    if (ui.els.targetsArea) ui.els.targetsArea.value = targets.map(postLine).join('\n');
  }

  function onSaveTargets() {
    const parsed = ui.els.targetsArea.value.split('\n').map(parsePostLine).filter(Boolean);
    targets = mergePosts(targets, parsed);
    saveTargets();
    refreshTargetsArea();
    pruneSeries();
    renderStatus();
    renderChart();
    wakeAll(); // a waiting loop picks the new posts up now
    log(`Saved ${targets.length} posts.`);
  }

  /** Sample finished posts again (a post past maxHours or a mistaken "deleted"). */
  function onRestartDone() {
    for (const t of targets) {
      const r = seriesMap[t.key];
      if (r && r.done) { r.done = false; r.doneReason = ''; r.firstSampled = new Date().toISOString(); due[t.key] = 0; }
    }
    saveSeries();
    renderStatus();
    wakeAll();
  }

  function pruneSeries() {
    const keys = new Set(targets.map((t) => t.key));
    for (const k of Object.keys(seriesMap)) if (!keys.has(k)) delete seriesMap[k];
    saveSeries();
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

  function exportSeries(format) {
    const list = targets.filter((t) => seriesMap[t.key]).map((t) => ({ rec: seriesMap[t.key], note: t.note }));
    if (format === 'csv') { const csv = seriesToCsv(list); downloadFile(csv, 'csv', 'text/csv;charset=utf-8'); return csv; }
    const json = JSON.stringify({
      script: SCRIPT_ID, version: SCRIPT_VERSION, exportedAt: nowIso(),
      posts: list.map(({ rec, note }) => Object.assign({ url: postUrl(rec), note }, rec)),
    }, null, 2);
    downloadFile(json, 'json', 'application/json');
    return json;
  }

  // ==========================================================================
  // 13. SAMPLING LOOP
  // ==========================================================================

  const hub = createAlertHub({ script: SCRIPT_ID, getSettings: () => settings, ui });
  const POST_OPS = ['TweetDetail', 'TweetResultByRestId'];
  const TAB_NOTE = 'Tab mode: this tab now moves between the tracked posts. Leave it open and use another tab for X.';

  /** "This post was deleted" / "this page doesn't exist" on the page, when no JSON came. */
  function domPostGone(win) {
    try {
      const col = win.document.querySelector('[data-testid="primaryColumn"]');
      const text = (col && col.textContent) || '';
      return /this post (was deleted|is unavailable)|this page doesn.t exist|post you.re looking for/i.test(text);
    } catch (e) {
      return false;
    }
  }

  function emitAll(events) {
    for (const ev of events) hub.emit(ev);
    updateBadge();
  }

  /** One sample of one post. Returns 'ok' | 'ratelimited' | 'error' | 'retry' | 'stopped'. */
  async function checkTarget(t) {
    const st = status[t.key] || (status[t.key] = {});
    st.lastChecked = nowIso();
    st.mode = run.nav.mode;
    run.phase = `sampling ${t.handle ? '@' + t.handle + ' ' : ''}${t.id}`;
    const prev = seriesMap[t.key] || newSeries(t);

    const res = await run.nav.visit(t.handle ? `/${t.handle}/status/${t.id}` : `/i/status/${t.id}`, {
      ops: POST_OPS,
      isDone: (list) => list.some((r) => String(r.vars.focalTweetId || r.vars.tweetId || r.vars.rest_id || '') === t.id && !r.rateLimited),
      settleMs: 6000,
      timeoutMs: settings.visitTimeoutSeconds * 1000,
    });
    if (!run.running || !run.nav) return 'stopped';
    if (res.switchedToTab) { run.modeNote = TAB_NOTE; return 'retry'; }
    if (res.rateLimited) { st.state = 'rate limited'; st.error = ''; return 'ratelimited'; }

    const read = readPostVisit(res.responses, t.id);
    const deleted = read.deleted || (!read.seen && domPostGone(run.nav.win));
    const account = { id: prev.authorId || '', handle: prev.handle || t.handle || '', name: prev.authorName || '' };
    if (deleted) {
      const rec = clone(prev);
      rec.done = true;
      rec.doneReason = 'deleted';
      seriesMap[t.key] = rec;
      saveSeries();
      emitAll([{ type: 'post_deleted', account, title: 'Tracked post was deleted', text: rec.text ? clip(rec.text, 200) : `Post ${t.id} is gone.`, url: postUrl(Object.assign({}, t, { handle: account.handle })), data: { postId: t.id, samples: rec.samples.length, last: rec.samples[rec.samples.length - 1] || null } }]);
      st.state = 'deleted';
      st.error = '';
      return 'ok';
    }
    if (!read.node) { st.state = 'error'; st.error = res.timedOut ? 'X sent no post data in time' : 'No post data'; return 'error'; }

    const post = normalizeTweet(read.node);
    const base = Object.assign(clone(prev), {
      handle: post.authorHandle || prev.handle, authorId: post.authorId || prev.authorId, authorName: post.authorName || prev.authorName,
      text: post.text || prev.text, createdAt: post.createdAt || prev.createdAt,
    });
    // Contract addresses in the post (text, links, quoted post), shown next to the chart.
    if (!base.cas) base.cas = detectAddresses(tweetAddressParts(post)).map((a) => ({ address: a.address, chain: a.chain, pumpfun: a.pumpfun, source: a.source }));
    if (post.authorHandle && t.handle !== post.authorHandle) { t.handle = post.authorHandle; saveTargets(); refreshTargetsArea(); }
    const sample = Object.assign({ ts: nowIso() }, metricsOf(read.node));
    const out = analyseSample({ rec: base, sample, settings });
    const acct = { id: out.rec.authorId, handle: out.rec.handle, name: out.rec.authorName };
    const url = postUrl(out.rec);
    const events = out.events.map((e) => Object.assign({ account: acct, url }, e, { data: Object.assign({ postId: t.id, note: t.note || '' }, e.data) }));
    const maxMs = Math.max(1, Number(settings.maxHours) || 48) * 3600000;
    if (Date.now() - Date.parse(out.rec.firstSampled) >= maxMs) {
      out.rec.done = true;
      out.rec.doneReason = 'time limit';
      events.push({ type: 'tracking_done', account: acct, url, title: 'Stopped tracking', text: `${settings.maxHours} hours reached. Final: ${METRICS.map((m) => `${fmtNum(sample[m])} ${m}`).join(', ')}.`, data: { postId: t.id, final: sample } });
    }
    seriesMap[t.key] = out.rec;
    saveSeries();
    emitAll(events);
    if (ui.selected === t.key || !ui.selected) { if (!ui.selected) ui.selected = t.key; renderChart(); }
    st.state = 'ok';
    st.error = '';
    return 'ok';
  }

  async function loop(token) {
    const alive = () => run.running && run.token === token;
    while (alive()) {
      const now = Date.now();
      const active = targets.filter((t) => t.enabled && !isDone(t));
      if (!active.length) { run.phase = 'nothing to sample'; run.nextAt = 0; await sleep(5000); continue; }
      const list = active.filter((t) => (due[t.key] || 0) <= now).sort((a, b) => (due[a.key] || 0) - (due[b.key] || 0));
      if (!list.length) {
        const next = Math.min(...active.map((t) => due[t.key] || 0));
        run.phase = 'waiting for the next sample';
        run.nextAt = next;
        await sleep(Math.min(Math.max(1000, next - now), 30000));
        continue;
      }
      // Fresh counts: X's app may answer a post it already showed from its cache.
      if (run.usedSinceReload && run.nav.mode === 'frame') {
        run.phase = 'refreshing frame';
        try { await run.nav.reload(); } catch (e) { if (alive()) { warn(e.message); stop(); } return; }
        if (!alive()) return;
        run.usedSinceReload = false;
        if (run.nav.mode === 'tab') run.modeNote = TAB_NOTE;
      }
      run.rounds++;
      let clean = true;
      for (const t of list) {
        if (!alive()) return;
        if (!targets.includes(t) || !t.enabled || isDone(t)) continue;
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
          warn(`post ${t.id}:`, e);
        }
        if (!alive()) return;
        run.usedSinceReload = true;
        if (result === 'ratelimited') {
          clean = false;
          const waitMs = Math.min(settings.maxBackoffMinutes * 60000, settings.baseBackoffSeconds * 1000 * Math.pow(2, run.backoffLevel));
          run.backoffLevel++;
          run.phase = `rate limited, waiting ${Math.round(waitMs / 1000)}s`;
          run.nextAt = Date.now() + waitMs;
          warn(`X is rate limiting. Waiting ${Math.round(waitMs / 1000)} s before going on.`);
          await sleep(waitMs);
          break; // start a new round: due times are worked out again
        }
        due[t.key] = Date.now() + withJitter(Math.max(1, Number(settings.sampleMinutes) || 5) * 60, settings.jitterSeconds);
        run.phase = 'waiting between posts';
        const pause = withJitter(settings.targetDelaySeconds, settings.jitterSeconds / 4);
        run.nextAt = Date.now() + pause;
        await sleep(pause);
      }
      if (clean) run.backoffLevel = 0;
    }
  }

  // ==========================================================================
  // 14. CONSOLE API, start / stop
  // ==========================================================================

  async function start() {
    if (run.running) return;
    if (!targets.some((t) => t.enabled && !isDone(t))) { alert('Add at least one post to the list and click Save list first.'); return; }
    hub.prime();
    if (settings.desktop) hub.requestDesktopPermission();
    run.running = true;
    run.modeNote = '';
    run.usedSinceReload = false;
    const token = ++run.token;
    run.phase = 'loading hidden frame';
    renderStatus();
    run.nav = createNavigator({
      mode: settings.mode,
      startPath: '/home',
      onModeChange: (mode, reason) => {
        log(`Mode: ${mode}. ${reason}`);
        if (mode === 'tab') {
          run.modeNote = TAB_NOTE;
          if (ui.els.toasts) showToast({ severity: 'notable', account: { handle: SCRIPT_ID }, title: 'Tab mode', text: `${reason} This tab is now dedicated to sampling.`, url: '' });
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
    log(`Tracking ${targets.filter((t) => t.enabled && !isDone(t)).length} posts, one sample every ${settings.sampleMinutes} min.`);
    loop(token).catch((e) => { warn('sampling loop stopped', e); stop(); });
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
    saveSeries();
    renderStatus();
    log('Stopped.');
  }

  function destroy() {
    stop();
    hub.destroy();
    clearInterval(ui.ticker);
    if (ui.cleanupDrag) ui.cleanupDrag();
    if (ui.host) ui.host.remove();
    if (window.XActions && window.XActions.postVelocityWatch === api) delete window.XActions.postVelocityWatch;
    log('Closed. Your list, samples and event log stay saved in this browser.');
  }

  function add(link, note) {
    const p = parsePostLine(String(link || '') + (note ? '  # ' + note : ''));
    if (!p) { warn('Not a post link or id:', link); return false; }
    if (targets.some((t) => t.id === p.id)) { warn(`Post ${p.id} is already on the list.`); return false; }
    targets = mergePosts(targets, targets.concat([p]));
    saveTargets();
    refreshTargetsArea();
    renderStatus();
    renderChart();
    wakeAll();
    return true;
  }

  function findTarget(link) {
    const p = parsePostLine(String(link || ''));
    return p ? targets.find((t) => t.id === p.id) : null;
  }

  function remove(link) {
    const t = findTarget(link);
    if (!t) return false;
    targets = targets.filter((x) => x !== t);
    saveTargets();
    pruneSeries();
    refreshTargetsArea();
    renderStatus();
    renderChart();
    return true;
  }

  const api = {
    start,
    stop,
    destroy,
    add,
    remove,
    series: (link) => { const t = findTarget(link); return t && seriesMap[t.key] ? clone(seriesMap[t.key]) : null; },
    rates: (link, metric) => { const t = findTarget(link); return t && seriesMap[t.key] ? rateSeries(seriesMap[t.key].samples, METRICS.includes(metric) ? metric : 'likes') : []; },
    events: () => hub.log.slice(),
    export: (format) => (format === 'events-csv' ? exportEvents('csv') : format === 'events-json' ? exportEvents('json') : exportSeries(format === 'csv' ? 'csv' : 'json')),
    targets: () => clone(targets),
    status: () => ({ running: run.running, mode: run.nav ? run.nav.mode : null, rounds: run.rounds, phase: run.phase, targets: targets.map((t) => Object.assign({ id: t.id, handle: t.handle, done: isDone(t) }, status[t.key] || {})) }),
    connectRelay: () => hub.relay.connect(),
    analyseSample,
    rateSeries,
    settings: () => clone(settings),
    version: SCRIPT_VERSION,
  };
  window.XActions = window.XActions || {};
  window.XActions.postVelocityWatch = api;

  buildPanel();
  log(`Ready. ${targets.length} posts on the list. Click Start in the panel, or run XActions.postVelocityWatch.start().`);
  if (settings.autoStart && targets.some((t) => t.enabled && !isDone(t))) start();
})();
