// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🖼️ Tweet Wall
 * ============================================================
 *
 * @name        tweetWall.js
 * @description Full-screen event wall for a hashtag or search: large cards with avatar, name,
 *              text and media, refreshed from the live search, with moderation and an approval queue.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com/home in a tab you can put on a screen or projector
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Set CONFIG.query below (a hashtag like '#MyConf2026' or any search)
 * 4. Paste this entire script and press Enter
 * 5. The wall covers the page. It opens the live search inside X every
 *    refreshSeconds and slides new posts in at the top.
 *
 * Keyboard (while the wall is open):
 *   F      toggle fullscreen
 *   Space  pause / resume
 *   Esc    leave fullscreen, press again to close the wall
 * While the wall is open it swallows every other key, so X's own shortcuts
 * (like, repost, new post) can never fire on the page underneath.
 *
 * Moderation (Settings button, or CONFIG):
 *   - block words: hide posts whose text, name or handle contains them
 *   - hide replies / hide reposts
 *   - minimum follower count for the author
 *   - approved-only: new posts wait in a side queue; nothing reaches the wall
 *     until the operator presses Approve
 *
 * This script only reads. It never likes, reposts, replies or follows.
 *
 * Console API: window.XActions.tweetWall
 *   .start() .stop() .pause() .resume() .refresh()
 *   .approveAll() .data() .export('json')
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * query           hashtag or X search query shown on the wall
 * refreshSeconds  seconds between visits to the live search (min 15)
 * maxCards        cards kept on the wall; the oldest drop off
 * columns         card columns
 * blockWords      words or phrases that hide a post (case-insensitive)
 * hideReplies     hide posts that are replies
 * hideReposts     hide reposts
 * minFollowers    hide authors with fewer followers than this
 * approvedOnly    hold new posts in a queue until approved
 * showMedia       show photos and video thumbnails
 * title           heading on the wall (empty = the query)
 * theme           'dark' or 'light'
 * revealEveryMs   gap between new cards sliding in
 * bouncePath      quiet in-app page visited between refreshes so X loads the search again
 */
