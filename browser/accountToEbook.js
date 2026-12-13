// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 📖 Account to Ebook
 * ============================================================
 *
 * @name        accountToEbook.js
 * @description Collect an account's threads (chains of self-replies), stitch each one in order,
 *              and export them as a single HTML book with a table of contents, plus Markdown and JSON.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com/USERNAME/with_replies for the account you want as a book
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. Press "Start". The script scrolls the Replies tab and reads X's own
 *    UserTweetsAndReplies responses. A thread is a post followed by the author's
 *    replies to themself.
 * 5. With fetchFullThreads on, threads whose first post was not on the timeline
 *    are opened one at a time inside the page (no reload, a few seconds apart) so
 *    X's TweetDetail response fills in the missing posts. The tab then returns to
 *    the page you started on.
 * 6. Press "HTML book", "Markdown" or "JSON" to download.
 *
 * Console API: window.XActions.accountToEbook.start() / .stop() / .threads() / .export('html'|'markdown'|'json')
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 *
 * handle            Account to collect. Empty = the profile in the URL, else your own account.
 * minPosts          Keep only threads with at least this many posts (2 = every thread).
 * includeMedia      Put images in the book (loaded from pbs.twimg.com when the file is opened).
 * oldestFirst       Order chapters from the oldest thread to the newest. false = newest first.
 * fetchFullThreads  Open threads whose start is missing to complete them from TweetDetail.
 * fetchAllThreads   Open every thread, not only the incomplete ones (slower, catches posts
 *                   the Replies tab skipped).
 * maxThreadFetches  Cap on thread pages opened per run.
 * threadScrolls     Scrolls on each opened thread page, for long threads.
 * maxScrolls        Hard cap on scrolls of the Replies tab.
 * stallScrolls      Stop scrolling after this many scrolls bring nothing new.
 * scrollDelayMs     Wait between scrolls.
 * fetchDelayMs      Base pause between opened threads (2 to 3 s of random jitter is added).
 * responseTimeoutMs How long to wait for X to answer.
 * returnWhenDone    Go back to the starting page when the run ends.
 */
