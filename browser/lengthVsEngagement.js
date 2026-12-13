// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 📏 Length vs Engagement
 * ============================================================
 *
 * @name        lengthVsEngagement.js
 * @description See how post length, media type, links, hashtags, hour, weekday and thread vs single
 *              relate to engagement rate on your own posts, with medians per bucket and the best combinations.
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
 * 4. Press "Analyse" in the panel. The page scrolls your posts by itself,
 *    reading exact counts from X's own responses.
 * 5. Read the medians per bucket and the best combinations; export
 *    Markdown, CSV (one row per post) or JSON.
 *
 * ENGAGEMENT RATE
 * (likes + reposts + replies + quotes + bookmarks) / views. Posts without a
 * view count are left out of the rate (their raw engagement still shows).
 * Medians are used, not averages, so one viral post does not skew a bucket.
 * Hours and weekdays are in your browser's time zone.
 *
 * THREADS
 * A post counts as a thread when you replied to it yourself (seen in the
 * capture) or it is marked like one (🧵, "1/", "thread"). Your own
 * continuation replies are not counted as separate posts.
 *
 * The script only reads. It never posts, edits or deletes.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 *
 * maxPosts          stop after this many of your posts
 * daysBack          only posts from the last N days (0 = no limit)
 * includeReplies    also analyse your replies to other people
 * minSamples        a bucket or combination needs at least this many posts
 * maxScrolls        hard cap on scrolls
 * stallLimit        stop after this many scrolls with nothing new
 * scrollDelayMs     wait between scrolls
 * lengthBuckets     upper bounds (characters) of the length buckets
 */
