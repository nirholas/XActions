// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🖼️ Likes Gallery
 * ============================================================
 *
 * @name        likesGallery.js
 * @description Collect the photos, GIFs and videos from the posts you liked and save them as one
 *              offline HTML gallery with a lightbox, author filter, search and links to each post.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com/USERNAME/likes (your own Likes tab)
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. Press "Start". The script scrolls your Likes and reads X's own Likes
 *    responses, so it gets full-size image links and the best MP4 for videos.
 *    Posts already on screen are picked up from the page as a fallback.
 * 5. Press "HTML gallery" to download a single .html file. Open it in any
 *    browser: images load from pbs.twimg.com, videos link to their MP4 file.
 *    "JSON" downloads the raw list.
 *
 * Console API: window.XActions.likesGallery.start() / .stop() / .data() / .export('html'|'json')
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 *
 * maxScrolls        Hard cap on scrolls.
 * stallScrolls      Stop after this many scrolls bring nothing new.
 * scrollDelayMs     Wait between scrolls.
 * maxPosts          Stop after this many liked posts with media (0 = no limit).
 * includeVideos     Keep videos and GIFs (poster image plus MP4 link).
 * responseTimeoutMs How long to wait for X to answer after a scroll.
 * galleryTitle      Title shown at the top of the HTML gallery.
 */
