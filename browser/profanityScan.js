// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🧼 Profanity Scan
 * ============================================================
 *
 * @name        profanityScan.js
 * @description Find your own posts and replies that contain words from an editable list or your own
 *              regex, with per-word counts and links, and export the result.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com (any page) while logged in
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Edit CONFIG.words / CONFIG.extraWords / CONFIG.regexes below if you like
 * 4. Paste this entire script and press Enter, then click "Start"
 * 5. The script opens your "Posts and replies" tab (or a date-sliced search) inside
 *    the app, scrolls it, and lists every post with a match and a link to it.
 * 6. Click "Export CSV" or "Export JSON".
 *
 * Console API: window.XActions.profanityScan.start() / .stop() / .data() / .export('csv')
 *
 * Read-only: it never deletes or edits anything. The default list is short and
 * English only on purpose; add words in your own languages. A word ending in `*`
 * also matches longer forms ("damn*" finds "damned"), any other `*` is a literal
 * star, so "sh*t" finds that spelling. Matches respect word edges, so "hell" does
 * not hit "hello".
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * username        Your handle without @. Empty = read it from the sidebar.
 * words           The word list. Edit freely.
 * extraWords      More words, kept apart so you can paste new versions of the script.
 * regexes         Extra patterns as strings, matched case-insensitively.
 * source          'replies' (Posts and replies tab), 'profile' (Posts tab) or 'search'.
 * searchSince     Oldest date for source 'search' (YYYY-MM-DD).
 * sliceDays       Days per search slice.
 * stopAfterEmptySlices Stop the search after this many slices in a row with no posts.
 * includeReplies  Include your replies, not only top-level posts.
 * maxPosts        Stop after this many of your posts were scanned.
 * scrollDelayMin  Shortest wait between scrolls, in ms.
 * scrollDelayMax  Longest wait between scrolls, in ms.
 * maxEmptyScrolls Treat a page as finished after this many empty scrolls.
 * responseTimeout How long to wait for X to answer, in ms.
 */
