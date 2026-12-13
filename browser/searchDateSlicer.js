// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🗓️ Search Date Slicer
 * ============================================================
 *
 * @name        searchDateSlicer.js
 * @description Get every result of an X search, past the result cap, by walking the query
 *              window by window with since/until dates and collecting each window to the end.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com/search and run your search, e.g. `from:someone keyword`
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. A panel opens with the query taken from the address bar. Set a date
 *    range (or leave "Oldest date" empty to keep going back until results
 *    run out) and press Start.
 * 5. The script opens the Latest tab for one window at a time, for example
 *    `keyword since:2025-03-01 until:2025-03-02`, scrolls it until X sends
 *    nothing more, then moves one window older. Results are read from X's own
 *    SearchTimeline responses: full text of long posts, exact counts, media.
 * 6. Pause any time. The job and the posts are saved in this browser, so a
 *    reload is fine: paste the script again and press Resume.
 * 7. Export JSON, CSV or Markdown from the panel, or from the console:
 *    XActions.searchDateSlicer.export('csv')
 *
 * WHY WINDOWS
 * X stops a search after a few hundred results. A narrow date range is a new
 * search with its own limit, so walking many small windows reaches results a
 * single search never shows. If one window still looks cut off (many posts
 * and the oldest one is far from the window start), the rest of that window
 * is searched again as a smaller window, and later windows are halved, then
 * grow back once they come back small.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * query            Search to slice. Empty = the `q` of the current x.com/search URL.
 * since            Oldest date to reach, YYYY-MM-DD (inclusive). Empty = keep going
 *                  back until `maxEmptyWindows` windows in a row come back empty.
 * until            Newest date, YYYY-MM-DD (exclusive). Empty = tomorrow (UTC).
 * windowDays       Window size in days, using since:/until: dates.
 * windowHours      If above 0, use windows of this many hours with since_time:/until_time:
 *                  (unix seconds). Use this for busy queries.
 * adaptiveSplit    Search a cut-off window again in smaller pieces.
 * splitAtCount     A window with at least this many posts whose oldest post is far from
 *                  the window start is treated as cut off.
 * minWindowMinutes Smallest window the splitter will use.
 * growOnEmpty      Double the window after an empty one (up to maxWindowDays), so sparse
 *                  queries move fast.
 * maxWindowDays    Largest window when growing.
 * maxEmptyWindows  With no `since`, stop after this many empty windows in a row.
 * scrollDelay      ms to wait after each scroll (plus random jitter).
 * stallScrolls     Scrolls with nothing new before a window counts as finished.
 * navTimeoutMs     How long to wait for X to answer a new window.
 * backoffBaseMs    First wait after a rate limit; doubles each time, up to backoffMaxMs.
 * backoffMaxMs     Longest single wait after a rate limit.
 */

