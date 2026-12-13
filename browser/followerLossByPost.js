// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 📉 Follower Loss by Post
 * ============================================================
 *
 * @name        followerLossByPost.js
 * @description Keep follower-count snapshots of your profile together with your recent posts, then
 *              line up each drop or gain against the posts you made just before it.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com/USERNAME (your own profile)
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. A first snapshot is taken right away (or press "Snapshot now"). Each snapshot stores your follower count and your
 *    latest posts in this browser (localStorage).
 * 5. Run it again later, or leave the tab open on your profile: it takes a
 *    snapshot every intervalMinutes by itself (it skips a turn while you
 *    browse elsewhere in this tab).
 * 6. With two or more snapshots the tables fill in: follower change per
 *    interval with the posts made just before, and an estimated change per
 *    post. Export CSV or JSON.
 *
 * HOW TO READ IT
 * X does not say why someone unfollowed. This lines up timing only: a post
 * followed by a drop is a hint, not proof. More snapshots = finer timing.
 * Per-post numbers credit each post with the follower change during the
 * attributionHours after it; posts close together share the same change
 * (see the "other posts" column).
 *
 * The script only reads. It never posts, deletes, follows or unfollows.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 *
 * snapshotOnStart   take a snapshot as soon as the script is pasted on a profile
 * intervalMinutes   take a snapshot this often while the tab is open (0 = only by hand)
 * lookbackHours     posts made up to this long before an interval count as "just before" it
 * attributionHours  follower change in this window after a post is credited to that post
 * maxSnapshots      snapshots kept per account
 * maxPosts          posts kept per account
 * includeReplies    also track your replies, not only posts
 * timeoutMs         how long to wait for X's response on each snapshot
 */
