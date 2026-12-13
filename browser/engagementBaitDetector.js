// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🎣 Engagement Bait Detector
 * ============================================================
 *
 * @name        engagementBaitDetector.js
 * @description Flag engagement bait on any timeline or search ("like if", "RT to win", "comment YES",
 *              follow-for-follow, giveaway-for-follow, "tag 3 friends") and show how much of the feed it is.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com (any timeline page: search results, a profile, a list or Home)
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. Press Start. The page scrolls and each post X loads is checked against
 *    the patterns below. Each flagged post shows the exact phrase that matched.
 * 5. Export JSON or CSV, or use the console:
 *    XActions.engagementBaitDetector.report(), .check('Like if you agree'), .export('csv')
 *
 * PATTERNS (strong = 2 points, soft = 1 point; a post is flagged at minScore)
 *  strong: like-if, RT/repost-to-win, like + RT, comment-a-word, drop-your-X,
 *          follow-for-follow, giveaway that requires a follow, tag-N-friends,
 *          help-me-reach-N
 *  soft:   engagement questions ("who else", "agree?", "yes or no?"),
 *          follow/bookmark/notifications asks ("follow for more")
 * The lists are plain regular expressions near the top of the script: edit
 * them to suit. English only.
 *
 * Read-only: it never clicks like, repost, follow or any other action button.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * minScore       points needed to flag a post (1 = any pattern, 2 = strong only or two soft)
 * includeSoft    count the soft patterns at all
 * includeReposts when a repost shows up, check the original post
 * autoScroll     scroll the page after Start
 * maxScrolls     hard cap on scrolls per run
 * scrollDelay    ms between scrolls (a random 0 to 40% is added)
 * stallLimit     stop after this many scrolls bring nothing new
 * maxPosts       stop after this many posts
 * showTop        how many flagged posts the panel lists
 */
