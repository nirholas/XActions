// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 📊 Views vs Likes Outliers
 * ============================================================
 *
 * @name        viewsVsLikesOutliers.js
 * @description Compute like/view and reply/view rates for the posts on a timeline and list the outliers
 *              both ways, high reach with low love and low reach with high love, using median and IQR fences.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com (any timeline page; one profile's posts gives the cleanest comparison)
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. Press Start. The page scrolls; every post with a view count is measured.
 * 5. Export JSON or CSV, or use the console:
 *    XActions.viewsVsLikesOutliers.report(), .export('csv')
 *
 * HOW OUTLIERS ARE FOUND (Tukey fences, no AI)
 *  - like rate = likes / views, reply rate = replies / views (half a like is
 *    added so posts with 0 likes still get a rate).
 *  - Rates are compared on a log scale by default, because they are skewed:
 *    a post with 10x the median rate is as unusual as one with a tenth of it.
 *  - Q1, median and Q3 of each rate; IQR = Q3 - Q1.
 *    Lower fence = Q1 - k x IQR, upper fence = Q3 + k x IQR (k = iqrFactor).
 *  - High reach, low love: views at or above the median, and a rate below
 *    the lower fence.
 *  - Low reach, high love: views at or below the median, and a rate above
 *    the upper fence.
 *  - Every other post outside a fence is listed as "other outlier".
 *
 * Limits: mixing many accounts (Home, a search) compares different audience
 * sizes, so read those results loosely. Views on very fresh posts are still
 * climbing, so posts younger than minAgeHours are left out.
 *
 * Read-only: it never clicks any action button.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * iqrFactor      k in the fences (1.5 is the usual choice, 3 = only extreme outliers)
 * useLogScale    compare log10 of the rates (recommended)
 * minViews       skip posts with fewer views than this
 * minAgeHours    skip posts younger than this many hours
 * includeReposts when a repost shows up, measure the original post
 * includeReplies include posts that are replies
 * minSample      warn when fewer posts than this were measured
 * autoScroll     scroll the page after Start
 * maxScrolls     hard cap on scrolls per run
 * scrollDelay    ms between scrolls (a random 0 to 40% is added)
 * stallLimit     stop after this many scrolls bring nothing new
 * maxPosts       stop after this many posts
 * showTop        how many posts each list shows in the panel
 */
(() => {
  'use strict';

  const ID = 'viewsVsLikesOutliers';
  const TITLE = 'Views vs Likes Outliers';

  const CONFIG = {
    iqrFactor: 1.5,        // k in Q1 - k*IQR and Q3 + k*IQR
    useLogScale: true,     // compare log10(rate)
    minViews: 500,         // skip posts with fewer views
    minAgeHours: 2,        // skip posts younger than this
    includeReposts: false, // measure originals of reposts
    includeReplies: false, // include reply posts
    minSample: 15,         // warn below this many measured posts
    autoScroll: true,      // scroll to load more posts after Start
    maxScrolls: 60,        // hard cap on scrolls per run
    scrollDelay: 1800,     // ms between scrolls, plus random jitter
    stallLimit: 4,         // stop after N scrolls with nothing new
    maxPosts: 1500,        // stop after this many posts
    showTop: 15,           // posts listed per section
  };

  window.XActions = window.XActions || {};
  const previous = window.XActions[ID];
  if (previous && typeof previous.destroy === 'function') {
    try { previous.destroy(); } catch (e) { /* the old instance is already gone */ }
  }

  const LS_REPORT = `xactions.${ID}.lastReport`;
  const state = { running: false, destroyed: false, added: 0, rateLimited: '', status: 'Ready. Press Start.' };
  const posts = new Map(); // id -> post record

  // ==========================================
  // SMALL HELPERS
  // ==========================================

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const jitter = (ms) => ms + Math.floor(Math.random() * ms * 0.4);
  const today = () => new Date().toISOString().slice(0, 10);
  const log = (...args) => console.log(`📊 [XActions ${TITLE}]`, ...args);
  const fmt = (n) => Number(n || 0).toLocaleString('en-US');
  const clip = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
  const pctStr = (r) => (r * 100 >= 1 ? (r * 100).toFixed(2) : (r * 100).toPrecision(2)) + '%';
  const short = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'K' : String(Math.round(n)));

  function csvCell(v) {
    let s = v == null ? '' : String(v);
    // Formula guard for text; numbers we computed (like -2.5) stay numeric.
    if (typeof v !== 'number' && /^[=+\-@]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }

  function toCsv(rows, columns) {
    const lines = [columns.map(csvCell).join(',')];
    for (const r of rows) lines.push(columns.map((c) => csvCell(r[c])).join(','));
    return lines.join('\r\n');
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

  function safeUrl(u) {
    const s = String(u || '');
    return /^https:\/\/(x\.com|pbs\.twimg\.com)\//.test(s) ? s : 'https://x.com/';
  }

  // ==========================================
  // GRAPHQL TAP (reads what X already downloads, never alters it)
  // ==========================================

  const GQL_URL = /\/i\/api\/graphql\//;
  const origFetch = window.fetch;
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  let patchedFetch = null;

  function installTap() {
    if (patchedFetch) return;
    patchedFetch = async function xactionsFetch(...args) {
      const res = await origFetch.apply(this, args);
      try {
        const url = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) || '';
        if (GQL_URL.test(url)) {
          if (res.status === 429) markRateLimit('X answered HTTP 429 (rate limited)');
          res.clone().json().then((body) => onGraphql(body)).catch(() => { /* not JSON */ });
        }
      } catch (e) { /* never break X's own fetch */ }
      return res;
    };
    window.fetch = patchedFetch;
    XMLHttpRequest.prototype.open = function xactionsOpen(method, url, ...rest) {
      this.__xactionsUrl = String(url || '');
      return origOpen.call(this, method, url, ...rest);
    };
    XMLHttpRequest.prototype.send = function xactionsSend(...args) {
      if (this.__xactionsUrl && GQL_URL.test(this.__xactionsUrl)) {
        this.addEventListener('load', () => {
          if (this.status === 429) markRateLimit('X answered HTTP 429 (rate limited)');
          try { onGraphql(JSON.parse(this.responseText)); } catch (e) { /* not JSON */ }
        });
      }
      return origSend.apply(this, args);
    };
  }

  function removeTap() {
    if (!patchedFetch) return;
    if (window.fetch === patchedFetch) window.fetch = origFetch;
    XMLHttpRequest.prototype.open = origOpen;
    XMLHttpRequest.prototype.send = origSend;
    patchedFetch = null;
  }

  function markRateLimit(reason) {
    if (!state.rateLimited) state.rateLimited = reason;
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

  function tweetNode(result) {
    if (!result) return null;
    const node = result.__typename === 'TweetWithVisibilityResults' ? result.tweet : result;
    return node && node.rest_id && node.legacy ? node : null;
  }

  function userFromResult(userResult) {
    const u = (userResult && (userResult.result || userResult)) || {};
    const legacy = u.legacy || {};
    const core = u.core || {};
    return {
      id: u.rest_id || '',
      handle: core.screen_name || legacy.screen_name || '',
      name: core.name || legacy.name || '',
      followers: typeof legacy.followers_count === 'number' ? legacy.followers_count : null,
    };
  }

  function normalizeTweet(raw) {
    const legacy = raw.legacy || {};
    const rt = tweetNode(legacy.retweeted_status_result && legacy.retweeted_status_result.result);
    if (rt) return CONFIG.includeReposts ? normalizeTweet(rt) : null;
    const author = userFromResult(raw.core && raw.core.user_results);
    const note = raw.note_tweet && raw.note_tweet.note_tweet_results &&
      raw.note_tweet.note_tweet_results.result && raw.note_tweet.note_tweet_results.result.text;
    return {
      id: raw.rest_id,
      url: `https://x.com/${author.handle || 'i'}/status/${raw.rest_id}`,
      author,
      text: (note || legacy.full_text || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'),
      createdAt: legacy.created_at ? new Date(legacy.created_at).toISOString() : null,
      isReply: !!legacy.in_reply_to_status_id_str,
      likes: legacy.favorite_count || 0,
      replies: legacy.reply_count || 0,
      reposts: legacy.retweet_count || 0,
      views: raw.views && raw.views.count ? parseInt(raw.views.count, 10) : 0,
    };
  }

  function onGraphql(body) {
    if (state.destroyed || !body) return;
    const nodes = [];
    try { collectTweetNodes(body, nodes); } catch (e) { return; }
    let added = 0;
    for (const node of nodes) {
      try {
        const rec = normalizeTweet(node);
        if (!rec || !rec.id || posts.has(rec.id) || posts.size >= CONFIG.maxPosts) continue;
        posts.set(rec.id, rec);
        state.added++;
        added++;
      } catch (e) { /* one odd node never stops the batch */ }
    }
    if (added) render();
  }

  // Posts already on screen before pasting have rounded counts ("1.2K"), which
  // would distort rates, so this script only measures posts from X's responses.
  // Scroll up a little after Start, or reload, to have those posts sent again.

  // ==========================================
  // SCROLL ENGINE
  // ==========================================

  function rateLimitSeen() {
    if (state.rateLimited) return state.rateLimited;
    const col = document.querySelector('[data-testid="primaryColumn"]') || document.body;
    const retry = Array.from(col.querySelectorAll('button, [role="button"]'))
      .find((b) => /^\s*retry\s*$/i.test(b.textContent || ''));
    if (retry) return 'X shows a "Retry" button: the timeline stopped loading';
    const toast = document.querySelector('[data-testid="toast"]');
    if (toast && /rate limit|try again later/i.test(toast.textContent || '')) return 'X shows: ' + clip(toast.textContent, 80);
    return '';
  }

  async function scrollCollect() {
    let stalls = 0;
    for (let i = 0; i < CONFIG.maxScrolls; i++) {
      if (!state.running) return 'stopped';
      const before = state.added;
      window.scrollBy(0, Math.round(window.innerHeight * 0.9));
      await sleep(jitter(CONFIG.scrollDelay));
      const limited = rateLimitSeen();
      if (limited) return 'rate limit: ' + limited + '. Wait a few minutes before running again.';
      if (posts.size >= CONFIG.maxPosts) return `reached maxPosts (${CONFIG.maxPosts})`;
      stalls = state.added === before ? stalls + 1 : 0;
      if (stalls >= CONFIG.stallLimit) return 'no new posts after ' + stalls + ' scrolls';
      setStatus(`Scrolling ${i + 1}/${CONFIG.maxScrolls}, ${posts.size} posts read`);
    }
    return `reached maxScrolls (${CONFIG.maxScrolls})`;
  }

  // ==========================================
  // STATISTICS
  // ==========================================

  function quantile(sorted, q) {
    if (!sorted.length) return NaN;
    const pos = (sorted.length - 1) * q;
    const lo = Math.floor(pos);
    const hi = Math.ceil(pos);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  }

  /** Fences on the (optionally log) scale, returned on both scales. */
  function fences(rates) {
    const tf = CONFIG.useLogScale ? (r) => Math.log10(r) : (r) => r;
    const inv = CONFIG.useLogScale ? (v) => Math.pow(10, v) : (v) => v;
    const s = rates.map(tf).sort((a, b) => a - b);
    const q1 = quantile(s, 0.25);
    const median = quantile(s, 0.5);
    const q3 = quantile(s, 0.75);
    const iqr = q3 - q1;
    const low = q1 - CONFIG.iqrFactor * iqr;
    const high = q3 + CONFIG.iqrFactor * iqr;
    return {
      tf,
      scaled: { q1, median, q3, iqr, low, high },
      rate: { q1: inv(q1), median: inv(median), q3: inv(q3), low: CONFIG.useLogScale ? inv(low) : Math.max(0, low), high: inv(high) },
    };
  }

  function measured() {
    const minAge = Date.now() - CONFIG.minAgeHours * 3600000;
    return Array.from(posts.values()).filter((p) => p.views >= CONFIG.minViews &&
      (CONFIG.includeReplies || !p.isReply) &&
      (!p.createdAt || Date.parse(p.createdAt) <= minAge));
  }

  function analyse() {
    const list = measured().map((p) => ({
      ...p,
      likeRate: (p.likes + 0.5) / p.views,
      replyRate: (p.replies + 0.5) / p.views,
    }));
    const empty = { measured: list.length, medianViews: 0, likeFences: null, replyFences: null, highReachLowLove: [], lowReachHighLove: [], otherOutliers: [] };
    if (list.length < 4) return empty;
    const viewsSorted = list.map((p) => p.views).sort((a, b) => a - b);
    const medianViews = quantile(viewsSorted, 0.5);
    const lf = fences(list.map((p) => p.likeRate));
    const rf = fences(list.map((p) => p.replyRate));
    const hrll = [];
    const lrhl = [];
    const other = [];
    for (const p of list) {
      const flags = [];
      const lv = lf.tf(p.likeRate);
      const rv = rf.tf(p.replyRate);
      if (lv < lf.scaled.low) flags.push({ dir: 'low', text: `like rate ${pctStr(p.likeRate)} below the lower fence ${pctStr(lf.rate.low)} (median ${pctStr(lf.rate.median)})` });
      if (lv > lf.scaled.high) flags.push({ dir: 'high', text: `like rate ${pctStr(p.likeRate)} above the upper fence ${pctStr(lf.rate.high)} (median ${pctStr(lf.rate.median)})` });
      if (rv < rf.scaled.low) flags.push({ dir: 'low', text: `reply rate ${pctStr(p.replyRate)} below the lower fence ${pctStr(rf.rate.low)} (median ${pctStr(rf.rate.median)})` });
      if (rv > rf.scaled.high) flags.push({ dir: 'high', text: `reply rate ${pctStr(p.replyRate)} above the upper fence ${pctStr(rf.rate.high)} (median ${pctStr(rf.rate.median)})` });
      if (!flags.length) continue;
      const viewsNote = `${short(p.views)} views (median ${short(medianViews)})`;
      const row = {
        id: p.id, url: p.url, handle: p.author.handle, createdAt: p.createdAt, text: p.text,
        views: p.views, likes: p.likes, replies: p.replies, reposts: p.reposts,
        likeRate: Math.round(p.likeRate * 1e6) / 1e6, replyRate: Math.round(p.replyRate * 1e6) / 1e6,
        // distance from the median on the comparison scale, for sorting
        strength: Math.max(Math.abs(lv - lf.scaled.median), Math.abs(rv - rf.scaled.median)),
        why: [viewsNote, ...flags.map((f) => f.text)].join('; '),
      };
      const anyLow = flags.some((f) => f.dir === 'low');
      const anyHigh = flags.some((f) => f.dir === 'high');
      if (anyLow && p.views >= medianViews) hrll.push({ ...row, group: 'high reach, low love' });
      else if (anyHigh && p.views <= medianViews) lrhl.push({ ...row, group: 'low reach, high love' });
      else other.push({ ...row, group: anyHigh ? 'high reach, high love' : 'low reach, low love' });
    }
    hrll.sort((a, b) => b.views - a.views);
    lrhl.sort((a, b) => b.strength - a.strength);
    other.sort((a, b) => b.strength - a.strength);
    const round = (f) => ({ q1: f.rate.q1, median: f.rate.median, q3: f.rate.q3, lowerFence: f.rate.low, upperFence: f.rate.high });
    return { measured: list.length, medianViews, likeFences: round(lf), replyFences: round(rf), highReachLowLove: hrll, lowReachHighLove: lrhl, otherOutliers: other };
  }

  function report() {
    const a = analyse();
    return {
      script: ID,
      page: location.href,
      generatedAt: new Date().toISOString(),
      config: { ...CONFIG },
      postsRead: posts.size,
      ...a,
      warning: a.measured < CONFIG.minSample ? `Only ${a.measured} posts measured; fences are shaky below ${CONFIG.minSample}.` : '',
    };
  }

  function saveReport(r) {
    try {
      const cap = (list) => list.slice(0, 200);
      localStorage.setItem(LS_REPORT, JSON.stringify({ ...r, highReachLowLove: cap(r.highReachLowLove), lowReachHighLove: cap(r.lowReachHighLove), otherOutliers: cap(r.otherOutliers) }));
    } catch (e) { /* storage full or blocked: the export still works */ }
  }

  function exportAs(kind) {
    const r = report();
    saveReport(r);
    if (kind === 'csv') {
      const rows = [...r.highReachLowLove, ...r.lowReachHighLove, ...r.otherOutliers];
      const cols = ['group', 'views', 'likes', 'replies', 'reposts', 'likeRate', 'replyRate', 'why', 'handle', 'createdAt', 'url', 'text'];
      download(toCsv(rows, cols), 'csv', 'text/csv;charset=utf-8');
    } else {
      download(JSON.stringify(r, null, 2), 'json', 'application/json');
    }
    log(`Exported outliers from ${r.measured} measured posts as ${kind === 'csv' ? 'CSV' : 'JSON'}.`);
  }

  // ==========================================
  // PANEL (Shadow DOM, all data rendered as text)
  // ==========================================

  const CSS = `
    :host{all:initial}
    .panel{font:13px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:#e7e9ea;background:#15202b;border:1px solid #38444d;border-radius:12px;width:430px;max-height:80vh;display:flex;flex-direction:column;box-shadow:0 8px 28px rgba(0,0,0,.45)}
    .hd{display:flex;align-items:center;gap:8px;padding:10px 12px;cursor:move;border-bottom:1px solid #38444d;user-select:none}
    .hd .t{font-weight:700;flex:1}
    .hd button{background:none;border:0;color:#8b98a5;cursor:pointer;font-size:15px}
    .bd{padding:10px 12px;overflow:auto}
    .collapsed .bd{display:none}
    .row{display:flex;flex-wrap:wrap;gap:6px;margin:6px 0;align-items:center}
    button.b{background:#1d9bf0;color:#fff;border:0;border-radius:999px;padding:6px 12px;font-weight:600;cursor:pointer}
    button.b.sec{background:#273340}
    button.b:disabled{opacity:.5;cursor:default}
    .st{color:#8b98a5;font-size:12px;margin:4px 0}
    .warn{color:#ffd400;font-size:12px;margin:4px 0}
    .note{background:#1e2a36;border-radius:8px;padding:6px 8px;color:#c4cfd6;font-size:12px;margin:6px 0}
    h4{margin:10px 0 2px;font-size:13px}
    .item{border-top:1px solid #2f3b47;padding:8px 0}
    .item a{color:#1d9bf0;text-decoration:none}
    .why{color:#ffd400;font-size:12px}
    .dim{color:#8b98a5;font-size:12px}
    .txt{color:#c4cfd6;font-size:12px;white-space:pre-wrap;word-break:break-word}
  `;

  const ui = {};

  function h(tag, props, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v);
    }
    for (const kid of kids.flat()) {
      if (kid == null || kid === false) continue;
      n.appendChild(typeof kid === 'object' ? kid : document.createTextNode(String(kid)));
    }
    return n;
  }

  function buildPanel() {
    const host = h('div', { id: `xactions-${ID}-host` });
    host.style.cssText = 'position:fixed;top:72px;right:16px;z-index:2147483646';
    const root = host.attachShadow({ mode: 'open' });
    root.appendChild(h('style', { text: CSS }));

    ui.start = h('button', { class: 'b', text: 'Start', onclick: () => start() });
    ui.stopBtn = h('button', { class: 'b sec', text: 'Stop', onclick: () => stop() });
    ui.status = h('div', { class: 'st' });
    ui.summary = h('div', { class: 'st' });
    ui.warn = h('div', { class: 'warn' });
    ui.list = h('div', {});
    const collapse = h('button', { text: '−', title: 'Collapse' });
    const close = h('button', { text: '✕', title: 'Close and stop' });
    const header = h('div', { class: 'hd' }, h('span', { class: 't', text: '📊 ' + TITLE }), collapse, close);
    const panel = h('div', { class: 'panel' }, header, h('div', { class: 'bd' },
      h('div', { class: 'row' }, ui.start, ui.stopBtn,
        h('button', { class: 'b sec', text: 'JSON', onclick: () => exportAs('json') }),
        h('button', { class: 'b sec', text: 'CSV', onclick: () => exportAs('csv') })),
      ui.status, ui.summary, ui.warn,
      h('div', { class: 'note', text: 'Posts already on screen before pasting are skipped (their counts are rounded). Fences: Q1 - k x IQR and Q3 + k x IQR on log rates.' }),
      ui.list));
    root.appendChild(panel);

    collapse.addEventListener('click', () => panel.classList.toggle('collapsed'));
    close.addEventListener('click', () => destroy());
    let drag = null;
    header.addEventListener('pointerdown', (e) => {
      if (e.target.tagName === 'BUTTON') return;
      const r = host.getBoundingClientRect();
      drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
      header.setPointerCapture(e.pointerId);
    });
    header.addEventListener('pointermove', (e) => {
      if (!drag) return;
      host.style.left = Math.max(0, e.clientX - drag.dx) + 'px';
      host.style.top = Math.max(0, e.clientY - drag.dy) + 'px';
      host.style.right = 'auto';
    });
    header.addEventListener('pointerup', () => { drag = null; });
    document.body.appendChild(host);
    ui.host = host;
  }

  function setStatus(text) {
    state.status = text;
    if (ui.status) ui.status.textContent = text;
  }

  function section(title, rows) {
    return [h('h4', { text: `${title} (${rows.length})` }),
      ...(rows.length ? rows.slice(0, CONFIG.showTop).map((r) => h('div', { class: 'item' },
        h('div', {}, h('a', { href: safeUrl(r.url), target: '_blank', rel: 'noopener', text: '@' + r.handle }),
          h('span', { class: 'dim', text: ` · ${fmt(r.views)} views · ${fmt(r.likes)} likes · ${fmt(r.replies)} replies` })),
        h('div', { class: 'why', text: r.why }),
        h('div', { class: 'txt', text: clip(r.text, 180) }))) : [h('div', { class: 'st', text: 'None.' })])];
  }

  let renderQueued = false;
  function render() {
    if (renderQueued || !ui.list) return;
    renderQueued = true;
    requestAnimationFrame(() => {
      renderQueued = false;
      const r = report();
      ui.start.disabled = state.running;
      ui.stopBtn.disabled = !state.running;
      ui.status.textContent = state.status;
      ui.summary.textContent = r.likeFences
        ? `${r.measured} posts measured of ${r.postsRead}. Median views ${short(r.medianViews)}, median like rate ${pctStr(r.likeFences.median)} (fences ${pctStr(r.likeFences.lowerFence)} to ${pctStr(r.likeFences.upperFence)}), median reply rate ${pctStr(r.replyFences.median)}.`
        : `${r.measured} posts measured of ${r.postsRead}. Need at least 4 to compute fences.`;
      ui.warn.textContent = r.warning;
      ui.list.replaceChildren(
        ...section('High reach, low love', r.highReachLowLove),
        ...section('Low reach, high love', r.lowReachHighLove),
        ...section('Other outliers', r.otherOutliers));
    });
  }

  // ==========================================
  // CONTROL
  // ==========================================

  async function start() {
    if (state.running || state.destroyed) return;
    state.running = true;
    state.rateLimited = '';
    installTap();
    setStatus('Reading posts...');
    render();
    let why = 'done';
    if (CONFIG.autoScroll) why = await scrollCollect();
    state.running = false;
    const r = report();
    saveReport(r);
    setStatus(`Finished (${why}). ${r.highReachLowLove.length} high-reach/low-love, ${r.lowReachHighLove.length} low-reach/high-love.`);
    log(`Measured ${r.measured} posts.`, { highReachLowLove: r.highReachLowLove.slice(0, 5), lowReachHighLove: r.lowReachHighLove.slice(0, 5) });
    render();
  }

  function stop() {
    state.running = false;
    setStatus('Stopped. The tap keeps reading posts while you scroll by hand.');
    render();
  }

  function destroy() {
    state.running = false;
    state.destroyed = true;
    removeTap();
    if (ui.host) ui.host.remove();
    if (window.XActions[ID] === api) delete window.XActions[ID];
  }

  const api = {
    config: CONFIG,
    start,
    stop,
    destroy,
    report,
    data: () => Array.from(posts.values()),
    export: (kind) => exportAs(kind === 'csv' ? 'csv' : 'json'),
    lastReport: () => { try { return JSON.parse(localStorage.getItem(LS_REPORT) || 'null'); } catch (e) { return null; } },
  };
  window.XActions[ID] = api;

  buildPanel();
  installTap();
  render();
  log('Ready. Press Start in the panel, or call XActions.viewsVsLikesOutliers.start().');
})();
