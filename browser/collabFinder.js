// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🤝 Collab Finder
 * ============================================================
 *
 * @name        collabFinder.js
 * @description Rank the accounts that engage with you often and that you follow back, by how often
 *              they engage, their audience size bracket, and how much their bio overlaps with yours.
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
 * 4. Press "Find collaborators". The script reads your recent posts, opens
 *    each post's likes and replies in the page, and counts who engages.
 * 5. If X's responses do not say whether you follow someone, it reads your
 *    Following list to check (up to maxFollowingScan accounts).
 * 6. Review the ranked table and export CSV or JSON.
 *
 * SCORE
 * score = weightFrequency x (engaged posts / most engaged posts)
 *       + weightSize x size-bracket fit (see preferBracket)
 *       + weightBio x (bio keyword overlap / best overlap)
 * Brackets: under 1K, 1K-10K, 10K-100K, 100K-1M, 1M and up.
 *
 * The script only reads. It never follows, messages or mentions anyone.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 *
 * daysBack            read your posts from the last N days
 * maxPosts            most posts to check (newest first)
 * minEngagedPosts     an account must engage with at least this many posts
 * requireYouFollow    only accounts you follow back
 * requireFollowsYou   only accounts that follow you too
 * preferBracket       'similar' (near your size), 'bigger' or 'any'
 * weightFrequency     weight of engagement frequency in the score
 * weightSize          weight of the size bracket in the score
 * weightBio           weight of bio overlap in the score
 * scanFollowingList   read your Following list when follow status is missing
 * maxFollowingScan    most accounts to read from your Following list
 * includeLikers       count likes
 * includeRepliers     count replies
 * maxLikersPerPost    stop reading a post's likers after this many
 * maxScrollsPerPost   scroll cap per likes or replies page
 * maxProfileScrolls   scroll cap when reading your posts
 * scrollDelayMs       wait between scrolls
 * postDelayMs         wait between posts (random jitter is added)
 * excludeHandles      never list these accounts
 */
