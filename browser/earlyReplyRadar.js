// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 📡 Early Reply Radar
 * ============================================================
 *
 * @name        earlyReplyRadar.js
 * @description Watch the big accounts in your niche (or one list) and see their posts from the
 *              last few minutes, sorted by how fast they are gaining engagement, so you can reply early.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com/home in a tab you can leave open
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. In the panel, list the accounts to watch (one per line or comma
 *    separated) and/or paste a list URL, then press Start
 * 5. Fresh posts appear sorted by velocity (engagement per minute). Click
 *    "Open" to read and reply in a new tab. A beep plays for each new post.
 *
 * HOW IT REFRESHES
 * The radar opens x.com in a hidden frame inside this tab and visits each
 * account there with in-app navigation, reading the posts from X's own
 * responses. If the frame cannot load X, it switches to "tab mode": this tab
 * itself cycles through the accounts, so browse in another tab meanwhile.
 * Posts by watched accounts that show up anywhere you browse are picked up too.
 *
 * The radar only reads. It never replies, likes or posts.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 *
 * accounts          handles to watch (also editable in the panel, saved between runs)
 * listUrl           a list to watch instead of, or as well as, accounts
 * maxAgeMinutes     show posts newer than this many minutes
 * includeReplies    also show their replies, not only top-level posts
 * minVelocity       hide posts slower than this many engagements per minute
 * cycleSeconds      minimum time for one full pass over all targets
 * perTargetDelayMs  wait between targets (random jitter is added)
 * useHiddenFrame    try the hidden frame first (false = tab mode right away)
 * sound             beep when a new post appears
 * desktopNotify     also show a desktop notification for each new post
 * alertOnFirstPass  alert for posts found on the very first pass
 * maxCards          most posts to show at once
 */
