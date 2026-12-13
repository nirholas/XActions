// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🕵️ Reply Guy Finder
 * ============================================================
 *
 * @name        replyGuyFinder.js
 * @description Find who replies to an account the most, from a to:handle search (optionally split
 *              into date slices) or from the conversations under its posts, as a leaderboard with first and last reply.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com (any page; on a profile the handle is filled in for you)
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. Type the account's handle in the panel, pick a source, press Start.
 *    - search: opens the search "to:handle" inside the page (Latest tab) and
 *      scrolls it. With "days back" set, the range is split into slices of
 *      "slice days" (since:/until:), which reaches further back than one
 *      long search.
 *    - conversations: opens the account's profile, takes its latest posts,
 *      then opens each post and reads the replies under it.
 * 5. The leaderboard shows reply count, how many different conversations,
 *    first and last reply seen, and a link to the latest one.
 * 6. Export JSON or CSV, or use the console:
 *    XActions.replyGuyFinder.leaderboard(), .export('csv'), .stop()
 *
 * Only replies X shows you are counted: search results are a sample, not a
 * complete record, and protected or deleted replies never appear.
 * Read-only: it navigates and scrolls, it never clicks an action button.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * handle           account to study (blank = taken from the profile you are on)
 * source           'search' (to:handle) or 'conversations' (replies under its posts)
 * daysBack         search only: 0 = no date filter, else search this many days back
 * sliceDays        search only: split daysBack into slices of this many days (0 = one search)
 * postsToScan      conversations only: how many of its latest posts to open
 * includeOwnReplies conversations only: also open posts that are its own replies
 * scrollsPerPage   scrolls per search slice or per post
 * scrollDelay      ms between scrolls (a random 0 to 40% is added)
 * stallLimit       stop a page after this many scrolls bring nothing new
 * visitDelay       ms to wait between pages (a random 0 to 40% is added)
 * pageTimeout      ms to wait for X to answer after opening a page
 * excludeSelf      leave out the account replying to itself (threads)
 * minReplies       hide repliers with fewer replies than this
 * showTop          how many repliers the panel lists
 */
