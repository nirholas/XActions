// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🔎 Contract Address Scanner
 * ============================================================
 *
 * @name        contractAddressScanner.js
 * @description Scroll any search, profile, list or timeline and collect every token contract
 *              address posted there (Solana and EVM), with first poster, mention count and authors.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com (any page): a search, a profile, a list or your home timeline
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. A panel opens on the right. Press "Scan" to auto-scroll, or scroll by hand:
 *    the script reads every post X loads either way
 * 5. Each address gets a row with Copy, DexScreener, pump.fun and Solscan or
 *    Etherscan links (they open in a new tab when you click them)
 * 6. Export CSV or JSON from the panel, or from the console:
 *    XActions.contractAddressScanner.export('csv')
 *
 * WHAT IT READS
 * The script listens to the GraphQL responses the X web app downloads while you
 * scroll (SearchTimeline, UserTweets, ListLatestTweetsTimeline, HomeTimeline, ...).
 * It looks for addresses in the full post text (long posts included), in the
 * expanded links (pump.fun, dexscreener, birdeye, solscan, gmgn, photon, jup.ag,
 * etherscan, basescan, bscscan) and card links, and in the name, bio and bio link
 * of every author it sees. Solana candidates are base58-decoded and kept only when
 * they decode to exactly 32 bytes. EVM addresses are labeled "evm" unless a link
 * names the chain.
 *
 * WHAT IT DOES NOT DO
 * Read-only. It never clicks anything on X, never buys, sells or connects to a
 * wallet, and cannot fetch prices: x.com's Content-Security-Policy blocks requests
 * to other sites. Price, liquidity and holder checks happen in the tools behind the
 * links. A posted address is not an endorsement; many are scams.
 *
 * Console API: window.XActions.contractAddressScanner
 *   .start() .stop() .data() .posts() .export('csv'|'json') .clear() .destroy()
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * maxScrolls        stop the auto-scroll after this many scrolls
 * scrollDelay       ms to wait after each scroll (random jitter is added)
 * stallLimit        stop after this many scrolls that load no new posts
 * maxPosts          stop after reading this many posts
 * includeSolana     collect Solana addresses
 * includeEvm        collect EVM (0x) addresses
 * pumpfunOnly       show only Solana mints that end in "pump"
 * scanBios          also scan the bio, bio link and name of every author seen
 * examplesPerAddress  how many example posts to keep per address
 * maxRows           most rows drawn in the panel table (exports include all)
 */

