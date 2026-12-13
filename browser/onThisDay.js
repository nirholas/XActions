// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🗓️ On This Day
 * ============================================================
 *
 * @name        onThisDay.js
 * @description Find the posts an account made on today's month and day in every previous year,
 *              listed by year in a panel, with JSON and Markdown export.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com/USERNAME, your own profile or another public profile
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. Press "Start" in the panel. For each past year the script opens a search
 *    `from:<handle> since:<day before> until:<day after>` inside the page (no reload),
 *    reads X's own SearchTimeline responses, and keeps the posts whose local date
 *    matches today's month and day.
 * 5. Export JSON or Markdown from the panel when it finishes. The tab returns to
 *    the page you started on.
 *
 * Console API: window.XActions.onThisDay.start() / .stop() / .data() / .export('json'|'markdown')
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 *
 * handle            Account to look up. Empty = the profile in the URL, else your own account.
 * monthDay          'MM-DD' to look up another day. Empty = today.
 * yearsBack         How many past years to check (never earlier than 2006).
 * includeReplies    Keep replies as well as top-level posts.
 * includeReposts    Ask search for native reposts too (include:nativeretweets).
 * scrollDelayMs     Wait between scrolls inside one year's results.
 * stallScrolls      Stop a year after this many scrolls bring nothing new.
 * maxScrollsPerYear Hard cap on scrolls for one year.
 * delayBetweenYearsMs  Pause between years (random jitter is added).
 * responseTimeoutMs How long to wait for X to answer a search.
 * returnWhenDone    Go back to the starting page when the run ends.
 */
