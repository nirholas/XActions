// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 📣 Mentions Archive
 * ============================================================
 *
 * @name        mentionsArchive.js
 * @description Collect every post that mentions an account from X's Latest search, optionally month by month
 *              to get past the result cap, with full text, author and exact metrics in JSON, CSV and Markdown.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com/home
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. Press "Start". The script opens the Latest search for `@<handle>` inside the
 *    page and scrolls it, reading X's own SearchTimeline responses. With
 *    CONFIG.sinceDate set, it runs one search per month from that date to today
 *    (`since:` / `until:`), because one long search stops after a few thousand posts.
 * 5. Export JSON, CSV or Markdown. Finished months are saved, so Start resumes.
 *
 * Console API: window.XActions.mentionsArchive.start() / .stop() / .data() / .export('json'|'csv'|'markdown')
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 *
 * handle            Account whose mentions to collect. Empty = your own account.
 * sinceDate         'YYYY-MM-DD' to slice by month from this date. Empty = one search, newest first.
 * untilDate         'YYYY-MM-DD' end of the range (exclusive). Empty = today.
 * excludeOwnPosts   Leave out the account's own posts (adds -from:<handle>).
 * strictMention     Keep only posts whose mention entities, reply target or text really name the account.
 * maxPosts          Stop after this many mentions (0 = no limit).
 * scrollDelayMs     Wait between scrolls.
 * stallScrolls      Move on after this many scrolls bring nothing new.
 * maxScrollsPerSlice  Hard cap on scrolls per search.
 * delayBetweenSlicesMs  Pause between monthly searches (random jitter is added).
 * responseTimeoutMs How long to wait for X to answer a search.
 * returnWhenDone    Go back to the starting page when the run ends.
 */
