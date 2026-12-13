// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 💔 Lost Fans
 * ============================================================
 *
 * @name        lostFans.js
 * @description Find people who used to like or reply to your posts often in an earlier period
 *              but have not engaged with anything you posted recently.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com/USERNAME (your own profile, logged in as that account)
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. Press "Find lost fans". The script reads your posts from the recent
 *    and the earlier period, then opens each post's likes and replies in
 *    the page and reads who engaged. This takes a while (a few seconds per post).
 * 5. The table lists people who engaged with at least minEarlierPosts of your
 *    earlier posts and at most maxRecentPosts of your recent ones. Export CSV or JSON.
 *
 * NOTES
 * - X shows a post's likers only to its author, so log in as the profile owner.
 * - Engagement is dated by the post, not by the like (X does not date likes).
 * - Results per post are cached for cacheHours, so a second run is much faster.
 *
 * The script only reads. It never follows, unfollows, mutes or messages anyone.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 *
 * recentDays          the recent period: posts from the last N days
 * earlierDays         the earlier period: the N days before the recent period
 * postsPerPeriod      most posts checked in each period (newest first)
 * minEarlierPosts     engaged with at least this many earlier posts
 * maxRecentPosts      and with at most this many recent posts
 * includeLikers       count likes
 * includeRepliers     count replies
 * maxLikersPerPost    stop reading a post's likers after this many
 * maxScrollsPerPost   scroll cap per likes or replies page
 * maxProfileScrolls   scroll cap when reading your posts
 * scrollDelayMs       wait between scrolls
 * postDelayMs         wait between posts (random jitter is added)
 * cacheHours          reuse a post's engagers for this long (0 = never)
 * excludeHandles      never list these accounts
 */