(() => {
  'use strict';

  const ID = 'accountToEbook';
  const TAG = '📖 [XActions accountToEbook]';

  const CONFIG = {
    handle: '',              // empty = profile in the URL, else your own account
    minPosts: 2,             // keep threads with at least this many posts
    includeMedia: true,      // images in the book
    oldestFirst: true,       // chapter order
    fetchFullThreads: true,  // open incomplete threads to fill them in
    fetchAllThreads: false,  // open every thread, not only incomplete ones
    maxThreadFetches: 40,    // cap on thread pages opened per run
    threadScrolls: 3,        // scrolls on each opened thread page
    maxScrolls: 300,         // cap on Replies tab scrolls
    stallScrolls: 4,         // empty scrolls before stopping
    scrollDelayMs: 1800,     // ms between scrolls
    fetchDelayMs: 3000,      // base ms between opened threads
    responseTimeoutMs: 20000, // wait for X's response
    returnWhenDone: true,    // navigate back to the start page at the end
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
  const fmtInt = (n) => Number(n || 0).toLocaleString();
  const byDate = (a, b) => String(a.createdAt).localeCompare(String(b.createdAt));

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function decodeEntities(s) {
    return String(s || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  }

  function safeXUrl(url) {
    return /^https:\/\/(x|twitter)\.com\//.test(String(url || '')) ? String(url) : 'https://x.com/';
  }

  /** The URL when it is on one of X's media hosts, else ''. */
  function mediaUrl(url, host) {
    try {
      const u = new URL(String(url || ''));
      return u.protocol === 'https:' && u.hostname === host ? u.href : '';
    } catch (e) {
      return '';
    }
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

  function ownHandle() {
    const link = document.querySelector('a[data-testid="AppTabBar_Profile_Link"]');
    const m = link && (link.getAttribute('href') || '').match(/^\/([A-Za-z0-9_]{1,15})/);
    return m ? m[1] : '';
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

  /** Resolve with the next response for one of `ops`, or null after the timeout. */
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

  /** Change the route inside X's single-page app, the way a link click does. */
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

  /** Every Tweet node in a payload, skipping ads. Nested quotes/reposts are parsed by parseTweet. */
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
      const item = { type: m.type, url: m.media_url_https || '', alt: m.ext_alt_text || '' };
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
      urls: urlEnts.map((u) => u.expanded_url || u.url).filter(Boolean),
      isRetweet: !!rt,
      isQuote: !!legacy.is_quote_status,
      retweetOf: rt ? parseTweet(rt, true) : null,
      quoted: qt ? parseTweet(qt, true) : null,
    };
  }

  // ---------------------------------------------------------------
  // Thread stitching
  // ---------------------------------------------------------------

  /**
   * Stitch an author's posts into threads.
   * A self-reply is a post that answers another post by the same author. A thread
   * starts at a post that is not a self-reply (or at a self-reply whose parent was
   * never captured, marked incomplete) and follows the earliest self-reply at each step.
   *
   * @param {object[]} posts   the author's posts (no reposts)
   * @param {string} authorId
   * @param {string} handle
   * @returns {object[]} threads: { id, conversationId, startedAt, incomplete, branches, posts }
   */
  function buildThreads(posts, authorId, handle) {
    const lower = String(handle || '').toLowerCase();
    const byId = new Map(posts.map((p) => [p.id, p]));
    const isSelfReply = (p) => !!p.inReplyTo &&
      ((authorId && p.inReplyTo.userId === authorId) || (p.inReplyTo.handle || '').toLowerCase() === lower);
    const children = new Map();
    for (const p of posts) {
      if (!isSelfReply(p)) continue;
      if (!children.has(p.inReplyTo.id)) children.set(p.inReplyTo.id, []);
      children.get(p.inReplyTo.id).push(p);
    }
    for (const list of children.values()) list.sort(byDate);

    const threads = [];
    for (const p of posts) {
      const selfReply = isSelfReply(p);
      const headMissing = selfReply && !byId.has(p.inReplyTo.id);
      if (selfReply && !headMissing) continue;
      if (!children.has(p.id)) continue;
      const chain = [p];
      const visited = new Set([p.id]);
      let branches = 0;
      let cur = p;
      while (children.has(cur.id)) {
        const kids = children.get(cur.id).filter((k) => !visited.has(k.id));
        if (kids.length === 0) break;
        branches += kids.length - 1;
        cur = kids[0];
        visited.add(cur.id);
        chain.push(cur);
      }
      threads.push({
        id: p.id,
        conversationId: p.conversationId || p.id,
        startedAt: p.createdAt,
        incomplete: headMissing,
        branches,
        posts: chain,
      });
    }
    return threads;
  }

  // ---------------------------------------------------------------
  // State
  // ---------------------------------------------------------------
  const state = {
    running: false,
    token: 0,
    handle: '',
    authorId: '',
    authorName: '',
    startPath: '',
    posts: new Map(),     // id -> the author's posts
    seen: new Set(),      // every post id read this run
    fetched: new Set(),   // thread start ids already opened
  };

  const saved = loadLocal('last', null);
  if (saved && Array.isArray(saved.posts)) {
    for (const p of saved.posts) state.posts.set(p.id, p);
    state.handle = saved.handle || '';
    state.authorId = saved.authorId || '';
    state.authorName = saved.authorName || '';
    state.fetched = new Set(saved.fetched || []);
  }

  const COLLECT_OPS = new Set(['UserTweetsAndReplies', 'UserTweets', 'TweetDetail']);

  function onResponse(r) {
    if (!state.running || !COLLECT_OPS.has(r.op) || !r.json) return;
    const want = state.handle.toLowerCase();
    let added = 0;
    for (const node of collectTweets(r.json, [])) {
      let rec;
      try { rec = parseTweet(node, false); } catch (e) { continue; }
      state.seen.add(rec.id);
      if (rec.isRetweet || (rec.author.handle || '').toLowerCase() !== want) continue;
      if (!state.authorId && rec.author.id) state.authorId = rec.author.id;
      if (rec.author.name) state.authorName = rec.author.name;
      if (!state.posts.has(rec.id)) added++;
      state.posts.set(rec.id, rec);
    }
    if (added) render();
  }

  function threads() {
    const all = buildThreads(Array.from(state.posts.values()), state.authorId, state.handle)
      .filter((t) => t.posts.length >= Math.max(2, CONFIG.minPosts));
    all.sort((a, b) => String(a.startedAt).localeCompare(String(b.startedAt)));
    return CONFIG.oldestFirst ? all : all.reverse();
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

  /** Scroll the current page until it stops growing. Returns false when rate limits ended it. */
  async function scrollPage(token, ops, maxScrolls, stallLimit) {
    let stalls = 0;
    let backoffs = 0;
    for (let i = 0; i < maxScrolls && stalls < stallLimit; i++) {
      if (token !== state.token) return true;
      const before = state.seen.size;
      const next = waitForOp(ops, CONFIG.scrollDelayMs + 3000);
      window.scrollBy(0, Math.max(800, window.innerHeight * 2));
      const got = await next;
      await sleep(jitter(CONFIG.scrollDelayMs, 600));
      if ((got && got.status === 429) || retryButtonVisible()) {
        if (backoffs >= 3) { log('X keeps refusing (rate limit). Stopping this page.'); return false; }
        backoffs++;
        await rateLimitPause(token, backoffs);
        continue;
      }
      if (state.seen.size === before) stalls++;
      else stalls = 0;
      if (i % 5 === 0) setStatus(`Scrolling... ${state.posts.size} posts by @${state.handle}, ${threads().length} thread(s).`);
    }
    return true;
  }

  async function start() {
    if (state.running) return;
    const handle = (CONFIG.handle || handleFromPath() || ownHandle()).replace(/^@/, '');
    if (!/^[A-Za-z0-9_]{1,15}$/.test(handle)) { log('Could not tell which account to use. Set CONFIG.handle.'); return; }
    if (handle.toLowerCase() !== state.handle.toLowerCase()) {
      state.posts.clear();
      state.fetched.clear();
      state.authorId = '';
      state.authorName = '';
    }
    state.handle = handle;
    state.running = true;
    state.seen.clear();
    state.startPath = location.pathname + location.search;
    const token = ++state.token;
    installTap();
    tap.listeners.add(onResponse);
    render();

    const target = `/${handle}/with_replies`;
    if (location.pathname.toLowerCase() === target.toLowerCase()) {
      // The first page of this tab loaded before the tap existed. Step to the Posts
      // tab and back so X sends it again.
      const away = waitForOp('UserTweets', 8000);
      spaNavigate(`/${handle}`);
      await away;
      if (token !== state.token) return;
      await sleep(jitter(1500, 1000));
    }
    log(`Opening ${target}.`);
    const wait = waitForOp('UserTweetsAndReplies', CONFIG.responseTimeoutMs);
    spaNavigate(target);
    const first = await wait;
    if (token !== state.token) return;
    if (!first) log('X did not resend the first page (it may be cached). The newest posts can be missing: reload the page, paste again and start.');
    window.scrollTo(0, 0);
    log(`Scrolling @${handle}'s Replies tab.`);
    await scrollPage(token, ['UserTweetsAndReplies', 'UserTweets'], CONFIG.maxScrolls, CONFIG.stallScrolls);
    if (token !== state.token) return;

    if (CONFIG.fetchFullThreads) await fillThreads(token);
    if (token === state.token) finish('Done.');
  }

  async function fillThreads(token) {
    const queue = buildThreads(Array.from(state.posts.values()), state.authorId, state.handle)
      .filter((t) => (CONFIG.fetchAllThreads || t.incomplete) && !state.fetched.has(t.id))
      .slice(0, CONFIG.maxThreadFetches);
    if (queue.length === 0) { log('No threads need opening.'); return; }
    log(`Opening ${queue.length} thread(s) one at a time to fill them in.`);
    let backoffs = 0;
    for (let i = 0; i < queue.length; i++) {
      if (token !== state.token) return;
      const t = queue[i];
      setStatus(`Opening thread ${i + 1} of ${queue.length}...`);
      const wait = waitForOp('TweetDetail', CONFIG.responseTimeoutMs);
      // TweetDetail for a post carries the posts above it and the author's replies below it.
      spaNavigate(`/${state.handle}/status/${t.id}`);
      const got = await wait;
      if (token !== state.token) return;
      if (got && got.status === 429) {
        if (backoffs >= 3) { log('X keeps refusing (rate limit). Stopping thread fetches.'); return; }
        backoffs++;
        await rateLimitPause(token, backoffs);
        i--;
        continue;
      }
      if (!got) log(`Thread ${t.id}: no answer, skipped.`);
      else {
        window.scrollTo(0, 0);
        if (CONFIG.threadScrolls > 0) await scrollPage(token, 'TweetDetail', CONFIG.threadScrolls, 2);
      }
      state.fetched.add(t.id);
      persist();
      await sleep(jitter(CONFIG.fetchDelayMs, 3000));
    }
  }

  function finish(msg) {
    state.running = false;
    tap.listeners.delete(onResponse);
    persist();
    const count = threads().length;
    setStatus(`${msg} ${count} thread(s) from ${state.posts.size} posts.`);
    log(msg, `${count} thread(s) from ${state.posts.size} posts.`);
    if (CONFIG.returnWhenDone && state.startPath && location.pathname + location.search !== state.startPath) spaNavigate(state.startPath);
    render();
  }

  function stop() {
    if (!state.running) return;
    state.token++;
    finish('Stopped.');
  }

  function persist() {
    // Keep thread members first so the most useful posts survive the size cap.
    const inThreads = new Set();
    for (const t of buildThreads(Array.from(state.posts.values()), state.authorId, state.handle)) {
      for (const p of t.posts) inThreads.add(p.id);
    }
    const all = Array.from(state.posts.values());
    const ordered = all.filter((p) => inThreads.has(p.id)).concat(all.filter((p) => !inThreads.has(p.id)));
    saveLocal('last', {
      handle: state.handle, authorId: state.authorId, authorName: state.authorName,
      fetched: Array.from(state.fetched), posts: ordered.slice(0, 5000),
    });
  }

  function clearData() {
    state.posts.clear();
    state.fetched.clear();
    try { localStorage.removeItem(`xactions.${ID}.last`); } catch (e) { /* storage blocked */ }
    render();
  }

  // ---------------------------------------------------------------
  // Export
  // ---------------------------------------------------------------
  function chapterTitle(t) {
    const first = (t.posts[0].text || '').split('\n').find((l) => l.trim()) || 'Untitled thread';
    return first.length > 90 ? `${first.slice(0, 87).trim()}...` : first;
  }

  const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' }) : '');

  function paragraphsHtml(text) {
    return String(text || '').split(/\n{2,}/).filter((p) => p.trim())
      .map((p) => `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>`).join('\n');
  }

  function mediaHtml(post) {
    if (!CONFIG.includeMedia) return '';
    return post.media.map((m) => {
      const img = mediaUrl(m.url, 'pbs.twimg.com');
      const vid = mediaUrl(m.videoUrl, 'video.twimg.com');
      let out = img ? `<img src="${escapeHtml(img)}" alt="${escapeHtml(m.alt || '')}" loading="lazy">` : '';
      if (vid) out += `<p class="vid"><a href="${escapeHtml(vid)}">${m.type === 'animated_gif' ? 'GIF' : 'Video'} (MP4)</a></p>`;
      return out;
    }).join('\n');
  }

  function buildHtml() {
    const list = threads();
    const name = state.authorName || state.handle;
    const totalPosts = list.reduce((n, t) => n + t.posts.length, 0);
    const toc = list.map((t) =>
      `<li><a href="#t-${escapeHtml(t.id)}">${escapeHtml(chapterTitle(t))}</a> <span class="d">${escapeHtml(fmtDate(t.startedAt))}, ${t.posts.length} posts</span></li>`).join('\n');
    const chapters = list.map((t, i) => `
<article class="chapter" id="t-${escapeHtml(t.id)}">
  <h2>${i + 1}. ${escapeHtml(chapterTitle(t))}</h2>
  <p class="d">${escapeHtml(fmtDate(t.startedAt))} | ${t.posts.length} posts | <a href="${escapeHtml(safeXUrl(t.posts[0].url))}">Original on X</a>${t.incomplete ? ' | the start of this thread was not available' : ''}</p>
  ${t.posts.map((p) => `<section class="post">
    ${paragraphsHtml(p.text)}
    ${mediaHtml(p)}
    <p class="m"><a href="${escapeHtml(safeXUrl(p.url))}">${escapeHtml(p.createdAt ? new Date(p.createdAt).toLocaleString() : '')}</a> | ${fmtInt(p.metrics.likes)} likes | ${fmtInt(p.metrics.reposts)} reposts</p>
  </section>`).join('\n')}
</article>`).join('\n');
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Threads by ${escapeHtml(name)} (@${escapeHtml(state.handle)})</title>
<style>
  body { font: 18px/1.65 Georgia, 'Times New Roman', serif; color: #1a1a1a; background: #fdfcf8; max-width: 720px; margin: 0 auto; padding: 32px 20px 80px; }
  .cover { text-align: center; padding: 18vh 0 12vh; border-bottom: 1px solid #ddd; }
  .cover h1 { font-size: 40px; margin: 0 0 8px; }
  .cover .sub { color: #666; font-size: 16px; }
  nav h2, .chapter h2 { font-family: -apple-system, 'Segoe UI', Roboto, sans-serif; }
  nav ol { padding-left: 24px; }
  nav li { margin: 6px 0; }
  .d, .m { color: #777; font-size: 14px; font-family: -apple-system, 'Segoe UI', Roboto, sans-serif; }
  .chapter { border-top: 1px solid #ddd; margin-top: 48px; padding-top: 24px; }
  .post { margin: 0 0 22px; }
  .post p { margin: 0 0 10px; }
  img { max-width: 100%; border-radius: 8px; display: block; margin: 8px 0; }
  a { color: #1d6fb8; }
  @media print { .chapter { page-break-before: always; } a { color: inherit; text-decoration: none; } }
</style>
</head>
<body>
<header class="cover">
  <h1>Threads by ${escapeHtml(name)}</h1>
  <p class="sub">@${escapeHtml(state.handle)}</p>
  <p class="sub">${list.length} threads, ${totalPosts} posts. Generated ${escapeHtml(new Date().toISOString().slice(0, 10))} with XActions.</p>
</header>
<nav>
  <h2>Contents</h2>
  <ol>
${toc}
  </ol>
</nav>
${chapters}
</body>
</html>`;
  }

  function buildMarkdown() {
    const list = threads();
    const name = state.authorName || state.handle;
    const md = [`# Threads by ${name} (@${state.handle})`, '', `${list.length} threads. Generated ${new Date().toISOString().slice(0, 10)} with XActions.`, '', '## Contents', ''];
    list.forEach((t, i) => md.push(`${i + 1}. ${chapterTitle(t)} (${fmtDate(t.startedAt)}, ${t.posts.length} posts)`));
    md.push('');
    list.forEach((t, i) => {
      md.push(`## ${i + 1}. ${chapterTitle(t)}`, '', `*${fmtDate(t.startedAt)}, ${t.posts.length} posts. [Original on X](${t.posts[0].url})*`, '');
      for (const p of t.posts) {
        md.push(p.text || '', '');
        if (CONFIG.includeMedia) {
          for (const m of p.media) {
            const img = mediaUrl(m.url, 'pbs.twimg.com');
            const vid = mediaUrl(m.videoUrl, 'video.twimg.com');
            if (img) md.push(`![${(m.alt || '').replace(/[[\]]/g, '')}](${img})`, '');
            if (vid) md.push(`[Video (MP4)](${vid})`, '');
          }
        }
      }
      md.push('---', '');
    });
    return md.join('\n');
  }

  function buildJson() {
    return JSON.stringify({
      script: ID, exportedAt: new Date().toISOString(), handle: state.handle, authorId: state.authorId,
      authorName: state.authorName, minPosts: CONFIG.minPosts, threads: threads(),
    }, null, 2);
  }

  function exportAs(format) {
    if (threads().length === 0) { log('No threads to export yet.'); return; }
    if (format === 'markdown' || format === 'md') download(buildMarkdown(), 'md', 'text/markdown');
    else if (format === 'json') download(buildJson(), 'json', 'application/json');
    else download(buildHtml(), 'html', 'text/html');
  }

  // ---------------------------------------------------------------
  // Panel (Shadow DOM, all data rendered with textContent)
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
    .wrap { position: fixed; top: 72px; right: 16px; width: 360px; max-height: 80vh; display: flex; flex-direction: column;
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
    .post { background: #192734; border-radius: 9px; padding: 7px 9px; margin-bottom: 6px; word-break: break-word; }
    .meta { color: #8899a6; font-size: 11px; margin-top: 4px; }
    .meta a { color: #1d9bf0; text-decoration: none; }
    .log { background: #0d1319; border-radius: 9px; padding: 6px 8px; font: 11px ui-monospace, Menlo, monospace; color: #8899a6; max-height: 90px; overflow-y: auto; margin-top: 8px; }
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
    ui.list = h('div');
    ui.log = h('div', { class: 'log' });
    ui.wrap = h('div', { class: 'wrap' },
      h('div', { class: 'hd' }, h('span', { text: '📖 Account to Ebook' }), h('span', {},
        h('button', { title: 'Minimize', text: '_', onclick: () => ui.wrap.classList.toggle('min') }),
        h('button', { title: 'Close (data stays in this tab)', text: 'x', onclick: () => destroy() }))),
      h('div', { class: 'bd' },
        ui.status,
        h('div', { class: 'row' },
          h('button', { class: 'btn go', text: 'Start', onclick: () => start() }),
          h('button', { class: 'btn stop', text: 'Stop', onclick: () => stop() }),
          h('button', { class: 'btn', text: 'HTML book', onclick: () => exportAs('html') }),
          h('button', { class: 'btn', text: 'Markdown', onclick: () => exportAs('markdown') }),
          h('button', { class: 'btn', text: 'JSON', onclick: () => exportAs('json') }),
          h('button', { class: 'btn', text: 'Clear', onclick: () => clearData() })),
        ui.list,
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

  let renderTimer = null;
  function render() {
    if (renderTimer) return;
    renderTimer = setTimeout(() => { renderTimer = null; renderNow(); }, 300);
  }

  function renderNow() {
    if (!ui.list) return;
    ui.list.replaceChildren();
    const list = threads();
    const incomplete = list.filter((t) => t.incomplete).length;
    ui.list.append(h('div', { class: 'status', text: `${state.posts.size} posts by @${state.handle || '?'}, ${list.length} thread(s) of ${Math.max(2, CONFIG.minPosts)}+ posts${incomplete ? `, ${incomplete} missing their start` : ''}.` }));
    for (const t of list.slice(0, 25)) {
      const link = h('a', { target: '_blank', rel: 'noopener', text: 'open' });
      link.href = safeXUrl(t.posts[0].url);
      ui.list.append(h('div', { class: 'post' },
        chapterTitle(t),
        h('div', { class: 'meta' }, `${fmtDate(t.startedAt)} | ${t.posts.length} posts${t.incomplete ? ' | start missing' : ''} | `, link)));
    }
  }

  function destroy() {
    state.token++;
    state.running = false;
    removeTap();
    if (ui.onMove) window.removeEventListener('mousemove', ui.onMove);
    if (ui.onUp) window.removeEventListener('mouseup', ui.onUp);
    if (ui.host) ui.host.remove();
  }

  buildPanel();
  renderNow();

  window.XActions[ID] = {
    start,
    stop,
    destroy,
    clear: clearData,
    data: () => Array.from(state.posts.values()),
    threads,
    export: exportAs,
    config: CONFIG,
  };
  console.log(`${TAG} Ready. Press Start in the panel, or run window.XActions.${ID}.start()`);
})();