(() => {
  'use strict';

  const ID = 'engagementBaitDetector';
  const TITLE = 'Engagement Bait Detector';

  const CONFIG = {
    minScore: 1,           // points to flag a post
    includeSoft: true,     // count soft patterns
    includeReposts: true,  // check the original when a repost appears
    autoScroll: true,      // scroll to load more posts after Start
    maxScrolls: 60,        // hard cap on scrolls per run
    scrollDelay: 1800,     // ms between scrolls, plus random jitter
    stallLimit: 4,         // stop after N scrolls with nothing new
    maxPosts: 2000,        // stop after this many posts
    showTop: 60,           // flagged posts listed in the panel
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
  // PATTERNS
  // ==========================================

  const PATTERNS = [
    { id: 'like-if', label: 'Like-if bait', weight: 2,
      // "I like it when ..." is not bait, so a pronoun or helper verb before "like" rules it out.
      re: [/(?:(?<!\b(?:i|you|we|they|she|he|would|i'd|really|don't|dont|do|did|does|might|may|also)\s)\b(?:like|heart)\b|❤️?)\s+(?:this\s+|it\s+)?(?:if\b|when\b|for\s+(?:part|pt|more|a\s+(?:shout\s*out|dm)|\d))/iu] },
    { id: 'rt-to-win', label: 'RT/repost to win or "RT if"', weight: 2,
      re: [/\b(?:rt|retweet|repost)\s+(?:this\s+)?(?:to\s+(?:win|enter|be\s+entered|get)|if\b|for\s+(?:a\s+chance|more|part|\d))/i] },
    { id: 'like-and-rt', label: 'Like + RT ask', weight: 2,
      re: [/\b(?:like|❤️?)\s*(?:\+|&|and|,)\s*(?:rt|retweet|repost|share)\b/iu, /\b(?:rt|retweet|repost)\s*(?:\+|&|and|,)\s*like\b/i, /\bsmash\s+(?:that\s+)?like\b/i] },
    { id: 'comment-word', label: 'Comment-a-word bait', weight: 2,
      re: [
        /\b(?:comment|reply|type|write)\s+(?:with\s+)?["'“‘]?(?:yes|me|done|gm|ready|amen|interested|info|send|want|i'?m\s+in)\b["'”’]?/i,
        /\bcomment\s+["'“‘][^"'”’\n]{1,24}["'”’]/i,
        /\b(?:comment|reply|type)\s+["'“‘]?[A-Z]{2,12}\b(?!\s+[a-z])/,
        /\b(?:comment|reply|type)\s+(?:down\s+)?below\b/i,
      ] },
    { id: 'drop-your', label: 'Drop-your-X ask', weight: 2,
      re: [/\bdrop\s+(?:your|ur|a|an)\s+(?:\w+\s+)?(?:below|👇|handle|@|wallet|address|link|emoji|bag|ca\b|sol\b|eth\b|ticker|project|fav(?:ou?rite)?)/iu] },
    { id: 'follow-for-follow', label: 'Follow-for-follow', weight: 2,
      re: [/\b(?:f4f|follow\s*(?:4|for)\s*follow|follow4follow|follow\s*back|followback|i\s*follow\s*back|ifollowback|ifb|follow\s*train|gain\s*train|gaintrain|teamfollowback|let'?s\s+be\s+mutuals|mutuals?\s+(?:only|wanted|please))\b/i] },
    { id: 'tag-friends', label: 'Tag-your-friends', weight: 2,
      re: [/\btag\s+(?:\d+|one|two|three|four|five|a|your|some)\s+(?:\w+\s+)?(?:friends?|frens?|people|mates|homies|buddies|besties|persons?|accounts?)\b/i, /\btag\s+(?:someone|somebody|a\s+friend)\s+(?:who|that)\b/i] },
    { id: 'help-reach', label: 'Help-me-reach-N', weight: 2,
      re: [/\bhelp\s+me\s+(?:reach|get\s+to|hit)\b/i, /\blet'?s\s+(?:get|reach|hit)\s+(?:this\s+to\s+)?\d/i, /\b(?:get|take)\s+this\s+to\s+\d/i] },
    { id: 'engagement-question', label: 'Engagement question', weight: 1, soft: true,
      re: [/\bwho\s+else\b/i, /\bagree\s*\?/i, /\byes\s+or\s+no\s*\?/i, /\bagree\s+or\s+disagree\b/i, /\btrue\s+or\s+false\s*\?/i,
        /\brate\s+(?:this|it|them)\s+(?:from\s+)?(?:1|one)\s*(?:-|to|\/)\s*10\b/i, /\bam\s+i\s+the\s+only\s+one\b/i, /\bhands\s+up\s+if\b/i] },
    { id: 'follow-ask', label: 'Follow/bookmark/notifications ask', weight: 1, soft: true,
      re: [/\bturn\s+on\s+(?:post\s+)?notifications\b/i, /\bbookmark\s+this\b/i, /\bsave\s+this\s+(?:post|thread)\b/i, /\bfollow\s+(?:me\s+|@\w+\s+)?for\s+more\b/i] },
  ];

  // A giveaway only counts as bait when it also asks for a follow, repost or entry steps.
  const GIVEAWAY = /\b(?:giveaway|give\s*away|giving\s+away|airdrop|raffle|win\s+(?:a|an|\$|\d)|winners?|prize)\b/i;
  const GIVEAWAY_REQ = /\b(?:follow(?:ing)?\s+(?:me|us|@\w+|and|&|\+)|must\s+(?:be\s+)?follow(?:ing)?|to\s+enter|to\s+qualify|rules?\s*:|steps?\s*:)/i;

  /** Matches in one text: [{ id, label, weight, soft, phrase }]. Pure, testable with .check(text). */
  function detectBait(text) {
    const t = String(text || '').replace(/https?:\/\/\S+/g, ' ').replace(/[’‘]/g, '\'');
    const found = [];
    for (const p of PATTERNS) {
      if (p.soft && !CONFIG.includeSoft) continue;
      for (const re of p.re) {
        const m = t.match(re);
        if (m) { found.push({ id: p.id, label: p.label, weight: p.weight, soft: !!p.soft, phrase: m[0].trim() }); break; }
      }
    }
    const g = t.match(GIVEAWAY);
    const req = g && t.match(GIVEAWAY_REQ);
    if (g && req) found.push({ id: 'giveaway-follow', label: 'Giveaway with follow/entry ask', weight: 2, soft: false, phrase: `${g[0].trim()} … ${req[0].trim()}` });
    return found;
  }

  // ==========================================
  // SMALL HELPERS
  // ==========================================

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const jitter = (ms) => ms + Math.floor(Math.random() * ms * 0.4);
  const today = () => new Date().toISOString().slice(0, 10);
  const log = (...args) => console.log(`🎣 [XActions ${TITLE}]`, ...args);
  const fmt = (n) => Number(n || 0).toLocaleString('en-US');
  const clip = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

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
    return { id: u.rest_id || '', handle: core.screen_name || legacy.screen_name || '', name: core.name || legacy.name || '' };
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
      likes: legacy.favorite_count || 0,
      reposts: legacy.retweet_count || 0,
      replies: legacy.reply_count || 0,
      views: raw.views && raw.views.count ? parseInt(raw.views.count, 10) : 0,
      approx: false,
    };
  }

  function onGraphql(body) {
    if (state.destroyed || !body) return;
    const nodes = [];
    try { collectTweetNodes(body, nodes); } catch (e) { return; }
    let added = 0;
    for (const node of nodes) {
      try {
        if (addPost(normalizeTweet(node))) added++;
      } catch (e) { /* one odd node never stops the batch */ }
    }
    if (added) render();
  }

  function addPost(rec) {
    if (!rec || !rec.id) return false;
    const existing = posts.get(rec.id);
    if (existing && !existing.approx) return false;
    if (!existing && posts.size >= CONFIG.maxPosts) return false;
    posts.set(rec.id, rec);
    if (!existing) state.added++;
    return true;
  }

  // ==========================================
  // DOM FALLBACK (posts rendered before the script was pasted)
  // ==========================================

  function domSweep() {
    document.querySelectorAll('article[data-testid="tweet"]').forEach((art) => {
      try {
        const timeEl = art.querySelector('time');
        const anchor = timeEl && timeEl.closest('a[href*="/status/"]');
        const m = anchor && anchor.getAttribute('href').match(/\/([^/]+)\/status\/(\d+)/);
        if (!m || posts.has(m[2])) return;
        const textEl = art.querySelector('[data-testid="tweetText"]');
        addPost({
          id: m[2],
          url: `https://x.com/${m[1]}/status/${m[2]}`,
          author: { id: '', handle: m[1], name: m[1] },
          text: textEl ? textEl.innerText : '',
          createdAt: timeEl.getAttribute('datetime'),
          likes: 0, reposts: 0, replies: 0, views: 0,
          approx: true,
        });
      } catch (e) { /* skip an article that is still rendering */ }
    });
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

  async function scrollCollect() {
    let stalls = 0;
    for (let i = 0; i < CONFIG.maxScrolls; i++) {
      if (!state.running) return 'stopped';
      const before = state.added;
      window.scrollBy(0, Math.round(window.innerHeight * 0.9));
      await sleep(jitter(CONFIG.scrollDelay));
      domSweep();
      const limited = rateLimitSeen();
      if (limited) return 'rate limit: ' + limited + '. Wait a few minutes before running again.';
      if (posts.size >= CONFIG.maxPosts) return `reached maxPosts (${CONFIG.maxPosts})`;
      stalls = state.added === before ? stalls + 1 : 0;
      if (stalls >= CONFIG.stallLimit) return 'no new posts after ' + stalls + ' scrolls';
      setStatus(`Scrolling ${i + 1}/${CONFIG.maxScrolls}, ${posts.size} posts checked`);
    }
    return `reached maxScrolls (${CONFIG.maxScrolls})`;
  }

  // ==========================================
  // REPORT
  // ==========================================

  function flagged() {
    const out = [];
    for (const p of posts.values()) {
      const matches = detectBait(p.text);
      const score = matches.reduce((s, m) => s + m.weight, 0);
      if (!matches.length || score < CONFIG.minScore) continue;
      out.push({
        id: p.id, url: p.url, handle: p.author.handle, createdAt: p.createdAt, text: p.text,
        likes: p.likes, reposts: p.reposts, replies: p.replies, views: p.views, approx: p.approx,
        score, matches,
        why: matches.map((m) => `${m.label}: "${clip(m.phrase, 50)}"`).join('; '),
      });
    }
    return out.sort((a, b) => b.score - a.score || b.likes - a.likes);
  }

  function report() {
    const list = flagged();
    const byPattern = {};
    const byAuthor = {};
    for (const f of list) {
      for (const m of f.matches) byPattern[m.label] = (byPattern[m.label] || 0) + 1;
      byAuthor[f.handle] = (byAuthor[f.handle] || 0) + 1;
    }
    const sortObj = (o) => Object.entries(o).sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ name: k, count: v }));
    return {
      script: ID,
      page: location.href,
      generatedAt: new Date().toISOString(),
      config: { ...CONFIG },
      checked: posts.size,
      flaggedCount: list.length,
      baitShare: posts.size ? Math.round((list.length / posts.size) * 1000) / 10 : 0,
      byPattern: sortObj(byPattern),
      byAuthor: sortObj(byAuthor),
      flagged: list,
    };
  }

  function saveReport(r) {
    try {
      localStorage.setItem(LS_REPORT, JSON.stringify({ ...r, flagged: r.flagged.slice(0, 200) }));
    } catch (e) { /* storage full or blocked: the export still works */ }
  }

  function exportAs(kind) {
    const r = report();
    saveReport(r);
    if (kind === 'csv') {
      const rows = r.flagged.map((f) => ({ ...f, patterns: f.matches.map((m) => m.id).join(' ') }));
      const cols = ['score', 'patterns', 'why', 'handle', 'likes', 'reposts', 'replies', 'views', 'createdAt', 'url', 'approx', 'text'];
      download(toCsv(rows, cols), 'csv', 'text/csv;charset=utf-8');
    } else {
      download(JSON.stringify(r, null, 2), 'json', 'application/json');
    }
    log(`Exported ${r.flaggedCount} flagged posts as ${kind === 'csv' ? 'CSV' : 'JSON'}.`);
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
    .st{color:#8b98a5;font-size:12px;margin:4px 0}
    .note{background:#1e2a36;border-radius:8px;padding:6px 8px;color:#c4cfd6;font-size:12px;margin:6px 0}
    .kpi{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin:6px 0}
    .kpi div{background:#1e2a36;border-radius:8px;padding:6px;text-align:center;color:#8b98a5;font-size:11px}
    .kpi b{display:block;font-size:16px;color:#e7e9ea}
    .chips{display:flex;flex-wrap:wrap;gap:4px;margin:6px 0}
    .chip{background:#273340;border-radius:999px;padding:2px 8px;font-size:11px;color:#c4cfd6}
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
    const soft = h('input', { type: 'checkbox' });
    soft.checked = !!CONFIG.includeSoft;
    soft.addEventListener('change', () => { CONFIG.includeSoft = soft.checked; render(); });
    ui.status = h('div', { class: 'st' });
    ui.kpi = h('div', { class: 'kpi' });
    ui.chips = h('div', { class: 'chips' });
    ui.list = h('div', {});
    const collapse = h('button', { text: '−', title: 'Collapse' });
    const close = h('button', { text: '✕', title: 'Close and stop' });
    const header = h('div', { class: 'hd' }, h('span', { class: 't', text: '🎣 ' + TITLE }), collapse, close);
    const panel = h('div', { class: 'panel' }, header, h('div', { class: 'bd' },
      h('div', { class: 'row' }, ui.start, ui.stopBtn,
        h('button', { class: 'b sec', text: 'JSON', onclick: () => exportAs('json') }),
        h('button', { class: 'b sec', text: 'CSV', onclick: () => exportAs('csv') })),
      h('div', { class: 'row' }, h('label', { class: 'dim' }, soft, ' include soft patterns (questions, "follow for more")')),
      ui.status, ui.kpi, ui.chips,
      h('div', { class: 'note', text: 'Plain pattern matching, English only. Each post shows the phrase that matched.' }),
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
      const r = report();
      ui.start.disabled = state.running;
      ui.stopBtn.disabled = !state.running;
      ui.status.textContent = state.status;
      ui.kpi.replaceChildren(
        h('div', {}, h('b', { text: fmt(r.checked) }), 'posts checked'),
        h('div', {}, h('b', { text: fmt(r.flaggedCount) }), 'bait posts'),
        h('div', {}, h('b', { text: r.baitShare + '%' }), 'bait share'));
      ui.chips.replaceChildren(...r.byPattern.map((p) => h('span', { class: 'chip', text: `${p.name}: ${p.count}` })));
      ui.list.replaceChildren(...r.flagged.slice(0, CONFIG.showTop).map((f) => h('div', { class: 'item' },
        h('div', {}, h('a', { href: safeUrl(f.url), target: '_blank', rel: 'noopener', text: '@' + f.handle }),
          h('span', { class: 'dim', text: ` · ${f.approx ? 'counts not read' : fmt(f.likes) + ' likes'}${f.createdAt ? ' · ' + f.createdAt.slice(0, 10) : ''}` })),
        h('div', { class: 'why', text: f.why }),
        h('div', { class: 'txt', text: clip(f.text, 220) }))));
      if (!r.flagged.length) ui.list.appendChild(h('div', { class: 'st', text: 'No bait found yet.' }));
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
    domSweep();
    setStatus('Checking posts...');
    render();
    let why = 'done';
    if (CONFIG.autoScroll) why = await scrollCollect();
    state.running = false;
    const r = report();
    saveReport(r);
    setStatus(`Finished (${why}). ${r.flaggedCount} of ${r.checked} posts are bait (${r.baitShare}%).`);
    log(`${r.baitShare}% bait in ${r.checked} posts.`, r.byPattern);
    render();
  }

  function stop() {
    state.running = false;
    setStatus('Stopped. The tap keeps checking posts while you scroll by hand.');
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
    patterns: PATTERNS,
    start,
    stop,
    destroy,
    flagged,
    report,
    check: detectBait,
    data: () => Array.from(posts.values()),
    export: (kind) => exportAs(kind === 'csv' ? 'csv' : 'json'),
    lastReport: () => { try { return JSON.parse(localStorage.getItem(LS_REPORT) || 'null'); } catch (e) { return null; } },
  };
  window.XActions[ID] = api;

  buildPanel();
  installTap();
  domSweep();
  render();
  log('Ready. Press Start in the panel, or call XActions.engagementBaitDetector.start().');
})();
