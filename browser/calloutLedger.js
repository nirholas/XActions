// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 📒 Callout Ledger
 * ============================================================
 *
 * @name        calloutLedger.js
 * @description Keep a running ledger of the token calls chosen accounts make: every post with a
 *              contract address or $TICKER, saved in your browser and exported for grading.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com/USERNAME (the profile of an account you track) or x.com/search
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. Type the handles you track in the panel and press Save (or leave it empty
 *    on a profile to track that profile). "Search tracked" opens a Latest search
 *    for from:a OR from:b, in groups of 15 handles
 * 5. Press Scan. The script scrolls, logs every call it has not logged before,
 *    and stops once it reaches calls it already has
 * 6. Run it again whenever you like: the ledger lives in this browser
 *    (IndexedDB) and only new calls are appended
 * 7. Export CSV (one row per call and asset) or JSON, then grade the calls
 *    against prices in your own tools
 *
 * WHAT COUNTS AS A CALL
 * A post by a tracked account whose full text or expanded links contain a
 * contract address (Solana mints validated as 32-byte base58, EVM 0x addresses,
 * pump.fun / dexscreener / birdeye / solscan / gmgn / photon / jup.ag / explorer
 * links) or a $TICKER. Replies count unless you turn them off; reposts only when
 * you turn them on; a quote of a post with an address counts as a call.
 *
 * WHAT IT DOES NOT DO
 * Read-only. It never clicks anything on X, never buys, sells or connects to a
 * wallet, and cannot fetch prices: x.com's Content-Security-Policy blocks requests
 * to other sites, so grading happens in your own tools from the export. Like,
 * repost and view numbers are what X showed at the time the call was logged.
 *
 * Console API: window.XActions.calloutLedger
 *   .start() .stop() .calls() .setAccounts(['a','b']) .searchTracked()
 *   .export('csv'|'json') .clearLedger() .destroy()
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * accounts          handles to track, without @ (the panel value wins once saved)
 * includeReplies    log calls made in replies
 * includeReposts    log reposts of someone else's call under the reposter
 * includeQuotedCAs  a quote of a post with an address counts as a call
 * requireCA         only log posts with a contract address (ignore bare $TICKERs)
 * ignoreTickers     $TICKERs that are never a call on their own
 * maxScrolls        stop the auto-scroll after this many scrolls
 * scrollDelay       ms to wait after each scroll (random jitter is added)
 * stallLimit        stop after this many scrolls that load no new posts
 * stopAfterKnown    stop after this many already-logged calls in a row (0 = never)
 * recentRows        rows shown in the panel's recent calls table
 */