(() => {
  'use strict';

  const ID = 'likesGallery';
  const TAG = '🖼️ [XActions likesGallery]';

  const CONFIG = {
    maxScrolls: 400,          // cap on scrolls
    stallScrolls: 4,          // empty scrolls before stopping
    scrollDelayMs: 1800,      // ms between scrolls
    maxPosts: 0,              // stop after N posts with media (0 = no limit)
    includeVideos: true,      // keep videos and GIFs
    responseTimeoutMs: 5000,  // wait for X's response after a scroll
    galleryTitle: 'My liked media', // heading of the HTML gallery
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

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function decodeEntities(s) {
    return String(s || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  }

  /** The URL when it is https on one of `hosts`, else ''. */
  function allowedUrl(url, hosts) {
    try {
      const u = new URL(String(url || ''));
      return u.protocol === 'https:' && hosts.includes(u.hostname) ? u.href : '';
    } catch (e) {
      return '';
    }
  }

  /**
   * Thumbnail and full-size links for a pbs.twimg.com image.
   * https://pbs.twimg.com/media/ABC.jpg -> https://pbs.twimg.com/media/ABC?format=jpg&name=large
   */
  function imageSizes(url) {
    const m = String(url || '').match(/^(https:\/\/pbs\.twimg\.com\/[^?#]+?)\.(jpe?g|png|webp|gif)(?:[?#].*)?$/i);
    if (!m) {
      const ok = allowedUrl(url, ['pbs.twimg.com']);
      return { full: ok, thumb: ok };
    }
    const fmt = m[2].toLowerCase() === 'jpeg' ? 'jpg' : m[2].toLowerCase();
    return { full: `${m[1]}?format=${fmt}&name=large`, thumb: `${m[1]}?format=${fmt}&name=small` };
  }

  /** JSON that is safe inside a <script type="application/json"> element. */
  function jsonForScript(value) {
    return JSON.stringify(value)
      .replace(/</g, '\\u003c')
      .replace(/>/g, '\\u003e')
      .replace(/&/g, '\\u0026')
      .replace(/\u2028/g, '\\u2028')
      .replace(/\u2029/g, '\\u2029');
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

  /** Every Tweet node in a payload, skipping ads. */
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
    return { id: u.rest_id || '', handle: core.screen_name || legacy.screen_name || '', name: core.name || legacy.name || '' };
  }

  /** The gallery entry for a liked post, or null when it has no media we keep. */
  function postFromTweet(raw) {
    const legacy = raw.legacy || {};
    const author = parseUser(raw.core && raw.core.user_results);
    const note = raw.note_tweet && raw.note_tweet.note_tweet_results && raw.note_tweet.note_tweet_results.result;
    const ents = legacy.entities || {};
    let text = (note && note.text) || legacy.full_text || '';
    for (const u of [].concat(ents.urls || [], (note && note.entity_set && note.entity_set.urls) || [])) {
      if (u.url && u.expanded_url) text = text.split(u.url).join(u.expanded_url);
    }
    const list = (legacy.extended_entities && legacy.extended_entities.media) || ents.media || [];
    for (const m of list) if (m.url) text = text.split(m.url).join('');
    const media = [];
    for (const m of list) {
      const sizes = imageSizes(m.media_url_https);
      if (!sizes.full) continue;
      const item = { type: m.type, full: sizes.full, thumb: sizes.thumb, alt: m.ext_alt_text || '', videoUrl: '' };
      if (m.type === 'video' || m.type === 'animated_gif') {
        if (!CONFIG.includeVideos) continue;
        const best = ((m.video_info && m.video_info.variants) || []).filter((v) => v.content_type === 'video/mp4')
          .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0];
        item.videoUrl = best ? allowedUrl(best.url, ['video.twimg.com']) : '';
      }
      media.push(item);
    }
    if (media.length === 0) return null;
    return {
      id: raw.rest_id,
      url: `https://x.com/${author.handle || 'i'}/status/${raw.rest_id}`,
      createdAt: legacy.created_at ? new Date(legacy.created_at).toISOString() : null,
      author,
      text: decodeEntities(text).trim(),
      likes: legacy.favorite_count || 0,
      media,
      source: 'graphql',
    };
  }

  /** Fallback for posts rendered before the script started: media read from the page. */
  function domSweep() {
    let added = 0;
    for (const article of document.querySelectorAll('article[data-testid="tweet"]')) {
      try {
        const timeEl = article.querySelector('time');
        const link = timeEl && timeEl.closest('a[href*="/status/"]');
        const m = link && link.getAttribute('href').match(/^\/([A-Za-z0-9_]{1,15})\/status\/(\d+)/);
        if (!m || state.posts.has(m[2])) continue;
        const media = [];
        for (const img of article.querySelectorAll('[data-testid="tweetPhoto"] img, img[src*="/media/"], img[src*="video_thumb/"]')) {
          if (img.closest('div[role="link"]')) continue; // inside a quoted post
          const src = img.getAttribute('src') || '';
          const base = src.match(/^(https:\/\/pbs\.twimg\.com\/[^?]+)\?(?:.*&)?format=(\w+)/);
          const sizes = base ? imageSizes(`${base[1]}.${base[2]}`) : imageSizes(src);
          if (!sizes.full || media.some((x) => x.full === sizes.full)) continue;
          const isVideo = /video_thumb/.test(src);
          if (isVideo && !CONFIG.includeVideos) continue;
          media.push({ type: isVideo ? 'video' : 'photo', full: sizes.full, thumb: sizes.thumb, alt: img.getAttribute('alt') || '', videoUrl: '' });
        }
        if (media.length === 0) continue;
        const textEl = article.querySelector('[data-testid="tweetText"]');
        const nameEl = article.querySelector('[data-testid="User-Name"]');
        state.posts.set(m[2], {
          id: m[2],
          url: `https://x.com/${m[1]}/status/${m[2]}`,
          createdAt: timeEl.getAttribute('datetime'),
          author: { id: '', handle: m[1], name: nameEl ? nameEl.innerText.split('\n')[0] : m[1] },
          text: textEl ? textEl.innerText : '',
          likes: 0,
          media,
          source: 'dom',
        });
        added++;
      } catch (e) { /* skip a malformed article */ }
    }
    return added;
  }

  // ---------------------------------------------------------------
  // State
  // ---------------------------------------------------------------
  const state = {
    running: false,
    token: 0,
    posts: new Map(),   // liked post id -> gallery entry (insertion order = like order)
    seen: new Set(),    // every liked post id read this run
  };

  const saved = loadLocal('posts', null);
  if (Array.isArray(saved)) for (const p of saved) state.posts.set(p.id, p);

  function onResponse(r) {
    if (!state.running || r.op !== 'Likes' || !r.json) return;
    let added = 0;
    for (const node of collectTweets(r.json, [])) {
      state.seen.add(node.rest_id);
      let post;
      try { post = postFromTweet(node); } catch (e) { continue; }
      if (!post) continue;
      const existing = state.posts.get(post.id);
      if (!existing) added++;
      if (!existing || existing.source === 'dom') state.posts.set(post.id, post);
    }
    if (added) render();
  }

  const mediaCount = () => Array.from(state.posts.values()).reduce((n, p) => n + p.media.length, 0);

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
    if (state.running) return;
    if (!/\/likes\/?$/.test(location.pathname)) log('This is not a Likes tab. Open x.com/USERNAME/likes for best results.');
    state.running = true;
    state.seen.clear();
    const token = ++state.token;
    installTap();
    tap.listeners.add(onResponse);
    const swept = domSweep();
    if (swept) log(`${swept} post(s) with media read from the page.`);
    render();
    log('Scrolling your Likes.');

    let stalls = 0;
    let backoffs = 0;
    for (let i = 0; i < CONFIG.maxScrolls && stalls < CONFIG.stallScrolls; i++) {
      if (token !== state.token) return;
      if (CONFIG.maxPosts > 0 && state.posts.size >= CONFIG.maxPosts) { log(`Reached ${CONFIG.maxPosts} posts.`); break; }
      const before = state.seen.size + state.posts.size;
      const next = waitForOp('Likes', CONFIG.responseTimeoutMs);
      window.scrollBy(0, Math.max(800, window.innerHeight * 2));
      const got = await next;
      await sleep(jitter(CONFIG.scrollDelayMs, 600));
      domSweep();
      if ((got && got.status === 429) || retryButtonVisible()) {
        if (backoffs >= 3) { log('X keeps refusing (rate limit). Stopping.'); break; }
        backoffs++;
        await rateLimitPause(token, backoffs);
        continue;
      }
      if (state.seen.size + state.posts.size === before) stalls++;
      else stalls = 0;
      setStatus(`Scrolling... ${state.seen.size} liked posts read, ${state.posts.size} with media.`);
    }
    if (token === state.token) finish('Done.');
  }

  function finish(msg) {
    state.running = false;
    tap.listeners.delete(onResponse);
    persist();
    setStatus(`${msg} ${state.posts.size} posts, ${mediaCount()} media items.`);
    log(msg, `${state.posts.size} posts, ${mediaCount()} media items.`);
    render();
  }

  function stop() {
    if (!state.running) return;
    state.token++;
    finish('Stopped.');
  }

  function persist() {
    saveLocal('posts', Array.from(state.posts.values()).slice(0, 4000));
  }

  function clearData() {
    state.posts.clear();
    try { localStorage.removeItem(`xactions.${ID}.posts`); } catch (e) { /* storage blocked */ }
    render();
  }

  // ---------------------------------------------------------------
  // Offline HTML gallery
  // ---------------------------------------------------------------

  // Runs only inside the downloaded file, never on x.com. It builds every
  // element with createElement/textContent and checks every URL's host.
  const GALLERY_SCRIPT = [
    '(function () {',
    '  "use strict";',
    '  var data = JSON.parse(document.getElementById("gallery-data").textContent);',
    '  var IMG = ["pbs.twimg.com"], VID = ["video.twimg.com"], POST = ["x.com", "twitter.com"];',
    '  function ok(u, hosts) { try { var p = new URL(u); return p.protocol === "https:" && hosts.indexOf(p.hostname) !== -1; } catch (e) { return false; } }',
    '  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }',
    '  var items = [];',
    '  data.posts.forEach(function (p) { p.media.forEach(function (m) { if (ok(m.thumb, IMG) && ok(m.full, IMG)) items.push({ p: p, m: m }); }); });',
    '  var grid = document.getElementById("grid"), sel = document.getElementById("author"), q = document.getElementById("q"), count = document.getElementById("count");',
    '  var counts = {};',
    '  items.forEach(function (it) { var k = it.p.author.handle; counts[k] = (counts[k] || 0) + 1; });',
    '  Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a] || a.localeCompare(b); }).forEach(function (k) {',
    '    var o = el("option", null, "@" + k + " (" + counts[k] + ")"); o.value = k; sel.appendChild(o);',
    '  });',
    '  var visible = [], current = -1;',
    '  function render() {',
    '    var a = sel.value, s = q.value.trim().toLowerCase();',
    '    visible = items.filter(function (it) {',
    '      if (a && it.p.author.handle !== a) return false;',
    '      if (!s) return true;',
    '      return (it.p.text + " " + it.p.author.handle + " " + it.p.author.name + " " + (it.m.alt || "")).toLowerCase().indexOf(s) !== -1;',
    '    });',
    '    grid.textContent = "";',
    '    visible.forEach(function (it, i) {',
    '      var card = el("figure", "card");',
    '      var img = el("img"); img.loading = "lazy"; img.src = it.m.thumb; img.alt = it.m.alt || ""; img.title = it.p.text.slice(0, 200);',
    '      img.addEventListener("click", function () { openBox(i); });',
    '      card.appendChild(img);',
    '      if (it.m.type !== "photo") {',
    '        var badge = el("a", "badge", it.m.type === "animated_gif" ? "GIF" : "VIDEO");',
    '        if (ok(it.m.videoUrl, VID)) { badge.href = it.m.videoUrl; badge.target = "_blank"; badge.rel = "noopener"; badge.title = "Open the MP4"; }',
    '        card.appendChild(badge);',
    '      }',
    '      var cap = el("figcaption");',
    '      var who = el("a", "who", "@" + it.p.author.handle);',
    '      if (ok(it.p.url, POST)) { who.href = it.p.url; who.target = "_blank"; who.rel = "noopener"; }',
    '      cap.appendChild(who);',
    '      cap.appendChild(el("span", "date", it.p.createdAt ? it.p.createdAt.slice(0, 10) : ""));',
    '      card.appendChild(cap);',
    '      grid.appendChild(card);',
    '    });',
    '    count.textContent = visible.length + " of " + items.length + " items";',
    '  }',
    '  var box = document.getElementById("box"), boxImg = document.getElementById("box-img"), boxText = document.getElementById("box-text");',
    '  var boxPost = document.getElementById("box-post"), boxVideo = document.getElementById("box-video"), boxFull = document.getElementById("box-full");',
    '  function openBox(i) {',
    '    if (!visible.length) return;',
    '    current = (i + visible.length) % visible.length;',
    '    var it = visible[current];',
    '    boxImg.src = it.m.full; boxImg.alt = it.m.alt || "";',
    '    boxText.textContent = (it.p.author.name || "") + " @" + it.p.author.handle + (it.p.createdAt ? ", " + it.p.createdAt.slice(0, 10) : "") + "\\n\\n" + it.p.text;',
    '    boxPost.href = ok(it.p.url, POST) ? it.p.url : "#";',
    '    boxFull.href = it.m.full;',
    '    if (ok(it.m.videoUrl, VID)) { boxVideo.href = it.m.videoUrl; boxVideo.hidden = false; } else { boxVideo.removeAttribute("href"); boxVideo.hidden = true; }',
    '    box.hidden = false;',
    '  }',
    '  function closeBox() { box.hidden = true; boxImg.removeAttribute("src"); current = -1; }',
    '  document.getElementById("box-prev").addEventListener("click", function () { openBox(current - 1); });',
    '  document.getElementById("box-next").addEventListener("click", function () { openBox(current + 1); });',
    '  document.getElementById("box-close").addEventListener("click", closeBox);',
    '  box.addEventListener("click", function (e) { if (e.target === box) closeBox(); });',
    '  document.addEventListener("keydown", function (e) {',
    '    if (box.hidden) return;',
    '    if (e.key === "Escape") closeBox();',
    '    else if (e.key === "ArrowLeft") openBox(current - 1);',
    '    else if (e.key === "ArrowRight") openBox(current + 1);',
    '  });',
    '  sel.addEventListener("change", render);',
    '  q.addEventListener("input", render);',
    '  render();',
    '})();',
  ].join('\n');

  const GALLERY_CSS = `
    * { box-sizing: border-box; }
    body { margin: 0; background: #0f1419; color: #e7e9ea; font: 14px/1.4 -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; }
    header { position: sticky; top: 0; z-index: 2; background: rgba(15,20,25,.95); padding: 12px 16px; display: flex; gap: 10px; flex-wrap: wrap; align-items: center; border-bottom: 1px solid #2f3336; }
    header h1 { font-size: 18px; margin: 0 12px 0 0; }
    select, input { background: #16181c; color: #e7e9ea; border: 1px solid #2f3336; border-radius: 8px; padding: 7px 9px; font: inherit; }
    #count { color: #71767b; margin-left: auto; }
    #grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 10px; padding: 14px; }
    .card { position: relative; margin: 0; background: #16181c; border-radius: 10px; overflow: hidden; }
    .card img { width: 100%; height: 190px; object-fit: cover; display: block; cursor: zoom-in; }
    .badge { position: absolute; top: 8px; left: 8px; background: rgba(0,0,0,.75); color: #fff; font-size: 11px; font-weight: 700; padding: 2px 7px; border-radius: 6px; text-decoration: none; }
    figcaption { display: flex; justify-content: space-between; padding: 6px 8px; font-size: 12px; }
    .who { color: #1d9bf0; text-decoration: none; }
    .date { color: #71767b; }
    #box { position: fixed; inset: 0; background: rgba(0,0,0,.92); z-index: 5; display: flex; align-items: center; justify-content: center; gap: 16px; padding: 20px; }
    #box[hidden] { display: none; }
    #box-img { max-width: 70vw; max-height: 90vh; object-fit: contain; }
    #box-side { width: 300px; max-height: 90vh; overflow-y: auto; }
    #box-text { white-space: pre-wrap; word-break: break-word; margin-bottom: 12px; }
    #box-side a { color: #1d9bf0; display: inline-block; margin-right: 12px; }
    .nav { background: rgba(255,255,255,.12); color: #fff; border: 0; border-radius: 50%; width: 44px; height: 44px; font-size: 20px; cursor: pointer; }
    #box-close { position: absolute; top: 16px; right: 16px; }
    footer { color: #71767b; text-align: center; padding: 20px; font-size: 12px; }
    @media (max-width: 800px) { #box { flex-direction: column; } #box-img { max-width: 92vw; max-height: 60vh; } #box-side { width: 92vw; } }
  `;

  function buildGalleryHtml() {
    const posts = Array.from(state.posts.values());
    const payload = { title: CONFIG.galleryTitle, exportedAt: new Date().toISOString(), posts };
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${escapeHtml(CONFIG.galleryTitle)}</title>
<style>${GALLERY_CSS}</style>
</head>
<body>
<header>
  <h1>${escapeHtml(CONFIG.galleryTitle)}</h1>
  <select id="author" aria-label="Filter by author"><option value="">All authors</option></select>
  <input id="q" type="search" placeholder="Search text" aria-label="Search text">
  <span id="count"></span>
</header>
<main id="grid"></main>
<div id="box" hidden>
  <button class="nav" id="box-prev" aria-label="Previous">&#8249;</button>
  <img id="box-img" alt="">
  <div id="box-side">
    <div id="box-text"></div>
    <a id="box-post" target="_blank" rel="noopener">Open post</a>
    <a id="box-full" target="_blank" rel="noopener">Full image</a>
    <a id="box-video" target="_blank" rel="noopener" hidden>MP4</a>
  </div>
  <button class="nav" id="box-next" aria-label="Next">&#8250;</button>
  <button class="nav" id="box-close" aria-label="Close">&#215;</button>
</div>
<footer>${posts.length} liked posts, exported ${escapeHtml(payload.exportedAt.slice(0, 10))} with XActions. Images load from pbs.twimg.com while online.</footer>
<script type="application/json" id="gallery-data">${jsonForScript(payload)}</script>
<script>
${GALLERY_SCRIPT}
</script>
</body>
</html>`;
  }

  function exportAs(format) {
    if (state.posts.size === 0) { log('Nothing to export yet.'); return; }
    if (format === 'json') {
      download(JSON.stringify({ script: ID, exportedAt: new Date().toISOString(), posts: Array.from(state.posts.values()) }, null, 2), 'json', 'application/json');
    } else {
      download(buildGalleryHtml(), 'html', 'text/html');
    }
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
    .thumbs { display: grid; grid-template-columns: repeat(4, 1fr); gap: 4px; }
    .thumbs img { width: 100%; height: 70px; object-fit: cover; border-radius: 6px; display: block; }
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
    ui.count = h('div', { class: 'status' });
    ui.thumbs = h('div', { class: 'thumbs' });
    ui.log = h('div', { class: 'log' });
    ui.wrap = h('div', { class: 'wrap' },
      h('div', { class: 'hd' }, h('span', { text: '🖼️ Likes Gallery' }), h('span', {},
        h('button', { title: 'Minimize', text: '_', onclick: () => ui.wrap.classList.toggle('min') }),
        h('button', { title: 'Close (data stays in this tab)', text: 'x', onclick: () => destroy() }))),
      h('div', { class: 'bd' },
        ui.status,
        h('div', { class: 'row' },
          h('button', { class: 'btn go', text: 'Start', onclick: () => start() }),
          h('button', { class: 'btn stop', text: 'Stop', onclick: () => stop() }),
          h('button', { class: 'btn', text: 'HTML gallery', onclick: () => exportAs('html') }),
          h('button', { class: 'btn', text: 'JSON', onclick: () => exportAs('json') }),
          h('button', { class: 'btn', text: 'Clear', onclick: () => clearData() })),
        ui.count,
        ui.thumbs,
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
    if (!ui.count) return;
    ui.count.textContent = `${state.posts.size} liked posts with media, ${mediaCount()} items. Latest 12:`;
    ui.thumbs.replaceChildren();
    const latest = Array.from(state.posts.values()).slice(-12).reverse();
    for (const p of latest) {
      const thumb = allowedUrl(p.media[0].thumb, ['pbs.twimg.com']);
      if (!thumb) continue;
      const img = h('img', { alt: '', loading: 'lazy' });
      img.src = thumb;
      img.title = `@${p.author.handle}: ${p.text.slice(0, 120)}`;
      ui.thumbs.append(img);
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