(() => {
  'use strict';

  const ID = 'earlyReplyRadar';
  const LS = 'xactions.earlyReplyRadar.';

  const CONFIG = {
    accounts: [],              // e.g. ['naval', 'paulg']
    listUrl: '',               // e.g. 'https://x.com/i/lists/1234567890'
    maxAgeMinutes: 30,         // freshness window
    includeReplies: false,     // show their replies too
    minVelocity: 0,            // engagements per minute
    cycleSeconds: 90,          // minimum full-pass time
    perTargetDelayMs: 4000,    // wait between targets
    useHiddenFrame: true,      // hidden frame first, tab mode as fallback
    sound: true,               // beep on new post
    desktopNotify: false,      // desktop notification on new post
    alertOnFirstPass: false,   // alert for posts found on the first pass
    maxCards: 40               // posts shown at once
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

  function lsGet(key, fallback) {
    try { const raw = localStorage.getItem(LS + key); return raw ? JSON.parse(raw) : fallback; } catch { return fallback; }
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

  let audioCtx = null;

  /** Short WebAudio beep; no audio files. Call once from a click first so the browser allows sound. */
  function beep(freq = 880, ms = 180, times = 1) {
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.resume) audioCtx.resume();
      for (let i = 0; i < times; i++) {
        const o = audioCtx.createOscillator();
        const g = audioCtx.createGain();
        const t0 = audioCtx.currentTime + i * (ms / 1000 + 0.08);
        o.type = 'sine';
        o.frequency.value = freq;
        g.gain.value = 0.08;
        o.connect(g);
        g.connect(audioCtx.destination);
        o.start(t0);
        o.stop(t0 + ms / 1000);
      }
    } catch { /* sound is optional */ }
  }

  function notify(title, body, url) {
    try {
      if (!('Notification' in window) || Notification.permission !== 'granted') return;
      const n = new Notification(title, { body: String(body || '').slice(0, 180), tag: `xactions-${ID}-${Date.now()}` });
      n.onclick = () => { window.focus(); if (url) window.open(url, '_blank', 'noopener'); };
    } catch { /* notifications are optional */ }
  }

  // ==========================================
  // STATE AND TARGETS
  // ==========================================

  const saved = lsGet('targets', null);
  if (saved && !CONFIG.accounts.length && !CONFIG.listUrl) {
    CONFIG.accounts = Array.isArray(saved.accounts) ? saved.accounts : [];
    CONFIG.listUrl = saved.listUrl || '';
  }

  const state = {
    running: false,
    destroyed: false,
    passes: 0,
    baselineDone: false,
    posts: new Map(),                         // id -> post
    seen: new Set(lsGet('seen', [])),         // ids already alerted
    backoffMs: 0,
    nextPassAt: 0,
    unread: 0
  };

  const engine = { mode: '', frame: null, win: window, silent: 0 };
  const baseTitle = document.title.replace(/^\(\d+\) /, '');

  function listId() {
    const m = String(CONFIG.listUrl || '').match(/lists\/(\d+)/);
    return m ? m[1] : '';
  }

  function handles() {
    return CONFIG.accounts.map(lower).filter((x) => /^[a-z0-9_]{1,15}$/.test(x));
  }

  function targets() {
    const list = handles().map((x) => ({ label: '@' + x, path: '/' + x, op: 'UserTweets' }));
    if (listId()) list.push({ label: 'list ' + listId(), path: `/i/lists/${listId()}`, op: 'ListLatestTweetsTimeline' });
    return list;
  }

  function velocity(p) {
    const ageMin = Math.max(1, (Date.now() - Date.parse(p.createdAt)) / 60000);
    const m = p.metrics;
    return (m.likes + 2 * m.reposts + 2 * m.quotes + 1.5 * m.replies) / ageMin;
  }

  function isFresh(p) {
    return p.createdAt && Date.now() - Date.parse(p.createdAt) <= CONFIG.maxAgeMinutes * 60000;
  }

  // ==========================================
  // INGEST
  // ==========================================

  function ingest(op, body, url) {
    const watch = new Set(handles());
    const lid = listId();
    const fromList = op === 'ListLatestTweetsTimeline' && lid && String(url).includes(lid);
    if (!watch.size && !fromList) return;
    const nodes = [];
    try { collectTweetNodes(body, nodes); } catch { return; }
    let changed = false;
    for (const n of nodes) {
      let t;
      try { t = parseTweet(n); } catch { continue; }
      if (t.isRetweet || !t.createdAt) continue;
      if (!fromList && !watch.has(lower(t.author.handle))) continue;
      if (!CONFIG.includeReplies && t.inReplyToId && lower(t.inReplyToHandle) !== lower(t.author.handle)) continue;
      const old = state.posts.get(t.id);
      state.posts.set(t.id, { ...t, firstSeen: old ? old.firstSeen : nowIso(), lastSeen: nowIso(), isNew: old ? old.isNew : false });
      changed = true;
      if (!old && isFresh(t) && !state.seen.has(t.id)) {
        state.seen.add(t.id);
        if (state.baselineDone || CONFIG.alertOnFirstPass) announce(state.posts.get(t.id));
      }
    }
    if (changed) { prune(); render(); }
  }

  function announce(p) {
    p.isNew = true;
    state.unread++;
    document.title = `(${state.unread}) ${baseTitle}`;
    if (CONFIG.sound) beep(990, 140, 2);
    if (CONFIG.desktopNotify) notify(`New post from @${p.author.handle}`, p.text, p.url);
    console.log(`📡 New: @${p.author.handle} ${p.url}`);
    lsSet('seen', Array.from(state.seen).slice(-3000));
  }

  function prune() {
    const cutoff = Date.now() - Math.max(CONFIG.maxAgeMinutes, 60) * 60000 * 3;
    for (const [id, p] of state.posts) if (Date.parse(p.createdAt) < cutoff) state.posts.delete(id);
  }

  // ==========================================
  // ENGINE: hidden frame first, tab mode as fallback
  // ==========================================

  async function openFrame() {
    const frame = document.createElement('iframe');
    frame.src = 'https://x.com/home';
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    frame.style.cssText = 'position:fixed;left:-12000px;top:0;width:1000px;height:1200px;border:0;opacity:0;pointer-events:none;';
    document.body.appendChild(frame);
    const loaded = await new Promise((resolve) => {
      const t = setTimeout(() => resolve(false), 30000);
      frame.addEventListener('load', () => { clearTimeout(t); resolve(true); }, { once: true });
    });
    try {
      if (!loaded) throw new Error('frame did not load');
      const w = frame.contentWindow;
      let ready = false;
      for (let i = 0; i < 60 && !ready; i++) {
        ready = !!w.document.querySelector('[data-testid="primaryColumn"]');
        if (!ready) await sleep(500);
      }
      if (!ready) throw new Error('X app did not start in the frame');
      installTap(w);
      engine.frame = frame;
      engine.win = w;
      engine.mode = 'frame';
      return true;
    } catch (e) {
      frame.remove();
      console.warn(`📡 Hidden frame unavailable (${e.message}).`);
      return false;
    }
  }

  function useTabMode(reason) {
    removeTap();
    if (engine.frame) { engine.frame.remove(); engine.frame = null; }
    installTap(window);
    engine.win = window;
    engine.mode = 'tab';
    engine.silent = 0;
    setStatus(`Tab mode (${reason}): this tab now cycles through the accounts. Browse in another tab.`);
  }

  async function startEngine() {
    if (CONFIG.useHiddenFrame) {
      setStatus('Opening a hidden x.com frame...');
      removeTap();
      if (await openFrame()) {
        installTopPassiveTap();
        return;
      }
    }
    useTabMode(CONFIG.useHiddenFrame ? 'the hidden frame could not load X' : 'chosen in config');
  }

  // In frame mode the top window still gets a light tap, so posts from watched
  // accounts that the user scrolls past while browsing are picked up.
  const topTap = { orig: null };
  function installTopPassiveTap() {
    if (topTap.orig) return;
    topTap.orig = window.fetch;
    const orig = topTap.orig;
    window.fetch = async function xaTopFetch(...args) {
      const res = await orig.apply(this, args);
      try {
        const url = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) || '';
        const m = String(url).match(GQL);
        if (m) res.clone().json().then((body) => ingest(m[1], body, url)).catch(() => { /* not JSON */ });
      } catch { /* never break X's own fetch */ }
      return res;
    };
  }
  function removeTopPassiveTap() {
    if (topTap.orig) { window.fetch = topTap.orig; topTap.orig = null; }
  }

  async function sleepWhileRunning(ms) {
    const until = Date.now() + ms;
    while (state.running && Date.now() < until) await sleep(Math.min(1000, until - Date.now()));
  }

  async function loop() {
    while (state.running) {
      const started = Date.now();
      const list = targets();
      for (const t of list) {
        if (!state.running) break;
        if (Date.now() - tap.rateLimitedAt < 60000) {
          state.backoffMs = Math.min(Math.max(state.backoffMs * 2, 60000), 900000);
          setStatus(`X is rate limiting. Pausing ${Math.round(state.backoffMs / 1000)}s.`);
          await sleepWhileRunning(state.backoffMs);
          if (!state.running) break;
        }
        setStatus(`Pass ${state.passes + 1}: checking ${t.label} (${engine.mode} mode)`);
        const got = await visit(t.path, t.op, 15000, null, engine.win);
        if (got) {
          engine.silent = 0;
          if (got.status !== 429) state.backoffMs = 0;
        } else if (++engine.silent >= 2 && engine.mode === 'frame') {
          removeTopPassiveTap();
          useTabMode('the hidden frame stopped returning data');
        }
        await sleepWhileRunning(jitter(CONFIG.perTargetDelayMs));
      }
      if (!state.running) break;
      state.passes++;
      state.baselineDone = true;
      for (const p of state.posts.values()) if (p.isNew && Date.now() - Date.parse(p.firstSeen) > 10 * 60000) p.isNew = false;
      const wait = CONFIG.cycleSeconds * 1000 - (Date.now() - started);
      state.nextPassAt = Date.now() + Math.max(0, wait);
      setStatus(`Pass ${state.passes} done (${engine.mode} mode). ${freshPosts().length} fresh posts.`);
      render();
      if (wait > 0) await sleepWhileRunning(wait);
    }
  }

  async function start() {
    if (state.running) return;
    readForm();
    if (!targets().length) { setStatus('Add at least one account or a list URL first.'); return; }
    if (CONFIG.desktopNotify && 'Notification' in window && Notification.permission === 'default') {
      try { await Notification.requestPermission(); } catch { /* optional */ }
    }
    if (CONFIG.sound) beep(660, 60);
    state.running = true;
    render();
    if (!engine.mode) await startEngine();
    tap.listeners.add(ingest);
    loop().catch((e) => { console.error('📡 Radar stopped:', e); state.running = false; render(); });
  }

  function stop() {
    state.running = false;
    setStatus('Stopped.');
    render();
  }

  // ==========================================
  // OUTPUT
  // ==========================================

  function freshPosts() {
    return Array.from(state.posts.values())
      .filter(isFresh)
      .map((p) => ({ ...p, velocity: velocity(p) }))
      .filter((p) => p.velocity >= CONFIG.minVelocity)
      .sort((a, b) => b.velocity - a.velocity);
  }

  function rowsForExport() {
    return freshPosts().map((p) => ({
      id: p.id, url: p.url, handle: p.author.handle, followers: p.author.followers, createdAt: p.createdAt,
      ageMinutes: Math.round((Date.now() - Date.parse(p.createdAt)) / 60000), velocity: Number(p.velocity.toFixed(2)),
      likes: p.metrics.likes, reposts: p.metrics.reposts, replies: p.metrics.replies, quotes: p.metrics.quotes,
      views: p.metrics.views, text: p.text, firstSeen: p.firstSeen
    }));
  }

  function exportJson() {
    download(JSON.stringify({ exportedAt: nowIso(), accounts: handles(), listUrl: CONFIG.listUrl, maxAgeMinutes: CONFIG.maxAgeMinutes, posts: rowsForExport() }, null, 2), 'json', 'application/json');
  }

  function exportCsv() {
    download(toCsv(rowsForExport(), ['id', 'url', 'handle', 'followers', 'createdAt', 'ageMinutes', 'velocity', 'likes', 'reposts', 'replies', 'quotes', 'views', 'text', 'firstSeen']), 'csv', 'text/csv');
  }

  // ==========================================
  // PANEL
  // ==========================================

  const ui = {};

  function setStatus(text) { if (ui.status) ui.status.textContent = text; }

  function readForm() {
    if (!ui.accounts) return;
    CONFIG.accounts = ui.accounts.value.split(/[\s,]+/).map((s) => s.trim().replace(/^@/, '')).filter(Boolean);
    CONFIG.listUrl = ui.list.value.trim();
    CONFIG.maxAgeMinutes = Math.max(1, Number(ui.age.value) || 30);
    CONFIG.cycleSeconds = Math.max(30, Number(ui.cycle.value) || 90);
    CONFIG.includeReplies = ui.replies.checked;
    CONFIG.sound = ui.sound.checked;
    CONFIG.desktopNotify = ui.notify.checked;
    lsSet('targets', { accounts: CONFIG.accounts, listUrl: CONFIG.listUrl });
  }

  function buildPanel() {
    const p = makePanel('📡 Early Reply Radar', `
      .card { border: 1px solid #2f3336; border-radius: 10px; padding: 8px; margin: 6px 0; }
      .card.new { border-color: #ffd400; }
      .meta { color: #8b98a5; font-size: 11.5px; }
      .txt { white-space: pre-wrap; word-break: break-word; margin: 4px 0; }
    `, () => destroy());
    ui.cleanup = p.cleanup;
    ui.accounts = h('textarea', { placeholder: 'handles, one per line or comma separated', value: CONFIG.accounts.join('\n') });
    ui.list = h('input', { type: 'text', placeholder: 'list URL (optional)', value: CONFIG.listUrl });
    ui.age = h('input', { type: 'number', min: '1', value: String(CONFIG.maxAgeMinutes) });
    ui.cycle = h('input', { type: 'number', min: '30', value: String(CONFIG.cycleSeconds) });
    ui.replies = h('input', { type: 'checkbox', checked: CONFIG.includeReplies });
    ui.sound = h('input', { type: 'checkbox', checked: CONFIG.sound });
    ui.notify = h('input', { type: 'checkbox', checked: CONFIG.desktopNotify });
    ui.btnStart = h('button', { text: 'Start', onclick: () => start() });
    ui.btnStop = h('button', { class: 's', text: 'Stop', onclick: () => stop() });
    ui.status = h('div', { class: 'st', text: 'Add accounts, then Start.' });
    ui.cards = h('div', {});
    p.body.append(
      ui.accounts,
      h('div', { class: 'row' }, ui.list),
      h('div', { class: 'row' }, h('label', {}, 'newer than (min)', ui.age), h('label', {}, 'pass every (s)', ui.cycle)),
      h('div', { class: 'row' }, h('label', {}, ui.replies, 'replies'), h('label', {}, ui.sound, 'sound'), h('label', {}, ui.notify, 'desktop alert')),
      h('div', { class: 'row' }, ui.btnStart, ui.btnStop,
        h('button', { class: 's', text: 'JSON', onclick: () => exportJson() }),
        h('button', { class: 's', text: 'CSV', onclick: () => exportCsv() })),
      ui.status,
      ui.cards
    );
    p.panel.addEventListener('mouseenter', () => { state.unread = 0; document.title = baseTitle; });
  }

  function fmt(n) { return Number(n || 0).toLocaleString(); }

  function render() {
    if (!ui.cards) return;
    ui.btnStart.disabled = state.running;
    ui.btnStop.disabled = !state.running;
    ui.cards.textContent = '';
    const posts = freshPosts().slice(0, CONFIG.maxCards);
    if (!posts.length) ui.cards.append(h('div', { class: 'st', text: state.running ? 'No fresh posts yet.' : '' }));
    for (const p of posts) {
      const age = Math.round((Date.now() - Date.parse(p.createdAt)) / 60000);
      const m = p.metrics;
      ui.cards.append(h('div', { class: 'card' + (p.isNew ? ' new' : '') },
        h('div', { class: 'meta' }, h('span', { class: 'hi', text: `${p.velocity.toFixed(1)}/min` }), ` · ${age}m ago · @${p.author.handle} · ${fmt(p.author.followers)} followers`),
        h('div', { class: 'txt', text: p.text.length > 280 ? p.text.slice(0, 280) + '...' : p.text }),
        h('div', { class: 'meta' }, `♥ ${fmt(m.likes)}  ↻ ${fmt(m.reposts)}  💬 ${fmt(m.replies)}  👁 ${fmt(m.views)}  `,
          h('a', { href: p.url, target: '_blank', rel: 'noopener', text: 'Open' }))));
    }
  }

  function destroy() {
    state.running = false;
    state.destroyed = true;
    clearInterval(ui.timer);
    tap.listeners.clear();
    removeTap();
    removeTopPassiveTap();
    if (engine.frame) engine.frame.remove();
    document.title = baseTitle;
    if (ui.cleanup) ui.cleanup();
  }

  // ==========================================
  // START
  // ==========================================

  buildPanel();
  render();
  ui.timer = setInterval(() => { if (!state.destroyed) render(); }, 20000);

  window.XActions = window.XActions || {};
  window.XActions[ID] = {
    start,
    stop,
    config: CONFIG,
    data: () => rowsForExport(),
    export: exportJson,
    exportCsv,
    destroy
  };
  console.log('📡 Early Reply Radar ready. Add accounts in the panel and press Start. Console: XActions.earlyReplyRadar');
})();
