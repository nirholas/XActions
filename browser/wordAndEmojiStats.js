// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🔤 Word and Emoji Stats
 * ============================================================
 *
 * @name        wordAndEmojiStats.js
 * @description Count the words, word pairs, emoji, hashtags and mentions an account or a search
 *              uses most, with stopwords removed for the languages you choose, plus average post length.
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
 *    It scrolls the timeline and reads the full text of every post (long posts
 *    included) from X's own responses.
 * 5. The lists update as posts come in. Export JSON, CSV or Markdown.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * target            Profile (@handle) or search query. Empty = the current page.
 * maxPosts          Stop after this many posts.
 * includeReplies    Count replies (on a profile this opens the Replies tab).
 * includeRetweets   Count reposts (their content is the reposted post).
 * onlyAuthor        On a profile, keep only posts written by that account.
 * stopwordLangs     Languages whose common words are skipped: en, es, fr, de, pt, it, nl.
 * extraStopwords    More words to skip.
 * minWordLength     Shortest word that counts.
 * topN              Rows per list in the exports (the panel shows fewer).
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
    includeReplies: false,  // count replies
    includeRetweets: false, // count reposts (uses the reposted post)
    onlyAuthor: true,       // on a profile, drop posts by other accounts
    stopwordLangs: ['en'],  // en, es, fr, de, pt, it, nl
    extraStopwords: [],     // more words to skip
    minWordLength: 2,       // shortest word that counts
    topN: 200,              // rows per list in exports
    scrollDelay: 1600,      // ms after each scroll (plus jitter)
    stallScrolls: 4,        // scrolls with nothing new = end
    navTimeoutMs: 15000,    // wait for the first response
    backoffBaseMs: 60000,   // first wait after a rate limit
    backoffMaxMs: 900000,   // longest wait after a rate limit
  };

  const EXTRA_CSS = `
    .emoji { font-size: 16px; line-height: 1.9; }
    .emoji span { display: inline-block; margin: 0 6px 0 0; }
    .emoji small { color: #8899a6; font-size: 10px; margin-left: 1px; }
  `;

  const ID = 'wordAndEmojiStats';
  const TITLE = '🔤 Word and Emoji Stats';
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
  // ANALYSIS: words, word pairs, emoji, hashtags, mentions
  // ==========================================

  const STOPWORDS = {
    en: 'a about above after again against all also am an and any are aren as at be because been before being below between both but by can cannot could couldn did didn do does doesn doing don down during each even every few for from further get gets got had hadn has hasn have haven having he her here hers herself him himself his how however i if im in into is isn it its itself ive just let lets like ll made make many may me might more most much must mustn my myself need no nor not now of off oh ok okay on once one only or other our ours ourselves out over own re really s same say says she should shouldn so some still such t than that thats the their theirs them themselves then there these they theyre thing things this those though through to too u under until up upon us ve very via was wasn way we were weren what when where which while who whom why will with won would wouldn yeah yes yet you youre your yours yourself yourselves rt amp',
    es: 'a al algo algunos ante antes como con contra cual cuando de del desde donde durante e el ella ellas ellos en entre era es esa ese eso esta estaba estado estan estar este esto estos fue fueron ha hay hasta la las le les lo los mas me mi mis mucho muy nada ni no nos nosotros o os otra otro para pero poco por porque que quien se sea ser si sin sobre son su sus tambien te tiene todo todos tu tus un una uno unos y ya yo',
    fr: 'a ai au aux avec c ce ces cette comme d dans de des du elle en est et etre eu il ils j je l la le les leur lui m ma mais me meme mes moi mon n ne nos notre nous on ou par pas pour qu que qui s sa se ses si son sont sur ta te tes toi ton tous tout tu un une vos votre vous y',
    de: 'aber alle als also am an auch auf aus bei bin bis bist da das dass dein dem den der des die dies doch du durch ein eine einem einen einer es fur hat hatte ich ihr im in ist ja jetzt kann kein mal man mehr mein mich mir mit nach nicht noch nur ob oder schon sehr sein sich sie sind so uber um und uns unser vom von vor war was wenn wer wie wir wird zu zum zur',
    pt: 'a ao aos as com como da das de do dos e ela ele eles em entre era essa esse esta este eu foi ha isso isto ja la mais mas me meu minha muito na nao nas nem no nos o os ou para pela pelo por porque que se sem ser seu sua so tambem te tem um uma voce',
    it: 'a ad al alla alle anche che chi ci come con da dal dalla de degli dei del della di e ed era gli ha hai ho i il in io la le lei li lo loro lui ma mi mia mio ne nei nel nella no noi non o per perche piu quella quello questa questo se si sono su sua suo ti tu tutto un una uno voi',
    nl: 'aan al als bij dan dat de die dit door een en er het hij hoe ik in is je kan maar me met mijn naar niet nog nu of om ook op over te tot uit van voor was wat we wel wie wij ze zich zijn zo',
  };

  function stopwordSet() {
    const set = new Set();
    for (const lang of CONFIG.stopwordLangs || []) {
      const list = STOPWORDS[String(lang).toLowerCase()];
      if (list) for (const w of list.split(' ')) set.add(w);
    }
    for (const w of CONFIG.extraStopwords || []) set.add(String(w).toLowerCase());
    return set;
  }

  /** Lower case and drop accents, so "Más" and "mas" meet the same stopword. */
  const fold = (w) => w.normalize('NFD').replace(/\p{M}/gu, '');

  const segmenter = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
  const EMOJI_RE = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u;

  function graphemes(text) {
    if (segmenter) return Array.from(segmenter.segment(text), (s) => s.segment);
    return Array.from(text);
  }

  function emojiOf(text) {
    const out = [];
    for (const g of graphemes(text)) if (EMOJI_RE.test(g)) out.push(g.replace(/\uFE0F/g, ''));
    return out;
  }

  /** Words of a text, in order, with sentence breaks as null. */
  function tokens(text) {
    const cleaned = String(text || '')
      .replace(/https?:\/\/\S+/g, ' . ')
      .replace(/[@#$][\p{L}\p{N}_]+/gu, ' . ');
    const out = [];
    for (const part of cleaned.split(/[.!?;:()\n"“”«»[\]{}|/\\…]+/)) {
      const words = part.toLowerCase().match(/[\p{L}\p{N}]+(?:['’][\p{L}]+)*/gu) || [];
      for (const w of words) out.push(w.replace(/’/g, "'"));
      out.push(null);
    }
    return out;
  }

  const contentOf = (p) => (p.isRetweet && p.retweetOf ? p.retweetOf : p);

  function bump(map, key) { map.set(key, (map.get(key) || 0) + 1); }

  function top(map, n) {
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]))).slice(0, n).map(([term, count]) => ({ term, count }));
  }

  function analyze(list) {
    const stop = stopwordSet();
    const minLen = Math.max(1, CONFIG.minWordLength || 1);
    const words = new Map();
    const bigrams = new Map();
    const emoji = new Map();
    const hashtags = new Map();
    const mentions = new Map();
    const cashtags = new Map();
    let chars = 0;
    let wordCount = 0;
    let withEmoji = 0;
    let withHashtag = 0;
    let withMention = 0;
    let longest = null;
    const isWord = (w) => w && w.length >= minLen && !/^\d+$/.test(w) && !stop.has(w) && !stop.has(fold(w)) && !stop.has(w.replace(/'.*$/, ''));

    for (const p of list) {
      const c = contentOf(p);
      const text = c.text || '';
      const len = graphemes(text.replace(/https?:\/\/\S+/g, '').trim()).length;
      chars += len;
      if (!longest || len > longest.length) longest = { length: len, url: p.url };
      const toks = tokens(text);
      let prevWord = null;
      for (const t of toks) {
        if (t === null) { prevWord = null; continue; }
        wordCount++;
        if (isWord(t)) {
          bump(words, t);
          if (prevWord) bump(bigrams, prevWord + ' ' + t);
          prevWord = t;
        } else {
          prevWord = null;
        }
      }
      const em = emojiOf(text);
      if (em.length) withEmoji++;
      for (const e of em) bump(emoji, e);
      const tags = (c.hashtags && c.hashtags.length ? c.hashtags : (text.match(/#[\p{L}\p{N}_]+/gu) || []).map((s) => s.slice(1)));
      if (tags.length) withHashtag++;
      for (const h of new Set(tags.map((s) => s.toLowerCase()))) bump(hashtags, '#' + h);
      const ments = (c.mentions && c.mentions.length ? c.mentions : (text.match(/@\w{1,15}/g) || []).map((s) => s.slice(1)));
      if (ments.length) withMention++;
      for (const m of new Set(ments.map((s) => s.toLowerCase()))) bump(mentions, '@' + m);
      for (const ct of new Set((text.match(/\$[A-Za-z][A-Za-z0-9]{0,9}\b/g) || []).map((s) => s.toUpperCase()))) bump(cashtags, ct);
    }
    const n = list.length || 1;
    const N = Math.max(10, CONFIG.topN || 200);
    return {
      posts: list.length,
      averages: {
        charactersPerPost: Math.round((chars / n) * 10) / 10,
        wordsPerPost: Math.round((wordCount / n) * 10) / 10,
        emojiPerPost: Math.round((Array.from(emoji.values()).reduce((a, b) => a + b, 0) / n) * 100) / 100,
      },
      shares: { withEmoji: pct(withEmoji, list.length), withHashtag: pct(withHashtag, list.length), withMention: pct(withMention, list.length) },
      longestPost: longest,
      distinctWords: words.size,
      stopwordLangs: CONFIG.stopwordLangs,
      words: top(words, N),
      bigrams: top(bigrams, N).filter((b) => b.count > 1),
      emoji: top(emoji, N),
      hashtags: top(hashtags, N),
      mentions: top(mentions, N),
      cashtags: top(cashtags, N),
    };
  }

  function renderResults(box, r) {
    const a = r.averages;
    box.appendChild(el('div', { class: 'line' }, ['Average post: ', el('b', { text: a.charactersPerPost + ' characters, ' + a.wordsPerPost + ' words' })]));
    box.appendChild(el('div', { class: 'line' }, ['Posts with emoji / hashtags / mentions: ', el('b', { text: r.shares.withEmoji + '% / ' + r.shares.withHashtag + '% / ' + r.shares.withMention + '%' })]));
    box.appendChild(el('div', { class: 'line' }, ['Distinct words: ', el('b', { text: fmtInt(r.distinctWords) })]));
    const section = (title, rows, n) => {
      if (!rows.length) return;
      box.appendChild(el('h4', { text: title }));
      box.appendChild(rankedList(rows.slice(0, n).map((x) => [x.term, x.count]), { bars: true }));
    };
    section('Top words', r.words, 20);
    section('Top word pairs', r.bigrams, 12);
    if (r.emoji.length) {
      box.appendChild(el('h4', { text: 'Top emoji' }));
      const line = el('div', { class: 'emoji' });
      for (const e of r.emoji.slice(0, 24)) line.appendChild(el('span', null, [e.term, el('small', { text: String(e.count) })]));
      box.appendChild(line);
    }
    section('Top hashtags', r.hashtags, 10);
    section('Top mentions', r.mentions, 10);
    section('Top cashtags', r.cashtags, 8);
  }

  function buildMarkdown(r) {
    const m = exportMeta();
    const cell = (s) => String(s).replace(/\|/g, '\\|');
    let md = '# Word and emoji stats: ' + (m.target ? m.target.value : 'timeline') + '\n\n';
    md += '- Exported: ' + m.exportedAt + '\n- Posts: ' + r.posts + '\n- Average post: ' + r.averages.charactersPerPost + ' characters, ' + r.averages.wordsPerPost + ' words\n';
    md += '- Posts with emoji: ' + r.shares.withEmoji + '%, hashtags: ' + r.shares.withHashtag + '%, mentions: ' + r.shares.withMention + '%\n';
    md += '- Stopwords removed for: ' + (r.stopwordLangs || []).join(', ') + '\n\n';
    for (const [title, rows] of [['Words', r.words], ['Word pairs', r.bigrams], ['Emoji', r.emoji], ['Hashtags', r.hashtags], ['Mentions', r.mentions], ['Cashtags', r.cashtags]]) {
      if (!rows.length) continue;
      md += '## ' + title + '\n\n| Term | Count |\n|---|---|\n';
      for (const x of rows.slice(0, 50)) md += '| ' + cell(x.term) + ' | ' + x.count + ' |\n';
      md += '\n';
    }
    return md;
  }

  const EXPORTS = [
    { label: 'JSON', ext: 'json', mime: 'application/json', build: (r) => JSON.stringify(Object.assign(exportMeta(), { stats: r }), null, 2) },
    {
      label: 'CSV', ext: 'csv', mime: 'text/csv;charset=utf-8',
      build: (r) => csvTable(['type', 'term', 'count'], [].concat(
        r.words.map((x) => ['word', x.term, x.count]),
        r.bigrams.map((x) => ['bigram', x.term, x.count]),
        r.emoji.map((x) => ['emoji', x.term, x.count]),
        r.hashtags.map((x) => ['hashtag', x.term, x.count]),
        r.mentions.map((x) => ['mention', x.term, x.count]),
        r.cashtags.map((x) => ['cashtag', x.term, x.count]))),
    },
    { label: 'Markdown', ext: 'md', mime: 'text/markdown;charset=utf-8', build: buildMarkdown },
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
