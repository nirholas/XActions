// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🔗 Quote Chain Explorer
 * ============================================================
 *
 * @name        quoteChainExplorer.js
 * @description Map how a post spread through quote posts: its quotes, then the quotes of those
 *              quotes up to a chosen depth, with timestamps, follower reach and views.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com/USERNAME/status/ID (the post to start from)
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. Set the depth (1 = quotes of this post only, up to 3) and press Start.
 * 5. The script opens the post, then its /quotes page, and scrolls it. For
 *    depth 2 or 3 it then opens the /quotes page of every quote that was
 *    itself quoted, busiest first, inside the page (no reload).
 * 6. Export JSON (the spread tree) or HTML (a tree view you can open in any
 *    browser), or a CSV edge list.
 *    Console: XActions.quoteChainExplorer.export('html')
 *
 * Reach is the author's follower count when the quote was seen; views are
 * X's view count for that quote. Quotes are matched by the quoted post id in
 * X's own responses, so nothing else on the page is counted. Quotes from
 * protected or suspended accounts, and quotes X hides from its quotes list,
 * cannot be seen.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * postUrl            Post to start from. Empty = the post open in this tab.
 * maxDepth           1 = quotes of the post; 2 = also quotes of those quotes; max 3.
 * maxQuotesPerPost   Stop scrolling a quotes page after this many quotes.
 * maxPagesOpened     Cap on /quotes pages opened per run.
 * minQuotesToExpand  Only open the quotes page of a quote with at least this many quotes.
 * scrollDelay        ms after each scroll (plus random jitter).
 * stallScrolls       Scrolls with nothing new before a page counts as finished.
 * navTimeoutMs       How long to wait for X to answer when a page is opened.
 * backoffBaseMs      First wait after a rate limit; doubles each time.
 * backoffMaxMs       Longest single wait after a rate limit.
 */