(() => {
  'use strict';

  const ID = 'replyGuyFinder';
  const TITLE = 'Reply Guy Finder';

  const CONFIG = {
    handle: '',             // blank = the profile you are on
    source: 'search',       // 'search' | 'conversations'
    daysBack: 0,            // search: 0 = no date filter
    sliceDays: 7,           // search: slice size in days when daysBack > 0
    postsToScan: 20,        // conversations: latest posts to open
    includeOwnReplies: false, // conversations: also open its replies
    scrollsPerPage: 25,     // scrolls per slice or per post
    scrollDelay: 1700,      // ms between scrolls, plus random jitter
    stallLimit: 3,          // stop a page after N scrolls with nothing new
    visitDelay: 3000,       // ms between pages, plus random jitter
    pageTimeout: 15000,     // ms to wait for X's answer on a new page
    excludeSelf: true,      // ignore the account's replies to itself
    minReplies: 1,          // hide repliers below this count
    showTop: 50,            // repliers listed in the panel
  };

  window.XActions = window.XActions || {};
  const previous = window.XActions[ID];
  if (previous && typeof previous.destroy === 'function') {
    try { previous.destroy(); } catch (e) { /* the old instance is already gone */ }
  }

  const LS_REPORT = `xactions.${ID}.lastReport`;
  const RESERVED = new Set(['home', 'explore', 'search', 'notifications', 'messages', 'i', 'settings', 'compose', 'login', 'logout', 'tos', 'privacy']);
  const state = { running: false, destroyed: false, added: 0, rateLimited: '', status: 'Ready. Enter a handle and press Start.', target: '', pages: [] };
  const posts = new Map(); // id -> post record

  // ==========================================
  // SMALL HELPERS
  // ==========================================

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const jitter = (ms) => ms + Math.floor(Math.random() * ms * 0.4);
  const today = () => new Date().toISOString().slice(0, 10);
  const log = (...args) => console.log(`🕵️ [XActions ${TITLE}]`, ...args);
  const fmt = (n) => Number(n || 0).toLocaleString('en-US');
  const clip = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
  const cleanHandle = (s) => String(s || '').trim().replace(/^@/, '').replace(/[^A-Za-z0-9_]/g, '').slice(0, 15);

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

  function currentProfileHandle() {
    const first = location.pathname.split('/')[1] || '';
    return RESERVED.has(first.toLowerCase()) ? '' : cleanHandle(first);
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
          res.clone().json().then((body) => onGraphql(body, url)).catch(() => { /* not JSON */ });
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
        const url = this.__xactionsUrl;
        this.addEventListener('load', () => {
          if (this.status === 429) markRateLimit('X answered HTTP 429 (rate limited)');
          try { onGraphql(JSON.parse(this.responseText), url); } catch (e) { /* not JSON */ }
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

  function operationName(url) {
    const m = String(url || '').match(/\/graphql\/[^/]+\/([A-Za-z0-9_]+)/);
    return m ? m[1] : '';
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
    const counts = u.relationship_counts || {};
    const followers = typeof legacy.followers_count === 'number' ? legacy.followers_count
      : (typeof counts.followers === 'number' ? counts.followers : null);
    return { id: u.rest_id || '', handle: core.screen_name || legacy.screen_name || '', name: core.name || legacy.name || '', followers };
  }

  function normalizeTweet(raw) {
    const legacy = raw.legacy || {};
    const author = userFromResult(raw.core && raw.core.user_results);
    const note = raw.note_tweet && raw.note_tweet.note_tweet_results &&
      raw.note_tweet.note_tweet_results.result && raw.note_tweet.note_tweet_results.result.text;
    return {
      id: raw.rest_id,
      url: `https://x.com/${author.handle || 'i'}/status/${raw.rest_id}`,
      author,
      text: (note || legacy.full_text || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'),
      createdAt: legacy.created_at ? new Date(legacy.created_at).toISOString() : null,
      conversationId: legacy.conversation_id_str || '',
      inReplyTo: legacy.in_reply_to_status_id_str
        ? { id: legacy.in_reply_to_status_id_str, handle: legacy.in_reply_to_screen_name || '', userId: legacy.in_reply_to_user_id_str || '' }
        : null,
      isRepost: !!(legacy.retweeted_status_result && legacy.retweeted_status_result.result),
    };
  }

  function onGraphql(body, url) {
    if (state.destroyed || !body) return;
    const op = operationName(url);
    const nodes = [];
    try { collectTweetNodes(body, nodes); } catch (e) { nodes.length = 0; }
    let added = 0;
    for (const node of nodes) {
      try {
        const rec = normalizeTweet(node);
        if (rec.isRepost) {
          // The original inside a repost is still a post X showed; keep it, not the wrapper.
          const rt = tweetNode(node.legacy.retweeted_status_result.result);
          if (rt) { const orig = normalizeTweet(rt); if (!posts.has(orig.id)) { posts.set(orig.id, orig); state.added++; added++; } }
          continue;
        }
        if (!posts.has(rec.id)) { posts.set(rec.id, rec); state.added++; added++; }
      } catch (e) { /* one odd node never stops the batch */ }
    }
    notifyOp(op);
    if (added) render();
  }

  // ==========================================
  // IN-APP NAVIGATION
  // ==========================================

  const waiters = [];

  function waitForOp(names, timeoutMs) {
    return new Promise((resolve) => {
      const w = { names, resolve, timer: 0 };
      w.timer = setTimeout(() => {
        const i = waiters.indexOf(w);
        if (i >= 0) waiters.splice(i, 1);
        resolve(false);
      }, timeoutMs);
      waiters.push(w);
    });
  }

  function notifyOp(op) {
    for (const w of waiters.slice()) {
      if (!w.names.includes(op)) continue;
      clearTimeout(w.timer);
      waiters.splice(waiters.indexOf(w), 1);
      w.resolve(true);
    }
  }

  async function visit(path, ops) {
    const wait = waitForOp(ops, CONFIG.pageTimeout);
    window.scrollTo(0, 0);
    history.pushState({}, '', path);
    window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
    const answered = await wait;
    await sleep(900);
    state.pages.push({ path, answered, at: new Date().toISOString() });
    return answered;
  }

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

  /** Scroll the current page until it stops giving new posts. Returns a reason, or '' to continue. */
  async function scrollPage(label, enough) {
    let stalls = 0;
    for (let i = 0; i < CONFIG.scrollsPerPage; i++) {
      if (!state.running) return 'stopped';
      const before = state.added;
      window.scrollBy(0, Math.round(window.innerHeight * 0.9));
      await sleep(jitter(CONFIG.scrollDelay));
      const limited = rateLimitSeen();
      if (limited) return 'rate limit: ' + limited + '. Wait a few minutes before running again.';
      if (enough && enough()) return '';
      stalls = state.added === before ? stalls + 1 : 0;
      if (stalls >= CONFIG.stallLimit) return '';
      setStatus(`${label}: scroll ${i + 1}/${CONFIG.scrollsPerPage}, ${countReplies()} replies to @${state.target} so far`);
    }
    return '';
  }

  // ==========================================
  // COLLECTION
  // ==========================================

  function dayStr(ms) { return new Date(ms).toISOString().slice(0, 10); }

  /** Search slices, newest first: [{ since, until }] or one open-ended slice. */
  function buildSlices() {
    const days = Math.floor(Number(CONFIG.daysBack) || 0);
    if (days <= 0) return [{ since: '', until: '' }];
    const step = Math.floor(Number(CONFIG.sliceDays) || 0) > 0 ? Math.floor(CONFIG.sliceDays) : days;
    const end = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate()) + 86400000;
    const startMs = end - days * 86400000;
    const out = [];
    for (let u = end; u > startMs; u -= step * 86400000) {
      out.push({ since: dayStr(Math.max(startMs, u - step * 86400000)), until: dayStr(u) });
    }
    return out;
  }

  async function runSearch(handle) {
    const slices = buildSlices();
    for (let i = 0; i < slices.length; i++) {
      if (!state.running) return 'stopped';
      const s = slices[i];
      const q = `to:${handle}` + (s.since ? ` since:${s.since} until:${s.until}` : '');
      setStatus(`Search ${i + 1}/${slices.length}: ${q}`);
      await visit(`/search?q=${encodeURIComponent(q)}&src=typed_query&f=live`, ['SearchTimeline']);
      const why = await scrollPage(`Slice ${i + 1}/${slices.length}`);
      if (why) return why;
      if (i < slices.length - 1) await sleep(jitter(CONFIG.visitDelay));
    }
    return `searched ${slices.length} slice${slices.length > 1 ? 's' : ''}`;
  }

  function targetPosts(handle) {
    const lower = handle.toLowerCase();
    return Array.from(posts.values())
      .filter((p) => p.author.handle.toLowerCase() === lower && (CONFIG.includeOwnReplies || !p.inReplyTo))
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }

  async function runConversations(handle) {
    setStatus(`Opening @${handle}'s profile`);
    await visit(`/${handle}`, ['UserTweets', 'UserByScreenName']);
    const why = await scrollPage('Profile', () => targetPosts(handle).length >= CONFIG.postsToScan);
    if (why) return why;
    const list = targetPosts(handle).slice(0, CONFIG.postsToScan);
    if (!list.length) return 'no posts by @' + handle + ' were loaded (protected, suspended, or no posts)';
    for (let i = 0; i < list.length; i++) {
      if (!state.running) return 'stopped';
      await sleep(jitter(CONFIG.visitDelay));
      setStatus(`Post ${i + 1}/${list.length}: reading replies`);
      await visit(`/${handle}/status/${list[i].id}`, ['TweetDetail']);
      const w = await scrollPage(`Post ${i + 1}/${list.length}`);
      if (w) return w;
    }
    return `opened ${list.length} posts`;
  }

  // ==========================================
  // LEADERBOARD
  // ==========================================

  function isReplyToTarget(p) {
    if (!p.inReplyTo || !state.target) return false;
    const lower = state.target.toLowerCase();
    if (CONFIG.excludeSelf && p.author.handle.toLowerCase() === lower) return false;
    return p.inReplyTo.handle.toLowerCase() === lower;
  }

  function countReplies() {
    let n = 0;
    for (const p of posts.values()) if (isReplyToTarget(p)) n++;
    return n;
  }

  function leaderboard() {
    const by = new Map();
    let total = 0;
    for (const p of posts.values()) {
      if (!isReplyToTarget(p)) continue;
      total++;
      const key = p.author.handle.toLowerCase();
      if (!by.has(key)) {
        by.set(key, { handle: p.author.handle, name: p.author.name, followers: p.author.followers, count: 0, convs: new Set(), first: null, last: null });
      }
      const e = by.get(key);
      e.count++;
      if (p.conversationId) e.convs.add(p.conversationId);
      if (e.followers == null && p.author.followers != null) e.followers = p.author.followers;
      if (!e.first || (p.createdAt && p.createdAt < e.first.createdAt)) e.first = p;
      if (!e.last || (p.createdAt && p.createdAt > e.last.createdAt)) e.last = p;
    }
    return Array.from(by.values())
      .filter((e) => e.count >= CONFIG.minReplies)
      .map((e) => ({
        handle: e.handle,
        name: e.name,
        followers: e.followers,
        replies: e.count,
        share: total ? Math.round((e.count / total) * 1000) / 10 : 0,
        conversations: e.convs.size,
        firstReplyAt: e.first ? e.first.createdAt : null,
        lastReplyAt: e.last ? e.last.createdAt : null,
        lastReplyUrl: e.last ? e.last.url : '',
        lastReplyText: e.last ? e.last.text : '',
        profileUrl: `https://x.com/${e.handle}`,
      }))
      .sort((a, b) => b.replies - a.replies || b.conversations - a.conversations);
  }

  function report() {
    const board = leaderboard();
    const dates = Array.from(posts.values()).filter(isReplyToTarget).map((p) => p.createdAt).filter(Boolean).sort();
    return {
      script: ID,
      target: state.target,
      generatedAt: new Date().toISOString(),
      config: { ...CONFIG },
      repliesCounted: countReplies(),
      distinctRepliers: board.length,
      coveredFrom: dates[0] || null,
      coveredTo: dates[dates.length - 1] || null,
      pagesVisited: state.pages.slice(),
      leaderboard: board,
    };
  }

  function saveReport(r) {
    try {
      localStorage.setItem(LS_REPORT, JSON.stringify({ ...r, leaderboard: r.leaderboard.slice(0, 300), pagesVisited: r.pagesVisited.slice(-100) }));
    } catch (e) { /* storage full or blocked: the export still works */ }
  }

  function exportAs(kind) {
    const r = report();
    saveReport(r);
    if (kind === 'csv') {
      const cols = ['handle', 'name', 'replies', 'share', 'conversations', 'firstReplyAt', 'lastReplyAt', 'followers', 'profileUrl', 'lastReplyUrl', 'lastReplyText'];
      download(toCsv(r.leaderboard, cols), 'csv', 'text/csv;charset=utf-8');
    } else {
      download(JSON.stringify(r, null, 2), 'json', 'application/json');
    }
    log(`Exported ${r.distinctRepliers} repliers as ${kind === 'csv' ? 'CSV' : 'JSON'}.`);
  }

  // ==========================================
  // PANEL (Shadow DOM, all data rendered as text)
  // ==========================================

  const CSS = `
    :host{all:initial}
    .panel{font:13px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:#e7e9ea;background:#15202b;border:1px solid #38444d;border-radius:12px;width:420px;max-height:80vh;display:flex;flex-direction:column;box-shadow:0 8px 28px rgba(0,0,0,.45)}
    .hd{display:flex;align-items:center;gap:8px;padding:10px 12px;cursor:move;border-bottom:1px solid #38444d;user-select:none}
    .hd .t{font-weight:700;flex:1}
    .hd button{background:none;border:0;color:#8b98a5;cursor:pointer;font-size:15px}
    .bd{padding:10px 12px;overflow:auto}
    .collapsed .bd{display:none}
    .row{display:flex;flex-wrap:wrap;gap:6px;margin:6px 0;align-items:center}
    button.b{background:#1d9bf0;color:#fff;border:0;border-radius:999px;padding:6px 12px;font-weight:600;cursor:pointer}
    button.b.sec{background:#273340}
    button.b:disabled{opacity:.5;cursor:default}
    label{color:#8b98a5;font-size:12px}
    input,select{background:#1e2a36;color:#e7e9ea;border:1px solid #38444d;border-radius:6px;padding:3px 5px;width:52px}
    input.wide{width:130px}
    select{width:auto}
    .st{color:#8b98a5;font-size:12px;margin:4px 0}
    .note{background:#1e2a36;border-radius:8px;padding:6px 8px;color:#c4cfd6;font-size:12px;margin:6px 0}
    table{width:100%;border-collapse:collapse;font-size:12px}
    th{color:#8b98a5;text-align:left;font-weight:600;padding:3px 4px;border-bottom:1px solid #38444d}
    td{padding:4px;border-bottom:1px solid #2f3b47;vertical-align:top}
    td.n{text-align:right;font-variant-numeric:tabular-nums}
    a{color:#1d9bf0;text-decoration:none}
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

  function numberInput(key) {
    const input = h('input', { type: 'number', min: '0', step: '1', value: String(CONFIG[key]) });
    input.addEventListener('change', () => {
      const v = parseInt(input.value, 10);
      if (Number.isFinite(v) && v >= 0) CONFIG[key] = v;
    });
    return input;
  }

  function buildPanel() {
    const host = h('div', { id: `xactions-${ID}-host` });
    host.style.cssText = 'position:fixed;top:72px;right:16px;z-index:2147483646';
    const root = host.attachShadow({ mode: 'open' });
    root.appendChild(h('style', { text: CSS }));

    ui.handle = h('input', { class: 'wide', type: 'text', placeholder: 'handle', value: cleanHandle(CONFIG.handle) || currentProfileHandle() });
    const source = h('select', {}, h('option', { value: 'search', text: 'search to:handle' }), h('option', { value: 'conversations', text: 'its conversations' }));
    source.value = CONFIG.source === 'conversations' ? 'conversations' : 'search';
    source.addEventListener('change', () => { CONFIG.source = source.value; });
    ui.start = h('button', { class: 'b', text: 'Start', onclick: () => start() });
    ui.stopBtn = h('button', { class: 'b sec', text: 'Stop', onclick: () => stop() });
    ui.status = h('div', { class: 'st' });
    ui.summary = h('div', { class: 'st' });
    ui.list = h('div', {});
    const collapse = h('button', { text: '−', title: 'Collapse' });
    const close = h('button', { text: '✕', title: 'Close and stop' });
    const header = h('div', { class: 'hd' }, h('span', { class: 't', text: '🕵️ ' + TITLE }), collapse, close);
    const panel = h('div', { class: 'panel' }, header, h('div', { class: 'bd' },
      h('div', { class: 'row' }, h('label', { text: '@' }), ui.handle, source),
      h('div', { class: 'row' },
        h('label', { text: 'days back' }), numberInput('daysBack'),
        h('label', { text: 'slice days' }), numberInput('sliceDays'),
        h('label', { text: 'posts' }), numberInput('postsToScan')),
      h('div', { class: 'row' }, ui.start, ui.stopBtn,
        h('button', { class: 'b sec', text: 'JSON', onclick: () => exportAs('json') }),
        h('button', { class: 'b sec', text: 'CSV', onclick: () => exportAs('csv') })),
      ui.status, ui.summary,
      h('div', { class: 'note', text: 'Counts only the replies X shows you. "days back" and "slice days" apply to search; "posts" to conversations.' }),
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

  let renderQueued = false;
  function render() {
    if (renderQueued || !ui.list) return;
    renderQueued = true;
    requestAnimationFrame(() => {
      renderQueued = false;
      ui.start.disabled = state.running;
      ui.stopBtn.disabled = !state.running;
      ui.status.textContent = state.status;
      if (!state.target) { ui.summary.textContent = ''; ui.list.replaceChildren(); return; }
      const board = leaderboard();
      ui.summary.textContent = `@${state.target}: ${fmt(countReplies())} replies from ${fmt(board.length)} accounts (posts read: ${fmt(posts.size)})`;
      const rows = board.slice(0, CONFIG.showTop).map((e, i) => h('tr', {},
        h('td', { class: 'n', text: String(i + 1) }),
        h('td', {}, h('a', { href: safeUrl(e.profileUrl), target: '_blank', rel: 'noopener', text: '@' + e.handle })),
        h('td', { class: 'n', text: fmt(e.replies) }),
        h('td', { class: 'n', text: fmt(e.conversations) }),
        h('td', { text: e.firstReplyAt ? e.firstReplyAt.slice(0, 10) : '' }),
        h('td', {}, e.lastReplyAt ? h('a', { href: safeUrl(e.lastReplyUrl), target: '_blank', rel: 'noopener', text: e.lastReplyAt.slice(0, 10) }) : '')));
      ui.list.replaceChildren(board.length
        ? h('table', {}, h('tr', {}, ['#', 'account', 'replies', 'convs', 'first', 'last'].map((t) => h('th', { text: t }))), rows)
        : h('div', { class: 'st', text: 'No replies counted yet.' }));
    });
  }

  // ==========================================
  // CONTROL
  // ==========================================

  async function start() {
    if (state.running || state.destroyed) return;
    const handle = cleanHandle(ui.handle ? ui.handle.value : CONFIG.handle) || cleanHandle(CONFIG.handle) || currentProfileHandle();
    if (!handle) { setStatus('Enter a handle first.'); return; }
    if (state.target && state.target.toLowerCase() !== handle.toLowerCase()) { posts.clear(); state.pages = []; }
    state.target = handle;
    CONFIG.handle = handle;
    state.running = true;
    state.rateLimited = '';
    installTap();
    render();
    const startPath = location.pathname + location.search;
    let why;
    try {
      why = CONFIG.source === 'conversations' ? await runConversations(handle) : await runSearch(handle);
    } catch (e) {
      why = 'error: ' + (e && e.message ? e.message : e);
    }
    state.running = false;
    const r = report();
    saveReport(r);
    setStatus(`Finished (${why}). ${r.repliesCounted} replies from ${r.distinctRepliers} accounts.`);
    log(`Top repliers to @${handle}:`, r.leaderboard.slice(0, 10).map((e) => `@${e.handle} ${e.replies}`));
    if (!state.rateLimited && location.pathname + location.search !== startPath) {
      history.pushState({}, '', startPath);
      window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
    }
    render();
  }

  function stop() {
    state.running = false;
    setStatus('Stopping after the current scroll...');
    render();
  }

  function destroy() {
    state.running = false;
    state.destroyed = true;
    removeTap();
    for (const w of waiters.splice(0)) { clearTimeout(w.timer); w.resolve(false); }
    if (ui.host) ui.host.remove();
    if (window.XActions[ID] === api) delete window.XActions[ID];
  }

  const api = {
    config: CONFIG,
    start,
    stop,
    destroy,
    leaderboard,
    report,
    slices: buildSlices,
    data: () => Array.from(posts.values()),
    export: (kind) => exportAs(kind === 'csv' ? 'csv' : 'json'),
    lastReport: () => { try { return JSON.parse(localStorage.getItem(LS_REPORT) || 'null'); } catch (e) { return null; } },
  };
  window.XActions[ID] = api;

  buildPanel();
  installTap();
  render();
  log('Ready. Enter a handle in the panel and press Start.');
})();
