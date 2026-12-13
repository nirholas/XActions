// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🏆 Milestone Alerts
 * ============================================================
 *
 * @name        milestoneAlerts.js
 * @description While your profile is open, get a notification and a sound when you reach a follower
 *              milestone or one of your recent posts crosses a view, like or repost milestone.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com/USERNAME (your own profile) in a tab you can leave open
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. Press Start in the panel (this click also allows sound and desktop
 *    notifications). Leave the tab on your profile.
 * 5. Every intervalMinutes the script refreshes your profile with in-app
 *    navigation, reads your follower count and recent posts from X's own
 *    responses, and alerts when a milestone is crossed. History is kept in
 *    this browser; export it as JSON or CSV.
 *
 * NOTES
 * - The first check is the baseline: milestones you have already passed do
 *   not alert (set alertOnFirstRun to change that).
 * - When a post crosses several milestones between two checks, only the
 *   highest one alerts.
 * - If you browse away from your profile in this tab, checks pause until
 *   you come back.
 *
 * The script only reads. It never posts or changes anything.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 *
 * intervalMinutes      time between checks
 * followerMilestones   follower counts that alert
 * followerEvery        also alert every N followers (0 = off)
 * viewMilestones       post view counts that alert
 * likeMilestones       post like counts that alert
 * repostMilestones     post repost counts that alert
 * recentDays           only watch posts from the last N days
 * sound                beep on alerts
 * desktopNotify        desktop notification on alerts
 * alertOnFirstRun      alert for milestones already passed at the first check
 * historyCap           alerts kept in history
 */
