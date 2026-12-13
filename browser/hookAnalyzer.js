// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🪝 Hook Analyzer
 * ============================================================
 *
 * @name        hookAnalyzer.js
 * @description Compare the opening lines of the best and worst performing posts from a search or a set
 *              of profiles, and show which hook patterns over-index among the top posts.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com (any page: a search, a profile, or anywhere if you list profiles in the panel)
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. Optional: type handles in the panel (comma separated). The script opens
 *    each profile inside the page and scrolls its posts. Leave it empty to
 *    analyse the page you are on (a search works well).
 * 5. Press Start. When it finishes, the panel lists hook patterns sorted by
 *    how much more often they appear in the top posts than in the bottom ones.
 * 6. Export JSON, CSV (every post with its features) or Markdown (the report).
 *    Console: XActions.hookAnalyzer.report(), .features('How I grew to 10k:')
 *
 * HOW IT WORKS (no AI)
 *  - Posts are ranked by engagement = likes + 2 x reposts + replies + quotes.
 *    With several authors the score is divided by the author's followers
 *    (rankBy 'auto'), so a big account does not win every slot.
 *  - The top and bottom groups are the top and bottom topShare of posts.
 *  - The opening line is the first line, without leading @mentions and links.
 *  - Each pattern (question, number, "I", "you", emoji first, list format,
 *    line breaks ...) is a yes/no test. For each one: share of top posts vs
 *    share of bottom posts, the gap in points, and the lift (top / bottom).
 *
 * Limits: patterns are correlations in the posts you collected, not causes.
 * Small samples swing a lot: aim for 80+ posts. English word tests.
 * Only posts from X's own responses are used (exact counts and follower
 * numbers), so posts already on screen before you pasted are not counted:
 * paste first, then search or open the page, or list profiles in the panel.
 * Read-only: it navigates and scrolls, it never clicks an action button.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * handles          profiles to visit (empty = use the current page)
 * rankBy           'auto', 'engagement', 'perView' or 'perFollower'
 * topShare         share of posts in the top group and in the bottom group (0.25 = quartiles)
 * includeReplies   include posts that are replies
 * minPosts         warn when fewer posts than this were collected
 * scrollsPerPage   scrolls per profile, or on the current page
 * scrollDelay      ms between scrolls (a random 0 to 40% is added)
 * stallLimit       stop a page after this many scrolls bring nothing new
 * visitDelay       ms between profiles (a random 0 to 40% is added)
 * pageTimeout      ms to wait for X to answer after opening a profile
 * maxPosts         stop after this many posts
 * showExamples     example openers shown for the top and bottom groups
 */
