// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🗂️ Bookmarks to Obsidian
 * ============================================================
 *
 * @name        bookmarksToObsidian.js
 * @description Export your X bookmarks as an Obsidian-ready ZIP with one Markdown note per bookmark,
 *              YAML frontmatter, full text and media links, plus a single-file Markdown and JSON option.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com/i/bookmarks
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. Press "Start". The script reopens Bookmarks inside the page (no full reload) and
 *    scrolls to the end, reading X's own Bookmarks responses, so long posts are complete
 *    and counts are exact.
 * 5. Press "ZIP for Obsidian" and unzip the file into your vault. You get a folder
 *    "X Bookmarks" with one note per bookmark (frontmatter: author, date, url, tags
 *    from hashtags), an index note linking them all, and bookmarks.json.
 *    "One .md" gives every note in a single file separated by `---`; "JSON" gives raw data.
 *
 * The ZIP is written in the page by a small built-in writer (stored, no compression),
 * so nothing is sent anywhere.
 *
 * Console API: window.XActions.bookmarksToObsidian.start() / .stop() / .data() / .export('zip'|'markdown'|'json')
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 *
 * folderName       Folder inside the ZIP (and the vault).
 * baseTags         Tags added to every note, besides the post's hashtags.
 * embedImages      Write photos as ![](url) embeds (Obsidian shows them while online). false = plain links.
 * maxBookmarks     Stop after this many bookmarks (0 = all).
 * scrollDelayMs    Wait between scrolls.
 * stallScrolls     Stop after this many scrolls bring nothing new.
 * maxScrolls       Hard cap on scrolls.
 * responseTimeoutMs  How long to wait for X to answer.
 */