(() => {
  'use strict';

  const CONFIG = {
    query: '#YourEvent',      // hashtag or search query
    refreshSeconds: 30,       // seconds between refreshes (min 15)
    maxCards: 60,             // cards kept on the wall
    columns: 3,               // card columns
    blockWords: [],           // hide posts containing any of these
    hideReplies: true,        // hide replies
    hideReposts: true,        // hide reposts
    minFollowers: 0,          // minimum author followers
    approvedOnly: false,      // operator approves each post from a side queue
    showMedia: true,          // show photos and video thumbnails
    title: '',                // wall heading (empty = query)
    theme: 'dark',            // 'dark' | 'light'
    revealEveryMs: 1500,      // gap between new cards appearing
    bouncePath: '/settings',  // neutral page visited between refreshes
  };

  const ID = 'tweetWall';
  const LS_KEY = 'xactions.tweetWall.state';

  window.XActions = window.XActions || {};
  if (window.XActions[ID] && typeof window.XActions[ID].destroy === 'function') {
    try { window.XActions[ID].destroy(); } catch (e) { /* old instance already gone */ }
  }

  // ---------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const today = () => new Date().toISOString().slice(0, 10);

  function decodeEntities(s) {
    return String(s || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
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

  function safeImage(url) {
    try {
      const u = new URL(url);
      return u.protocol === 'https:' && /(^|\.)twimg\.com$/.test(u.hostname) ? u.href : '';
    } catch (e) {
      return '';
    }
  }

  function loadState() {
    try { return JSON.parse(localStorage.getItem(LS_KEY) || '{}') || {}; } catch (e) { return {}; }
  }

  function saveState() {
    const out = {
      settings: settings,
      approved: Array.from(approved).slice(-2000),
      rejected: Array.from(rejected).slice(-2000),
    };
    try { localStorage.setItem(LS_KEY, JSON.stringify(out)); } catch (e) { console.warn('⚠️ tweetWall: could not save state (storage full?)'); }
  }

  // ---------------------------------------------------------------
  // GraphQL tap: read the JSON X's own page downloads
  // ---------------------------------------------------------------
  const GQL = /\/i\/api\/graphql\/[^/?]+\/([A-Za-z0-9_]+)/;
  const tap = { installed: false, fetch: null, open: null, send: null, listeners: new Set() };

  function emitGraphql(payload, url, status) {
    const m = String(url).match(GQL);
    const op = m ? m[1] : '';
    for (const fn of tap.listeners) {
      try { fn(payload, { url: String(url), op, status }); } catch (e) { console.warn('⚠️ tweetWall listener error', e); }
    }
  }

  function installTap() {
    if (tap.installed) return;
    tap.installed = true;
    tap.fetch = window.fetch;
    tap.open = XMLHttpRequest.prototype.open;
    tap.send = XMLHttpRequest.prototype.send;
    const origFetch = tap.fetch;
    window.fetch = function xactionsFetch(...args) {
      const promise = origFetch.apply(this, args);
      promise.then((res) => {
        try {
          const a0 = args[0];
          const url = typeof a0 === 'string' ? a0 : (a0 && a0.url) || String(a0 || '');
          if (!GQL.test(url)) return;
          const status = res.status;
          res.clone().json()
            .then((json) => emitGraphql(json, url, status))
            .catch(() => emitGraphql(null, url, status));
        } catch (e) { /* never disturb X's own request */ }
      }).catch(() => { /* network errors are X's to handle */ });
      return promise;
    };
    const origOpen = tap.open;
    const origSend = tap.send;
    XMLHttpRequest.prototype.open = function xactionsOpen(method, url, ...rest) {
      this.__xactionsUrl = url;
      return origOpen.call(this, method, url, ...rest);
    };
    XMLHttpRequest.prototype.send = function xactionsSend(...args) {
      const url = this.__xactionsUrl ? String(this.__xactionsUrl) : '';
      if (url && GQL.test(url)) {
        this.addEventListener('load', () => {
          let json;
          try { json = JSON.parse(this.responseText); } catch (e) { json = null; }
          emitGraphql(json, url, this.status);
        });
      }
      return origSend.apply(this, args);
    };
  }

  function removeTap() {
    if (!tap.installed) return;
    window.fetch = tap.fetch;
    XMLHttpRequest.prototype.open = tap.open;
    XMLHttpRequest.prototype.send = tap.send;
    tap.installed = false;
  }

  function spaNavigate(path) {
    history.pushState({}, '', path);
    window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
  }

  // ---------------------------------------------------------------
  // Parsers
  // ---------------------------------------------------------------
  function collectTweetNodes(node, out) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const item of node) collectTweetNodes(item, out); return; }
    if (typeof node.entryId === 'string' && node.entryId.includes('promoted')) return;
    const c = node.__typename === 'TweetWithVisibilityResults' ? node.tweet : node;
    if (c && c.rest_id && c.legacy && typeof c.legacy.full_text === 'string') { out.push(c); return; }
    for (const key of Object.keys(node)) collectTweetNodes(node[key], out);
  }

  function num(...values) {
    for (const v of values) if (typeof v === 'number' && Number.isFinite(v)) return v;
    return null;
  }

  function userFromResult(r) {
    const u = (r && (r.result || r)) || null;
    if (!u || !u.rest_id) return { id: '', handle: '', name: '', verified: false, followers: null, avatar: '' };
    const legacy = u.legacy || {};
    const core = u.core || {};
    const counts = u.relationship_counts || {};
    return {
      id: u.rest_id,
      handle: core.screen_name || legacy.screen_name || '',
      name: core.name || legacy.name || '',
      verified: !!(u.is_blue_verified || (u.verification && u.verification.verified) || legacy.verified),
      followers: num(legacy.followers_count, counts.followers),
      avatar: (u.avatar && u.avatar.image_url) || legacy.profile_image_url_https || '',
    };
  }

  /** Full text with t.co links swapped for their real address and media links removed. */
  function cleanText(raw) {
    const legacy = raw.legacy || {};
    const note = raw.note_tweet && raw.note_tweet.note_tweet_results && raw.note_tweet.note_tweet_results.result;
    let text = (note && note.text) || legacy.full_text || '';
    const urls = [].concat(
      (legacy.entities && legacy.entities.urls) || [],
      (note && note.entity_set && note.entity_set.urls) || []
    );
    for (const u of urls) if (u.url) text = text.split(u.url).join(u.display_url || u.expanded_url || u.url);
    const media = (legacy.extended_entities && legacy.extended_entities.media) || (legacy.entities && legacy.entities.media) || [];
    for (const m of media) if (m.url) text = text.split(m.url).join('');
    return decodeEntities(text).trim();
  }

  function parseTweet(raw) {
    const legacy = raw.legacy || {};
    const author = userFromResult(raw.core && raw.core.user_results);
    const media = ((legacy.extended_entities && legacy.extended_entities.media) || []).map((m) => ({
      type: m.type,
      url: m.media_url_https || '',
    }));
    return {
      id: raw.rest_id,
      url: `https://x.com/${author.handle || 'i'}/status/${raw.rest_id}`,
      author,
      text: cleanText(raw),
      createdAt: legacy.created_at ? new Date(legacy.created_at).toISOString() : null,
      isReply: !!legacy.in_reply_to_status_id_str,
      isRepost: !!legacy.retweeted_status_result,
      media,
      likes: legacy.favorite_count || 0,
      reposts: legacy.retweet_count || 0,
    };
  }

  // ---------------------------------------------------------------
  // Moderation
  // ---------------------------------------------------------------
  function wordMatcher(word) {
    const w = String(word || '').trim().toLowerCase();
    if (!w) return null;
    if (/^[\p{L}\p{N}_]+$/u.test(w)) {
      const escaped = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`(^|[^\\p{L}\\p{N}_])${escaped}($|[^\\p{L}\\p{N}_])`, 'u');
      return (s) => re.test(s);
    }
    return (s) => s.includes(w);
  }

  /** @returns {{ok: boolean, reason: string}} */
  function moderate(t, s) {
    if (s.hideReposts && t.isRepost) return { ok: false, reason: 'repost' };
    if (s.hideReplies && t.isReply) return { ok: false, reason: 'reply' };
    if (s.minFollowers > 0 && (t.author.followers || 0) < s.minFollowers) return { ok: false, reason: 'followers' };
    const hay = `${t.text}\n${t.author.name}\n@${t.author.handle}`.toLowerCase();
    for (const word of s.blockWords || []) {
      const match = wordMatcher(word);
      if (match && match(hay)) return { ok: false, reason: 'word' };
    }
    return { ok: true, reason: '' };
  }

  // ---------------------------------------------------------------
  // State
  // ---------------------------------------------------------------
  const saved = loadState();
  const settings = Object.assign({
    query: CONFIG.query,
    refreshSeconds: CONFIG.refreshSeconds,
    blockWords: CONFIG.blockWords.slice(),
    hideReplies: CONFIG.hideReplies,
    hideReposts: CONFIG.hideReposts,
    minFollowers: CONFIG.minFollowers,
    approvedOnly: CONFIG.approvedOnly,
  }, saved.settings && saved.settings.query === CONFIG.query ? saved.settings : {});
  const approved = new Set(saved.approved || []);
  const rejected = new Set(saved.rejected || []);

  const all = new Map();       // id -> tweet (everything seen)
  const onWall = [];           // tweets on the wall, newest first
  const revealQueue = [];      // passed moderation, waiting to slide in
  const approvalQueue = [];    // waiting for the operator
  const hiddenCount = { repost: 0, reply: 0, followers: 0, word: 0 };
  const run = {
    open: false, paused: false, timer: null, revealTimer: null, firstLoad: true,
    backoffMs: 0, nextAt: 0, lastResponseAt: 0, responses: 0, startPath: location.pathname + location.search,
  };

  function searchPath() {
    return `/search?q=${encodeURIComponent(settings.query)}&src=typed_query&f=live`;
  }

  function onPayload(payload, meta) {
    if (meta.op !== 'SearchTimeline') return;
    run.lastResponseAt = Date.now();
    run.responses++;
    if (meta.status === 429 || hasRateLimitError(payload)) {
      run.backoffMs = Math.min(Math.max(run.backoffMs * 2, 60000), 15 * 60000);
      setStatus(`X is rate limiting. Next try in ${Math.round(run.backoffMs / 1000)}s.`);
      return;
    }
    run.backoffMs = 0;
    const nodes = [];
    collectTweetNodes(payload, nodes);
    const fresh = [];
    for (const node of nodes) {
      let t;
      try { t = parseTweet(node); } catch (e) { continue; }
      if (!t.id || all.has(t.id)) continue;
      all.set(t.id, t);
      fresh.push(t);
    }
    fresh.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    for (const t of fresh) admit(t);
    if (run.firstLoad && fresh.length) {
      // First load: put the newest posts straight on the wall, no slow reveal
      run.firstLoad = false;
      const batch = revealQueue.splice(0, revealQueue.length).slice(-CONFIG.maxCards);
      for (const t of batch) placeCard(t, false);
    }
    renderQueue();
    updateHeader();
  }

  function hasRateLimitError(payload) {
    const errs = payload && Array.isArray(payload.errors) ? payload.errors : [];
    return errs.some((e) => e && (e.code === 88 || /rate limit/i.test(e.message || '')));
  }

  function admit(t) {
    if (rejected.has(t.id)) return;
    const verdict = moderate(t, settings);
    if (!verdict.ok) { hiddenCount[verdict.reason] = (hiddenCount[verdict.reason] || 0) + 1; return; }
    if (settings.approvedOnly && !approved.has(t.id)) { approvalQueue.push(t); return; }
    revealQueue.push(t);
  }

  // ---------------------------------------------------------------
  // UI (Shadow DOM overlay)
  // ---------------------------------------------------------------
  let host = null;
  let root = null;
  const ui = {};

  function el(tag, props, children) {
    const node = document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (k === 'text') node.textContent = v;
        else if (k === 'class') node.className = v;
        else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
        else node.setAttribute(k, v);
      }
    }
    for (const c of children || []) if (c) node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    return node;
  }

  const CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .wrap { position: fixed; inset: 0; display: flex; flex-direction: column; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
    .dark { background: #0b0f14; color: #e7e9ea; --card: #16202a; --muted: #8b98a5; --line: #2f3336; --accent: #1d9bf0; }
    .light { background: #eef1f4; color: #0f1419; --card: #ffffff; --muted: #536471; --line: #cfd9de; --accent: #1d9bf0; }
    header { display: flex; align-items: center; gap: 12px; padding: 14px 24px; border-bottom: 1px solid var(--line); }
    h1 { font-size: 30px; margin: 0; font-weight: 800; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .status { color: var(--muted); font-size: 14px; white-space: nowrap; }
    button { font: inherit; font-size: 14px; padding: 7px 14px; border-radius: 999px; border: 1px solid var(--line); background: transparent; color: inherit; cursor: pointer; }
    button:hover { border-color: var(--accent); }
    button.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
    .body { flex: 1; display: flex; min-height: 0; }
    .grid { flex: 1; overflow-y: auto; padding: 20px 24px; column-gap: 20px; }
    .card { break-inside: avoid; background: var(--card); border-radius: 18px; padding: 20px; margin: 0 0 20px; border: 1px solid var(--line); }
    .card.enter { animation: enter 900ms ease-out; }
    @keyframes enter { from { opacity: 0; transform: translateY(-18px) scale(0.98); } to { opacity: 1; transform: none; } }
    .who { display: flex; align-items: center; gap: 12px; margin-bottom: 12px; }
    .avatar { width: 56px; height: 56px; border-radius: 50%; background: var(--line); flex: none; object-fit: cover; }
    .name { font-weight: 700; font-size: 20px; }
    .handle { color: var(--muted); font-size: 16px; }
    .time { margin-left: auto; color: var(--muted); font-size: 15px; align-self: flex-start; }
    .text { font-size: 24px; line-height: 1.35; white-space: pre-wrap; word-wrap: break-word; }
    .tag { color: var(--accent); }
    .media { display: grid; grid-template-columns: repeat(2, 1fr); gap: 6px; margin-top: 12px; }
    .media.one { grid-template-columns: 1fr; }
    .media img { width: 100%; max-height: 420px; object-fit: cover; border-radius: 12px; display: block; }
    .badge { position: relative; }
    .vid { font-size: 13px; color: var(--muted); }
    aside { width: 360px; border-left: 1px solid var(--line); overflow-y: auto; padding: 14px; display: none; }
    aside.show { display: block; }
    aside h2 { font-size: 16px; margin: 0 0 10px; }
    .q { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 10px; margin-bottom: 10px; font-size: 14px; }
    .q .qtext { white-space: pre-wrap; margin: 6px 0; }
    .q .row { display: flex; gap: 6px; }
    .settings { position: absolute; top: 70px; right: 24px; width: 380px; background: var(--card); border: 1px solid var(--line); border-radius: 14px; padding: 16px; display: none; font-size: 14px; z-index: 2; }
    .settings.show { display: block; }
    .settings label { display: block; margin: 8px 0; }
    .settings input[type=text], .settings input[type=number], .settings textarea { width: 100%; font: inherit; padding: 6px; border-radius: 8px; border: 1px solid var(--line); background: transparent; color: inherit; }
    .empty { color: var(--muted); font-size: 22px; padding: 40px; text-align: center; }
    .help { color: var(--muted); font-size: 12px; }
  `;

  function buildUi() {
    host = document.createElement('div');
    host.id = 'xactions-tweet-wall';
    host.style.cssText = 'position:fixed;inset:0;z-index:2147483000;';
    root = host.attachShadow({ mode: 'open' });
    root.appendChild(el('style', { text: CSS }));

    ui.title = el('h1', { text: CONFIG.title || settings.query });
    ui.status = el('span', { class: 'status', text: 'Starting...' });
    ui.pauseBtn = el('button', { text: 'Pause', title: 'Space', onclick: () => (run.paused ? resume() : pause()) });
    ui.queueBtn = el('button', { text: 'Queue (0)', onclick: () => ui.aside.classList.toggle('show') });
    ui.settingsBtn = el('button', { text: 'Settings', onclick: () => ui.settings.classList.toggle('show') });
    const fsBtn = el('button', { text: 'Fullscreen', title: 'F', onclick: toggleFullscreen });
    const exportBtn = el('button', { text: 'Export', onclick: () => exportData('json') });
    const exitBtn = el('button', { text: 'Exit', title: 'Esc', onclick: stop });

    ui.grid = el('div', { class: 'grid' });
    ui.grid.style.columnCount = String(Math.max(1, CONFIG.columns));
    ui.empty = el('div', { class: 'empty', text: 'Waiting for posts...' });
    ui.grid.appendChild(ui.empty);

    ui.queueList = el('div');
    ui.aside = el('aside', null, [
      el('h2', { text: 'Approval queue' }),
      el('div', { class: 'row' }, [el('button', { class: 'primary', text: 'Approve all', onclick: approveAll })]),
      el('p', { class: 'help', text: 'Posts here are not on the wall until approved.' }),
      ui.queueList,
    ]);
    if (settings.approvedOnly) ui.aside.classList.add('show');

    ui.settings = buildSettings();
    const header = el('header', null, [ui.title, ui.status, ui.pauseBtn, ui.queueBtn, ui.settingsBtn, exportBtn, fsBtn, exitBtn]);
    ui.wrap = el('div', { class: `wrap ${CONFIG.theme === 'light' ? 'light' : 'dark'}` }, [
      header,
      el('div', { class: 'body' }, [ui.grid, ui.aside]),
      ui.settings,
    ]);
    root.appendChild(ui.wrap);
    document.documentElement.appendChild(host);
  }

  function buildSettings() {
    const q = el('input', { type: 'text' });
    q.value = settings.query;
    const words = el('textarea', { rows: '3', placeholder: 'one word or phrase per line' });
    words.value = settings.blockWords.join('\n');
    const replies = el('input', { type: 'checkbox' });
    replies.checked = settings.hideReplies;
    const reposts = el('input', { type: 'checkbox' });
    reposts.checked = settings.hideReposts;
    const minF = el('input', { type: 'number', min: '0' });
    minF.value = String(settings.minFollowers);
    const approvedOnly = el('input', { type: 'checkbox' });
    approvedOnly.checked = settings.approvedOnly;
    const refresh = el('input', { type: 'number', min: '15' });
    refresh.value = String(settings.refreshSeconds);
    const apply = () => {
      const queryChanged = q.value.trim() && q.value.trim() !== settings.query;
      settings.query = q.value.trim() || settings.query;
      settings.blockWords = words.value.split('\n').map((s) => s.trim()).filter(Boolean);
      settings.hideReplies = replies.checked;
      settings.hideReposts = reposts.checked;
      settings.minFollowers = Math.max(0, parseInt(minF.value, 10) || 0);
      settings.approvedOnly = approvedOnly.checked;
      settings.refreshSeconds = Math.max(15, parseInt(refresh.value, 10) || 30);
      saveState();
      ui.settings.classList.remove('show');
      if (settings.approvedOnly) ui.aside.classList.add('show');
      if (queryChanged) {
        ui.title.textContent = CONFIG.title || settings.query;
        resetWall();
        refreshNow();
      } else {
        reapplyModeration();
      }
    };
    return el('div', { class: 'settings' }, [
      el('label', null, ['Search query', q]),
      el('label', null, ['Block words', words]),
      el('label', null, [replies, ' Hide replies']),
      el('label', null, [reposts, ' Hide reposts']),
      el('label', null, ['Minimum followers', minF]),
      el('label', null, [approvedOnly, ' Approved-only mode']),
      el('label', null, ['Refresh every (seconds)', refresh]),
      el('div', { class: 'row' }, [el('button', { class: 'primary', text: 'Apply', onclick: apply })]),
    ]);
  }

  function richText(text) {
    const frag = document.createDocumentFragment();
    const parts = String(text).split(/([#@][\p{L}\p{N}_]+)/u);
    for (const p of parts) {
      if (!p) continue;
      if (/^[#@][\p{L}\p{N}_]+$/u.test(p)) frag.appendChild(el('span', { class: 'tag', text: p }));
      else frag.appendChild(document.createTextNode(p));
    }
    return frag;
  }

  function fmtTime(iso) {
    if (!iso) return '';
    try { return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); } catch (e) { return ''; }
  }

  function buildCard(t, animate) {
    const avatarUrl = safeImage(String(t.author.avatar || '').replace('_normal.', '_400x400.'));
    const avatar = el('img', { class: 'avatar', alt: '' });
    if (avatarUrl) avatar.src = avatarUrl;
    const card = el('div', { class: animate ? 'card enter' : 'card' }, [
      el('div', { class: 'who' }, [
        avatar,
        el('div', null, [
          el('div', { class: 'name', text: (t.author.name || t.author.handle) + (t.author.verified ? ' ✓' : '') }),
          el('div', { class: 'handle', text: '@' + t.author.handle }),
        ]),
        el('div', { class: 'time', text: fmtTime(t.createdAt) }),
      ]),
    ]);
    const text = el('div', { class: 'text' });
    text.appendChild(richText(t.text));
    card.appendChild(text);
    if (CONFIG.showMedia && t.media.length) {
      const box = el('div', { class: t.media.length === 1 ? 'media one' : 'media' });
      for (const m of t.media.slice(0, 4)) {
        const src = safeImage(m.url);
        if (!src) continue;
        const img = el('img', { alt: '', loading: 'lazy' });
        img.src = src + (src.includes('?') ? '' : '?name=medium');
        box.appendChild(img);
      }
      card.appendChild(box);
      if (t.media.some((m) => m.type === 'video' || m.type === 'animated_gif')) {
        card.appendChild(el('div', { class: 'vid', text: '▶ video' }));
      }
    }
    card.dataset.id = t.id;
    return card;
  }

  function placeCard(t, animate) {
    if (!ui.grid) return;
    if (ui.empty && ui.empty.parentNode) ui.empty.remove();
    onWall.unshift(t);
    ui.grid.insertBefore(buildCard(t, animate), ui.grid.firstChild);
    while (onWall.length > CONFIG.maxCards) {
      const gone = onWall.pop();
      const node = ui.grid.querySelector(`[data-id="${gone.id}"]`);
      if (node) node.remove();
    }
    updateHeader();
  }

  function renderQueue() {
    if (!ui.queueList) return;
    ui.queueList.textContent = '';
    for (const t of approvalQueue.slice(-100).reverse()) {
      const row = el('div', { class: 'q' }, [
        el('div', { text: `${t.author.name || t.author.handle} @${t.author.handle}` }),
        el('div', { class: 'qtext', text: t.text.slice(0, 280) }),
        el('div', { class: 'row' }, [
          el('button', { class: 'primary', text: 'Approve', onclick: () => approveOne(t.id) }),
          el('button', { text: 'Reject', onclick: () => rejectOne(t.id) }),
        ]),
      ]);
      ui.queueList.appendChild(row);
    }
    if (ui.queueBtn) ui.queueBtn.textContent = `Queue (${approvalQueue.length})`;
  }

  function approveOne(id) {
    const i = approvalQueue.findIndex((t) => t.id === id);
    if (i === -1) return;
    const [t] = approvalQueue.splice(i, 1);
    approved.add(id);
    revealQueue.push(t);
    saveState();
    renderQueue();
  }

  function rejectOne(id) {
    const i = approvalQueue.findIndex((t) => t.id === id);
    if (i !== -1) approvalQueue.splice(i, 1);
    rejected.add(id);
    saveState();
    renderQueue();
  }

  function approveAll() {
    for (const t of approvalQueue.splice(0, approvalQueue.length)) { approved.add(t.id); revealQueue.push(t); }
    saveState();
    renderQueue();
  }

  function setStatus(text) { if (ui.status) ui.status.textContent = text; }

  function updateHeader() {
    if (!ui.status) return;
    const hidden = Object.values(hiddenCount).reduce((a, b) => a + b, 0);
    const secs = run.nextAt ? Math.max(0, Math.round((run.nextAt - Date.now()) / 1000)) : 0;
    const state = run.paused ? 'Paused' : `Live, next refresh ${secs}s`;
    setStatus(`${state} · ${onWall.length} on wall · ${revealQueue.length} coming · ${hidden} hidden`);
  }

  function resetWall() {
    all.clear();
    onWall.length = 0;
    revealQueue.length = 0;
    approvalQueue.length = 0;
    for (const k of Object.keys(hiddenCount)) hiddenCount[k] = 0;
    run.firstLoad = true;
    if (ui.grid) { ui.grid.textContent = ''; ui.grid.appendChild(ui.empty); }
    renderQueue();
  }

  /** Re-run moderation on everything seen after the rules change. */
  function reapplyModeration() {
    const seen = Array.from(all.values()).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    onWall.length = 0;
    revealQueue.length = 0;
    approvalQueue.length = 0;
    for (const k of Object.keys(hiddenCount)) hiddenCount[k] = 0;
    if (ui.grid) { ui.grid.textContent = ''; ui.grid.appendChild(ui.empty); }
    for (const t of seen) admit(t);
    const batch = revealQueue.splice(0, revealQueue.length).slice(-CONFIG.maxCards);
    for (const t of batch) placeCard(t, false);
    renderQueue();
    updateHeader();
  }

  // ---------------------------------------------------------------
  // Engine
  // ---------------------------------------------------------------
  async function refreshNow() {
    if (!run.open) return;
    clearTimeout(run.timer);
    const target = searchPath();
    const here = location.pathname + location.search;
    if (here === target || location.pathname === '/search') {
      // Leave and come back so X loads the search again
      spaNavigate(CONFIG.bouncePath);
      await sleep(900);
    }
    if (!run.open) return;
    spaNavigate(target);
    scheduleNext();
  }

  function scheduleNext() {
    clearTimeout(run.timer);
    if (!run.open || run.paused) return;
    const wait = Math.max(15, settings.refreshSeconds) * 1000 + run.backoffMs;
    run.nextAt = Date.now() + wait;
    run.timer = setTimeout(refreshNow, wait);
  }

  function revealTick() {
    if (!run.open) return;
    if (!run.paused && revealQueue.length) placeCard(revealQueue.shift(), true);
    else updateHeader();
  }

  function pause() {
    run.paused = true;
    clearTimeout(run.timer);
    run.nextAt = 0;
    if (ui.pauseBtn) ui.pauseBtn.textContent = 'Resume';
    updateHeader();
  }

  function resume() {
    run.paused = false;
    if (ui.pauseBtn) ui.pauseBtn.textContent = 'Pause';
    refreshNow();
  }

  function toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => { /* not in fullscreen */ });
    else if (host) host.requestFullscreen().catch(() => setStatus('Fullscreen was refused by the browser.'));
  }

  function onKey(e) {
    if (!run.open) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return; // leave browser shortcuts (copy, devtools) alone
    const origin = e.composedPath()[0];
    const typing = origin && /^(INPUT|TEXTAREA|SELECT)$/.test(origin.tagName || '') && host && host.shadowRoot && host.shadowRoot.contains(origin);
    if (typing) { e.stopImmediatePropagation(); return; }
    // Swallow every key so X's shortcuts (like, repost, new post) never act on the page below
    e.stopImmediatePropagation();
    e.preventDefault();
    if (e.type !== 'keydown') return;
    if (e.key === 'f' || e.key === 'F') toggleFullscreen();
    else if (e.key === ' ' || e.code === 'Space') (run.paused ? resume : pause)();
    else if (e.key === 'Escape') {
      if (document.fullscreenElement) document.exitFullscreen().catch(() => { /* already out */ });
      else stop();
    }
  }

  let unlisten = null;

  function start() {
    if (run.open) return api;
    run.open = true;
    run.paused = false;
    run.startPath = location.pathname + location.search;
    installTap();
    unlisten = (() => { tap.listeners.add(onPayload); return () => tap.listeners.delete(onPayload); })();
    buildUi();
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onKey, true);
    window.addEventListener('keypress', onKey, true);
    run.revealTimer = setInterval(revealTick, Math.max(300, CONFIG.revealEveryMs));
    console.log(`🖼️ Tweet Wall open for "${settings.query}". F fullscreen, Space pause, Esc exit.`);
    refreshNow();
    return api;
  }

  function stop() {
    if (!run.open) return;
    run.open = false;
    clearTimeout(run.timer);
    clearInterval(run.revealTimer);
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('keyup', onKey, true);
    window.removeEventListener('keypress', onKey, true);
    if (unlisten) unlisten();
    removeTap();
    if (document.fullscreenElement) document.exitFullscreen().catch(() => { /* already out */ });
    if (host) host.remove();
    host = null;
    root = null;
    for (const k of Object.keys(ui)) delete ui[k];
    if (run.startPath && run.startPath !== location.pathname + location.search) spaNavigate(run.startPath);
    console.log('🖼️ Tweet Wall closed. Run window.XActions.tweetWall.start() to open it again.');
  }

  function data() {
    return {
      query: settings.query,
      onWall: onWall.slice(),
      queue: approvalQueue.slice(),
      seen: all.size,
      hidden: Object.assign({}, hiddenCount),
    };
  }

  function exportData(format) {
    if (format && format !== 'json') console.warn('⚠️ tweetWall exports JSON only.');
    download(JSON.stringify({ exportedAt: new Date().toISOString(), ...data() }, null, 2), 'json', 'application/json');
  }

  const api = {
    start, stop, pause, resume,
    refresh: refreshNow,
    approveAll,
    data,
    export: exportData,
    destroy: stop,
    settings,
    _test: { moderate, parseTweet, cleanText, wordMatcher },
  };
  window.XActions[ID] = api;

  start();
})();
