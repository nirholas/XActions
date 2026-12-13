// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🖼️ Meme Template Finder
 * ============================================================
 *
 * @name        memeTemplateFinder.js
 * @description Find images posted again and again across a search or timeline, grouped by media URL and,
 *              when the browser allows it, by a perceptual hash, with counts and the earliest poster.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com (any timeline page; a search on the Media tab works best)
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. Press Start. The page scrolls and every photo X loads is recorded.
 *    When scrolling ends, each image is hashed (see below) and grouped.
 * 5. The panel lists groups with a thumbnail, how many posts used the image,
 *    how many accounts, and who posted it first among the posts collected.
 * 6. Export JSON or CSV, or use the console:
 *    XActions.memeTemplateFinder.groups(), .export('csv'), .rehash()
 *
 * HOW GROUPING WORKS
 *  1. Same media URL: X reuses one URL when a post embeds media from another
 *     post, so identical URLs are the same upload.
 *  2. Average hash: each image is drawn small (8 x 8, grey) onto a canvas
 *     loaded with crossOrigin='anonymous'; each pixel above the mean is a 1.
 *     Re-uploads of the same picture give hashes a few bits apart, so images
 *     within maxHammingDistance bits are grouped.
 *     If pbs.twimg.com does not allow canvas reads (a "tainted" canvas or a
 *     CORS load error), hashing is switched off, grouping falls back to URLs
 *     only, and the panel says so.
 * Nearly flat images (one colour) are not hashed, since they would all match.
 *
 * "Earliest poster" is the earliest post among the ones collected here, not
 * necessarily the original creator.
 * Read-only: it never clicks any action button. Images are only read from
 * X's own image server; nothing is sent anywhere.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * usePerceptualHash   try the canvas hash (falls back to URLs when blocked)
 * maxHammingDistance  bits two hashes may differ by and still be grouped (0 to 64)
 * minCount            smallest group (number of posts) to report
 * includeVideoThumbs  also group video and GIF preview images
 * hashConcurrency     images hashed at the same time
 * maxImagesToHash     cap on images hashed per run
 * includeReposts      when a repost shows up, record the original post
 * autoScroll          scroll the page after Start
 * maxScrolls          hard cap on scrolls per run
 * scrollDelay         ms between scrolls (a random 0 to 40% is added)
 * stallLimit          stop after this many scrolls bring nothing new
 * showTop             how many groups the panel lists
 */
