// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🌳 Conversation Tree
 * ============================================================
 *
 * @name        conversationTree.js
 * @description Collect a whole conversation under a post and rebuild the full reply tree from
 *              X's reply links, exported as nested JSON, a Markdown outline, GEXF and a CSV edge list.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com/USERNAME/status/ID (the post whose conversation you want)
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. Choose the options in the panel and press Start. The script reopens the
 *    post inside the page so it can read X's TweetDetail responses, then
 *    scrolls the conversation to the end.
 * 5. Export the tree: JSON (nested), Markdown (indented outline), GEXF (open
 *    in Gephi) or CSV (one row per reply edge).
 *    Console: XActions.conversationTree.export('gexf')
 *
 * HOW THE TREE IS BUILT
 * Every reply carries the id of the post it answers (in_reply_to_status_id_str).
 * Posts are linked by that id. A reply whose parent was never loaded is
 * attached to the top post and flagged `orphan: true` with `missingParentId`,
 * so nothing is dropped. Posts from other conversations (suggested posts
 * under the thread) are left out.
 *
 * X only sends the first few replies of each branch on the post page. Two
 * options go further, both off by default:
 *   - "Expand hidden replies" presses X's "Show more replies" and
 *     "Show probable spam" rows when they appear.
 *   - "Open sub-threads" opens replies that have more replies than were
 *     loaded (busiest first, up to the visit cap) and reads their branch.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * postUrl            Post to read. Empty = the post open in this tab.
 * expandHidden       Press "Show more replies" / "Show probable spam" rows.
 * openSubthreads     Open replies whose branch is not fully loaded.
 * maxSubthreadVisits Cap on sub-thread pages opened per run.
 * maxScrolls         Cap on scrolls per page.
 * scrollDelay        ms after each scroll (plus random jitter).
 * stallScrolls       Scrolls with nothing new before a page counts as finished.
 * navTimeoutMs       How long to wait for X to answer when a post is opened.
 * backoffBaseMs      First wait after a rate limit; doubles each time.
 * backoffMaxMs       Longest single wait after a rate limit.
 */

