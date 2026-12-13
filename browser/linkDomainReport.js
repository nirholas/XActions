// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🔗 Link Domain Report
 * ============================================================
 *
 * @name        linkDomainReport.js
 * @description See which websites an account or a search links to most, from the full expanded
 *              URLs in X's responses, with counts, example posts and first and last seen dates.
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
 *    It scrolls the timeline and reads each post's expanded links (the real
 *    address behind t.co) from X's own responses. No link is ever opened.
 * 5. The domain list updates as posts come in. Export JSON, CSV or Markdown.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * target            Profile (@handle) or search query. Empty = the current page.
 * maxPosts          Stop after this many posts.
 * includeReplies    Count replies (on a profile this opens the Replies tab).
 * includeRetweets   Count reposts (their content is the reposted post).
 * onlyAuthor        On a profile, keep only posts written by that account.
 * includeXLinks     Count links to x.com and twitter.com (quoted posts, profiles).
 * groupBySite       Merge subdomains into one site (news.example.co.uk = example.co.uk).
 * examplesPerDomain Example posts kept per domain.
 * topN              Domains shown in the panel.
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
    includeXLinks: false,   // count x.com / twitter.com links too
    groupBySite: true,      // merge subdomains into one site
    examplesPerDomain: 3,   // example posts kept per domain
    topN: 30,               // domains shown in the panel
    scrollDelay: 1600,      // ms after each scroll (plus jitter)
    stallScrolls: 4,        // scrolls with nothing new = end
    navTimeoutMs: 15000,    // wait for the first response
    backoffBaseMs: 60000,   // first wait after a rate limit
    backoffMaxMs: 900000,   // longest wait after a rate limit
  };

  const EXTRA_CSS = `
    .ex { color: #8899a6; font-size: 11px; margin: 0 0 6px 8px; }
  `;

  const ID = 'linkDomainReport';
  const TITLE = '🔗 Link Domain Report';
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
  // ANALYSIS: linked domains
  // ==========================================

  // Second-level suffixes where the site name is the third label from the right
  const TWO_PART_SUFFIXES = new Set(['co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk', 'com.au', 'net.au', 'org.au', 'edu.au', 'gov.au',
    'co.jp', 'ne.jp', 'or.jp', 'co.nz', 'org.nz', 'com.br', 'net.br', 'org.br', 'co.in', 'net.in', 'org.in', 'co.za', 'org.za',
    'com.mx', 'com.tr', 'com.cn', 'net.cn', 'org.cn', 'com.hk', 'com.sg', 'co.kr', 'or.kr', 'com.ar', 'com.co', 'com.tw', 'co.id',
    'com.my', 'com.ph', 'com.vn', 'co.il', 'com.ua', 'com.pl', 'com.es', 'co.th', 'com.pk', 'com.ng', 'com.eg', 'com.sa']);
  const SHORTENERS = new Set(['bit.ly', 'buff.ly', 'ow.ly', 'tinyurl.com', 'goo.gl', 'is.gd', 'dlvr.it', 'trib.al', 'lnkd.in', 'rebrand.ly',
    'shorturl.at', 'cutt.ly', 't.ly', 'tiny.cc', 'bit.do', 'rb.gy', 'linktr.ee', 'ift.tt', 'amzn.to', 'youtu.be', 'fb.me', 'wp.me']);
  const X_HOSTS = /(^|\.)(x\.com|twitter\.com|t\.co)$/i;

  function siteOf(host) {
    const h = host.toLowerCase().replace(/^www\d?\./, '').replace(/\.$/, '');
    if (!CONFIG.groupBySite || /^\d+\.\d+\.\d+\.\d+$/.test(h)) return h;
    const labels = h.split('.');
    if (labels.length <= 2) return h;
    const lastTwo = labels.slice(-2).join('.');
    return TWO_PART_SUFFIXES.has(lastTwo) ? labels.slice(-3).join('.') : lastTwo;
  }

  /** The post whose links count: the reposted post for a repost. */
  const contentOf = (p) => (p.isRetweet && p.retweetOf ? p.retweetOf : p);

  function analyze(list) {
    const domains = new Map();
    let totalLinks = 0;
    let postsWithLinks = 0;
    let skippedX = 0;
    for (const p of list) {
      const c = contentOf(p);
      const seenInPost = new Set();
      let counted = false;
      for (const link of new Set(c.urls || [])) {
        let u;
        try { u = new URL(link); } catch (e) { continue; }
        if (!/^https?:$/.test(u.protocol)) continue;
        if (X_HOSTS.test(u.hostname) && !CONFIG.includeXLinks) { skippedX++; continue; }
        const site = siteOf(u.hostname);
        const host = u.hostname.toLowerCase().replace(/^www\d?\./, '');
        const clean = u.origin + u.pathname.replace(/\/$/, '') + (u.search && !/utm_/i.test(u.search) ? u.search : '');
        let d = domains.get(site);
        if (!d) {
          d = { domain: site, links: 0, posts: 0, hosts: new Map(), urls: new Map(), firstSeen: null, lastSeen: null, examples: [], shortener: SHORTENERS.has(site) || SHORTENERS.has(host) };
          domains.set(site, d);
        }
        d.links++;
        totalLinks++;
        counted = true;
        d.hosts.set(host, (d.hosts.get(host) || 0) + 1);
        d.urls.set(clean, (d.urls.get(clean) || 0) + 1);
        if (!seenInPost.has(site)) {
          seenInPost.add(site);
          d.posts++;
          if (p.createdAt) {
            if (!d.firstSeen || p.createdAt < d.firstSeen) d.firstSeen = p.createdAt;
            if (!d.lastSeen || p.createdAt > d.lastSeen) d.lastSeen = p.createdAt;
          }
          if (d.examples.length < CONFIG.examplesPerDomain) {
            d.examples.push({ post: p.url, link: link, createdAt: p.createdAt, author: p.author.handle, text: snippet(c.text, 160) });
          }
        }
      }
      if (counted) postsWithLinks++;
    }
    const rows = Array.from(domains.values()).map((d) => ({
      domain: d.domain,
      links: d.links,
      posts: d.posts,
      uniqueUrls: d.urls.size,
      shortener: d.shortener,
      firstSeen: d.firstSeen,
      lastSeen: d.lastSeen,
      hosts: Array.from(d.hosts.entries()).sort((a, b) => b[1] - a[1]).map(([host, count]) => ({ host, count })),
      topUrls: Array.from(d.urls.entries()).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([url, count]) => ({ url, count })),
      examples: d.examples,
    })).sort((a, b) => b.links - a.links || b.posts - a.posts || a.domain.localeCompare(b.domain));
    return {
      posts: list.length,
      postsWithLinks,
      shareWithLinks: pct(postsWithLinks, list.length),
      totalLinks,
      skippedXLinks: skippedX,
      uniqueDomains: rows.length,
      domains: rows,
    };
  }

  function renderResults(box, r) {
    box.appendChild(el('div', { class: 'line' }, ['Posts with links: ', el('b', { text: fmtInt(r.postsWithLinks) + ' of ' + fmtInt(r.posts) + ' (' + r.shareWithLinks + '%)' })]));
    box.appendChild(el('div', { class: 'line' }, ['Links: ', el('b', { text: fmtInt(r.totalLinks) + ' to ' + fmtInt(r.uniqueDomains) + ' domains' })]));
    if (r.skippedXLinks) box.appendChild(el('div', { class: 'muted', text: fmtInt(r.skippedXLinks) + ' links to X itself left out (set includeXLinks to count them).' }));
    if (r.posts > 0 && r.posts === Array.from(store.values()).filter((p) => p.source === 'dom').length) {
      box.appendChild(el('div', { class: 'muted', text: 'Links read from the page only show the shortened address text. Scroll on for exact links.' }));
    }
    box.appendChild(el('h4', { text: 'Top domains (links, posts)' }));
    const top = r.domains.slice(0, CONFIG.topN);
    const ul = el('ul', { class: 'list' });
    const max = top.length ? top[0].links : 1;
    for (const d of top) {
      ul.appendChild(el('li', null, [
        el('span', { text: d.domain + (d.shortener ? ' (shortener)' : '') }),
        el('span', { text: fmtInt(d.links) + ', ' + fmtInt(d.posts) }),
      ]));
      const bar = el('div', { class: 'bar' });
      bar.style.width = Math.max(2, Math.round((d.links / max) * 100)) + '%';
      ul.appendChild(bar);
      const ex = d.examples[0];
      if (ex) {
        ul.appendChild(el('div', { class: 'ex' }, [
          (d.firstSeen || '').slice(0, 10) + ' to ' + (d.lastSeen || '').slice(0, 10) + ', e.g. ',
          el('a', { href: ex.post, target: '_blank', rel: 'noopener', text: snippet(ex.text || ex.link, 70) || 'post' }),
        ]));
      }
    }
    box.appendChild(ul);
    const allUrls = [];
    for (const d of r.domains) for (const u of d.topUrls) allUrls.push(u);
    allUrls.sort((a, b) => b.count - a.count);
    if (allUrls.length && allUrls[0].count > 1) {
      box.appendChild(el('h4', { text: 'Most repeated addresses' }));
      box.appendChild(rankedList(allUrls.filter((u) => u.count > 1).slice(0, 10).map((u) => [u.url.replace(/^https?:\/\//, ''), u.count, u.url])));
    }
  }

  function buildMarkdown(r) {
    const m = exportMeta();
    let md = '# Link domain report: ' + (m.target ? m.target.value : 'timeline') + '\n\n';
    md += '- Exported: ' + m.exportedAt + '\n- Posts read: ' + r.posts + '\n- Posts with links: ' + r.postsWithLinks + ' (' + r.shareWithLinks + '%)\n';
    md += '- Links: ' + r.totalLinks + ' to ' + r.uniqueDomains + ' domains\n\n';
    md += '| # | Domain | Links | Posts | Unique URLs | First seen | Last seen |\n|---|---|---|---|---|---|---|\n';
    const cell = (s) => String(s === null || s === undefined ? '' : s).replace(/\|/g, '\\|').replace(/\n/g, ' ');
    r.domains.forEach((d, i) => {
      md += '| ' + (i + 1) + ' | ' + cell(d.domain) + (d.shortener ? ' (shortener)' : '') + ' | ' + d.links + ' | ' + d.posts + ' | ' + d.uniqueUrls + ' | ' + cell((d.firstSeen || '').slice(0, 10)) + ' | ' + cell((d.lastSeen || '').slice(0, 10)) + ' |\n';
    });
    md += '\n## Examples\n\n';
    for (const d of r.domains.slice(0, 50)) {
      md += '### ' + cell(d.domain) + '\n\n';
      for (const ex of d.examples) md += '- ' + cell((ex.createdAt || '').slice(0, 10)) + ' @' + cell(ex.author) + ': ' + cell(ex.text) + ' ([post](' + ex.post + '), [link](' + ex.link + '))\n';
      md += '\n';
    }
    return md;
  }

  const EXPORTS = [
    { label: 'JSON', ext: 'json', mime: 'application/json', build: (r) => JSON.stringify(Object.assign(exportMeta(), { report: r }), null, 2) },
    {
      label: 'CSV', ext: 'csv', mime: 'text/csv;charset=utf-8',
      build: (r) => csvTable(['domain', 'links', 'posts', 'uniqueUrls', 'shortener', 'firstSeen', 'lastSeen', 'hosts', 'topUrl', 'examplePost'],
        r.domains.map((d) => [d.domain, d.links, d.posts, d.uniqueUrls, d.shortener, d.firstSeen, d.lastSeen,
          d.hosts.map((h) => h.host).join(' '), d.topUrls[0] ? d.topUrls[0].url : '', d.examples[0] ? d.examples[0].post : ''])),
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
