// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 📐 Ratio Detector
 * ============================================================
 *
 * @name        ratioDetector.js
 * @description Flag posts on any timeline, search or profile where replies or quotes
 *              outnumber likes by a factor you choose, ranked by ratio, with export.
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
 * 4. Press Start in the panel. The page scrolls and every post X loads is
 *    checked. Flagged posts are listed with the numbers that got them flagged.
 * 5. Export JSON or CSV from the panel, or use the console:
 *    XActions.ratioDetector.flagged(), .export('csv'), .stop()
 *
 * Read-only: it never clicks like, reply or any other action button.
 *
 * Counts come from X's own GraphQL responses, so they are exact. Posts that
 * were already on screen before you pasted are read from the page and their
 * counts are rounded ("1.2K"); those rows are marked approximate.
 *
 * Limits: X's reply count includes the author's own replies, so a long
 * self-thread can look like a ratio. Quote counts are not shown on the page,
 * so approximate rows only use replies.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * factor         flag when the count is at least this many times the likes
 * measure        'replies', 'quotes', 'either' (whichever is higher) or
 *                'combined' (replies + quotes)
 * minCount       skip posts with fewer replies/quotes than this
 * includeReposts when a repost shows up, analyse the original post
 * autoScroll     scroll the page after Start to load more posts
 * maxScrolls     hard cap on scrolls per run
 * scrollDelay    ms between scrolls (a random 0 to 40% is added)
 * stallLimit     stop after this many scrolls bring nothing new
 * maxPosts       stop after this many posts have been collected
 * showTop        how many flagged posts the panel lists
 */