(() => {
  'use strict';

  const CONFIG = {
    query: '',              // empty = take q from the current x.com/search URL
    since: '',              // oldest date YYYY-MM-DD (inclusive); empty = until results run out
    until: '',              // newest date YYYY-MM-DD (exclusive); empty = tomorrow UTC
    windowDays: 1,          // window size in days (since:/until:)
    windowHours: 0,         // > 0 = hour windows with since_time:/until_time:
    adaptiveSplit: true,    // re-search cut-off windows in smaller pieces
    splitAtCount: 300,      // posts in one window that suggest X cut it off
    minWindowMinutes: 30,   // smallest window the splitter uses
    growOnEmpty: true,      // double the window after an empty one
    maxWindowDays: 32,      // cap when growing
    maxEmptyWindows: 12,    // with no since: stop after this many empty windows in a row
    scrollDelay: 1600,      // ms after each scroll (plus jitter)
    stallScrolls: 4,        // scrolls with nothing new = window finished
    navTimeoutMs: 15000,    // wait for the first response of a window
    backoffBaseMs: 60000,   // first wait after a rate limit
    backoffMaxMs: 900000,   // longest wait after a rate limit (15 min)
  };

  const ID = 'searchDateSlicer';
  const LS_JOB = 'xactions.' + ID + '.job';
  const LS_UI = 'xactions.' + ID + '.ui';
  const DB_NAME = 'xactions-' + ID;
  const DAY = 86400;
  const X_LAUNCH_SEC = Date.UTC(2006, 2, 21) / 1000;
  const TZ_PAD = 14 * 3600; // since:/until: day edges may follow the account's time zone

  const prev = window.XActions && window.XActions[ID];
  if (prev && typeof prev.destroy === 'function') { try { prev.destroy(); } catch (e) { /* ignore */ } }

  // ==========================================
  // SMALL UTILITIES
  // ==========================================

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const jitter = (ms) => ms + Math.floor(Math.random() * Math.max(200, ms * 0.3));
  const today = () => new Date().toISOString().slice(0, 10);
  const fmtInt = (n) => Number(n || 0).toLocaleString();

  function fmtDuration(ms) {
    if (!Number.isFinite(ms) || ms < 0) return '?';
    const s = Math.round(ms / 1000);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (h > 0) return h + 'h ' + m + 'm';
    if (m > 0) return m + 'm ' + (s % 60) + 's';
    return s + 's';
  }

  function dateToSec(str) {
    const m = String(str || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return null;
    return Date.UTC(+m[1], +m[2] - 1, +m[3]) / 1000;
  }

  const secToDate = (sec) => new Date(sec * 1000).toISOString().slice(0, 10);
  const secToIso = (sec) => new Date(sec * 1000).toISOString().replace('.000Z', 'Z');
  const floorDay = (sec) => Math.floor(sec / DAY) * DAY;

  function csvCell(v) {
    let s = v === null || v === undefined ? '' : String(v);
    if (/^[=+\-@]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }

  function download(content, ext, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'xactions-' + ID + '-' + today() + '.' + ext;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  function lsGet(key, fallback) {
    try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : fallback; } catch (e) { return fallback; }
  }

  function lsSet(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch (e) {
      log('⚠️ Could not save progress to localStorage (' + (e && e.name) + ').');
      return false;
    }
  }

  // ==========================================
  // QUERY HELPERS
  // ==========================================

  const DATE_OP_RE = /(?:^|\s)-?(?:since|until|since_time|until_time|since_id|max_id):\S+/gi;

  /** The query without date operators, plus any since/until it carried. */
  function splitQuery(q) {
    const text = String(q || '');
    const since = (text.match(/(?:^|\s)since:(\d{4}-\d{2}-\d{2})/i) || [])[1] || '';
    const until = (text.match(/(?:^|\s)until:(\d{4}-\d{2}-\d{2})/i) || [])[1] || '';
    const base = text.replace(DATE_OP_RE, ' ').replace(/\s+/g, ' ').trim();
    return { base, since, until };
  }

  function windowQuery(base, win) {
    if (win.mode === 'day') return base + ' since:' + secToDate(win.start) + ' until:' + secToDate(win.end);
    return base + ' since_time:' + win.start + ' until_time:' + win.end;
  }

  function windowLabel(win) {
    if (win.mode === 'day') {
      const days = Math.round((win.end - win.start) / DAY);
      return secToDate(win.start) + (days > 1 ? ' to ' + secToDate(win.end - DAY) : '');
    }
    return secToIso(win.start).replace('T', ' ').slice(0, 16) + ' to ' + secToIso(win.end).replace('T', ' ').slice(0, 16) + ' UTC';
  }

  const normQ = (q) => String(q || '').replace(/\s+/g, ' ').trim().toLowerCase();

  // ==========================================
  // TWEET PARSING (from X's GraphQL JSON)
  // ==========================================

  function countOrNull(...values) {
    for (const v of values) if (typeof v === 'number' && Number.isFinite(v)) return v;
    return null;
  }

  function userFromResult(userResult) {
    const u = (userResult && (userResult.result || userResult)) || null;
    if (!u) return { id: '', handle: '', name: '', verified: false, followers: null, following: null };
    const legacy = u.legacy || {};
    const core = u.core || {};
    const counts = u.relationship_counts || {};
    return {
      id: u.rest_id || '',
      handle: core.screen_name || legacy.screen_name || '',
      name: core.name || legacy.name || '',
      verified: !!(u.is_blue_verified || (u.verification && u.verification.verified) || legacy.verified),
      followers: countOrNull(legacy.followers_count, counts.followers),
      following: countOrNull(legacy.friends_count, counts.following),
    };
  }

  function tweetNode(result) {
    if (!result) return null;
    const node = result.__typename === 'TweetWithVisibilityResults' ? result.tweet : result;
    return node && node.rest_id && node.legacy ? node : null;
  }

  /** Tweet nodes of a payload; skips ads, stops at each tweet (quotes are read inside it). */
  function collectTweetNodes(node, out) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const item of node) collectTweetNodes(item, out); return; }
    if (typeof node.entryId === 'string' && node.entryId.includes('promoted')) return;
    const candidate = node.__typename === 'TweetWithVisibilityResults' ? node.tweet : node;
    if (candidate && candidate.rest_id && candidate.legacy && typeof candidate.legacy.full_text === 'string') {
      out.push(candidate);
      return;
    }
    for (const key of Object.keys(node)) collectTweetNodes(node[key], out);
  }

  function parseTweet(raw, nested) {
    const legacy = raw.legacy || {};
    const author = userFromResult(raw.core && raw.core.user_results);
    const note = raw.note_tweet && raw.note_tweet.note_tweet_results && raw.note_tweet.note_tweet_results.result;
    const text = (note && note.text) || legacy.full_text || '';
    const mediaList = (legacy.extended_entities && legacy.extended_entities.media) || (legacy.entities && legacy.entities.media) || [];
    const media = mediaList.map((m) => {
      const entry = { type: m.type, url: m.media_url_https || m.url || '' };
      if (m.video_info && Array.isArray(m.video_info.variants)) {
        const best = m.video_info.variants
          .filter((v) => v.content_type === 'video/mp4')
          .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0];
        if (best) entry.videoUrl = best.url;
        if (typeof m.video_info.duration_millis === 'number') entry.durationMs = m.video_info.duration_millis;
      }
      return entry;
    });
    const urls = ((note && note.entity_set && note.entity_set.urls) || (legacy.entities && legacy.entities.urls) || [])
      .map((u) => u.expanded_url || u.url).filter(Boolean);
    const rt = tweetNode(legacy.retweeted_status_result && legacy.retweeted_status_result.result);
    const qt = nested ? null : tweetNode(raw.quoted_status_result && raw.quoted_status_result.result);
    const quoted = qt ? parseTweet(qt, true) : null;
    const retweetOf = rt ? parseTweet(rt, true) : null;
    return {
      id: raw.rest_id,
      url: 'https://x.com/' + (author.handle || 'i') + '/status/' + raw.rest_id,
      createdAt: legacy.created_at ? new Date(legacy.created_at).toISOString() : null,
      author,
      text,
      lang: legacy.lang || '',
      conversationId: legacy.conversation_id_str || '',
      inReplyTo: legacy.in_reply_to_status_id_str
        ? { id: legacy.in_reply_to_status_id_str, handle: legacy.in_reply_to_screen_name || '' }
        : null,
      metrics: {
        likes: legacy.favorite_count || 0,
        retweets: legacy.retweet_count || 0,
        replies: legacy.reply_count || 0,
        quotes: legacy.quote_count || 0,
        bookmarks: legacy.bookmark_count || 0,
        views: raw.views && raw.views.count ? parseInt(raw.views.count, 10) : null,
      },
      media,
      hashtags: ((legacy.entities && legacy.entities.hashtags) || []).map((h) => h.text),
      mentions: ((legacy.entities && legacy.entities.user_mentions) || []).map((m) => m.screen_name),
      urls,
      isReply: !!legacy.in_reply_to_status_id_str,
      isQuote: !!legacy.is_quote_status,
      isRetweet: !!retweetOf,
      quoted: quoted ? { id: quoted.id, url: quoted.url, author: quoted.author.handle, text: quoted.text, createdAt: quoted.createdAt } : null,
      retweetOf: retweetOf ? { id: retweetOf.id, url: retweetOf.url, author: retweetOf.author.handle } : null,
    };
  }

  // ==========================================
  // STORAGE (IndexedDB for posts, localStorage for the job)
  // ==========================================

  let dbPromise = null;

  function db() {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => req.result.createObjectStore('tweets', { keyPath: 'id' });
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    return dbPromise;
  }

  async function dbPut(records) {
    if (!records.length) return;
    try {
      const d = await db();
      await new Promise((resolve, reject) => {
        const tx = d.transaction('tweets', 'readwrite');
        const st = tx.objectStore('tweets');
        for (const r of records) st.put(r);
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    } catch (e) { log('⚠️ Could not save posts to IndexedDB: ' + (e && e.message)); }
  }

  async function dbAll() {
    try {
      const d = await db();
      return await new Promise((resolve, reject) => {
        const req = d.transaction('tweets', 'readonly').objectStore('tweets').getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(req.error);
      });
    } catch (e) { return []; }
  }

  async function dbClear() {
    try {
      const d = await db();
      await new Promise((resolve) => {
        const tx = d.transaction('tweets', 'readwrite');
        tx.objectStore('tweets').clear();
        tx.oncomplete = resolve;
        tx.onerror = resolve;
      });
    } catch (e) { /* ignore */ }
  }

  // ==========================================
  // STATE
  // ==========================================

  /** id -> post record */
  const store = new Map();
  let pendingWrites = [];

  /** The job is everything needed to continue after a reload. */
  let job = lsGet(LS_JOB, null);

  const rt = {
    running: false,
    paused: false,
    stopRequested: false,
    destroyed: false,
    current: null,         // the window being collected right now
    rateLimitedAt: 0,
    backoffLevel: 0,
    status: 'idle',
    eta: '',
    lastResponseAt: 0,
  };

  function saveJob() { if (job) lsSet(LS_JOB, job); }

  async function flushWrites() {
    const batch = pendingWrites;
    pendingWrites = [];
    await dbPut(batch);
  }

  // ==========================================
  // NETWORK TAP (reads X's own responses, never alters them)
  // ==========================================

  const origFetch = window.fetch;
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;

  function opName(url) {
    const m = String(url || '').match(/\/i\/api\/graphql\/[^/]+\/([A-Za-z0-9_]+)/);
    return m ? m[1] : '';
  }

  function readVariables(url, body) {
    try {
      const v = new URL(url, location.origin).searchParams.get('variables');
      if (v) return JSON.parse(v);
    } catch (e) { /* fall through */ }
    try {
      if (typeof body === 'string' && body.startsWith('{')) return JSON.parse(body).variables || null;
    } catch (e) { /* ignore */ }
    return null;
  }

  function installTap() {
    window.fetch = async function (...args) {
      const res = await origFetch.apply(this, args);
      try {
        const input = args[0];
        const url = typeof input === 'string' ? input : (input && input.url) || '';
        const op = opName(url);
        if (op) {
          const body = args[1] && typeof args[1].body === 'string' ? args[1].body : null;
          const status = res.status;
          res.clone().json().then((json) => onResponse(op, url, body, status, json)).catch(() => {
            if (status === 429) onResponse(op, url, body, status, null);
          });
        }
      } catch (e) { /* never break X's own fetch */ }
      return res;
    };
    XMLHttpRequest.prototype.open = function (method, url, ...rest) {
      this.__xaUrl = String(url || '');
      return origOpen.call(this, method, url, ...rest);
    };
    XMLHttpRequest.prototype.send = function (body) {
      const op = opName(this.__xaUrl);
      if (op) {
        const url = this.__xaUrl;
        this.addEventListener('load', () => {
          let json = null;
          try { json = JSON.parse(this.responseText); } catch (e) { /* not JSON */ }
          onResponse(op, url, typeof body === 'string' ? body : null, this.status, json);
        });
      }
      return origSend.call(this, body);
    };
  }

  function removeTap() {
    window.fetch = origFetch;
    XMLHttpRequest.prototype.open = origOpen;
    XMLHttpRequest.prototype.send = origSend;
  }

  function onResponse(op, url, body, status, json) {
    if (rt.destroyed) return;
    if (status === 429 || (json && Array.isArray(json.errors) && json.errors.some((e) => /rate limit/i.test(e && e.message)))) {
      rt.rateLimitedAt = Date.now();
      return;
    }
    if (op !== 'SearchTimeline' || !json) return;
    const cur = rt.current;
    if (!cur) return;
    const vars = readVariables(url, body);
    if (vars && vars.rawQuery && normQ(vars.rawQuery) !== normQ(cur.query)) return; // a stray response
    const nodes = [];
    try { collectTweetNodes(json, nodes); } catch (e) { return; }
    cur.responses++;
    rt.lastResponseAt = Date.now();
    let fresh = 0;
    for (const node of nodes) {
      try {
        const rec = parseTweet(node, false);
        if (!rec.id) continue;
        const t = rec.createdAt ? Date.parse(rec.createdAt) / 1000 : null;
        if (!cur.ids.has(rec.id)) {
          cur.ids.add(rec.id);
          fresh++;
          if (t !== null && (cur.oldestSec === null || t < cur.oldestSec)) cur.oldestSec = Math.floor(t);
        }
        if (!store.has(rec.id)) {
          rec.window = cur.label;
          rec.capturedAt = new Date().toISOString();
          store.set(rec.id, rec);
          pendingWrites.push(rec);
          cur.newPosts++;
        }
      } catch (e) { /* skip one malformed post */ }
    }
    cur.lastEmpty = fresh === 0;
    if (fresh === 0) cur.emptyResponses++;
    else cur.lastFreshAt = Date.now();
    renderStats();
  }

  // ==========================================
  // PAGE HELPERS
  // ==========================================

  function navigate(path) {
    history.pushState({}, '', path);
    window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
  }

  function searchPath(q, variant) {
    return '/search?q=' + encodeURIComponent(q) + '&src=' + (variant ? 'recent_search_click' : 'typed_query') + '&f=live';
  }

  /** X's own "Retry" button or rate-limit toast: read only, never clicked. */
  function pageShowsRateLimit() {
    const toast = document.querySelector('[data-testid="toast"]');
    if (toast && /rate limit|try again later/i.test(toast.textContent || '')) return true;
    const primary = document.querySelector('[data-testid="primaryColumn"]') || document.body;
    return Array.from(primary.querySelectorAll('button, [role="button"]'))
      .some((b) => !(host && host.contains(b)) && /^(retry|try again)$/i.test((b.textContent || '').trim()));
  }

  function pageShowsNoResults() {
    return !!document.querySelector('[data-testid="primaryColumn"] [data-testid="emptyState"]');
  }

  async function waitFor(check, timeoutMs) {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      if (rt.destroyed || rt.stopRequested || rt.paused) return false;
      if (check()) return true;
      await sleep(200);
    }
    return !!check();
  }

  async function rateLimitWait(reason) {
    const wait = Math.min(CONFIG.backoffMaxMs, CONFIG.backoffBaseMs * Math.pow(2, rt.backoffLevel));
    rt.backoffLevel++;
    log('⏳ ' + reason + '. Waiting ' + fmtDuration(wait) + ' before trying this window again.');
    const until = Date.now() + wait;
    while (Date.now() < until) {
      if (rt.destroyed || rt.stopRequested || rt.paused) return;
      setStatus('rate limited, retry in ' + fmtDuration(until - Date.now()));
      await sleep(1000);
    }
    rt.rateLimitedAt = 0;
  }

  // ==========================================
  // WINDOW ENGINE
  // ==========================================

  function newJob(opts) {
    const parts = splitQuery(opts.query);
    const sinceSec = dateToSec(opts.since || parts.since);
    const untilSec = dateToSec(opts.until || parts.until) || floorDay(Date.now() / 1000) + DAY;
    const hours = Number(opts.windowHours) || 0;
    const mode = hours > 0 ? 'time' : 'day';
    const size = mode === 'time' ? Math.max(60, Math.round(hours * 3600)) : Math.max(1, Math.round(Number(opts.windowDays) || 1)) * DAY;
    return {
      v: 1,
      query: parts.base,
      sinceSec,
      floorSec: sinceSec !== null ? sinceSec : X_LAUNCH_SEC,
      untilSec,
      mode,
      baseSize: size,
      size,
      cursorEnd: untilSec,
      pending: null,
      emptyStreak: 0,
      windowsDone: 0,
      windowLog: [],
      status: 'running',
      createdAt: new Date().toISOString(),
      elapsedMs: 0,
      finishedReason: '',
      splitAtCount: Math.max(20, Number(opts.splitAtCount) || CONFIG.splitAtCount),
      adaptiveSplit: opts.adaptiveSplit !== false,
    };
  }

  /** The next window to collect, or null when the range is done. */
  function nextWindow() {
    if (job.pending) return job.pending;
    if (job.cursorEnd <= job.floorSec) return null;
    let start = Math.max(job.floorSec, job.cursorEnd - job.size);
    if (job.mode === 'day') start = Math.max(floorDay(job.floorSec), floorDay(start));
    if (start >= job.cursorEnd) start = job.cursorEnd - (job.mode === 'day' ? DAY : 60);
    return { start, end: job.cursorEnd, mode: job.mode, resumeEnd: start };
  }

  async function collectWindow(win) {
    const query = windowQuery(job.query, win);
    const cur = {
      query,
      label: windowLabel(win),
      ids: new Set(),
      newPosts: 0,
      oldestSec: null,
      responses: 0,
      emptyResponses: 0,
      lastEmpty: false,
      renavAt: -1,          // response count when the window was reopened after a rate limit
      lastFreshAt: Date.now(),
      startedAt: Date.now(),
    };
    rt.current = cur;
    renderStats();
    log('🔎 ' + cur.label + '  (' + query + ')');

    let attempt = 0;
    for (;;) {
      navigate(searchPath(query, attempt % 2 === 1));
      window.scrollTo(0, 0);
      const answered = await waitFor(() => cur.responses > 0 || rt.rateLimitedAt > 0 || pageShowsNoResults(), CONFIG.navTimeoutMs);
      if (rt.stopRequested || rt.paused || rt.destroyed) return { interrupted: true, cur };
      if (rt.rateLimitedAt > 0 || (!answered && pageShowsRateLimit())) {
        await rateLimitWait('X answered with a rate limit');
        if (rt.stopRequested || rt.paused || rt.destroyed) return { interrupted: true, cur };
        continue;
      }
      if (cur.responses > 0 || pageShowsNoResults()) break;
      attempt++;
      if (attempt >= 3) return { failed: true, cur };
      log('… No answer from X for this window yet, opening it again.');
    }

    let stalls = 0;
    while (stalls < CONFIG.stallScrolls) {
      if (rt.stopRequested || rt.paused || rt.destroyed) return { interrupted: true, cur };
      if (pageShowsNoResults() && cur.ids.size === 0) break;
      // X ends a search with a page that holds no new posts. After reopening a
      // window the first page repeats posts already seen, so it does not count.
      if (cur.lastEmpty && cur.responses > cur.renavAt + 1) break;
      const seenBefore = cur.ids.size;
      const responsesBefore = cur.responses;
      window.scrollTo(0, document.documentElement.scrollHeight);
      await waitFor(() => cur.responses > responsesBefore || rt.rateLimitedAt > 0, jitter(CONFIG.scrollDelay) + 2500);
      if (rt.rateLimitedAt > 0 || pageShowsRateLimit()) {
        await rateLimitWait('Rate limit while scrolling');
        if (rt.stopRequested || rt.paused || rt.destroyed) return { interrupted: true, cur };
        // Reopen the same window; posts already captured are skipped
        cur.renavAt = cur.responses;
        cur.lastEmpty = false;
        navigate(searchPath(query, true));
        window.scrollTo(0, 0);
        await waitFor(() => cur.responses > responsesBefore, CONFIG.navTimeoutMs);
        stalls = 0;
        continue;
      }
      if (cur.ids.size > seenBefore) stalls = 0;
      else stalls++;
      await sleep(jitter(Math.round(CONFIG.scrollDelay / 3)));
      if (pendingWrites.length >= 50) await flushWrites();
    }
    await flushWrites();
    return { cur };
  }

  function updateEta(msPerWindow) {
    if (!job || job.sinceSec === null) { rt.eta = 'until results run out'; return; }
    const remaining = Math.max(0, job.cursorEnd - job.floorSec);
    const windowsLeft = Math.ceil(remaining / Math.max(60, job.size)) + (job.pending ? 1 : 0);
    rt.eta = fmtDuration(windowsLeft * msPerWindow) + ' (' + windowsLeft + ' windows)';
  }

  async function runLoop() {
    if (rt.running) return;
    rt.running = true;
    rt.stopRequested = false;
    rt.paused = false;
    job.status = 'running';
    saveJob();
    const minWin = Math.max(60, CONFIG.minWindowMinutes * 60);
    const splitAt = Math.max(20, job.splitAtCount || CONFIG.splitAtCount);
    const maxWin = Math.max(DAY, CONFIG.maxWindowDays * DAY);
    let failures = 0;
    let tick = Date.now();
    const durations = [];

    try {
      for (;;) {
        if (rt.destroyed || rt.stopRequested || rt.paused) break;
        const win = nextWindow();
        if (!win) { finish('Reached the oldest date of the range.'); break; }
        setStatus('collecting ' + windowLabel(win));
        const result = await collectWindow(win);
        const now = Date.now();
        job.elapsedMs += now - tick;
        tick = now;
        if (result.interrupted) break;
        if (result.failed) {
          failures++;
          log('⚠️ X did not load this window (' + failures + ' in a row).');
          if (failures >= 2) {
            pause('X stopped loading search results. Reload the page, paste the script again and press Resume.');
            break;
          }
          continue;
        }
        failures = 0;
        rt.backoffLevel = 0;
        const cur = result.cur;
        const count = cur.ids.size;
        const span = win.end - win.start;
        durations.push(now - cur.startedAt);
        if (durations.length > 20) durations.shift();

        const cutOff = job.adaptiveSplit && count >= splitAt && cur.oldestSec !== null &&
          cur.oldestSec - win.start > span * 0.1 && cur.oldestSec + 1 < win.end && span > minWin;

        job.windowsDone++;
        job.windowLog.push({ window: cur.label, query: cur.query, posts: count, newPosts: cur.newPosts, cutOff, at: new Date().toISOString() });
        if (job.windowLog.length > 3000) job.windowLog.splice(0, job.windowLog.length - 3000);

        if (cutOff) {
          // Search the rest of this window again, starting at the oldest post X gave us
          const start = win.mode === 'day' ? win.start - TZ_PAD : win.start;
          job.pending = { start, end: cur.oldestSec + 1, mode: 'time', resumeEnd: win.resumeEnd };
          log('✂️ ' + cur.label + ' looks cut off at ' + count + ' posts. Searching the rest of it as a smaller window.');
          job.size = Math.max(minWin, Math.floor(job.size / 2));
          if (job.mode === 'day' && job.size < DAY) {
            job.mode = 'time';
            job.size = DAY / 2;
            log('✂️ Windows are now shorter than a day; switching to since_time/until_time.');
          }
        } else {
          const wasPending = !!job.pending;
          job.cursorEnd = wasPending ? job.pending.resumeEnd : win.start;
          job.pending = null;
          if (count === 0) {
            job.emptyStreak++;
            if (CONFIG.growOnEmpty) job.size = Math.min(Math.max(job.baseSize, maxWin), job.size * 2);
          } else {
            job.emptyStreak = 0;
            // Grow back after a split once windows come back small; shrink a grown window once it gets busy
            if (job.size < job.baseSize && count < splitAt / 4) job.size = Math.min(job.baseSize, job.size * 2);
            if (job.size > job.baseSize && count >= splitAt / 2) job.size = Math.max(job.baseSize, Math.floor(job.size / 2));
          }
          if (job.mode === 'day') job.size = Math.max(DAY, Math.round(job.size / DAY) * DAY);
          log('✅ ' + cur.label + ': ' + count + ' posts (' + cur.newPosts + ' new). Total ' + fmtInt(store.size) + '.');
          if (job.sinceSec === null && job.emptyStreak >= CONFIG.maxEmptyWindows) {
            saveJob();
            finish('Nothing found in the last ' + job.emptyStreak + ' windows (back to ' + secToDate(job.cursorEnd) + '). Set "Oldest date" to go further.');
            break;
          }
        }
        const avg = durations.reduce((a, b) => a + b, 0) / durations.length;
        updateEta(avg);
        saveJob();
        renderStats();
      }
    } finally {
      await flushWrites();
      rt.running = false;
      rt.current = null;
      saveJob();
      renderStats();
    }
  }

  function finish(reason) {
    job.status = 'done';
    job.finishedReason = reason;
    saveJob();
    setStatus('done');
    log('🏁 ' + reason + ' ' + fmtInt(store.size) + ' posts collected.');
    updateButtons();
  }

  function pause(reason) {
    rt.paused = true;
    if (job) { job.status = 'paused'; saveJob(); }
    setStatus('paused');
    if (reason) log('⏸️ ' + reason);
    updateButtons();
  }

  // ==========================================
  // PUBLIC ACTIONS
  // ==========================================

  async function start(overrides) {
    if (rt.running) { log('Already running.'); return; }
    const opts = Object.assign({}, CONFIG, readForm(), overrides || {});
    const parts = splitQuery(opts.query);
    if (!parts.base) { log('⚠️ Enter a search query first.'); return; }
    if (job && job.status !== 'done' && store.size > 0 && !confirm('Start a new job? The saved job and its ' + store.size + ' posts will be cleared.')) return;
    await clearData(true);
    job = newJob(opts);
    if (job.sinceSec !== null && job.sinceSec >= job.untilSec) { log('⚠️ "Oldest date" must be before "Newest date".'); job = null; return; }
    saveJob();
    log('▶️ New job: "' + job.query + '", ' + (job.mode === 'day' ? (job.size / DAY) + '-day' : (job.size / 3600) + '-hour') +
      ' windows from ' + secToDate(job.untilSec - 1) + ' back to ' + (job.sinceSec !== null ? secToDate(job.sinceSec) : 'the first empty stretch') + '.');
    updateButtons();
    runLoop();
  }

  async function resume() {
    if (rt.running) return;
    if (!job) { log('No saved job. Press Start.'); return; }
    if (job.status === 'done') { log('This job is finished. Export it, or press Start for a new one.'); return; }
    if (store.size === 0) await loadStored();
    log('▶️ Resuming at ' + (job.pending ? windowLabel(job.pending) : secToDate(job.cursorEnd - 1)) + ' with ' + fmtInt(store.size) + ' posts.');
    updateButtons();
    runLoop();
  }

  function stop() {
    rt.stopRequested = true;
    if (job && job.status !== 'done') { job.status = 'stopped'; saveJob(); }
    setStatus('stopped');
    log('⏹️ Stopped. Press Resume to continue the same job later.');
    updateButtons();
  }

  async function clearData(silent) {
    store.clear();
    pendingWrites = [];
    await dbClear();
    job = null;
    try { localStorage.removeItem(LS_JOB); } catch (e) { /* ignore */ }
    if (!silent) log('🗑️ Cleared the saved job and posts.');
    renderStats();
    updateButtons();
  }

  async function loadStored() {
    const rows = await dbAll();
    for (const r of rows) if (r && r.id) store.set(r.id, r);
    renderStats();
  }

  // ==========================================
  // EXPORTS
  // ==========================================

  function sortedPosts() {
    return Array.from(store.values()).sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
  }

  function buildJSON() {
    return JSON.stringify({
      script: ID,
      exportedAt: new Date().toISOString(),
      query: job ? job.query : '',
      range: job ? { since: job.sinceSec !== null ? secToDate(job.sinceSec) : null, until: secToDate(job.untilSec), reachedBackTo: secToIso(job.cursorEnd) } : null,
      status: job ? job.status : 'none',
      finishedReason: job ? job.finishedReason : '',
      windows: job ? job.windowLog : [],
      total: store.size,
      posts: sortedPosts(),
    }, null, 2);
  }

  const CSV_COLS = ['id', 'createdAt', 'author', 'authorName', 'authorFollowers', 'text', 'likes', 'retweets', 'replies', 'quotes',
    'bookmarks', 'views', 'lang', 'isReply', 'isQuote', 'replyToId', 'replyToHandle', 'conversationId', 'quotedId', 'quotedAuthor',
    'mediaTypes', 'mediaUrls', 'links', 'hashtags', 'mentions', 'window', 'url'];

  function buildCSV() {
    const rows = sortedPosts().map((p) => [
      p.id, p.createdAt, p.author.handle, p.author.name, p.author.followers, p.text,
      p.metrics.likes, p.metrics.retweets, p.metrics.replies, p.metrics.quotes, p.metrics.bookmarks, p.metrics.views,
      p.lang, p.isReply, p.isQuote, p.inReplyTo ? p.inReplyTo.id : '', p.inReplyTo ? p.inReplyTo.handle : '', p.conversationId,
      p.quoted ? p.quoted.id : '', p.quoted ? p.quoted.author : '',
      p.media.map((m) => m.type).join(' '), p.media.map((m) => m.videoUrl || m.url).join(' '),
      p.urls.join(' '), p.hashtags.join(' '), p.mentions.join(' '), p.window, p.url,
    ].map(csvCell).join(','));
    return [CSV_COLS.map(csvCell).join(','), ...rows].join('\r\n');
  }

  function buildMarkdown() {
    const posts = sortedPosts();
    let md = '# Search results: ' + (job ? job.query : '') + '\n\n';
    md += '- Exported: ' + new Date().toISOString() + '\n- Posts: ' + posts.length + '\n';
    if (job) md += '- Range: ' + (job.sinceSec !== null ? secToDate(job.sinceSec) : 'open') + ' to ' + secToDate(job.untilSec) + ' (reached ' + secToIso(job.cursorEnd) + ')\n- Windows searched: ' + job.windowsDone + '\n';
    md += '\n';
    let day = '';
    for (const p of posts) {
      const d = (p.createdAt || '').slice(0, 10);
      if (d !== day) { day = d; md += '## ' + (d || 'Unknown date') + '\n\n'; }
      md += '### @' + p.author.handle + ', ' + (p.createdAt || '') + '\n\n';
      md += p.text.split('\n').map((l) => '> ' + l).join('\n') + '\n\n';
      if (p.quoted) md += 'Quoting @' + p.quoted.author + ': ' + p.quoted.url + '\n\n';
      if (p.media.length) md += 'Media: ' + p.media.map((m) => m.videoUrl || m.url).join(', ') + '\n\n';
      md += 'Likes ' + fmtInt(p.metrics.likes) + ' | Reposts ' + fmtInt(p.metrics.retweets) + ' | Replies ' + fmtInt(p.metrics.replies) +
        ' | Views ' + (p.metrics.views === null ? 'n/a' : fmtInt(p.metrics.views)) + ' | [Open](' + p.url + ')\n\n';
    }
    return md;
  }

  function exportAs(format) {
    const f = String(format || 'json').toLowerCase();
    if (store.size === 0) { log('Nothing to export yet.'); return; }
    if (f === 'csv') download(buildCSV(), 'csv', 'text/csv;charset=utf-8');
    else if (f === 'md' || f === 'markdown') download(buildMarkdown(), 'md', 'text/markdown;charset=utf-8');
    else download(buildJSON(), 'json', 'application/json');
    log('💾 Exported ' + fmtInt(store.size) + ' posts as ' + f.toUpperCase() + '.');
  }

  // ==========================================
  // PANEL (Shadow DOM)
  // ==========================================

  let host = null;
  let root = null;
  const ui = {};

  function el(tag, props, children) {
    const node = document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (k === 'text') node.textContent = v;
        else if (k === 'class') node.className = v;
        else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
        else node.setAttribute(k, v);
      }
    }
    for (const c of children || []) node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    return node;
  }

  const CSS = `
    :host { all: initial; }
    .panel { position: fixed; top: 70px; right: 20px; width: 360px; max-height: 88vh; display: flex; flex-direction: column;
      background: #15202b; color: #e7e9ea; border: 1px solid #38444d; border-radius: 14px; z-index: 2147483647;
      font: 13px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; box-shadow: 0 8px 28px rgba(0,0,0,.5); }
    .head { display: flex; align-items: center; justify-content: space-between; padding: 9px 12px; background: #1d9bf0;
      color: #fff; font-weight: 700; border-radius: 13px 13px 0 0; cursor: move; user-select: none; }
    .head button { background: rgba(255,255,255,.18); border: 0; color: #fff; border-radius: 6px; width: 24px; height: 22px; cursor: pointer; margin-left: 4px; }
    .body { padding: 10px 12px; overflow-y: auto; }
    .panel.min .body { display: none; }
    label { display: block; color: #8899a6; font-size: 11px; margin: 6px 0 2px; }
    input { width: 100%; box-sizing: border-box; background: #192734; color: #e7e9ea; border: 1px solid #38444d; border-radius: 8px; padding: 6px 8px; font-size: 12px; }
    .row { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
    .row3 { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 6px; }
    .btns { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; margin: 10px 0 6px; }
    button.b { border: 0; border-radius: 9px; padding: 8px 0; font-weight: 700; cursor: pointer; color: #fff; background: #38444d; font-size: 12px; }
    button.b:disabled { opacity: .4; cursor: default; }
    button.go { background: #00ba7c; color: #04120c; }
    button.warn { background: #ffd400; color: #1a1400; }
    button.red { background: #f4212e; }
    .stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; margin: 8px 0; }
    .stat { background: #192734; border-radius: 9px; padding: 6px; text-align: center; }
    .stat b { display: block; font-size: 16px; font-variant-numeric: tabular-nums; }
    .stat span { color: #8899a6; font-size: 10px; text-transform: uppercase; }
    .line { color: #8899a6; font-size: 12px; margin: 3px 0; word-break: break-word; }
    .line b { color: #e7e9ea; font-weight: 600; }
    .log { background: #0d1319; border-radius: 9px; padding: 6px 8px; font: 11px/1.45 ui-monospace, Menlo, monospace; color: #8899a6;
      max-height: 150px; overflow-y: auto; margin-top: 8px; white-space: pre-wrap; }
    .note { color: #8899a6; font-size: 11px; margin-top: 6px; }
    .saved { background: #253341; border-radius: 9px; padding: 8px; margin-bottom: 8px; font-size: 12px; }
  `;

  function buildPanel() {
    host = document.createElement('div');
    host.id = 'xactions-' + ID;
    root = host.attachShadow({ mode: 'open' });
    root.appendChild(el('style', { text: CSS }));
    const params = new URLSearchParams(location.search);
    const fromUrl = splitQuery(CONFIG.query || (location.pathname.startsWith('/search') ? params.get('q') || '' : ''));

    ui.query = el('input', { type: 'text', placeholder: 'from:someone keyword' });
    ui.query.value = fromUrl.base;
    ui.since = el('input', { type: 'text', placeholder: 'YYYY-MM-DD (empty = until empty)' });
    ui.since.value = CONFIG.since || fromUrl.since;
    ui.until = el('input', { type: 'text', placeholder: 'YYYY-MM-DD (empty = tomorrow)' });
    ui.until.value = CONFIG.until || fromUrl.until;
    ui.days = el('input', { type: 'number', min: '1', step: '1' });
    ui.days.value = String(CONFIG.windowDays);
    ui.hours = el('input', { type: 'number', min: '0', step: '1' });
    ui.hours.value = String(CONFIG.windowHours);
    ui.split = el('input', { type: 'number', min: '20', step: '10' });
    ui.split.value = String(CONFIG.splitAtCount);

    ui.start = el('button', { class: 'b go', text: 'Start', onclick: () => start() });
    ui.pause = el('button', { class: 'b warn', text: 'Pause', onclick: () => pause('Paused. Press Resume to continue.') });
    ui.resume = el('button', { class: 'b', text: 'Resume', onclick: () => resume() });
    ui.stop = el('button', { class: 'b red', text: 'Stop', onclick: () => stop() });

    ui.posts = el('b', { text: '0' });
    ui.windows = el('b', { text: '0' });
    ui.inWindow = el('b', { text: '0' });
    ui.status = el('b', { text: 'idle' });
    ui.window = el('b', { text: 'none' });
    ui.reach = el('b', { text: '' });
    ui.eta = el('b', { text: '' });
    ui.saved = el('div', { class: 'saved' });
    ui.log = el('div', { class: 'log' });

    const panel = el('div', { class: 'panel' }, [
      el('div', { class: 'head' }, [
        el('span', { text: '🗓️ Search Date Slicer' }),
        el('span', null, [
          el('button', { title: 'Minimize', text: '_', onclick: () => panel.classList.toggle('min') }),
          el('button', { title: 'Close (keeps the saved job)', text: 'x', onclick: () => destroy() }),
        ]),
      ]),
      el('div', { class: 'body' }, [
        ui.saved,
        el('label', { text: 'Search query (date operators are added for you)' }), ui.query,
        el('div', { class: 'row' }, [
          el('div', null, [el('label', { text: 'Oldest date (since)' }), ui.since]),
          el('div', null, [el('label', { text: 'Newest date (until, exclusive)' }), ui.until]),
        ]),
        el('div', { class: 'row3' }, [
          el('div', null, [el('label', { text: 'Window days' }), ui.days]),
          el('div', null, [el('label', { text: 'or window hours' }), ui.hours]),
          el('div', null, [el('label', { text: 'Split at posts' }), ui.split]),
        ]),
        el('div', { class: 'btns' }, [ui.start, ui.pause, ui.resume, ui.stop]),
        el('div', { class: 'stats' }, [
          el('div', { class: 'stat' }, [ui.posts, el('span', { text: 'posts' })]),
          el('div', { class: 'stat' }, [ui.windows, el('span', { text: 'windows' })]),
          el('div', { class: 'stat' }, [ui.inWindow, el('span', { text: 'this window' })]),
        ]),
        el('div', { class: 'line' }, ['Status: ', ui.status]),
        el('div', { class: 'line' }, ['Window: ', ui.window]),
        el('div', { class: 'line' }, ['Reached back to: ', ui.reach]),
        el('div', { class: 'line' }, ['ETA: ', ui.eta]),
        el('div', { class: 'btns' }, [
          el('button', { class: 'b', text: 'JSON', onclick: () => exportAs('json') }),
          el('button', { class: 'b', text: 'CSV', onclick: () => exportAs('csv') }),
          el('button', { class: 'b', text: 'Markdown', onclick: () => exportAs('md') }),
          el('button', { class: 'b', text: 'Clear', onclick: () => { if (confirm('Delete the saved job and all collected posts?')) clearData(false); } }),
        ]),
        ui.log,
        el('div', { class: 'note', text: 'Read only: this script opens searches and scrolls. It never clicks like, follow or any other action.' }),
      ]),
    ]);
    root.appendChild(panel);
    document.body.appendChild(host);
    makeDraggable(panel, panel.firstChild);
  }

  function makeDraggable(panel, handle) {
    const pos = lsGet(LS_UI, null);
    if (pos && Number.isFinite(pos.left) && Number.isFinite(pos.top)) {
      panel.style.left = Math.max(0, Math.min(window.innerWidth - 100, pos.left)) + 'px';
      panel.style.top = Math.max(0, Math.min(window.innerHeight - 40, pos.top)) + 'px';
      panel.style.right = 'auto';
    }
    let drag = null;
    handle.addEventListener('mousedown', (e) => {
      if (e.target.tagName === 'BUTTON') return;
      const r = panel.getBoundingClientRect();
      drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
      e.preventDefault();
    });
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    function onMove(e) {
      if (!drag) return;
      panel.style.left = Math.max(0, e.clientX - drag.dx) + 'px';
      panel.style.top = Math.max(0, e.clientY - drag.dy) + 'px';
      panel.style.right = 'auto';
    }
    function onUp() {
      if (!drag) return;
      drag = null;
      const r = panel.getBoundingClientRect();
      lsSet(LS_UI, { left: Math.round(r.left), top: Math.round(r.top) });
    }
    cleanups.push(() => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); });
  }

  function readForm() {
    if (!ui.query) return {};
    return {
      query: ui.query.value,
      since: ui.since.value.trim(),
      until: ui.until.value.trim(),
      windowDays: Number(ui.days.value) || 1,
      windowHours: Number(ui.hours.value) || 0,
      splitAtCount: Math.max(20, Number(ui.split.value) || CONFIG.splitAtCount),
    };
  }

  function setStatus(text) {
    rt.status = text;
    if (ui.status) ui.status.textContent = text;
  }

  function log(msg) {
    const line = new Date().toISOString().slice(11, 19) + ' ' + msg;
    console.log('[XActions ' + ID + '] ' + msg);
    if (ui.log) {
      ui.log.insertBefore(document.createTextNode(line + '\n'), ui.log.firstChild);
      while (ui.log.childNodes.length > 300) ui.log.removeChild(ui.log.lastChild);
    }
  }

  function renderStats() {
    if (!ui.posts) return;
    ui.posts.textContent = fmtInt(store.size);
    ui.windows.textContent = job ? fmtInt(job.windowsDone) : '0';
    ui.inWindow.textContent = rt.current ? fmtInt(rt.current.ids.size) : '0';
    ui.window.textContent = rt.current ? rt.current.label : (job && job.pending ? windowLabel(job.pending) + ' (next)' : 'none');
    ui.reach.textContent = job ? secToIso(job.cursorEnd) + (job.sinceSec !== null ? ' (target ' + secToDate(job.sinceSec) + ')' : '') : '';
    ui.eta.textContent = job && job.status === 'done' ? 'done' : rt.eta || '';
  }

  function updateButtons() {
    if (!ui.start) return;
    const hasJob = !!job && job.status !== 'done';
    ui.start.disabled = rt.running;
    ui.pause.disabled = !rt.running;
    ui.stop.disabled = !rt.running;
    ui.resume.disabled = rt.running || !hasJob;
    ui.saved.textContent = '';
    if (job && !rt.running) {
      ui.saved.style.display = 'block';
      ui.saved.appendChild(document.createTextNode(
        (job.status === 'done' ? 'Finished job: ' : 'Saved job (' + job.status + '): ') + '"' + job.query + '", ' +
        fmtInt(job.windowsDone) + ' windows, reached ' + secToDate(job.cursorEnd) + '. ' +
        (job.status === 'done' ? (job.finishedReason || '') : 'Press Resume to continue.')));
    } else {
      ui.saved.style.display = 'none';
    }
  }

  // ==========================================
  // LIFECYCLE
  // ==========================================

  const cleanups = [];

  function destroy() {
    rt.destroyed = true;
    rt.stopRequested = true;
    if (job && job.status === 'running') { job.status = 'paused'; saveJob(); }
    flushWrites();
    removeTap();
    for (const fn of cleanups.splice(0)) { try { fn(); } catch (e) { /* ignore */ } }
    if (host) host.remove();
    console.log('[XActions ' + ID + '] Closed. The saved job stays in this browser; paste the script again to resume.');
  }

  installTap();
  buildPanel();
  setStatus('idle');
  if (job) {
    loadStored().then(() => {
      log('💾 Found a saved job with ' + fmtInt(store.size) + ' posts. Press Resume to continue it, or Start for a new one.');
      if (job.status === 'running') { job.status = 'paused'; saveJob(); }
      updateButtons();
      renderStats();
    });
  }
  updateButtons();
  renderStats();
  if (!location.pathname.startsWith('/search')) log('Tip: run your search on x.com/search first, or type the query in the panel.');
  log('Ready. Check the query and dates, then press Start.');

  window.XActions = window.XActions || {};
  window.XActions[ID] = {
    start,
    pause: () => pause('Paused from the console.'),
    resume,
    stop,
    clear: () => clearData(false),
    export: exportAs,
    data: () => sortedPosts(),
    job: () => (job ? JSON.parse(JSON.stringify(job)) : null),
    destroy,
    config: CONFIG,
  };
})();