(() => {
  'use strict';

  const ID = 'collabFinder';
  const LS = 'xactions.collabFinder.';

  const CONFIG = {
    daysBack: 60,             // posts from the last N days
    maxPosts: 30,             // posts checked
    minEngagedPosts: 2,       // engaged with at least N posts
    requireYouFollow: true,   // you follow them
    requireFollowsYou: false, // they follow you
    preferBracket: 'similar', // 'similar' | 'bigger' | 'any'
    weightFrequency: 0.5,     // score weights
    weightSize: 0.2,
    weightBio: 0.3,
    scanFollowingList: true,  // read Following when status is missing
    maxFollowingScan: 3000,   // accounts to read from Following
    includeLikers: true,      // count likes
    includeRepliers: true,    // count replies
    maxLikersPerPost: 300,    // cap per post
    maxScrollsPerPost: 12,    // scroll cap per list
    maxProfileScrolls: 120,   // scroll cap on your profile
    scrollDelayMs: 1500,      // ms between scrolls
    postDelayMs: 3000,        // ms between posts
    excludeHandles: []        // never list these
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

  const state = { running: false, stop: false, destroyed: false, handle: '', me: null, postsChecked: 0, people: new Map(), results: [] };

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
  // BIO KEYWORDS AND BRACKETS
  // ==========================================

  const STOP = new Set(('a an and the of for to in on at by with from or but not my our your his her their its is are was be been am i im me we you he she they it this that these those all any some just about into over more most very also than then so as if when who what where how all day days year years love lover fan fans views own opinions mine tweets posts dm dms open based here there now new life human father mother dad mom husband wife building builder working work co founder ceo cto https http www com').split(' '));

  function bioKeywords(bio) {
    return new Set(String(bio || '').toLowerCase()
      .replace(/https?:\/\/\S+/g, ' ')
      .replace(/@\w+/g, ' ')
      .split(/[^\p{L}\p{N}#+]+/u)
      .map((w) => w.replace(/^#/, ''))
      .filter((w) => w.length >= 3 && !STOP.has(w) && !/^\d+$/.test(w))
      .map((w) => (w.length > 4 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w)));
  }

  const BRACKETS = ['under 1K', '1K-10K', '10K-100K', '100K-1M', '1M+'];

  function bracketIndex(followers) {
    const f = followers || 0;
    if (f < 1000) return 0;
    if (f < 10000) return 1;
    if (f < 100000) return 2;
    if (f < 1000000) return 3;
    return 4;
  }

  function bracketFit(theirs, mine) {
    if (CONFIG.preferBracket === 'any') return 1;
    if (CONFIG.preferBracket === 'bigger') return theirs > mine ? 1 : theirs === mine ? 0.6 : 0.2;
    return 1 - Math.abs(theirs - mine) / 4;
  }

  // ==========================================
  // RUN
  // ==========================================

  async function scanFollowing(handle, wanted) {
    const ids = new Set();
    const listener = (op, body) => {
      if (op !== 'Following') return;
      const users = [];
      collectUserNodes(body, users);
      for (const u of users) { const p = parseUser(u); if (p && lower(p.handle) !== lower(handle)) ids.add(p.id); }
    };
    tap.listeners.add(listener);
    try {
      setStatus('Reading your Following list to check who you follow back...');
      const got = await visit(`/${handle}/following`, 'Following', 20000);
      if (got) {
        await scrollCollect(() => ids.size, {
          maxScrolls: Math.ceil(CONFIG.maxFollowingScan / 15),
          stallLimit: 4,
          delayMs: CONFIG.scrollDelayMs,
          limit: CONFIG.maxFollowingScan,
          done: () => wanted.every((id) => ids.has(id)),
          shouldStop: () => state.stop || state.destroyed,
          onTick: (n, msg) => setStatus(msg || `Reading Following: ${n} accounts...`)
        });
      }
    } finally {
      tap.listeners.delete(listener);
    }
    return ids;
  }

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
    state.people.clear();
    state.results = [];
    render();
    const meListener = (op, body) => {
      if (op !== 'UserByScreenName') return;
      const u = parseUser(body && body.data && body.data.user && body.data.user.result);
      if (u && lower(u.handle) === lower(handle)) state.me = u;
    };
    tap.listeners.add(meListener);
    try {
      setStatus('Reading your posts...');
      const posts = (await collectOwnPosts(handle, Date.now() - CONFIG.daysBack * 86400000, (list) => list.length >= CONFIG.maxPosts)).slice(0, CONFIG.maxPosts);
      tap.listeners.delete(meListener);
      if (!state.me && posts[0]) state.me = posts[0].author;
      if (!posts.length) { setStatus(`No posts in the last ${CONFIG.daysBack} days.`); return; }
      state.postsChecked = 0;
      let i = 0;
      for (const post of posts) {
        if (state.stop || state.destroyed) break;
        i++;
        setStatus(`Post ${i}/${posts.length}: reading likes and replies...`);
        const got = await engagersOf(handle, post);
        state.postsChecked++;
        const touched = new Map();
        for (const u of got.likers) touched.set(u.id, { u, like: true, reply: false });
        for (const u of got.repliers) {
          const t = touched.get(u.id);
          touched.set(u.id, { u: t ? { ...t.u, ...stripNulls(u) } : u, like: !!(t && t.like), reply: true });
        }
        for (const { u, like, reply } of touched.values()) {
          const p = state.people.get(u.id) || { user: u, posts: 0, likes: 0, replies: 0 };
          p.user = { ...p.user, ...stripNulls(u) };
          p.posts++;
          if (like) p.likes++;
          if (reply) p.replies++;
          state.people.set(u.id, p);
        }
        await sleep(jitter(CONFIG.postDelayMs));
      }
      const candidates = Array.from(state.people.values()).filter((p) => p.posts >= CONFIG.minEngagedPosts);
      const unknown = candidates.filter((p) => p.user.youFollow === null).map((p) => p.user.id);
      if (CONFIG.requireYouFollow && unknown.length && CONFIG.scanFollowingList && !state.stop) {
        const ids = await scanFollowing(handle, unknown);
        for (const p of candidates) if (p.user.youFollow === null) p.user.youFollow = ids.has(p.user.id) ? true : (ids.size >= CONFIG.maxFollowingScan ? null : false);
      }
      spaNavigate(`/${handle}`);
      compute();
    } finally {
      tap.listeners.delete(meListener);
      state.running = false;
      render();
    }
  }

  function stripNulls(u) {
    const out = {};
    for (const [k, v] of Object.entries(u)) if (v !== null && v !== undefined && v !== '') out[k] = v;
    return out;
  }

  function compute() {
    const skip = new Set(CONFIG.excludeHandles.map(lower));
    const myWords = bioKeywords(state.me ? state.me.bio : '');
    const myBracket = bracketIndex(state.me ? state.me.followers : 0);
    const list = Array.from(state.people.values()).filter((p) => {
      if (p.posts < CONFIG.minEngagedPosts || skip.has(lower(p.user.handle))) return false;
      if (CONFIG.requireYouFollow && p.user.youFollow !== true) return false;
      if (CONFIG.requireFollowsYou && p.user.followsYou !== true) return false;
      return true;
    }).map((p) => {
      const words = bioKeywords(p.user.bio);
      const shared = Array.from(words).filter((w) => myWords.has(w));
      const union = new Set([...words, ...myWords]).size;
      const b = bracketIndex(p.user.followers);
      return {
        id: p.user.id, handle: p.user.handle, name: p.user.name, url: `https://x.com/${p.user.handle}`,
        followers: p.user.followers, bracket: BRACKETS[b], bio: p.user.bio,
        engagedPosts: p.posts, likes: p.likes, replies: p.replies,
        frequency: state.postsChecked ? p.posts / state.postsChecked : 0,
        youFollow: p.user.youFollow, followsYou: p.user.followsYou,
        sharedKeywords: shared, overlap: union ? shared.length / union : 0, fit: bracketFit(b, myBracket)
      };
    });
    const maxPosts = Math.max(1, ...list.map((r) => r.engagedPosts));
    const maxOverlap = Math.max(0.0001, ...list.map((r) => r.overlap));
    for (const r of list) {
      r.score = Math.round((CONFIG.weightFrequency * (r.engagedPosts / maxPosts) + CONFIG.weightSize * r.fit + CONFIG.weightBio * (r.overlap / maxOverlap)) * 1000) / 1000;
    }
    state.results = list.sort((a, b) => b.score - a.score);
    lsSet('last', { handle: state.handle, at: nowIso(), results: state.results.slice(0, 100).map((r) => ({ handle: r.handle, score: r.score, engagedPosts: r.engagedPosts })) });
    const meNote = state.me ? `You: ${state.me.followers ?? '?'} followers (${BRACKETS[myBracket]}), ${myWords.size} bio keywords.` : '';
    setStatus(`${state.postsChecked} posts checked, ${state.people.size} accounts engaged, ${state.results.length} ranked. ${meNote}`);
    render();
    return state.results;
  }

  // ==========================================
  // EXPORTS AND PANEL
  // ==========================================

  function exportJson() {
    download(JSON.stringify({ handle: state.handle, exportedAt: nowIso(), config: CONFIG, me: state.me ? { handle: state.me.handle, followers: state.me.followers, bio: state.me.bio } : null, postsChecked: state.postsChecked, results: state.results }, null, 2), 'json', 'application/json');
  }

  function exportCsv() {
    download(toCsv(state.results.map((r) => ({ ...r, sharedKeywords: r.sharedKeywords.join(' '), frequency: r.frequency.toFixed(3), overlap: r.overlap.toFixed(3) })),
      ['handle', 'name', 'url', 'score', 'engagedPosts', 'likes', 'replies', 'frequency', 'followers', 'bracket', 'sharedKeywords', 'overlap', 'youFollow', 'followsYou', 'bio', 'id']), 'csv', 'text/csv');
  }

  const ui = {};

  function setStatus(text) { if (ui.status) ui.status.textContent = text; }

  function buildPanel() {
    const p = makePanel('🤝 Collab Finder', '', () => destroy());
    ui.cleanup = p.cleanup;
    ui.btnRun = h('button', { text: 'Find collaborators', onclick: () => run() });
    ui.btnStop = h('button', { class: 's', text: 'Stop', onclick: () => { state.stop = true; } });
    ui.status = h('div', { class: 'st', text: 'Open your own profile and press Find collaborators.' });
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
    const t = h('table', {}, h('tr', {}, h('th', { text: 'Account' }), h('th', { text: 'Score' }), h('th', { text: 'Engaged' }), h('th', { text: 'Shared bio words' })));
    for (const r of state.results.slice(0, 200)) {
      t.append(h('tr', {},
        h('td', {}, h('a', { href: r.url, target: '_blank', rel: 'noopener', text: '@' + r.handle }), h('div', { class: 'st', text: `${r.followers ?? '?'} followers · ${r.bracket}` })),
        h('td', { class: 'hi', text: r.score.toFixed(2) }),
        h('td', { text: `${r.engagedPosts}/${state.postsChecked} posts` }),
        h('td', { text: r.sharedKeywords.slice(0, 6).join(', ') || '-' })));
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
    config: CONFIG,
    data: () => ({ me: state.me, postsChecked: state.postsChecked, results: state.results }),
    export: exportJson,
    exportCsv,
    destroy
  };
  console.log('🤝 Collab Finder ready. Console: XActions.collabFinder');
})();
