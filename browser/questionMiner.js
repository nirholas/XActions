// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * ❓ Question Miner
 * ============================================================
 *
 * @name        questionMiner.js
 * @description Pull the questions people ask in your niche out of a search, group them by shared
 *              keywords, and rank the groups by engagement so you can export them as content ideas.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com/search with your niche query open (or set CONFIG.query)
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. Type your niche query in the panel (or keep the current search) and
 *    press "Mine questions". The page scrolls the results by itself.
 * 5. Review the clusters, then export Markdown (content ideas), CSV or JSON.
 *
 * WHAT COUNTS AS A QUESTION
 * A post that uses a question phrase ("how do", "anyone know", "what's the
 * best", "any recommendations", "is it worth", ...) or has a sentence ending
 * in "?". Add your own phrases in CONFIG.extraPhrases.
 *
 * The script only reads search results. It never posts or replies.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 *
 * query               search to run; empty = use the search already open
 * searchTab           'live' (Latest) or 'top'
 * maxPosts            stop after this many posts scanned
 * maxScrolls          hard cap on scrolls
 * stallLimit          stop after this many scrolls with nothing new
 * scrollDelayMs       wait between scrolls
 * includeReplies      also mine questions asked in replies
 * requirePhrase       true = needs a question phrase, a "?" alone is not enough
 * extraPhrases        more question phrases to look for (plain text, case ignored)
 * minChars            ignore posts shorter than this
 * excludeHandles      never include posts from these accounts (yourself, brands)
 * minSharedKeywords   keywords two questions must share to land in one cluster
 * topKeywordsPerCluster  keywords used to label and match a cluster
 */
(() => {
  'use strict';

  const ID = 'questionMiner';
  const LS = 'xactions.questionMiner.';

  const CONFIG = {
    query: '',                 // e.g. 'notion templates' (empty = current search)
    searchTab: 'live',         // 'live' | 'top'
    maxPosts: 600,             // posts to scan
    maxScrolls: 150,           // hard cap
    stallLimit: 4,             // scrolls with nothing new
    scrollDelayMs: 1800,       // ms between scrolls
    includeReplies: true,      // mine replies too
    requirePhrase: false,      // "?" alone is not enough when true
    extraPhrases: [],          // e.g. ['looking for', 'recommend me']
    minChars: 20,              // ignore very short posts
    excludeHandles: [],        // accounts to skip
    minSharedKeywords: 2,      // shared keywords to join a cluster
    topKeywordsPerCluster: 8   // keywords that describe a cluster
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

  // ==========================================
  // QUESTION DETECTION
  // ==========================================

  const PHRASES = [
    /\bhow (do|does|did|can|could|would|should|to|much|many|long|often) /i,
    /\bany\s?(one|body) (know|knows|tried|use|using|have|got|else|recommend)\b/i,
    /\bdoes any\s?(one|body)\b/i,
    /\bwhat('?s| is| are) (the )?(best|easiest|fastest|cheapest|right|go-to)\b/i,
    /\bwhat (do|does|should|would) (you|i|people)\b/i,
    /\b(any|got) (recommendations?|suggestions?|tips|advice|ideas)\b/i,
    /\b(recommend|suggest) (me|a|an|some)\b/i,
    /\bwhich (one|is better|should|tool|app|is the)\b/i,
    /\bis (it|there) (worth|a way|any|an? (good|easy))\b/i,
    /\bwhy (do|does|is|are|can'?t|won'?t|doesn'?t|isn'?t)\b/i,
    /\bshould i\b/i,
    /\bwhere (can|do|should|to) (i|you|we)\b/i,
    /\bcan (someone|anyone|somebody) (help|explain|tell|recommend)\b/i,
    /\b(help me|need help|i'?m stuck|struggling with)\b/i,
    /\bis it (just me|normal|possible|safe|true)\b/i
  ];

  function cleanText(text) {
    return String(text || '')
      .replace(/https?:\/\/\S+/g, ' ')
      .replace(/^(@\w+\s+)+/, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /** Returns the matched reason, or '' when the post is not a question. */
  function questionReason(text) {
    const t = cleanText(text);
    if (t.length < CONFIG.minChars) return '';
    for (const re of PHRASES) {
      const m = t.match(re);
      if (m) return 'phrase: ' + m[0].trim().toLowerCase();
    }
    for (const p of CONFIG.extraPhrases) {
      if (p && t.toLowerCase().includes(String(p).toLowerCase())) return 'phrase: ' + String(p).toLowerCase();
    }
    if (!CONFIG.requirePhrase) {
      // A sentence ending in "?" (trailing hashtags, mentions and emoji ignored)
      const stripped = t.replace(/(\s+[#@]\w+)+\s*$/, '').replace(/[\s\p{Extended_Pictographic}\u{FE0F}]+$/u, '');
      if (/\?\s*$/.test(stripped) || /\?\s+[A-Z]/.test(t)) return 'ends with ?';
    }
    return '';
  }

  // ==========================================
  // KEYWORDS AND CLUSTERS
  // ==========================================

  const STOP = new Set(('a about above after again against all almost also am an and any anyone anybody are aren as at be because been before being below between both but by can cant could couldnt did didnt do does doesnt doing dont down during each else even ever every few for from further get gets getting got had has have having he her here hers herself him himself his how i if im in into is isnt it its itself ive just know like lol make me more most much must my myself need no nor not now of off on once one only or other our ours out over own people please pretty really same say see she should so some someone something still such than thank thanks that thats the their theirs them then there these they thing things think this those through to too try trying under until up us use used using very want was wasnt way we well were what whats when where which while who whom why will with without wont would yall yeah yes yet you your youre yours yourself best good better anyone know recommend recommendations suggestions tips advice help question questions guys').split(' '));

  // Crude stemming so "price", "prices" and "pricing" match; labels use the most common real word.
  const surface = new Map();

  function stem(w) {
    let s = w;
    if (s.length > 5 && s.endsWith('ies')) s = s.slice(0, -3) + 'y';
    else if (s.length > 4 && s.endsWith('s') && !s.endsWith('ss')) s = s.slice(0, -1);
    if (s.length > 6 && s.endsWith('ing')) s = s.slice(0, -3);
    else if (s.length > 5 && s.endsWith('ed')) s = s.slice(0, -2);
    if (s.length > 4 && s.endsWith('e')) s = s.slice(0, -1);
    if (s.length > 4 && /([b-df-hj-np-tv-z])\1$/.test(s)) s = s.slice(0, -1);
    const forms = surface.get(s) || new Map();
    forms.set(w, (forms.get(w) || 0) + 1);
    surface.set(s, forms);
    return s;
  }

  function display(stemmed) {
    const forms = surface.get(stemmed);
    if (!forms) return stemmed;
    return Array.from(forms.entries()).sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)[0][0];
  }

  function keywordsOf(text, queryWords) {
    const words = cleanText(text).toLowerCase()
      .replace(/@\w+/g, ' ')
      .replace(/[’']/g, '')
      .split(/[^\p{L}\p{N}#+]+/u)
      .map((w) => w.replace(/^#/, ''))
      .filter((w) => w.length >= 3 && !/^\d+$/.test(w) && !STOP.has(w))
      .map(stem)
      .filter((w) => !queryWords.has(w));
    return Array.from(new Set(words));
  }

  function engagement(m) {
    return m.likes + m.reposts + m.replies + m.quotes + m.bookmarks;
  }

  function buildClusters(questions) {
    const queryWords = new Set(keywordsOf(activeQuery(), new Set()));
    const docs = questions.map((q) => ({ ...q, keywords: keywordsOf(q.text, queryWords) }));
    // Keywords in more than half the questions say nothing about a topic
    const df = new Map();
    for (const d of docs) for (const k of d.keywords) df.set(k, (df.get(k) || 0) + 1);
    const tooCommon = new Set(Array.from(df.entries()).filter(([, n]) => docs.length >= 6 && n > docs.length / 2).map(([k]) => k));
    for (const d of docs) d.keywords = d.keywords.filter((k) => !tooCommon.has(k) && (df.get(k) || 0) >= 1);

    const clusters = [];
    const sorted = docs.slice().sort((a, b) => b.engagement - a.engagement);
    for (const d of sorted) {
      let best = null;
      let bestShared = 0;
      for (const c of clusters) {
        const top = topKeywords(c, CONFIG.topKeywordsPerCluster);
        const shared = d.keywords.filter((k) => top.includes(k)).length;
        if (shared > bestShared) { best = c; bestShared = shared; }
      }
      // Short questions have few keywords, so they need fewer in common
      const need = Math.max(1, Math.min(CONFIG.minSharedKeywords, Math.floor(d.keywords.length / 3)));
      if (best && bestShared >= need) {
        best.items.push(d);
        for (const k of d.keywords) best.counts.set(k, (best.counts.get(k) || 0) + 1);
      } else {
        const c = { items: [d], counts: new Map() };
        for (const k of d.keywords) c.counts.set(k, 1);
        clusters.push(c);
      }
    }
    return clusters.map((c) => {
      const top = topKeywords(c, CONFIG.topKeywordsPerCluster).map(display);
      const total = c.items.reduce((s, x) => s + x.engagement, 0);
      return {
        label: top.slice(0, 3).join(' / ') || 'misc',
        keywords: top,
        size: c.items.length,
        totalEngagement: total,
        score: total + c.items.length * 5,
        questions: c.items.sort((a, b) => b.engagement - a.engagement).map((q) => ({ ...q, keywords: q.keywords.map(display) }))
      };
    }).sort((a, b) => b.score - a.score || b.size - a.size);
  }

  function topKeywords(c, n) {
    return Array.from(c.counts.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, n).map(([k]) => k);
  }

  // ==========================================
  // COLLECTION
  // ==========================================

  const state = { running: false, stop: false, destroyed: false, scanned: new Map(), questions: new Map(), clusters: [] };

  function activeQuery() {
    if (CONFIG.query) return CONFIG.query;
    try { return new URL(location.href).searchParams.get('q') || ''; } catch { return ''; }
  }

  function ingest(op, body) {
    if (op !== 'SearchTimeline') return;
    const nodes = [];
    try { collectTweetNodes(body, nodes); } catch { return; }
    const skip = new Set(CONFIG.excludeHandles.map(lower));
    for (const n of nodes) {
      let t;
      try { t = parseTweet(n); } catch { continue; }
      if (state.scanned.has(t.id)) continue;
      state.scanned.set(t.id, true);
      if (t.isRetweet || skip.has(lower(t.author.handle))) continue;
      if (!CONFIG.includeReplies && t.inReplyToId) continue;
      const reason = questionReason(t.text);
      if (!reason) continue;
      state.questions.set(t.id, {
        id: t.id, url: t.url, handle: t.author.handle, name: t.author.name, followers: t.author.followers,
        createdAt: t.createdAt, text: t.text, isReply: !!t.inReplyToId, reason,
        likes: t.metrics.likes, reposts: t.metrics.reposts, replies: t.metrics.replies, views: t.metrics.views,
        engagement: engagement(t.metrics)
      });
    }
  }

  async function mine() {
    if (state.running) return;
    readForm();
    const q = activeQuery();
    if (!q) { setStatus('Type a search query first.'); return; }
    state.running = true;
    state.stop = false;
    state.scanned.clear();
    state.questions.clear();
    render();
    tap.listeners.add(ingest);
    try {
      const path = `/search?q=${encodeURIComponent(q)}&src=typed_query${CONFIG.searchTab === 'live' ? '&f=live' : ''}`;
      setStatus(`Searching "${q}"...`);
      const got = await visit(path, 'SearchTimeline', 20000);
      if (!got) setStatus('No search response yet; scrolling anyway.');
      window.scrollTo(0, 0);
      await sleep(1000);
      const why = await scrollCollect(() => state.scanned.size, {
        maxScrolls: CONFIG.maxScrolls,
        stallLimit: CONFIG.stallLimit,
        delayMs: CONFIG.scrollDelayMs,
        limit: CONFIG.maxPosts,
        shouldStop: () => state.stop || state.destroyed,
        onTick: (n, msg) => setStatus(msg || `Scanned ${n} posts, ${state.questions.size} questions.`)
      });
      console.log(`❓ Scan ended (${why}): ${state.scanned.size} posts, ${state.questions.size} questions.`);
    } finally {
      tap.listeners.delete(ingest);
      state.running = false;
      recluster();
      lsSet('last', { query: q, at: nowIso(), questions: Array.from(state.questions.values()).slice(0, 400) });
      setStatus(`Done: ${state.scanned.size} posts scanned, ${state.questions.size} questions in ${state.clusters.length} clusters.`);
    }
  }

  function recluster() {
    state.clusters = buildClusters(Array.from(state.questions.values()));
    render();
  }

  // ==========================================
  // EXPORTS
  // ==========================================

  function exportJson() {
    download(JSON.stringify({ query: activeQuery(), exportedAt: nowIso(), scanned: state.scanned.size, clusters: state.clusters }, null, 2), 'json', 'application/json');
  }

  function exportCsv() {
    const rows = [];
    state.clusters.forEach((c, i) => c.questions.forEach((q) => rows.push({ cluster: i + 1, clusterLabel: c.label, ...q, keywords: q.keywords.join(' ') })));
    download(toCsv(rows, ['cluster', 'clusterLabel', 'id', 'url', 'handle', 'followers', 'createdAt', 'engagement', 'likes', 'reposts', 'replies', 'views', 'isReply', 'reason', 'keywords', 'text']), 'csv', 'text/csv');
  }

  function mdText(s) {
    return String(s || '').replace(/\s+/g, ' ').replace(/([\\`*_[\]<>|])/g, '\\$1').trim();
  }

  function buildMarkdown() {
    const lines = [`# Content ideas from questions about "${mdText(activeQuery())}"`, '',
      `Generated ${nowIso()} from ${state.scanned.size} posts (${state.questions.size} questions).`, ''];
    state.clusters.forEach((c, i) => {
      lines.push(`## ${i + 1}. ${mdText(c.label)}`, '',
        `${c.size} question${c.size === 1 ? '' : 's'}, ${c.totalEngagement} total engagement. Keywords: ${mdText(c.keywords.join(', '))}`, '',
        `Idea: answer "${mdText(c.questions[0].text).slice(0, 140)}" in a post or thread.`, '');
      for (const q of c.questions.slice(0, 6)) lines.push(`- ${mdText(q.text).slice(0, 220)} ([@${q.handle}](${q.url}), ${q.engagement} engagement)`);
      lines.push('');
    });
    return lines.join('\n');
  }

  function exportMarkdown() {
    download(buildMarkdown(), 'md', 'text/markdown');
  }

  // ==========================================
  // PANEL
  // ==========================================

  const ui = {};

  function setStatus(text) { if (ui.status) ui.status.textContent = text; }

  function readForm() {
    if (!ui.query) return;
    CONFIG.query = ui.query.value.trim();
    CONFIG.searchTab = ui.top.checked ? 'top' : 'live';
    CONFIG.includeReplies = ui.replies.checked;
  }

  function buildPanel() {
    const p = makePanel('❓ Question Miner', `
      .cl { border: 1px solid #2f3336; border-radius: 10px; padding: 8px; margin: 6px 0; }
      .q { margin: 4px 0 4px 6px; font-size: 12px; white-space: pre-wrap; word-break: break-word; }
    `, () => destroy());
    ui.cleanup = p.cleanup;
    ui.query = h('input', { type: 'text', placeholder: 'niche search, e.g. "notion templates"', value: CONFIG.query || activeQuery() });
    ui.top = h('input', { type: 'checkbox', checked: CONFIG.searchTab === 'top' });
    ui.replies = h('input', { type: 'checkbox', checked: CONFIG.includeReplies });
    ui.btnMine = h('button', { text: 'Mine questions', onclick: () => mine() });
    ui.btnStop = h('button', { class: 's', text: 'Stop', onclick: () => { state.stop = true; } });
    ui.status = h('div', { class: 'st', text: 'Type a query and press Mine questions.' });
    ui.list = h('div', { class: 'tbl' });
    p.body.append(
      h('div', { class: 'row' }, ui.query),
      h('div', { class: 'row' }, h('label', {}, ui.top, 'Top tab (default Latest)'), h('label', {}, ui.replies, 'include replies')),
      h('div', { class: 'row' }, ui.btnMine, ui.btnStop,
        h('button', { class: 's', text: 'Markdown', onclick: () => exportMarkdown() }),
        h('button', { class: 's', text: 'CSV', onclick: () => exportCsv() }),
        h('button', { class: 's', text: 'JSON', onclick: () => exportJson() })),
      ui.status, ui.list);
  }

  function render() {
    if (!ui.list) return;
    ui.btnMine.disabled = state.running;
    ui.btnStop.disabled = !state.running;
    ui.list.textContent = '';
    state.clusters.slice(0, 40).forEach((c, i) => {
      const box = h('div', { class: 'cl' },
        h('div', {}, h('b', { text: `${i + 1}. ${c.label}` }), h('span', { class: 'st', text: `  ${c.size} questions · ${c.totalEngagement} engagement` })));
      for (const q of c.questions.slice(0, 4)) {
        box.append(h('div', { class: 'q' }, h('a', { href: q.url, target: '_blank', rel: 'noopener', text: `@${q.handle}` }),
          ` (${q.engagement}) `, q.text.length > 200 ? q.text.slice(0, 200) + '...' : q.text));
      }
      ui.list.append(box);
    });
  }

  function destroy() {
    state.stop = true;
    state.destroyed = true;
    tap.listeners.clear();
    removeTap();
    if (ui.cleanup) ui.cleanup();
  }

  // ==========================================
  // START
  // ==========================================

  installTap();
  buildPanel();

  window.XActions = window.XActions || {};
  window.XActions[ID] = {
    start: mine,
    stop: () => { state.stop = true; },
    recluster,
    isQuestion: questionReason,
    config: CONFIG,
    data: () => ({ query: activeQuery(), clusters: state.clusters }),
    export: exportJson,
    exportCsv,
    exportMarkdown,
    markdown: buildMarkdown,
    destroy
  };
  console.log('❓ Question Miner ready. Console: XActions.questionMiner');
})();