(() => {
  'use strict';

  const ID = 'contractAddressScanner';

  const CONFIG = {
    maxScrolls: 200,        // stop the auto-scroll after this many scrolls
    scrollDelay: 1800,      // ms to wait after each scroll
    stallLimit: 4,          // stop after this many scrolls with nothing new
    maxPosts: 5000,         // stop after reading this many posts
    includeSolana: true,    // collect Solana addresses
    includeEvm: true,       // collect EVM (0x) addresses
    pumpfunOnly: false,     // show only mints ending in "pump"
    scanBios: true,         // scan author bios, bio links and names too
    examplesPerAddress: 3,  // example posts kept per address
    maxRows: 300,           // rows drawn in the panel (exports include all)
  };

  window.XActions = window.XActions || {};
  if (window.XActions[ID] && typeof window.XActions[ID].destroy === 'function') {
    try { window.XActions[ID].destroy(); } catch (e) { /* ignore */ }
  }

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

  /** User objects that are not inside a tweet (profile header, user lists). */
  function collectUserNodes(node, out, depth = 0) {
    if (!node || typeof node !== 'object' || depth > 80) return;
    if (Array.isArray(node)) { for (const n of node) collectUserNodes(n, out, depth + 1); return; }
    if (node.legacy && typeof node.legacy.full_text === 'string') return;
    if (node.__typename === 'User' && node.rest_id) { out.push(node); return; }
    for (const k of Object.keys(node)) collectUserNodes(node[k], out, depth + 1);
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
  // STATE
  // ==========================================

  const state = {
    posts: new Map(),       // post id -> record (only posts that carried an address)
    seenIds: new Set(),     // every post id read
    gqlIds: new Set(),      // post ids read from a GraphQL response
    bioScanned: new Set(),  // user ids whose bio was scanned
    addrs: new Map(),       // address key -> entry
    running: false,
    rateLimitedAt: 0,
    status: 'Listening. Scroll, or press Scan.',
  };
  let runToken = 0;

  function onRateLimit() {
    state.rateLimitedAt = Date.now();
  }

  function addrKey(hit) { return hit.chain === 'solana' ? hit.address : hit.address.toLowerCase(); }

  function entryFor(hit) {
    const key = addrKey(hit);
    let e = state.addrs.get(key);
    if (!e) {
      e = {
        address: hit.address,
        chain: hit.chain,
        pumpfun: hit.pumpfun,
        firstSeenAt: null,     // earliest post time seen for it
        firstPoster: '',       // handle of that earliest post
        firstPostUrl: '',
        capturedAt: nowIso(),  // when this script first saw it
        postIds: new Set(),
        authors: new Set(),
        bioOf: new Set(),
        sources: new Set(),
        examples: [],
      };
      state.addrs.set(key, e);
    } else if (e.chain === 'evm' && hit.chain !== 'evm' && hit.chain !== 'solana') {
      e.chain = hit.chain;
    }
    return e;
  }

  function notePost(rec) {
    if (!rec || !rec.id) return;
    // A post read from the DOM is read again when its GraphQL copy arrives,
    // because only that copy carries the expanded links and the full text.
    if (rec.source === 'graphql') {
      if (state.gqlIds.has(rec.id)) return;
      state.gqlIds.add(rec.id);
    } else if (state.seenIds.has(rec.id)) {
      return;
    }
    state.seenIds.add(rec.id);
    const hits = findAddresses(rec.text, rec.urls, 'post');
    if (hits.length) {
      state.posts.set(rec.id, { id: rec.id, url: rec.url, handle: rec.author.handle, createdAt: rec.createdAt, text: rec.text, source: rec.source });
    }
    for (const hit of hits) {
      const e = entryFor(hit);
      e.sources.add(hit.source);
      if (rec.author.handle) e.authors.add(rec.author.handle);
      if (!e.postIds.has(rec.id)) {
        e.postIds.add(rec.id);
        if (e.examples.length < CONFIG.examplesPerAddress) {
          e.examples.push({ url: rec.url, handle: rec.author.handle, createdAt: rec.createdAt, text: rec.text.slice(0, 280) });
        }
      }
      if (rec.createdAt && (!e.firstSeenAt || rec.createdAt < e.firstSeenAt)) {
        e.firstSeenAt = rec.createdAt;
        e.firstPoster = rec.author.handle;
        e.firstPostUrl = rec.url;
      }
    }
    if (CONFIG.scanBios) noteUser(rec.author);
  }

  function noteUser(user) {
    if (!user || !user.id || state.bioScanned.has(user.id)) return;
    state.bioScanned.add(user.id);
    const hits = findAddresses(user.name + '\n' + user.bio, user.urls, 'bio');
    for (const hit of hits) {
      const e = entryFor(hit);
      e.sources.add(hit.source);
      if (user.handle) e.bioOf.add(user.handle);
    }
  }

  function onPayload(payload) {
    const nodes = [];
    try { collectTweetNodes(payload, nodes); } catch (e) { return; }
    for (const node of nodes) {
      try {
        const rec = parseTweet(node, false);
        // A repost's own text is a truncated "RT @..." copy: read the original instead
        if (rec.retweeted) notePost(rec.retweeted); else notePost(rec);
        if (rec.quoted) notePost(rec.quoted);
        if (rec.retweeted && CONFIG.scanBios) noteUser(rec.author);
      } catch (e) { /* one bad node never stops the batch */ }
    }
    if (CONFIG.scanBios) {
      const users = [];
      try { collectUserNodes(payload, users); } catch (e) { /* ignore */ }
      for (const u of users) { try { noteUser(parseUser(u)); } catch (e) { /* ignore */ } }
    }
    scheduleRender();
  }

  /** Posts already on screen before the script was pasted (text only). */
  function domSweep() {
    document.querySelectorAll('article[data-testid="tweet"]').forEach((art) => {
      try {
        const link = art.querySelector('a[href*="/status/"] time');
        const a = link && link.closest('a');
        const m = a && a.getAttribute('href').match(/^\/([^/]+)\/status\/(\d+)/);
        if (!m || state.seenIds.has(m[2])) return;
        const textEl = art.querySelector('[data-testid="tweetText"]');
        notePost({
          id: m[2],
          url: `https://x.com/${m[1]}/status/${m[2]}`,
          author: { id: '', handle: m[1], name: '', bio: '', urls: [] },
          text: textEl ? textEl.textContent : '',
          urls: [],
          createdAt: toIso(link.getAttribute('datetime')),
          source: 'dom',
        });
      } catch (e) { /* skip */ }
    });
    scheduleRender();
  }

  // ==========================================
  // SCROLL LOOP
  // ==========================================

  function rateLimitShown() {
    const toast = document.querySelector('[data-testid="toast"]');
    if (toast && /rate limit|try again later/i.test(toast.textContent || '')) return true;
    return Array.from(document.querySelectorAll('button, [role="button"]'))
      .some((b) => /^(retry|try again)$/i.test((b.textContent || '').trim()));
  }

  async function start() {
    if (state.running) return;
    state.running = true;
    const token = ++runToken;
    const startedAt = Date.now();
    let stalls = 0;
    setStatus('Scanning...');
    domSweep();
    for (let i = 0; i < CONFIG.maxScrolls; i++) {
      if (token !== runToken) return;
      const before = state.seenIds.size;
      window.scrollBy(0, Math.max(window.innerHeight * 2, 1200));
      await sleep(CONFIG.scrollDelay + Math.floor(Math.random() * 700));
      if (token !== runToken) return;
      domSweep();
      if (state.rateLimitedAt > startedAt || rateLimitShown()) {
        finish('X is rate limiting (429 or a Retry button). Stopped. Wait a few minutes before scanning again.');
        return;
      }
      if (state.seenIds.size >= CONFIG.maxPosts) { finish(`Read ${state.seenIds.size} posts (maxPosts). Done.`); return; }
      if (state.seenIds.size === before) {
        stalls++;
        if (stalls >= CONFIG.stallLimit) { finish(`Nothing new after ${stalls} scrolls. Done.`); return; }
      } else {
        stalls = 0;
      }
      setStatus(`Scanning... scroll ${i + 1}, ${state.seenIds.size} posts read`);
    }
    finish(`Reached maxScrolls (${CONFIG.maxScrolls}).`);
  }

  function stop() {
    if (!state.running) return;
    runToken++;
    finish('Stopped. Still listening while you scroll.');
  }

  function finish(msg) {
    state.running = false;
    setStatus(msg);
    console.log('🔎 ' + msg + ` ${visibleEntries().length} addresses.`);
  }

  // ==========================================
  // DATA AND EXPORT
  // ==========================================

  function plain(e) {
    return {
      address: e.address,
      chain: e.chain,
      pumpfun: e.pumpfun,
      mentions: e.postIds.size,
      distinctAuthors: e.authors.size,
      inBios: e.bioOf.size,
      firstPoster: e.firstPoster,
      firstSeenAt: e.firstSeenAt,
      firstPostUrl: e.firstPostUrl,
      capturedAt: e.capturedAt,
      authors: Array.from(e.authors),
      bioOf: Array.from(e.bioOf),
      sources: Array.from(e.sources),
      examples: e.examples,
      links: links(e),
    };
  }

  function links(e) {
    const out = { dexscreener: 'https://dexscreener.com/search?q=' + encodeURIComponent(e.address) };
    if (e.chain === 'solana') {
      out.pumpfun = 'https://pump.fun/coin/' + e.address;
      out.solscan = 'https://solscan.io/token/' + e.address;
    } else {
      const host = { base: 'basescan.org', bsc: 'bscscan.com' }[e.chain] || 'etherscan.io';
      out.explorer = `https://${host}/token/${e.address}`;
    }
    return out;
  }

  function visibleEntries() {
    return Array.from(state.addrs.values()).filter((e) => {
      if (e.chain === 'solana' && !CONFIG.includeSolana) return false;
      if (e.chain !== 'solana' && !CONFIG.includeEvm) return false;
      if (CONFIG.pumpfunOnly && !e.pumpfun) return false;
      return true;
    });
  }

  function data() {
    return visibleEntries().map(plain).sort((a, b) => b.mentions - a.mentions || b.distinctAuthors - a.distinctAuthors);
  }

  function csvCell(v) {
    if (typeof v === 'number') return String(v);
    let s = v == null ? '' : String(v);
    if (/^[=+\-@]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }

  function toCSV() {
    const cols = ['address', 'chain', 'pumpfun', 'mentions', 'distinctAuthors', 'inBios', 'firstPoster', 'firstSeenAt', 'firstPostUrl', 'capturedAt', 'authors', 'bioOf', 'sources', 'exampleUrls', 'dexscreener'];
    const rows = [cols.map(csvCell).join(',')];
    for (const d of data()) {
      rows.push([
        d.address, d.chain, d.pumpfun, d.mentions, d.distinctAuthors, d.inBios, d.firstPoster, d.firstSeenAt || '',
        d.firstPostUrl, d.capturedAt, d.authors.join(' '), d.bioOf.join(' '), d.sources.join(' '),
        d.examples.map((x) => x.url).join(' '), d.links.dexscreener,
      ].map(csvCell).join(','));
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
    else download(JSON.stringify({ script: ID, exportedAt: nowIso(), page: location.href, postsRead: state.seenIds.size, addresses: data() }, null, 2), 'json', 'application/json');
  }

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (e2) { /* ignore */ }
      ta.remove();
      return ok;
    }
  }

  function clear() {
    state.posts.clear();
    state.seenIds.clear();
    state.gqlIds.clear();
    state.bioScanned.clear();
    state.addrs.clear();
    setStatus('Cleared. Still listening.');
    scheduleRender();
  }

  // ==========================================
  // PANEL (Shadow DOM, all data via textContent)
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
  const countEl = el('span');
  const filterInput = el('input', { placeholder: 'filter by address or handle', size: '22' });
  const sortSel = el('select', {}, [
    el('option', { value: 'mentions', text: 'Most mentions' }),
    el('option', { value: 'authors', text: 'Most authors' }),
    el('option', { value: 'first', text: 'Earliest first post' }),
    el('option', { value: 'captured', text: 'Newest found' }),
  ]);
  const tbody = el('tbody');
  const body = el('div', { class: 'b' }, [
    el('div', { class: 'row' }, [
      el('button', { text: 'Scan', on: { click: () => start() } }),
      el('button', { class: 'g', text: 'Stop', on: { click: () => stop() } }),
      el('button', { class: 'g', text: 'CSV', on: { click: () => exportAs('csv') } }),
      el('button', { class: 'g', text: 'JSON', on: { click: () => exportAs('json') } }),
      el('button', { class: 'g', text: 'Clear', on: { click: () => clear() } }),
    ]),
    statusEl,
    el('div', { class: 'row' }, [countEl, filterInput, sortSel]),
    el('table', {}, [
      el('thead', {}, [el('tr', {}, ['Address', 'Posts', 'Authors', 'First poster', 'First seen', ''].map((h) => el('th', { text: h })))]),
      tbody,
    ]),
  ]);
  const collapseBtn = el('button', { class: 'g', text: '-' });
  const header = el('div', { class: 'h' }, [
    el('b', { text: '🔎 Contract Address Scanner' }),
    collapseBtn,
    el('button', { class: 'g', text: '×', on: { click: () => destroy() } }),
  ]);
  collapseBtn.addEventListener('click', () => {
    const hidden = body.style.display === 'none';
    body.style.display = hidden ? '' : 'none';
    collapseBtn.textContent = hidden ? '-' : '+';
  });
  root.appendChild(el('div', { class: 'p' }, [header, body]));
  filterInput.addEventListener('input', () => scheduleRender());
  sortSel.addEventListener('change', () => scheduleRender());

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

  function setStatus(msg) { state.status = msg; statusEl.textContent = msg; }

  let renderTimer = 0;
  function scheduleRender() {
    if (renderTimer) return;
    renderTimer = setTimeout(() => { renderTimer = 0; render(); }, 300);
  }

  function shortTime(iso) { return iso ? iso.slice(0, 16).replace('T', ' ') : ''; }

  function render() {
    const q = filterInput.value.trim().toLowerCase();
    let rows = data();
    if (q) rows = rows.filter((d) => d.address.toLowerCase().includes(q) || d.authors.some((h) => h.toLowerCase().includes(q)) || d.bioOf.some((h) => h.toLowerCase().includes(q)));
    const sort = sortSel.value;
    if (sort === 'authors') rows.sort((a, b) => b.distinctAuthors - a.distinctAuthors || b.mentions - a.mentions);
    else if (sort === 'first') rows.sort((a, b) => String(a.firstSeenAt || '9').localeCompare(String(b.firstSeenAt || '9')));
    else if (sort === 'captured') rows.sort((a, b) => b.capturedAt.localeCompare(a.capturedAt));
    countEl.textContent = `${rows.length} addresses from ${state.seenIds.size} posts`;
    tbody.textContent = '';
    for (const d of rows.slice(0, CONFIG.maxRows)) {
      const addrCell = el('td', { class: 'addr', title: d.address }, [
        document.createTextNode(d.address),
        el('span', { class: 'tag', text: d.chain }),
        d.pumpfun ? el('span', { class: 'tag', text: 'pump' }) : null,
        d.inBios ? el('span', { class: 'tag', text: 'bio ×' + d.inBios }) : null,
      ]);
      const copyBtn = el('button', { text: 'Copy' });
      copyBtn.addEventListener('click', async () => {
        const ok = await copyText(d.address);
        copyBtn.textContent = ok ? 'Copied' : 'Failed';
        setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1200);
      });
      const linkEls = [el('a', { href: d.links.dexscreener, target: '_blank', rel: 'noopener noreferrer', text: 'Dex' })];
      if (d.links.pumpfun) linkEls.push(el('a', { href: d.links.pumpfun, target: '_blank', rel: 'noopener noreferrer', text: 'pump' }));
      if (d.links.solscan) linkEls.push(el('a', { href: d.links.solscan, target: '_blank', rel: 'noopener noreferrer', text: 'Solscan' }));
      if (d.links.explorer) linkEls.push(el('a', { href: d.links.explorer, target: '_blank', rel: 'noopener noreferrer', text: 'Explorer' }));
      const first = d.firstPoster
        ? el('a', { href: d.firstPostUrl, target: '_blank', rel: 'noopener noreferrer', text: '@' + d.firstPoster })
        : el('span', { text: d.bioOf.length ? 'bio: @' + d.bioOf[0] : '' });
      tbody.appendChild(el('tr', { title: d.examples.map((x) => '@' + x.handle + ': ' + x.text.slice(0, 120)).join('\n') }, [
        addrCell,
        el('td', { text: String(d.mentions) }),
        el('td', { text: String(d.distinctAuthors) }),
        el('td', {}, [first]),
        el('td', { text: shortTime(d.firstSeenAt) }),
        el('td', { class: 'act' }, [copyBtn, ...linkEls]),
      ]));
    }
    if (rows.length > CONFIG.maxRows) {
      tbody.appendChild(el('tr', {}, [el('td', { colspan: '6', text: `${rows.length - CONFIG.maxRows} more in the export.` })]));
    }
  }

  function destroy() {
    runToken++;
    state.running = false;
    removeTap();
    clearTimeout(renderTimer);
    host.remove();
    if (window.XActions[ID] === api) delete window.XActions[ID];
  }

  const api = {
    start,
    stop,
    data,
    posts: () => Array.from(state.posts.values()),
    export: exportAs,
    clear,
    destroy,
    config: CONFIG,
    // Pure helpers, exposed for checking an address by hand
    isSolanaAddress,
    findAddresses,
  };
  window.XActions[ID] = api;

  document.body.appendChild(host);
  installTap(onPayload);
  setStatus(state.status);
  domSweep();
  console.log('🔎 Contract Address Scanner ready. Press Scan in the panel, or call XActions.contractAddressScanner.start(). Read-only: nothing is bought, sold or clicked.');
})();
