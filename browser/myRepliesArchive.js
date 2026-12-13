// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 💬 My Replies Archive
 * ============================================================
 *
 * @name        myRepliesArchive.js
 * @description Archive every reply an account has made together with the post it answers,
 *              with optional in-page lookup of missing parents and JSON, CSV and Markdown export.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com/USERNAME/with_replies
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. Press "Start". The script reloads the Replies tab inside the page (no full reload),
 *    then scrolls it, reading X's own UserTweetsAndReplies responses. X sends each
 *    reply's parent post in the same response (the conversation module), so most
 *    replies come with their parent attached.
 * 5. Press "Fetch missing parents" to open each reply whose parent was not sent, one
 *    at a time with a pause, read it from X's TweetDetail response, and come back.
 *    Deleted or protected parents are marked unavailable.
 * 6. Export JSON, CSV or Markdown.
 *
 * Console API: window.XActions.myRepliesArchive.start() / .stop() / .fetchParents() / .data() / .export('json'|'csv'|'markdown')
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 *
 * handle             Account whose replies to archive. Empty = the profile in the URL.
 * maxReplies         Stop after this many replies (0 = no limit).
 * scrollDelayMs      Wait between scrolls.
 * stallScrolls       Stop after this many scrolls bring nothing new.
 * maxScrolls         Hard cap on scrolls.
 * fetchParentsAfterRun  Look up missing parents automatically when scrolling ends.
 * parentDelayMs      Pause between parent lookups (random jitter of up to 3 s is added).
 * parentLimit        Most parents to look up in one go.
 * responseTimeoutMs  How long to wait for X to answer one page.
 */