(() => {
  'use strict';

  const ID = 'followerLossByPost';
  const LS = 'xactions.followerLossByPost.';

  const CONFIG = {
    snapshotOnStart: true,  // snapshot right after pasting
    intervalMinutes: 30,    // 0 = manual only
    lookbackHours: 6,       // "just before" window
    attributionHours: 12,   // change credited to a post
    maxSnapshots: 3000,     // per account
    maxPosts: 1500,         // per account
    includeReplies: false,  // track replies too
    timeoutMs: 20000        // wait per snapshot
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

  function viewerHandle() {
    const a = document.querySelector('a[data-testid="AppTabBar_Profile_Link"]');
    const href = a ? a.getAttribute('href') || '' : '';
    return href.replace(/^\//, '').split('/')[0] || '';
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

  function parseApprox(str) {
    const s = String(str || '').trim().toUpperCase().replace(/,/g, '');
    const n = parseFloat(s);
    if (Number.isNaN(n)) return null;
    if (s.includes('K')) return Math.round(n * 1e3);
    if (s.includes('M')) return Math.round(n * 1e6);
    if (s.includes('B')) return Math.round(n * 1e9);
    return Math.round(n);
  }

  // ==========================================
  // STORAGE
  // ==========================================

  const state = { handle: '', busy: false, destroyed: false, lastAttempt: 0, sortPostsAsc: true, db: null };

  function loadDb(handle) {
    const db = lsGet('data.' + lower(handle), null);
    return db && Array.isArray(db.snapshots) ? db : { handle, snapshots: [], posts: {} };
  }

  function saveDb() {
    const db = state.db;
    db.snapshots = db.snapshots.slice(-CONFIG.maxSnapshots);
    const ids = Object.keys(db.posts).sort((a, b) => Date.parse(db.posts[b].createdAt) - Date.parse(db.posts[a].createdAt));
    for (const id of ids.slice(CONFIG.maxPosts)) delete db.posts[id];
    if (!lsSet('data.' + lower(db.handle), db)) {
      // Storage full: keep the newest half of everything and try once more
      db.snapshots = db.snapshots.slice(-Math.floor(db.snapshots.length / 2));
      for (const id of ids.slice(Math.floor(ids.length / 2))) delete db.posts[id];
      lsSet('data.' + lower(db.handle), db);
    }
  }

  // ==========================================
  // SNAPSHOT
  // ==========================================

  async function snapshot(reason = 'manual') {
    if (state.busy || state.destroyed) return null;
    const handle = profileHandleFromPath();
    if (!handle) { setStatus('Open your profile (x.com/USERNAME) to take a snapshot.'); return null; }
    if (state.handle && lower(handle) !== lower(state.handle)) {
      if (reason === 'timer') return null;
      state.db = null;
    }
    state.handle = handle;
    state.db = state.db || loadDb(handle);
    state.busy = true;
    state.lastAttempt = Date.now();
    render();
    let followers = null;
    let following = null;
    let approx = false;
    const posts = [];
    const listener = (op, body) => {
      if (op === 'UserByScreenName') {
        const u = parseUser(body && body.data && body.data.user && body.data.user.result);
        if (u && lower(u.handle) === lower(handle) && u.followers !== null) { followers = u.followers; following = u.following; }
      } else if (/^UserTweets/.test(op)) {
        const nodes = [];
        try { collectTweetNodes(body, nodes); } catch { return; }
        for (const n of nodes) {
          let t;
          try { t = parseTweet(n); } catch { continue; }
          if (lower(t.author.handle) !== lower(handle) || t.isRetweet || !t.createdAt) continue;
          if (t.author.followers !== null && followers === null) { followers = t.author.followers; following = t.author.following; }
          posts.push(t);
        }
      }
    };
    tap.listeners.add(listener);
    try {
      setStatus(`Reading @${handle}...`);
      const path = CONFIG.includeReplies ? `/${handle}/with_replies` : `/${handle}`;
      await visit(path, ['UserTweets', 'UserTweetsAndReplies'], CONFIG.timeoutMs);
      await sleep(1500);
      if (followers === null) {
        const link = document.querySelector(`a[href="/${handle}/verified_followers"], a[href="/${handle}/followers"]`);
        const span = link && link.querySelector('span');
        followers = span ? parseApprox(span.textContent) : null;
        approx = followers !== null;
      }
    } finally {
      tap.listeners.delete(listener);
      state.busy = false;
    }
    if (followers === null) {
      setStatus('Could not read the follower count this time. Try again in a minute.');
      render();
      return null;
    }
    const db = state.db;
    const ts = nowIso();
    const last = db.snapshots[db.snapshots.length - 1];
    const snap = { ts, followers, following, approx, reason };
    if (last && last.followers === followers && Date.now() - Date.parse(last.ts) < 5 * 60000) db.snapshots[db.snapshots.length - 1] = snap;
    else db.snapshots.push(snap);
    for (const t of posts) {
      if (!CONFIG.includeReplies && t.inReplyToId && lower(t.inReplyToHandle) !== lower(handle)) continue;
      const prev = db.posts[t.id];
      db.posts[t.id] = {
        id: t.id, url: t.url, createdAt: t.createdAt, text: t.text.slice(0, 280),
        isReply: !!t.inReplyToId, likes: t.metrics.likes, reposts: t.metrics.reposts, views: t.metrics.views,
        firstSeen: prev ? prev.firstSeen : ts
      };
    }
    saveDb();
    const change = last ? followers - last.followers : 0;
    setStatus(`Snapshot ${db.snapshots.length}: ${followers.toLocaleString()} followers${approx ? ' (rounded, from the page)' : ''}${last ? `, ${change >= 0 ? '+' : ''}${change} since last` : ''}.`);
    console.log(`📉 Snapshot @${handle}: ${followers} followers, ${posts.length} posts read.`);
    render();
    return snap;
  }

  // ==========================================
  // ANALYSIS
  // ==========================================

  function analyse(db) {
    const snaps = db.snapshots.slice().sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));
    const posts = Object.values(db.posts).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
    const H = 3600000;
    const intervals = [];
    for (let i = 1; i < snaps.length; i++) {
      const a = snaps[i - 1];
      const b = snaps[i];
      const ta = Date.parse(a.ts);
      const tb = Date.parse(b.ts);
      const before = posts.filter((p) => {
        const c = Date.parse(p.createdAt);
        return c > ta - CONFIG.lookbackHours * H && c <= tb;
      });
      intervals.push({
        from: a.ts, to: b.ts, hours: (tb - ta) / H, before: a.followers, after: b.followers,
        change: b.followers - a.followers, perHour: (b.followers - a.followers) / Math.max((tb - ta) / H, 0.01),
        approx: !!(a.approx || b.approx),
        posts: before.map((p) => ({ id: p.id, url: p.url, createdAt: p.createdAt, text: p.text }))
      });
    }
    const perPost = [];
    if (snaps.length >= 2) {
      const first = Date.parse(snaps[0].ts);
      const lastTs = Date.parse(snaps[snaps.length - 1].ts);
      for (const p of posts) {
        const c = Date.parse(p.createdAt);
        const end = c + CONFIG.attributionHours * H;
        if (end < first || c > lastTs) continue;
        let change = 0;
        let covered = 0;
        for (const iv of intervals) {
          const ta = Date.parse(iv.from);
          const tb = Date.parse(iv.to);
          const overlap = Math.min(end, tb) - Math.max(c, ta);
          if (overlap <= 0 || tb <= ta) continue;
          change += iv.change * (overlap / (tb - ta));
          covered += overlap;
        }
        if (covered <= 0) continue;
        const others = posts.filter((o) => o.id !== p.id && Math.abs(Date.parse(o.createdAt) - c) < CONFIG.attributionHours * H).length;
        perPost.push({
          id: p.id, url: p.url, createdAt: p.createdAt, text: p.text, likes: p.likes, views: p.views,
          estChange: Math.round(change * 10) / 10,
          coverage: Math.round((covered / (CONFIG.attributionHours * H)) * 100) / 100,
          otherPosts: others
        });
      }
    }
    return { snapshots: snaps, intervals, perPost };
  }

  // ==========================================
  // EXPORTS
  // ==========================================

  function exportJson() {
    if (!state.db) { setStatus('No data yet.'); return; }
    download(JSON.stringify({ handle: state.handle, exportedAt: nowIso(), config: CONFIG, ...analyse(state.db) }, null, 2), 'json', 'application/json');
  }

  function exportCsv() {
    if (!state.db) { setStatus('No data yet.'); return; }
    const a = analyse(state.db);
    const ivRows = a.intervals.map((iv) => ({ ...iv, perHour: iv.perHour.toFixed(2), hours: iv.hours.toFixed(2), postCount: iv.posts.length, postUrls: iv.posts.map((p) => p.url).join(' '), postTexts: iv.posts.map((p) => p.text.replace(/\s+/g, ' ')).join(' | ') }));
    const csv1 = toCsv(ivRows, ['from', 'to', 'hours', 'before', 'after', 'change', 'perHour', 'approx', 'postCount', 'postUrls', 'postTexts']);
    const csv2 = toCsv(a.perPost, ['id', 'url', 'createdAt', 'estChange', 'coverage', 'otherPosts', 'likes', 'views', 'text']);
    download(csv1 + '\r\n\r\n' + csv2, 'csv', 'text/csv');
  }

  function clearData() {
    if (!state.handle) return;
    if (!window.confirm(`Delete all stored snapshots for @${state.handle} in this browser?`)) return;
    state.db = { handle: state.handle, snapshots: [], posts: {} };
    saveDb();
    render();
  }

  // ==========================================
  // PANEL
  // ==========================================

  const ui = {};

  function setStatus(text) { if (ui.status) ui.status.textContent = text; }

  function signed(n) { return (n > 0 ? '+' : '') + n; }

  function buildPanel() {
    const p = makePanel('📉 Follower Loss by Post', `
      .txt { max-width: 220px; white-space: pre-wrap; word-break: break-word; }
    `, () => destroy());
    ui.cleanup = p.cleanup;
    ui.btnSnap = h('button', { text: 'Snapshot now', onclick: () => snapshot('manual') });
    ui.status = h('div', { class: 'st', text: 'Open your profile and take a snapshot.' });
    ui.summary = h('div', { class: 'st' });
    ui.intervals = h('div', { class: 'tbl' });
    ui.posts = h('div', { class: 'tbl' });
    p.body.append(
      h('div', { class: 'row' }, ui.btnSnap,
        h('button', { class: 's', text: 'CSV', onclick: () => exportCsv() }),
        h('button', { class: 's', text: 'JSON', onclick: () => exportJson() }),
        h('button', { class: 's', text: 'Clear data', onclick: () => clearData() })),
      ui.status, ui.summary,
      h('h4', { text: 'Follower change per interval (newest first)' }), ui.intervals,
      h('div', { class: 'row' }, h('h4', { text: 'Estimated change per post' }),
        h('button', { class: 's', text: 'Flip sort', onclick: () => { state.sortPostsAsc = !state.sortPostsAsc; render(); } })),
      ui.posts);
  }

  function render() {
    if (!ui.intervals) return;
    ui.btnSnap.disabled = state.busy;
    ui.intervals.textContent = '';
    ui.posts.textContent = '';
    if (!state.db) return;
    const a = analyse(state.db);
    const s = a.snapshots;
    ui.summary.textContent = s.length
      ? `${s.length} snapshots since ${s[0].ts.slice(0, 16).replace('T', ' ')} UTC. Now ${s[s.length - 1].followers.toLocaleString()} followers (${signed(s[s.length - 1].followers - s[0].followers)} overall). ${Object.keys(state.db.posts).length} posts stored.`
      : 'No snapshots yet.';
    const t1 = h('table', {}, h('tr', {}, h('th', { text: 'Interval end (local)' }), h('th', { text: 'Change' }), h('th', { text: 'Hours' }), h('th', { text: 'Posts just before' })));
    for (const iv of a.intervals.slice().reverse().slice(0, 150)) {
      const postsCell = h('td', { class: 'txt' });
      for (const p of iv.posts.slice(-3)) postsCell.append(h('div', {}, h('a', { href: p.url, target: '_blank', rel: 'noopener', text: new Date(p.createdAt).toLocaleString() }), ' ', p.text.slice(0, 80)));
      if (iv.posts.length > 3) postsCell.append(h('div', { class: 'st', text: `+${iv.posts.length - 3} more` }));
      t1.append(h('tr', {}, h('td', { text: new Date(iv.to).toLocaleString() }),
        h('td', { class: iv.change < 0 ? 'no' : iv.change > 0 ? 'ok' : '', text: signed(iv.change) + (iv.approx ? ' ~' : '') }),
        h('td', { text: iv.hours.toFixed(1) }), postsCell));
    }
    if (!a.intervals.length) t1.append(h('tr', {}, h('td', { text: 'Take at least two snapshots.' })));
    ui.intervals.append(t1);
    const rows = a.perPost.slice().sort((x, y) => state.sortPostsAsc ? x.estChange - y.estChange : y.estChange - x.estChange);
    const t2 = h('table', {}, h('tr', {}, h('th', { text: 'Post' }), h('th', { text: 'Est. change' }), h('th', { text: 'Coverage' }), h('th', { text: 'Other posts' })));
    for (const r of rows.slice(0, 150)) {
      t2.append(h('tr', {}, h('td', { class: 'txt' }, h('a', { href: r.url, target: '_blank', rel: 'noopener', text: new Date(r.createdAt).toLocaleString() }), ' ', r.text.slice(0, 100)),
        h('td', { class: r.estChange < 0 ? 'no' : r.estChange > 0 ? 'ok' : '', text: signed(r.estChange) }),
        h('td', { text: Math.round(r.coverage * 100) + '%' }), h('td', { text: String(r.otherPosts) })));
    }
    if (!rows.length) t2.append(h('tr', {}, h('td', { text: 'No posts inside the snapshot range yet.' })));
    ui.posts.append(t2);
  }

  function destroy() {
    state.destroyed = true;
    clearInterval(ui.timer);
    tap.listeners.clear();
    removeTap();
    if (ui.cleanup) ui.cleanup();
  }

  // ==========================================
  // START
  // ==========================================

  installTap();
  buildPanel();
  const initial = profileHandleFromPath() || viewerHandle();
  if (initial) { state.handle = initial; state.db = loadDb(initial); }
  render();
  state.lastAttempt = Date.now();
  if (CONFIG.snapshotOnStart && profileHandleFromPath()) snapshot('start');

  ui.timer = setInterval(() => {
    if (state.destroyed || state.busy || CONFIG.intervalMinutes <= 0) return;
    if (Date.now() - state.lastAttempt < CONFIG.intervalMinutes * 60000) return;
    const here = profileHandleFromPath();
    if (!here || (state.handle && lower(here) !== lower(state.handle))) {
      setStatus('Timer snapshot skipped: go back to your profile to resume.');
      state.lastAttempt = Date.now();
      return;
    }
    snapshot('timer');
  }, 30000);

  window.XActions = window.XActions || {};
  window.XActions[ID] = {
    start: () => snapshot('manual'),
    snapshot: () => snapshot('manual'),
    stop: () => { CONFIG.intervalMinutes = 0; setStatus('Timer off. Snapshots only by hand now.'); },
    analyse: () => (state.db ? analyse(state.db) : null),
    config: CONFIG,
    data: () => state.db,
    export: exportJson,
    exportCsv,
    destroy
  };
  console.log('📉 Follower Loss by Post ready. Press "Snapshot now". Console: XActions.followerLossByPost');
})();