(() => {
  'use strict';

  const ID = 'lostFans';
  const LS = 'xactions.lostFans.';

  const CONFIG = {
    recentDays: 30,          // recent period length
    earlierDays: 60,         // earlier period length (before the recent one)
    postsPerPeriod: 25,      // posts checked per period
    minEarlierPosts: 3,      // engaged with at least N earlier posts
    maxRecentPosts: 0,       // and at most N recent posts
    includeLikers: true,     // count likes
    includeRepliers: true,   // count replies
    maxLikersPerPost: 300,   // cap per post
    maxScrollsPerPost: 12,   // scroll cap per list
    maxProfileScrolls: 200,  // scroll cap on your profile
    scrollDelayMs: 1500,     // ms between scrolls
    postDelayMs: 3000,       // ms between posts
    cacheHours: 24,          // reuse cached engagers
    excludeHandles: []       // never list these
  };

  if (window.XActions && window.XActions[ID] && typeof window.XActions[ID].destroy === 'function') {
    try { window.XActions[ID].destroy(); } catch { /* old instance already gone */ }
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const jitter = (ms) => ms + Math.floor(Math.random() * ms * 0.6);
  const nowIso = () => new Date().toISOString();
  const today = () => new Date().toISOString().slice(0, 10);
  const lower = (s) => String(s || '').toLowerCase().replace(/^@/, '');

  function csvCell(v) {
    let s = v === null || v === undefined ? '' : String(v);
    // Formula injection guard; plain numbers like -12 stay numbers
    if (/^[=+\-@]/.test(s) && !/^[+-]?\d+(\.\d+)?$/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }

  function toCsv(rows, cols) {
    return [cols.map(csvCell).join(',')]
      .concat(rows.map((r) => cols.map((c) => csvCell(r[c])).join(',')))
      .join('\r\n');
  }

  function download(content, ext, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `xactions-${ID}-${today()}.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function lsSet(key, value) {
    try { localStorage.setItem(LS + key, JSON.stringify(value)); return true; } catch (e) {
      console.warn(`⚠️ ${ID}: could not save to localStorage (${e && e.name})`);
      return false;
    }
  }

  function lsGet(key, fallback) {
    try { const raw = localStorage.getItem(LS + key); return raw ? JSON.parse(raw) : fallback; } catch { return fallback; }
  }

  // The X web app downloads timelines from /i/api/graphql/<hash>/<Operation>.
  // fetch and XHR are wrapped to read a clone of each response; X's own
  // handling is never blocked or altered, and no request is made by hand.
  const GQL = /\/i\/api\/graphql\/[^/]+\/([A-Za-z0-9_]+)/;
  const tap = { win: null, origFetch: null, origOpen: null, origSend: null, listeners: new Set(), rateLimitedAt: 0 };

  function emit(op, body, url, status) {
    if (status === 429 || /rate limit/i.test(JSON.stringify((body && body.errors) || ''))) tap.rateLimitedAt = Date.now();
    for (const fn of tap.listeners) { try { fn(op, body, url, status); } catch { /* one bad listener never breaks the rest */ } }
  }

  function installTap(win = window) {
    if (tap.win) return;
    tap.win = win;
    tap.origFetch = win.fetch;
    tap.origOpen = win.XMLHttpRequest.prototype.open;
    tap.origSend = win.XMLHttpRequest.prototype.send;
    win.fetch = async function xaFetch(...args) {
      const res = await tap.origFetch.apply(this, args);
      try {
        const url = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) || '';
        const m = String(url).match(GQL);
        if (m) {
          const status = res.status;
          res.clone().json().then((body) => emit(m[1], body, url, status)).catch(() => { /* not JSON */ });
        }
      } catch { /* never break X's own fetch */ }
      return res;
    };
    win.XMLHttpRequest.prototype.open = function xaOpen(method, url, ...rest) {
      this.__xaUrl = String(url);
      return tap.origOpen.call(this, method, url, ...rest);
    };
    win.XMLHttpRequest.prototype.send = function xaSend(...args) {
      const m = this.__xaUrl && this.__xaUrl.match(GQL);
      if (m) {
        const url = this.__xaUrl;
        this.addEventListener('load', () => {
          try { emit(m[1], JSON.parse(this.responseText), url, this.status); } catch { /* not JSON */ }
        });
      }
      return tap.origSend.apply(this, args);
    };
  }

  function removeTap() {
    if (!tap.win) return;
    try {
      tap.win.fetch = tap.origFetch;
      tap.win.XMLHttpRequest.prototype.open = tap.origOpen;
      tap.win.XMLHttpRequest.prototype.send = tap.origSend;
    } catch { /* frame already gone */ }
    tap.win = null;
  }

  function waitForOp(ops, timeoutMs, pred) {
    const set = new Set([].concat(ops));
    return new Promise((resolve) => {
      const fn = (op, body, url, status) => {
        if (!set.has(op) || (pred && !pred(body, url))) return;
        clearTimeout(timer);
        tap.listeners.delete(fn);
        resolve({ op, body, url, status });
      };
      const timer = setTimeout(() => { tap.listeners.delete(fn); resolve(null); }, timeoutMs);
      tap.listeners.add(fn);
    });
  }

  /** Change the route inside X's single-page app, as clicking a link does. */
  function spaNavigate(path, win = window) {
    win.history.pushState({}, '', path);
    win.dispatchEvent(new win.PopStateEvent('popstate', { state: {} }));
  }

  /** Navigate in-app and wait for one of the operations. Leaves first when already there, so X fetches fresh data. */
  async function visit(path, ops, timeoutMs = 15000, pred, win = window) {
    if (win.location.pathname + win.location.search === path) {
      spaNavigate('/explore', win);
      await sleep(1500);
    }
    const wait = waitForOp(ops, timeoutMs, pred);
    spaNavigate(path, win);
    return wait;
  }

  function rateLimitVisible(doc = document) {
    if (Date.now() - tap.rateLimitedAt < 60000) return true;
    const toast = doc.querySelector('[data-testid="toast"]');
    return !!(toast && /rate limit|try again later/i.test(toast.textContent || ''));
  }

  function findRetry(doc = document) {
    return Array.from(doc.querySelectorAll('main button, main [role="button"]'))
      .find((b) => /^(retry|try again)$/i.test((b.textContent || '').trim())) || null;
  }

  /**
   * Scroll the timeline until `count()` stops growing, a limit is hit, or
   * `opts.done()` says so. Waits out rate limits with a growing pause.
   */
  async function scrollCollect(count, opts) {
    const o = { maxScrolls: 200, stallLimit: 4, delayMs: 1800, limit: 0, done: () => false, shouldStop: () => false, onTick: null, ...opts };
    let stalls = 0;
    let last = count();
    let backoff = 30000;
    for (let i = 0; i < o.maxScrolls; i++) {
      if (o.shouldStop()) return 'stopped';
      if (o.limit && count() >= o.limit) return 'limit';
      if (o.done()) return 'done';
      window.scrollBy(0, Math.round(window.innerHeight * 0.9));
      await sleep(jitter(o.delayMs));
      if (rateLimitVisible() || findRetry()) {
        if (o.onTick) o.onTick(count(), `X is rate limiting. Waiting ${Math.round(backoff / 1000)}s.`);
        await sleep(backoff);
        backoff = Math.min(backoff * 2, 600000);
        const retryEl = findRetry();
        if (retryEl) retryEl.click();
        continue;
      }
      const c = count();
      if (o.onTick) o.onTick(c);
      if (c > last) { last = c; stalls = 0; } else if (++stalls >= o.stallLimit) return 'end';
    }
    return 'maxScrolls';
  }

  const num = (...v) => { for (const x of v) if (typeof x === 'number' && Number.isFinite(x)) return x; return null; };
  const bool = (...v) => { for (const x of v) if (typeof x === 'boolean') return x; return null; };

  /** User fields from a GraphQL user result; X sends both the `legacy` and the newer `core` shape. */
  function parseUser(userResult) {
    const u = userResult && (userResult.result || userResult);
    if (!u || !u.rest_id || u.__typename === 'UserUnavailable') return null;
    const legacy = u.legacy || {};
    const core = u.core || {};
    const rel = u.relationship_perspectives || {};
    const counts = u.relationship_counts || {};
    const created = core.created_at || legacy.created_at;
    const createdMs = created ? Date.parse(created) : NaN;
    return {
      id: String(u.rest_id),
      handle: core.screen_name || legacy.screen_name || '',
      name: core.name || legacy.name || '',
      bio: (u.profile_bio && u.profile_bio.description) || legacy.description || '',
      createdAt: Number.isFinite(createdMs) ? new Date(createdMs).toISOString() : null,
      followers: num(legacy.followers_count, counts.followers),
      following: num(legacy.friends_count, counts.following),
      posts: num(legacy.statuses_count),
      verified: !!(u.is_blue_verified || (u.verification && u.verification.verified) || legacy.verified),
      followsYou: bool(rel.followed_by, legacy.followed_by),
      youFollow: bool(rel.following, legacy.following)
    };
  }

  function collectTweetNodes(node, out) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const item of node) collectTweetNodes(item, out); return; }
    if (typeof node.entryId === 'string' && node.entryId.includes('promoted')) return;
    const c = node.__typename === 'TweetWithVisibilityResults' ? node.tweet : node;
    if (c && c.rest_id && c.legacy && typeof c.legacy.full_text === 'string') { out.push(c); return; }
    for (const key of Object.keys(node)) collectTweetNodes(node[key], out);
  }

  /** A compact post record. Long posts keep their full text from note_tweet. */
  function parseTweet(raw) {
    const legacy = raw.legacy || {};
    const author = parseUser(raw.core && raw.core.user_results) || { id: '', handle: '', name: '', followers: null };
    const note = raw.note_tweet && raw.note_tweet.note_tweet_results && raw.note_tweet.note_tweet_results.result;
    const text = (note && note.text) || legacy.full_text || '';
    const mediaList = (legacy.extended_entities && legacy.extended_entities.media) || (legacy.entities && legacy.entities.media) || [];
    const q = raw.quoted_status_result && raw.quoted_status_result.result;
    const qn = q && (q.__typename === 'TweetWithVisibilityResults' ? q.tweet : q);
    const id = String(raw.rest_id);
    return {
      id,
      url: author.handle ? `https://x.com/${author.handle}/status/${id}` : `https://x.com/i/status/${id}`,
      author,
      text,
      createdAt: legacy.created_at ? new Date(legacy.created_at).toISOString() : null,
      conversationId: legacy.conversation_id_str || '',
      inReplyToId: legacy.in_reply_to_status_id_str || '',
      inReplyToHandle: legacy.in_reply_to_screen_name || '',
      quotedId: (qn && qn.rest_id) || legacy.quoted_status_id_str || '',
      isRetweet: !!legacy.retweeted_status_result,
      metrics: {
        likes: legacy.favorite_count || 0,
        reposts: legacy.retweet_count || 0,
        replies: legacy.reply_count || 0,
        quotes: legacy.quote_count || 0,
        bookmarks: legacy.bookmark_count || 0,
        views: raw.views && raw.views.count ? parseInt(raw.views.count, 10) || 0 : 0
      },
      media: mediaList.map((m) => m.type),
      hashtags: ((legacy.entities && legacy.entities.hashtags) || []).map((x) => x.text),
      urls: ((legacy.entities && legacy.entities.urls) || []).map((x) => x.expanded_url || x.url).filter(Boolean)
    };
  }

  function collectUserNodes(node, out) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const item of node) collectUserNodes(item, out); return; }
    if (node.__typename === 'User' && node.rest_id) { out.push(node); return; }
    for (const key of Object.keys(node)) collectUserNodes(node[key], out);
  }

  function viewerHandle() {
    const a = document.querySelector('a[data-testid="AppTabBar_Profile_Link"]');
    const href = a ? a.getAttribute('href') || '' : '';
    return href.replace(/^\//, '').split('/')[0] || '';
  }

  function profileHandleFromPath() {
    const seg = location.pathname.split('/').filter(Boolean)[0] || '';
    const reserved = ['home', 'explore', 'search', 'notifications', 'messages', 'i', 'settings', 'compose', 'jobs', 'communities', 'lists'];
    return /^[A-Za-z0-9_]{1,15}$/.test(seg) && !reserved.includes(seg.toLowerCase()) ? seg : '';
  }

  const BASE_CSS = `
    :host { all: initial; }
    .p { position: fixed; top: 64px; right: 16px; width: 440px; max-height: 86vh; display: flex; flex-direction: column;
      background: #0f1419; color: #e7e9ea; font: 13px/1.4 system-ui, -apple-system, Segoe UI, sans-serif;
      border: 1px solid #2f3336; border-radius: 12px; box-shadow: 0 8px 28px rgba(0,0,0,.5); z-index: 2147483647; }
    .hd { display: flex; align-items: center; gap: 8px; padding: 10px 12px; cursor: move; border-bottom: 1px solid #2f3336; }
    .hd b { flex: 1; }
    .bd { padding: 10px 12px; overflow: auto; }
    .row { display: flex; flex-wrap: wrap; gap: 6px; margin: 6px 0; align-items: center; }
    label { display: flex; align-items: center; gap: 4px; font-size: 12px; }
    input[type=number] { width: 60px; } input[type=text] { width: 200px; }
    input, textarea, select { background: #16181c; color: #e7e9ea; border: 1px solid #2f3336; border-radius: 6px; padding: 3px 5px; font: inherit; }
    textarea { width: 100%; box-sizing: border-box; min-height: 48px; }
    button { background: #1d9bf0; color: #fff; border: 0; border-radius: 999px; padding: 5px 11px; cursor: pointer; font-weight: 600; font-size: 12px; }
    button.s { background: #2f3336; } button:disabled { opacity: .45; cursor: default; }
    .st { color: #8b98a5; font-size: 12px; margin: 4px 0; }
    table { width: 100%; border-collapse: collapse; font-size: 11.5px; }
    td, th { text-align: left; padding: 3px 4px; border-bottom: 1px solid #22272b; vertical-align: top; }
    th { color: #8b98a5; font-weight: 600; }
    a { color: #1d9bf0; text-decoration: none; }
    .tbl { max-height: 340px; overflow: auto; margin-top: 6px; }
    .ok { color: #00ba7c; } .no { color: #f4212e; } .hi { color: #ffd400; font-weight: 700; }
    .bar { display: inline-block; height: 8px; background: #1d9bf0; border-radius: 4px; vertical-align: middle; }
    h4 { margin: 10px 0 4px; font-size: 13px; }
  `;

  /** Build an element; strings become text nodes, so page data is never parsed as HTML. */
  function h(tag, props, ...kids) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === 'text') node.textContent = v;
      else if (k === 'class') node.className = v;
      else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else if (k in node) node[k] = v;
      else node.setAttribute(k, v);
    }
    for (const kid of kids) if (kid !== null && kid !== undefined && kid !== false) node.append(typeof kid === 'string' ? document.createTextNode(kid) : kid);
    return node;
  }

  /** A draggable, collapsible panel in a Shadow DOM root. Returns { host, body, panel }. */
  function makePanel(title, extraCss, onClose) {
    const host = h('div', { id: `xactions-${ID}` });
    const root = host.attachShadow({ mode: 'open' });
    root.append(h('style', { text: BASE_CSS + (extraCss || '') }));
    const panel = h('div', { class: 'p' });
    const body = h('div', { class: 'bd' });
    const head = h('div', { class: 'hd' }, h('b', { text: title }),
      h('button', { class: 's', text: '-', title: 'Collapse', onclick: () => { body.style.display = body.style.display === 'none' ? '' : 'none'; } }),
      h('button', { class: 's', text: '×', title: 'Close', onclick: onClose }));
    panel.append(head, body);
    root.append(panel);
    document.body.append(host);
    let sx = 0; let sy = 0; let ox = 0; let oy = 0; let dragging = false;
    head.addEventListener('mousedown', (e) => {
      if (e.target.tagName === 'BUTTON') return;
      dragging = true; sx = e.clientX; sy = e.clientY;
      const r = panel.getBoundingClientRect(); ox = r.left; oy = r.top;
      e.preventDefault();
    });
    const onMove = (e) => {
      if (!dragging) return;
      panel.style.left = Math.max(0, ox + e.clientX - sx) + 'px';
      panel.style.top = Math.max(0, oy + e.clientY - sy) + 'px';
      panel.style.right = 'auto';
    };
    const onUp = () => { dragging = false; };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    const cleanup = () => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); host.remove(); };
    return { host, body, panel, cleanup };
  }

  const state = { running: false, stop: false, destroyed: false, handle: '', posts: [], results: [], stats: null };

  // ==========================================
  // YOUR POSTS AND WHO ENGAGED WITH THEM
  // ==========================================
  // Likers of a post are only listed to its author, so run this logged in as
  // the profile owner. Each list is opened with in-app navigation and read
  // from X's own Favoriters / TweetDetail responses.

  /** Scroll the profile and return your own original posts newer than sinceMs. */
  async function collectOwnPosts(handle, sinceMs, enough) {
    const found = new Map();
    const listener = (op, body) => {
      if (!/^UserTweets/.test(op)) return;
      const nodes = [];
      try { collectTweetNodes(body, nodes); } catch { return; }
      for (const n of nodes) {
        let t;
        try { t = parseTweet(n); } catch { continue; }
        if (lower(t.author.handle) !== lower(handle) || t.isRetweet || t.inReplyToId || !t.createdAt) continue;
        found.set(t.id, t);
      }
    };
    tap.listeners.add(listener);
    try {
      await visit(`/${handle}`, 'UserTweets', 20000);
      window.scrollTo(0, 0);
      await sleep(1000);
      const oldest = () => { let m = Infinity; for (const t of found.values()) m = Math.min(m, Date.parse(t.createdAt)); return m; };
      await scrollCollect(() => found.size, {
        maxScrolls: CONFIG.maxProfileScrolls,
        stallLimit: 5,
        delayMs: CONFIG.scrollDelayMs,
        done: () => oldest() < sinceMs || enough(Array.from(found.values())),
        shouldStop: () => state.stop || state.destroyed,
        onTick: (n, msg) => setStatus(msg || `Reading your posts: ${n} so far...`)
      });
    } finally {
      tap.listeners.delete(listener);
    }
    return Array.from(found.values()).filter((t) => Date.parse(t.createdAt) >= sinceMs)
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  }

  /** Likers and repliers of one of your posts. */
  async function engagersOf(handle, post) {
    const likers = new Map();
    const repliers = new Map();
    const listener = (op, body, url) => {
      if (!String(url).includes(post.id)) return;
      if (op === 'Favoriters') {
        const users = [];
        collectUserNodes(body, users);
        for (const u of users) { const p = parseUser(u); if (p && lower(p.handle) !== lower(handle)) likers.set(p.id, p); }
      } else if (op === 'TweetDetail') {
        const nodes = [];
        try { collectTweetNodes(body, nodes); } catch { return; }
        for (const n of nodes) {
          let t;
          try { t = parseTweet(n); } catch { continue; }
          if (t.conversationId !== post.id || t.id === post.id || !t.author.id || lower(t.author.handle) === lower(handle)) continue;
          repliers.set(t.author.id, t.author);
        }
      }
    };
    tap.listeners.add(listener);
    try {
      if (CONFIG.includeLikers && post.metrics.likes > 0) {
        const got = await visit(`/${handle}/status/${post.id}/likes`, 'Favoriters', 15000, (b, url) => String(url).includes(post.id));
        if (got) {
          await scrollCollect(() => likers.size, {
            maxScrolls: CONFIG.maxScrollsPerPost, stallLimit: 2, delayMs: CONFIG.scrollDelayMs,
            limit: CONFIG.maxLikersPerPost, shouldStop: () => state.stop || state.destroyed
          });
        }
      }
      if (CONFIG.includeRepliers && post.metrics.replies > 0 && !state.stop) {
        await sleep(jitter(CONFIG.postDelayMs / 2));
        const got = await visit(`/${handle}/status/${post.id}`, 'TweetDetail', 15000, (b, url) => String(url).includes(post.id));
        if (got) {
          await scrollCollect(() => repliers.size, {
            maxScrolls: CONFIG.maxScrollsPerPost, stallLimit: 2, delayMs: CONFIG.scrollDelayMs,
            shouldStop: () => state.stop || state.destroyed
          });
        }
      }
    } finally {
      tap.listeners.delete(listener);
    }
    return { likers: Array.from(likers.values()), repliers: Array.from(repliers.values()) };
  }

  // ==========================================
  // CACHE (compact: [id, handle, name, followers])
  // ==========================================

  function loadCache() {
    const c = lsGet('cache.' + lower(state.handle), {});
    return c && typeof c === 'object' ? c : {};
  }

  function saveCache(cache) {
    const ids = Object.keys(cache).sort((a, b) => cache[b].at.localeCompare(cache[a].at));
    for (const id of ids.slice(120)) delete cache[id];
    if (!lsSet('cache.' + lower(state.handle), cache)) {
      for (const id of ids.slice(40)) delete cache[id];
      lsSet('cache.' + lower(state.handle), cache);
    }
  }

  const pack = (u) => [u.id, u.handle, u.name, u.followers];
  const unpack = (a) => ({ id: a[0], handle: a[1], name: a[2], followers: a[3] });

  // ==========================================
  // RUN
  // ==========================================

  async function run() {
    if (state.running) return;
    const handle = profileHandleFromPath() || viewerHandle();
    if (!handle) { setStatus('Open your profile (x.com/USERNAME) first.'); return; }
    const viewer = viewerHandle();
    if (viewer && lower(viewer) !== lower(handle)) {
      setStatus(`You are logged in as @${viewer}. X lists likers only to the author, so run this on your own profile.`);
      return;
    }
    state.handle = handle;
    state.running = true;
    state.stop = false;
    render();
    const D = 86400000;
    const recentStart = Date.now() - CONFIG.recentDays * D;
    const earlierStart = recentStart - CONFIG.earlierDays * D;
    try {
      setStatus('Reading your posts...');
      const all = await collectOwnPosts(handle, earlierStart, (list) =>
        list.filter((t) => Date.parse(t.createdAt) < recentStart).length >= CONFIG.postsPerPeriod);
      const recent = all.filter((t) => Date.parse(t.createdAt) >= recentStart).slice(0, CONFIG.postsPerPeriod);
      const earlier = all.filter((t) => Date.parse(t.createdAt) < recentStart).slice(0, CONFIG.postsPerPeriod);
      state.posts = recent.map((t) => ({ ...t, period: 'recent' })).concat(earlier.map((t) => ({ ...t, period: 'earlier' })));
      if (!earlier.length) { setStatus(`No posts found from the earlier period (${CONFIG.earlierDays} days before the last ${CONFIG.recentDays}).`); return; }
      const cache = loadCache();
      let emptyLikes = 0;
      let i = 0;
      for (const post of state.posts) {
        if (state.stop || state.destroyed) break;
        i++;
        const hit = cache[post.id];
        if (hit && CONFIG.cacheHours > 0 && Date.now() - Date.parse(hit.at) < CONFIG.cacheHours * 3600000) {
          post.likers = hit.l.map(unpack);
          post.repliers = hit.r.map(unpack);
          continue;
        }
        setStatus(`Post ${i}/${state.posts.length} (${post.period}): reading likes and replies...`);
        const got = await engagersOf(handle, post);
        post.likers = got.likers;
        post.repliers = got.repliers;
        if (CONFIG.includeLikers && post.metrics.likes > 0 && !got.likers.length) emptyLikes++;
        if (!state.stop) {
          cache[post.id] = { at: nowIso(), l: got.likers.map(pack), r: got.repliers.map(pack) };
          saveCache(cache);
        }
        if (emptyLikes >= 3 && emptyLikes === i) console.warn('💔 X returned no likers for several posts. Are you logged in as this account?');
        await sleep(jitter(CONFIG.postDelayMs));
      }
      spaNavigate(`/${handle}`);
      compute();
    } finally {
      state.running = false;
      render();
    }
  }

  function compute() {
    const skip = new Set(CONFIG.excludeHandles.map(lower));
    const people = new Map();
    const checked = { recent: 0, earlier: 0 };
    for (const post of state.posts) {
      if (!post.likers && !post.repliers) continue;
      checked[post.period]++;
      const touched = new Map();
      for (const u of post.likers || []) touched.set(u.id, { u, how: 'like' });
      for (const u of post.repliers || []) {
        const t = touched.get(u.id);
        touched.set(u.id, { u, how: t ? 'like+reply' : 'reply' });
      }
      for (const { u, how } of touched.values()) {
        if (skip.has(lower(u.handle))) continue;
        const p = people.get(u.id) || { id: u.id, handle: u.handle, name: u.name, followers: u.followers, earlier: 0, recent: 0, earlierLikes: 0, earlierReplies: 0, lastEngagedPost: '', lastEngagedAt: '' };
        p[post.period]++;
        if (post.period === 'earlier') {
          if (how.includes('like')) p.earlierLikes++;
          if (how.includes('reply')) p.earlierReplies++;
        }
        if (!p.lastEngagedAt || post.createdAt > p.lastEngagedAt) { p.lastEngagedAt = post.createdAt; p.lastEngagedPost = post.url; }
        people.set(u.id, p);
      }
    }
    state.stats = { checked, people: people.size };
    state.results = Array.from(people.values())
      .filter((p) => p.earlier >= CONFIG.minEarlierPosts && p.recent <= CONFIG.maxRecentPosts)
      .map((p) => ({ ...p, earlierShare: checked.earlier ? Math.round((p.earlier / checked.earlier) * 100) / 100 : 0, url: `https://x.com/${p.handle}` }))
      .sort((a, b) => b.earlier - a.earlier || b.earlierReplies - a.earlierReplies);
    setStatus(`Checked ${checked.earlier} earlier and ${checked.recent} recent posts, ${people.size} people engaged. ${state.results.length} lost fans.`);
    render();
    return state.results;
  }

  // ==========================================
  // EXPORTS AND PANEL
  // ==========================================

  function exportJson() {
    download(JSON.stringify({ handle: state.handle, exportedAt: nowIso(), config: CONFIG, stats: state.stats, lostFans: state.results,
      posts: state.posts.map((p) => ({ id: p.id, url: p.url, createdAt: p.createdAt, period: p.period, likers: (p.likers || []).length, repliers: (p.repliers || []).length })) }, null, 2), 'json', 'application/json');
  }

  function exportCsv() {
    download(toCsv(state.results, ['handle', 'name', 'url', 'followers', 'earlier', 'earlierShare', 'earlierLikes', 'earlierReplies', 'recent', 'lastEngagedAt', 'lastEngagedPost', 'id']), 'csv', 'text/csv');
  }

  const ui = {};

  function setStatus(text) { if (ui.status) ui.status.textContent = text; }

  function buildPanel() {
    const p = makePanel('💔 Lost Fans', '', () => destroy());
    ui.cleanup = p.cleanup;
    ui.btnRun = h('button', { text: 'Find lost fans', onclick: () => run() });
    ui.btnStop = h('button', { class: 's', text: 'Stop', onclick: () => { state.stop = true; } });
    ui.status = h('div', { class: 'st', text: `Compares the last ${CONFIG.recentDays} days with the ${CONFIG.earlierDays} days before.` });
    ui.table = h('div', { class: 'tbl' });
    p.body.append(
      h('div', { class: 'row' }, ui.btnRun, ui.btnStop,
        h('button', { class: 's', text: 'CSV', onclick: () => exportCsv() }),
        h('button', { class: 's', text: 'JSON', onclick: () => exportJson() })),
      ui.status, ui.table);
  }

  function render() {
    if (!ui.table) return;
    ui.btnRun.disabled = state.running;
    ui.btnStop.disabled = !state.running;
    ui.table.textContent = '';
    if (!state.results.length) return;
    const t = h('table', {}, h('tr', {}, h('th', { text: 'Account' }), h('th', { text: 'Earlier posts' }), h('th', { text: 'Recent' }), h('th', { text: 'Last engaged' })));
    for (const r of state.results.slice(0, 300)) {
      t.append(h('tr', {},
        h('td', {}, h('a', { href: r.url, target: '_blank', rel: 'noopener', text: '@' + r.handle }), h('div', { class: 'st', text: `${r.name} · ${r.followers ?? '?'} followers` })),
        h('td', { text: `${r.earlier} (${Math.round(r.earlierShare * 100)}%)` }),
        h('td', { text: String(r.recent) }),
        h('td', {}, h('a', { href: r.lastEngagedPost, target: '_blank', rel: 'noopener', text: r.lastEngagedAt.slice(0, 10) }))));
    }
    ui.table.append(t);
  }

  function destroy() {
    state.stop = true;
    state.destroyed = true;
    tap.listeners.clear();
    removeTap();
    if (ui.cleanup) ui.cleanup();
  }

  installTap();
  buildPanel();

  window.XActions = window.XActions || {};
  window.XActions[ID] = {
    start: run,
    stop: () => { state.stop = true; },
    recompute: compute,
    clearCache: () => { if (state.handle || profileHandleFromPath()) lsSet('cache.' + lower(state.handle || profileHandleFromPath()), {}); },
    config: CONFIG,
    data: () => ({ stats: state.stats, lostFans: state.results, posts: state.posts }),
    export: exportJson,
    exportCsv,
    destroy
  };
  console.log('💔 Lost Fans ready. Console: XActions.lostFans');
})();