(() => {
  'use strict';

  const ID = 'myRepliesArchive';
  const TAG = '💬 [XActions myRepliesArchive]';

  const CONFIG = {
    handle: '',                  // empty = profile in the URL
    maxReplies: 0,               // 0 = no limit
    scrollDelayMs: 1800,         // ms between scrolls
    stallScrolls: 4,             // empty scrolls before stopping
    maxScrolls: 600,             // hard cap
    fetchParentsAfterRun: false, // look up missing parents when scrolling ends
    parentDelayMs: 4000,         // pause between parent lookups
    parentLimit: 100,            // most parents per lookup run
    responseTimeoutMs: 15000,    // wait for X's answer
  };

  window.XActions = window.XActions || {};
  if (window.XActions[ID] && typeof window.XActions[ID].destroy === 'function') {
    try { window.XActions[ID].destroy(); } catch (e) { console.warn(TAG, 'old instance', e); }
  }

  // ---------------------------------------------------------------
  // Small helpers
  // ---------------------------------------------------------------
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const jitter = (base, spread) => base + Math.floor(Math.random() * spread);
  const todayStamp = () => new Date().toISOString().slice(0, 10);
  const log = (...args) => { console.log(TAG, ...args); uiLog(args.join(' ')); };
  const fmtInt = (n) => Number(n || 0).toLocaleString('en-US');

  function decodeEntities(s) {
    return String(s || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  }

  function download(content, ext, mime) {
    const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `xactions-${ID}-${todayStamp()}.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  function saveLocal(key, value) {
    try {
      const json = JSON.stringify(value);
      if (json.length > 2000000) return false;
      localStorage.setItem(`xactions.${ID}.${key}`, json);
      return true;
    } catch (e) {
      return false; // QuotaExceededError or storage blocked
    }
  }

  function loadLocal(key, fallback) {
    try {
      const raw = localStorage.getItem(`xactions.${ID}.${key}`);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) {
      return fallback;
    }
  }

  const RESERVED = new Set(['home', 'explore', 'notifications', 'messages', 'i', 'search', 'settings', 'compose',
    'jobs', 'communities', 'premium', 'verified-orgs', 'tos', 'privacy', 'login', 'logout', 'hashtag', 'intent']);

  function handleFromPath() {
    const seg = location.pathname.split('/').filter(Boolean)[0] || '';
    return /^[A-Za-z0-9_]{1,15}$/.test(seg) && !RESERVED.has(seg.toLowerCase()) ? seg : '';
  }

  // ---------------------------------------------------------------
  // GraphQL tap: read the responses X's own page downloads
  // ---------------------------------------------------------------
  const OP_RE = /\/i\/api\/graphql\/[^/?]+\/([A-Za-z0-9_]+)/;
  const tap = { active: false, listeners: new Set(), last429: 0 };

  function tapEmit(url, status, json) {
    const m = String(url || '').match(OP_RE);
    const op = m ? m[1] : '';
    if (status === 429) tap.last429 = Date.now();
    for (const fn of Array.from(tap.listeners)) {
      try { fn({ op, url: String(url), status, json }); } catch (e) { console.warn(TAG, 'listener error', e); }
    }
  }

  function installTap() {
    if (tap.active) return;
    tap.active = true;
    const origFetch = window.fetch;
    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;
    tap.origFetch = origFetch;
    tap.origOpen = origOpen;
    tap.origSend = origSend;
    tap.fetchWrapper = async function (...args) {
      const res = await origFetch.apply(this, args);
      try {
        const url = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) || '';
        if (tap.active && OP_RE.test(url)) {
          const status = res.status;
          res.clone().json().then((json) => tapEmit(url, status, json), () => tapEmit(url, status, null));
        }
      } catch (e) { /* never break X's own request */ }
      return res;
    };
    tap.openWrapper = function (method, url, ...rest) {
      this.__xactionsUrl = url;
      return origOpen.call(this, method, url, ...rest);
    };
    tap.sendWrapper = function (...args) {
      const url = String(this.__xactionsUrl || '');
      if (tap.active && OP_RE.test(url)) {
        this.addEventListener('load', () => {
          let json;
          try { json = this.responseType === 'json' ? this.response : JSON.parse(this.responseText); } catch (e) { json = null; }
          tapEmit(url, this.status, json);
        });
      }
      return origSend.apply(this, args);
    };
    window.fetch = tap.fetchWrapper;
    XMLHttpRequest.prototype.open = tap.openWrapper;
    XMLHttpRequest.prototype.send = tap.sendWrapper;
  }

  function removeTap() {
    tap.active = false;
    if (window.fetch === tap.fetchWrapper) window.fetch = tap.origFetch;
    if (XMLHttpRequest.prototype.open === tap.openWrapper) XMLHttpRequest.prototype.open = tap.origOpen;
    if (XMLHttpRequest.prototype.send === tap.sendWrapper) XMLHttpRequest.prototype.send = tap.origSend;
    tap.listeners.clear();
  }

  function waitForOp(ops, timeoutMs) {
    const wanted = new Set([].concat(ops));
    return new Promise((resolve) => {
      let timer = null;
      const fn = (r) => {
        if (!wanted.has(r.op)) return;
        tap.listeners.delete(fn);
        clearTimeout(timer);
        resolve(r);
      };
      tap.listeners.add(fn);
      timer = setTimeout(() => { tap.listeners.delete(fn); resolve(null); }, timeoutMs);
    });
  }

  function spaNavigate(path) {
    history.pushState({}, '', path);
    window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
  }

  function retryButtonVisible() {
    return Array.from(document.querySelectorAll('button, [role="button"]'))
      .some((b) => /^(retry|try again)$/i.test((b.textContent || '').trim()));
  }

  // ---------------------------------------------------------------
  // Parsers for X's GraphQL tweet objects
  // ---------------------------------------------------------------
  function unwrapTweet(result) {
    if (!result) return null;
    const node = result.__typename === 'TweetWithVisibilityResults' ? result.tweet : result;
    return node && node.rest_id && node.legacy ? node : null;
  }

  function collectTweets(node, out) {
    if (!node || typeof node !== 'object') return out;
    if (Array.isArray(node)) { for (const item of node) collectTweets(item, out); return out; }
    if (typeof node.entryId === 'string' && node.entryId.includes('promoted')) return out;
    const candidate = unwrapTweet(node);
    if (candidate && typeof candidate.legacy.full_text === 'string') { out.push(candidate); return out; }
    for (const key of Object.keys(node)) collectTweets(node[key], out);
    return out;
  }

  function parseUser(userResults) {
    const u = (userResults && (userResults.result || userResults)) || {};
    const legacy = u.legacy || {};
    const core = u.core || {};
    return {
      id: u.rest_id || '',
      handle: core.screen_name || legacy.screen_name || '',
      name: core.name || legacy.name || '',
      verified: !!(u.is_blue_verified || (u.verification && u.verification.verified) || legacy.verified),
      followers: typeof legacy.followers_count === 'number' ? legacy.followers_count : null,
    };
  }

  function parseMedia(legacy) {
    const list = (legacy.extended_entities && legacy.extended_entities.media) || (legacy.entities && legacy.entities.media) || [];
    return list.map((m) => {
      const item = { type: m.type, url: m.media_url_https || '' };
      if (m.video_info && Array.isArray(m.video_info.variants)) {
        const best = m.video_info.variants.filter((v) => v.content_type === 'video/mp4')
          .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0];
        if (best) item.videoUrl = best.url;
      }
      return item;
    });
  }

  function parseTweet(raw, nested) {
    const legacy = raw.legacy || {};
    const author = parseUser(raw.core && raw.core.user_results);
    const note = raw.note_tweet && raw.note_tweet.note_tweet_results && raw.note_tweet.note_tweet_results.result;
    const ents = legacy.entities || {};
    const noteEnts = (note && note.entity_set) || {};
    const urlEnts = [].concat(ents.urls || [], noteEnts.urls || []);
    let text = (note && note.text) || legacy.full_text || '';
    for (const u of urlEnts) if (u.url && u.expanded_url) text = text.split(u.url).join(u.expanded_url);
    for (const m of (ents.media || [])) if (m.url) text = text.split(m.url).join('');
    text = decodeEntities(text).trim();
    // Mentions before display_text_range[0] are the automatic "@who" prefix of a reply
    const displayStart = Array.isArray(legacy.display_text_range) ? legacy.display_text_range[0] : 0;
    const seenMentions = new Set();
    const mentions = [];
    for (const m of [].concat(ents.user_mentions || [], noteEnts.user_mentions || [])) {
      if (!m.screen_name) continue;
      const replyPrefix = !note && Array.isArray(m.indices) && m.indices[0] < displayStart;
      const key = m.screen_name.toLowerCase() + (replyPrefix ? ':p' : '');
      if (seenMentions.has(key)) continue;
      seenMentions.add(key);
      mentions.push({ handle: m.screen_name, replyPrefix });
    }
    const rt = !nested && unwrapTweet(legacy.retweeted_status_result && legacy.retweeted_status_result.result);
    const qt = !nested && unwrapTweet(raw.quoted_status_result && raw.quoted_status_result.result);
    return {
      id: raw.rest_id,
      url: `https://x.com/${author.handle || 'i'}/status/${raw.rest_id}`,
      createdAt: legacy.created_at ? new Date(legacy.created_at).toISOString() : null,
      author,
      text,
      lang: legacy.lang || '',
      conversationId: legacy.conversation_id_str || '',
      inReplyTo: legacy.in_reply_to_status_id_str
        ? { id: legacy.in_reply_to_status_id_str, handle: legacy.in_reply_to_screen_name || '', userId: legacy.in_reply_to_user_id_str || '' }
        : null,
      metrics: {
        likes: legacy.favorite_count || 0,
        reposts: legacy.retweet_count || 0,
        replies: legacy.reply_count || 0,
        quotes: legacy.quote_count || 0,
        bookmarks: legacy.bookmark_count || 0,
        views: raw.views && raw.views.count ? parseInt(raw.views.count, 10) : 0,
      },
      media: parseMedia(legacy),
      hashtags: [].concat(ents.hashtags || [], noteEnts.hashtags || []).map((x) => x.text).filter(Boolean),
      mentions,
      urls: urlEnts.map((u) => u.expanded_url || u.url).filter(Boolean),
      isRetweet: !!rt,
      isQuote: !!legacy.is_quote_status,
      retweetOf: rt ? parseTweet(rt, true) : null,
      quoted: qt ? parseTweet(qt, true) : null,
    };
  }

  /** The post a TweetDetail request asked for, from its `variables` query parameter. */
  function focalTweetId(url) {
    try {
      const vars = new URL(url, location.origin).searchParams.get('variables');
      const parsed = vars ? JSON.parse(vars) : null;
      return parsed && parsed.focalTweetId ? String(parsed.focalTweetId) : '';
    } catch (e) {
      return '';
    }
  }

  // ---------------------------------------------------------------
  // State
  // ---------------------------------------------------------------
  const state = {
    running: false,
    resolving: false,
    token: 0,
    handle: '',
    startPath: '',
    replies: new Map(),   // id -> reply record by the account
    seen: new Map(),      // id -> every post seen (parents live here)
    unavailable: {},      // parent id -> reason
  };

  const saved = loadLocal('last', null);
  if (saved && Array.isArray(saved.replies)) {
    state.handle = saved.handle || '';
    for (const r of saved.replies) state.replies.set(r.id, r);
    for (const p of saved.parents || []) state.seen.set(p.id, p);
    state.unavailable = saved.unavailable || {};
  }

  function slim(rec) {
    if (!rec) return null;
    return { id: rec.id, url: rec.url, createdAt: rec.createdAt, author: rec.author, text: rec.text, metrics: rec.metrics, media: rec.media, inReplyTo: rec.inReplyTo };
  }

  function persist() {
    const parents = [];
    for (const r of state.replies.values()) {
      const p = r.inReplyTo && state.seen.get(r.inReplyTo.id);
      if (p) parents.push(slim(p));
    }
    const ok = saveLocal('last', {
      handle: state.handle, unavailable: state.unavailable,
      replies: Array.from(state.replies.values()).map((r) => ({ ...r, quoted: r.quoted ? slim(r.quoted) : null, retweetOf: null })),
      parents,
    });
    if (!ok) log('Could not save to localStorage (too large). Export before closing the tab.');
  }

  function isMine(rec) {
    return (rec.author.handle || '').toLowerCase() === state.handle.toLowerCase();
  }

  function onResponse(r) {
    if (!r.json || !['UserTweetsAndReplies', 'TweetDetail'].includes(r.op)) return;
    let added = 0;
    for (const node of collectTweets(r.json, [])) {
      let rec;
      try { rec = parseTweet(node, false); } catch (e) { continue; }
      if (rec.quoted) state.seen.set(rec.quoted.id, state.seen.get(rec.quoted.id) || rec.quoted);
      state.seen.set(rec.id, rec);
      // While looking up parents, the visited pages are context only, except
      // that a reply of ours seen there replaces its on-screen copy.
      if (!isMine(rec) || !rec.inReplyTo || rec.isRetweet) continue;
      if (state.resolving && !state.replies.has(rec.id)) continue;
      const existing = state.replies.get(rec.id);
      if (!existing || existing.source === 'dom') {
        state.replies.set(rec.id, { ...rec, source: 'graphql' });
        if (!existing) added++;
      }
    }
    if (r.op === 'TweetDetail' && r.status !== 429) {
      const focal = focalTweetId(r.url);
      if (focal && !state.seen.has(focal)) state.unavailable[focal] = 'X returned no post (deleted, withheld or protected)';
    }
    if (added) updateCounts();
  }

  /** Replies already on screen before the script ran (no parent id, approximate counts). */
  function domSweep() {
    let added = 0;
    for (const art of document.querySelectorAll('article[data-testid="tweet"]')) {
      try {
        const timeEl = art.querySelector('time');
        const link = timeEl && timeEl.closest('a[href*="/status/"]');
        const m = link && link.getAttribute('href').match(/^\/([^/]+)\/status\/(\d+)/);
        if (!m || m[1].toLowerCase() !== state.handle.toLowerCase() || state.replies.has(m[2])) continue;
        const replyingTo = Array.from(art.querySelectorAll('div, span')).find((el) => /^Replying to\s/i.test(el.textContent || '') && el.textContent.length < 200);
        if (!replyingTo) continue;
        const handleMatch = replyingTo.textContent.match(/@([A-Za-z0-9_]{1,15})/);
        const textEl = art.querySelector('[data-testid="tweetText"]');
        state.replies.set(m[2], {
          id: m[2], url: `https://x.com/${m[1]}/status/${m[2]}`, createdAt: timeEl.getAttribute('datetime'),
          author: { id: '', handle: m[1], name: '' }, text: textEl ? textEl.innerText : '',
          inReplyTo: { id: '', handle: handleMatch ? handleMatch[1] : '', userId: '' },
          metrics: { likes: 0, reposts: 0, replies: 0, quotes: 0, bookmarks: 0, views: 0 }, media: [], source: 'dom',
        });
        added++;
      } catch (e) { /* skip this article */ }
    }
    if (added) updateCounts();
    return added;
  }

  function parentOf(reply) {
    if (!reply.inReplyTo || !reply.inReplyTo.id) return { parent: null, parentStatus: 'missing' };
    const p = state.seen.get(reply.inReplyTo.id);
    if (p) return { parent: slim(p), parentStatus: 'captured' };
    return { parent: null, parentStatus: state.unavailable[reply.inReplyTo.id] ? 'unavailable' : 'missing' };
  }

  function sortedReplies() {
    return Array.from(state.replies.values()).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }

  function counts() {
    const c = { replies: state.replies.size, captured: 0, missing: 0, unavailable: 0 };
    for (const r of state.replies.values()) c[parentOf(r).parentStatus]++;
    return c;
  }

  // ---------------------------------------------------------------
  // Run
  // ---------------------------------------------------------------
  async function rateLimitPause(token, attempt = 1) {
    const ms = 60000 * attempt;
    log(`Rate limited by X. Waiting ${ms / 1000}s before trying again.`);
    const until = Date.now() + ms;
    while (Date.now() < until && token === state.token) await sleep(1000);
  }

  async function start() {
    if (state.running || state.resolving) return;
    const handle = (CONFIG.handle || handleFromPath()).replace(/^@/, '');
    if (!/^[A-Za-z0-9_]{1,15}$/.test(handle)) { log('Open x.com/USERNAME/with_replies first, or set CONFIG.handle.'); return; }
    if (handle.toLowerCase() !== state.handle.toLowerCase()) {
      state.replies.clear();
      state.seen.clear();
      state.unavailable = {};
    }
    state.handle = handle;
    state.running = true;
    const token = ++state.token;
    installTap();
    tap.listeners.add(onResponse);
    setStatus(`Collecting replies by @${handle}...`);

    // The first page was fetched before the tap existed: step to the Posts tab and back
    // so X sends it again (if X answers from its cache, the DOM sweep covers it).
    const repliesPath = `/${handle}/with_replies`;
    const away = waitForOp('UserTweets', 8000);
    spaNavigate(`/${handle}`);
    await away;
    await sleep(jitter(1200, 800));
    const back = waitForOp('UserTweetsAndReplies', CONFIG.responseTimeoutMs);
    spaNavigate(repliesPath);
    if (!(await back)) log('X served the Replies tab from its cache; posts on screen are read from the page instead.');
    await sleep(1500);
    domSweep();
    state.startPath = repliesPath;

    let stalls = 0;
    let backoffs = 0;
    for (let i = 0; i < CONFIG.maxScrolls && stalls < CONFIG.stallScrolls; i++) {
      if (token !== state.token) return;
      if (CONFIG.maxReplies > 0 && state.replies.size >= CONFIG.maxReplies) { log(`Reached ${CONFIG.maxReplies} replies.`); break; }
      const before = state.replies.size;
      const next = waitForOp('UserTweetsAndReplies', CONFIG.scrollDelayMs + 3000);
      window.scrollBy(0, Math.max(900, window.innerHeight * 2));
      const got = await next;
      await sleep(jitter(CONFIG.scrollDelayMs, 600));
      domSweep();
      if ((got && got.status === 429) || retryButtonVisible()) {
        if (backoffs >= 3) { log('X keeps refusing (rate limit). Stopping; press Start later to continue.'); break; }
        backoffs++;
        await rateLimitPause(token, backoffs);
        continue;
      }
      if (state.replies.size === before && !got) stalls++;
      else stalls = 0;
      persist();
    }
    if (token !== state.token) return;
    state.running = false;
    persist();
    const c = counts();
    log(`Scrolling done: ${c.replies} replies, parent captured for ${c.captured}, missing ${c.missing}.`);
    setStatus(`Done. ${c.replies} replies.`);
    updateCounts();
    if (CONFIG.fetchParentsAfterRun && c.missing) await fetchParents();
  }

  function stop() {
    state.token++;
    state.running = false;
    state.resolving = false;
    persist();
    setStatus('Stopped.');
    updateCounts();
  }

  /** Open each missing parent in-app (or the reply itself when the parent id is unknown), one at a time. */
  async function fetchParents(opts = {}) {
    if (state.running || state.resolving) { log('Wait for the current run to finish.'); return; }
    const limit = opts.limit || CONFIG.parentLimit;
    const queue = [];
    const queued = new Set();
    for (const r of sortedReplies()) {
      const { parentStatus } = parentOf(r);
      if (parentStatus !== 'missing') continue;
      const target = r.inReplyTo && r.inReplyTo.id
        ? { id: r.inReplyTo.id, path: `/${r.inReplyTo.handle || 'i'}/status/${r.inReplyTo.id}` }
        : { id: r.id, path: `/${r.author.handle}/status/${r.id}` };
      if (queued.has(target.id)) continue;
      queued.add(target.id);
      queue.push(target);
      if (queue.length >= limit) break;
    }
    if (!queue.length) { log('Every reply already has its parent (or it is unavailable).'); return; }
    installTap();
    tap.listeners.add(onResponse);
    state.resolving = true;
    const token = ++state.token;
    const home = location.pathname + location.search;
    log(`Looking up ${queue.length} parent(s), one every ${Math.round(CONFIG.parentDelayMs / 1000)}s or so.`);
    let done = 0;
    let silent = 0;
    for (const item of queue) {
      if (token !== state.token) break;
      setStatus(`Looking up parents: ${done}/${queue.length}`);
      const wait = waitForOp('TweetDetail', CONFIG.responseTimeoutMs);
      spaNavigate(item.path);
      const got = await wait;
      if (token !== state.token) break;
      if (got && got.status === 429) { await rateLimitPause(token, 2); continue; }
      if (!got) {
        silent++;
        if (silent >= 3) { log('X stopped answering. Stopping the lookup; try again later.'); break; }
      } else {
        silent = 0;
      }
      done++;
      updateCounts();
      await sleep(jitter(CONFIG.parentDelayMs, 3000));
    }
    state.resolving = false;
    if (location.pathname + location.search !== home) spaNavigate(home);
    persist();
    const c = counts();
    setStatus(`Parents: ${c.captured} captured, ${c.missing} missing, ${c.unavailable} unavailable.`);
    log(`Lookup finished after ${done} page(s).`);
    updateCounts();
  }

  // ---------------------------------------------------------------
  // Export
  // ---------------------------------------------------------------
  function exportRows() {
    return sortedReplies().map((r) => ({ ...r, ...parentOf(r) }));
  }

  function csvCell(v) {
    let s = v == null ? '' : String(v);
    if (/^[=+\-@]/.test(s)) s = `'${s}`;
    return `"${s.replace(/"/g, '""')}"`;
  }

  function buildCsv() {
    const head = ['reply_id', 'reply_date', 'reply_text', 'reply_url', 'likes', 'reposts', 'replies', 'views',
      'replying_to', 'parent_id', 'parent_status', 'parent_author', 'parent_date', 'parent_text', 'parent_url', 'source'];
    const lines = [head.map(csvCell).join(',')];
    for (const r of exportRows()) {
      const p = r.parent;
      lines.push([r.id, r.createdAt, r.text, r.url, r.metrics.likes, r.metrics.reposts, r.metrics.replies, r.metrics.views,
        r.inReplyTo ? r.inReplyTo.handle : '', r.inReplyTo ? r.inReplyTo.id : '', r.parentStatus,
        p ? p.author.handle : '', p ? p.createdAt : '', p ? p.text : '', p ? p.url : '', r.source || 'graphql'].map(csvCell).join(','));
    }
    return lines.join('\r\n');
  }

  function quote(text) { return String(text || '').split('\n').map((l) => `> ${l}`).join('\n'); }

  function buildMarkdown() {
    const rows = exportRows();
    const md = [`# Replies by @${state.handle}`, '', `Exported ${new Date().toISOString()}. ${rows.length} replies.`, ''];
    for (const r of rows) {
      md.push(`## ${r.createdAt || 'unknown date'}`, '');
      if (r.parent) {
        md.push(`**@${r.parent.author.handle}** (${r.parent.createdAt || ''}) [post](${r.parent.url})`, '', quote(r.parent.text), '');
      } else {
        const who = r.inReplyTo && r.inReplyTo.handle ? `@${r.inReplyTo.handle}` : 'a post';
        md.push(`Replying to ${who} (parent ${r.parentStatus}${r.inReplyTo && r.inReplyTo.id ? `: https://x.com/i/status/${r.inReplyTo.id}` : ''})`, '');
      }
      md.push(`**@${state.handle}:** ${r.text}`, '', `Likes ${fmtInt(r.metrics.likes)} | Reposts ${fmtInt(r.metrics.reposts)} | Views ${fmtInt(r.metrics.views)} | [reply](${r.url})`, '', '---', '');
    }
    return md.join('\n');
  }

  function exportAs(format) {
    if (!state.replies.size) { log('Nothing to export yet.'); return; }
    if (format === 'csv') download(buildCsv(), 'csv', 'text/csv');
    else if (format === 'markdown' || format === 'md') download(buildMarkdown(), 'md', 'text/markdown');
    else download(JSON.stringify({ script: ID, exportedAt: new Date().toISOString(), handle: state.handle, counts: counts(), replies: exportRows() }, null, 2), 'json', 'application/json');
  }

  function clearData() {
    state.replies.clear();
    state.seen.clear();
    state.unavailable = {};
    try { localStorage.removeItem(`xactions.${ID}.last`); } catch (e) { /* storage blocked */ }
    updateCounts();
  }

  // ---------------------------------------------------------------
  // Panel
  // ---------------------------------------------------------------
  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === 'style') el.style.cssText = v;
      else if (k === 'text') el.textContent = v;
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (v !== false && v != null) el.setAttribute(k, v === true ? '' : String(v));
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid);
    return el;
  }

  const CSS = `
    :host { all: initial; }
    .wrap { position: fixed; top: 72px; right: 16px; width: 360px; max-height: 82vh; display: flex; flex-direction: column;
      background: #15202b; color: #e7e9ea; border: 1px solid #38444d; border-radius: 14px; z-index: 2147483647;
      font: 13px/1.4 -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; box-shadow: 0 8px 28px rgba(0,0,0,.5); }
    .hd { display: flex; align-items: center; justify-content: space-between; padding: 9px 12px; background: #1d9bf0;
      color: #fff; font-weight: 700; border-radius: 13px 13px 0 0; cursor: move; user-select: none; }
    .hd button { background: rgba(255,255,255,.18); border: 0; color: #fff; border-radius: 6px; width: 24px; height: 24px; cursor: pointer; margin-left: 4px; }
    .bd { padding: 10px 12px; overflow-y: auto; }
    .min .bd { display: none; }
    .row { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 8px; }
    .btn { background: #192734; color: #e7e9ea; border: 1px solid #38444d; border-radius: 9px; padding: 6px 10px; cursor: pointer; font: inherit; }
    .btn.go { background: #00ba7c; color: #04120c; border-color: #00ba7c; font-weight: 700; }
    .btn.stop { background: #f4212e; border-color: #f4212e; color: #fff; }
    .status { color: #8899a6; margin-bottom: 8px; }
    .log { background: #0d1319; border-radius: 9px; padding: 6px 8px; font: 11px ui-monospace, Menlo, monospace; color: #8899a6; max-height: 90px; overflow-y: auto; margin-top: 8px; }

    .counts { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; margin-bottom: 8px; }
    .cnt { background: #192734; border-radius: 8px; padding: 6px; text-align: center; }
    .cnt b { display: block; font-size: 16px; }
    .cnt span { color: #8899a6; font-size: 10px; }
    .preview { background: #192734; border-radius: 9px; padding: 7px 9px; white-space: pre-wrap; word-break: break-word; color: #8899a6; max-height: 120px; overflow: hidden; }
  `;

  const ui = {};

  function buildPanel() {
    const old = document.getElementById(`xactions-${ID}`);
    if (old) old.remove();
    const host = h('div', { id: `xactions-${ID}` });
    const root = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = CSS;
    ui.status = h('div', { class: 'status', text: 'Idle. Press Start.' });
    ui.counts = h('div', { class: 'counts' });
    ui.preview = h('div', { class: 'preview', text: 'No replies yet.' });
    ui.log = h('div', { class: 'log' });
    ui.wrap = h('div', { class: 'wrap' },
      h('div', { class: 'hd' }, h('span', { text: '💬 My Replies Archive' }), h('span', {},
        h('button', { title: 'Minimize', text: '_', onclick: () => ui.wrap.classList.toggle('min') }),
        h('button', { title: 'Close (data stays saved)', text: 'x', onclick: () => destroy() }))),
      h('div', { class: 'bd' },
        ui.status,
        ui.counts,
        h('div', { class: 'row' },
          h('button', { class: 'btn go', text: 'Start', onclick: () => start() }),
          h('button', { class: 'btn stop', text: 'Stop', onclick: () => stop() }),
          h('button', { class: 'btn', text: 'Fetch missing parents', onclick: () => fetchParents() })),
        h('div', { class: 'row' },
          h('button', { class: 'btn', text: 'JSON', onclick: () => exportAs('json') }),
          h('button', { class: 'btn', text: 'CSV', onclick: () => exportAs('csv') }),
          h('button', { class: 'btn', text: 'Markdown', onclick: () => exportAs('markdown') }),
          h('button', { class: 'btn', text: 'Clear', onclick: () => clearData() })),
        ui.preview,
        ui.log));
    root.append(style, ui.wrap);
    document.body.appendChild(host);
    ui.host = host;
    makeDraggable(ui.wrap, ui.wrap.querySelector('.hd'));
  }

  function makeDraggable(box, handleEl) {
    let sx = 0, sy = 0, ox = 0, oy = 0, dragging = false;
    handleEl.addEventListener('mousedown', (e) => {
      if (e.target.tagName === 'BUTTON') return;
      dragging = true;
      const r = box.getBoundingClientRect();
      sx = e.clientX; sy = e.clientY; ox = r.left; oy = r.top;
      e.preventDefault();
    });
    window.addEventListener('mousemove', ui.onMove = (e) => {
      if (!dragging) return;
      box.style.left = `${Math.max(0, ox + e.clientX - sx)}px`;
      box.style.top = `${Math.max(0, oy + e.clientY - sy)}px`;
      box.style.right = 'auto';
    });
    window.addEventListener('mouseup', ui.onUp = () => { dragging = false; });
  }

  function setStatus(text) { if (ui.status) ui.status.textContent = text; }

  function uiLog(text) {
    if (!ui.log) return;
    ui.log.prepend(h('div', { text: `${new Date().toTimeString().slice(0, 8)} ${text}` }));
    while (ui.log.children.length > 50) ui.log.lastChild.remove();
  }

  function updateCounts() {
    if (!ui.counts) return;
    const c = counts();
    const cell = (label, value) => h('div', { class: 'cnt' }, h('b', { text: fmtInt(value) }), h('span', { text: label }));
    ui.counts.replaceChildren(cell('replies', c.replies), cell('with parent', c.captured), cell('missing', c.missing), cell('unavailable', c.unavailable));
    const latest = sortedReplies()[0];
    if (latest && ui.preview) {
      const p = parentOf(latest).parent;
      ui.preview.textContent = `${p ? `@${p.author.handle}: ${p.text.slice(0, 120)}\n↳ ` : ''}${latest.text.slice(0, 200)}`;
    }
  }

  function destroy() {
    state.token++;
    state.running = false;
    state.resolving = false;
    removeTap();
    if (ui.onMove) window.removeEventListener('mousemove', ui.onMove);
    if (ui.onUp) window.removeEventListener('mouseup', ui.onUp);
    if (ui.host) ui.host.remove();
  }

  buildPanel();
  updateCounts();

  window.XActions[ID] = {
    start,
    stop,
    destroy,
    fetchParents,
    clear: clearData,
    data: exportRows,
    export: exportAs,
    config: CONFIG,
  };
  console.log(`${TAG} Ready. Press Start in the panel, or run window.XActions.${ID}.start()`);
})();
