// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 💬 Quote Archive
 * ============================================================
 *
 * @name        quoteArchive.js
 * @description Archive every post an account quote-posted, together with the quoted original,
 *              and export it as JSON, CSV or Markdown.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com/USERNAME, the profile whose quote posts you want
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. Press "Start" in the panel.
 *    - mode 'search' (default) opens the search `from:<handle> filter:quote` (Latest tab)
 *      inside the page and scrolls it. Set sinceDate to cut the search into one-month
 *      slices, which gets past the point where X stops returning older results.
 *    - mode 'profile' scrolls the profile's Posts tab instead.
 * 5. Export JSON, CSV or Markdown from the panel. Progress is kept in localStorage,
 *    so a stopped month-sliced run continues where it left off.
 *
 * The quoted original comes from X's own response (quoted_status_result). When X
 * does not send it (deleted, protected or withheld), the record keeps the quoted
 * post's id and link and is marked "unavailable".
 *
 * Console API: window.XActions.quoteArchive.start() / .stop() / .data() / .export('json'|'csv'|'markdown')
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 *
 * handle            Account to archive. Empty = the profile in the URL, else your own account.
 * mode              'search' (from:<handle> filter:quote) or 'profile' (scroll the Posts tab).
 * sinceDate         'YYYY-MM-DD'. In search mode, read month by month from this date to today.
 *                   Empty = one search with no date range.
 * scrollDelayMs     Wait between scrolls.
 * stallScrolls      Move on after this many scrolls bring nothing new.
 * maxScrollsPerSlice  Hard cap on scrolls for one search (or for the profile).
 * delayBetweenSlicesMs  Pause between monthly searches (random jitter is added).
 * responseTimeoutMs How long to wait for X to answer a search.
 * returnWhenDone    Go back to the starting page when the run ends.
 */