(() => {
  'use strict';

  const ID = 'mentionsArchive';
  const TAG = '📣 [XActions mentionsArchive]';

  const CONFIG = {
    handle: '',                 // empty = your own account
    sinceDate: '',              // 'YYYY-MM-DD' to slice by month, empty = single search
    untilDate: '',              // 'YYYY-MM-DD', empty = today
    excludeOwnPosts: true,      // add -from:<handle>
    strictMention: true,        // drop loose search matches
    maxPosts: 0,                // 0 = no limit
    scrollDelayMs: 1800,        // ms between scrolls
    stallScrolls: 3,            // empty scrolls before moving on
    maxScrollsPerSlice: 150,    // cap per search
    delayBetweenSlicesMs: 3000, // pause between months
    responseTimeoutMs: 20000,   // wait for X's search response
    returnWhenDone: true,       // navigate back at the end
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
  const localYmd = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const fmtInt = (n) => Number(n || 0).toLocaleString('en-US');

  function decodeEntities(s) {
    return String(s || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  }

  function safeXUrl(url) {
    return /^https:\/\/(x|twitter)\.com\//.test(String(url || '')) ? String(url) : 'https://x.com/';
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

  // ---------------------------------------------------------------
  // State
  // ---------------------------------------------------------------
  const state = {
    running: false,
    token: 0,
    handle: '',
    rangeKey: '',
    startPath: '',
    slicesDone: [],
    posts: new Map(),
    sliceFound: 0,
  };

  const saved = loadLocal('last', null);
  if (saved && Array.isArray(saved.posts)) {
    state.handle = saved.handle || '';
    state.rangeKey = saved.rangeKey || '';
    state.slicesDone = saved.slicesDone || [];
    for (const p of saved.posts) state.posts.set(p.id, p);
  }

  function persist() {
    const ok = saveLocal('last', {
      handle: state.handle, rangeKey: state.rangeKey, slicesDone: state.slicesDone,
      posts: Array.from(state.posts.values()).map((p) => ({ ...p, retweetOf: null, quoted: p.quoted ? { id: p.quoted.id, url: p.quoted.url, author: p.quoted.author, text: p.quoted.text } : null })),
    });
    if (!ok) log('Could not save progress (too large for localStorage). Export before closing the tab.');
  }

  /** True when the post really names the account (search also matches display names and loose text). */
  function mentionsHandle(rec, handle) {
    const want = handle.toLowerCase();
    if ((rec.mentions || []).some((m) => m.handle.toLowerCase() === want)) return true;
    if (rec.inReplyTo && (rec.inReplyTo.handle || '').toLowerCase() === want) return true;
    return new RegExp(`(^|[^A-Za-z0-9_])@${want}(?![A-Za-z0-9_])`, 'i').test(rec.text || '');
  }

  function onResponse(r) {
    if (!state.running || r.op !== 'SearchTimeline' || !r.json) return;
    const want = state.handle.toLowerCase();
    let added = 0;
    for (const node of collectTweets(r.json, [])) {
      let rec;
      try { rec = parseTweet(node, false); } catch (e) { continue; }
      if (rec.isRetweet) continue;
      if (CONFIG.excludeOwnPosts && (rec.author.handle || '').toLowerCase() === want) continue;
      if (CONFIG.strictMention && !mentionsHandle(rec, state.handle)) continue;
      if (!state.posts.has(rec.id)) {
        state.posts.set(rec.id, rec);
        state.sliceFound++;
        added++;
      }
    }
    if (added) updateView();
  }

  /** Month windows from sinceDate to untilDate (or today), newest first. One open window when sinceDate is empty. */
  function buildSlices(sinceDate, untilDate) {
    const parse = (s) => {
      const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
      return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
    };
    const start = parse(sinceDate);
    const end = parse(untilDate) || (() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1); })();
    if (!start) return [{ key: 'all', since: '', until: parse(untilDate) ? localYmd(end) : '' }];
    const out = [];
    let cur = start;
    while (cur < end) {
      const next = new Date(cur.getFullYear(), cur.getMonth() + 1, 1);
      const until = next < end ? next : end;
      out.push({ key: `${localYmd(cur)}_${localYmd(until)}`, since: localYmd(cur), until: localYmd(until) });
      cur = next;
    }
    return out.reverse();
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

  function capReached() {
    return CONFIG.maxPosts > 0 && state.posts.size >= CONFIG.maxPosts;
  }

  async function readSlice(slice, token) {
    let q = `@${state.handle}`;
    if (CONFIG.excludeOwnPosts) q += ` -from:${state.handle}`;
    if (slice.since) q += ` since:${slice.since}`;
    if (slice.until) q += ` until:${slice.until}`;
    state.sliceFound = 0;
    const wait = waitForOp('SearchTimeline', CONFIG.responseTimeoutMs);
    spaNavigate(searchPath(q));
    const first = await wait;
    if (token !== state.token) return false;
    if (!first) log(`${slice.since || 'search'}: no answer from search in time, moving on.`);
    if (first && first.status === 429) await rateLimitPause(token);
    window.scrollTo(0, 0);
    let stalls = 0;
    let backoffs = 0;
    for (let i = 0; i < CONFIG.maxScrollsPerSlice && stalls < CONFIG.stallScrolls; i++) {
      if (token !== state.token || capReached()) break;
      const before = state.posts.size;
      const next = waitForOp('SearchTimeline', CONFIG.scrollDelayMs + 2500);
      window.scrollBy(0, Math.max(900, window.innerHeight * 2));
      const got = await next;
      await sleep(jitter(CONFIG.scrollDelayMs, 600));
      if ((got && got.status === 429) || retryButtonVisible()) {
        if (backoffs >= 3) { log('X keeps refusing (rate limit). Stopping; press Start later to resume.'); return false; }
        backoffs++;
        await rateLimitPause(token, backoffs);
        continue;
      }
      if (!got && state.posts.size === before) stalls++;
      else stalls = 0;
    }
    log(`${slice.since ? `${slice.since} to ${slice.until}` : 'Search'}: ${state.sliceFound} mention(s).`);
    return token === state.token;
  }

  async function start() {
    if (state.running) return;
    const handle = (CONFIG.handle || ownHandle()).replace(/^@/, '');
    if (!/^[A-Za-z0-9_]{1,15}$/.test(handle)) { log('Could not tell which account to use. Set CONFIG.handle.'); return; }
    const rangeKey = `${CONFIG.sinceDate}|${CONFIG.untilDate}|${CONFIG.excludeOwnPosts}`;
    if (handle.toLowerCase() !== state.handle.toLowerCase()) state.posts.clear();
    if (handle.toLowerCase() !== state.handle.toLowerCase() || rangeKey !== state.rangeKey) state.slicesDone = [];
    state.handle = handle;
    state.rangeKey = rangeKey;
    state.running = true;
    state.startPath = location.pathname + location.search;
    const token = ++state.token;
    installTap();
    tap.listeners.add(onResponse);
    const slices = buildSlices(CONFIG.sinceDate, CONFIG.untilDate);
    log(`Collecting mentions of @${handle} in ${slices.length} search(es).`);
    let completed = true;
    for (const slice of slices) {
      if (token !== state.token) { completed = false; break; }
      if (capReached()) { log(`Reached ${CONFIG.maxPosts} mentions.`); break; }
      if (slice.key !== 'all' && state.slicesDone.includes(slice.key)) continue;
      setStatus(`Searching ${slice.since ? `${slice.since} to ${slice.until}` : 'all time'} (${state.posts.size} so far)...`);
      const ok = await readSlice(slice, token);
      if (!ok) { completed = false; break; }
      if (slice.key !== 'all') state.slicesDone.push(slice.key);
      persist();
      if (slices.length > 1) await sleep(jitter(CONFIG.delayBetweenSlicesMs, 1500));
    }
    if (token === state.token) finish(completed ? 'Done.' : 'Stopped early.');
  }

  function finish(msg) {
    state.running = false;
    tap.listeners.delete(onResponse);
    persist();
    setStatus(`${msg} ${state.posts.size} mention(s).`);
    log(msg, `${state.posts.size} mention(s).`);
    if (CONFIG.returnWhenDone && state.startPath && location.pathname + location.search !== state.startPath) spaNavigate(state.startPath);
    updateView();
  }

  function stop() {
    if (!state.running) return;
    state.token++;
    finish('Stopped.');
  }

  // ---------------------------------------------------------------
  // Export
  // ---------------------------------------------------------------
  function sortedPosts() {
    return Array.from(state.posts.values()).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }

  function csvCell(v) {
    let s = v == null ? '' : String(v);
    if (/^[=+\-@]/.test(s)) s = `'${s}`;
    return `"${s.replace(/"/g, '""')}"`;
  }

  function buildCsv() {
    const head = ['id', 'date', 'author_handle', 'author_name', 'author_followers', 'author_verified', 'text', 'url', 'likes', 'reposts',
      'replies', 'quotes', 'bookmarks', 'views', 'is_reply', 'reply_to_handle', 'is_quote', 'quoted_url', 'lang', 'media_urls', 'links'];
    const lines = [head.map(csvCell).join(',')];
    for (const p of sortedPosts()) {
      lines.push([p.id, p.createdAt, p.author.handle, p.author.name, p.author.followers, p.author.verified, p.text, p.url,
        p.metrics.likes, p.metrics.reposts, p.metrics.replies, p.metrics.quotes, p.metrics.bookmarks, p.metrics.views,
        !!p.inReplyTo, p.inReplyTo ? p.inReplyTo.handle : '', p.isQuote, p.quoted ? p.quoted.url : '', p.lang,
        (p.media || []).map((m) => m.videoUrl || m.url).join(' '), (p.urls || []).join(' ')].map(csvCell).join(','));
    }
    return lines.join('\r\n');
  }

  function buildMarkdown() {
    const list = sortedPosts();
    const md = [`# Mentions of @${state.handle}`, '', `Exported ${new Date().toISOString()}. ${list.length} posts.`, ''];
    for (const p of list) {
      md.push(`## @${p.author.handle} (${p.author.name}), ${p.createdAt || ''}`, '');
      md.push(String(p.text || '').split('\n').map((l) => `> ${l}`).join('\n'), '');
      if (p.quoted) md.push(`Quoting @${p.quoted.author.handle}: ${p.quoted.url}`, '');
      for (const m of p.media || []) md.push(`- ${m.type}: ${m.videoUrl || m.url}`);
      md.push(`Likes ${fmtInt(p.metrics.likes)} | Reposts ${fmtInt(p.metrics.reposts)} | Replies ${fmtInt(p.metrics.replies)} | Views ${fmtInt(p.metrics.views)} | [open](${p.url})`, '', '---', '');
    }
    return md.join('\n');
  }

  function exportAs(format) {
    if (!state.posts.size) { log('Nothing to export yet.'); return; }
    if (format === 'csv') download(buildCsv(), 'csv', 'text/csv');
    else if (format === 'markdown' || format === 'md') download(buildMarkdown(), 'md', 'text/markdown');
    else download(JSON.stringify({ script: ID, exportedAt: new Date().toISOString(), handle: state.handle, range: { since: CONFIG.sinceDate, until: CONFIG.untilDate }, posts: sortedPosts() }, null, 2), 'json', 'application/json');
  }

  function clearData() {
    state.posts.clear();
    state.slicesDone = [];
    try { localStorage.removeItem(`xactions.${ID}.last`); } catch (e) { /* storage blocked */ }
    updateView();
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

    .big { font-size: 22px; font-weight: 800; margin-bottom: 6px; }
    .post { background: #192734; border-radius: 9px; padding: 7px 9px; margin-bottom: 6px; white-space: pre-wrap; word-break: break-word; }
    .meta { color: #8899a6; font-size: 11px; margin-top: 4px; }
    .meta a { color: #1d9bf0; text-decoration: none; }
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
    ui.count = h('div', { class: 'big', text: '0 mentions' });
    ui.list = h('div');
    ui.log = h('div', { class: 'log' });
    ui.wrap = h('div', { class: 'wrap' },
      h('div', { class: 'hd' }, h('span', { text: '📣 Mentions Archive' }), h('span', {},
        h('button', { title: 'Minimize', text: '_', onclick: () => ui.wrap.classList.toggle('min') }),
        h('button', { title: 'Close (data stays saved)', text: 'x', onclick: () => destroy() }))),
      h('div', { class: 'bd' },
        ui.status,
        ui.count,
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

  function updateView() {
    if (!ui.count) return;
    ui.count.textContent = `${fmtInt(state.posts.size)} mention${state.posts.size === 1 ? '' : 's'}`;
    ui.list.replaceChildren();
    for (const p of sortedPosts().slice(0, 5)) {
      const link = h('a', { target: '_blank', rel: 'noopener', text: 'open' });
      link.href = safeXUrl(p.url);
      ui.list.append(h('div', { class: 'post' }, `@${p.author.handle}: ${String(p.text || '').slice(0, 220)}`,
        h('div', { class: 'meta' }, `${String(p.createdAt || '').slice(0, 10)} | ♥ ${fmtInt(p.metrics.likes)} | 👁 ${fmtInt(p.metrics.views)} | `, link)));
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
  updateView();

  window.XActions[ID] = {
    start,
    stop,
    destroy,
    clear: clearData,
    data: sortedPosts,
    export: exportAs,
    config: CONFIG,
  };
  console.log(`${TAG} Ready. Press Start in the panel, or run window.XActions.${ID}.start()`);
})();