(() => {
  'use strict';

  const ID = 'ratioDetector';
  const TITLE = 'Ratio Detector';

  const CONFIG = {
    factor: 2,             // flag when replies (or quotes) >= factor x likes
    measure: 'replies',    // 'replies' | 'quotes' | 'either' | 'combined'
    minCount: 20,          // ignore posts with fewer replies/quotes than this
    includeReposts: true,  // analyse the original when a repost appears
    autoScroll: true,      // scroll to load more posts after Start
    maxScrolls: 60,        // hard cap on scrolls per run
    scrollDelay: 1800,     // ms between scrolls, plus random jitter
    stallLimit: 4,         // stop after N scrolls with nothing new
    maxPosts: 1500,        // stop after this many posts
    showTop: 50,           // flagged posts listed in the panel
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
  const log = (...args) => console.log(`📐 [XActions ${TITLE}]`, ...args);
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

  /** Collect Tweet nodes from a payload, skipping ads, stopping at each tweet. */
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

  function normalizeTweet(raw, operation) {
    const legacy = raw.legacy || {};
    const rt = tweetNode(legacy.retweeted_status_result && legacy.retweeted_status_result.result);
    if (rt && CONFIG.includeReposts) return normalizeTweet(rt, operation);
    if (rt) return null;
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
      metrics: {
        likes: legacy.favorite_count || 0,
        replies: legacy.reply_count || 0,
        quotes: legacy.quote_count || 0,
        reposts: legacy.retweet_count || 0,
        views: raw.views && raw.views.count ? parseInt(raw.views.count, 10) : 0,
      },
      approx: false,
      operation,
    };
  }

  function onGraphql(body, url) {
    if (state.destroyed || !body) return;
    const op = operationName(url);
    const nodes = [];
    try { collectTweetNodes(body, nodes); } catch (e) { return; }
    let added = 0;
    for (const node of nodes) {
      try {
        const rec = normalizeTweet(node, op);
        if (rec && addPost(rec)) added++;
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

  function domCount(el) {
    if (!el) return 0;
    const label = el.getAttribute('aria-label') || '';
    const exact = label.match(/^\s*([\d,]+)\s/);
    if (exact) return parseInt(exact[1].replace(/,/g, ''), 10);
    const m = (el.textContent || '').trim().match(/^([\d.,]+)\s*([KMB])?/i);
    if (!m) return 0;
    const mult = { K: 1e3, M: 1e6, B: 1e9 }[(m[2] || '').toUpperCase()] || 1;
    return Math.round(parseFloat(m[1].replace(/,/g, '')) * mult);
  }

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
          author: { id: '', handle: m[1], name: m[1], followers: null },
          text: textEl ? textEl.innerText : '',
          createdAt: timeEl.getAttribute('datetime'),
          isReply: false,
          metrics: {
            likes: domCount(art.querySelector('[data-testid="like"], [data-testid="unlike"]')),
            replies: domCount(art.querySelector('[data-testid="reply"]')),
            quotes: 0,
            reposts: domCount(art.querySelector('[data-testid="retweet"], [data-testid="unretweet"]')),
            views: domCount(art.querySelector('a[href*="/analytics"]')),
          },
          approx: true,
          operation: 'dom',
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
      setStatus(`Scrolling ${i + 1}/${CONFIG.maxScrolls}, ${posts.size} posts collected`);
    }
    return `reached maxScrolls (${CONFIG.maxScrolls})`;
  }

  // ==========================================
  // ANALYSIS
  // ==========================================

  function evaluate(p) {
    const { likes, replies, quotes } = p.metrics;
    const base = Math.max(likes, 1);
    const measure = String(CONFIG.measure || 'replies');
    const options = [];
    if (measure === 'replies' || measure === 'either') options.push({ kind: 'replies', count: replies });
    if ((measure === 'quotes' || measure === 'either') && !p.approx) options.push({ kind: 'quotes', count: quotes });
    if (measure === 'combined') options.push({ kind: 'replies + quotes', count: replies + quotes });
    let best = null;
    for (const o of options) {
      const ratio = o.count / base;
      if (o.count >= CONFIG.minCount && ratio >= CONFIG.factor && (!best || ratio > best.ratio)) best = { ...o, ratio };
    }
    if (!best) return null;
    const ratio = Math.round(best.ratio * 100) / 100;
    return {
      id: p.id,
      url: p.url,
      handle: p.author.handle,
      name: p.author.name,
      createdAt: p.createdAt,
      text: p.text,
      likes,
      replies,
      quotes: p.approx ? null : quotes,
      views: p.metrics.views,
      measure: best.kind,
      ratio,
      approx: p.approx,
      why: `${fmt(best.count)} ${best.kind} vs ${fmt(likes)} likes = ${ratio}x (flag at ${CONFIG.factor}x, min ${CONFIG.minCount})` +
        (p.approx ? ', counts rounded from the page' : ''),
    };
  }

  function flagged() {
    const out = [];
    for (const p of posts.values()) {
      const r = evaluate(p);
      if (r) out.push(r);
    }
    return out.sort((a, b) => b.ratio - a.ratio);
  }

  function report() {
    const list = flagged();
    return {
      script: ID,
      page: location.href,
      generatedAt: new Date().toISOString(),
      config: { ...CONFIG },
      scanned: posts.size,
      flaggedCount: list.length,
      flaggedShare: posts.size ? Math.round((list.length / posts.size) * 1000) / 10 : 0,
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
      const cols = ['ratio', 'measure', 'replies', 'quotes', 'likes', 'views', 'handle', 'createdAt', 'url', 'approx', 'why', 'text'];
      download(toCsv(r.flagged, cols), 'csv', 'text/csv;charset=utf-8');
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
    .panel{font:13px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:#e7e9ea;background:#15202b;border:1px solid #38444d;border-radius:12px;width:400px;max-height:80vh;display:flex;flex-direction:column;box-shadow:0 8px 28px rgba(0,0,0,.45)}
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
    input,select{background:#1e2a36;color:#e7e9ea;border:1px solid #38444d;border-radius:6px;padding:3px 5px;width:60px}
    select{width:auto}
    .st{color:#8b98a5;font-size:12px;margin:4px 0}
    .note{background:#1e2a36;border-radius:8px;padding:6px 8px;color:#c4cfd6;font-size:12px;margin:6px 0}
    .kpi{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin:6px 0}
    .kpi div{background:#1e2a36;border-radius:8px;padding:6px;text-align:center;color:#8b98a5;font-size:11px}
    .kpi b{display:block;font-size:16px;color:#e7e9ea}
    .item{border-top:1px solid #2f3b47;padding:8px 0}
    .item a{color:#1d9bf0;text-decoration:none}
    .big{font-weight:700;color:#f4212e;margin-right:6px}
    .why{color:#ffd400;font-size:12px}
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

  function numberInput(key, step) {
    const input = h('input', { type: 'number', step: String(step), value: String(CONFIG[key]) });
    input.addEventListener('change', () => {
      const v = parseFloat(input.value);
      if (Number.isFinite(v) && v >= 0) { CONFIG[key] = v; render(); }
    });
    return input;
  }

  function buildPanel() {
    const host = h('div', { id: `xactions-${ID}-host` });
    host.style.cssText = 'position:fixed;top:72px;right:16px;z-index:2147483646';
    const root = host.attachShadow({ mode: 'open' });
    root.appendChild(h('style', { text: CSS }));

    ui.start = h('button', { class: 'b', text: 'Start', onclick: () => start() });
    ui.stopBtn = h('button', { class: 'b sec', text: 'Stop', onclick: () => stop() });
    const measure = h('select', {},
      ['replies', 'quotes', 'either', 'combined'].map((m) => h('option', { value: m, text: m })));
    measure.value = CONFIG.measure;
    measure.addEventListener('change', () => { CONFIG.measure = measure.value; render(); });

    ui.status = h('div', { class: 'st' });
    ui.kpi = h('div', { class: 'kpi' });
    ui.list = h('div', {});
    const collapse = h('button', { text: '−', title: 'Collapse' });
    const close = h('button', { text: '✕', title: 'Close and stop' });
    const header = h('div', { class: 'hd' }, h('span', { class: 't', text: '📐 ' + TITLE }), collapse, close);
    const panel = h('div', { class: 'panel' }, header, h('div', { class: 'bd' },
      h('div', { class: 'row' }, ui.start, ui.stopBtn,
        h('button', { class: 'b sec', text: 'JSON', onclick: () => exportAs('json') }),
        h('button', { class: 'b sec', text: 'CSV', onclick: () => exportAs('csv') })),
      h('div', { class: 'row' },
        h('label', { text: 'factor' }), numberInput('factor', 0.5),
        h('label', { text: 'min' }), numberInput('minCount', 1),
        h('label', { text: 'measure' }), measure),
      ui.status, ui.kpi,
      h('div', { class: 'note', text: 'Ratio = replies (or quotes) divided by likes. Reply counts include the author\'s own thread replies.' }),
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
      const list = flagged();
      ui.start.disabled = state.running;
      ui.stopBtn.disabled = !state.running;
      ui.status.textContent = state.status;
      const share = posts.size ? Math.round((list.length / posts.size) * 1000) / 10 : 0;
      ui.kpi.replaceChildren(
        h('div', {}, h('b', { text: fmt(posts.size) }), 'posts read'),
        h('div', {}, h('b', { text: fmt(list.length) }), 'flagged'),
        h('div', {}, h('b', { text: share + '%' }), 'flagged share'));
      ui.list.replaceChildren(...list.slice(0, CONFIG.showTop).map((r) => h('div', { class: 'item' },
        h('div', {}, h('span', { class: 'big', text: r.ratio + 'x' }),
          h('a', { href: safeUrl(r.url), target: '_blank', rel: 'noopener', text: '@' + r.handle }),
          r.createdAt ? ' · ' + r.createdAt.slice(0, 10) : ''),
        h('div', { class: 'why', text: r.why }),
        h('div', { class: 'txt', text: clip(r.text, 220) }))));
      if (!list.length) ui.list.appendChild(h('div', { class: 'st', text: 'Nothing over the threshold yet.' }));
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
    setStatus('Collecting...');
    render();
    let why = 'done';
    if (CONFIG.autoScroll) why = await scrollCollect();
    state.running = false;
    const r = report();
    saveReport(r);
    setStatus(`Finished (${why}). ${r.scanned} posts read, ${r.flaggedCount} flagged. Scroll more and press Start to add posts.`);
    log(`${r.flaggedCount} of ${r.scanned} posts are over ${CONFIG.factor}x.`, r.flagged.slice(0, 10));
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
    flagged,
    report,
    data: () => Array.from(posts.values()),
    export: (kind) => exportAs(kind === 'csv' ? 'csv' : 'json'),
    lastReport: () => { try { return JSON.parse(localStorage.getItem(LS_REPORT) || 'null'); } catch (e) { return null; } },
  };
  window.XActions[ID] = api;

  buildPanel();
  installTap();
  domSweep();
  render();
  log('Ready. Press Start in the panel, or call XActions.ratioDetector.start().');
})();