(() => {
  'use strict';

  const CONFIG = {
    postUrl: '',              // empty = the post open in this tab
    expandHidden: false,      // press "Show more replies" / "Show probable spam"
    openSubthreads: false,    // open replies whose branch is not fully loaded
    maxSubthreadVisits: 30,   // cap on sub-thread pages per run
    maxScrolls: 300,          // cap on scrolls per page
    scrollDelay: 1600,        // ms after each scroll (plus jitter)
    stallScrolls: 5,          // scrolls with nothing new = page finished
    navTimeoutMs: 15000,      // wait for TweetDetail after opening a post
    backoffBaseMs: 60000,     // first wait after a rate limit
    backoffMaxMs: 900000,     // longest wait after a rate limit
  };

  const ID = 'conversationTree';
  const LS_UI = 'xactions.' + ID + '.ui';

  const prev = window.XActions && window.XActions[ID];
  if (prev && typeof prev.destroy === 'function') { try { prev.destroy(); } catch (e) { /* ignore */ } }

  // ==========================================
  // SMALL UTILITIES
  // ==========================================

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const jitter = (ms) => ms + Math.floor(Math.random() * Math.max(200, ms * 0.3));
  const today = () => new Date().toISOString().slice(0, 10);
  const fmtInt = (n) => Number(n || 0).toLocaleString();
  const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();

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

  /** Text safe for an XML attribute or element: no control characters, entities escaped. */
  function xmlEscape(v) {
    const clean = Array.from(String(v === null || v === undefined ? '' : v)).filter((ch) => {
      const c = ch.codePointAt(0);
      return c === 9 || c === 10 || c === 13 || (c >= 0x20 && c <= 0xD7FF) || (c >= 0xE000 && c <= 0xFFFD) || c >= 0x10000;
    }).join('');
    return clean
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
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

  function parseTweet(raw) {
    const legacy = raw.legacy || {};
    const author = userFromResult(raw.core && raw.core.user_results);
    const note = raw.note_tweet && raw.note_tweet.note_tweet_results && raw.note_tweet.note_tweet_results.result;
    const text = (note && note.text) || legacy.full_text || '';
    const mediaList = (legacy.extended_entities && legacy.extended_entities.media) || (legacy.entities && legacy.entities.media) || [];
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
        views: raw.views && raw.views.count ? parseInt(raw.views.count, 10) : null,
      },
      media: mediaList.map((m) => ({ type: m.type, url: m.media_url_https || '' })),
      quotedId: legacy.quoted_status_id_str || '',
    };
  }

  // ==========================================
  // TREE BUILDING (pure)
  // ==========================================

  /**
   * @param {object[]} posts   parsed posts (any conversation)
   * @param {string} focalId   the post the user opened
   * @returns {{root: object, flat: object[], edges: object[], stats: object}}
   */
  function buildTree(posts, focalId) {
    const byId = new Map();
    for (const p of posts) if (p && p.id) byId.set(p.id, p);
    const focal = byId.get(focalId);
    const convId = (focal && focal.conversationId) || focalId;
    const members = Array.from(byId.values()).filter((p) => p.conversationId === convId || p.id === convId);

    const makeNode = (p) => ({
      id: p.id,
      url: p.url,
      author: p.author.handle,
      authorName: p.author.name,
      authorFollowers: p.author.followers,
      createdAt: p.createdAt,
      text: p.text,
      metrics: p.metrics,
      parentId: p.inReplyTo ? p.inReplyTo.id : null,
      depth: 0,
      orphan: false,
      missingParentId: null,
      children: [],
    });

    const rootPost = byId.get(convId);
    const root = rootPost ? makeNode(rootPost) : {
      id: convId, url: 'https://x.com/i/status/' + convId, author: '', authorName: '', authorFollowers: null,
      createdAt: null, text: '', metrics: null, parentId: null, depth: 0, orphan: false, missingParentId: null,
      missing: true, children: [],
    };
    root.parentId = null;

    const nodes = new Map([[root.id, root]]);
    for (const p of members) if (p.id !== root.id) nodes.set(p.id, makeNode(p));

    for (const n of nodes.values()) {
      if (n === root) continue;
      const parent = n.parentId && n.parentId !== n.id ? nodes.get(n.parentId) : null;
      if (parent) parent.children.push(n);
      else { n.orphan = true; n.missingParentId = n.parentId; root.children.push(n); }
    }

    // Walk from the root; anything not reached (a cycle in bad data) is re-attached as an orphan
    const reached = new Set();
    const order = [];
    const walk = () => {
      const stack = [root];
      while (stack.length) {
        const n = stack.pop();
        if (reached.has(n.id)) continue;
        reached.add(n.id);
        order.push(n);
        n.children = n.children.filter((c) => !reached.has(c.id));
        n.children.sort((a, b) => (Date.parse(a.createdAt) || 0) - (Date.parse(b.createdAt) || 0));
        for (let i = n.children.length - 1; i >= 0; i--) {
          n.children[i].depth = n.depth + 1;
          stack.push(n.children[i]);
        }
      }
    };
    walk();
    for (const n of nodes.values()) {
      if (!reached.has(n.id)) {
        n.orphan = true;
        n.missingParentId = n.parentId;
        n.children = [];
        n.depth = 1;
        root.children.push(n);
        reached.add(n.id);
        order.push(n);
      }
    }

    const parentOf = new Map();
    for (const n of order) for (const c of n.children) parentOf.set(c.id, n.id);
    const edges = order.filter((n) => n !== root).map((n) => ({
      source: parentOf.get(n.id) || root.id,
      target: n.id,
      orphan: n.orphan,
    }));
    const flat = order.map((n) => {
      const copy = Object.assign({}, n);
      delete copy.children;
      copy.childCount = n.children.length;
      copy.attachedTo = parentOf.get(n.id) || null;
      return copy;
    });
    let maxDepth = 0;
    for (const n of order) if (n.depth > maxDepth) maxDepth = n.depth;
    return {
      root,
      flat,
      edges,
      stats: {
        conversationId: convId,
        focalId,
        posts: order.length - (root.missing ? 1 : 0),
        replies: order.length - 1,
        maxDepth,
        orphans: order.filter((n) => n.orphan).length,
        rootMissing: !!root.missing,
        authors: new Set(order.map((n) => n.author).filter(Boolean)).size,
      },
    };
  }

  function treeToMarkdown(tree) {
    const lines = ['# Conversation ' + tree.stats.conversationId, '',
      '- Exported: ' + new Date().toISOString(),
      '- Posts: ' + tree.stats.posts + ', replies: ' + tree.stats.replies + ', deepest level: ' + tree.stats.maxDepth +
        ', replies with a missing parent: ' + tree.stats.orphans, ''];
    const stack = [tree.root];
    while (stack.length) {
      const n = stack.pop();
      const pad = '  '.repeat(n.depth);
      if (n.missing) {
        lines.push(pad + '- (top post not loaded: ' + n.url + ')');
      } else {
        const m = n.metrics || {};
        const flag = n.orphan ? ' [parent not loaded' + (n.missingParentId ? ': ' + n.missingParentId : '') + ']' : '';
        lines.push(pad + '- **@' + n.author + '** (' + (n.createdAt || '').replace('T', ' ').slice(0, 16) + ', ' +
          fmtInt(m.likes) + ' likes, ' + fmtInt(m.replies) + ' replies)' + flag + ': ' + oneLine(n.text) + ' [link](' + n.url + ')');
      }
      for (let i = n.children.length - 1; i >= 0; i--) stack.push(n.children[i]);
    }
    return lines.join('\n') + '\n';
  }

  function treeToGexf(tree) {
    const attrs = [['handle', 'string'], ['createdAt', 'string'], ['likes', 'integer'], ['replies', 'integer'],
      ['views', 'integer'], ['depth', 'integer'], ['orphan', 'boolean'], ['text', 'string'], ['url', 'string']];
    const out = [];
    out.push('<?xml version="1.0" encoding="UTF-8"?>');
    out.push('<gexf xmlns="http://gexf.net/1.3" version="1.3">');
    out.push('  <meta lastmodifieddate="' + today() + '"><creator>XActions conversationTree</creator><description>' +
      xmlEscape('Reply tree of conversation ' + tree.stats.conversationId) + '</description></meta>');
    out.push('  <graph mode="static" defaultedgetype="directed">');
    out.push('    <attributes class="node">');
    attrs.forEach(([title, type], i) => out.push('      <attribute id="' + i + '" title="' + title + '" type="' + type + '"/>'));
    out.push('    </attributes>');
    out.push('    <nodes>');
    for (const n of tree.flat) {
      const m = n.metrics || {};
      const values = [n.author, n.createdAt || '', m.likes || 0, m.replies || 0, m.views || 0, n.depth, !!n.orphan, oneLine(n.text), n.url];
      out.push('      <node id="' + xmlEscape(n.id) + '" label="' + xmlEscape(n.author ? '@' + n.author : n.id) + '"><attvalues>' +
        values.map((v, i) => '<attvalue for="' + i + '" value="' + xmlEscape(v) + '"/>').join('') + '</attvalues></node>');
    }
    out.push('    </nodes>');
    out.push('    <edges>');
    tree.edges.forEach((e, i) => out.push('      <edge id="e' + i + '" source="' + xmlEscape(e.source) + '" target="' + xmlEscape(e.target) + '"' +
      (e.orphan ? ' label="orphan"' : '') + '/>'));
    out.push('    </edges>');
    out.push('  </graph>');
    out.push('</gexf>');
    return out.join('\n') + '\n';
  }

  function treeToCsv(tree) {
    const byId = new Map(tree.flat.map((n) => [n.id, n]));
    const head = ['parentId', 'childId', 'parentHandle', 'childHandle', 'childCreatedAt', 'childDepth', 'orphan', 'missingParentId',
      'childLikes', 'childReplies', 'childViews', 'childText', 'childUrl'];
    const rows = tree.edges.map((e) => {
      const p = byId.get(e.source) || {};
      const c = byId.get(e.target) || {};
      const m = c.metrics || {};
      return [e.source, e.target, p.author || '', c.author || '', c.createdAt || '', c.depth, e.orphan, c.missingParentId || '',
        m.likes, m.replies, m.views, c.text, c.url].map(csvCell).join(',');
    });
    return [head.map(csvCell).join(','), ...rows].join('\r\n');
  }

  // ==========================================
  // STATE
  // ==========================================

  const store = new Map();          // id -> post, from every TweetDetail seen
  const detailSeen = new Set();     // focal ids X answered TweetDetail for
  const visited = new Set();        // sub-thread pages opened this run
  const clicked = new WeakSet();    // toggle rows already pressed
  const rt = {
    running: false,
    stopRequested: false,
    destroyed: false,
    focal: null,
    responses: 0,
    lastNewAt: 0,
    rateLimitedAt: 0,
    backoffLevel: 0,
    toggles: 0,
  };
  const opts = Object.assign({}, CONFIG);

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
    if (!/TweetDetail|ConversationTimeline/.test(op) || !json) return;
    const vars = readVariables(url, body);
    if (vars && vars.focalTweetId) detailSeen.add(String(vars.focalTweetId));
    rt.responses++;
    const nodes = [];
    try { collectTweetNodes(json, nodes); } catch (e) { return; }
    let added = 0;
    for (const node of nodes) {
      try {
        const rec = parseTweet(node);
        if (!rec.id) continue;
        if (!store.has(rec.id)) added++;
        store.set(rec.id, rec);
      } catch (e) { /* skip one malformed post */ }
    }
    if (added) rt.lastNewAt = Date.now();
    renderStats();
  }

  // ==========================================
  // PAGE HELPERS (read only; the only clicks are optional "show more" rows)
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

  const TOGGLE_RE = /^show (more replies|additional replies|probable spam)/i;

  /** X's "Show more replies" / "Show probable spam" rows: not links, not post actions. */
  function findToggle() {
    const primary = document.querySelector('[data-testid="primaryColumn"]');
    if (!primary) return null;
    const cells = primary.querySelectorAll('[data-testid="cellInnerDiv"] [role="button"], [data-testid="cellInnerDiv"] button');
    for (const cell of cells) {
      if (clicked.has(cell) || cell.closest('article') || cell.closest('a[href]')) continue;
      if (TOGGLE_RE.test(oneLine(cell.textContent))) return cell;
    }
    return null;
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

  /** Open a post inside the page and wait for its TweetDetail answer. */
  async function openPost(handle, id) {
    const path = '/' + (handle || 'i') + '/status/' + id;
    for (let attempt = 0; attempt < 4; attempt++) {
      if (rt.destroyed || rt.stopRequested) return false;
      detailSeen.delete(id);
      if (attempt === 1 || attempt === 3) {
        // A route X already has cached may not be fetched again; leave and come back
        navigate('/explore');
        await sleep(1500);
      }
      navigate(path);
      window.scrollTo(0, 0);
      const ok = await waitFor(() => detailSeen.has(id) || rt.rateLimitedAt > 0, opts.navTimeoutMs);
      if (rt.rateLimitedAt > 0) { await rateLimitWait(); continue; }
      if (ok) return true;
    }
    return false;
  }

  /** Scroll the open post page to the end; optionally press the "show more" rows. */
  async function scrollPage(maxScrolls) {
    let stalls = 0;
    let scrolls = 0;
    while (stalls < opts.stallScrolls && scrolls < maxScrolls) {
      if (rt.destroyed || rt.stopRequested) return;
      const before = store.size;
      const responsesBefore = rt.responses;
      let pressed = false;
      if (opts.expandHidden) {
        const toggle = findToggle();
        if (toggle) {
          clicked.add(toggle);
          toggle.scrollIntoView({ block: 'center' });
          toggle.click();
          pressed = true;
          rt.toggles++;
          log('↪️ Pressed "' + oneLine(toggle.textContent).slice(0, 40) + '".');
        }
      }
      if (!pressed) window.scrollTo(0, document.documentElement.scrollHeight);
      scrolls++;
      await waitFor(() => rt.responses > responsesBefore || rt.rateLimitedAt > 0, jitter(opts.scrollDelay) + 2000);
      if (rt.rateLimitedAt > 0 || pageShowsRateLimit()) {
        await rateLimitWait();
        return 'ratelimited';
      }
      if (store.size > before || pressed) stalls = 0;
      else stalls++;
      await sleep(jitter(Math.round(opts.scrollDelay / 3)));
    }
    return 'done';
  }

  // ==========================================
  // RUN
  // ==========================================

  async function start(overrides) {
    if (rt.running) { log('Already running.'); return; }
    Object.assign(opts, readForm(), overrides || {});
    const target = parsePostUrl(opts.postUrl) || parsePostUrl(location.pathname);
    if (!target) { log('⚠️ Open a post (x.com/USERNAME/status/ID) or set postUrl first.'); return; }
    rt.running = true;
    rt.stopRequested = false;
    rt.focal = target;
    rt.backoffLevel = 0;
    visited.clear();
    updateButtons();
    try {
      setStatus('opening the post');
      log('🌳 Reading the conversation of ' + target.id + '.');
      if (!(await openPost(target.handle, target.id))) {
        if (!rt.stopRequested) log('⚠️ X did not send the conversation. Reload the page, paste the script again and press Start.');
        return;
      }
      setStatus('scrolling the conversation');
      for (let round = 0; round < 3; round++) {
        const r = await scrollPage(opts.maxScrolls);
        if (r !== 'ratelimited' || rt.stopRequested) break;
        await openPost(target.handle, target.id);
      }

      if (opts.openSubthreads && !rt.stopRequested) {
        let visits = 0;
        while (visits < opts.maxSubthreadVisits && !rt.stopRequested) {
          const next = nextSubthread();
          if (!next) break;
          visited.add(next.id);
          visits++;
          setStatus('sub-thread ' + visits + '/' + opts.maxSubthreadVisits + ': @' + next.author.handle);
          log('🔁 Opening the branch under @' + next.author.handle + ' (' + next.metrics.replies + ' replies, ' + childCount(next.id) + ' loaded).');
          if (await openPost(next.author.handle, next.id)) await scrollPage(40);
        }
        if (!rt.stopRequested) await openPost(target.handle, target.id);
      }
      const tree = currentTree();
      setStatus(rt.stopRequested ? 'stopped' : 'done');
      log('🏁 ' + tree.stats.posts + ' posts, deepest level ' + tree.stats.maxDepth + ', ' + tree.stats.orphans + ' replies with a missing parent.');
      renderSummary(tree);
    } finally {
      rt.running = false;
      updateButtons();
      renderStats();
    }
  }

  function childCount(id) {
    let n = 0;
    for (const p of store.values()) if (p.inReplyTo && p.inReplyTo.id === id) n++;
    return n;
  }

  function nextSubthread() {
    const tree = currentTree();
    const conv = tree.stats.conversationId;
    const candidates = [];
    for (const p of store.values()) {
      if (p.conversationId !== conv || p.id === rt.focal.id || p.id === conv || visited.has(p.id)) continue;
      const missing = (p.metrics.replies || 0) - childCount(p.id);
      if (missing > 0) candidates.push({ p, missing });
    }
    candidates.sort((a, b) => b.missing - a.missing);
    return candidates.length ? candidates[0].p : null;
  }

  function stop() {
    rt.stopRequested = true;
    setStatus('stopping');
    log('⏹️ Stopping. Data so far is kept; export any time.');
  }

  function currentTree() {
    const focalId = rt.focal ? rt.focal.id : ((parsePostUrl(location.pathname) || {}).id || '');
    return buildTree(Array.from(store.values()), focalId);
  }

  function exportAs(format) {
    const f = String(format || 'json').toLowerCase();
    if (!store.size) { log('Nothing to export yet.'); return; }
    const tree = currentTree();
    if (f === 'md' || f === 'markdown') download(treeToMarkdown(tree), 'md', 'text/markdown;charset=utf-8');
    else if (f === 'gexf') download(treeToGexf(tree), 'gexf', 'application/xml');
    else if (f === 'csv') download(treeToCsv(tree), 'csv', 'text/csv;charset=utf-8');
    else download(JSON.stringify({ script: ID, exportedAt: new Date().toISOString(), stats: tree.stats, tree: tree.root, edges: tree.edges }, null, 2), 'json', 'application/json');
    log('💾 Exported ' + f.toUpperCase() + ' (' + tree.stats.posts + ' posts).');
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
    label { display: flex; gap: 6px; align-items: center; color: #e7e9ea; font-size: 12px; margin: 4px 0; }
    label.f { display: block; color: #8899a6; font-size: 11px; margin: 6px 0 2px; }
    input[type=text], input[type=number] { width: 100%; box-sizing: border-box; background: #192734; color: #e7e9ea; border: 1px solid #38444d; border-radius: 8px; padding: 5px 8px; font-size: 12px; }
    .btns { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; margin: 8px 0; }
    button.b { border: 0; border-radius: 9px; padding: 7px 0; font-weight: 700; cursor: pointer; color: #fff; background: #38444d; font-size: 12px; }
    button.b:disabled { opacity: .4; cursor: default; }
    button.go { background: #00ba7c; color: #04120c; }
    button.red { background: #f4212e; }
    .stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; margin: 8px 0; }
    .stat { background: #192734; border-radius: 9px; padding: 6px; text-align: center; }
    .stat b { display: block; font-size: 16px; font-variant-numeric: tabular-nums; }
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
    ui.expand = el('input', { type: 'checkbox' });
    ui.expand.checked = CONFIG.expandHidden;
    ui.sub = el('input', { type: 'checkbox' });
    ui.sub.checked = CONFIG.openSubthreads;
    ui.visits = el('input', { type: 'number', min: '1', step: '1' });
    ui.visits.value = String(CONFIG.maxSubthreadVisits);
    ui.start = el('button', { class: 'b go', text: 'Start', onclick: () => start() });
    ui.stop = el('button', { class: 'b red', text: 'Stop', onclick: stop });
    ui.posts = el('b', { text: '0' });
    ui.depth = el('b', { text: '0' });
    ui.orphans = el('b', { text: '0' });
    ui.status = el('b', { text: 'idle' });
    ui.summary = el('div', { class: 'sum' });
    ui.log = el('div', { class: 'log' });
    const panel = el('div', { class: 'panel' }, [
      el('div', { class: 'head' }, [
        el('span', { text: '🌳 Conversation Tree' }),
        el('span', null, [
          el('button', { title: 'Minimize', text: '_', onclick: () => panel.classList.toggle('min') }),
          el('button', { title: 'Close', text: 'x', onclick: () => destroy() }),
        ]),
      ]),
      el('div', { class: 'body' }, [
        el('label', { class: 'f', text: 'Post URL' }), ui.url,
        el('label', null, [ui.expand, 'Expand hidden replies (presses "Show more replies" / "Show probable spam")']),
        el('label', null, [ui.sub, 'Open sub-threads that are not fully loaded']),
        el('label', { class: 'f', text: 'Max sub-thread pages' }), ui.visits,
        el('div', { class: 'btns', style: 'grid-template-columns: 1fr 1fr' }, [ui.start, ui.stop]),
        el('div', { class: 'stats' }, [
          el('div', { class: 'stat' }, [ui.posts, el('span', { text: 'posts' })]),
          el('div', { class: 'stat' }, [ui.depth, el('span', { text: 'deepest' })]),
          el('div', { class: 'stat' }, [ui.orphans, el('span', { text: 'no parent' })]),
        ]),
        el('div', { class: 'line' }, ['Status: ', ui.status]),
        el('div', { class: 'btns' }, [
          el('button', { class: 'b', text: 'JSON', onclick: () => exportAs('json') }),
          el('button', { class: 'b', text: 'Markdown', onclick: () => exportAs('md') }),
          el('button', { class: 'b', text: 'GEXF', onclick: () => exportAs('gexf') }),
          el('button', { class: 'b', text: 'CSV', onclick: () => exportAs('csv') }),
        ]),
        ui.summary,
        ui.log,
        el('div', { class: 'note', text: 'Read only: never likes, replies or follows. The only clicks are the optional "show more" rows.' }),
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
      expandHidden: ui.expand.checked,
      openSubthreads: ui.sub.checked,
      maxSubthreadVisits: Math.max(1, Number(ui.visits.value) || CONFIG.maxSubthreadVisits),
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
      if (!ui.posts || !store.size) return;
      const tree = currentTree();
      ui.posts.textContent = fmtInt(tree.stats.posts);
      ui.depth.textContent = String(tree.stats.maxDepth);
      ui.orphans.textContent = fmtInt(tree.stats.orphans);
    }, 400);
  }

  function renderSummary(tree) {
    ui.summary.textContent = '';
    ui.summary.appendChild(el('div', { text: tree.stats.authors + ' authors, ' + tree.stats.replies + ' replies' + (tree.stats.rootMissing ? ', top post not loaded' : '') }));
    const busiest = tree.flat.filter((n) => n.depth > 0).sort((a, b) => b.childCount - a.childCount).slice(0, 5);
    for (const n of busiest) {
      if (!n.childCount) break;
      ui.summary.appendChild(el('div', { text: n.childCount + ' replies under @' + n.author + ': ' + oneLine(n.text).slice(0, 80) }));
    }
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
    data: () => Array.from(store.values()),
    buildTree,
    destroy,
    config: CONFIG,
  };
})();