(() => {
  'use strict';

  const ID = 'milestoneAlerts';
  const LS = 'xactions.milestoneAlerts.';

  const CONFIG = {
    intervalMinutes: 5,                                                  // between checks
    followerMilestones: [100, 250, 500, 1000, 2500, 5000, 10000, 25000, 50000, 100000, 250000, 500000, 1000000],
    followerEvery: 0,                                                    // every N followers (0 = off)
    viewMilestones: [1000, 5000, 10000, 25000, 50000, 100000, 250000, 500000, 1000000],
    likeMilestones: [10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000],
    repostMilestones: [10, 50, 100, 500, 1000, 5000],
    recentDays: 7,                                                       // posts to watch
    sound: true,                                                         // beep
    desktopNotify: true,                                                 // desktop notification
    alertOnFirstRun: false,                                              // alert for already passed milestones
    historyCap: 1000                                                     // alerts kept
  };

  if (window.XActions && window.XActions[ID] && typeof window.XActions[ID].destroy === 'function') {
    try { window.XActions[ID].destroy(); } catch { /* old instance already gone */ }
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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

  function profileHandleFromPath() {
    const seg = location.pathname.split('/').filter(Boolean)[0] || '';
    const reserved = ['home', 'explore', 'search', 'notifications', 'messages', 'i', 'settings', 'compose', 'jobs', 'communities', 'lists'];
    return /^[A-Za-z0-9_]{1,15}$/.test(seg) && !reserved.includes(seg.toLowerCase()) ? seg : '';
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
  // MILESTONE LOGIC
  // ==========================================

  /** The highest milestone m with prev < m <= now, or null. */
  function highestCrossed(prev, now, milestones, every) {
    let best = null;
    for (const m of milestones) if (prev < m && now >= m && (best === null || m > best)) best = m;
    if (every > 0 && Math.floor(now / every) > Math.floor(prev / every)) {
      const step = Math.floor(now / every) * every;
      if (step > 0 && (best === null || step > best)) best = step;
    }
    return best;
  }

  const state = {
    running: false,
    destroyed: false,
    checking: false,
    handle: '',
    store: null,       // { baselineAt, followers, posts: { id: { views, likes, reposts, createdAt } } }
    history: lsGet('history', []),
    unread: 0,
    nextAt: 0,
    lastCheck: null
  };
  const baseTitle = document.title.replace(/^\(\d+\) /, '');

  function loadStore(handle) {
    const s = lsGet('store.' + lower(handle), null);
    return s && typeof s === 'object' && s.posts ? s : null;
  }

  function saveStore() {
    const s = state.store;
    const cutoff = Date.now() - (CONFIG.recentDays + 2) * 86400000;
    for (const [id, p] of Object.entries(s.posts)) if (Date.parse(p.createdAt) < cutoff) delete s.posts[id];
    lsSet('store.' + lower(state.handle), s);
  }

  function evaluate(followers, posts) {
    const events = [];
    const first = !state.store;
    if (first) state.store = { baselineAt: nowIso(), followers: null, posts: {} };
    const s = state.store;
    const silent = first && !CONFIG.alertOnFirstRun;

    if (followers !== null) {
      const prev = s.followers === null ? (CONFIG.alertOnFirstRun ? 0 : followers) : s.followers;
      const m = highestCrossed(prev, followers, CONFIG.followerMilestones, CONFIG.followerEvery);
      if (m !== null && !silent) {
        events.push({ type: 'followers', severity: 'urgent', milestone: m, value: followers, url: `https://x.com/${state.handle}`, text: '' });
      }
      s.followers = followers;
    }

    const recentCutoff = Date.now() - CONFIG.recentDays * 86400000;
    for (const t of posts) {
      if (Date.parse(t.createdAt) < recentCutoff) continue;
      const known = s.posts[t.id];
      // Older posts that simply were not in an earlier response start silently
      const fresh = !known && !first && Date.parse(t.createdAt) >= Date.parse(s.baselineAt) - CONFIG.intervalMinutes * 60000;
      const prev = known || (fresh || CONFIG.alertOnFirstRun ? { views: 0, likes: 0, reposts: 0 } : null);
      const now = { views: t.metrics.views, likes: t.metrics.likes, reposts: t.metrics.reposts };
      if (prev && !(silent && !known)) {
        for (const [metric, list] of [['views', CONFIG.viewMilestones], ['likes', CONFIG.likeMilestones], ['reposts', CONFIG.repostMilestones]]) {
          const m = highestCrossed(prev[metric] || 0, now[metric], list, 0);
          if (m !== null) events.push({ type: metric, severity: 'notable', milestone: m, value: now[metric], url: t.url, text: t.text.slice(0, 200), postId: t.id });
        }
      }
      // Counts never go backwards in the store (X sometimes returns a stale number)
      s.posts[t.id] = {
        createdAt: t.createdAt,
        views: Math.max(now.views, known ? known.views : 0),
        likes: Math.max(now.likes, known ? known.likes : 0),
        reposts: Math.max(now.reposts, known ? known.reposts : 0)
      };
    }
    saveStore();
    return events;
  }

  // ==========================================
  // CHECK LOOP (tab mode on your profile)
  // ==========================================

  async function check() {
    if (state.checking || state.destroyed) return;
    const here = profileHandleFromPath();
    if (!here || lower(here) !== lower(state.handle)) {
      setStatus(`Paused: go back to x.com/${state.handle} to resume checks.`);
      return;
    }
    state.checking = true;
    let followers = null;
    const posts = new Map();
    const listener = (op, body) => {
      if (op === 'UserByScreenName') {
        const u = parseUser(body && body.data && body.data.user && body.data.user.result);
        if (u && lower(u.handle) === lower(state.handle) && u.followers !== null) followers = u.followers;
      } else if (op === 'UserTweets') {
        const nodes = [];
        try { collectTweetNodes(body, nodes); } catch { return; }
        for (const n of nodes) {
          let t;
          try { t = parseTweet(n); } catch { continue; }
          if (lower(t.author.handle) !== lower(state.handle) || t.isRetweet || !t.createdAt) continue;
          if (followers === null && t.author.followers !== null) followers = t.author.followers;
          posts.set(t.id, t);
        }
      }
    };
    tap.listeners.add(listener);
    try {
      setStatus('Checking...');
      const got = await visit(`/${state.handle}`, 'UserTweets', 20000);
      await sleep(1500);
      if (!got && followers === null) {
        setStatus(`No response from X this time${Date.now() - tap.rateLimitedAt < 60000 ? ' (rate limited)' : ''}. Will retry next check.`);
        return;
      }
      const events = evaluate(followers, Array.from(posts.values()));
      state.lastCheck = { at: nowIso(), followers, posts: posts.size };
      for (const e of events) raise(e);
      setStatus(`Checked ${new Date().toLocaleTimeString()}: ${followers === null ? '?' : followers.toLocaleString()} followers, ${posts.size} posts watched.`);
    } finally {
      tap.listeners.delete(listener);
      state.checking = false;
      state.nextAt = Date.now() + CONFIG.intervalMinutes * 60000;
      render();
    }
  }

  function title(e) {
    const n = Number(e.milestone).toLocaleString();
    if (e.type === 'followers') return `🎉 ${n} followers`;
    return `🚀 Post passed ${n} ${e.type}`;
  }

  function raise(e) {
    const event = {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      ts: nowIso(),
      script: ID,
      type: e.type,
      severity: e.severity,
      account: { handle: state.handle },
      title: title(e),
      text: e.text,
      url: e.url,
      data: { milestone: e.milestone, value: e.value, postId: e.postId || '' }
    };
    state.history.unshift(event);
    state.history = state.history.slice(0, CONFIG.historyCap);
    lsSet('history', state.history);
    state.unread++;
    document.title = `(${state.unread}) ${baseTitle}`;
    if (CONFIG.sound) {
      if (e.type === 'followers') beep(1046, 160, 3);
      else beep(784, 160, 2);
    }
    if (CONFIG.desktopNotify) notify(event.title, event.text || `@${state.handle}`, event.url);
    toast(event.title);
    console.log(`🏆 ${event.title} ${event.url}`);
  }

  async function start() {
    if (state.running) return;
    const handle = profileHandleFromPath();
    if (!handle) { setStatus('Open your profile (x.com/USERNAME) first.'); return; }
    if (state.handle && lower(handle) !== lower(state.handle)) state.store = null;
    state.handle = handle;
    state.store = state.store || loadStore(handle);
    if (CONFIG.desktopNotify && 'Notification' in window && Notification.permission === 'default') {
      try { await Notification.requestPermission(); } catch { /* optional */ }
    }
    if (CONFIG.sound) beep(660, 60);
    state.running = true;
    render();
    await check();
    ui.loop = setInterval(() => {
      if (state.running && Date.now() >= state.nextAt) check();
    }, 15000);
  }

  function stop() {
    state.running = false;
    clearInterval(ui.loop);
    setStatus('Stopped.');
    render();
  }

  // ==========================================
  // EXPORTS AND PANEL
  // ==========================================

  function exportJson() {
    download(JSON.stringify({ handle: state.handle, exportedAt: nowIso(), config: CONFIG, history: state.history }, null, 2), 'json', 'application/json');
  }

  function exportCsv() {
    download(toCsv(state.history.map((e) => ({ ts: e.ts, type: e.type, severity: e.severity, handle: e.account.handle, title: e.title, milestone: e.data.milestone, value: e.data.value, url: e.url, text: e.text })),
      ['ts', 'type', 'severity', 'handle', 'title', 'milestone', 'value', 'url', 'text']), 'csv', 'text/csv');
  }

  function clearHistory() {
    if (!window.confirm('Clear the milestone history in this browser?')) return;
    state.history = [];
    lsSet('history', []);
    render();
  }

  const ui = {};

  function setStatus(text) { if (ui.status) ui.status.textContent = text; }

  function toast(text) {
    if (!ui.toast) return;
    ui.toast.textContent = text;
    ui.toast.style.display = 'block';
    clearTimeout(ui.toastTimer);
    ui.toastTimer = setTimeout(() => { ui.toast.style.display = 'none'; }, 8000);
  }

  function buildPanel() {
    const p = makePanel('🏆 Milestone Alerts', `
      .toast { display: none; background: #ffd400; color: #0f1419; font-weight: 700; padding: 8px; border-radius: 8px; margin: 6px 0; }
      .ev { border-bottom: 1px solid #22272b; padding: 5px 0; }
      .ev .t { font-weight: 600; }
      .txt { white-space: pre-wrap; word-break: break-word; font-size: 12px; color: #c4cfd6; }
    `, () => destroy());
    ui.cleanup = p.cleanup;
    ui.btnStart = h('button', { text: 'Start', onclick: () => start() });
    ui.btnStop = h('button', { class: 's', text: 'Stop', onclick: () => stop() });
    ui.status = h('div', { class: 'st', text: 'Press Start on your profile.' });
    ui.toast = h('div', { class: 'toast' });
    ui.feed = h('div', { class: 'tbl' });
    p.body.append(
      h('div', { class: 'row' }, ui.btnStart, ui.btnStop,
        h('button', { class: 's', text: 'Check now', onclick: () => { if (state.running) check(); } }),
        h('button', { class: 's', text: 'JSON', onclick: () => exportJson() }),
        h('button', { class: 's', text: 'CSV', onclick: () => exportCsv() }),
        h('button', { class: 's', text: 'Clear', onclick: () => clearHistory() })),
      ui.status, ui.toast, h('h4', { text: 'History (newest first)' }), ui.feed);
    p.panel.addEventListener('mouseenter', () => { state.unread = 0; document.title = baseTitle; });
  }

  function render() {
    if (!ui.feed) return;
    ui.btnStart.disabled = state.running;
    ui.btnStop.disabled = !state.running;
    ui.feed.textContent = '';
    if (!state.history.length) ui.feed.append(h('div', { class: 'st', text: 'No milestones yet.' }));
    for (const e of state.history.slice(0, 200)) {
      ui.feed.append(h('div', { class: 'ev' },
        h('div', {}, h('span', { class: 't', text: e.title }), h('span', { class: 'st', text: `  ${new Date(e.ts).toLocaleString()}  ` }),
          h('a', { href: e.url, target: '_blank', rel: 'noopener', text: 'open' })),
        e.text ? h('div', { class: 'txt', text: e.text }) : null));
    }
  }

  function destroy() {
    state.running = false;
    state.destroyed = true;
    clearInterval(ui.loop);
    tap.listeners.clear();
    removeTap();
    document.title = baseTitle;
    if (ui.cleanup) ui.cleanup();
  }

  installTap();
  buildPanel();
  render();

  window.XActions = window.XActions || {};
  window.XActions[ID] = {
    start,
    stop,
    check,
    config: CONFIG,
    data: () => ({ handle: state.handle, store: state.store, history: state.history, lastCheck: state.lastCheck }),
    export: exportJson,
    exportCsv,
    destroy
  };
  console.log('🏆 Milestone Alerts ready. Press Start in the panel. Console: XActions.milestoneAlerts');
})();
