// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🕰️ Posting Clock
 * ============================================================
 *
 * @name        postingClock.js
 * @description Show when an account posts: an hour by weekday heatmap in your local time and
 *              in UTC, with counts and the most active window, from its profile or a from: search.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com/USERNAME or x.com/search
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. The panel fills in the @handle (or the search) from the page. Press Start.
 *    It scrolls the timeline and reads post times from X's own responses.
 * 5. The heatmap updates as posts come in. Switch between local time and UTC
 *    with the selector. Export JSON or CSV any time.
 *
 * A profile timeline only goes back so far (often a few thousand posts). For
 * older posts run it on a search such as `from:USERNAME since:2024-01-01
 * until:2024-07-01`, or collect with searchDateSlicer first.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * target            Profile (@handle) or search query. Empty = the current page.
 * maxPosts          Stop after this many posts.
 * includeReplies    Count replies (on a profile this opens the Replies tab).
 * includeRetweets   Count reposts (the time is when the account reposted).
 * onlyAuthor        On a profile, keep only posts written by that account.
 * activeWindowHours Length of the "most active window" to look for.
 * scrollDelay       ms to wait after each scroll (plus random jitter).
 * stallScrolls      Scrolls with nothing new before the timeline counts as finished.
 * navTimeoutMs      How long to wait for X to answer after opening the page.
 * backoffBaseMs     First wait after a rate limit; doubles each time, up to backoffMaxMs.
 * backoffMaxMs      Longest single wait after a rate limit.
 */