(() => {
  'use strict';

  const ID = 'quoteArchive';
  const TAG = '💬 [XActions quoteArchive]';

  const CONFIG = {
    handle: '',                 // empty = profile in the URL, else your own account
    mode: 'search',             // 'search' or 'profile'
    sinceDate: '',              // 'YYYY-MM-DD' to slice by month, empty = one pass
    scrollDelayMs: 1800,        // ms between scrolls
    stallScrolls: 3,            // empty scrolls before moving on
    maxScrollsPerSlice: 60,     // cap per search slice (or the profile run)
    delayBetweenSlicesMs: 3000, // pause between monthly searches
    responseTimeoutMs: 20000,   // wait for X's response
    returnWhenDone: true,       // navigate back to the start page at the end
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
  const pad2 = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const fmtInt = (n) => Number(n || 0).toLocaleString();

  function decodeEntities(s) {
    return String(s || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  }

  function safeXUrl(url) {
    return /^https:\/\/(x|twitter)\.com\//.test(String(url || '')) ? String(url) : 'https://x.com/';
  }

  /** One CSV field: always quoted, inner quotes doubled, formula starters neutralised. */
  function csvCell(v) {
    let s = v == null ? '' : String(v);
    if (/^[=+\-@]/.test(s)) s = `'${s}`;
    return `"${s.replace(/"/g, '""')}"`;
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

  function searchPath(query) {
    return `/search?q=${encodeURIComponent(query)}&src=typed_query&f=live`;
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
    // The quoted post's own link sits at the end of the text; it is kept separately.
    const permalink = legacy.quoted_status_permalink && legacy.quoted_status_permalink.expanded;
    if (permalink && !nested) text = text.split(permalink).join('');
    text = decodeEntities(text).trim();
    const rt = !nested && unwrapTweet(legacy.retweeted_status_result && legacy.retweeted_status_result.result);
    const qt = !nested && unwrapTweet(raw.quoted_status_result && raw.quoted_status_result.result);
    const quotedId = legacy.quoted_status_id_str || (qt ? qt.rest_id : '');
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
      quotedRef: quotedId || permalink
        ? { id: quotedId, url: permalink || (quotedId ? `https://x.com/i/status/${quotedId}` : '') }
        : null,
      retweetOf: rt ? parseTweet(rt, true) : null,
      quoted: qt ? parseTweet(qt, true) : null,
    };
  }

  /** The archive record for a quote post, or null when the post is not one. */
  function toQuoteRecord(rec) {
    if (rec.isRetweet || !(rec.quoted || (rec.isQuote && rec.quotedRef))) return null;
    return {
      id: rec.id,
      url: rec.url,
      createdAt: rec.createdAt,
      author: rec.author,
      text: rec.text,
      lang: rec.lang,
      metrics: rec.metrics,
      media: rec.media,
      inReplyTo: rec.inReplyTo,
      quotedStatus: rec.quoted ? 'captured' : 'unavailable',
      quoted: rec.quoted
        ? {
          id: rec.quoted.id, url: rec.quoted.url, createdAt: rec.quoted.createdAt, author: rec.quoted.author,
          text: rec.quoted.text, metrics: rec.quoted.metrics, media: rec.quoted.media,
        }
        : { id: rec.quotedRef.id, url: rec.quotedRef.url },
    };
  }

  // ---------------------------------------------------------------
  // State
  // ---------------------------------------------------------------
  const state = {
    running: false,
    token: 0,
    handle: '',
    startPath: '',
    quotes: new Map(),   // id -> quote record
    seen: new Set(),     // every post id read this run, to tell a growing timeline from a stuck one
    doneSlices: [],      // slice keys finished in month-sliced search mode
  };

  const saved = loadLocal('last', null);
  if (saved && Array.isArray(saved.quotes)) {
    for (const q of saved.quotes) state.quotes.set(q.id, q);
    state.handle = saved.handle || '';
    state.doneSlices = Array.isArray(saved.doneSlices) ? saved.doneSlices : [];
  }

  const COLLECT_OPS = new Set(['SearchTimeline', 'UserTweets', 'UserTweetsAndReplies']);

  function onResponse(r) {
    if (!state.running || !COLLECT_OPS.has(r.op) || !r.json) return;
    const want = state.handle.toLowerCase();
    let added = 0;
    for (const node of collectTweets(r.json, [])) {
      let rec;
      try { rec = parseTweet(node, false); } catch (e) { continue; }
      state.seen.add(rec.id);
      if ((rec.author.handle || '').toLowerCase() !== want) continue;
      const q = toQuoteRecord(rec);
      if (!q) continue;
      const existing = state.quotes.get(q.id);
      if (!existing || (existing.quotedStatus === 'unavailable' && q.quotedStatus === 'captured')) {
        if (!existing) added++;
        state.quotes.set(q.id, q);
      }
    }
    if (added) render();
  }

  function sortedQuotes() {
    return Array.from(state.quotes.values()).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }

  // ---------------------------------------------------------------
  // Run
  // ---------------------------------------------------------------

  /** Month slices [since, until) from sinceDate to tomorrow, newest first. */
  function monthSlices(sinceDate, now) {
    const m = String(sinceDate || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return [];
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const out = [];
    let cur = new Date(+m[1], +m[2] - 1, +m[3]);
    while (cur < end) {
      let next = new Date(cur.getFullYear(), cur.getMonth() + 1, 1);
      if (next > end) next = end;
      out.push({ since: ymd(cur), until: ymd(next) });
      cur = next;
    }
    return out.reverse();
  }

  async function rateLimitPause(token, attempt = 1) {
    const ms = 60000 * attempt;
    log(`Rate limited by X. Waiting ${ms / 1000}s before trying again.`);
    const until = Date.now() + ms;
    while (Date.now() < until && token === state.token) await sleep(1000);
  }

  /** Scroll the current timeline until it stops growing. */
  async function scrollTimeline(token, ops, label) {
    let stalls = 0;
    let backoffs = 0;
    for (let i = 0; i < CONFIG.maxScrollsPerSlice && stalls < CONFIG.stallScrolls; i++) {
      if (token !== state.token) return;
      const before = state.seen.size;
      const next = waitForOp(ops, CONFIG.scrollDelayMs + 3000);
      window.scrollBy(0, Math.max(800, window.innerHeight * 2));
      const got = await next;
      await sleep(jitter(CONFIG.scrollDelayMs, 600));
      if ((got && got.status === 429) || retryButtonVisible()) {
        if (backoffs >= 3) { log(`${label}: X keeps refusing (rate limit). Moving on.`); return; }
        backoffs++;
        await rateLimitPause(token, backoffs);
        continue;
      }
      if (state.seen.size === before) stalls++;
      else stalls = 0;
    }
  }

  async function readSearch(query, label, token) {
    const before = state.quotes.size;
    const wait = waitForOp('SearchTimeline', CONFIG.responseTimeoutMs);
    spaNavigate(searchPath(query));
    const first = await wait;
    if (token !== state.token) return;
    if (!first) log(`${label}: no answer from search within ${CONFIG.responseTimeoutMs / 1000}s.`);
    else if (first.status === 429) await rateLimitPause(token);
    window.scrollTo(0, 0);
    await scrollTimeline(token, 'SearchTimeline', label);
    log(`${label}: ${state.quotes.size - before} new quote post(s), ${state.quotes.size} total.`);
  }

  async function start() {
    if (state.running) return;
    const handle = (CONFIG.handle || handleFromPath() || ownHandle()).replace(/^@/, '');
    if (!/^[A-Za-z0-9_]{1,15}$/.test(handle)) { log('Could not tell which account to use. Set CONFIG.handle.'); return; }
    if (handle.toLowerCase() !== state.handle.toLowerCase()) {
      state.quotes.clear();
      state.doneSlices = [];
    }
    state.handle = handle;
    state.running = true;
    state.seen.clear();
    state.startPath = location.pathname + location.search;
    const token = ++state.token;
    installTap();
    tap.listeners.add(onResponse);
    render();

    if (CONFIG.mode === 'profile') {
      log(`Scrolling @${handle}'s posts for quote posts.`);
      setStatus('Reading the profile...');
      if (location.pathname.toLowerCase() === `/${handle.toLowerCase()}`) {
        // The first page loaded before the tap existed. Step to the Replies tab
        // and back so X sends it again.
        const away = waitForOp('UserTweetsAndReplies', 8000);
        spaNavigate(`/${handle}/with_replies`);
        await away;
        await sleep(jitter(1500, 1000));
      }
      const wait = waitForOp('UserTweets', CONFIG.responseTimeoutMs);
      spaNavigate(`/${handle}`);
      if (!(await wait)) log('X did not resend the first page (it may be cached). Reload, paste again and start to include the newest posts.');
      window.scrollTo(0, 0);
      await scrollTimeline(token, ['UserTweets'], 'Profile');
    } else {
      const base = `from:${handle} filter:quote`;
      const slices = monthSlices(CONFIG.sinceDate, new Date());
      if (slices.length === 0) {
        setStatus('Reading search...');
        await readSearch(base, 'Search', token);
      } else {
        log(`Reading ${slices.length} month(s) of search for @${handle}.`);
        for (const s of slices) {
          if (token !== state.token) break;
          const key = `${handle.toLowerCase()}:${s.since}`;
          if (state.doneSlices.includes(key)) continue;
          setStatus(`Reading ${s.since} to ${s.until}...`);
          await readSearch(`${base} since:${s.since} until:${s.until}`, s.since.slice(0, 7), token);
          if (token !== state.token) break;
          state.doneSlices.push(key);
          persist();
          await sleep(jitter(CONFIG.delayBetweenSlicesMs, 1500));
        }
      }
    }
    if (token === state.token) finish('Done.');
  }

  function finish(msg) {
    state.running = false;
    tap.listeners.delete(onResponse);
    persist();
    setStatus(`${msg} ${state.quotes.size} quote post(s).`);
    log(msg, `${state.quotes.size} quote post(s).`);
    if (CONFIG.returnWhenDone && state.startPath && location.pathname + location.search !== state.startPath) spaNavigate(state.startPath);
    render();
  }

  function stop() {
    if (!state.running) return;
    state.token++;
    finish('Stopped.');
  }

  function persist() {
    saveLocal('last', { handle: state.handle, doneSlices: state.doneSlices, quotes: sortedQuotes().slice(0, 4000) });
  }

  function clearData() {
    state.quotes.clear();
    state.doneSlices = [];
    try { localStorage.removeItem(`xactions.${ID}.last`); } catch (e) { /* storage blocked */ }
    render();
  }

  // ---------------------------------------------------------------
  // Export
  // ---------------------------------------------------------------
  function buildJson() {
    return JSON.stringify({
      script: ID, exportedAt: new Date().toISOString(), handle: state.handle, total: state.quotes.size,
      quotes: sortedQuotes(),
    }, null, 2);
  }

  const CSV_HEADERS = ['id', 'createdAt', 'url', 'text', 'likes', 'reposts', 'replies', 'views', 'quotedStatus',
    'quotedId', 'quotedUrl', 'quotedAuthorHandle', 'quotedAuthorName', 'quotedCreatedAt', 'quotedText', 'quotedLikes', 'quotedViews'];

  function buildCsv(list) {
    const rows = list.map((q) => {
      const o = q.quoted || {};
      const a = o.author || {};
      const om = o.metrics || {};
      return [q.id, q.createdAt, q.url, q.text, q.metrics.likes, q.metrics.reposts, q.metrics.replies, q.metrics.views,
        q.quotedStatus, o.id, o.url, a.handle ? `@${a.handle}` : '', a.name, o.createdAt, o.text, om.likes, om.views]
        .map(csvCell).join(',');
    });
    return [CSV_HEADERS.map(csvCell).join(','), ...rows].join('\r\n');
  }

  const quoteBlock = (text) => String(text || '').split('\n').map((l) => `> ${l}`).join('\n');

  function buildMarkdown(list) {
    const md = [`# Quote posts by @${state.handle}`, '', `Exported ${new Date().toISOString()}. ${list.length} quote post(s).`, ''];
    for (const q of list) {
      md.push(`## ${q.createdAt ? q.createdAt.slice(0, 10) : 'unknown date'}`, '');
      md.push(q.text || '(no comment)', '');
      if (q.quotedStatus === 'captured') {
        const o = q.quoted;
        md.push(quoteBlock(`**${o.author.name || o.author.handle}** (@${o.author.handle}), ${o.createdAt ? o.createdAt.slice(0, 10) : ''}`));
        md.push('>');
        md.push(quoteBlock(o.text || '(media only)'));
        for (const m of o.media || []) md.push(`> ${m.type}: ${m.videoUrl || m.url}`);
        md.push('>', `> [Quoted post](${o.url})`, '');
      } else {
        md.push(`> Quoted post unavailable (deleted, protected or withheld): ${q.quoted.url || q.quoted.id}`, '');
      }
      md.push(`Likes ${fmtInt(q.metrics.likes)} | Reposts ${fmtInt(q.metrics.reposts)} | Replies ${fmtInt(q.metrics.replies)} | Views ${fmtInt(q.metrics.views)} | [Open on X](${q.url})`, '', '---', '');
    }
    return md.join('\n');
  }

  function exportAs(format) {
    if (state.quotes.size === 0) { log('Nothing to export yet.'); return; }
    const list = sortedQuotes();
    if (format === 'csv') download(buildCsv(list), 'csv', 'text/csv;charset=utf-8');
    else if (format === 'markdown' || format === 'md') download(buildMarkdown(list), 'md', 'text/markdown');
    else download(buildJson(), 'json', 'application/json');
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
    .post { background: #192734; border-radius: 9px; padding: 7px 9px; margin-bottom: 6px; white-space: pre-wrap; word-break: break-word; }
    .qt { border-left: 3px solid #38444d; padding-left: 7px; margin-top: 5px; color: #b0bec5; }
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
      h('div', { class: 'hd' }, h('span', { text: '💬 Quote Archive' }), h('span', {},
        h('button', { title: 'Minimize', text: '_', onclick: () => ui.wrap.classList.toggle('min') }),
        h('button', { title: 'Close (data stays in this tab)', text: 'x', onclick: () => destroy() }))),
      h('div', { class: 'bd' },
        ui.status,
        h('div', { class: 'row' },
          h('button', { class: 'btn go', text: 'Start', onclick: () => start() }),
          h('button', { class: 'btn stop', text: 'Stop', onclick: () => stop() }),
          h('button', { class: 'btn', text: 'JSON', onclick: () => exportAs('json') }),
          h('button', { class: 'btn', text: 'CSV', onclick: () => exportAs('csv') }),
          h('button', { class: 'btn', text: 'Markdown', onclick: () => exportAs('markdown') }),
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

  function render() {
    if (!ui.list) return;
    ui.list.replaceChildren();
    const list = sortedQuotes();
    const unavailable = list.filter((q) => q.quotedStatus !== 'captured').length;
    ui.list.append(h('div', { class: 'status', text: `${list.length} quote post(s) captured${unavailable ? `, ${unavailable} with the original unavailable` : ''}. Newest 20 shown.` }));
    for (const q of list.slice(0, 20)) {
      const link = h('a', { target: '_blank', rel: 'noopener', text: 'open' });
      link.href = safeXUrl(q.url);
      const quotedText = q.quotedStatus === 'captured'
        ? `@${q.quoted.author.handle}: ${(q.quoted.text || '(media only)').slice(0, 200)}`
        : 'Quoted post unavailable';
      ui.list.append(h('div', { class: 'post' },
        (q.text || '(no comment)').slice(0, 280),
        h('div', { class: 'qt', text: quotedText }),
        h('div', { class: 'meta' },
          `${q.createdAt ? q.createdAt.slice(0, 10) : ''} | ♥ ${fmtInt(q.metrics.likes)} | 👁 ${fmtInt(q.metrics.views)} | `,
          link)));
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
  render();

  window.XActions[ID] = {
    start,
    stop,
    destroy,
    clear: clearData,
    data: () => sortedQuotes(),
    export: exportAs,
    config: CONFIG,
  };
  console.log(`${TAG} Ready. Press Start in the panel, or run window.XActions.${ID}.start()`);
})();