(() => {
  'use strict';

  const ID = 'memeTemplateFinder';
  const TITLE = 'Meme Template Finder';

  const CONFIG = {
    usePerceptualHash: true,  // try the canvas average hash
    maxHammingDistance: 6,    // bits apart still counted as the same image
    minCount: 2,              // smallest group to report (posts)
    includeVideoThumbs: false, // also group video/GIF previews
    hashConcurrency: 4,       // images hashed at once
    maxImagesToHash: 600,     // cap per run
    includeReposts: true,     // record the original of a repost
    autoScroll: true,         // scroll to load more posts after Start
    maxScrolls: 60,           // hard cap on scrolls per run
    scrollDelay: 1800,        // ms between scrolls, plus random jitter
    stallLimit: 4,            // stop after N scrolls with nothing new
    showTop: 30,              // groups listed in the panel
  };

  window.XActions = window.XActions || {};
  const previous = window.XActions[ID];
  if (previous && typeof previous.destroy === 'function') {
    try { previous.destroy(); } catch (e) { /* the old instance is already gone */ }
  }

  const LS_REPORT = `xactions.${ID}.lastReport`;
  const state = { running: false, destroyed: false, added: 0, rateLimited: '', status: 'Ready. Press Start.', posts: 0 };
  const hashing = { mode: 'not run', reason: '', hashed: 0, flat: 0, failed: 0, busy: false };
  const images = new Map(); // media key -> { key, url, kind, hash, hashNote, occ: Map(postId -> occurrence) }
  const seenPosts = new Set();

  // ==========================================
  // SMALL HELPERS
  // ==========================================

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const jitter = (ms) => ms + Math.floor(Math.random() * ms * 0.4);
  const today = () => new Date().toISOString().slice(0, 10);
  const log = (...args) => console.log(`🖼️ [XActions ${TITLE}]`, ...args);
  const fmt = (n) => Number(n || 0).toLocaleString('en-US');
  const clip = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

  function csvCell(v) {
    let s = v == null ? '' : String(v);
    // Formula guard for text; numbers we computed (like -2.5) stay numeric.
    if (typeof v !== 'number' && /^[=+\-@]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }

  function toCsv(rows, columns) {
    const lines = [columns.map(csvCell).join(',')];
    for (const r of rows) lines.push(columns.map((c) => csvCell(r[c])).join(','));
    return lines.join('\r\n');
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

  function safeUrl(u) {
    const s = String(u || '');
    return /^https:\/\/(x\.com|pbs\.twimg\.com)\//.test(s) ? s : 'https://x.com/';
  }

  /** Stable key for one upload: the last path segment of a pbs.twimg.com image URL. */
  function mediaKey(url) {
    const m = String(url || '').match(/^https:\/\/pbs\.twimg\.com\/([a-z_]+)\/(?:[^?#]*\/)?([A-Za-z0-9_-]+)(?:\.[a-z]+)?(?:[?#]|$)/);
    if (!m) return null;
    const kind = m[1] === 'media' ? 'photo' : m[1] === 'tweet_video_thumb' ? 'gif' : /video_thumb|amplify/.test(m[1]) ? 'video' : 'other';
    return { key: m[2], kind };
  }

  /** A size-limited version of an image URL, served by X's image server. */
  function sizedUrl(url, size) {
    const base = String(url || '').split('?')[0].replace(/\.(?:jpg|jpeg|png|webp|gif)$/i, '');
    return `${base}?format=jpg&name=${size}`;
  }

  // ==========================================
  // GRAPHQL TAP (reads what X already downloads, never alters it)
  // ==========================================

  const GQL_URL = /\/i\/api\/graphql\//;
  const origFetch = window.fetch;
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  let patchedFetch = null;

  function installTap() {
    if (patchedFetch) return;
    patchedFetch = async function xactionsFetch(...args) {
      const res = await origFetch.apply(this, args);
      try {
        const url = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) || '';
        if (GQL_URL.test(url)) {
          if (res.status === 429) markRateLimit('X answered HTTP 429 (rate limited)');
          res.clone().json().then((body) => onGraphql(body)).catch(() => { /* not JSON */ });
        }
      } catch (e) { /* never break X's own fetch */ }
      return res;
    };
    window.fetch = patchedFetch;
    XMLHttpRequest.prototype.open = function xactionsOpen(method, url, ...rest) {
      this.__xactionsUrl = String(url || '');
      return origOpen.call(this, method, url, ...rest);
    };
    XMLHttpRequest.prototype.send = function xactionsSend(...args) {
      if (this.__xactionsUrl && GQL_URL.test(this.__xactionsUrl)) {
        this.addEventListener('load', () => {
          if (this.status === 429) markRateLimit('X answered HTTP 429 (rate limited)');
          try { onGraphql(JSON.parse(this.responseText)); } catch (e) { /* not JSON */ }
        });
      }
      return origSend.apply(this, args);
    };
  }

  function removeTap() {
    if (!patchedFetch) return;
    if (window.fetch === patchedFetch) window.fetch = origFetch;
    XMLHttpRequest.prototype.open = origOpen;
    XMLHttpRequest.prototype.send = origSend;
    patchedFetch = null;
  }

  function markRateLimit(reason) {
    if (!state.rateLimited) state.rateLimited = reason;
  }

  function collectTweetNodes(node, out) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const item of node) collectTweetNodes(item, out); return; }
    if (typeof node.entryId === 'string' && node.entryId.includes('promoted')) return;
    const candidate = node.__typename === 'TweetWithVisibilityResults' ? node.tweet : node;
    if (candidate && candidate.rest_id && candidate.legacy && typeof candidate.legacy.full_text === 'string') {
      out.push(candidate);
      return;
    }
    for (const key of Object.keys(node)) collectTweetNodes(node[key], out);
  }

  function tweetNode(result) {
    if (!result) return null;
    const node = result.__typename === 'TweetWithVisibilityResults' ? result.tweet : result;
    return node && node.rest_id && node.legacy ? node : null;
  }

  function userFromResult(userResult) {
    const u = (userResult && (userResult.result || userResult)) || {};
    const legacy = u.legacy || {};
    const core = u.core || {};
    return { id: u.rest_id || '', handle: core.screen_name || legacy.screen_name || '', name: core.name || legacy.name || '' };
  }

  /** Record every image of one post. Returns how many new (image, post) pairs were added. */
  function ingestTweet(raw) {
    const legacy = raw.legacy || {};
    const rt = tweetNode(legacy.retweeted_status_result && legacy.retweeted_status_result.result);
    if (rt) return CONFIG.includeReposts ? ingestTweet(rt) : 0;
    const author = userFromResult(raw.core && raw.core.user_results);
    const media = (legacy.extended_entities && legacy.extended_entities.media) || (legacy.entities && legacy.entities.media) || [];
    const occ = {
      postId: raw.rest_id,
      url: `https://x.com/${author.handle || 'i'}/status/${raw.rest_id}`,
      handle: author.handle,
      createdAt: legacy.created_at ? new Date(legacy.created_at).toISOString() : null,
      likes: legacy.favorite_count || 0,
      text: (legacy.full_text || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'),
    };
    let added = 0;
    for (const m of media) {
      if (m.type !== 'photo' && !CONFIG.includeVideoThumbs) continue;
      added += addImage(m.media_url_https, occ, m.source_status_id_str || '');
    }
    if (!seenPosts.has(raw.rest_id)) { seenPosts.add(raw.rest_id); state.posts++; }
    return added;
  }

  function addImage(url, occ, sourcePostId) {
    const k = mediaKey(url);
    if (!k || (k.kind !== 'photo' && !CONFIG.includeVideoThumbs)) return 0;
    let img = images.get(k.key);
    if (!img) {
      img = { key: k.key, url: String(url).split('?')[0], kind: k.kind, hash: null, hashNote: '', occ: new Map() };
      images.set(k.key, img);
    }
    const existing = img.occ.get(occ.postId);
    if (existing && !existing.approx) return 0;
    img.occ.set(occ.postId, { ...occ, sourcePostId });
    if (!existing) state.added++;
    return existing ? 0 : 1;
  }

  function onGraphql(body) {
    if (state.destroyed || !body) return;
    const nodes = [];
    try { collectTweetNodes(body, nodes); } catch (e) { return; }
    let added = 0;
    for (const node of nodes) {
      try { added += ingestTweet(node); } catch (e) { /* one odd node never stops the batch */ }
    }
    if (added) render();
  }

  // ==========================================
  // DOM FALLBACK (posts rendered before the script was pasted)
  // ==========================================

  function domSweep() {
    document.querySelectorAll('article[data-testid="tweet"]').forEach((art) => {
      try {
        const timeEl = art.querySelector('time');
        const anchor = timeEl && timeEl.closest('a[href*="/status/"]');
        const m = anchor && anchor.getAttribute('href').match(/\/([^/]+)\/status\/(\d+)/);
        if (!m) return;
        const textEl = art.querySelector('[data-testid="tweetText"]');
        const occ = {
          postId: m[2], url: `https://x.com/${m[1]}/status/${m[2]}`, handle: m[1],
          createdAt: timeEl.getAttribute('datetime'), likes: 0, text: textEl ? textEl.innerText : '', approx: true,
        };
        art.querySelectorAll('[data-testid="tweetPhoto"] img[src^="https://pbs.twimg.com/"]').forEach((im) => {
          const src = im.getAttribute('src') || '';
          // Only the post's own photos: skip images inside a quoted post card.
          if (im.closest('div[role="link"]')) return;
          addImage(src, occ, '');
        });
        if (!seenPosts.has(m[2])) { seenPosts.add(m[2]); state.posts++; }
      } catch (e) { /* skip an article that is still rendering */ }
    });
  }

  // ==========================================
  // SCROLL ENGINE
  // ==========================================

  function rateLimitSeen() {
    if (state.rateLimited) return state.rateLimited;
    const col = document.querySelector('[data-testid="primaryColumn"]') || document.body;
    const retry = Array.from(col.querySelectorAll('button, [role="button"]'))
      .find((b) => /^\s*retry\s*$/i.test(b.textContent || ''));
    if (retry) return 'X shows a "Retry" button: the timeline stopped loading';
    const toast = document.querySelector('[data-testid="toast"]');
    if (toast && /rate limit|try again later/i.test(toast.textContent || '')) return 'X shows: ' + clip(toast.textContent, 80);
    return '';
  }

  async function scrollCollect() {
    let stalls = 0;
    let lastPosts = state.posts;
    for (let i = 0; i < CONFIG.maxScrolls; i++) {
      if (!state.running) return 'stopped';
      window.scrollBy(0, Math.round(window.innerHeight * 0.9));
      await sleep(jitter(CONFIG.scrollDelay));
      domSweep();
      const limited = rateLimitSeen();
      if (limited) return 'rate limit: ' + limited + '. Wait a few minutes before running again.';
      stalls = state.posts === lastPosts ? stalls + 1 : 0;
      lastPosts = state.posts;
      if (stalls >= CONFIG.stallLimit) return 'no new posts after ' + stalls + ' scrolls';
      setStatus(`Scrolling ${i + 1}/${CONFIG.maxScrolls}, ${fmt(state.posts)} posts, ${fmt(images.size)} distinct images`);
    }
    return `reached maxScrolls (${CONFIG.maxScrolls})`;
  }

  // ==========================================
  // PERCEPTUAL HASH (average hash, 64 bits as two 32-bit halves)
  // ==========================================

  function averageHash(pixels) {
    const gray = new Array(64);
    let sum = 0;
    let min = 255;
    let max = 0;
    for (let i = 0; i < 64; i++) {
      const g = 0.299 * pixels[i * 4] + 0.587 * pixels[i * 4 + 1] + 0.114 * pixels[i * 4 + 2];
      gray[i] = g;
      sum += g;
      if (g < min) min = g;
      if (g > max) max = g;
    }
    if (max - min < 10) return null; // flat image: every flat image would match every other
    const mean = sum / 64;
    let hi = 0;
    let lo = 0;
    for (let i = 0; i < 32; i++) if (gray[i] > mean) hi |= (1 << (31 - i));
    for (let i = 0; i < 32; i++) if (gray[32 + i] > mean) lo |= (1 << (31 - i));
    return { hi: hi >>> 0, lo: lo >>> 0 };
  }

  function popcount(x) {
    x -= (x >>> 1) & 0x55555555;
    x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
    return Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
  }

  const hamming = (a, b) => popcount((a.hi ^ b.hi) >>> 0) + popcount((a.lo ^ b.lo) >>> 0);
  const hashHex = (h) => (h ? h.hi.toString(16).padStart(8, '0') + h.lo.toString(16).padStart(8, '0') : '');

  function hashOne(url) {
    return new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.decoding = 'async';
      const timer = setTimeout(() => { img.removeAttribute('src'); resolve({ error: 'timeout' }); }, 12000);
      img.onload = () => {
        clearTimeout(timer);
        try {
          const canvas = document.createElement('canvas');
          canvas.width = 8;
          canvas.height = 8;
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          ctx.drawImage(img, 0, 0, 8, 8);
          const data = ctx.getImageData(0, 0, 8, 8).data;
          const hash = averageHash(data);
          resolve(hash ? { hash } : { flat: true });
        } catch (e) {
          resolve({ error: e && e.name === 'SecurityError' ? 'tainted' : 'canvas error: ' + (e && e.message) });
        }
      };
      img.onerror = () => { clearTimeout(timer); resolve({ error: 'load' }); };
      img.src = sizedUrl(url, 'small');
    });
  }

  async function runHashing() {
    if (!CONFIG.usePerceptualHash) {
      hashing.mode = 'off';
      hashing.reason = 'switched off in CONFIG (usePerceptualHash: false)';
      return;
    }
    if (hashing.mode === 'off' && hashing.reason.startsWith('blocked')) return;
    hashing.busy = true;
    hashing.mode = 'running';
    const queue = Array.from(images.values()).filter((i) => !i.hash && !i.hashNote).slice(0, CONFIG.maxImagesToHash);
    let index = 0;
    let loadErrorsWithoutSuccess = 0;
    let lastError = '';
    const worker = async () => {
      while (index < queue.length && hashing.mode === 'running' && !state.destroyed) {
        const img = queue[index++];
        const r = await hashOne(img.url);
        if (r.hash) { img.hash = r.hash; hashing.hashed++; loadErrorsWithoutSuccess = 0; }
        else if (r.flat) { img.hashNote = 'flat image, not hashed'; hashing.flat++; }
        else {
          img.hashNote = 'hash failed: ' + r.error;
          hashing.failed++;
          lastError = r.error;
          if (r.error === 'tainted') {
            hashing.mode = 'off';
            hashing.reason = 'blocked: pbs.twimg.com did not allow canvas reads (tainted canvas)';
          } else if (r.error === 'load' && hashing.hashed === 0 && ++loadErrorsWithoutSuccess >= 3) {
            hashing.mode = 'off';
            hashing.reason = 'blocked: images would not load with crossOrigin=anonymous (no CORS permission)';
          }
        }
        if ((hashing.hashed + hashing.failed + hashing.flat) % 10 === 0) {
          setStatus(`Hashing images: ${hashing.hashed} hashed, ${hashing.failed} failed, ${queue.length - index} left`);
          render();
        }
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(8, CONFIG.hashConcurrency)) }, worker));
    if (hashing.mode === 'running' && hashing.hashed === 0 && hashing.failed > 0) {
      hashing.mode = 'off';
      hashing.reason = `no image could be hashed (last error: ${lastError})`;
    }
    if (hashing.mode === 'running') hashing.mode = 'on';
    hashing.busy = false;
  }

  // ==========================================
  // GROUPING
  // ==========================================

  function groups() {
    const list = Array.from(images.values());
    // Union-find over images: same key is one node already; join nodes whose hashes are close.
    const parent = list.map((_, i) => i);
    const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
    const hashed = hashing.mode === 'on' || hashing.mode === 'running' ? list.map((img, i) => [img, i]).filter(([img]) => img.hash) : [];
    const dist = new Map(); // root pair evidence for the report
    for (let a = 0; a < hashed.length; a++) {
      for (let b = a + 1; b < hashed.length; b++) {
        const d = hamming(hashed[a][0].hash, hashed[b][0].hash);
        if (d <= CONFIG.maxHammingDistance) {
          const ra = find(hashed[a][1]);
          const rb = find(hashed[b][1]);
          if (ra !== rb) parent[rb] = ra;
          dist.set(hashed[b][1], Math.max(dist.get(hashed[b][1]) || 0, d));
        }
      }
    }
    const buckets = new Map();
    list.forEach((img, i) => {
      const r = find(i);
      if (!buckets.has(r)) buckets.set(r, []);
      buckets.get(r).push({ img, i });
    });
    const out = [];
    for (const members of buckets.values()) {
      const occ = new Map();
      for (const { img } of members) for (const o of img.occ.values()) if (!occ.has(o.postId)) occ.set(o.postId, { ...o, mediaKey: img.key });
      if (occ.size < CONFIG.minCount) continue;
      const posts = Array.from(occ.values()).sort((a, b) => String(a.createdAt || '9').localeCompare(String(b.createdAt || '9')));
      const authors = new Set(posts.map((p) => p.handle.toLowerCase()));
      const first = posts[0];
      const lead = members.slice().sort((a, b) => b.img.occ.size - a.img.occ.size)[0].img;
      const maxDist = members.reduce((m, { i }) => Math.max(m, dist.get(i) || 0), 0);
      out.push({
        groupedBy: members.length > 1 ? `perceptual hash (${members.length} uploads within ${maxDist} bits)` : 'same media URL',
        posts: posts.length,
        accounts: authors.size,
        uploads: members.length,
        imageUrl: lead.url,
        hash: hashHex(lead.hash),
        earliest: first ? { handle: first.handle, url: first.url, createdAt: first.createdAt } : null,
        latest: posts.length ? { handle: posts[posts.length - 1].handle, url: posts[posts.length - 1].url, createdAt: posts[posts.length - 1].createdAt } : null,
        postList: posts.map((p) => ({ handle: p.handle, url: p.url, createdAt: p.createdAt, likes: p.likes, mediaKey: p.mediaKey, text: p.text })),
      });
    }
    return out.sort((a, b) => b.posts - a.posts || b.accounts - a.accounts);
  }

  function hashingSummary() {
    if (hashing.mode === 'on') return `Perceptual hash on: ${hashing.hashed} images hashed, ${hashing.flat} flat skipped, ${hashing.failed} failed.`;
    if (hashing.mode === 'running') return `Perceptual hash running: ${hashing.hashed} hashed so far.`;
    if (hashing.mode === 'off') return `Perceptual hash off: ${hashing.reason}. Grouped by media URL only.`;
    return 'Perceptual hash not run yet (it runs when scrolling ends).';
  }

  function report() {
    const g = groups();
    return {
      script: ID,
      page: location.href,
      generatedAt: new Date().toISOString(),
      config: { ...CONFIG },
      postsSeen: state.posts,
      distinctImages: images.size,
      hashing: { mode: hashing.mode, reason: hashing.reason, hashed: hashing.hashed, flat: hashing.flat, failed: hashing.failed, summary: hashingSummary() },
      groupCount: g.length,
      groups: g,
    };
  }

  function saveReport(r) {
    try {
      localStorage.setItem(LS_REPORT, JSON.stringify({ ...r, groups: r.groups.slice(0, 100).map((x) => ({ ...x, postList: x.postList.slice(0, 50) })) }));
    } catch (e) { /* storage full or blocked: the export still works */ }
  }

  function exportAs(kind) {
    const r = report();
    saveReport(r);
    if (kind === 'csv') {
      const rows = [];
      r.groups.forEach((g, gi) => g.postList.forEach((p) => rows.push({
        group: gi + 1, groupPosts: g.posts, groupAccounts: g.accounts, groupedBy: g.groupedBy, imageUrl: g.imageUrl, hash: g.hash,
        earliest: g.earliest && p.url === g.earliest.url ? 'yes' : '', handle: p.handle, createdAt: p.createdAt, likes: p.likes,
        url: p.url, mediaKey: p.mediaKey, text: p.text,
      })));
      const cols = ['group', 'groupPosts', 'groupAccounts', 'groupedBy', 'earliest', 'handle', 'createdAt', 'likes', 'url', 'mediaKey', 'imageUrl', 'hash', 'text'];
      download(toCsv(rows, cols), 'csv', 'text/csv;charset=utf-8');
    } else {
      download(JSON.stringify(r, null, 2), 'json', 'application/json');
    }
    log(`Exported ${r.groupCount} image groups as ${kind === 'csv' ? 'CSV' : 'JSON'}.`);
  }

  // ==========================================
  // PANEL (Shadow DOM, all data rendered as text)
  // ==========================================

  const CSS = `
    :host{all:initial}
    .panel{font:13px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:#e7e9ea;background:#15202b;border:1px solid #38444d;border-radius:12px;width:420px;max-height:80vh;display:flex;flex-direction:column;box-shadow:0 8px 28px rgba(0,0,0,.45)}
    .hd{display:flex;align-items:center;gap:8px;padding:10px 12px;cursor:move;border-bottom:1px solid #38444d;user-select:none}
    .hd .t{font-weight:700;flex:1}
    .hd button{background:none;border:0;color:#8b98a5;cursor:pointer;font-size:15px}
    .bd{padding:10px 12px;overflow:auto}
    .collapsed .bd{display:none}
    .row{display:flex;flex-wrap:wrap;gap:6px;margin:6px 0;align-items:center}
    button.b{background:#1d9bf0;color:#fff;border:0;border-radius:999px;padding:6px 12px;font-weight:600;cursor:pointer}
    button.b.sec{background:#273340}
    button.b:disabled{opacity:.5;cursor:default}
    .st{color:#8b98a5;font-size:12px;margin:4px 0}
    .hash{background:#1e2a36;border-radius:8px;padding:6px 8px;color:#ffd400;font-size:12px;margin:6px 0}
    .note{background:#1e2a36;border-radius:8px;padding:6px 8px;color:#c4cfd6;font-size:12px;margin:6px 0}
    .item{display:flex;gap:10px;border-top:1px solid #2f3b47;padding:8px 0}
    .item img{width:64px;height:64px;object-fit:cover;border-radius:6px;background:#273340;flex:none}
    .item a{color:#1d9bf0;text-decoration:none}
    .big{font-weight:700}
    .dim{color:#8b98a5;font-size:12px}
  `;

  const ui = {};

  function h(tag, props, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v);
    }
    for (const kid of kids.flat()) {
      if (kid == null || kid === false) continue;
      n.appendChild(typeof kid === 'object' ? kid : document.createTextNode(String(kid)));
    }
    return n;
  }

  function buildPanel() {
    const host = h('div', { id: `xactions-${ID}-host` });
    host.style.cssText = 'position:fixed;top:72px;right:16px;z-index:2147483646';
    const root = host.attachShadow({ mode: 'open' });
    root.appendChild(h('style', { text: CSS }));

    ui.start = h('button', { class: 'b', text: 'Start', onclick: () => start() });
    ui.stopBtn = h('button', { class: 'b sec', text: 'Stop', onclick: () => stop() });
    ui.status = h('div', { class: 'st' });
    ui.hash = h('div', { class: 'hash' });
    ui.summary = h('div', { class: 'st' });
    ui.list = h('div', {});
    const collapse = h('button', { text: '−', title: 'Collapse' });
    const close = h('button', { text: '✕', title: 'Close and stop' });
    const header = h('div', { class: 'hd' }, h('span', { class: 't', text: '🖼️ ' + TITLE }), collapse, close);
    const panel = h('div', { class: 'panel' }, header, h('div', { class: 'bd' },
      h('div', { class: 'row' }, ui.start, ui.stopBtn,
        h('button', { class: 'b sec', text: 'JSON', onclick: () => exportAs('json') }),
        h('button', { class: 'b sec', text: 'CSV', onclick: () => exportAs('csv') })),
      ui.status, ui.hash, ui.summary,
      h('div', { class: 'note', text: '"First" is the earliest post among those collected here, not necessarily the creator.' }),
      ui.list));
    root.appendChild(panel);

    collapse.addEventListener('click', () => panel.classList.toggle('collapsed'));
    close.addEventListener('click', () => destroy());
    let drag = null;
    header.addEventListener('pointerdown', (e) => {
      if (e.target.tagName === 'BUTTON') return;
      const r = host.getBoundingClientRect();
      drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
      header.setPointerCapture(e.pointerId);
    });
    header.addEventListener('pointermove', (e) => {
      if (!drag) return;
      host.style.left = Math.max(0, e.clientX - drag.dx) + 'px';
      host.style.top = Math.max(0, e.clientY - drag.dy) + 'px';
      host.style.right = 'auto';
    });
    header.addEventListener('pointerup', () => { drag = null; });
    document.body.appendChild(host);
    ui.host = host;
  }

  function setStatus(text) {
    state.status = text;
    if (ui.status) ui.status.textContent = text;
  }

  let renderQueued = false;
  function render() {
    if (renderQueued || !ui.list) return;
    renderQueued = true;
    requestAnimationFrame(() => {
      renderQueued = false;
      ui.start.disabled = state.running || hashing.busy;
      ui.stopBtn.disabled = !state.running && !hashing.busy;
      ui.status.textContent = state.status;
      ui.hash.textContent = hashingSummary();
      // The pairwise hash comparison runs when collection settles, not on every response.
      if (state.running || hashing.busy) {
        ui.summary.textContent = `${fmt(state.posts)} posts, ${fmt(images.size)} distinct images so far.`;
        return;
      }
      const g = groups();
      ui.summary.textContent = `${fmt(state.posts)} posts, ${fmt(images.size)} distinct images, ${fmt(g.length)} repeated.`;
      ui.list.replaceChildren(...g.slice(0, CONFIG.showTop).map((x) => h('div', { class: 'item' },
        h('a', { href: safeUrl(x.imageUrl), target: '_blank', rel: 'noopener' },
          h('img', { src: safeUrl(sizedUrl(x.imageUrl, 'thumb')), alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' })),
        h('div', {},
          h('div', { class: 'big', text: `${x.posts} posts · ${x.accounts} accounts` }),
          h('div', { class: 'dim', text: x.groupedBy }),
          x.earliest ? h('div', { class: 'dim' }, 'First: ',
            h('a', { href: safeUrl(x.earliest.url), target: '_blank', rel: 'noopener', text: '@' + x.earliest.handle }),
            x.earliest.createdAt ? ' · ' + x.earliest.createdAt.slice(0, 16).replace('T', ' ') + ' UTC' : '') : null))));
      if (!g.length) ui.list.appendChild(h('div', { class: 'st', text: 'No repeated images yet.' }));
    });
  }

  // ==========================================
  // CONTROL
  // ==========================================

  async function start() {
    if (state.running || hashing.busy || state.destroyed) return;
    state.running = true;
    state.rateLimited = '';
    installTap();
    domSweep();
    setStatus('Collecting images...');
    render();
    let why = 'done';
    if (CONFIG.autoScroll) why = await scrollCollect();
    state.running = false;
    if (!state.destroyed && why !== 'stopped') {
      setStatus('Hashing images...');
      render();
      await runHashing();
    }
    const r = report();
    saveReport(r);
    setStatus(`Finished (${why}). ${r.groupCount} repeated images in ${r.postsSeen} posts.`);
    log(r.hashing.summary, r.groups.slice(0, 10).map((g) => `${g.posts} posts, first @${g.earliest ? g.earliest.handle : '?'}`));
    render();
  }

  function stop() {
    state.running = false;
    if (hashing.mode === 'running') { hashing.mode = 'on'; hashing.reason = 'stopped early'; }
    setStatus('Stopped.');
    render();
  }

  async function rehash() {
    if (state.running || hashing.busy) return;
    for (const img of images.values()) { img.hash = null; img.hashNote = ''; }
    Object.assign(hashing, { mode: 'not run', reason: '', hashed: 0, flat: 0, failed: 0 });
    await runHashing();
    render();
  }

  function destroy() {
    state.running = false;
    state.destroyed = true;
    if (hashing.mode === 'running') hashing.mode = 'off';
    removeTap();
    if (ui.host) ui.host.remove();
    if (window.XActions[ID] === api) delete window.XActions[ID];
  }

  const api = {
    config: CONFIG,
    start,
    stop,
    destroy,
    rehash,
    groups,
    report,
    data: () => Array.from(images.values()).map((i) => ({ key: i.key, url: i.url, kind: i.kind, hash: hashHex(i.hash), note: i.hashNote, posts: Array.from(i.occ.values()) })),
    export: (kind) => exportAs(kind === 'csv' ? 'csv' : 'json'),
    lastReport: () => { try { return JSON.parse(localStorage.getItem(LS_REPORT) || 'null'); } catch (e) { return null; } },
  };
  window.XActions[ID] = api;

  buildPanel();
  installTap();
  domSweep();
  render();
  log('Ready. Press Start in the panel, or call XActions.memeTemplateFinder.start().');
})();