(() => {
  'use strict';

  const CONFIG = {
    username: '',               // your handle without @, empty = read it from the sidebar
    words: [
      'fuck*', 'f*ck*', 'motherfuck*', 'shit*', 'sh*t*', 'bullshit*', 'bitch*', 'bastard*',
      'asshole*', 'arsehole*', 'dick', 'dickhead*', 'cunt*', 'twat*', 'wanker*', 'prick',
      'piss', 'pissed', 'crap', 'crappy', 'damn*', 'goddamn*', 'dumbass*', 'jackass*',
      'bollocks', 'wtf', 'stfu', 'screw you',
    ],                          // the word list, edit freely
    extraWords: [],             // your own additions
    regexes: [],                // extra patterns as strings, e.g. 'c+r+a+p+'
    source: 'replies',          // 'replies', 'profile' or 'search'
    searchSince: '2006-03-21',  // oldest day for source 'search'
    sliceDays: 90,              // days per search slice
    stopAfterEmptySlices: 6,    // stop the search after this many empty slices in a row
    includeReplies: true,       // include your replies too
    maxPosts: 5000,             // stop after this many of your posts were scanned
    scrollDelayMin: 1500,       // ms, shortest wait between scrolls
    scrollDelayMax: 3200,       // ms, longest wait between scrolls
    maxEmptyScrolls: 4,         // a page is finished after this many empty scrolls
    responseTimeout: 8000,      // ms to wait for X to answer
  };

  const ID = 'profanityScan';
  const TAG = '🧼 [profanityScan]';

  if (window.XActions && window.XActions[ID] && window.XActions[ID].running) {
    console.warn(TAG, 'Already running. Call window.XActions.profanityScan.stop() first.');
    return;
  }

  // ---------------------------------------------------------------- helpers
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const jitter = (a, b) => Math.floor(a + Math.random() * Math.max(0, b - a));
  const HANDLE_RE = /^[A-Za-z0-9_]{1,15}$/;
  const toIso = (v) => { const t = v ? Date.parse(v) : NaN; return Number.isFinite(t) ? new Date(t).toISOString() : ''; };
  const today = () => new Date().toISOString().slice(0, 10);
  const ymd = (d) => d.toISOString().slice(0, 10);

  function csvCell(v) {
    let s = v === null || v === undefined ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }
  function toCsv(headers, rows) {
    return [headers.map(csvCell).join(','), ...rows.map((r) => headers.map((h) => csvCell(r[h])).join(','))].join('\r\n');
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
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
  function myHandle() {
    if (CONFIG.username) return CONFIG.username.replace(/^@/, '');
    const a = document.querySelector('[data-testid="AppTabBar_Profile_Link"]');
    const m = a && (a.getAttribute('href') || '').match(/^\/([A-Za-z0-9_]{1,15})$/);
    return m ? m[1] : '';
  }


  // ---------------------------------------------------------------- matcher
  /** One RegExp per list entry. A trailing * means "and longer forms"; other * are literal. */
  function buildMatchers() {
    const out = [];
    const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    for (const w of [...CONFIG.words, ...CONFIG.extraWords]) {
      const word = String(w || '').trim().toLowerCase();
      if (!word) continue;
      const stem = word.endsWith('*') && word.length > 1;
      const core = stem ? word.slice(0, -1) : word;
      const body = esc(core).replace(/\s+/g, '\\s+');
      try {
        out.push({ label: word, re: new RegExp(`(?<![\\p{L}\\p{N}])${body}${stem ? '[\\p{L}*]*' : ''}(?![\\p{L}\\p{N}])`, 'giu') });
      } catch (e) { console.warn(TAG, 'Skipped word', word, e.message); }
    }
    for (const r of CONFIG.regexes) {
      try { out.push({ label: '/' + r + '/', re: new RegExp(String(r), 'giu') }); } catch (e) { console.warn(TAG, 'Bad regex skipped:', r, e.message); }
    }
    return out;
  }
  let MATCHERS = buildMatchers();

  /** {label: count} for one text. */
  function matchText(text) {
    const body = String(text || '').replace(/https?:\/\/\S+/g, ' ');
    const found = {};
    for (const m of MATCHERS) {
      m.re.lastIndex = 0;
      const n = [...body.matchAll(m.re)].filter((x) => x[0].length > 0).length;
      if (n) found[m.label] = n;
    }
    return found;
  }

  // ---------------------------------------------------------------- state
  const state = {
    running: false,
    stop: false,
    saw429: false,
    lastOpAt: {},
    me: '',
    scanned: new Map(),  // id -> source ('response' | 'dom')
    rows: new Map(),     // id -> row
    totals: {},          // word -> count
    newCount: 0,
    sliceCount: 0,
  };

  // ---------------------------------------------------------------- GraphQL tap
  const GQL = /\/i\/api\/graphql\/[^/?]+\/([A-Za-z0-9_]+)/;
  const origFetch = window.fetch;
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  let tapped = false;

  function installTap() {
    if (tapped) return;
    tapped = true;
    window.fetch = async function xaFetch(...args) {
      const res = await origFetch.apply(this, args);
      try {
        const url = String((args[0] && args[0].url) || args[0] || '');
        const m = url.match(GQL);
        if (m) {
          if (res.status === 429) state.saw429 = true;
          res.clone().json().then((p) => handlePayload(m[1], p)).catch(() => { /* not JSON */ });
        }
      } catch (e) { /* never break the page */ }
      return res;
    };
    XMLHttpRequest.prototype.open = function xaOpen(method, url, ...rest) {
      this.__xaUrl = String(url);
      return origOpen.call(this, method, url, ...rest);
    };
    XMLHttpRequest.prototype.send = function xaSend(...args) {
      const m = this.__xaUrl && this.__xaUrl.match(GQL);
      if (m) {
        this.addEventListener('load', () => {
          if (this.status === 429) state.saw429 = true;
          try { handlePayload(m[1], JSON.parse(this.responseText)); } catch (e) { /* not JSON */ }
        });
      }
      return origSend.apply(this, args);
    };
  }
  function removeTap() {
    if (!tapped) return;
    if (window.fetch.name === 'xaFetch') window.fetch = origFetch;
    XMLHttpRequest.prototype.open = origOpen;
    XMLHttpRequest.prototype.send = origSend;
    tapped = false;
  }

  function collectTweetNodes(node, out) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const n of node) collectTweetNodes(n, out); return; }
    if (typeof node.entryId === 'string' && node.entryId.includes('promoted')) return;
    const c = node.__typename === 'TweetWithVisibilityResults' ? node.tweet : node;
    if (c && c.rest_id && c.legacy && typeof c.legacy.full_text === 'string') { out.push(c); return; }
    for (const k of Object.keys(node)) collectTweetNodes(node[k], out);
  }
  function parseTweet(raw) {
    const L = raw.legacy || {};
    const u = raw.core && raw.core.user_results && raw.core.user_results.result;
    const handle = (u && ((u.core && u.core.screen_name) || (u.legacy && u.legacy.screen_name))) || '';
    const note = raw.note_tweet && raw.note_tweet.note_tweet_results && raw.note_tweet.note_tweet_results.result &&
      raw.note_tweet.note_tweet_results.result.text;
    const media = (L.extended_entities && L.extended_entities.media) || (L.entities && L.entities.media) || [];
    const place = raw.place || L.place;
    return {
      id: String(raw.rest_id),
      handle,
      text: note || L.full_text || '',
      createdAt: toIso(L.created_at),
      isRetweet: !!L.retweeted_status_result,
      isReply: !!L.in_reply_to_status_id_str,
      mediaTypes: media.map((m) => m.type),
      urls: ((L.entities && L.entities.urls) || []).map((x) => x.expanded_url || x.url || '').filter(Boolean),
      place: place && (place.full_name || place.name) ? String(place.full_name || place.name) : '',
      hasCoordinates: !!(L.coordinates || L.geo),
      source: 'response',
    };
  }

  function handlePayload(op, payload) {
    state.lastOpAt[op] = Date.now();
    const nodes = [];
    try { collectTweetNodes(payload, nodes); } catch (e) { return; }
    for (const raw of nodes) {
      try { consider(parseTweet(raw)); } catch (e) { /* skip malformed node */ }
    }
  }


  function consider(t) {
    if (!state.running || !t.id) return;
    if (!state.me || t.handle.toLowerCase() !== state.me.toLowerCase() || t.isRetweet) return;
    if (!CONFIG.includeReplies && t.isReply) return;
    const prev = state.scanned.get(t.id);
    if (prev === 'response') return;
    state.scanned.set(t.id, t.source);
    if (!prev) state.newCount++;
    const found = matchText(t.text);
    const old = state.rows.get(t.id);
    if (old) for (const [w, n] of Object.entries(old.found)) state.totals[w] -= n;
    if (Object.keys(found).length) {
      for (const [w, n] of Object.entries(found)) state.totals[w] = (state.totals[w] || 0) + n;
      const row = {
        id: t.id,
        url: `https://x.com/${state.me}/status/${t.id}`,
        date: t.createdAt,
        kind: t.isReply ? 'reply' : 'post',
        found,
        words: Object.entries(found).map(([w, n]) => (n > 1 ? `${w} x${n}` : w)).join(', '),
        count: Object.values(found).reduce((a, b) => a + b, 0),
        text: t.text.replace(/\s+/g, ' ').slice(0, 280),
        source: t.source,
      };
      state.rows.set(t.id, row);
      if (!old) ui.addRow(row);
    } else if (old) {
      state.rows.delete(t.id);
    }
    ui.counts();
  }

  function domSweep() {
    for (const art of document.querySelectorAll('article[data-testid="tweet"]')) {
      const timeEl = art.querySelector('a[href*="/status/"] time');
      const link = timeEl && timeEl.closest('a');
      const m = link && (link.getAttribute('href') || '').match(/^\/([A-Za-z0-9_]{1,15})\/status\/(\d+)/);
      if (!m || state.scanned.has(m[2])) continue;
      if (art.querySelector('[data-testid="socialContext"] a')) continue;
      const textEl = art.querySelector('[data-testid="tweetText"]');
      const media = [];
      if (art.querySelector('[data-testid="tweetPhoto"]')) media.push('photo');
      if (art.querySelector('[data-testid="videoPlayer"], video')) media.push('video');
      consider({
        id: m[2],
        handle: m[1],
        text: textEl ? textEl.innerText : '',
        createdAt: toIso(timeEl.getAttribute('datetime')),
        isRetweet: false,
        isReply: false,
        mediaTypes: media,
        urls: [],
        place: '',
        hasCoordinates: false,
        source: 'dom',
      });
    }
  }

  // ---------------------------------------------------------------- navigation
  function goTo(path) {
    history.pushState({}, '', path);
    window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
  }
  async function waitForOp(ops, since, timeout) {
    const end = Date.now() + timeout;
    while (Date.now() < end && !state.stop) {
      if (ops.some((op) => (state.lastOpAt[op] || 0) > since)) return true;
      await sleep(250);
    }
    return false;
  }
  function rateLimited() {
    if (state.saw429) return true;
    const toast = document.querySelector('[data-testid="toast"], [role="alert"]');
    if (toast && /rate limit|try again later|too many requests/i.test(toast.textContent || '')) return true;
    const col = document.querySelector('[data-testid="primaryColumn"]');
    return !!col && [...col.querySelectorAll('button, [role="button"]')].some((b) => /^\s*retry\s*$/i.test(b.textContent || ''));
  }

  /** Open a page in-app and scroll it to the end. Returns the number of new posts, or -1 on rate limit. */
  async function scanPage(path, ops) {
    const startNew = state.newCount;
    const t0 = Date.now();
    if (location.pathname + location.search !== path) goTo(path);
    await waitForOp(ops, t0, CONFIG.responseTimeout);
    await sleep(1200);
    domSweep();
    let empty = 0;
    while (!state.stop && empty < CONFIG.maxEmptyScrolls && state.scanned.size < CONFIG.maxPosts) {
      if (rateLimited()) return -1;
      const before = state.newCount;
      const since = Date.now();
      window.scrollTo(0, document.body.scrollHeight);
      await waitForOp(ops, since, CONFIG.responseTimeout);
      await sleep(jitter(CONFIG.scrollDelayMin, CONFIG.scrollDelayMax));
      domSweep();
      empty = state.newCount === before ? empty + 1 : 0;
      ui.status(`Scanning ${path.length > 60 ? path.slice(0, 60) + '...' : path} · ${state.scanned.size} posts`);
    }
    return rateLimited() ? -1 : state.newCount - startNew;
  }

  // ---------------------------------------------------------------- run
  async function start() {
    if (state.running) return;
    state.me = myHandle();
    if (!HANDLE_RE.test(state.me)) {
      ui.status('Could not find your handle. Set CONFIG.username and paste again.');
      return;
    }
    state.running = true;
    state.stop = false;
    state.saw429 = false;
    api.running = true;
    installTap();
    console.log(TAG, `Scanning @${state.me} (source: ${CONFIG.source})`);
    let limited = false;

    if (CONFIG.source === 'search') {
      const floor = Date.parse(CONFIG.searchSince) || Date.parse('2006-03-21');
      let until = new Date(Date.now() + 86400000);
      let emptySlices = 0;
      while (!state.stop && until.getTime() > floor && emptySlices < CONFIG.stopAfterEmptySlices && state.scanned.size < CONFIG.maxPosts) {
        const since = new Date(Math.max(floor, until.getTime() - CONFIG.sliceDays * 86400000));
        const q = `from:${state.me} since:${ymd(since)} until:${ymd(until)}`;
        state.sliceCount++;
        const n = await scanPage(`/search?q=${encodeURIComponent(q)}&src=typed_query&f=live`, ['SearchTimeline']);
        if (n < 0) { limited = true; break; }
        emptySlices = n === 0 ? emptySlices + 1 : 0;
        until = since;
        await sleep(jitter(2000, 4000));
      }
    } else {
      const path = CONFIG.source === 'profile' ? `/${state.me}` : `/${state.me}/with_replies`;
      const ops = CONFIG.source === 'profile' ? ['UserTweets'] : ['UserTweetsAndReplies'];
      limited = (await scanPage(path, ops)) < 0;
    }
    if (limited) console.warn(TAG, 'Rate limit seen, stopped with partial results.');
    finish(limited);
  }


  function finish(limited) {
    state.running = false;
    api.running = false;
    removeTap();
    const msg = `${limited ? 'Rate limited, partial result. ' : 'Done. '}${state.scanned.size} posts scanned, ${state.rows.size} with matches.`;
    ui.status(msg);
    console.log(TAG, msg);
    if (state.rows.size) console.table(topWords());
  }

  function stop() { state.stop = true; ui.status('Stopping...'); }

  function topWords() {
    return Object.entries(state.totals).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]).map(([word, count]) => ({ word, count }));
  }
  function data() {
    return {
      me: state.me,
      scanned: state.scanned.size,
      totals: topWords(),
      posts: [...state.rows.values()].map(({ found, ...r }) => ({ ...r, found })),
      generatedAt: new Date().toISOString(),
    };
  }
  function exportData(fmt = 'json') {
    const rows = [...state.rows.values()];
    if (fmt === 'csv') download(toCsv(['date', 'url', 'kind', 'count', 'words', 'text', 'source', 'id'], rows), 'csv', 'text/csv');
    else download(JSON.stringify(data(), null, 2), 'json', 'application/json');
  }

  const ui = (() => {
    const host = document.createElement('div');
    host.id = 'xactions-' + ID;
    host.style.cssText = 'position:fixed;top:12px;right:12px;z-index:2147483647;';
    const root = host.attachShadow({ mode: 'open' });
    const css = document.createElement('style');
    css.textContent = `
      .box{width:380px;max-height:70vh;display:flex;flex-direction:column;background:#0f1419;color:#e7e9ea;
        font:13px/1.4 system-ui,sans-serif;border:1px solid #2f3336;border-radius:12px;box-shadow:0 8px 28px rgba(0,0,0,.5)}
      .hd{display:flex;align-items:center;justify-content:space-between;padding:10px 12px;border-bottom:1px solid #2f3336;cursor:move}
      .hd b{font-size:14px}
      .x{background:none;border:0;color:#71767b;font-size:16px;cursor:pointer}
      .st{padding:8px 12px;color:#71767b}
      .ct{padding:0 12px 8px}
      .bt{display:flex;flex-wrap:wrap;gap:6px;padding:0 12px 10px}
      button.b{background:#1d9bf0;color:#fff;border:0;border-radius:999px;padding:6px 12px;font-weight:600;cursor:pointer}
      button.s{background:#2f3336}
      .ls{overflow:auto;border-top:1px solid #2f3336}
      .row{padding:8px 12px;border-bottom:1px solid #16181c}
      .row a{color:#1d9bf0;text-decoration:none}
      .mt{color:#71767b;font-size:12px}
      .ty{color:#ffd400;font-weight:600}
      .tx{white-space:pre-wrap;word-break:break-word}`;
    const box = document.createElement('div');
    box.className = 'box';
    const hd = document.createElement('div');
    hd.className = 'hd';
    const title = document.createElement('b');
    title.textContent = '🧼 Profanity Scan';
    const close = document.createElement('button');
    close.className = 'x';
    close.textContent = '✕';
    hd.append(title, close);
    const st = document.createElement('div');
    st.className = 'st';
    st.textContent = 'Ready. Click Start.';
    const ct = document.createElement('div');
    ct.className = 'ct';
    const bt = document.createElement('div');
    bt.className = 'bt';
    const mk = (label, fn, cls = 'b') => { const b = document.createElement('button'); b.className = cls; b.textContent = label; b.addEventListener('click', fn); bt.appendChild(b); };
    mk('Start', () => start());
    mk('Stop', () => stop(), 'b s');
    mk('Export CSV', () => exportData('csv'), 'b s');
    mk('Export JSON', () => exportData('json'), 'b s');
    const ls = document.createElement('div');
    ls.className = 'ls';
    box.append(hd, st, ct, bt, ls);
    root.append(css, box);
    document.body.appendChild(host);

    close.addEventListener('click', () => { stop(); host.remove(); });
    let drag = null;
    hd.addEventListener('mousedown', (e) => { drag = { x: e.clientX - host.offsetLeft, y: e.clientY - host.offsetTop }; });
    window.addEventListener('mousemove', (e) => { if (drag) { host.style.left = (e.clientX - drag.x) + 'px'; host.style.top = (e.clientY - drag.y) + 'px'; host.style.right = 'auto'; } });
    window.addEventListener('mouseup', () => { drag = null; });

    return {
      status(s) { st.textContent = s; },
      counts() { const top = topWords().slice(0, 5).map((w) => `${w.word} ${w.count}`).join(', '); ct.textContent = `Scanned: ${state.scanned.size} · Posts with matches: ${state.rows.size}${top ? ' · Top: ' + top : ''}`; },
      addRow(r) {
        if (ls.childElementCount >= 400) return;
        const d = document.createElement('div');
        d.className = 'row';
        const meta = document.createElement('div');
        meta.className = 'mt';
        meta.textContent = `${r.date ? r.date.slice(0, 10) : 'no date'} · ${r.kind}`;
        const ty = document.createElement('div');
        ty.className = 'ty';
        ty.textContent = r.words;
        const tx = document.createElement('div');
        tx.className = 'tx';
        tx.textContent = r.text.slice(0, 160);
        d.append(meta, ty, tx);
        const a = document.createElement('a');
        a.href = r.url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = 'Open post';
        d.append(a);
        ls.prepend(d);
      },
    };
  })();


  const api = {
    running: false,
    start,
    stop,
    data,
    export: exportData,
    reloadWords() { MATCHERS = buildMatchers(); return MATCHERS.length; },
    _matchText: matchText,
  };
  window.XActions = window.XActions || {};
  window.XActions[ID] = api;
  console.log(TAG, `Loaded with ${MATCHERS.length} patterns. Click Start in the panel, or run window.XActions.profanityScan.start().`);
})();