(() => {
  'use strict';

  const CONFIG = {
    postUrl: '',            // empty = the post open in this tab
    maxDepth: 1,            // 1 to 3
    maxQuotesPerPost: 200,  // stop a quotes page after this many
    maxPagesOpened: 40,     // cap on /quotes pages per run
    minQuotesToExpand: 1,   // open a quote's own quotes page only if it has this many quotes
    scrollDelay: 1600,      // ms after each scroll (plus jitter)
    stallScrolls: 4,        // scrolls with nothing new = page finished
    navTimeoutMs: 15000,    // wait for X after opening a page
    backoffBaseMs: 60000,   // first wait after a rate limit
    backoffMaxMs: 900000,   // longest wait after a rate limit
  };

  const ID = 'quoteChainExplorer';
  const LS_UI = 'xactions.' + ID + '.ui';

  const prev = window.XActions && window.XActions[ID];
  if (prev && typeof prev.destroy === 'function') { try { prev.destroy(); } catch (e) { /* ignore */ } }

  // ==========================================
  // SMALL UTILITIES
  // ==========================================

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const jitter = (ms) => ms + Math.floor(Math.random() * Math.max(200, ms * 0.3));
  const today = () => new Date().toISOString().slice(0, 10);
  const fmtInt = (n) => (n === null || n === undefined ? 'n/a' : Number(n).toLocaleString());

  function fmtDuration(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    const m = Math.floor(s / 60);
    return m > 0 ? m + 'm ' + (s % 60) + 's' : s + 's';
  }

  /** "+3h 12m" after the root post. */
  function fmtOffset(minutes) {
    if (minutes === null || minutes === undefined) return '';
    const sign = minutes < 0 ? '-' : '+';
    const m = Math.abs(Math.round(minutes));
    if (m < 60) return sign + m + 'm';
    if (m < 2880) return sign + Math.floor(m / 60) + 'h ' + (m % 60) + 'm';
    return sign + Math.floor(m / 1440) + 'd ' + Math.floor((m % 1440) / 60) + 'h';
  }

  function csvCell(v) {
    let s = v === null || v === undefined ? '' : String(v);
    if (/^[=+\-@]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }

  function escapeHtml(v) {
    return String(v === null || v === undefined ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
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

  function parsePostUrl(str) {
    const m = String(str || '').match(/(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/status\/(\d+)|^\/([A-Za-z0-9_]{1,15})\/status\/(\d+)/);
    if (!m) return null;
    return { handle: m[1] || m[3], id: m[2] || m[4] };
  }

  // ==========================================
  // TWEET PARSING (from X's GraphQL JSON)
  // ==========================================

  function countOrNull(...values) {
    for (const v of values) if (typeof v === 'number' && Number.isFinite(v)) return v;
    return null;
  }

  function userFromResult(userResult) {
    const u = (userResult && (userResult.result || userResult)) || null;
    if (!u) return { id: '', handle: '', name: '', verified: false, followers: null };
    const legacy = u.legacy || {};
    const core = u.core || {};
    const counts = u.relationship_counts || {};
    return {
      id: u.rest_id || '',
      handle: core.screen_name || legacy.screen_name || '',
      name: core.name || legacy.name || '',
      verified: !!(u.is_blue_verified || (u.verification && u.verification.verified) || legacy.verified),
      followers: countOrNull(legacy.followers_count, counts.followers),
    };
  }

  function tweetNode(result) {
    if (!result) return null;
    const node = result.__typename === 'TweetWithVisibilityResults' ? result.tweet : result;
    return node && node.rest_id && node.legacy ? node : null;
  }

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

  /** A post record; `embedded` receives the quoted post too, so the root's own numbers are known. */
  function parseTweet(raw, embedded) {
    const legacy = raw.legacy || {};
    const author = userFromResult(raw.core && raw.core.user_results);
    const note = raw.note_tweet && raw.note_tweet.note_tweet_results && raw.note_tweet.note_tweet_results.result;
    const qt = tweetNode(raw.quoted_status_result && raw.quoted_status_result.result);
    if (qt && embedded) embedded.push(parseTweet(qt, null));
    return {
      id: raw.rest_id,
      url: 'https://x.com/' + (author.handle || 'i') + '/status/' + raw.rest_id,
      createdAt: legacy.created_at ? new Date(legacy.created_at).toISOString() : null,
      author,
      text: (note && note.text) || legacy.full_text || '',
      lang: legacy.lang || '',
      metrics: {
        likes: legacy.favorite_count || 0,
        retweets: legacy.retweet_count || 0,
        replies: legacy.reply_count || 0,
        quotes: legacy.quote_count || 0,
        views: raw.views && raw.views.count ? parseInt(raw.views.count, 10) : null,
      },
      quotedId: legacy.quoted_status_id_str || (qt ? qt.rest_id : ''),
    };
  }

  // ==========================================
  // TREE (pure)
  // ==========================================

  /**
   * @param {string} rootId
   * @param {Map<string, object>} posts     id -> post
   * @param {Map<string, Set<string>>} kids parent id -> quote ids
   * @param {Set<string>} expanded          ids whose quotes page was read
   */
  function buildSpreadTree(rootId, posts, kids, expanded) {
    const rootPost = posts.get(rootId);
    const rootTime = rootPost && rootPost.createdAt ? Date.parse(rootPost.createdAt) : null;
    const seen = new Set();
    const edges = [];
    const perDepth = {};
    const authors = new Map();
    const make = (id, depth, parentId) => {
      const p = posts.get(id);
      const t = p && p.createdAt ? Date.parse(p.createdAt) : null;
      return {
        id,
        parentId,
        depth,
        url: p ? p.url : 'https://x.com/i/status/' + id,
        author: p ? p.author.handle : '',
        authorName: p ? p.author.name : '',
        followers: p ? p.author.followers : null,
        verified: p ? p.author.verified : false,
        createdAt: p ? p.createdAt : null,
        minutesAfterRoot: rootTime !== null && t !== null ? Math.round((t - rootTime) / 60000) : null,
        text: p ? p.text : '',
        metrics: p ? p.metrics : null,
        quotesRead: expanded.has(id),
        missing: !p,
        children: [],
      };
    };
    const root = make(rootId, 0, null);
    seen.add(rootId);
    const queue = [root];
    while (queue.length) {
      const n = queue.shift();
      const ids = Array.from(kids.get(n.id) || []).filter((id) => !seen.has(id));
      for (const id of ids) {
        seen.add(id);
        const c = make(id, n.depth + 1, n.id);
        n.children.push(c);
        edges.push({ source: n.id, target: id, depth: c.depth });
        perDepth[c.depth] = (perDepth[c.depth] || 0) + 1;
        if (c.author && !authors.has(c.author)) authors.set(c.author, c.followers || 0);
        queue.push(c);
      }
      n.children.sort((a, b) => (Date.parse(a.createdAt) || 0) - (Date.parse(b.createdAt) || 0));
    }
    const all = [];
    const stack = [root];
    while (stack.length) { const n = stack.pop(); all.push(n); for (const c of n.children) stack.push(c); }
    const quotes = all.filter((n) => n.depth > 0);
    const times = quotes.map((n) => n.minutesAfterRoot).filter((m) => m !== null).sort((a, b) => a - b);
    return {
      root,
      edges,
      stats: {
        rootId,
        quotes: quotes.length,
        perDepth,
        uniqueAuthors: authors.size,
        reach: Array.from(authors.values()).reduce((a, b) => a + b, 0),
        views: quotes.reduce((a, n) => a + ((n.metrics && n.metrics.views) || 0), 0),
        firstQuoteAfterMin: times.length ? times[0] : null,
        medianQuoteAfterMin: times.length ? times[Math.floor(times.length / 2)] : null,
        lastQuoteAfterMin: times.length ? times[times.length - 1] : null,
        topByViews: quotes.slice().sort((a, b) => ((b.metrics && b.metrics.views) || 0) - ((a.metrics && a.metrics.views) || 0))
          .slice(0, 5).map((n) => ({ id: n.id, author: n.author, views: n.metrics ? n.metrics.views : null, url: n.url })),
      },
    };
  }

  function treeToHtml(tree) {
    const s = tree.stats;
    const nodeHtml = (n) => {
      const m = n.metrics || {};
      const head = (n.depth === 0 ? 'Original' : 'Quote L' + n.depth) + ' · @' + (n.author || '?') + ' · ' +
        (n.createdAt ? n.createdAt.replace('T', ' ').slice(0, 16) + ' UTC' : 'date unknown') +
        (n.depth > 0 && n.minutesAfterRoot !== null ? ' (' + fmtOffset(n.minutesAfterRoot) + ')' : '');
      const nums = 'followers ' + fmtInt(n.followers) + ' · views ' + fmtInt(m.views) + ' · likes ' + fmtInt(m.likes) +
        ' · quotes ' + fmtInt(m.quotes) + (n.children.length ? ' · ' + n.children.length + ' seen here' : '');
      let h = '<li><details open><summary><b>' + escapeHtml(head) + '</b> <span class="n">' + escapeHtml(nums) + '</span></summary>';
      h += '<div class="t">' + escapeHtml(n.missing ? '(post not loaded)' : n.text) + '</div>';
      h += '<a href="' + escapeHtml(n.url) + '" target="_blank" rel="noopener noreferrer">' + escapeHtml(n.url) + '</a>';
      if (n.children.length) h += '<ul>' + n.children.map(nodeHtml).join('') + '</ul>';
      return h + '</details></li>';
    };
    // Iterating children recursively is fine here: depth is at most 3
    return '<!DOCTYPE html>\n<html><head><meta charset="utf-8"><title>' + escapeHtml('Quote spread of ' + s.rootId) + '</title>' +
      '<style>body{font:14px/1.5 -apple-system,Segoe UI,Roboto,sans-serif;max-width:1000px;margin:20px auto;padding:0 16px;color:#0f1419}' +
      'ul{list-style:none;padding-left:22px;border-left:2px solid #cfd9de}li{margin:8px 0}summary{cursor:pointer}' +
      '.n{color:#536471;font-size:12px}.t{white-space:pre-wrap;margin:4px 0}a{color:#1d9bf0;font-size:12px}' +
      '.s{background:#f7f9f9;border-radius:10px;padding:10px 14px}</style></head><body>' +
      '<h1>Quote spread</h1><div class="s">' + escapeHtml(
        s.quotes + ' quotes · ' + s.uniqueAuthors + ' authors · combined followers ' + fmtInt(s.reach) + ' · combined views ' + fmtInt(s.views) +
        ' · first quote ' + fmtOffset(s.firstQuoteAfterMin) + ', median ' + fmtOffset(s.medianQuoteAfterMin) + ', last ' + fmtOffset(s.lastQuoteAfterMin)) +
      '<br>' + escapeHtml('Exported ' + new Date().toISOString() + ' by XActions quoteChainExplorer') + '</div>' +
      '<ul style="border:0;padding:0">' + nodeHtml(tree.root) + '</ul></body></html>\n';
  }

  function treeToCsv(tree) {
    const head = ['parentId', 'quoteId', 'depth', 'author', 'followers', 'createdAt', 'minutesAfterRoot', 'views', 'likes', 'quotes', 'text', 'url'];
    const rows = [];
    const stack = [tree.root];
    while (stack.length) {
      const n = stack.pop();
      for (const c of n.children) {
        const m = c.metrics || {};
        rows.push([n.id, c.id, c.depth, c.author, c.followers, c.createdAt, c.minutesAfterRoot, m.views, m.likes, m.quotes, c.text, c.url].map(csvCell).join(','));
        stack.push(c);
      }
    }
    return [head.map(csvCell).join(','), ...rows].join('\r\n');
  }

  // ==========================================
  // STATE
  // ==========================================

  const posts = new Map();     // id -> post
  const kids = new Map();      // quoted id -> Set of quote ids
  const expanded = new Set();  // ids whose quotes page was read
  const detailSeen = new Set();
  const rt = {
    running: false,
    stopRequested: false,
    destroyed: false,
    root: null,
    target: null,     // id whose quotes are being collected
    responses: 0,
    rateLimitedAt: 0,
    backoffLevel: 0,
    pages: 0,
  };
  const opts = Object.assign({}, CONFIG);

  function addPost(rec) {
    const old = posts.get(rec.id);
    // Keep the record with the most information (a nested copy can lack counts)
    if (!old || (rec.metrics.views !== null && old.metrics.views === null) || rec.author.followers !== null) posts.set(rec.id, rec);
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
    if (!json || /^Home(Latest)?Timeline$/.test(op)) return;
    const vars = readVariables(url, body);
    if (op === 'TweetDetail' && vars && vars.focalTweetId) detailSeen.add(String(vars.focalTweetId));
    const nodes = [];
    try { collectTweetNodes(json, nodes); } catch (e) { return; }
    const target = rt.target;
    const isQuotesPage = target && (/Search|Quote/i.test(op) || (vars && /quoted_tweet_id/.test(String(vars.rawQuery || ''))));
    if (isQuotesPage) rt.responses++;
    for (const node of nodes) {
      try {
        const embedded = [];
        const rec = parseTweet(node, embedded);
        if (!rec.id) continue;
        for (const e of embedded) if (e.id === rec.quotedId) addPost(e);
        if (op === 'TweetDetail' && vars && String(vars.focalTweetId) === rec.id) addPost(rec);
        if (target && rec.quotedId === target && rec.id !== target) {
          addPost(rec);
          if (!kids.has(target)) kids.set(target, new Set());
          kids.get(target).add(rec.id);
        }
      } catch (e) { /* skip one malformed post */ }
    }
    renderStats();
  }

  // ==========================================
  // PAGE HELPERS (read only, never clicks)
  // ==========================================

  function navigate(path) {
    history.pushState({}, '', path);
    window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
  }

  function pageShowsRateLimit() {
    const toast = document.querySelector('[data-testid="toast"]');
    if (toast && /rate limit|try again later/i.test(toast.textContent || '')) return true;
    const primary = document.querySelector('[data-testid="primaryColumn"]') || document.body;
    return Array.from(primary.querySelectorAll('button, [role="button"]'))
      .some((b) => !(host && host.contains(b)) && /^(retry|try again)$/i.test((b.textContent || '').trim()));
  }

  function pageShowsEmpty() {
    return !!document.querySelector('[data-testid="primaryColumn"] [data-testid="emptyState"]');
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
    const wait = Math.min(opts.backoffMaxMs, opts.backoffBaseMs * Math.pow(2, rt.backoffLevel));
    rt.backoffLevel++;
    log('⏳ X is rate limiting. Waiting ' + fmtDuration(wait) + '.');
    const until = Date.now() + wait;
    while (Date.now() < until) {
      if (rt.destroyed || rt.stopRequested) return;
      setStatus('rate limited, retry in ' + fmtDuration(until - Date.now()));
      await sleep(1000);
    }
    rt.rateLimitedAt = 0;
  }

  /** Open the post itself so its own numbers (views, followers) are known. */
  async function openPost(handle, id) {
    for (let attempt = 0; attempt < 2; attempt++) {
      detailSeen.delete(id);
      if (attempt === 1) { navigate('/explore'); await sleep(1500); }
      navigate('/' + (handle || 'i') + '/status/' + id);
      if (await waitFor(() => detailSeen.has(id) || rt.rateLimitedAt > 0, opts.navTimeoutMs)) {
        if (rt.rateLimitedAt > 0) await rateLimitWait();
        else return true;
      }
      if (rt.stopRequested) return false;
    }
    return false;
  }

  /** Open /quotes of one post and scroll it until it ends or the cap is reached. */
  async function readQuotes(handle, id) {
    rt.target = id;
    const count = () => (kids.get(id) ? kids.get(id).size : 0);
    for (let attempt = 0; attempt < 3; attempt++) {
      if (rt.stopRequested || rt.destroyed) break;
      const responsesBefore = rt.responses;
      if (attempt > 0) { navigate('/explore'); await sleep(1500); }
      navigate('/' + (handle || 'i') + '/status/' + id + '/quotes');
      window.scrollTo(0, 0);
      await waitFor(() => rt.responses > responsesBefore || rt.rateLimitedAt > 0 || pageShowsEmpty(), opts.navTimeoutMs);
      if (rt.rateLimitedAt > 0 || pageShowsRateLimit()) { await rateLimitWait(); continue; }
      if (rt.responses === responsesBefore && !pageShowsEmpty()) continue;
      let stalls = 0;
      let limited = false;
      while (stalls < opts.stallScrolls && count() < opts.maxQuotesPerPost) {
        if (rt.stopRequested || rt.destroyed) break;
        if (pageShowsEmpty() && count() === 0) break;
        const before = count();
        const rb = rt.responses;
        window.scrollTo(0, document.documentElement.scrollHeight);
        await waitFor(() => rt.responses > rb || rt.rateLimitedAt > 0, jitter(opts.scrollDelay) + 2000);
        if (rt.rateLimitedAt > 0 || pageShowsRateLimit()) {
          await rateLimitWait();
          limited = true;
          break; // retry the page from the top; quotes already seen are kept
        }
        stalls = count() > before ? 0 : stalls + 1;
        await sleep(jitter(Math.round(opts.scrollDelay / 3)));
      }
      if (!limited) break;
    }
    expanded.add(id);
    rt.target = null;
    rt.pages++;
    return count();
  }

  // ==========================================
  // RUN
  // ==========================================

  async function start(overrides) {
    if (rt.running) { log('Already running.'); return; }
    Object.assign(opts, readForm(), overrides || {});
    opts.maxDepth = Math.max(1, Math.min(3, Math.round(Number(opts.maxDepth) || 1)));
    const root = parsePostUrl(opts.postUrl) || parsePostUrl(location.pathname);
    if (!root) { log('⚠️ Open a post (x.com/USERNAME/status/ID) or set postUrl first.'); return; }
    rt.running = true;
    rt.stopRequested = false;
    rt.root = root;
    rt.pages = 0;
    rt.backoffLevel = 0;
    updateButtons();
    try {
      setStatus('opening the post');
      log('🔗 Starting from ' + root.id + ', depth ' + opts.maxDepth + '.');
      await openPost(root.handle, root.id);
      const queue = [{ handle: root.handle, id: root.id, depth: 0 }];
      while (queue.length && !rt.stopRequested && rt.pages < opts.maxPagesOpened) {
        const item = queue.shift();
        if (expanded.has(item.id)) continue;
        setStatus('reading quotes of @' + item.handle + ' (level ' + (item.depth + 1) + ')');
        const n = await readQuotes(item.handle, item.id);
        log('✅ @' + item.handle + ': ' + n + ' quotes.');
        if (item.depth + 1 < opts.maxDepth) {
          const next = Array.from(kids.get(item.id) || [])
            .map((qid) => posts.get(qid))
            .filter((p) => p && p.metrics.quotes >= opts.minQuotesToExpand && !expanded.has(p.id))
            .sort((a, b) => b.metrics.quotes - a.metrics.quotes)
            .map((p) => ({ handle: p.author.handle, id: p.id, depth: item.depth + 1 }));
          queue.push(...next);
        }
      }
      if (queue.length && rt.pages >= opts.maxPagesOpened) log('Stopped at the page cap (' + opts.maxPagesOpened + '); ' + queue.length + ' quotes were not opened.');
      if (!rt.stopRequested) navigate('/' + root.handle + '/status/' + root.id);
      const tree = currentTree();
      setStatus(rt.stopRequested ? 'stopped' : 'done');
      log('🏁 ' + tree.stats.quotes + ' quotes from ' + tree.stats.uniqueAuthors + ' authors, combined followers ' + fmtInt(tree.stats.reach) + '.');
      renderSummary(tree);
    } finally {
      rt.running = false;
      rt.target = null;
      updateButtons();
    }
  }

  function stop() {
    rt.stopRequested = true;
    setStatus('stopping');
    log('⏹️ Stopping. Data so far is kept.');
  }

  function currentTree() {
    const rootId = rt.root ? rt.root.id : ((parsePostUrl(location.pathname) || {}).id || '');
    return buildSpreadTree(rootId, posts, kids, expanded);
  }

  function exportAs(format) {
    const f = String(format || 'json').toLowerCase();
    const tree = currentTree();
    if (!tree.stats.quotes && !posts.size) { log('Nothing to export yet.'); return; }
    if (f === 'html') download(treeToHtml(tree), 'html', 'text/html;charset=utf-8');
    else if (f === 'csv') download(treeToCsv(tree), 'csv', 'text/csv;charset=utf-8');
    else download(JSON.stringify({ script: ID, exportedAt: new Date().toISOString(), maxDepth: opts.maxDepth, stats: tree.stats, tree: tree.root, edges: tree.edges }, null, 2), 'json', 'application/json');
    log('💾 Exported ' + f.toUpperCase() + '.');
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
    .panel { position: fixed; top: 70px; right: 20px; width: 350px; max-height: 88vh; display: flex; flex-direction: column;
      background: #15202b; color: #e7e9ea; border: 1px solid #38444d; border-radius: 14px; z-index: 2147483647;
      font: 13px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; box-shadow: 0 8px 28px rgba(0,0,0,.5); }
    .head { display: flex; align-items: center; justify-content: space-between; padding: 9px 12px; background: #1d9bf0;
      color: #fff; font-weight: 700; border-radius: 13px 13px 0 0; cursor: move; user-select: none; }
    .head button { background: rgba(255,255,255,.18); border: 0; color: #fff; border-radius: 6px; width: 24px; height: 22px; cursor: pointer; margin-left: 4px; }
    .body { padding: 10px 12px; overflow-y: auto; }
    .panel.min .body { display: none; }
    label { display: block; color: #8899a6; font-size: 11px; margin: 6px 0 2px; }
    input { width: 100%; box-sizing: border-box; background: #192734; color: #e7e9ea; border: 1px solid #38444d; border-radius: 8px; padding: 5px 8px; font-size: 12px; }
    .row3 { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 6px; }
    .btns { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; margin: 8px 0; }
    button.b { border: 0; border-radius: 9px; padding: 7px 0; font-weight: 700; cursor: pointer; color: #fff; background: #38444d; font-size: 12px; }
    button.b:disabled { opacity: .4; cursor: default; }
    button.go { background: #00ba7c; color: #04120c; }
    button.red { background: #f4212e; }
    .stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; margin: 8px 0; }
    .stat { background: #192734; border-radius: 9px; padding: 6px; text-align: center; }
    .stat b { display: block; font-size: 15px; font-variant-numeric: tabular-nums; }
    .stat span { color: #8899a6; font-size: 10px; text-transform: uppercase; }
    .line { color: #8899a6; font-size: 12px; margin: 3px 0; }
    .line b { color: #e7e9ea; }
    .sum { background: #192734; border-radius: 9px; padding: 6px 8px; font-size: 12px; margin-top: 6px; }
    .sum div { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .log { background: #0d1319; border-radius: 9px; padding: 6px 8px; font: 11px/1.45 ui-monospace, Menlo, monospace; color: #8899a6;
      max-height: 130px; overflow-y: auto; margin-top: 8px; white-space: pre-wrap; }
    .note { color: #8899a6; font-size: 11px; margin-top: 6px; }
  `;

  function buildPanel() {
    host = document.createElement('div');
    host.id = 'xactions-' + ID;
    const root = host.attachShadow({ mode: 'open' });
    root.appendChild(el('style', { text: CSS }));
    ui.url = el('input', { type: 'text', placeholder: 'empty = the post open in this tab' });
    ui.url.value = CONFIG.postUrl;
    ui.depth = el('input', { type: 'number', min: '1', max: '3', step: '1' });
    ui.depth.value = String(CONFIG.maxDepth);
    ui.cap = el('input', { type: 'number', min: '10', step: '10' });
    ui.cap.value = String(CONFIG.maxQuotesPerPost);
    ui.pagesCap = el('input', { type: 'number', min: '1', step: '1' });
    ui.pagesCap.value = String(CONFIG.maxPagesOpened);
    ui.start = el('button', { class: 'b go', text: 'Start', onclick: () => start() });
    ui.stop = el('button', { class: 'b red', text: 'Stop', onclick: stop });
    ui.quotes = el('b', { text: '0' });
    ui.reach = el('b', { text: '0' });
    ui.pages = el('b', { text: '0' });
    ui.status = el('b', { text: 'idle' });
    ui.summary = el('div', { class: 'sum' });
    ui.log = el('div', { class: 'log' });
    const panel = el('div', { class: 'panel' }, [
      el('div', { class: 'head' }, [
        el('span', { text: '🔗 Quote Chain Explorer' }),
        el('span', null, [
          el('button', { title: 'Minimize', text: '_', onclick: () => panel.classList.toggle('min') }),
          el('button', { title: 'Close', text: 'x', onclick: () => destroy() }),
        ]),
      ]),
      el('div', { class: 'body' }, [
        el('label', { text: 'Post URL' }), ui.url,
        el('div', { class: 'row3' }, [
          el('div', null, [el('label', { text: 'Depth (1 to 3)' }), ui.depth]),
          el('div', null, [el('label', { text: 'Quotes per post' }), ui.cap]),
          el('div', null, [el('label', { text: 'Pages max' }), ui.pagesCap]),
        ]),
        el('div', { class: 'btns', style: 'grid-template-columns: 1fr 1fr' }, [ui.start, ui.stop]),
        el('div', { class: 'stats' }, [
          el('div', { class: 'stat' }, [ui.quotes, el('span', { text: 'quotes' })]),
          el('div', { class: 'stat' }, [ui.reach, el('span', { text: 'followers' })]),
          el('div', { class: 'stat' }, [ui.pages, el('span', { text: 'pages read' })]),
        ]),
        el('div', { class: 'line' }, ['Status: ', ui.status]),
        el('div', { class: 'btns' }, [
          el('button', { class: 'b', text: 'JSON', onclick: () => exportAs('json') }),
          el('button', { class: 'b', text: 'HTML tree', onclick: () => exportAs('html') }),
          el('button', { class: 'b', text: 'CSV', onclick: () => exportAs('csv') }),
        ]),
        ui.summary,
        ui.log,
        el('div', { class: 'note', text: 'Read only: opens pages and scrolls. It never clicks like, repost or any other action.' }),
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

  function readForm() {
    if (!ui.url) return {};
    return {
      postUrl: ui.url.value.trim(),
      maxDepth: Number(ui.depth.value) || 1,
      maxQuotesPerPost: Math.max(10, Number(ui.cap.value) || CONFIG.maxQuotesPerPost),
      maxPagesOpened: Math.max(1, Number(ui.pagesCap.value) || CONFIG.maxPagesOpened),
    };
  }

  function setStatus(text) { if (ui.status) ui.status.textContent = text; }

  function log(msg) {
    console.log('[XActions ' + ID + '] ' + msg);
    if (ui.log) {
      ui.log.insertBefore(document.createTextNode(new Date().toISOString().slice(11, 19) + ' ' + msg + '\n'), ui.log.firstChild);
      while (ui.log.childNodes.length > 200) ui.log.removeChild(ui.log.lastChild);
    }
  }

  let statsTimer = 0;
  function renderStats() {
    if (statsTimer) return;
    statsTimer = setTimeout(() => {
      statsTimer = 0;
      if (!ui.quotes) return;
      const tree = currentTree();
      ui.quotes.textContent = tree.stats.quotes.toLocaleString();
      ui.reach.textContent = tree.stats.reach.toLocaleString();
      ui.pages.textContent = String(rt.pages);
    }, 400);
  }

  function renderSummary(tree) {
    const s = tree.stats;
    ui.summary.textContent = '';
    ui.summary.appendChild(el('div', { text: 'Per level: ' + Object.entries(s.perDepth).map(([d, n]) => 'L' + d + ' ' + n).join(', ') }));
    ui.summary.appendChild(el('div', { text: 'Combined views ' + fmtInt(s.views) + ', first quote ' + fmtOffset(s.firstQuoteAfterMin) + ', median ' + fmtOffset(s.medianQuoteAfterMin) }));
    for (const t of s.topByViews) ui.summary.appendChild(el('div', { text: fmtInt(t.views) + ' views: @' + t.author }));
  }

  function updateButtons() {
    if (!ui.start) return;
    ui.start.disabled = rt.running;
    ui.stop.disabled = !rt.running;
  }

  function destroy() {
    rt.destroyed = true;
    rt.stopRequested = true;
    removeTap();
    for (const fn of cleanups.splice(0)) { try { fn(); } catch (e) { /* ignore */ } }
    if (host) host.remove();
  }

  installTap();
  buildPanel();
  updateButtons();
  log('Ready. Press Start on a post page.');

  window.XActions = window.XActions || {};
  window.XActions[ID] = {
    start,
    stop,
    export: exportAs,
    tree: () => currentTree(),
    data: () => ({ posts: Array.from(posts.values()), edges: currentTree().edges }),
    destroy,
    config: CONFIG,
  };
})();
