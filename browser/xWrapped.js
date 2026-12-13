// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🎁 X Wrapped
 * ============================================================
 *
 * @name        xWrapped.js
 * @description Year in review for any account: walks its posts month by month through search and
 *              builds a summary card plus a downloadable HTML report with top posts, accounts, words and habits.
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
 * 4. Press "Start" in the panel. The script opens `from:<handle> since:... until:...`
 *    searches inside the page, one month (or week) at a time, and reads X's own
 *    SearchTimeline responses, so counts are exact and long posts are complete.
 * 5. When it finishes, the panel shows a summary card. Press "HTML report" for a
 *    shareable self-contained page, or "JSON" for the raw posts and stats.
 *
 * A finished slice is saved, so pressing Start again after a stop picks up where it left off.
 *
 * Console API: window.XActions.xWrapped.start() / .stop() / .stats() / .data() / .export('html'|'json')
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 *
 * handle              Account to review. Empty = the profile in the URL, else your own account.
 * year                Year to review. 0 = the current year.
 * sliceBy             'month' (12 searches) or 'week' (about 53, gets past X's result cap for busy accounts).
 * includeReplies      Count replies as posts.
 * includeReposts      Also ask search for native reposts (they are counted, never ranked).
 * scrollDelayMs       Wait between scrolls inside one slice.
 * stallScrolls        Move on after this many scrolls bring nothing new.
 * maxScrollsPerSlice  Hard cap on scrolls for one slice.
 * delayBetweenSlicesMs Pause between slices (random jitter is added).
 * responseTimeoutMs   How long to wait for X to answer a search.
 * topN                Length of each top list.
 * returnWhenDone      Go back to the starting page when the run ends.
 */
(() => {
  'use strict';

  const ID = 'xWrapped';
  const TAG = '🎁 [XActions xWrapped]';

  const CONFIG = {
    handle: '',                 // empty = profile in the URL, else your own account
    year: 0,                    // 0 = current year
    sliceBy: 'month',           // 'month' or 'week'
    includeReplies: true,       // count replies
    includeReposts: false,      // add include:nativeretweets
    scrollDelayMs: 1800,        // ms between scrolls
    stallScrolls: 3,            // empty scrolls before the next slice
    maxScrollsPerSlice: 40,     // cap per slice
    delayBetweenSlicesMs: 3000, // pause between slices
    responseTimeoutMs: 20000,   // wait for X's search response
    topN: 10,                   // items per top list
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
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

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
  // Stats (pure: takes posts, returns numbers)
  // ---------------------------------------------------------------
  const STOPWORDS = new Set(('the and for are but not you your all any can had her was one our out has have him his how its may new now '
    + 'see two way who did get got let put say she too use that this with from they will would there their what when were which '
    + 'about been into more some than them then these those just like only over also very much such here what\'s it\'s i\'m don\'t '
    + 'can\'t didn\'t doesn\'t isn\'t you\'re that\'s there\'s we\'re they\'re i\'ve i\'ll you\'ll could should because being where why '
    + 'after before again other each most own same both few off once under until while above below between through during '
    + 'yes yeah lol gonna wanna really still even ever every something anything nothing thing things make made going know think '
    + 'want need https http www com amp').split(/\s+/));

  function bump(map, key, by = 1) { map.set(key, (map.get(key) || 0) + by); }
  function topOf(map, n) { return Array.from(map.entries()).sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]))).slice(0, n); }

  function graphemes(text) {
    if (typeof Intl !== 'undefined' && Intl.Segmenter) {
      return Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text), (s) => s.segment);
    }
    return Array.from(text);
  }

  function dayNumber(y, m, d) { return Math.round(Date.UTC(y, m, d) / 86400000); }

  function computeStats(allPosts, handle, year, topN) {
    const me = String(handle || '').toLowerCase();
    const posts = allPosts.filter((p) => p.createdAt && new Date(p.createdAt).getFullYear() === year);
    const own = posts.filter((p) => !p.isRetweet);
    const s = {
      handle, year, generatedAt: new Date().toISOString(),
      total: posts.length, originals: 0, replies: 0, quotes: 0, reposts: posts.length - own.length, withMedia: 0,
      totals: { likes: 0, reposts: 0, replies: 0, quotes: 0, bookmarks: 0, views: 0 },
      byMonth: new Array(12).fill(0), byHour: new Array(24).fill(0), byWeekday: new Array(7).fill(0),
      busiestHour: null, busiestWeekday: null, busiestDay: null, longestStreak: { days: 0, from: null, to: null }, activeDays: 0,
      topByLikes: [], topByViews: [], topByReposts: [],
      repliedTo: [], mentioned: [], words: [], emoji: [], hashtags: [], domains: [],
    };
    const repliedTo = new Map(), mentioned = new Map(), words = new Map(), emoji = new Map();
    const hashtags = new Map(), hashtagLabel = new Map(), domains = new Map(), perDay = new Map();
    for (const p of posts) {
      const d = new Date(p.createdAt);
      s.byMonth[d.getMonth()]++;
      s.byHour[d.getHours()]++;
      s.byWeekday[d.getDay()]++;
      bump(perDay, dayNumber(d.getFullYear(), d.getMonth(), d.getDate()));
    }
    for (const p of own) {
      if (p.inReplyTo) s.replies++;
      else s.originals++;
      if (p.isQuote) s.quotes++;
      if (p.media && p.media.length) s.withMedia++;
      for (const k of Object.keys(s.totals)) s.totals[k] += (p.metrics && p.metrics[k]) || 0;
      if (p.inReplyTo && p.inReplyTo.handle && p.inReplyTo.handle.toLowerCase() !== me) bump(repliedTo, '@' + p.inReplyTo.handle);
      for (const m of p.mentions || []) {
        if (m.replyPrefix || m.handle.toLowerCase() === me) continue;
        bump(mentioned, '@' + m.handle);
      }
      for (const tag of p.hashtags || []) {
        const key = tag.toLowerCase();
        bump(hashtags, key);
        if (!hashtagLabel.has(key)) hashtagLabel.set(key, '#' + tag);
      }
      for (const u of p.urls || []) {
        try {
          const host = new URL(u).hostname.replace(/^www\./, '');
          if (host) bump(domains, host);
        } catch (e) { /* not a URL */ }
      }
      const clean = String(p.text || '').replace(/https?:\/\/\S+/g, ' ').replace(/[@#][\p{L}\p{N}_]+/gu, ' ');
      for (const w of clean.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'’]*/gu) || []) {
        const word = w.replace(/’/g, '\'').replace(/'s$/, '');
        if (word.length < 3 || /^\d+$/.test(word) || STOPWORDS.has(word)) continue;
        bump(words, word);
      }
      for (const g of graphemes(String(p.text || ''))) if (/\p{Extended_Pictographic}/u.test(g)) bump(emoji, g);
    }
    const ranked = (key) => own.slice().sort((a, b) => (b.metrics[key] || 0) - (a.metrics[key] || 0))
      .filter((p) => (p.metrics[key] || 0) > 0).slice(0, topN)
      .map((p) => ({ id: p.id, url: p.url, createdAt: p.createdAt, text: p.text, metrics: p.metrics, isReply: !!p.inReplyTo }));
    s.topByLikes = ranked('likes');
    s.topByViews = ranked('views');
    s.topByReposts = ranked('reposts');
    s.repliedTo = topOf(repliedTo, topN);
    s.mentioned = topOf(mentioned, topN);
    s.words = topOf(words, topN * 2);
    s.emoji = topOf(emoji, topN);
    s.hashtags = topOf(hashtags, topN).map(([k, v]) => [hashtagLabel.get(k) || '#' + k, v]);
    s.domains = topOf(domains, topN);
    const maxIdx = (arr) => (arr.some((v) => v > 0) ? arr.indexOf(Math.max(...arr)) : null);
    const h = maxIdx(s.byHour);
    const wd = maxIdx(s.byWeekday);
    s.busiestHour = h === null ? null : { hour: h, posts: s.byHour[h] };
    s.busiestWeekday = wd === null ? null : { day: DAYS[wd], posts: s.byWeekday[wd] };
    const dayList = Array.from(perDay.keys()).sort((a, b) => a - b);
    s.activeDays = dayList.length;
    const isoDay = (n) => new Date(n * 86400000).toISOString().slice(0, 10);
    if (dayList.length) {
      const top = topOf(perDay, 1)[0];
      s.busiestDay = { date: isoDay(top[0]), posts: top[1] };
      let runStart = dayList[0], best = { days: 1, from: dayList[0], to: dayList[0] };
      for (let i = 1; i < dayList.length; i++) {
        if (dayList[i] !== dayList[i - 1] + 1) runStart = dayList[i];
        const len = dayList[i] - runStart + 1;
        if (len > best.days) best = { days: len, from: runStart, to: dayList[i] };
      }
      s.longestStreak = { days: best.days, from: isoDay(best.from), to: isoDay(best.to) };
    }
    return s;
  }

  // ---------------------------------------------------------------
  // HTML report (every value escaped; one series per chart, so one hue)
  // ---------------------------------------------------------------
  function columnChart(title, labels, values, unit) {
    const max = Math.max(1, ...values);
    const cols = values.map((v, i) => {
      const hgt = Math.round((v / max) * 100);
      const tip = `${labels[i]}: ${fmtInt(v)} ${unit}`;
      return `<div class="col" title="${escapeHtml(tip)}" aria-label="${escapeHtml(tip)}" role="img">`
        + `<div class="bar" style="height:${hgt}%"></div><div class="lab">${escapeHtml(labels[i])}</div></div>`;
    }).join('');
    const rows = values.map((v, i) => `<tr><td>${escapeHtml(labels[i])}</td><td class="n">${fmtInt(v)}</td></tr>`).join('');
    const peak = values.indexOf(Math.max(...values));
    return `<section><h2>${escapeHtml(title)}</h2>`
      + (values.some((v) => v > 0) ? `<p class="sub">Peak: ${escapeHtml(labels[peak])}, ${fmtInt(values[peak])} ${escapeHtml(unit)}</p>` : '')
      + `<div class="chart">${cols}</div>`
      + `<details><summary>Table</summary><table><tr><th>${escapeHtml(title)}</th><th class="n">${escapeHtml(unit)}</th></tr>${rows}</table></details></section>`;
  }

  function listSection(title, pairs, unit) {
    if (!pairs.length) return '';
    const max = Math.max(1, ...pairs.map((p) => p[1]));
    const items = pairs.map(([k, v]) => `<li><span class="k">${escapeHtml(k)}</span>`
      + `<span class="meter"><span style="width:${Math.round((v / max) * 100)}%"></span></span><span class="n">${fmtInt(v)}</span></li>`).join('');
    return `<section><h2>${escapeHtml(title)}</h2><p class="sub">${escapeHtml(unit)}</p><ol class="rank">${items}</ol></section>`;
  }

  function postsSection(title, list, key) {
    if (!list.length) return '';
    const items = list.map((p) => `<li><div class="pt">${escapeHtml(p.text || '(media only)')}</div>`
      + `<div class="pm">${escapeHtml(p.createdAt ? p.createdAt.slice(0, 10) : '')} · <b>${fmtInt(p.metrics[key])}</b> ${escapeHtml(key)}`
      + ` · ${fmtInt(p.metrics.likes)} likes · ${fmtInt(p.metrics.views)} views`
      + ` · <a href="${escapeHtml(safeXUrl(p.url))}" target="_blank" rel="noopener">open</a></div></li>`).join('');
    return `<section><h2>${escapeHtml(title)}</h2><ol class="posts">${items}</ol></section>`;
  }

  function buildHtml(s) {
    const hourLabels = Array.from({ length: 24 }, (_, i) => pad2(i));
    const tile = (label, value) => `<div class="tile"><div class="tv">${escapeHtml(value)}</div><div class="tl">${escapeHtml(label)}</div></div>`;
    return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>@${escapeHtml(s.handle)} on X in ${s.year}</title>
<style>
.viz-root { color-scheme: light; --surface-1: #ffffff; --surface-2: #f4f6f8; --text-primary: #191919; --text-secondary: #666666; --rule: #e3e6ea; --series-1: #257de0; }
@media (prefers-color-scheme: dark) { .viz-root { color-scheme: dark; --surface-1: #191919; --surface-2: #232527; --text-primary: #efefef; --text-secondary: #9c9c9c; --rule: #33363a; --series-1: #338ced; } }
html, body { margin: 0; background: var(--surface-1); }
.viz-root { background: var(--surface-1); color: var(--text-primary); font: 15px/1.5 -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 920px; margin: 0 auto; padding: 32px 20px 60px; }
h1 { font-size: 30px; margin: 0 0 4px; } h2 { font-size: 18px; margin: 0 0 4px; }
.sub { color: var(--text-secondary); margin: 0 0 12px; font-size: 13px; }
section { margin: 36px 0; }
.tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; margin-top: 20px; }
.tile { background: var(--surface-2); border-radius: 12px; padding: 14px; }
.tv { font-size: 24px; font-weight: 700; font-variant-numeric: tabular-nums; } .tl { color: var(--text-secondary); font-size: 13px; }
.chart { display: flex; align-items: flex-end; gap: 2px; height: 180px; border-bottom: 1px solid var(--rule); padding-top: 8px; }
.col { flex: 1; height: 100%; display: flex; flex-direction: column; justify-content: flex-end; align-items: center; position: relative; }
.col .bar { width: 100%; max-width: 24px; background: var(--series-1); border-radius: 4px 4px 0 0; min-height: 0; }
.col:hover .bar { filter: brightness(1.15); }
.col .lab { position: absolute; bottom: -20px; font-size: 11px; color: var(--text-secondary); }
.chart + details { margin-top: 28px; }
details summary { cursor: pointer; color: var(--text-secondary); font-size: 13px; }
table { border-collapse: collapse; margin-top: 6px; font-size: 13px; } td, th { padding: 3px 12px 3px 0; text-align: left; border-bottom: 1px solid var(--rule); }
.n { text-align: right; font-variant-numeric: tabular-nums; }
ol.rank { list-style: none; padding: 0; margin: 0; } ol.rank li { display: grid; grid-template-columns: minmax(120px, 220px) 1fr 70px; gap: 10px; align-items: center; padding: 3px 0; }
.k { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.meter { height: 8px; } .meter span { display: block; height: 8px; background: var(--series-1); border-radius: 0 4px 4px 0; }
ol.posts { padding-left: 22px; } ol.posts li { margin-bottom: 14px; }
.pt { white-space: pre-wrap; word-break: break-word; } .pm { color: var(--text-secondary); font-size: 13px; }
a { color: var(--series-1); }
.grid2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 0 32px; }
footer { color: var(--text-secondary); font-size: 12px; margin-top: 48px; }
</style></head>
<body><main class="viz-root">
<h1>@${escapeHtml(s.handle)} on X in ${s.year}</h1>
<p class="sub">Year in review, built from X's own search results on ${escapeHtml(s.generatedAt.slice(0, 10))}. Times are in the viewer's local time zone at export.</p>
<div class="tiles">
${tile('posts', fmtInt(s.total))}${tile('original posts', fmtInt(s.originals))}${tile('replies', fmtInt(s.replies))}${tile('likes received', fmtInt(s.totals.likes))}
${tile('views', fmtInt(s.totals.views))}${tile('reposts received', fmtInt(s.totals.reposts))}${tile('active days', fmtInt(s.activeDays))}${tile('longest streak (days)', fmtInt(s.longestStreak.days))}
</div>
<p class="sub" style="margin-top:12px">${s.longestStreak.days ? `Longest streak: ${escapeHtml(s.longestStreak.from)} to ${escapeHtml(s.longestStreak.to)}. ` : ''}${s.busiestDay ? `Busiest day: ${escapeHtml(s.busiestDay.date)} (${fmtInt(s.busiestDay.posts)} posts). ` : ''}${s.busiestHour ? `Busiest hour: ${pad2(s.busiestHour.hour)}:00. ` : ''}${s.busiestWeekday ? `Busiest weekday: ${escapeHtml(s.busiestWeekday.day)}.` : ''}</p>
${columnChart('Posts by month', MONTHS, s.byMonth, 'posts')}
<div class="grid2">${columnChart('Posts by hour', hourLabels.map((l, i) => (i % 3 === 0 ? l : '')), s.byHour, 'posts')}${columnChart('Posts by weekday', DAYS, s.byWeekday, 'posts')}</div>
${postsSection('Most liked', s.topByLikes, 'likes')}
${postsSection('Most viewed', s.topByViews, 'views')}
${postsSection('Most reposted', s.topByReposts, 'reposts')}
<div class="grid2">
${listSection('Most replied to', s.repliedTo, 'replies sent')}
${listSection('Most mentioned', s.mentioned, 'mentions, not counting reply prefixes')}
${listSection('Top words', s.words, 'times used')}
${listSection('Top emoji', s.emoji, 'times used')}
${listSection('Top hashtags', s.hashtags, 'times used')}
${listSection('Top link domains', s.domains, 'links')}
</div>
<footer>Made with XActions xWrapped (github.com/nirholas/XActions). Reposts: ${fmtInt(s.reposts)} (counted in totals by month, not ranked).</footer>
</main></body></html>`;
  }

  // ---------------------------------------------------------------
  // State and run
  // ---------------------------------------------------------------
  const state = {
    running: false,
    token: 0,
    handle: '',
    year: 0,
    startPath: '',
    slicesDone: [],
    posts: new Map(),
    sliceFound: 0,
    stats: null,
  };

  const saved = loadLocal('last', null);
  if (saved && Array.isArray(saved.posts)) {
    for (const p of saved.posts) state.posts.set(p.id, p);
    state.handle = saved.handle || '';
    state.year = saved.year || 0;
    state.slicesDone = saved.slicesDone || [];
  }

  function persist() {
    const ok = saveLocal('last', {
      handle: state.handle, year: state.year, slicesDone: state.slicesDone,
      posts: Array.from(state.posts.values()).map((p) => ({ ...p, quoted: p.quoted ? { id: p.quoted.id, url: p.quoted.url } : null, retweetOf: p.retweetOf ? { id: p.retweetOf.id, url: p.retweetOf.url } : null })),
    });
    if (!ok) log('Could not save progress (too large for localStorage). Keep this tab open until the run ends.');
  }

  function onResponse(r) {
    if (!state.running || r.op !== 'SearchTimeline' || !r.json) return;
    const want = state.handle.toLowerCase();
    for (const node of collectTweets(r.json, [])) {
      let rec;
      try { rec = parseTweet(node, false); } catch (e) { continue; }
      if ((rec.author.handle || '').toLowerCase() !== want) continue;
      if (!CONFIG.includeReplies && rec.inReplyTo) continue;
      if (!state.posts.has(rec.id)) {
        state.posts.set(rec.id, rec);
        state.sliceFound++;
      }
    }
    setStatus(`Collected ${state.posts.size} post(s)...`);
  }

  /** [{ key, since, until }] date windows covering the year, with a day of padding at both ends. */
  function buildSlices(year, by) {
    const out = [];
    const now = new Date();
    if (by === 'week') {
      let cur = new Date(year, 0, 0);
      const end = new Date(year + 1, 0, 2);
      while (cur < end && cur <= now) {
        const next = new Date(cur.getFullYear(), cur.getMonth(), cur.getDate() + 7);
        const until = next > end ? end : next;
        out.push({ key: `w${localYmd(cur)}`, since: localYmd(cur), until: localYmd(until) });
        cur = next;
      }
      return out;
    }
    for (let m = 0; m < 12; m++) {
      const since = m === 0 ? new Date(year, 0, 0) : new Date(year, m, 1);
      const until = m === 11 ? new Date(year + 1, 0, 2) : new Date(year, m + 1, 1);
      if (since > now) break;
      out.push({ key: `m${m + 1}`, since: localYmd(since), until: localYmd(until) });
    }
    return out;
  }

  async function rateLimitPause(token, attempt = 1) {
    const ms = 60000 * attempt;
    log(`Rate limited by X. Waiting ${ms / 1000}s before trying again.`);
    const until = Date.now() + ms;
    while (Date.now() < until && token === state.token) await sleep(1000);
  }

  async function readSlice(slice, token) {
    let q = `from:${state.handle} since:${slice.since} until:${slice.until}`;
    if (!CONFIG.includeReplies) q += ' -filter:replies';
    if (CONFIG.includeReposts) q += ' include:nativeretweets';
    state.sliceFound = 0;
    const wait = waitForOp('SearchTimeline', CONFIG.responseTimeoutMs);
    spaNavigate(searchPath(q));
    const first = await wait;
    if (token !== state.token) return false;
    if (!first) log(`${slice.since}: no answer from search in time, moving on.`);
    if (first && first.status === 429) await rateLimitPause(token);
    window.scrollTo(0, 0);
    let stalls = 0;
    let backoffs = 0;
    for (let i = 0; i < CONFIG.maxScrollsPerSlice && stalls < CONFIG.stallScrolls; i++) {
      if (token !== state.token) return false;
      const before = state.posts.size;
      const next = waitForOp('SearchTimeline', CONFIG.scrollDelayMs + 2500);
      window.scrollBy(0, Math.max(800, window.innerHeight * 2));
      const got = await next;
      await sleep(jitter(CONFIG.scrollDelayMs, 600));
      if ((got && got.status === 429) || retryButtonVisible()) {
        if (backoffs >= 3) { log(`${slice.since}: X keeps refusing (rate limit). Stopping the run; press Start later to resume.`); return false; }
        backoffs++;
        await rateLimitPause(token, backoffs);
        continue;
      }
      if (!got && state.posts.size === before) stalls++;
      else stalls = 0;
    }
    log(`${slice.since} to ${slice.until}: ${state.sliceFound} post(s).`);
    return true;
  }

  async function start() {
    if (state.running) return;
    const handle = (CONFIG.handle || handleFromPath() || ownHandle()).replace(/^@/, '');
    if (!/^[A-Za-z0-9_]{1,15}$/.test(handle)) { log('Could not tell which account to use. Set CONFIG.handle.'); return; }
    const year = CONFIG.year || new Date().getFullYear();
    if (handle.toLowerCase() !== state.handle.toLowerCase() || year !== state.year) {
      state.posts.clear();
      state.slicesDone = [];
    }
    state.handle = handle;
    state.year = year;
    state.running = true;
    state.startPath = location.pathname + location.search;
    const token = ++state.token;
    installTap();
    tap.listeners.add(onResponse);
    const slices = buildSlices(year, CONFIG.sliceBy === 'week' ? 'week' : 'month');
    log(`Reviewing @${handle} in ${year}: ${slices.length} slices.`);
    let completed = true;
    for (const slice of slices) {
      if (token !== state.token) { completed = false; break; }
      if (state.slicesDone.includes(slice.key)) continue;
      setStatus(`Reading ${slice.since} to ${slice.until} (${state.posts.size} posts so far)...`);
      const ok = await readSlice(slice, token);
      if (!ok) { completed = false; break; }
      state.slicesDone.push(slice.key);
      persist();
      await sleep(jitter(CONFIG.delayBetweenSlicesMs, 1500));
    }
    if (token === state.token) finish(completed ? 'Done.' : 'Stopped early.');
  }

  function finish(msg) {
    state.running = false;
    tap.listeners.delete(onResponse);
    persist();
    state.stats = computeStats(Array.from(state.posts.values()), state.handle, state.year, CONFIG.topN);
    setStatus(`${msg} ${state.stats.total} post(s) in ${state.year}.`);
    log(msg, `${state.stats.total} post(s) in ${state.year}.`);
    if (CONFIG.returnWhenDone && state.startPath && location.pathname + location.search !== state.startPath) spaNavigate(state.startPath);
    renderCard();
  }

  function stop() {
    if (!state.running) return;
    state.token++;
    finish('Stopped.');
  }

  function currentStats() {
    if (!state.stats || state.running) {
      state.stats = computeStats(Array.from(state.posts.values()), state.handle, state.year || new Date().getFullYear(), CONFIG.topN);
    }
    return state.stats;
  }

  function exportAs(format) {
    if (state.posts.size === 0) { log('Nothing to export yet.'); return; }
    const s = currentStats();
    if (format === 'html') download(buildHtml(s), 'html', 'text/html');
    else download(JSON.stringify({ script: ID, exportedAt: new Date().toISOString(), stats: s, posts: Array.from(state.posts.values()) }, null, 2), 'json', 'application/json');
  }

  function clearData() {
    state.posts.clear();
    state.slicesDone = [];
    state.stats = null;
    try { localStorage.removeItem(`xactions.${ID}.last`); } catch (e) { /* storage blocked */ }
    renderCard();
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
    .card { background: linear-gradient(135deg, #1d3a5c, #192734); border-radius: 12px; padding: 12px; margin-bottom: 8px; }
    .big { font-size: 26px; font-weight: 800; }
    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; margin: 8px 0; }
    .cell { background: rgba(0,0,0,.25); border-radius: 8px; padding: 6px 8px; }
    .cell b { display: block; font-size: 15px; }
    .cell span, .muted { color: #8899a6; font-size: 11px; }
    .top { white-space: pre-wrap; word-break: break-word; margin-top: 6px; }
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
    ui.card = h('div');
    ui.log = h('div', { class: 'log' });
    ui.wrap = h('div', { class: 'wrap' },
      h('div', { class: 'hd' }, h('span', { text: '🎁 X Wrapped' }), h('span', {},
        h('button', { title: 'Minimize', text: '_', onclick: () => ui.wrap.classList.toggle('min') }),
        h('button', { title: 'Close (data stays saved)', text: 'x', onclick: () => destroy() }))),
      h('div', { class: 'bd' },
        ui.status,
        h('div', { class: 'row' },
          h('button', { class: 'btn go', text: 'Start', onclick: () => start() }),
          h('button', { class: 'btn stop', text: 'Stop', onclick: () => stop() }),
          h('button', { class: 'btn', text: 'HTML report', onclick: () => exportAs('html') }),
          h('button', { class: 'btn', text: 'JSON', onclick: () => exportAs('json') }),
          h('button', { class: 'btn', text: 'Clear', onclick: () => clearData() })),
        ui.card,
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

  function renderCard() {
    if (!ui.card) return;
    ui.card.replaceChildren();
    if (state.posts.size === 0) return;
    const s = currentStats();
    const cell = (label, value) => h('div', { class: 'cell' }, h('b', { text: value }), h('span', { text: label }));
    const best = s.topByLikes[0];
    const link = h('a', { target: '_blank', rel: 'noopener', text: 'open', style: 'color:#1d9bf0' });
    if (best) link.href = safeXUrl(best.url);
    const peakMonth = s.byMonth.indexOf(Math.max(...s.byMonth));
    ui.card.append(h('div', { class: 'card' },
      h('div', { class: 'muted', text: `@${s.handle} in ${s.year}` }),
      h('div', { class: 'big', text: `${fmtInt(s.total)} posts` }),
      h('div', { class: 'grid' },
        cell('likes received', fmtInt(s.totals.likes)),
        cell('views', fmtInt(s.totals.views)),
        cell('longest streak', `${s.longestStreak.days} days`),
        cell('busiest month', s.total ? MONTHS[peakMonth] : '-'),
        cell('busiest hour', s.busiestHour ? `${pad2(s.busiestHour.hour)}:00` : '-'),
        cell('busiest weekday', s.busiestWeekday ? s.busiestWeekday.day : '-'),
        cell('most replied to', s.repliedTo[0] ? s.repliedTo[0][0] : '-'),
        cell('top word', s.words[0] ? s.words[0][0] : '-')),
      best ? h('div', {}, h('div', { class: 'muted', text: `Most liked (${fmtInt(best.metrics.likes)} likes) ` }, link),
        h('div', { class: 'top', text: String(best.text || '').slice(0, 280) })) : null));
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
  renderCard();

  window.XActions[ID] = {
    start,
    stop,
    destroy,
    clear: clearData,
    stats: currentStats,
    data: () => Array.from(state.posts.values()),
    export: exportAs,
    config: CONFIG,
  };
  console.log(`${TAG} Ready. Press Start in the panel, or run window.XActions.${ID}.start()`);
})();