(() => {
  'use strict';

  const ID = 'calloutLedger';

  const CONFIG = {
    accounts: [],                         // handles to track, without @
    includeReplies: true,                 // log calls made in replies
    includeReposts: false,                // log reposts of others' calls
    includeQuotedCAs: true,               // quoting a post with an address counts
    requireCA: false,                     // only posts with a contract address
    ignoreTickers: ['USD', 'USDT', 'USDC'], // never a call on their own
    maxScrolls: 150,                      // stop the auto-scroll after this many scrolls
    scrollDelay: 2000,                    // ms to wait after each scroll
    stallLimit: 4,                        // stop after this many scrolls with nothing new
    stopAfterKnown: 15,                   // stop after N known calls in a row (0 = never)
    recentRows: 60,                       // rows in the recent calls table
  };

  window.XActions = window.XActions || {};
  if (window.XActions[ID] && typeof window.XActions[ID].destroy === 'function') {
    try { window.XActions[ID].destroy(); } catch (e) { /* ignore */ }
  }

  const LS_ACCOUNTS = 'xactions.' + ID + '.accounts';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const nowIso = () => new Date().toISOString();
  const today = () => new Date().toISOString().slice(0, 10);

  // ==========================================
  // CONTRACT ADDRESS DETECTION
  // ==========================================

  const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  const B58_MAP = {};
  for (let i = 0; i < B58.length; i++) B58_MAP[B58[i]] = i;

  /** Number of bytes a base58 string decodes to, or -1 when it is not base58. */
  function base58ByteLength(str) {
    const bytes = [];
    for (const ch of str) {
      let carry = B58_MAP[ch];
      if (carry === undefined) return -1;
      for (let j = 0; j < bytes.length; j++) {
        carry += bytes[j] * 58;
        bytes[j] = carry & 255;
        carry >>= 8;
      }
      while (carry > 0) { bytes.push(carry & 255); carry >>= 8; }
    }
    let zeros = 0;
    while (zeros < str.length && str[zeros] === '1') zeros++;
    return zeros + bytes.length;
  }

  function isSolanaAddress(s) {
    if (!s || s.length < 32 || s.length > 44) return false;
    if ((/^[A-Za-z]+$/.test(s) && !s.endsWith('pump')) || /^[0-9]+$/.test(s)) return false; // pump.fun mints may be all letters
    return base58ByteLength(s) === 32;
  }

  const EVM_RE = /\b0x[a-fA-F0-9]{40}\b/g;
  const SOL_RE = /\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/g;
  const EVM_HOSTS = { 'etherscan.io': 'ethereum', 'basescan.org': 'base', 'bscscan.com': 'bsc' };

  function chainName(raw) {
    const c = String(raw || '').toLowerCase();
    if (c === 'sol' || c === 'solana') return 'solana';
    if (c === 'eth' || c === 'ethereum') return 'ethereum';
    if (c === 'bnb' || c === 'bsc') return 'bsc';
    return c;
  }

  /** {address, chain} for a validated address, else null. hint is the chain a link names. */
  function classifyAddress(addr, hint) {
    if (/^0x[a-fA-F0-9]{40}$/.test(addr)) {
      return { address: addr, chain: hint && hint !== 'solana' ? hint : 'evm' };
    }
    if (isSolanaAddress(addr)) return { address: addr, chain: 'solana' };
    return null;
  }

  /** Addresses named by a known token link (pump.fun, dexscreener, explorers, ...). */
  function addressFromUrl(rawUrl) {
    let u;
    try { u = new URL(rawUrl); } catch (e) { return null; }
    const host = u.hostname.replace(/^www\./, '').toLowerCase();
    const seg = u.pathname.split('/').filter(Boolean);
    let addr = '';
    let chain = '';
    if (host === 'pump.fun') { addr = seg[0] === 'coin' ? seg[1] : seg[0]; chain = 'solana'; }
    else if (host === 'dexscreener.com' && seg.length >= 2) { chain = chainName(seg[0]); addr = seg[1]; }
    else if (host === 'birdeye.so' && seg[0] === 'token') { addr = seg[1]; chain = chainName(u.searchParams.get('chain')); }
    else if (host === 'solscan.io' && seg[0] === 'token') { addr = seg[1]; chain = 'solana'; }
    else if (host === 'gmgn.ai' && seg[1] === 'token') { chain = chainName(seg[0]); addr = seg[2]; }
    else if (host === 'photon-sol.tinyastro.io') { const i = seg.indexOf('lp'); if (i >= 0) addr = seg[i + 1]; chain = 'solana'; }
    else if (host === 'jup.ag' && seg[0] === 'swap' && seg[1]) { const parts = seg[1].split('-'); addr = parts[parts.length - 1]; chain = 'solana'; }
    else if (EVM_HOSTS[host] && seg[0] === 'token') { addr = seg[1]; chain = EVM_HOSTS[host]; }
    if (!addr) return null;
    try { addr = decodeURIComponent(addr); } catch (e) { /* keep raw */ }
    const hit = classifyAddress(addr, chain);
    return hit ? { ...hit, host } : null;
  }

  /**
   * Every address in a piece of text and a list of expanded URLs.
   * @returns {Array<{address, chain, pumpfun, source}>} deduped by address
   */
  function findAddresses(text, urls, source) {
    const out = new Map();
    const add = (hit, src) => {
      if (!hit) return;
      const key = hit.chain === 'solana' ? hit.address : hit.address.toLowerCase();
      const prev = out.get(key);
      // A link that names the chain beats a bare 0x match in the text
      if (prev && !(prev.chain === 'evm' && hit.chain !== 'evm' && hit.chain !== 'solana')) return;
      out.set(key, {
        address: hit.address,
        chain: hit.chain,
        pumpfun: hit.chain === 'solana' && /pump$/.test(hit.address),
        source: src,
      });
    };
    for (const url of urls || []) {
      const hit = addressFromUrl(url);
      if (hit) add(hit, source + ':' + hit.host);
    }
    const t = String(text || '');
    for (const m of t.matchAll(EVM_RE)) add({ address: m[0], chain: 'evm' }, source);
    for (const m of t.matchAll(SOL_RE)) if (isSolanaAddress(m[0])) add({ address: m[0], chain: 'solana' }, source);
    return Array.from(out.values());
  }

  // ==========================================
  // TICKERS
  // ==========================================

  const TICKER_RE = /(^|[^\w$])\$([A-Za-z][A-Za-z0-9_]{0,14})(?!\w)/g;

  /** Uppercase $TICKERs from the text and X's own cashtag entities. */
  function findTickers(text, symbols) {
    const out = new Set((symbols || []).map((s) => s.toUpperCase()));
    for (const m of String(text || '').matchAll(TICKER_RE)) out.add(m[2].toUpperCase());
    const ignore = new Set(CONFIG.ignoreTickers.map((t) => t.toUpperCase().replace(/^\$/, '')));
    return Array.from(out).filter((t) => !ignore.has(t));
  }

  // ==========================================
  // GRAPHQL TAP (read-only copy of X's own responses)
  // ==========================================

  const GQL_URL = /\/i\/api\/graphql\//;
  let tap = null;

  function installTap(onPayload) {
    if (tap) return;
    const origFetch = window.fetch;
    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;
    const t = { active: true };
    const patchedFetch = async function (...args) {
      const res = await origFetch.apply(this, args);
      try {
        const url = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) || '';
        if (t.active && GQL_URL.test(url)) {
          const status = res.status;
          if (status === 429) onRateLimit();
          res.clone().json().then((p) => onPayload(p, url, status)).catch(() => { /* not JSON */ });
        }
      } catch (e) { /* never break X's own fetch */ }
      return res;
    };
    const patchedOpen = function (method, url, ...rest) {
      this.__xaUrl = url;
      return origOpen.call(this, method, url, ...rest);
    };
    const patchedSend = function (...args) {
      const url = String(this.__xaUrl || '');
      if (t.active && GQL_URL.test(url)) {
        this.addEventListener('load', () => {
          try {
            if (this.status === 429) onRateLimit();
            onPayload(JSON.parse(this.responseText), url, this.status);
          } catch (e) { /* not JSON */ }
        });
      }
      return origSend.apply(this, args);
    };
    window.fetch = patchedFetch;
    XMLHttpRequest.prototype.open = patchedOpen;
    XMLHttpRequest.prototype.send = patchedSend;
    t.restore = () => {
      t.active = false;
      // Only unwind what is still ours, so another script's patch survives
      if (window.fetch === patchedFetch) window.fetch = origFetch;
      if (XMLHttpRequest.prototype.open === patchedOpen) XMLHttpRequest.prototype.open = origOpen;
      if (XMLHttpRequest.prototype.send === patchedSend) XMLHttpRequest.prototype.send = origSend;
    };
    tap = t;
  }

  function removeTap() {
    if (tap) { tap.restore(); tap = null; }
  }

  /** Tweet nodes in a payload; recursion stops at each tweet, ads are skipped. */
  function collectTweetNodes(node, out, depth = 0) {
    if (!node || typeof node !== 'object' || depth > 80) return;
    if (Array.isArray(node)) { for (const n of node) collectTweetNodes(n, out, depth + 1); return; }
    if (typeof node.entryId === 'string' && node.entryId.includes('promoted')) return;
    const cand = node.__typename === 'TweetWithVisibilityResults' ? node.tweet : node;
    if (cand && cand.rest_id && cand.legacy && typeof cand.legacy.full_text === 'string') { out.push(cand); return; }
    for (const k of Object.keys(node)) collectTweetNodes(node[k], out, depth + 1);
  }

  const num = (...vals) => { for (const v of vals) if (typeof v === 'number' && Number.isFinite(v)) return v; return null; };
  const toIso = (s) => { const d = s ? new Date(s) : null; return d && !Number.isNaN(d.getTime()) ? d.toISOString() : null; };

  /** Author fields from either the legacy or the newer core/profile_bio shape. */
  function parseUser(userResult) {
    const u = (userResult && (userResult.result || userResult)) || null;
    if (!u || !u.rest_id) return null;
    const legacy = u.legacy || {};
    const core = u.core || {};
    const ent = legacy.entities || {};
    const urls = [];
    for (const k of ['description', 'url']) {
      for (const x of (ent[k] && ent[k].urls) || []) if (x.expanded_url) urls.push(x.expanded_url);
    }
    return {
      id: u.rest_id,
      handle: core.screen_name || legacy.screen_name || '',
      name: core.name || legacy.name || '',
      bio: legacy.description || (u.profile_bio && u.profile_bio.description) || '',
      urls,
      followers: num(legacy.followers_count, u.relationship_counts && u.relationship_counts.followers),
      following: num(legacy.friends_count, u.relationship_counts && u.relationship_counts.following),
      postsCount: num(legacy.statuses_count),
      verified: !!(u.is_blue_verified || (u.verification && u.verification.verified) || legacy.verified),
      defaultAvatar: !!legacy.default_profile_image,
      createdAt: toIso(core.created_at || legacy.created_at),
    };
  }

  /** Expanded links inside a card, including unified cards (JSON in a string). */
  function cardUrls(raw) {
    const out = [];
    const card = raw.card && raw.card.legacy;
    if (!card) return out;
    const visit = (v, depth) => {
      if (depth > 12 || v == null) return;
      if (typeof v === 'string') { if (/^https?:\/\//.test(v) && !/^https?:\/\/(t\.co|pbs\.twimg\.com)\//.test(v)) out.push(v); return; }
      if (Array.isArray(v)) { for (const x of v) visit(x, depth + 1); return; }
      if (typeof v === 'object') for (const k of Object.keys(v)) visit(v[k], depth + 1);
    };
    for (const bv of card.binding_values || []) {
      const s = bv && bv.value && bv.value.string_value;
      if (typeof s !== 'string') continue;
      if (bv.key === 'unified_card') { try { visit(JSON.parse(s), 0); } catch (e) { /* not JSON */ } }
      else visit(s, 0);
    }
    return out;
  }

  /** A compact post record, with the reposted and quoted posts parsed one level deep. */
  function parseTweet(raw, nested) {
    const legacy = raw.legacy || {};
    const author = parseUser(raw.core && raw.core.user_results) || { id: '', handle: '', name: '', bio: '', urls: [], followers: null, createdAt: null };
    const note = raw.note_tweet && raw.note_tweet.note_tweet_results && raw.note_tweet.note_tweet_results.result;
    const text = (note && note.text) || legacy.full_text || '';
    const urls = ((legacy.entities && legacy.entities.urls) || []).map((x) => x.expanded_url).filter(Boolean);
    if (note && note.entity_set && Array.isArray(note.entity_set.urls)) {
      for (const x of note.entity_set.urls) if (x.expanded_url) urls.push(x.expanded_url);
    }
    urls.push(...cardUrls(raw));
    const unwrap = (r) => { const n = r && (r.__typename === 'TweetWithVisibilityResults' ? r.tweet : r); return n && n.rest_id && n.legacy ? n : null; };
    const rt = nested ? null : unwrap(legacy.retweeted_status_result && legacy.retweeted_status_result.result);
    const qt = nested ? null : unwrap(raw.quoted_status_result && raw.quoted_status_result.result);
    return {
      id: raw.rest_id,
      url: `https://x.com/${author.handle || 'i'}/status/${raw.rest_id}`,
      author,
      text,
      urls: Array.from(new Set(urls)),
      symbols: ((legacy.entities && legacy.entities.symbols) || []).map((x) => String(x.text || '').toUpperCase()).filter(Boolean),
      createdAt: toIso(legacy.created_at),
      lang: legacy.lang || '',
      replyTo: legacy.in_reply_to_status_id_str ? { id: legacy.in_reply_to_status_id_str, handle: legacy.in_reply_to_screen_name || '' } : null,
      metrics: {
        likes: legacy.favorite_count || 0,
        reposts: legacy.retweet_count || 0,
        replies: legacy.reply_count || 0,
        quotes: legacy.quote_count || 0,
        views: raw.views && raw.views.count ? parseInt(raw.views.count, 10) : null,
      },
      retweeted: rt ? parseTweet(rt, true) : null,
      quoted: qt ? parseTweet(qt, true) : null,
      source: 'graphql',
    };
  }

  // ==========================================
  // LEDGER STORAGE (IndexedDB, falls back to memory)
  // ==========================================

  const DB_NAME = 'xactions-' + ID;
  const STORE = 'calls';
  let db = null;

  function openDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'postId' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function dbAll() {
    return new Promise((resolve, reject) => {
      const req = db.transaction(STORE, 'readonly').objectStore(STORE).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  }

  function dbPut(rec) {
    if (!db) return Promise.resolve();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(rec);
      tx.oncomplete = () => resolve();
      tx.onerror = () => { console.warn('📒 Could not save a call:', tx.error); resolve(); };
    });
  }

  function dbClear() {
    if (!db) return Promise.resolve();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  }

  // ==========================================
  // STATE
  // ==========================================

  const state = {
    calls: new Map(),       // post id -> call record
    seenIds: new Set(),     // post ids read this session
    gqlIds: new Set(),
    running: false,
    rateLimitedAt: 0,
    newThisRun: 0,
    knownStreak: 0,
    searchChunk: 0,
  };
  let runToken = 0;

  function onRateLimit() { state.rateLimitedAt = Date.now(); }

  const RESERVED = new Set(['home', 'search', 'explore', 'i', 'notifications', 'messages', 'settings', 'compose', 'hashtag', 'lists']);

  function profileHandle() {
    const seg = location.pathname.split('/').filter(Boolean)[0] || '';
    return seg && !RESERVED.has(seg.toLowerCase()) && /^\w{1,15}$/.test(seg) ? seg : '';
  }

  function savedAccounts() {
    try {
      const v = JSON.parse(localStorage.getItem(LS_ACCOUNTS) || 'null');
      if (Array.isArray(v)) return v;
    } catch (e) { /* ignore */ }
    return CONFIG.accounts;
  }

  function cleanHandles(list) {
    return Array.from(new Set((list || []).map((h) => String(h).trim().replace(/^@/, '')).filter((h) => /^\w{1,15}$/.test(h))));
  }

  /** Tracked handles, lowercased. An empty list means "the profile you are on". */
  function tracked() {
    const list = cleanHandles(savedAccounts());
    if (list.length) return new Set(list.map((h) => h.toLowerCase()));
    const p = profileHandle();
    return new Set(p ? [p.toLowerCase()] : []);
  }

  function setAccounts(list) {
    const clean = cleanHandles(list);
    try { localStorage.setItem(LS_ACCOUNTS, JSON.stringify(clean)); } catch (e) { console.warn('📒 Could not save accounts:', e); }
    state.searchChunk = 0;
    if (accountsInput) accountsInput.value = clean.join(', ');
    scheduleRender();
    return clean;
  }

  function considerPost(rec) {
    if (!rec || !rec.id) return;
    const fresh = !state.seenIds.has(rec.id);
    state.seenIds.add(rec.id); // every post counts for "did the scroll load anything"

    const who = tracked();
    if (!rec.author.handle || !who.has(rec.author.handle.toLowerCase())) return;
    // The GraphQL copy of a post first read from the DOM is read again:
    // only it carries the expanded links and the full text.
    if (rec.source === 'graphql') {
      if (state.gqlIds.has(rec.id)) return;
      state.gqlIds.add(rec.id);
    } else if (!fresh) {
      return;
    }

    let kind = 'post';
    let body = rec;
    if (rec.retweeted) {
      if (!CONFIG.includeReposts) return;
      kind = 'repost';
      body = rec.retweeted;
    } else if (rec.replyTo) {
      if (!CONFIG.includeReplies) return;
      kind = 'reply';
    } else if (rec.quoted) {
      kind = 'quote';
    }

    const cas = findAddresses(body.text, body.urls, 'post');
    if (CONFIG.includeQuotedCAs && body.quoted) {
      const seen = new Set(cas.map((c) => c.address));
      for (const c of findAddresses(body.quoted.text, body.quoted.urls, 'quoted')) if (!seen.has(c.address)) cas.push(c);
    }
    const tickers = findTickers(body.text, body.symbols);
    if (CONFIG.requireCA && !cas.length) return;
    if (!cas.length && !tickers.length) return;

    const existing = state.calls.get(rec.id);
    if (existing && !(existing.source === 'dom' && rec.source === 'graphql')) {
      state.knownStreak++;
      return;
    }
    state.knownStreak = 0;
    const call = {
      postId: rec.id,
      url: rec.url,
      handle: rec.author.handle,
      accountId: rec.author.id || '',
      name: rec.author.name || '',
      postedAt: rec.createdAt,
      loggedAt: existing ? existing.loggedAt : nowIso(),
      kind,
      text: body.text,
      cas,
      tickers,
      quotedUrl: body.quoted ? body.quoted.url : '',
      repostOfUrl: kind === 'repost' ? body.url : '',
      replyToUrl: rec.replyTo ? `https://x.com/${rec.replyTo.handle || 'i'}/status/${rec.replyTo.id}` : '',
      metricsAtLog: rec.metrics || null,
      source: rec.source,
    };
    if (!existing) {
      state.newThisRun++;
      console.log(`📒 New call by @${call.handle}: ${[...tickers.map((t) => '$' + t), ...cas.map((c) => c.address)].join(' ')}  ${call.url}`);
    }
    state.calls.set(rec.id, call);
    dbPut(call);
  }

  function onPayload(payload) {
    const nodes = [];
    try { collectTweetNodes(payload, nodes); } catch (e) { return; }
    for (const node of nodes) {
      try { considerPost(parseTweet(node, false)); } catch (e) { /* skip */ }
    }
    scheduleRender();
  }

  /** Posts already on screen before the script was pasted (text only, upgraded later). */
  function domSweep() {
    document.querySelectorAll('article[data-testid="tweet"]').forEach((art) => {
      try {
        const time = art.querySelector('a[href*="/status/"] time');
        const a = time && time.closest('a');
        const m = a && a.getAttribute('href').match(/^\/([^/]+)\/status\/(\d+)/);
        if (!m || state.seenIds.has(m[2])) return;
        // Reposts and pinned posts carry a social context line; skip reposts here
        const ctx = art.querySelector('[data-testid="socialContext"]');
        if (ctx && ctx.closest('a')) return;
        const textEl = art.querySelector('[data-testid="tweetText"]');
        considerPost({
          id: m[2],
          url: `https://x.com/${m[1]}/status/${m[2]}`,
          author: { id: '', handle: m[1], name: '' },
          text: textEl ? textEl.textContent : '',
          urls: [],
          symbols: [],
          createdAt: toIso(time.getAttribute('datetime')),
          replyTo: null,
          retweeted: null,
          quoted: null,
          metrics: null,
          source: 'dom',
        });
      } catch (e) { /* skip */ }
    });
    scheduleRender();
  }

  // ==========================================
  // SCROLL LOOP AND NAVIGATION
  // ==========================================

  function rateLimitShown() {
    const toast = document.querySelector('[data-testid="toast"]');
    if (toast && /rate limit|try again later/i.test(toast.textContent || '')) return true;
    return Array.from(document.querySelectorAll('button, [role="button"]'))
      .some((b) => /^(retry|try again)$/i.test((b.textContent || '').trim()));
  }

  async function start() {
    if (state.running) return;
    if (!tracked().size) {
      setStatus('No accounts to track. Type handles and press Save, or run this on a profile.');
      return;
    }
    state.running = true;
    state.newThisRun = 0;
    state.knownStreak = 0;
    const token = ++runToken;
    const startedAt = Date.now();
    let stalls = 0;
    setStatus('Scanning...');
    domSweep();
    for (let i = 0; i < CONFIG.maxScrolls; i++) {
      if (token !== runToken) return;
      const before = state.seenIds.size;
      window.scrollBy(0, Math.max(window.innerHeight * 2, 1200));
      await sleep(CONFIG.scrollDelay + Math.floor(Math.random() * 800));
      if (token !== runToken) return;
      domSweep();
      if (state.rateLimitedAt > startedAt || rateLimitShown()) {
        finish('X is rate limiting (429 or a Retry button). Stopped. Wait a few minutes, then scan again.');
        return;
      }
      if (CONFIG.stopAfterKnown > 0 && state.knownStreak >= CONFIG.stopAfterKnown) {
        finish(`Reached calls already in the ledger (${state.knownStreak} in a row).`);
        return;
      }
      if (state.seenIds.size === before) {
        stalls++;
        if (stalls >= CONFIG.stallLimit) { finish(`Nothing new after ${stalls} scrolls.`); return; }
      } else {
        stalls = 0;
      }
      setStatus(`Scanning... scroll ${i + 1}, ${state.newThisRun} new calls`);
    }
    finish(`Reached maxScrolls (${CONFIG.maxScrolls}).`);
  }

  function stop() {
    if (!state.running) return;
    runToken++;
    finish('Stopped.');
  }

  function finish(msg) {
    state.running = false;
    setStatus(`${msg} ${state.newThisRun} new calls this run, ${state.calls.size} in the ledger.`);
    console.log('📒 ' + statusEl.textContent);
  }

  function spaNavigate(path) {
    history.pushState({}, '', path);
    window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
  }

  /** Open a Latest search for from:a OR from:b, 15 handles at a time, cycling through the groups. */
  async function searchTracked() {
    const list = cleanHandles(savedAccounts());
    if (!list.length) { setStatus('Save some handles first.'); return; }
    const chunks = [];
    for (let i = 0; i < list.length; i += 15) chunks.push(list.slice(i, i + 15));
    const idx = state.searchChunk % chunks.length;
    state.searchChunk = idx + 1;
    const q = chunks[idx].map((h) => 'from:' + h).join(' OR ');
    stop();
    spaNavigate('/search?q=' + encodeURIComponent(q) + '&src=typed_query&f=live');
    setStatus(`Opened search group ${idx + 1} of ${chunks.length}. Starting the scan shortly...`);
    await sleep(3000);
    start();
  }

  // ==========================================
  // EXPORT
  // ==========================================

  function calls() {
    return Array.from(state.calls.values()).sort((a, b) => String(b.postedAt || '').localeCompare(String(a.postedAt || '')));
  }

  function csvCell(v) {
    if (typeof v === 'number') return String(v);
    let s = v == null ? '' : String(v);
    if (/^[=+\-@]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }

  /** One row per call and asset, so each row can be graded against one price chart. */
  function toCSV() {
    const cols = ['postedAt', 'handle', 'asset', 'assetType', 'chain', 'pumpfun', 'kind', 'url', 'text', 'loggedAt', 'likesAtLog', 'repostsAtLog', 'viewsAtLog', 'quotedUrl', 'repostOfUrl', 'postId', 'source'];
    const rows = [cols.map(csvCell).join(',')];
    for (const c of calls()) {
      const assets = [
        ...c.cas.map((x) => ({ asset: x.address, type: 'ca', chain: x.chain, pumpfun: x.pumpfun })),
        ...c.tickers.map((t) => ({ asset: '$' + t, type: 'ticker', chain: '', pumpfun: '' })),
      ];
      const m = c.metricsAtLog || {};
      for (const a of assets) {
        rows.push([
          c.postedAt || '', c.handle, a.asset, a.type, a.chain, a.pumpfun, c.kind, c.url, c.text, c.loggedAt,
          m.likes == null ? '' : m.likes, m.reposts == null ? '' : m.reposts, m.views == null ? '' : m.views,
          c.quotedUrl, c.repostOfUrl, c.postId, c.source,
        ].map(csvCell).join(','));
      }
    }
    return rows.join('\r\n');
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

  function exportAs(format = 'json') {
    if (format === 'csv') download(toCSV(), 'csv', 'text/csv;charset=utf-8');
    else download(JSON.stringify({ script: ID, exportedAt: nowIso(), accounts: cleanHandles(savedAccounts()), calls: calls() }, null, 2), 'json', 'application/json');
  }

  async function clearLedger() {
    if (!window.confirm(`Delete all ${state.calls.size} calls from the ledger in this browser? Export first if you want a copy.`)) return;
    state.calls.clear();
    state.seenIds.clear();
    state.gqlIds.clear();
    await dbClear();
    setStatus('Ledger cleared.');
    scheduleRender();
  }

  // ==========================================
  // PANEL
  // ==========================================

  const host = document.createElement('div');
  host.id = 'xactions-' + ID;
  host.style.cssText = 'position:fixed;top:64px;right:16px;z-index:2147483646;';
  const root = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = `
    .p{width:640px;max-width:calc(100vw - 32px);background:#15181c;color:#e7e9ea;border:1px solid #2f3336;border-radius:12px;font:12px/1.4 -apple-system,system-ui,sans-serif;box-shadow:0 8px 28px rgba(0,0,0,.5)}
    .h{display:flex;align-items:center;gap:8px;padding:8px 10px;cursor:move;border-bottom:1px solid #2f3336;user-select:none}
    .h b{flex:1;font-size:13px}
    .b{padding:8px 10px;max-height:70vh;overflow:auto}
    button{background:#1d9bf0;color:#fff;border:0;border-radius:999px;padding:4px 10px;font:inherit;cursor:pointer}
    button.g{background:#2f3336}
    .row{display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:6px}
    .st{color:#8b98a5;margin-bottom:6px}
    table{width:100%;border-collapse:collapse}
    th,td{text-align:left;padding:4px;border-bottom:1px solid #22262a;vertical-align:top}
    th{color:#8b98a5;font-weight:600;position:sticky;top:0;background:#15181c}
    td.addr{font-family:ui-monospace,monospace;font-size:11px;word-break:break-all;max-width:180px}
    a{color:#1d9bf0;text-decoration:none;margin-right:6px}
    .tag{display:inline-block;background:#2f3336;border-radius:4px;padding:0 4px;margin-left:4px;font-size:10px}
    .act button{padding:2px 6px;font-size:11px;margin-right:4px}
    input{background:#000;color:#e7e9ea;border:1px solid #2f3336;border-radius:6px;padding:3px 6px;font:inherit}
    select{background:#000;color:#e7e9ea;border:1px solid #2f3336;border-radius:6px;font:inherit}
  `;
  root.appendChild(style);

  function el(tag, props, kids) {
    const n = document.createElement(tag);
    if (props) for (const k of Object.keys(props)) {
      if (k === 'text') n.textContent = props[k];
      else if (k === 'on') for (const ev of Object.keys(props.on)) n.addEventListener(ev, props.on[ev]);
      else n.setAttribute(k, props[k]);
    }
    for (const kid of kids || []) if (kid) n.appendChild(kid);
    return n;
  }

  const statusEl = el('div', { class: 'st' });
  const summaryEl = el('div', { class: 'st' });
  const accountsInput = el('input', { placeholder: 'handles, comma separated', size: '40' });
  const tbody = el('tbody');
  const body = el('div', { class: 'b' }, [
    el('div', { class: 'row' }, [
      accountsInput,
      el('button', { class: 'g', text: 'Save', on: { click: () => { setAccounts(accountsInput.value.split(',')); setStatus('Accounts saved.'); } } }),
    ]),
    el('div', { class: 'row' }, [
      el('button', { text: 'Scan', on: { click: () => start() } }),
      el('button', { class: 'g', text: 'Stop', on: { click: () => stop() } }),
      el('button', { class: 'g', text: 'Search tracked', on: { click: () => searchTracked() } }),
      el('button', { class: 'g', text: 'CSV', on: { click: () => exportAs('csv') } }),
      el('button', { class: 'g', text: 'JSON', on: { click: () => exportAs('json') } }),
      el('button', { class: 'g', text: 'Clear ledger', on: { click: () => clearLedger() } }),
    ]),
    statusEl,
    summaryEl,
    el('table', {}, [
      el('thead', {}, [el('tr', {}, ['Posted', 'Account', 'Assets', 'Text'].map((h) => el('th', { text: h })))]),
      tbody,
    ]),
  ]);
  const collapseBtn = el('button', { class: 'g', text: '-' });
  const header = el('div', { class: 'h' }, [
    el('b', { text: '📒 Callout Ledger' }),
    collapseBtn,
    el('button', { class: 'g', text: '×', on: { click: () => destroy() } }),
  ]);
  collapseBtn.addEventListener('click', () => {
    const hidden = body.style.display === 'none';
    body.style.display = hidden ? '' : 'none';
    collapseBtn.textContent = hidden ? '-' : '+';
  });
  root.appendChild(el('div', { class: 'p' }, [header, body]));

  // Drag by the header
  header.addEventListener('mousedown', (ev) => {
    if (ev.target.tagName === 'BUTTON') return;
    const r = host.getBoundingClientRect();
    const dx = ev.clientX - r.left;
    const dy = ev.clientY - r.top;
    const move = (e) => {
      host.style.left = Math.max(0, e.clientX - dx) + 'px';
      host.style.top = Math.max(0, e.clientY - dy) + 'px';
      host.style.right = 'auto';
    };
    const up = () => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  });

  function setStatus(msg) { statusEl.textContent = msg; }

  let renderTimer = 0;
  function scheduleRender() {
    if (renderTimer) return;
    renderTimer = setTimeout(() => { renderTimer = 0; render(); }, 300);
  }

  function shortAddr(a) { return a.length > 16 ? a.slice(0, 5) + '…' + a.slice(-5) : a; }

  function render() {
    const all = calls();
    const per = {};
    for (const c of all) per[c.handle] = (per[c.handle] || 0) + 1;
    const who = Array.from(tracked());
    summaryEl.textContent = `${all.length} calls in the ledger. Tracking: ${who.length ? who.map((h) => '@' + h).join(' ') : '(none yet)'}. ` +
      Object.keys(per).sort((a, b) => per[b] - per[a]).slice(0, 12).map((h) => `@${h} ${per[h]}`).join(', ');
    tbody.textContent = '';
    for (const c of all.slice(0, CONFIG.recentRows)) {
      const assets = el('td', { class: 'addr' });
      for (const t of c.tickers) assets.appendChild(el('span', { class: 'tag', text: '$' + t }));
      for (const x of c.cas) assets.appendChild(el('span', { class: 'tag', title: x.address, text: shortAddr(x.address) + (x.pumpfun ? ' pump' : '') }));
      tbody.appendChild(el('tr', {}, [
        el('td', {}, [el('a', { href: c.url, target: '_blank', rel: 'noopener noreferrer', text: c.postedAt ? c.postedAt.slice(0, 16).replace('T', ' ') : 'post' })]),
        el('td', { text: '@' + c.handle + (c.kind !== 'post' ? ' (' + c.kind + ')' : '') }),
        assets,
        el('td', { text: c.text.replace(/\s+/g, ' ').slice(0, 140) }),
      ]));
    }
  }

  function destroy() {
    runToken++;
    state.running = false;
    removeTap();
    clearTimeout(renderTimer);
    host.remove();
    if (db) { try { db.close(); } catch (e) { /* ignore */ } }
    if (window.XActions[ID] === api) delete window.XActions[ID];
  }

  const api = {
    start,
    stop,
    calls,
    setAccounts,
    searchTracked,
    export: exportAs,
    clearLedger,
    destroy,
    config: CONFIG,
  };
  window.XActions[ID] = api;

  document.body.appendChild(host);
  accountsInput.value = cleanHandles(savedAccounts()).join(', ');
  setStatus('Loading the ledger...');
  openDb()
    .then((d) => { db = d; return dbAll(); })
    .then((rows) => {
      for (const r of rows) if (r && r.postId) state.calls.set(r.postId, r);
      setStatus(`Ledger loaded: ${state.calls.size} calls. Press Scan.`);
    })
    .catch((e) => {
      db = null;
      setStatus('IndexedDB is not available here, so calls are kept only until you reload. Export before leaving.');
      console.warn('📒 IndexedDB unavailable:', e);
    })
    .finally(() => {
      installTap(onPayload);
      domSweep();
      scheduleRender();
    });
  console.log('📒 Callout Ledger ready. Read-only: it logs calls, it never buys, sells or clicks anything.');
})();