(() => {
  'use strict';

  const CONFIG = {
    target: '',             // @handle or search query; empty = current page
    maxPosts: 2000,         // stop after this many posts
    includeReplies: true,   // replies count as activity
    includeRetweets: true,  // reposts count as activity (time of the repost)
    onlyAuthor: true,       // on a profile, drop posts by other accounts
    activeWindowHours: 3,   // size of the most active window
    scrollDelay: 1600,      // ms after each scroll (plus jitter)
    stallScrolls: 4,        // scrolls with nothing new = end
    navTimeoutMs: 15000,    // wait for the first response
    backoffBaseMs: 60000,   // first wait after a rate limit
    backoffMaxMs: 900000,   // longest wait after a rate limit
  };

  const EXTRA_CSS = `
    table.heat { border-collapse: collapse; margin: 6px 0; font-size: 9px; }
    table.heat td, table.heat th { width: 12px; height: 15px; padding: 0; text-align: center; color: #8899a6; font-weight: 400; }
    table.heat td.c { border: 1px solid #15202b; border-radius: 2px; color: #e7e9ea; font-size: 8px; }
    table.heat th.day { width: 28px; text-align: left; }
    .zone { display: flex; gap: 8px; align-items: center; margin-top: 6px; }
    .zone select { width: auto; }
  `;

  const ID = 'postingClock';
  const TITLE = '🕰️ Posting Clock';
  const LS_POSTS = 'xactions.' + ID + '.posts';
  const LS_UI = 'xactions.' + ID + '.ui';
  const TIMELINE_OPS = new Set(['UserTweets', 'UserTweetsAndReplies', 'UserMedia', 'SearchTimeline', 'ListLatestTweetsTimeline',
    'Likes', 'Bookmarks', 'HomeTimeline', 'HomeLatestTimeline', 'CommunityTweetsTimeline']);
  const RESERVED = new Set(['home', 'explore', 'search', 'notifications', 'messages', 'i', 'settings', 'compose', 'login', 'logout',
    'signup', 'tos', 'privacy', 'hashtag', 'lists', 'communities', 'premium', 'jobs', 'bookmarks']);

  const prev = window.XActions && window.XActions[ID];
  if (prev && typeof prev.destroy === 'function') { try { prev.destroy(); } catch (e) { /* ignore */ } }

  // ==========================================
  // SMALL UTILITIES
  // ==========================================

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const jitter = (ms) => ms + Math.floor(Math.random() * Math.max(200, ms * 0.3));
  const today = () => new Date().toISOString().slice(0, 10);
  const fmtInt = (n) => Number(n || 0).toLocaleString();
  const pct = (part, whole) => (whole ? Math.round((part / whole) * 1000) / 10 : 0);

  function fmtDuration(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    const m = Math.floor(s / 60);
    return m > 0 ? m + 'm ' + (s % 60) + 's' : s + 's';
  }

  function csvCell(v) {
    let s = v === null || v === undefined ? '' : String(v);
    if (/^[=+\-@]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }

  function csvTable(header, rows) {
    return [header.map(csvCell).join(','), ...rows.map((r) => r.map(csvCell).join(','))].join('\r\n');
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
    try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch (e) { return false; }
  }

  function snippet(text, n) {
    const t = String(text || '').replace(/\s+/g, ' ').trim();
    return t.length > n ? t.slice(0, n - 1) + '…' : t;
  }

  // ==========================================
  // POST PARSING (from X's GraphQL JSON)
  // ==========================================

  function countOrNull(...values) {
    for (const v of values) if (typeof v === 'number' && Number.isFinite(v)) return v;
    return null;
  }

  function userFromResult(userResult) {
    const u = (userResult && (userResult.result || userResult)) || null;
    if (!u) return { id: '', handle: '', name: '', followers: null };
    const legacy = u.legacy || {};
    const core = u.core || {};
    const counts = u.relationship_counts || {};
    return {
      id: u.rest_id || '',
      handle: core.screen_name || legacy.screen_name || '',
      name: core.name || legacy.name || '',
      followers: countOrNull(legacy.followers_count, counts.followers),
    };
  }

  function tweetNode(result) {
    if (!result) return null;
    const node = result.__typename === 'TweetWithVisibilityResults' ? result.tweet : result;
    return node && node.rest_id && node.legacy ? node : null;
  }

  /** Tweet nodes of a payload; skips ads, stops at each tweet (quoted posts are not counted twice). */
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

  /** A compact post record with the fields the analysis needs. */
  function parseTweet(raw) {
    const legacy = raw.legacy || {};
    const author = userFromResult(raw.core && raw.core.user_results);
    const note = raw.note_tweet && raw.note_tweet.note_tweet_results && raw.note_tweet.note_tweet_results.result;
    const rtRaw = tweetNode(legacy.retweeted_status_result && legacy.retweeted_status_result.result);
    const entities = (note && note.entity_set) || legacy.entities || {};
    const urls = (entities.urls || (legacy.entities && legacy.entities.urls) || []).map((u) => u.expanded_url || u.url).filter(Boolean);
    const media = (legacy.extended_entities && legacy.extended_entities.media) || (legacy.entities && legacy.entities.media) || [];
    let original = null;
    if (rtRaw) {
      const o = parseTweet(rtRaw);
      original = { id: o.id, url: o.url, handle: o.author.handle, text: o.text, lang: o.lang, urls: o.urls, hashtags: o.hashtags, mentions: o.mentions };
    }
    return {
      id: raw.rest_id,
      url: 'https://x.com/' + (author.handle || 'i') + '/status/' + raw.rest_id,
      createdAt: legacy.created_at ? new Date(legacy.created_at).toISOString() : null,
      author,
      text: (note && note.text) || legacy.full_text || '',
      lang: legacy.lang || '',
      urls,
      hashtags: (entities.hashtags || (legacy.entities && legacy.entities.hashtags) || []).map((h) => h.text).filter(Boolean),
      mentions: (entities.user_mentions || (legacy.entities && legacy.entities.user_mentions) || []).map((m) => m.screen_name).filter(Boolean),
      mediaCount: media.length,
      isReply: !!legacy.in_reply_to_status_id_str,
      isQuote: !!legacy.is_quote_status,
      isRetweet: !!rtRaw,
      retweetOf: original,
      likes: legacy.favorite_count || 0,
      views: raw.views && raw.views.count ? parseInt(raw.views.count, 10) : null,
      source: 'graphql',
    };
  }

  /** Fallback for posts X renders from its cache without a new response: fewer fields, marked source "dom". */
  function parseArticle(article) {
    const timeEl = article.querySelector('time');
    const link = timeEl && timeEl.closest('a[href*="/status/"]');
    const m = link && link.getAttribute('href').match(/^\/([^/]+)\/status\/(\d+)/);
    if (!m) return null;
    const textEl = article.querySelector('[data-testid="tweetText"]');
    const text = textEl ? textEl.innerText : '';
    const social = article.querySelector('[data-testid="socialContext"]');
    const isRetweet = !!social && /repost|retweet/i.test(social.textContent || '');
    const urls = [];
    const hashtags = [];
    if (textEl) {
      for (const a of textEl.querySelectorAll('a[href]')) {
        const href = a.getAttribute('href') || '';
        if (href.startsWith('/hashtag/')) hashtags.push(decodeURIComponent(href.slice(9).split('?')[0]));
        else if (/^https?:\/\/t\.co\//.test(href)) {
          const shown = (a.textContent || '').replace(/…$/, '').trim();
          if (shown) urls.push(/^https?:\/\//.test(shown) ? shown : 'https://' + shown);
        }
      }
    }
    return {
      id: m[2],
      url: 'https://x.com/' + m[1] + '/status/' + m[2],
      createdAt: timeEl.getAttribute('datetime'),
      author: { id: '', handle: m[1], name: '', followers: null },
      text,
      lang: (textEl && textEl.getAttribute('lang')) || '',
      urls,
      hashtags,
      mentions: (text.match(/@\w{1,15}/g) || []).map((s) => s.slice(1)),
      mediaCount: article.querySelectorAll('[data-testid="tweetPhoto"], [data-testid="videoPlayer"]').length,
      isReply: false,
      isQuote: false,
      isRetweet,
      retweetOf: null,
      likes: 0,
      views: null,
      source: 'dom',
    };
  }

  // ==========================================
  // STATE
  // ==========================================

  /** id -> post record */
  const store = new Map();
  const rt = {
    listening: false,
    running: false,
    stopRequested: false,
    destroyed: false,
    target: null,          // { kind: 'profile' | 'search' | 'page', value, path, label }
    rateLimitedAt: 0,
    backoffLevel: 0,
    responses: 0,
    startedAt: 0,
    result: null,
    dirty: false,
  };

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

  const normQ = (q) => String(q || '').replace(/\s+/g, ' ').trim().toLowerCase();

  /** Should this post count for the current target? */
  function keep(rec) {
    const t = rt.target;
    if (!rec || !rec.id) return false;
    if (rec.isRetweet && !CONFIG.includeRetweets) return false;
    if (rec.isReply && !CONFIG.includeReplies) return false;
    if (t && t.kind === 'profile' && CONFIG.onlyAuthor && rec.author.handle &&
      rec.author.handle.toLowerCase() !== t.value.toLowerCase()) return false;
    return true;
  }

  function addPost(rec) {
    const existing = store.get(rec.id);
    if (existing && !(existing.source === 'dom' && rec.source === 'graphql')) return false;
    store.set(rec.id, rec);
    rt.dirty = true;
    return !existing;
  }

  function onResponse(op, url, body, status, json) {
    if (rt.destroyed) return;
    if (status === 429 || (json && Array.isArray(json.errors) && json.errors.some((e) => /rate limit/i.test(e && e.message)))) {
      rt.rateLimitedAt = Date.now();
      return;
    }
    if (!rt.listening || !json || !TIMELINE_OPS.has(op)) return;
    const t = rt.target;
    if (t && t.kind === 'search') {
      if (op !== 'SearchTimeline') return;
      const vars = readVariables(url, body);
      if (vars && vars.rawQuery && normQ(vars.rawQuery) !== normQ(t.value)) return;
    }
    if (t && t.kind === 'profile' && !['UserTweets', 'UserTweetsAndReplies', 'UserMedia'].includes(op)) return;
    const nodes = [];
    try { collectTweetNodes(json, nodes); } catch (e) { return; }
    rt.responses++;
    let added = 0;
    for (const node of nodes) {
      try {
        const rec = parseTweet(node);
        if (keep(rec) && addPost(rec)) added++;
      } catch (e) { /* skip one malformed post */ }
    }
    rt.lastAdded = added;
    scheduleRender();
  }

  function domSweep() {
    let added = 0;
    for (const article of document.querySelectorAll('[data-testid="primaryColumn"] article[data-testid="tweet"]')) {
      try {
        const rec = parseArticle(article);
        if (rec && !store.has(rec.id) && keep(rec) && addPost(rec)) added++;
      } catch (e) { /* skip */ }
    }
    if (added) scheduleRender();
    return added;
  }

  // ==========================================
  // TARGET AND NAVIGATION
  // ==========================================

  function navigate(path) {
    history.pushState({}, '', path);
    window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
  }

  /** What the current page shows: a profile handle, a search query, or neither. */
  function targetFromPage() {
    if (location.pathname.startsWith('/search')) {
      const q = new URLSearchParams(location.search).get('q') || '';
      return q;
    }
    const seg = location.pathname.split('/').filter(Boolean)[0] || '';
    if (/^\w{1,15}$/.test(seg) && !RESERVED.has(seg.toLowerCase())) return '@' + seg;
    return '';
  }

  function resolveTarget(input) {
    const value = String(input || '').trim();
    if (!value) return null;
    if (/^@?\w{1,15}$/.test(value) && !RESERVED.has(value.replace(/^@/, '').toLowerCase())) {
      const handle = value.replace(/^@/, '');
      return { kind: 'profile', value: handle, path: '/' + handle + (CONFIG.includeReplies ? '/with_replies' : ''), label: '@' + handle };
    }
    return { kind: 'search', value, path: '/search?q=' + encodeURIComponent(value) + '&src=typed_query&f=live', label: value };
  }

  function pageShowsRateLimit() {
    const toast = document.querySelector('[data-testid="toast"]');
    if (toast && /rate limit|try again later/i.test(toast.textContent || '')) return true;
    const primary = document.querySelector('[data-testid="primaryColumn"]');
    if (!primary) return false;
    return Array.from(primary.querySelectorAll('button, [role="button"]'))
      .some((b) => /^(retry|try again)$/i.test((b.textContent || '').trim()));
  }

  async function waitFor(check, timeoutMs) {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      if (rt.destroyed || rt.stopRequested) return false;
      if (check()) return true;
      await sleep(200);
    }
    return !!check();
  }

  async function rateLimitWait() {
    const wait = Math.min(CONFIG.backoffMaxMs, CONFIG.backoffBaseMs * Math.pow(2, rt.backoffLevel));
    rt.backoffLevel++;
    log('⏳ X is rate limiting. Waiting ' + fmtDuration(wait) + ', then reopening the timeline.');
    const until = Date.now() + wait;
    while (Date.now() < until) {
      if (rt.destroyed || rt.stopRequested) return;
      setStatus('rate limited, retry in ' + fmtDuration(until - Date.now()));
      await sleep(1000);
    }
    rt.rateLimitedAt = 0;
    // Leaving and reopening the page makes X load it again (no button is pressed)
    navigate('/explore');
    await sleep(1500);
    navigate(rt.target.path);
    await sleep(2500);
  }

  // ==========================================
  // COLLECTION
  // ==========================================

  async function start(input) {
    if (rt.running) { log('Already running.'); return; }
    const raw = typeof input === 'string' ? input : (ui.target ? ui.target.value : '') || CONFIG.target || targetFromPage();
    const target = resolveTarget(raw);
    if (!target) { log('⚠️ Type a @handle or a search query first.'); return; }
    const saved = lsGet(LS_POSTS, null);
    if (store.size && saved && saved.target && saved.target.path !== target.path) {
      store.clear();
      log('Started a new target, so the previous posts were cleared.');
    }
    rt.target = target;
    rt.running = true;
    rt.listening = true;
    rt.stopRequested = false;
    rt.startedAt = Date.now();
    rt.backoffLevel = 0;
    updateButtons();
    log('▶️ Collecting ' + target.label + ' (up to ' + fmtInt(CONFIG.maxPosts) + ' posts).');

    try {
      const here = location.pathname + location.search;
      const responsesBefore = rt.responses;
      if (here !== target.path) navigate(target.path);
      window.scrollTo(0, 0);
      await waitFor(() => rt.responses > responsesBefore, here === target.path ? 3000 : CONFIG.navTimeoutMs);
      domSweep();

      let stalls = 0;
      while (!rt.stopRequested && !rt.destroyed && store.size < CONFIG.maxPosts && stalls < CONFIG.stallScrolls) {
        const sizeBefore = store.size;
        const responses = rt.responses;
        window.scrollTo(0, document.documentElement.scrollHeight);
        await waitFor(() => rt.responses > responses || rt.rateLimitedAt > 0, jitter(CONFIG.scrollDelay) + 2500);
        domSweep();
        if (rt.rateLimitedAt > 0 || pageShowsRateLimit()) {
          await rateLimitWait();
          stalls = 0;
          continue;
        }
        if (store.size > sizeBefore) { stalls = 0; rt.backoffLevel = 0; } else stalls++;
        setStatus('collecting, ' + fmtInt(store.size) + ' posts, ' + fmtDuration(Date.now() - rt.startedAt));
        persist();
        await sleep(jitter(Math.round(CONFIG.scrollDelay / 3)));
      }
      const why = rt.stopRequested ? 'Stopped.' : store.size >= CONFIG.maxPosts ? 'Reached maxPosts.' : 'End of timeline (nothing new after ' + CONFIG.stallScrolls + ' scrolls).';
      log('🏁 ' + why + ' ' + fmtInt(store.size) + ' posts.');
      setStatus('done, ' + fmtInt(store.size) + ' posts');
    } finally {
      rt.running = false;
      persist(true);
      render();
      updateButtons();
    }
  }

  function stop() {
    rt.stopRequested = true;
    rt.listening = false;
    setStatus('stopping');
  }

  function clearData() {
    store.clear();
    rt.result = null;
    try { localStorage.removeItem(LS_POSTS); } catch (e) { /* ignore */ }
    log('🗑️ Cleared collected posts.');
    render();
  }

  let lastPersist = 0;
  let persistWarned = false;

  function persist(force) {
    if (!rt.dirty && !force) return;
    if (!force && Date.now() - lastPersist < 5000) return;
    lastPersist = Date.now();
    rt.dirty = false;
    const posts = Array.from(store.values()).slice(-CONFIG.maxPosts);
    const payload = { v: 1, savedAt: new Date().toISOString(), target: rt.target, posts };
    if (lsSet(LS_POSTS, payload)) return;
    // Too big for localStorage: keep a trimmed copy (shorter text) instead
    const slim = posts.map((p) => Object.assign({}, p, { text: snippet(p.text, 400), retweetOf: p.retweetOf ? Object.assign({}, p.retweetOf, { text: snippet(p.retweetOf.text, 200) }) : null }));
    if (!lsSet(LS_POSTS, Object.assign({}, payload, { posts: slim, trimmed: true })) && !persistWarned) {
      persistWarned = true;
      log('⚠️ Browser storage is full: posts stay in memory only until you reload. Export before leaving.');
    }
  }

  function restore() {
    const saved = lsGet(LS_POSTS, null);
    if (!saved || !Array.isArray(saved.posts)) return;
    for (const p of saved.posts) if (p && p.id) store.set(p.id, p);
    rt.target = saved.target || null;
    if (store.size) log('💾 Restored ' + fmtInt(store.size) + ' posts' + (rt.target ? ' for ' + rt.target.label : '') + (saved.trimmed ? ' (texts shortened to fit storage)' : '') + '. Press Start to add more, or Clear.');
  }

  function posts() {
    return Array.from(store.values()).sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
  }

  function exportMeta() {
    return {
      script: ID,
      exportedAt: new Date().toISOString(),
      target: rt.target ? { kind: rt.target.kind, value: rt.target.value } : null,
      posts: store.size,
      settings: { includeReplies: CONFIG.includeReplies, includeRetweets: CONFIG.includeRetweets, onlyAuthor: CONFIG.onlyAuthor },
    };
  }

  function exportAs(fmt) {
    if (!store.size) { log('Nothing to export yet.'); return; }
    rt.result = analyze(posts());
    const f = String(fmt || 'json').toLowerCase();
    const exporter = EXPORTS.find((e) => e.ext === f || e.label.toLowerCase() === f) || EXPORTS[0];
    download(exporter.build(rt.result), exporter.ext, exporter.mime);
    log('💾 Exported ' + exporter.label + '.');
  }

  // ==========================================
  // PANEL (Shadow DOM)
  // ==========================================

  let host = null;
  const ui = {};
  const cleanups = [];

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
    .panel { position: fixed; top: 70px; right: 20px; width: 400px; max-height: 88vh; display: flex; flex-direction: column;
      background: #15202b; color: #e7e9ea; border: 1px solid #38444d; border-radius: 14px; z-index: 2147483647;
      font: 13px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; box-shadow: 0 8px 28px rgba(0,0,0,.5); }
    .head { display: flex; align-items: center; justify-content: space-between; padding: 9px 12px; background: #1d9bf0;
      color: #fff; font-weight: 700; border-radius: 13px 13px 0 0; cursor: move; user-select: none; }
    .head button { background: rgba(255,255,255,.18); border: 0; color: #fff; border-radius: 6px; width: 24px; height: 22px; cursor: pointer; margin-left: 4px; }
    .body { padding: 10px 12px; overflow-y: auto; }
    .panel.min .body { display: none; }
    label { display: block; color: #8899a6; font-size: 11px; margin: 6px 0 2px; }
    input, select { width: 100%; box-sizing: border-box; background: #192734; color: #e7e9ea; border: 1px solid #38444d; border-radius: 8px; padding: 6px 8px; font-size: 12px; }
    .btns { display: flex; flex-wrap: wrap; gap: 6px; margin: 8px 0; }
    button.b { flex: 1 1 auto; border: 0; border-radius: 9px; padding: 7px 10px; font-weight: 700; cursor: pointer; color: #fff; background: #38444d; font-size: 12px; }
    button.b:disabled { opacity: .4; cursor: default; }
    button.go { background: #00ba7c; color: #04120c; }
    button.red { background: #f4212e; }
    .line { color: #8899a6; font-size: 12px; margin: 3px 0; word-break: break-word; }
    .line b { color: #e7e9ea; font-weight: 600; }
    .results { margin-top: 8px; }
    .results h4 { margin: 10px 0 4px; font-size: 12px; color: #e7e9ea; }
    .list { margin: 0; padding: 0; list-style: none; }
    .list li { display: flex; justify-content: space-between; gap: 8px; padding: 2px 0; border-bottom: 1px solid #22303c; font-size: 12px; }
    .list li span:first-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .list li span:last-child { color: #8899a6; font-variant-numeric: tabular-nums; flex: 0 0 auto; }
    .bar { height: 6px; background: #1d9bf0; border-radius: 3px; margin: 1px 0 4px; }
    .muted { color: #8899a6; font-size: 11px; }
    a { color: #1d9bf0; text-decoration: none; }
    .log { background: #0d1319; border-radius: 9px; padding: 6px 8px; font: 11px/1.45 ui-monospace, Menlo, monospace; color: #8899a6;
      max-height: 110px; overflow-y: auto; margin-top: 8px; white-space: pre-wrap; }
  ` + EXTRA_CSS;

  function buildPanel() {
    host = document.createElement('div');
    host.id = 'xactions-' + ID;
    const root = host.attachShadow({ mode: 'open' });
    root.appendChild(el('style', { text: CSS }));
    ui.target = el('input', { type: 'text', placeholder: '@handle or a search like from:someone' });
    ui.target.value = CONFIG.target || targetFromPage() || (rt.target ? (rt.target.kind === 'profile' ? '@' : '') + rt.target.value : '');
    ui.start = el('button', { class: 'b go', text: 'Start', onclick: () => start() });
    ui.stop = el('button', { class: 'b red', text: 'Stop', onclick: () => stop() });
    ui.status = el('b', { text: 'idle' });
    ui.count = el('b', { text: '0' });
    ui.results = el('div', { class: 'results' });
    ui.log = el('div', { class: 'log' });
    const exportBtns = EXPORTS.map((e) => el('button', { class: 'b', text: e.label, onclick: () => exportAs(e.ext) }));
    const panel = el('div', { class: 'panel' }, [
      el('div', { class: 'head' }, [
        el('span', { text: TITLE }),
        el('span', null, [
          el('button', { title: 'Minimize', text: '_', onclick: () => panel.classList.toggle('min') }),
          el('button', { title: 'Close', text: 'x', onclick: () => destroy() }),
        ]),
      ]),
      el('div', { class: 'body' }, [
        el('label', { text: 'Profile (@handle) or search query' }), ui.target,
        el('div', { class: 'btns' }, [ui.start, ui.stop, el('button', { class: 'b', text: 'Clear', onclick: () => clearData() })]),
        el('div', { class: 'line' }, ['Status: ', ui.status]),
        el('div', { class: 'line' }, ['Posts: ', ui.count]),
        el('div', { class: 'btns' }, exportBtns),
        ui.results,
        ui.log,
        el('div', { class: 'muted', text: 'Read only: this script opens pages and scrolls. It never clicks like, follow or any other action.' }),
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
    const onMove = (e) => {
      if (!drag) return;
      panel.style.left = Math.max(0, e.clientX - drag.dx) + 'px';
      panel.style.top = Math.max(0, e.clientY - drag.dy) + 'px';
      panel.style.right = 'auto';
    };
    const onUp = () => {
      if (!drag) return;
      drag = null;
      const r = panel.getBoundingClientRect();
      lsSet(LS_UI, { left: Math.round(r.left), top: Math.round(r.top) });
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    cleanups.push(() => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); });
  }

  /** A ranked list: [[label, count, href?], ...] with optional bars. */
  function rankedList(rows, opts) {
    const o = opts || {};
    const max = rows.reduce((m, r) => Math.max(m, r[1]), 0) || 1;
    const ul = el('ul', { class: 'list' });
    for (const r of rows) {
      const name = r[2] ? el('a', { href: r[2], target: '_blank', rel: 'noopener', text: r[0] }) : el('span', { text: r[0] });
      const li = el('li', null, [r[2] ? el('span', null, [name]) : name, el('span', { text: r[3] !== undefined ? r[3] : fmtInt(r[1]) })]);
      ul.appendChild(li);
      if (o.bars) {
        const bar = el('div', { class: 'bar' });
        bar.style.width = Math.max(2, Math.round((r[1] / max) * 100)) + '%';
        ul.appendChild(bar);
      }
    }
    return ul;
  }

  function setStatus(text) { if (ui.status) ui.status.textContent = text; }

  function log(msg) {
    console.log('[XActions ' + ID + '] ' + msg);
    if (!ui.log) return;
    ui.log.insertBefore(document.createTextNode(new Date().toISOString().slice(11, 19) + ' ' + msg + '\n'), ui.log.firstChild);
    while (ui.log.childNodes.length > 200) ui.log.removeChild(ui.log.lastChild);
  }

  let renderTimer = null;

  function scheduleRender() {
    if (renderTimer) return;
    renderTimer = setTimeout(() => { renderTimer = null; render(); }, 1200);
  }

  function render() {
    if (!ui.count || rt.destroyed) return;
    ui.count.textContent = fmtInt(store.size) + (rt.target ? ' from ' + rt.target.label : '');
    ui.results.textContent = '';
    if (!store.size) { ui.results.appendChild(el('div', { class: 'muted', text: 'No posts yet. Press Start.' })); return; }
    rt.result = analyze(posts());
    try { renderResults(ui.results, rt.result); } catch (e) { ui.results.appendChild(el('div', { class: 'muted', text: 'Could not draw results: ' + e.message })); }
  }

  function updateButtons() {
    if (!ui.start) return;
    ui.start.disabled = rt.running;
    ui.stop.disabled = !rt.running;
  }

  function destroy() {
    rt.destroyed = true;
    rt.stopRequested = true;
    rt.listening = false;
    persist(true);
    removeTap();
    if (renderTimer) clearTimeout(renderTimer);
    for (const fn of cleanups.splice(0)) { try { fn(); } catch (e) { /* ignore */ } }
    if (host) host.remove();
    console.log('[XActions ' + ID + '] Closed.');
  }

  // ==========================================
  // ANALYSIS: hour x weekday heatmap
  // ==========================================

  const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  let zoneView = 'local';

  function emptyGrid() { return DAYS.map(() => new Array(24).fill(0)); }

  function localZone() {
    let name = 'local';
    try { name = Intl.DateTimeFormat().resolvedOptions().timeZone || 'local'; } catch (e) { /* ignore */ }
    const off = -new Date().getTimezoneOffset();
    const sign = off >= 0 ? '+' : '-';
    const abs = Math.abs(off);
    return name + ' (UTC' + sign + String(Math.floor(abs / 60)).padStart(2, '0') + ':' + String(abs % 60).padStart(2, '0') + ')';
  }

  const hh = (h) => String(((h % 24) + 24) % 24).padStart(2, '0') + ':00';

  /** Totals, peak cell, busiest weekday and the best window of `w` consecutive hours. */
  function summarizeGrid(grid, w) {
    const hours = new Array(24).fill(0);
    const days = new Array(7).fill(0);
    let total = 0;
    let peak = { day: 0, hour: 0, count: -1 };
    grid.forEach((row, d) => row.forEach((n, h) => {
      hours[h] += n;
      days[d] += n;
      total += n;
      if (n > peak.count) peak = { day: d, hour: h, count: n };
    }));
    const width = Math.max(1, Math.min(23, Math.round(w)));
    let best = { start: 0, count: -1 };
    let quiet = { start: 0, count: Infinity };
    for (let s = 0; s < 24; s++) {
      let sum = 0;
      for (let i = 0; i < width; i++) sum += hours[(s + i) % 24];
      if (sum > best.count) best = { start: s, count: sum };
      if (sum < quiet.count) quiet = { start: s, count: sum };
    }
    const busiestDay = days.indexOf(Math.max(...days));
    return {
      total,
      hourTotals: hours,
      dayTotals: DAYS.map((d, i) => ({ day: d, count: days[i] })),
      peakCell: { day: DAYS[peak.day], hour: hh(peak.hour), count: Math.max(0, peak.count) },
      busiestDay: { day: DAYS[busiestDay], count: days[busiestDay], share: pct(days[busiestDay], total) },
      mostActiveWindow: { from: hh(best.start), to: hh(best.start + width), hours: width, count: best.count, share: pct(best.count, total) },
      quietestWindow: { from: hh(quiet.start), to: hh(quiet.start + width), hours: width, count: quiet.count, share: pct(quiet.count, total) },
    };
  }

  function analyze(list) {
    const local = emptyGrid();
    const utc = emptyGrid();
    let first = null;
    let last = null;
    let used = 0;
    for (const p of list) {
      const t = Date.parse(p.createdAt);
      if (!Number.isFinite(t)) continue;
      const d = new Date(t);
      local[(d.getDay() + 6) % 7][d.getHours()]++;
      utc[(d.getUTCDay() + 6) % 7][d.getUTCHours()]++;
      used++;
      if (first === null || t < first) first = t;
      if (last === null || t > last) last = t;
    }
    const spanDays = first !== null ? Math.max(1, (last - first) / 86400000) : 0;
    return {
      posts: used,
      firstPost: first !== null ? new Date(first).toISOString() : null,
      lastPost: last !== null ? new Date(last).toISOString() : null,
      postsPerDay: spanDays ? Math.round((used / spanDays) * 100) / 100 : 0,
      localZone: localZone(),
      local: { grid: local, summary: summarizeGrid(local, CONFIG.activeWindowHours) },
      utc: { grid: utc, summary: summarizeGrid(utc, CONFIG.activeWindowHours) },
    };
  }

  function renderResults(box, r) {
    const view = r[zoneView];
    const s = view.summary;
    const select = el('select', { onchange: (e) => { zoneView = e.target.value; render(); } }, [
      el('option', { value: 'local', text: 'Local: ' + r.localZone }),
      el('option', { value: 'utc', text: 'UTC' }),
    ]);
    select.value = zoneView;
    box.appendChild(el('div', { class: 'zone' }, [el('span', { class: 'muted', text: 'Time zone' }), select]));

    const max = Math.max(1, ...view.grid.map((row) => Math.max(...row)));
    const table = el('table', { class: 'heat' });
    const head = el('tr', null, [el('th', { class: 'day' })]);
    for (let h = 0; h < 24; h++) head.appendChild(el('th', { text: h % 3 === 0 ? String(h) : '' }));
    table.appendChild(head);
    view.grid.forEach((row, d) => {
      const tr = el('tr', null, [el('th', { class: 'day', text: DAYS[d] })]);
      row.forEach((n, h) => {
        const td = el('td', { class: 'c', title: DAYS[d] + ' ' + hh(h) + ' to ' + hh(h + 1) + ': ' + n + ' posts' });
        td.style.background = n ? 'rgba(29,155,240,' + (0.15 + 0.85 * (n / max)).toFixed(2) + ')' : '#192734';
        if (n && max <= 9) td.textContent = String(n);
        tr.appendChild(td);
      });
      table.appendChild(tr);
    });
    box.appendChild(table);

    const lines = [
      ['Most active ' + s.mostActiveWindow.hours + 'h window', s.mostActiveWindow.from + ' to ' + s.mostActiveWindow.to + ' (' + s.mostActiveWindow.share + '% of posts)'],
      ['Quietest ' + s.quietestWindow.hours + 'h window', s.quietestWindow.from + ' to ' + s.quietestWindow.to + ' (' + s.quietestWindow.share + '%)'],
      ['Busiest weekday', s.busiestDay.day + ' (' + s.busiestDay.share + '%)'],
      ['Peak hour cell', s.peakCell.day + ' ' + s.peakCell.hour + ' (' + s.peakCell.count + ' posts)'],
      ['Posts per day', String(r.postsPerDay)],
      ['Range', (r.firstPost || '').slice(0, 10) + ' to ' + (r.lastPost || '').slice(0, 10)],
    ];
    for (const [k, v] of lines) box.appendChild(el('div', { class: 'line' }, [k + ': ', el('b', { text: v })]));
    box.appendChild(el('h4', { text: 'Posts by hour (' + (zoneView === 'utc' ? 'UTC' : 'local') + ')' }));
    box.appendChild(rankedList(s.hourTotals.map((n, h) => [hh(h), n]).filter((row) => row[1] > 0), { bars: true }));
  }

  function gridCsvRows(zone, grid) {
    return grid.map((row, d) => [zone, DAYS[d], ...row, row.reduce((a, b) => a + b, 0)]);
  }

  const EXPORTS = [
    { label: 'JSON', ext: 'json', mime: 'application/json', build: (r) => JSON.stringify(Object.assign(exportMeta(), { clock: r, postTimes: posts().map((p) => ({ id: p.id, createdAt: p.createdAt, url: p.url })) }), null, 2) },
    {
      label: 'CSV', ext: 'csv', mime: 'text/csv;charset=utf-8',
      build: (r) => csvTable(['zone', 'weekday', ...Array.from({ length: 24 }, (_, h) => hh(h)), 'total'],
        [...gridCsvRows(r.localZone, r.local.grid), ...gridCsvRows('UTC', r.utc.grid)]),
    },
  ];

  // ==========================================
  // START
  // ==========================================

  installTap();
  restore();
  buildPanel();
  updateButtons();
  render();
  log('Ready. Check the profile or query, then press Start.' + (store.size ? ' ' + fmtInt(store.size) + ' saved posts are loaded.' : ''));

  window.XActions = window.XActions || {};
  window.XActions[ID] = {
    start,
    stop,
    clear: clearData,
    export: exportAs,
    data: () => posts(),
    result: () => analyze(posts()),
    destroy,
    config: CONFIG,
  };
})();