(() => {
  'use strict';

  const ID = 'lengthVsEngagement';
  const LS = 'xactions.lengthVsEngagement.';

  const CONFIG = {
    maxPosts: 400,                          // posts to analyse
    daysBack: 180,                          // 0 = no limit
    includeReplies: false,                  // replies to others
    minSamples: 4,                          // posts needed per bucket
    maxScrolls: 250,                        // hard cap
    stallLimit: 5,                          // scrolls with nothing new
    scrollDelayMs: 1800,                    // ms between scrolls
    lengthBuckets: [50, 100, 180, 280, 600] // character bounds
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

  // ==========================================
  // FEATURES
  // ==========================================

  const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const DIMENSIONS = [
    { key: 'length', label: 'Length (characters)' },
    { key: 'media', label: 'Media' },
    { key: 'link', label: 'Link' },
    { key: 'hashtags', label: 'Hashtags' },
    { key: 'hour', label: 'Hour of day' },
    { key: 'timeBlock', label: 'Time of day' },
    { key: 'weekday', label: 'Weekday' },
    { key: 'format', label: 'Thread vs single' }
  ];
  const COMBO_KEYS = ['length', 'media', 'link', 'hashtags', 'timeBlock', 'weekday', 'format'];

  function lengthBucket(chars) {
    let lo = 0;
    for (const hi of CONFIG.lengthBuckets) {
      if (chars <= hi) return `${lo}-${hi}`;
      lo = hi + 1;
    }
    return `${lo}+`;
  }

  function mediaKind(types) {
    if (!types.length) return 'none';
    if (types.includes('video')) return 'video';
    if (types.includes('animated_gif')) return 'gif';
    return types.length > 1 ? 'photos (2+)' : 'photo';
  }

  function isExternalLink(u) {
    return !/^https?:\/\/(www\.)?(x|twitter)\.com\//i.test(u);
  }

  function timeBlock(hour) {
    if (hour < 6) return 'night (0-5)';
    if (hour < 12) return 'morning (6-11)';
    if (hour < 18) return 'afternoon (12-17)';
    return 'evening (18-23)';
  }

  function looksLikeThread(text) {
    return /🧵|\bthread\b|(^|\s)1\/\d*(\s|$)|\(1\/\d+\)/i.test(text);
  }

  function features(t, threadStarters) {
    const body = t.text.replace(/https?:\/\/\S+/g, '').replace(/^(@\w+\s+)+/, '').trim();
    const chars = Array.from(body).length;
    const d = new Date(t.createdAt);
    const hour = d.getHours();
    const m = t.metrics;
    const eng = m.likes + m.reposts + m.replies + m.quotes + m.bookmarks;
    const tags = t.hashtags.length;
    return {
      id: t.id,
      url: t.url,
      createdAt: t.createdAt,
      text: t.text,
      chars,
      length: lengthBucket(chars),
      media: mediaKind(t.media),
      link: t.urls.some(isExternalLink) ? 'link' : 'no link',
      hashtags: tags === 0 ? '0' : tags === 1 ? '1' : tags === 2 ? '2' : '3+',
      hour: String(hour).padStart(2, '0'),
      timeBlock: timeBlock(hour),
      weekday: WEEKDAYS[d.getDay()],
      format: threadStarters.has(t.id) || looksLikeThread(t.text) ? 'thread' : 'single',
      likes: m.likes,
      reposts: m.reposts,
      replies: m.replies,
      quotes: m.quotes,
      bookmarks: m.bookmarks,
      views: m.views,
      engagement: eng,
      rate: m.views > 0 ? eng / m.views : null
    };
  }

  function median(values) {
    const v = values.filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b);
    if (!v.length) return null;
    const mid = Math.floor(v.length / 2);
    return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
  }

  function analyse(rows) {
    const withRate = rows.filter((r) => r.rate !== null);
    const overall = { posts: rows.length, withViews: withRate.length, medianRate: median(withRate.map((r) => r.rate)), medianEngagement: median(rows.map((r) => r.engagement)) };
    const dims = DIMENSIONS.map((dim) => {
      const groups = new Map();
      for (const r of rows) {
        const g = groups.get(r[dim.key]) || [];
        g.push(r);
        groups.set(r[dim.key], g);
      }
      const buckets = Array.from(groups.entries()).map(([value, list]) => ({
        value,
        n: list.length,
        medianRate: median(list.map((r) => r.rate)),
        medianEngagement: median(list.map((r) => r.engagement)),
        enough: list.length >= CONFIG.minSamples
      })).sort((a, b) => order(dim.key, a.value) - order(dim.key, b.value));
      return { ...dim, buckets };
    });
    const combos = [];
    for (let i = 0; i < COMBO_KEYS.length; i++) {
      for (let j = i + 1; j < COMBO_KEYS.length; j++) {
        const a = COMBO_KEYS[i];
        const b = COMBO_KEYS[j];
        const groups = new Map();
        for (const r of withRate) {
          const k = `${r[a]}\u0000${r[b]}`;
          const g = groups.get(k) || [];
          g.push(r);
          groups.set(k, g);
        }
        for (const [k, list] of groups) {
          if (list.length < CONFIG.minSamples) continue;
          const [va, vb] = k.split('\u0000');
          const med = median(list.map((r) => r.rate));
          combos.push({
            combo: `${labelOf(a)}: ${va} + ${labelOf(b)}: ${vb}`,
            n: list.length,
            medianRate: med,
            lift: overall.medianRate ? med / overall.medianRate : null,
            medianEngagement: median(list.map((r) => r.engagement))
          });
        }
      }
    }
    combos.sort((x, y) => y.medianRate - x.medianRate || y.n - x.n);
    return { overall, dimensions: dims, bestCombos: combos.slice(0, 12) };
  }

  function labelOf(key) {
    const d = DIMENSIONS.find((x) => x.key === key);
    return d ? d.label.replace(/ \(.*\)$/, '') : key;
  }

  function order(key, value) {
    if (key === 'weekday') return WEEKDAYS.indexOf(value);
    if (key === 'hour') return Number(value);
    if (key === 'length') return parseInt(value, 10);
    if (key === 'hashtags') return parseInt(value, 10);
    if (key === 'timeBlock') return ['night (0-5)', 'morning (6-11)', 'afternoon (12-17)', 'evening (18-23)'].indexOf(value);
    if (key === 'media') return ['none', 'photo', 'photos (2+)', 'video', 'gif'].indexOf(value);
    return value === 'single' || value === 'no link' ? 0 : 1;
  }

  // ==========================================
  // COLLECTION
  // ==========================================

  const state = { running: false, stop: false, destroyed: false, handle: '', tweets: new Map(), rows: [], result: null };

  function ingest(op, body) {
    if (!/^UserTweets/.test(op)) return;
    const nodes = [];
    try { collectTweetNodes(body, nodes); } catch { return; }
    for (const n of nodes) {
      let t;
      try { t = parseTweet(n); } catch { continue; }
      if (lower(t.author.handle) !== lower(state.handle) || t.isRetweet || !t.createdAt) continue;
      state.tweets.set(t.id, t);
    }
  }

  function ownPosts() {
    const cutoff = CONFIG.daysBack > 0 ? Date.now() - CONFIG.daysBack * 86400000 : 0;
    return Array.from(state.tweets.values()).filter((t) => Date.parse(t.createdAt) >= cutoff);
  }

  function oldestMs() {
    let min = Infinity;
    for (const t of state.tweets.values()) min = Math.min(min, Date.parse(t.createdAt));
    return min;
  }

  function buildRows() {
    const me = lower(state.handle);
    const all = ownPosts();
    const threadStarters = new Set();
    const continuations = new Set();
    for (const t of all) {
      if (t.inReplyToId && lower(t.inReplyToHandle) === me) {
        threadStarters.add(t.inReplyToId);
        continuations.add(t.id);
      }
    }
    // A continuation that is itself replied to is not a starter
    for (const id of continuations) threadStarters.delete(id);
    const posts = all.filter((t) => {
      if (continuations.has(t.id)) return false;
      if (t.inReplyToId && !CONFIG.includeReplies) return false;
      return true;
    }).slice(0, CONFIG.maxPosts);
    return posts.map((t) => features(t, threadStarters));
  }

  async function run() {
    if (state.running) return;
    const handle = profileHandleFromPath() || viewerHandle();
    if (!handle) { setStatus('Open your profile (x.com/USERNAME) first.'); return; }
    state.handle = handle;
    state.running = true;
    state.stop = false;
    state.tweets.clear();
    render();
    tap.listeners.add(ingest);
    try {
      setStatus(`Loading @${handle}...`);
      const path = CONFIG.includeReplies ? `/${handle}/with_replies` : `/${handle}`;
      await visit(path, ['UserTweets', 'UserTweetsAndReplies'], 20000);
      window.scrollTo(0, 0);
      await sleep(1000);
      const cutoff = CONFIG.daysBack > 0 ? Date.now() - CONFIG.daysBack * 86400000 : 0;
      const why = await scrollCollect(() => state.tweets.size, {
        maxScrolls: CONFIG.maxScrolls,
        stallLimit: CONFIG.stallLimit,
        delayMs: CONFIG.scrollDelayMs,
        done: () => ownPosts().length >= CONFIG.maxPosts * 1.3 || (cutoff > 0 && oldestMs() < cutoff),
        shouldStop: () => state.stop || state.destroyed,
        onTick: (n, msg) => setStatus(msg || `Read ${n} posts...`)
      });
      console.log(`📏 Collection ended (${why}): ${state.tweets.size} posts read.`);
    } finally {
      tap.listeners.delete(ingest);
      state.running = false;
      recompute();
    }
  }

  function recompute() {
    state.rows = buildRows();
    state.result = analyse(state.rows);
    lsSet('lastSummary', { handle: state.handle, at: nowIso(), overall: state.result.overall, bestCombos: state.result.bestCombos });
    const o = state.result.overall;
    setStatus(`${o.posts} posts analysed (${o.withViews} with views). Median engagement rate ${pct(o.medianRate)}.`);
    render();
  }

  // ==========================================
  // EXPORTS
  // ==========================================

  function pct(x) { return x === null || x === undefined ? 'n/a' : (x * 100).toFixed(2) + '%'; }

  function exportJson() {
    download(JSON.stringify({ handle: state.handle, exportedAt: nowIso(), config: CONFIG, summary: state.result, posts: state.rows }, null, 2), 'json', 'application/json');
  }

  function exportCsv() {
    download(toCsv(state.rows.map((r) => ({ ...r, rate: r.rate === null ? '' : r.rate.toFixed(5) })),
      ['id', 'url', 'createdAt', 'chars', 'length', 'media', 'link', 'hashtags', 'hour', 'timeBlock', 'weekday', 'format', 'likes', 'reposts', 'replies', 'quotes', 'bookmarks', 'views', 'engagement', 'rate', 'text']), 'csv', 'text/csv');
  }

  function buildMarkdown() {
    const r = state.result;
    if (!r) return '';
    const lines = [`# Length vs engagement for @${state.handle}`, '', `Generated ${nowIso()}. ${r.overall.posts} posts, ${r.overall.withViews} with view counts.`,
      `Overall median engagement rate: ${pct(r.overall.medianRate)}. Median engagements per post: ${r.overall.medianEngagement ?? 'n/a'}.`, ''];
    for (const d of r.dimensions) {
      lines.push(`## ${d.label}`, '', '| Bucket | Posts | Median rate | Median engagements |', '|---|---|---|---|');
      for (const b of d.buckets) lines.push(`| ${b.value} | ${b.n}${b.enough ? '' : ' (few)'} | ${pct(b.medianRate)} | ${b.medianEngagement ?? 'n/a'} |`);
      lines.push('');
    }
    lines.push('## Best combinations', '', `At least ${CONFIG.minSamples} posts each.`, '', '| Combination | Posts | Median rate | vs overall |', '|---|---|---|---|');
    for (const c of r.bestCombos) lines.push(`| ${c.combo} | ${c.n} | ${pct(c.medianRate)} | ${c.lift ? c.lift.toFixed(2) + 'x' : 'n/a'} |`);
    return lines.join('\n') + '\n';
  }

  function exportMarkdown() { download(buildMarkdown(), 'md', 'text/markdown'); }

  // ==========================================
  // PANEL
  // ==========================================

  const ui = {};

  function setStatus(text) { if (ui.status) ui.status.textContent = text; }

  function buildPanel() {
    const p = makePanel('📏 Length vs Engagement', '', () => destroy());
    ui.cleanup = p.cleanup;
    ui.btnRun = h('button', { text: 'Analyse', onclick: () => run() });
    ui.btnStop = h('button', { class: 's', text: 'Stop', onclick: () => { state.stop = true; } });
    ui.status = h('div', { class: 'st', text: 'Open your profile and press Analyse.' });
    ui.out = h('div', { class: 'tbl' });
    p.body.append(
      h('div', { class: 'row' }, ui.btnRun, ui.btnStop,
        h('button', { class: 's', text: 'Markdown', onclick: () => exportMarkdown() }),
        h('button', { class: 's', text: 'CSV', onclick: () => exportCsv() }),
        h('button', { class: 's', text: 'JSON', onclick: () => exportJson() })),
      ui.status, ui.out);
  }

  function render() {
    if (!ui.out) return;
    ui.btnRun.disabled = state.running;
    ui.btnStop.disabled = !state.running;
    ui.out.textContent = '';
    const r = state.result;
    if (!r) return;
    const maxRate = Math.max(0.0001, ...r.dimensions.flatMap((d) => d.buckets.map((b) => b.medianRate || 0)));
    ui.out.append(h('h4', { text: 'Best combinations' }));
    const ct = h('table', {}, h('tr', {}, h('th', { text: 'Combination' }), h('th', { text: 'Posts' }), h('th', { text: 'Median rate' }), h('th', { text: 'vs all' })));
    for (const c of r.bestCombos) ct.append(h('tr', {}, h('td', { text: c.combo }), h('td', { text: String(c.n) }), h('td', { text: pct(c.medianRate) }), h('td', { text: c.lift ? c.lift.toFixed(2) + 'x' : 'n/a' })));
    if (!r.bestCombos.length) ct.append(h('tr', {}, h('td', { text: `Not enough posts for combinations (need ${CONFIG.minSamples} per pair).` })));
    ui.out.append(ct);
    for (const d of r.dimensions) {
      ui.out.append(h('h4', { text: d.label }));
      const t = h('table', {}, h('tr', {}, h('th', { text: 'Bucket' }), h('th', { text: 'Posts' }), h('th', { text: 'Median rate' }), h('th', { text: '' })));
      for (const b of d.buckets) {
        const w = b.medianRate ? Math.round((b.medianRate / maxRate) * 120) : 0;
        t.append(h('tr', { class: b.enough ? '' : 'st' }, h('td', { text: b.value }), h('td', { text: String(b.n) }),
          h('td', { text: pct(b.medianRate) }), h('td', {}, h('span', { class: 'bar', style: `width:${w}px` }))));
      }
      ui.out.append(t);
    }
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
    start: run,
    stop: () => { state.stop = true; },
    recompute,
    config: CONFIG,
    data: () => ({ handle: state.handle, summary: state.result, posts: state.rows }),
    export: exportJson,
    exportCsv,
    exportMarkdown,
    markdown: buildMarkdown,
    destroy
  };
  console.log('📏 Length vs Engagement ready. Console: XActions.lengthVsEngagement');
})();