(() => {
  'use strict';

  const ID = 'hookAnalyzer';
  const TITLE = 'Hook Analyzer';

  const CONFIG = {
    handles: [],            // e.g. ['nichxbt', 'NASA'] (empty = current page)
    rankBy: 'auto',         // 'auto' | 'engagement' | 'perView' | 'perFollower'
    topShare: 0.25,         // top and bottom group size
    includeReplies: false,  // include reply posts
    minPosts: 40,           // warn below this many posts
    scrollsPerPage: 30,     // scrolls per profile or page
    scrollDelay: 1700,      // ms between scrolls, plus random jitter
    stallLimit: 3,          // stop a page after N scrolls with nothing new
    visitDelay: 3000,       // ms between profiles, plus random jitter
    pageTimeout: 15000,     // ms to wait for X's answer on a new page
    maxPosts: 1500,         // stop after this many posts
    showExamples: 5,        // example openers per group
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
  // HOOK FEATURES (pure functions)
  // ==========================================

  const LIST_LINE = /^\s*(?:[-•*→▪✅👉✔➡]|\d{1,2}[.)]|[1-9]️?⃣)/u;

  function openingLine(text) {
    const t = String(text || '').replace(/\r/g, '').replace(/^(?:\s*@\w+)+\s*/, '');
    const lines = t.split('\n').map((s) => s.replace(/https?:\/\/\S+/g, '').trim()).filter(Boolean);
    let first = lines[0] || '';
    if (first.length > 160) {
      const m = first.match(/^(.{20,}?[.!?])(?:\s|$)/);
      if (m) first = m[1];
    }
    return first;
  }

  const FEATURES = [
    { id: 'question', label: 'Opener asks a question (?)', test: (o) => /\?/.test(o) },
    { id: 'questionWord', label: 'Opens with how/why/what/is/do ...', test: (o) => /^(?:how|why|what|when|where|who|which|is|are|do|does|did|can|should|would|will|have|has)\b/i.test(o) },
    { id: 'number', label: 'Opener has a number', test: (o) => /\d/.test(o) },
    { id: 'startsNumber', label: 'Opens with a number or $amount', test: (o) => /^[$€£]?\d/.test(o) },
    { id: 'usesI', label: 'Opener uses I / my / me', test: (o) => /\b(?:i|i'm|im|i've|i'd|i'll|my|me)\b/i.test(o.replace(/[’]/g, '\'')) },
    { id: 'usesYou', label: 'Opener uses you / your', test: (o) => /\b(?:you|your|you're|youre|you've|yours|u)\b/i.test(o.replace(/[’]/g, '\'')) },
    { id: 'emojiStart', label: 'Opens with an emoji', test: (o) => /^\p{Extended_Pictographic}/u.test(o) },
    { id: 'emojiInOpener', label: 'Emoji anywhere in the opener', test: (o) => /\p{Extended_Pictographic}/u.test(o) },
    { id: 'short', label: 'Short opener (40 characters or less)', test: (o) => o.length > 0 && Array.from(o).length <= 40 },
    { id: 'long', label: 'Long opener (over 100 characters)', test: (o) => Array.from(o).length > 100 },
    { id: 'teaser', label: 'Teaser: ends with ":" or has 👇 / 🧵 / "thread"', test: (o) => /[:：]\s*$|👇|🧵|\bthread\b/i.test(o) },
    { id: 'exclaim', label: 'Opener has "!"', test: (o) => /!/.test(o) },
    { id: 'allCaps', label: 'Opener has an ALL CAPS word', test: (o) => /\b[A-Z]{3,}\b/.test(o) },
    { id: 'hashtag', label: 'Opener has a hashtag', test: (o) => /(^|\s)#\w/.test(o) },
    { id: 'listFormat', label: 'Post uses list format (2+ bullet/numbered lines)', test: (_o, p) => p.text.split('\n').filter((l) => LIST_LINE.test(l)).length >= 2 },
    { id: 'lineBreaks', label: 'Post has line breaks', test: (_o, p) => /\n/.test(p.text.trim()) },
    { id: 'blankLine', label: 'Post has a blank line between paragraphs', test: (_o, p) => /\n\s*\n/.test(p.text.trim()) },
    { id: 'oneLiner', label: 'Post is a single line', test: (_o, p) => !/\n/.test(p.text.trim()) },
    { id: 'link', label: 'Post has a link', test: (_o, p) => p.hasLink },
    { id: 'media', label: 'Post has an image or video', test: (_o, p) => p.hasMedia },
  ];

  function featuresOf(p) {
    const opener = openingLine(p.text);
    const out = { opener, openerChars: Array.from(opener).length, openerWords: opener ? opener.split(/\s+/).length : 0, lines: p.text.trim().split('\n').length };
    for (const f of FEATURES) out[f.id] = !!f.test(opener, p);
    return out;
  }

  // ==========================================
  // SMALL HELPERS
  // ==========================================

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const jitter = (ms) => ms + Math.floor(Math.random() * ms * 0.4);
  const today = () => new Date().toISOString().slice(0, 10);
  const log = (...args) => console.log(`🪝 [XActions ${TITLE}]`, ...args);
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
    if (legacy.retweeted_status_result && legacy.retweeted_status_result.result) return null; // reposts are not the author's hook
    const author = userFromResult(raw.core && raw.core.user_results);
    const note = raw.note_tweet && raw.note_tweet.note_tweet_results &&
      raw.note_tweet.note_tweet_results.result && raw.note_tweet.note_tweet_results.result.text;
    let text = note || legacy.full_text || '';
    // Drop the trailing t.co link X appends for attached media or a quoted post.
    if (!note && Array.isArray(legacy.display_text_range)) text = Array.from(text).slice(0, legacy.display_text_range[1]).join('');
    text = text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    const urls = (legacy.entities && legacy.entities.urls) || [];
    return {
      id: raw.rest_id,
      url: `https://x.com/${author.handle || 'i'}/status/${raw.rest_id}`,
      author,
      text,
      createdAt: legacy.created_at ? new Date(legacy.created_at).toISOString() : null,
      isReply: !!legacy.in_reply_to_status_id_str,
      hasLink: urls.length > 0,
      hasMedia: !!(legacy.extended_entities && legacy.extended_entities.media && legacy.extended_entities.media.length),
      likes: legacy.favorite_count || 0,
      reposts: legacy.retweet_count || 0,
      replies: legacy.reply_count || 0,
      quotes: legacy.quote_count || 0,
      views: raw.views && raw.views.count ? parseInt(raw.views.count, 10) : 0,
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
        if (!rec || !rec.id || posts.has(rec.id) || posts.size >= CONFIG.maxPosts) continue;
        posts.set(rec.id, rec);
        state.added++;
        added++;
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

  async function scrollPage(label) {
    let stalls = 0;
    for (let i = 0; i < CONFIG.scrollsPerPage; i++) {
      if (!state.running) return 'stopped';
      const before = state.added;
      window.scrollBy(0, Math.round(window.innerHeight * 0.9));
      await sleep(jitter(CONFIG.scrollDelay));
      const limited = rateLimitSeen();
      if (limited) return 'rate limit: ' + limited + '. Wait a few minutes before running again.';
      if (posts.size >= CONFIG.maxPosts) return `reached maxPosts (${CONFIG.maxPosts})`;
      stalls = state.added === before ? stalls + 1 : 0;
      if (stalls >= CONFIG.stallLimit) return '';
      setStatus(`${label}: scroll ${i + 1}/${CONFIG.scrollsPerPage}, ${posts.size} posts collected`);
    }
    return '';
  }

  // ==========================================
  // ANALYSIS
  // ==========================================

  function rankMode(list) {
    if (CONFIG.rankBy !== 'auto') return CONFIG.rankBy;
    const authors = new Set(list.map((p) => p.author.handle.toLowerCase()));
    return authors.size > 1 ? 'perFollower' : 'engagement';
  }

  function scoreOf(p, mode) {
    const e = p.likes + 2 * p.reposts + p.replies + p.quotes;
    if (mode === 'perView') return p.views ? e / p.views : null;
    if (mode === 'perFollower') return p.author.followers ? e / p.author.followers : null;
    return e;
  }

  function eligible() {
    return Array.from(posts.values()).filter((p) => (CONFIG.includeReplies || !p.isReply) && openingLine(p.text).length > 0);
  }

  function analyse() {
    const base = eligible();
    const mode = rankMode(base);
    const scored = base.map((p) => ({ p, score: scoreOf(p, mode) })).filter((x) => x.score != null)
      .sort((a, b) => b.score - a.score);
    const n = scored.length;
    const k = Math.max(1, Math.floor(n * CONFIG.topShare));
    const empty = { mode, postsUsed: n, groupSize: 0, patterns: [], averages: null, top: [], bottom: [] };
    if (n < 8) return empty;
    const top = scored.slice(0, k).map((x) => ({ ...x, f: featuresOf(x.p) }));
    const bottom = scored.slice(n - k).map((x) => ({ ...x, f: featuresOf(x.p) }));
    const patterns = FEATURES.map((feat) => {
      const t = top.filter((x) => x.f[feat.id]).length;
      const b = bottom.filter((x) => x.f[feat.id]).length;
      const topPct = Math.round((t / k) * 1000) / 10;
      const bottomPct = Math.round((b / k) * 1000) / 10;
      return {
        id: feat.id,
        label: feat.label,
        topCount: t,
        bottomCount: b,
        topPct,
        bottomPct,
        gapPts: Math.round((topPct - bottomPct) * 10) / 10,
        lift: b ? Math.round(((t / k) / (b / k)) * 100) / 100 : (t ? null : 1),
      };
    }).sort((a, b) => b.gapPts - a.gapPts);
    const avg = (arr, key) => (arr.length ? Math.round((arr.reduce((s, x) => s + x.f[key], 0) / arr.length) * 10) / 10 : 0);
    const averages = {
      top: { openerChars: avg(top, 'openerChars'), openerWords: avg(top, 'openerWords'), lines: avg(top, 'lines') },
      bottom: { openerChars: avg(bottom, 'openerChars'), openerWords: avg(bottom, 'openerWords'), lines: avg(bottom, 'lines') },
    };
    const sample = (arr) => arr.slice(0, CONFIG.showExamples).map((x) => ({ handle: x.p.author.handle, url: x.p.url, score: Math.round(x.score * 10000) / 10000, opener: x.f.opener }));
    return { mode, postsUsed: n, groupSize: k, patterns, averages, top: sample(top), bottom: sample(bottom.slice().reverse()) };
  }

  function report() {
    const a = analyse();
    return {
      script: ID,
      page: location.href,
      handles: CONFIG.handles.slice(),
      generatedAt: new Date().toISOString(),
      config: JSON.parse(JSON.stringify(CONFIG)),
      postsCollected: posts.size,
      ...a,
      warning: a.postsUsed < CONFIG.minPosts ? `Only ${a.postsUsed} posts used; patterns are unreliable below ${CONFIG.minPosts}.` : '',
    };
  }

  function markdown(r) {
    const lines = [`# Hook analysis`, '', `Generated ${r.generatedAt} from ${r.handles.length ? r.handles.map((x) => '@' + x).join(', ') : r.page}.`,
      `${r.postsUsed} posts ranked by ${r.mode}; top and bottom groups of ${r.groupSize}.`, ''];
    if (r.warning) lines.push(`> ${r.warning}`, '');
    lines.push('| Pattern | Top | Bottom | Gap (pts) | Lift |', '|---|---:|---:|---:|---:|');
    for (const p of r.patterns) lines.push(`| ${p.label.replace(/\|/g, '/')} | ${p.topPct}% | ${p.bottomPct}% | ${p.gapPts > 0 ? '+' : ''}${p.gapPts} | ${p.lift == null ? 'only in top' : p.lift} |`);
    if (r.averages) {
      lines.push('', `Average opener: top ${r.averages.top.openerChars} characters / ${r.averages.top.openerWords} words, bottom ${r.averages.bottom.openerChars} / ${r.averages.bottom.openerWords}.`);
      lines.push(`Average lines per post: top ${r.averages.top.lines}, bottom ${r.averages.bottom.lines}.`);
    }
    const ex = (title, arr) => { lines.push('', `## ${title}`, ''); for (const x of arr) lines.push(`- @${x.handle}: ${x.opener.replace(/\n/g, ' ')} (${x.url})`); };
    ex('Top openers', r.top);
    ex('Bottom openers', r.bottom);
    return lines.join('\n') + '\n';
  }

  function saveReport(r) {
    try {
      localStorage.setItem(LS_REPORT, JSON.stringify(r));
    } catch (e) { /* storage full or blocked: the export still works */ }
  }

  function exportAs(kind) {
    const r = report();
    saveReport(r);
    if (kind === 'csv') {
      const mode = r.mode;
      const rows = eligible().map((p) => {
        const f = featuresOf(p);
        return { handle: p.author.handle, url: p.url, createdAt: p.createdAt, likes: p.likes, reposts: p.reposts, replies: p.replies,
          quotes: p.quotes, views: p.views, followers: p.author.followers, score: scoreOf(p, mode), ...f };
      });
      const cols = ['handle', 'url', 'createdAt', 'likes', 'reposts', 'replies', 'quotes', 'views', 'followers', 'score',
        'openerChars', 'openerWords', 'lines', ...FEATURES.map((f) => f.id), 'opener'];
      download(toCsv(rows, cols), 'csv', 'text/csv;charset=utf-8');
    } else if (kind === 'md') {
      download(markdown(r), 'md', 'text/markdown;charset=utf-8');
    } else {
      download(JSON.stringify(r, null, 2), 'json', 'application/json');
    }
    log(`Exported the hook report (${r.postsUsed} posts) as ${kind.toUpperCase()}.`);
  }

  // ==========================================
  // PANEL (Shadow DOM, all data rendered as text)
  // ==========================================

  const CSS = `
    :host{all:initial}
    .panel{font:13px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:#e7e9ea;background:#15202b;border:1px solid #38444d;border-radius:12px;width:440px;max-height:80vh;display:flex;flex-direction:column;box-shadow:0 8px 28px rgba(0,0,0,.45)}
    .hd{display:flex;align-items:center;gap:8px;padding:10px 12px;cursor:move;border-bottom:1px solid #38444d;user-select:none}
    .hd .t{font-weight:700;flex:1}
    .hd button{background:none;border:0;color:#8b98a5;cursor:pointer;font-size:15px}
    .bd{padding:10px 12px;overflow:auto}
    .collapsed .bd{display:none}
    .row{display:flex;flex-wrap:wrap;gap:6px;margin:6px 0;align-items:center}
    button.b{background:#1d9bf0;color:#fff;border:0;border-radius:999px;padding:6px 12px;font-weight:600;cursor:pointer}
    button.b.sec{background:#273340}
    button.b:disabled{opacity:.5;cursor:default}
    input{background:#1e2a36;color:#e7e9ea;border:1px solid #38444d;border-radius:6px;padding:4px 6px;flex:1;min-width:0}
    .st{color:#8b98a5;font-size:12px;margin:4px 0}
    .warn{color:#ffd400;font-size:12px;margin:4px 0}
    .note{background:#1e2a36;border-radius:8px;padding:6px 8px;color:#c4cfd6;font-size:12px;margin:6px 0}
    table{width:100%;border-collapse:collapse;font-size:12px}
    th{color:#8b98a5;text-align:left;font-weight:600;padding:3px 4px;border-bottom:1px solid #38444d}
    td{padding:4px;border-bottom:1px solid #2f3b47;vertical-align:top}
    td.n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
    .up{color:#00ba7c;font-weight:700}
    .down{color:#f4212e;font-weight:700}
    h4{margin:10px 0 2px;font-size:13px}
    .ex{color:#c4cfd6;font-size:12px;margin:3px 0;word-break:break-word}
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

  function buildPanel() {
    const host = h('div', { id: `xactions-${ID}-host` });
    host.style.cssText = 'position:fixed;top:72px;right:16px;z-index:2147483646';
    const root = host.attachShadow({ mode: 'open' });
    root.appendChild(h('style', { text: CSS }));

    ui.handles = h('input', { type: 'text', placeholder: 'handles, comma separated (empty = this page)', value: CONFIG.handles.join(', ') });
    ui.start = h('button', { class: 'b', text: 'Start', onclick: () => start() });
    ui.stopBtn = h('button', { class: 'b sec', text: 'Stop', onclick: () => stop() });
    ui.status = h('div', { class: 'st' });
    ui.summary = h('div', { class: 'st' });
    ui.warn = h('div', { class: 'warn' });
    ui.list = h('div', {});
    const collapse = h('button', { text: '−', title: 'Collapse' });
    const close = h('button', { text: '✕', title: 'Close and stop' });
    const header = h('div', { class: 'hd' }, h('span', { class: 't', text: '🪝 ' + TITLE }), collapse, close);
    const panel = h('div', { class: 'panel' }, header, h('div', { class: 'bd' },
      h('div', { class: 'row' }, ui.handles),
      h('div', { class: 'row' }, ui.start, ui.stopBtn,
        h('button', { class: 'b sec', text: 'JSON', onclick: () => exportAs('json') }),
        h('button', { class: 'b sec', text: 'CSV', onclick: () => exportAs('csv') }),
        h('button', { class: 'b sec', text: 'MD', onclick: () => exportAs('md') })),
      ui.status, ui.summary, ui.warn,
      h('div', { class: 'note', text: 'Gap = share of top posts with the pattern minus share of bottom posts. Correlation in your sample, not a rule.' }),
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
      // The full comparison is cheap but only useful once collection settles.
      if (state.running) {
        ui.summary.textContent = `${fmt(posts.size)} posts collected so far.`;
        return;
      }
      const r = report();
      ui.warn.textContent = r.warning;
      if (!r.groupSize) {
        ui.summary.textContent = `${fmt(r.postsUsed)} usable posts. Need at least 8 to compare.`;
        ui.list.replaceChildren();
        return;
      }
      ui.summary.textContent = `${fmt(r.postsUsed)} posts ranked by ${r.mode}; top and bottom ${r.groupSize} compared. ` +
        `Average opener: top ${r.averages.top.openerChars} chars, bottom ${r.averages.bottom.openerChars} chars.`;
      const rows = r.patterns.map((p) => h('tr', {},
        h('td', { text: p.label }),
        h('td', { class: 'n', text: p.topPct + '%' }),
        h('td', { class: 'n', text: p.bottomPct + '%' }),
        h('td', { class: 'n ' + (p.gapPts > 0 ? 'up' : p.gapPts < 0 ? 'down' : ''), text: (p.gapPts > 0 ? '+' : '') + p.gapPts })));
      const examples = (title, arr) => [h('h4', { text: title }), ...arr.map((x) => h('div', { class: 'ex' },
        h('a', { href: 'https://x.com/' + encodeURIComponent(x.handle), target: '_blank', rel: 'noopener', text: '@' + x.handle }), ': ' + clip(x.opener, 140)))];
      ui.list.replaceChildren(
        h('table', {}, h('tr', {}, ['pattern', 'top', 'bottom', 'gap'].map((t) => h('th', { text: t }))), rows),
        ...examples('Top openers', r.top),
        ...examples('Bottom openers', r.bottom));
    });
  }

  // ==========================================
  // CONTROL
  // ==========================================

  async function start() {
    if (state.running || state.destroyed) return;
    if (ui.handles) CONFIG.handles = ui.handles.value.split(/[,\s]+/).map(cleanHandle).filter(Boolean);
    state.running = true;
    state.rateLimited = '';
    installTap();
    render();
    const startPath = location.pathname + location.search;
    let why = '';
    try {
      if (!CONFIG.handles.length) {
        why = await scrollPage('This page');
      } else {
        for (let i = 0; i < CONFIG.handles.length && !why; i++) {
          if (!state.running) { why = 'stopped'; break; }
          if (i > 0) await sleep(jitter(CONFIG.visitDelay));
          setStatus(`Opening @${CONFIG.handles[i]} (${i + 1}/${CONFIG.handles.length})`);
          await visit('/' + CONFIG.handles[i], ['UserTweets', 'UserByScreenName']);
          why = await scrollPage(`@${CONFIG.handles[i]}`);
        }
        if (!state.rateLimited && location.pathname + location.search !== startPath) {
          history.pushState({}, '', startPath);
          window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
        }
      }
    } catch (e) {
      why = 'error: ' + (e && e.message ? e.message : e);
    }
    state.running = false;
    const r = report();
    saveReport(r);
    setStatus(`Finished${why ? ' (' + why + ')' : ''}. ${r.postsUsed} posts analysed.`);
    log('Patterns, most over-indexed in top posts first:', r.patterns.slice(0, 8).map((p) => `${p.label}: ${p.topPct}% vs ${p.bottomPct}%`));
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
    report,
    features: (text) => featuresOf({ text: String(text || ''), hasLink: /https?:\/\//.test(String(text || '')), hasMedia: false }),
    data: () => Array.from(posts.values()),
    export: (kind) => exportAs(['csv', 'md'].includes(kind) ? kind : 'json'),
    lastReport: () => { try { return JSON.parse(localStorage.getItem(LS_REPORT) || 'null'); } catch (e) { return null; } },
  };
  window.XActions[ID] = api;

  buildPanel();
  installTap();
  render();
  log('Ready. Add handles in the panel or analyse this page, then press Start.');
})();