(() => {
  'use strict';

  const ID = 'bookmarksToObsidian';
  const TAG = '🗂️ [XActions bookmarksToObsidian]';

  const CONFIG = {
    folderName: 'X Bookmarks',  // folder inside the ZIP
    baseTags: ['x-bookmark'],   // tags on every note
    embedImages: true,          // ![](url) for photos
    maxBookmarks: 0,            // 0 = all
    scrollDelayMs: 1800,        // ms between scrolls
    stallScrolls: 4,            // empty scrolls before stopping
    maxScrolls: 1000,           // hard cap
    responseTimeoutMs: 15000,   // wait for X's answer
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
  // Tiny ZIP writer: STORE method (no compression), CRC32, UTF-8 names
  // ---------------------------------------------------------------
  const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  /**
   * @param {Array<{name: string, data: string|Uint8Array}>} files
   * @param {Date} [when]
   * @returns {Uint8Array} the whole archive
   */
  function buildZip(files, when = new Date()) {
    const enc = new TextEncoder();
    const dosTime = (when.getHours() << 11) | (when.getMinutes() << 5) | (Math.floor(when.getSeconds() / 2));
    const dosDate = ((Math.max(1980, when.getFullYear()) - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate();
    const locals = [];
    const centrals = [];
    let offset = 0;
    for (const f of files) {
      const name = enc.encode(f.name);
      const data = typeof f.data === 'string' ? enc.encode(f.data) : f.data;
      const crc = crc32(data);
      const local = new Uint8Array(30 + name.length);
      const lv = new DataView(local.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 10, true);        // version needed
      lv.setUint16(6, 0x0800, true);    // flag: UTF-8 names
      lv.setUint16(8, 0, true);         // method: store
      lv.setUint16(10, dosTime, true);
      lv.setUint16(12, dosDate, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, data.length, true);
      lv.setUint32(22, data.length, true);
      lv.setUint16(26, name.length, true);
      lv.setUint16(28, 0, true);
      local.set(name, 30);
      const central = new Uint8Array(46 + name.length);
      const cv = new DataView(central.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);        // made by
      cv.setUint16(6, 10, true);        // version needed
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, dosTime, true);
      cv.setUint16(14, dosDate, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, data.length, true);
      cv.setUint32(24, data.length, true);
      cv.setUint16(28, name.length, true);
      cv.setUint16(30, 0, true);        // extra length
      cv.setUint16(32, 0, true);        // comment length
      cv.setUint16(34, 0, true);        // disk number
      cv.setUint16(36, 0, true);        // internal attributes
      cv.setUint32(38, 0, true);        // external attributes
      cv.setUint32(42, offset, true);   // local header offset
      central.set(name, 46);
      locals.push(local, data);
      centrals.push(central);
      offset += local.length + data.length;
    }
    const centralSize = centrals.reduce((n, c) => n + c.length, 0);
    const end = new Uint8Array(22);
    const ev = new DataView(end.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, files.length, true);
    ev.setUint16(10, files.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);
    const out = new Uint8Array(offset + centralSize + end.length);
    let pos = 0;
    for (const part of [...locals, ...centrals, end]) { out.set(part, pos); pos += part.length; }
    return out;
  }

  // ---------------------------------------------------------------
  // Notes
  // ---------------------------------------------------------------
  /** A YAML scalar: JSON strings are valid YAML double-quoted scalars. */
  const yaml = (v) => JSON.stringify(v == null ? '' : v);

  function tagName(s) {
    return String(s || '').replace(/^#/, '').replace(/[^\p{L}\p{N}_/-]/gu, '').replace(/^\d+$/, '');
  }

  function fileSafe(s) {
    return String(s || '').replace(/[\\/:*?"<>|#^[\]]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  }

  function noteFileName(b) {
    const date = b.createdAt ? b.createdAt.slice(0, 10) : 'undated';
    return fileSafe(`${date} @${b.author.handle} ${b.id}`) + '.md';
  }

  function photoUrl(m) {
    const u = String(m.url || '');
    const ext = (u.match(/\.(jpg|jpeg|png|webp|gif)$/i) || [])[1];
    return ext ? `${u.replace(/\.[a-z]+$/i, '')}?format=${ext.toLowerCase()}&name=large` : u;
  }

  function noteFor(b) {
    const tags = Array.from(new Set([...CONFIG.baseTags.map(tagName), ...(b.hashtags || []).map(tagName)].filter(Boolean)));
    const firstLine = String(b.text || '').split('\n')[0].slice(0, 80) || '(media only)';
    const fm = ['---',
      `id: ${yaml(b.id)}`,
      `author: ${yaml('@' + b.author.handle)}`,
      `author_name: ${yaml(b.author.name)}`,
      `date: ${yaml(b.createdAt || '')}`,
      `url: ${yaml(b.url)}`,
      `tags: [${tags.map(yaml).join(', ')}]`,
      `likes: ${b.metrics.likes}`,
      `reposts: ${b.metrics.reposts}`,
      `views: ${b.metrics.views}`,
      `lang: ${yaml(b.lang)}`,
      `media: [${(b.media || []).map((m) => yaml(m.videoUrl || photoUrl(m))).join(', ')}]`,
      `links: [${(b.urls || []).map(yaml).join(', ')}]`,
      `saved_with: ${yaml('XActions ' + ID)}`,
      '---', ''];
    const body = [`# @${b.author.handle}: ${firstLine.replace(/[#[\]]/g, '')}`, '', b.text || '', ''];
    for (const m of b.media || []) {
      if (m.type === 'photo') body.push(CONFIG.embedImages ? `![${(m.alt || 'image').replace(/[[\]\n]/g, ' ')}](${photoUrl(m)})` : `- [image](${photoUrl(m)})`);
      else body.push(`- [${m.type === 'animated_gif' ? 'GIF' : 'Video'}](${m.videoUrl || m.url})${m.videoUrl ? ` (poster: ${m.url})` : ''}`);
    }
    if ((b.media || []).length) body.push('');
    if (b.quoted) {
      body.push(`> [!quote] Quoting @${b.quoted.author.handle}`);
      for (const line of String(b.quoted.text || '').split('\n')) body.push(`> ${line}`);
      body.push(`> ${b.quoted.url}`, '');
    }
    if (b.inReplyTo) body.push(`Reply to @${b.inReplyTo.handle}: https://x.com/i/status/${b.inReplyTo.id}`, '');
    body.push(`[Open on X](${b.url})`, '');
    return fm.join('\n') + body.join('\n');
  }

  function indexNote(list, names) {
    const lines = ['---', `title: ${yaml('X Bookmarks')}`, `exported: ${yaml(new Date().toISOString())}`, `count: ${list.length}`, '---', '',
      '# X Bookmarks', '', `${list.length} bookmarks exported ${new Date().toISOString().slice(0, 10)}.`, ''];
    list.forEach((b, i) => {
      const preview = String(b.text || '').replace(/\s+/g, ' ').slice(0, 90).replace(/[[\]|]/g, ' ');
      lines.push(`- [[${names[i].replace(/\.md$/, '')}]] ${preview}`);
    });
    return lines.join('\n') + '\n';
  }

  // ---------------------------------------------------------------
  // State and run
  // ---------------------------------------------------------------
  const state = { running: false, token: 0, startPath: '', items: new Map(), order: 0 };

  const saved = loadLocal('last', null);
  if (saved && Array.isArray(saved.items)) for (const b of saved.items) state.items.set(b.id, b);

  function persist() {
    const list = sortedItems();
    if (!saveLocal('last', { items: list })) {
      if (!saveLocal('last', { items: list.slice(0, 1500) })) log('Could not save to localStorage. Export before closing the tab.');
    }
  }

  function sortedItems() {
    // Bookmarks come newest-saved first; keep that order (X does not send the save date).
    return Array.from(state.items.values()).sort((a, b) => (a.order || 0) - (b.order || 0));
  }

  function onResponse(r) {
    if (!state.running || !r.json || !/^Bookmark/.test(r.op)) return;
    let added = 0;
    for (const node of collectTweets(r.json, [])) {
      let rec;
      try { rec = parseTweet(node, false); } catch (e) { continue; }
      const existing = state.items.get(rec.id);
      if (existing && existing.source !== 'dom') continue;
      rec.order = existing ? existing.order : ++state.order;
      rec.source = 'graphql';
      state.items.set(rec.id, rec);
      if (!existing) added++;
    }
    if (added) updateView();
  }

  /** Bookmarks already on screen when X answers from its cache (approximate; replaced by response data when seen). */
  function domSweep() {
    let added = 0;
    for (const art of document.querySelectorAll('article[data-testid="tweet"]')) {
      try {
        const timeEl = art.querySelector('time');
        const link = timeEl && timeEl.closest('a[href*="/status/"]');
        const m = link && link.getAttribute('href').match(/^\/([^/]+)\/status\/(\d+)/);
        if (!m || state.items.has(m[2])) continue;
        const textEl = art.querySelector('[data-testid="tweetText"]');
        const text = textEl ? textEl.innerText : '';
        state.items.set(m[2], {
          id: m[2], url: `https://x.com/${m[1]}/status/${m[2]}`, createdAt: timeEl.getAttribute('datetime'),
          author: { id: '', handle: m[1], name: '' }, text, lang: '', inReplyTo: null,
          metrics: { likes: 0, reposts: 0, replies: 0, quotes: 0, bookmarks: 0, views: 0 },
          media: Array.from(art.querySelectorAll('img[src*="pbs.twimg.com/media/"]')).map((img) => ({ type: 'photo', url: img.src.replace(/\?.*$/, '.jpg'), alt: img.alt || '' })),
          hashtags: (text.match(/#[\p{L}\p{N}_]+/gu) || []).map((t) => t.slice(1)), urls: [], quoted: null,
          order: ++state.order, source: 'dom',
        });
        added++;
      } catch (e) { /* skip this article */ }
    }
    if (added) updateView();
  }

  async function rateLimitPause(token, attempt = 1) {
    const ms = 60000 * attempt;
    log(`Rate limited by X. Waiting ${ms / 1000}s before trying again.`);
    const until = Date.now() + ms;
    while (Date.now() < until && token === state.token) await sleep(1000);
  }

  async function start() {
    if (state.running) return;
    if (!/^\/i\/bookmarks/.test(location.pathname)) { log('Open x.com/i/bookmarks first.'); return; }
    state.running = true;
    state.startPath = location.pathname + location.search;
    state.items.clear();
    state.order = 0;
    const token = ++state.token;
    installTap();
    tap.listeners.add(onResponse);
    setStatus('Reopening Bookmarks so X sends the first page again...');
    const away = waitForOp(['HomeTimeline', 'HomeLatestTimeline'], 8000);
    spaNavigate('/home');
    await away;
    await sleep(jitter(1000, 800));
    const back = waitForOp(['Bookmarks', 'BookmarkFolderTimeline', 'BookmarkSearchTimeline'], CONFIG.responseTimeoutMs);
    spaNavigate(state.startPath);
    if (!(await back)) log('X served Bookmarks from its cache; the posts on screen are read from the page.');
    await sleep(1500);
    domSweep();
    window.scrollTo(0, 0);

    let stalls = 0;
    let backoffs = 0;
    for (let i = 0; i < CONFIG.maxScrolls && stalls < CONFIG.stallScrolls; i++) {
      if (token !== state.token) return;
      if (CONFIG.maxBookmarks > 0 && state.items.size >= CONFIG.maxBookmarks) { log(`Reached ${CONFIG.maxBookmarks} bookmarks.`); break; }
      const before = state.items.size;
      const next = waitForOp(['Bookmarks', 'BookmarkFolderTimeline', 'BookmarkSearchTimeline'], CONFIG.scrollDelayMs + 3000);
      window.scrollBy(0, Math.max(900, window.innerHeight * 2));
      const got = await next;
      await sleep(jitter(CONFIG.scrollDelayMs, 600));
      domSweep();
      if ((got && got.status === 429) || retryButtonVisible()) {
        if (backoffs >= 3) { log('X keeps refusing (rate limit). Stopping; export what you have or try later.'); break; }
        backoffs++;
        await rateLimitPause(token, backoffs);
        continue;
      }
      if (!got && state.items.size === before) stalls++;
      else stalls = 0;
      setStatus(`Collected ${state.items.size} bookmark(s)...`);
    }
    if (token === state.token) finish('Done.');
  }

  function finish(msg) {
    state.running = false;
    tap.listeners.delete(onResponse);
    persist();
    const approx = sortedItems().filter((b) => b.source === 'dom').length;
    setStatus(`${msg} ${state.items.size} bookmark(s)${approx ? `, ${approx} read from the page only` : ''}.`);
    log(msg, `${state.items.size} bookmark(s).`);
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
  function uniqueNames(list) {
    const used = new Set();
    return list.map((b) => {
      let name = noteFileName(b);
      for (let n = 2; used.has(name.toLowerCase()); n++) name = noteFileName(b).replace(/\.md$/, ` ${n}.md`);
      used.add(name.toLowerCase());
      return name;
    });
  }

  function buildZipFiles() {
    const list = sortedItems();
    const names = uniqueNames(list);
    const folder = fileSafe(CONFIG.folderName) || 'X Bookmarks';
    const files = list.map((b, i) => ({ name: `${folder}/${names[i]}`, data: noteFor(b) }));
    files.push({ name: `${folder}/_index.md`, data: indexNote(list, names) });
    files.push({ name: `${folder}/bookmarks.json`, data: JSON.stringify({ script: ID, exportedAt: new Date().toISOString(), bookmarks: list }, null, 2) });
    return files;
  }

  function exportAs(format) {
    if (!state.items.size) { log('Nothing to export yet.'); return; }
    if (format === 'zip') {
      download(new Blob([buildZip(buildZipFiles())], { type: 'application/zip' }), 'zip', 'application/zip');
    } else if (format === 'markdown' || format === 'md') {
      download(sortedItems().map(noteFor).join('\n\n'), 'md', 'text/markdown');
    } else {
      download(JSON.stringify({ script: ID, exportedAt: new Date().toISOString(), bookmarks: sortedItems() }, null, 2), 'json', 'application/json');
    }
  }

  function clearData() {
    state.items.clear();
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
    .preview { background: #192734; border-radius: 9px; padding: 7px 9px; white-space: pre-wrap; word-break: break-word; color: #8899a6; max-height: 110px; overflow: hidden; }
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
    ui.count = h('div', { class: 'big', text: '0 bookmarks' });
    ui.preview = h('div', { class: 'preview', text: 'Nothing collected yet.' });
    ui.log = h('div', { class: 'log' });
    ui.wrap = h('div', { class: 'wrap' },
      h('div', { class: 'hd' }, h('span', { text: '🗂️ Bookmarks to Obsidian' }), h('span', {},
        h('button', { title: 'Minimize', text: '_', onclick: () => ui.wrap.classList.toggle('min') }),
        h('button', { title: 'Close (data stays saved)', text: 'x', onclick: () => destroy() }))),
      h('div', { class: 'bd' },
        ui.status,
        ui.count,
        h('div', { class: 'row' },
          h('button', { class: 'btn go', text: 'Start', onclick: () => start() }),
          h('button', { class: 'btn stop', text: 'Stop', onclick: () => stop() }),
          h('button', { class: 'btn', text: 'Clear', onclick: () => clearData() })),
        h('div', { class: 'row' },
          h('button', { class: 'btn go', text: 'ZIP for Obsidian', onclick: () => exportAs('zip') }),
          h('button', { class: 'btn', text: 'One .md', onclick: () => exportAs('markdown') }),
          h('button', { class: 'btn', text: 'JSON', onclick: () => exportAs('json') })),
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

  function updateView() {
    if (!ui.count) return;
    ui.count.textContent = `${fmtInt(state.items.size)} bookmark${state.items.size === 1 ? '' : 's'}`;
    const list = sortedItems();
    const last = list[list.length - 1];
    if (last) ui.preview.textContent = `@${last.author.handle}: ${String(last.text || '(media only)').slice(0, 220)}`;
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
    data: sortedItems,
    export: exportAs,
    config: CONFIG,
  };
  console.log(`${TAG} Ready. Press Start in the panel, or run window.XActions.${ID}.start()`);
})();