(() => {
  'use strict';

  const ID = 'onThisDay';
  const TAG = '🗓️ [XActions onThisDay]';

  const CONFIG = {
    handle: '',               // empty = profile in the URL, else your own account
    monthDay: '',             // 'MM-DD', empty = today
    yearsBack: 15,            // past years to check
    includeReplies: true,     // keep replies too
    includeReposts: false,    // add include:nativeretweets to the search
    scrollDelayMs: 1800,      // ms between scrolls
    stallScrolls: 3,          // empty scrolls before moving on
    maxScrollsPerYear: 30,    // cap per year
    delayBetweenYearsMs: 3000, // pause between years
    responseTimeoutMs: 20000, // wait for X's search response
    returnWhenDone: true,     // navigate back to the start page at the end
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
  const fmtInt = (n) => Number(n || 0).toLocaleString();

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
      createdAt: (core.created_at || legacy.created_at) ? new Date(core.created_at || legacy.created_at).toISOString() : null,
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
  // State
  // ---------------------------------------------------------------
  const state = {
    running: false,
    token: 0,
    handle: '',
    month: 0,
    day: 0,
    createdYear: 0,
    startPath: '',
    years: {},          // year -> { checked, found }
    posts: new Map(),   // id -> record
    window: null,       // { year, from, to } while a year is being read
  };

  const saved = loadLocal('last', null);
  if (saved && Array.isArray(saved.posts)) {
    for (const p of saved.posts) state.posts.set(p.id, p);
    state.handle = saved.handle || '';
    state.month = saved.month || 0;
    state.day = saved.day || 0;
    state.years = saved.years || {};
  }

  function matchesDay(rec, year) {
    if (!rec.createdAt) return false;
    const d = new Date(rec.createdAt);
    return d.getFullYear() === year && d.getMonth() + 1 === state.month && d.getDate() === state.day;
  }

  function onResponse(r) {
    if (!state.running || r.op !== 'SearchTimeline' || !r.json || !state.window) return;
    const want = state.handle.toLowerCase();
    for (const node of collectTweets(r.json, [])) {
      let rec;
      try { rec = parseTweet(node, false); } catch (e) { continue; }
      if ((rec.author.handle || '').toLowerCase() !== want) continue;
      if (rec.author.createdAt && !state.createdYear) state.createdYear = new Date(rec.author.createdAt).getFullYear();
      if (!CONFIG.includeReplies && rec.inReplyTo) continue;
      if (!matchesDay(rec, state.window.year)) continue;
      if (!state.posts.has(rec.id)) {
        state.posts.set(rec.id, rec);
        state.window.found++;
      }
    }
    render();
  }

  function postsByYear() {
    const groups = new Map();
    const list = Array.from(state.posts.values()).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    for (const p of list) {
      const y = new Date(p.createdAt).getFullYear();
      if (!groups.has(y)) groups.set(y, []);
      groups.get(y).push(p);
    }
    for (const arr of groups.values()) arr.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    return groups;
  }

  // ---------------------------------------------------------------
  // Run
  // ---------------------------------------------------------------
  function parseMonthDay() {
    const m = String(CONFIG.monthDay || '').match(/^(\d{1,2})-(\d{1,2})$/);
    if (m) return { month: +m[1], day: +m[2] };
    const now = new Date();
    return { month: now.getMonth() + 1, day: now.getDate() };
  }

  const isLeap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

  async function readYear(year, token) {
    // A one-day pad on each side absorbs the difference between X's search dates and local time.
    const since = new Date(year, state.month - 1, state.day - 1);
    const until = new Date(year, state.month - 1, state.day + 2);
    let q = `from:${state.handle} since:${localYmd(since)} until:${localYmd(until)}`;
    if (!CONFIG.includeReplies) q += ' -filter:replies';
    if (CONFIG.includeReposts) q += ' include:nativeretweets';
    state.window = { year, found: 0 };
    const wait = waitForOp('SearchTimeline', CONFIG.responseTimeoutMs);
    spaNavigate(searchPath(q));
    const first = await wait;
    if (token !== state.token) return;
    if (!first) log(`${year}: no answer from search within ${CONFIG.responseTimeoutMs / 1000}s, moving on.`);
    if (first && first.status === 429) await rateLimitPause(token);
    window.scrollTo(0, 0);

    let stalls = 0;
    let backoffs = 0;
    for (let i = 0; i < CONFIG.maxScrollsPerYear && stalls < CONFIG.stallScrolls; i++) {
      if (token !== state.token) return;
      const before = state.posts.size;
      const next = waitForOp('SearchTimeline', CONFIG.scrollDelayMs + 2500);
      window.scrollBy(0, Math.max(800, window.innerHeight * 2));
      const got = await next;
      await sleep(jitter(CONFIG.scrollDelayMs, 600));
      if ((got && got.status === 429) || retryButtonVisible()) {
        if (backoffs >= 3) { log(`${year}: X keeps refusing (rate limit). Stopping this year.`); break; }
        backoffs++;
        await rateLimitPause(token, backoffs);
        continue;
      }
      if (!got && state.posts.size === before) stalls++;
      else stalls = 0;
    }
    state.years[year] = { checked: true, found: state.window.found };
    log(`${year}: ${state.window.found} post(s).`);
    state.window = null;
  }

  async function rateLimitPause(token, attempt = 1) {
    const ms = 60000 * attempt;
    log(`Rate limited by X. Waiting ${ms / 1000}s before trying again.`);
    const until = Date.now() + ms;
    while (Date.now() < until && token === state.token) await sleep(1000);
  }

  async function start() {
    if (state.running) return;
    const handle = (CONFIG.handle || handleFromPath() || ownHandle()).replace(/^@/, '');
    if (!/^[A-Za-z0-9_]{1,15}$/.test(handle)) { log('Could not tell which account to use. Set CONFIG.handle.'); return; }
    const md = parseMonthDay();
    if (handle.toLowerCase() !== state.handle.toLowerCase() || md.month !== state.month || md.day !== state.day) {
      state.posts.clear();
      state.years = {};
    }
    state.handle = handle;
    state.month = md.month;
    state.day = md.day;
    state.createdYear = 0;
    state.running = true;
    state.startPath = location.pathname + location.search;
    const token = ++state.token;
    installTap();
    tap.listeners.add(onResponse);
    render();
    log(`Looking up @${handle} on ${pad2(md.month)}-${pad2(md.day)} for the last ${CONFIG.yearsBack} years.`);

    const thisYear = new Date().getFullYear();
    const oldest = Math.max(2006, thisYear - CONFIG.yearsBack);
    for (let y = thisYear - 1; y >= oldest; y--) {
      if (token !== state.token) break;
      if (state.createdYear && y < state.createdYear) { log(`@${handle} joined in ${state.createdYear}. Done.`); break; }
      if (state.month === 2 && state.day === 29 && !isLeap(y)) continue;
      if (state.years[y] && state.years[y].checked) continue;
      setStatus(`Reading ${y}...`);
      await readYear(y, token);
      persist();
      if (token !== state.token) break;
      await sleep(jitter(CONFIG.delayBetweenYearsMs, 1500));
    }
    if (token === state.token) finish('Done.');
  }

  function finish(msg) {
    state.running = false;
    state.window = null;
    tap.listeners.delete(onResponse);
    persist();
    setStatus(`${msg} ${state.posts.size} post(s) found.`);
    log(msg, `${state.posts.size} post(s) found.`);
    if (CONFIG.returnWhenDone && state.startPath && location.pathname + location.search !== state.startPath) spaNavigate(state.startPath);
    render();
  }

  function stop() {
    if (!state.running) return;
    state.token++;
    finish('Stopped.');
  }

  function persist() {
    saveLocal('last', {
      handle: state.handle, month: state.month, day: state.day, years: state.years,
      posts: Array.from(state.posts.values()).slice(0, 3000),
    });
  }

  function clearData() {
    state.posts.clear();
    state.years = {};
    try { localStorage.removeItem(`xactions.${ID}.last`); } catch (e) { /* storage blocked */ }
    render();
  }

  // ---------------------------------------------------------------
  // Export
  // ---------------------------------------------------------------
  function buildJson() {
    return JSON.stringify({
      script: ID, exportedAt: new Date().toISOString(), handle: state.handle,
      monthDay: `${pad2(state.month)}-${pad2(state.day)}`, years: state.years,
      posts: Array.from(state.posts.values()),
    }, null, 2);
  }

  function buildMarkdown() {
    const md = [`# On this day: @${state.handle}, ${pad2(state.month)}-${pad2(state.day)}`, '',
      `Exported ${new Date().toISOString()}. ${state.posts.size} post(s).`, ''];
    for (const [year, posts] of postsByYear()) {
      md.push(`## ${year}`, '');
      for (const p of posts) {
        md.push(`### ${new Date(p.createdAt).toLocaleTimeString()}${p.inReplyTo ? ` (reply to @${p.inReplyTo.handle})` : ''}`, '');
        md.push(p.text.split('\n').map((l) => `> ${l}`).join('\n'), '');
        for (const m of p.media) md.push(`- ${m.type}: ${m.videoUrl || m.url}`);
        if (p.quoted) md.push(`- Quoting @${p.quoted.author.handle}: ${p.quoted.url}`);
        md.push('', `Likes ${fmtInt(p.metrics.likes)} | Reposts ${fmtInt(p.metrics.reposts)} | Replies ${fmtInt(p.metrics.replies)} | Views ${fmtInt(p.metrics.views)}`, '', `[Open on X](${p.url})`, '');
      }
    }
    return md.join('\n');
  }

  function exportAs(format) {
    if (state.posts.size === 0) { log('Nothing to export yet.'); return; }
    if (format === 'markdown' || format === 'md') download(buildMarkdown(), 'md', 'text/markdown');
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
    .year { font-weight: 700; margin: 10px 0 4px; color: #1d9bf0; }
    .post { background: #192734; border-radius: 9px; padding: 7px 9px; margin-bottom: 6px; white-space: pre-wrap; word-break: break-word; }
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
      h('div', { class: 'hd' }, h('span', { text: '🗓️ On This Day' }), h('span', {},
        h('button', { title: 'Minimize', text: '_', onclick: () => ui.wrap.classList.toggle('min') }),
        h('button', { title: 'Close (data stays in this tab)', text: 'x', onclick: () => destroy() }))),
      h('div', { class: 'bd' },
        ui.status,
        h('div', { class: 'row' },
          h('button', { class: 'btn go', text: 'Start', onclick: () => start() }),
          h('button', { class: 'btn stop', text: 'Stop', onclick: () => stop() }),
          h('button', { class: 'btn', text: 'JSON', onclick: () => exportAs('json') }),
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
    const groups = postsByYear();
    if (groups.size === 0) {
      ui.list.append(h('div', { class: 'status', text: state.handle ? 'No posts found yet.' : '' }));
      return;
    }
    for (const [year, posts] of groups) {
      ui.list.append(h('div', { class: 'year', text: `${year} (${state.month ? new Date().getFullYear() - year : ''} years ago)` }));
      for (const p of posts) {
        const link = h('a', { target: '_blank', rel: 'noopener', text: 'open' });
        link.href = safeXUrl(p.url);
        ui.list.append(h('div', { class: 'post' },
          p.text || '(media only)',
          h('div', { class: 'meta' },
            `${new Date(p.createdAt).toLocaleTimeString()} | ♥ ${fmtInt(p.metrics.likes)} | ⟲ ${fmtInt(p.metrics.reposts)} | 👁 ${fmtInt(p.metrics.views)} | `,
            link)));
      }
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
    data: () => Array.from(state.posts.values()),
    export: exportAs,
    config: CONFIG,
  };
  console.log(`${TAG} Ready. Press Start in the panel, or run window.XActions.${ID}.start()`);
})();
