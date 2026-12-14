// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🌊 Shill Wave Detector
 * ============================================================
 *
 * @name        shillWaveDetector.js
 * @description Scan a search for a ticker or contract address and flag signs of a coordinated push:
 *              bursts from new or tiny accounts, near-identical text, shared links and same-minute posting.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com/search and search for a $TICKER or contract address (the Latest tab works best)
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. Press "Scan". The script scrolls and reads each post with its author's
 *    account age and follower count, then analyzes when it stops (or press
 *    "Analyze" at any time)
 * 5. Each cluster card says why it was flagged and lists the accounts and posts
 * 6. Export JSON (clusters, accounts, posts) or CSV (one row per post in a cluster)
 *
 * WHAT IT LOOKS FOR
 *   burst      at least `minClusterSize` accounts younger than `newAccountDays`
 *              or with fewer than `lowFollowers` followers posting within
 *              `windowMinutes` of each other
 *   text       accounts posting near-identical text after normalizing case,
 *              links, mentions, numbers and addresses (character 3-gram
 *              similarity of at least `similarity`), or the exact same short text
 *   link       the same link (query string removed) from many accounts
 *   minute     many accounts posting in the same clock minute
 * Each cluster counts distinct accounts, so one account posting ten times is
 * never a cluster on its own. These are signals, not proof: launches, giveaways
 * and news make real people post alike. Read the posts before drawing a conclusion.
 *
 * WHAT IT DOES NOT DO
 * Read-only. It never reports, blocks, mutes or clicks anything on X, never buys,
 * sells or touches a wallet, and cannot fetch prices or on-chain data: x.com's
 * Content-Security-Policy blocks requests to other sites.
 *
 * Console API: window.XActions.shillWaveDetector
 *   .start() .stop() .analyze() .result() .posts() .export('json'|'csv') .clear() .destroy()
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * maxPosts          stop scanning after this many posts
 * maxScrolls        stop the auto-scroll after this many scrolls
 * scrollDelay       ms to wait after each scroll (random jitter is added)
 * stallLimit        stop after this many scrolls that load no new posts
 * newAccountDays    an account younger than this many days counts as new
 * lowFollowers      an account with fewer followers than this counts as small
 * windowMinutes     burst window length in minutes
 * minClusterSize    distinct new or small accounts needed for a burst
 * similarity        text similarity (0 to 1) for "near-identical"
 * minTextCluster    distinct accounts needed for a text cluster
 * minSameLink       distinct accounts needed for a shared link cluster
 * minSameMinute     distinct accounts needed for a same-minute cluster
 * ignoreDomains     link domains never treated as a shared link
 */

(() => {
  'use strict';

  const ID = 'shillWaveDetector';

  const CONFIG = {
    maxPosts: 1500,          // stop scanning after this many posts
    maxScrolls: 150,         // stop the auto-scroll after this many scrolls
    scrollDelay: 1800,       // ms to wait after each scroll
    stallLimit: 4,           // stop after this many scrolls with nothing new
    newAccountDays: 30,      // younger than this counts as a new account
    lowFollowers: 100,       // fewer followers than this counts as small
    windowMinutes: 10,       // burst window length
    minClusterSize: 5,       // new/small accounts needed for a burst
    similarity: 0.8,         // 0 to 1, text similarity for near-identical
    minTextCluster: 3,       // accounts needed for a text cluster
    minSameLink: 4,          // accounts needed for a shared link cluster
    minSameMinute: 4,        // accounts needed for a same-minute cluster
    ignoreDomains: ['x.com', 'twitter.com'], // never a shared link
  };

  window.XActions = window.XActions || {};
  if (window.XActions[ID] && typeof window.XActions[ID].destroy === 'function') {
    try { window.XActions[ID].destroy(); } catch (e) { /* ignore */ }
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const nowIso = () => new Date().toISOString();
  const today = () => new Date().toISOString().slice(0, 10);
  const DAY = 86400000;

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
    posts: new Map(),     // post id -> post
    running: false,
    rateLimitedAt: 0,
    result: null,
  };
  let runToken = 0;

  function onRateLimit() { state.rateLimitedAt = Date.now(); }

  function addPost(rec) {
    if (!rec || !rec.id) return;
    const prev = state.posts.get(rec.id);
    if (prev && !(prev.source === 'dom' && rec.source === 'graphql')) return;
    const a = rec.author || {};
    state.posts.set(rec.id, {
      id: rec.id,
      url: rec.url,
      text: rec.text || '',
      urls: rec.urls || [],
      addresses: findAddresses(rec.text, rec.urls, 'post').map((c) => c.address),
      createdAt: rec.createdAt,
      source: rec.source,
      author: {
        id: a.id || '',
        handle: a.handle || '',
        name: a.name || '',
        followers: a.followers == null ? null : a.followers,
        following: a.following == null ? null : a.following,
        postsCount: a.postsCount == null ? null : a.postsCount,
        createdAt: a.createdAt || null,
        verified: !!a.verified,
        defaultAvatar: !!a.defaultAvatar,
      },
    });
  }

  function onPayload(payload) {
    const nodes = [];
    try { collectTweetNodes(payload, nodes); } catch (e) { return; }
    for (const node of nodes) {
      try {
        const rec = parseTweet(node, false);
        // A plain repost adds no text of its own; the original is the post that counts
        addPost(rec.retweeted || rec);
      } catch (e) { /* skip */ }
    }
  }

  /** Posts on screen before the script was pasted. No account age or followers. */
  function domSweep() {
    document.querySelectorAll('article[data-testid="tweet"]').forEach((art) => {
      try {
        const time = art.querySelector('a[href*="/status/"] time');
        const a = time && time.closest('a');
        const m = a && a.getAttribute('href').match(/^\/([^/]+)\/status\/(\d+)/);
        if (!m || state.posts.has(m[2])) return;
        const textEl = art.querySelector('[data-testid="tweetText"]');
        addPost({
          id: m[2],
          url: `https://x.com/${m[1]}/status/${m[2]}`,
          text: textEl ? textEl.textContent : '',
          urls: [],
          createdAt: toIso(time.getAttribute('datetime')),
          author: { handle: m[1] },
          source: 'dom',
        });
      } catch (e) { /* skip */ }
    });
  }

  // ==========================================
  // ANALYSIS
  // ==========================================

  function ageDays(p) {
    if (!p.author.createdAt || !p.createdAt) return null;
    return Math.max(0, Math.floor((new Date(p.createdAt) - new Date(p.author.createdAt)) / DAY));
  }

  function isLowTrust(p) {
    const age = ageDays(p);
    if (age != null && age < CONFIG.newAccountDays) return true;
    return p.author.followers != null && p.author.followers < CONFIG.lowFollowers;
  }

  function trustNote(p) {
    const bits = [];
    const age = ageDays(p);
    if (age != null) bits.push(`${age}d old`);
    if (p.author.followers != null) bits.push(`${p.author.followers} followers`);
    if (p.author.defaultAvatar) bits.push('default avatar');
    return bits.join(', ');
  }

  /** Text with case, links, mentions, numbers, addresses and symbols folded away. */
  function normalizeText(t) {
    let s = String(t || '').toLowerCase();
    s = s.replace(/https?:\/\/\S+/g, ' ');
    s = s.replace(/@\w+/g, ' ');
    s = s.replace(EVM_RE, ' ca ');
    s = s.replace(SOL_RE, (m) => (isSolanaAddress(m) ? ' ca ' : m));
    s = s.replace(/\d+([.,]\d+)*/g, '0');
    s = s.replace(/[^\p{L}\p{N}$#\s]/gu, ' ');
    return s.replace(/\s+/g, ' ').trim();
  }

  function shingles(s) {
    const out = new Set();
    for (let i = 0; i + 3 <= s.length; i++) out.add(s.slice(i, i + 3));
    return out;
  }

  function jaccard(a, b) {
    let inter = 0;
    const [small, big] = a.size <= b.size ? [a, b] : [b, a];
    for (const x of small) if (big.has(x)) inter++;
    return inter / (a.size + b.size - inter);
  }

  function normalizeLink(u) {
    try {
      const x = new URL(u);
      const host = x.hostname.replace(/^www\./, '').toLowerCase();
      if (CONFIG.ignoreDomains.some((d) => host === d || host.endsWith('.' + d))) return '';
      return host + x.pathname.replace(/\/+$/, '');
    } catch (e) { return ''; }
  }

  function distinctAuthors(list) {
    return new Set(list.map((p) => (p.author.handle || '').toLowerCase()).filter(Boolean));
  }

  function makeCluster(type, posts, reason) {
    const authors = distinctAuthors(posts);
    const low = new Set(posts.filter(isLowTrust).map((p) => p.author.handle.toLowerCase()));
    const times = posts.map((p) => p.createdAt).filter(Boolean).sort();
    const lowShare = authors.size ? low.size / authors.size : 0;
    const weight = { burst: 1.2, text: 1.5, link: 0.8, minute: 1 }[type] || 1;
    return {
      type,
      reason,
      accounts: authors.size,
      lowTrustAccounts: low.size,
      lowTrustShare: Math.round(lowShare * 100) / 100,
      start: times[0] || null,
      end: times[times.length - 1] || null,
      spanMinutes: times.length ? Math.round((new Date(times[times.length - 1]) - new Date(times[0])) / 60000) : null,
      // Mostly established accounts posting alike is weaker evidence than new ones doing it
      score: Math.round(authors.size * (0.25 + lowShare) * weight * 10) / 10,
      posts: posts.map((p) => ({ id: p.id, url: p.url, handle: p.author.handle, createdAt: p.createdAt, text: p.text.slice(0, 280), addresses: p.addresses, lowTrust: isLowTrust(p), note: trustNote(p) })),
    };
  }

  const fmtTime = (iso) => (iso ? iso.slice(0, 16).replace('T', ' ') + ' UTC' : '?');

  function burstClusters(posts) {
    const win = CONFIG.windowMinutes * 60000;
    const low = posts.filter((p) => p.createdAt && isLowTrust(p))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const out = [];
    let i = 0;
    while (i < low.length) {
      const t0 = new Date(low[i].createdAt).getTime();
      let j = i;
      while (j + 1 < low.length && new Date(low[j + 1].createdAt).getTime() - t0 <= win) j++;
      const group = low.slice(i, j + 1);
      if (distinctAuthors(group).size >= CONFIG.minClusterSize) {
        // Grow the window while the next post still lands within one window of the last
        while (j + 1 < low.length && new Date(low[j + 1].createdAt).getTime() - new Date(low[j].createdAt).getTime() <= win) {
          j++;
          group.push(low[j]);
        }
        const n = distinctAuthors(group).size;
        out.push(makeCluster('burst', group,
          `${n} accounts younger than ${CONFIG.newAccountDays} days or under ${CONFIG.lowFollowers} followers posted between ${fmtTime(group[0].createdAt)} and ${fmtTime(group[group.length - 1].createdAt)}`));
        i = j + 1;
      } else {
        i++;
      }
    }
    return out;
  }

  async function textClusters(posts, token) {
    const groups = new Map(); // normalized text -> posts
    for (const p of posts) {
      const n = normalizeText(p.text);
      if (n.length < 6) continue;
      if (!groups.has(n)) groups.set(n, []);
      groups.get(n).push(p);
    }
    const keys = Array.from(groups.keys()).filter((k) => k.length >= 20);
    const sh = keys.map((k) => shingles(k));
    const order = keys.map((_, i) => i).sort((a, b) => sh[a].size - sh[b].size);
    const parent = keys.map((_, i) => i);
    const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
    const sims = new Map();
    for (let oi = 0; oi < order.length; oi++) {
      if (oi % 150 === 0) { await sleep(0); if (token !== analyzeToken) return []; }
      const a = order[oi];
      for (let oj = oi + 1; oj < order.length; oj++) {
        const b = order[oj];
        // Jaccard can never exceed small/large set size, so stop once that ratio is too low
        if (sh[a].size / sh[b].size < CONFIG.similarity) break;
        const s = jaccard(sh[a], sh[b]);
        if (s >= CONFIG.similarity) {
          parent[find(a)] = find(b);
          sims.set(a, Math.min(sims.get(a) || 1, s));
        }
      }
    }
    const merged = new Map(); // root -> {posts, minSim}
    for (let i = 0; i < keys.length; i++) {
      const r = find(i);
      if (!merged.has(r)) merged.set(r, { posts: [], minSim: 1 });
      const m = merged.get(r);
      m.posts.push(...groups.get(keys[i]));
      if (sims.has(i)) m.minSim = Math.min(m.minSim, sims.get(i));
    }
    const out = [];
    for (const m of merged.values()) {
      const n = distinctAuthors(m.posts).size;
      if (n < CONFIG.minTextCluster) continue;
      const sample = m.posts[0].text.replace(/\s+/g, ' ').slice(0, 100);
      const how = m.minSim < 1 ? `near-identical text (similarity ${m.minSim.toFixed(2)} or higher)` : 'the same text';
      out.push(makeCluster('text', m.posts, `${n} accounts posted ${how}: "${sample}"`));
    }
    // Short posts are only compared exactly: "lfg $X" from five new accounts still shows up
    for (const [k, list] of groups) {
      if (k.length >= 20) continue;
      const n = distinctAuthors(list).size;
      if (n >= Math.max(CONFIG.minTextCluster, 3)) out.push(makeCluster('text', list, `${n} accounts posted the same short text: "${list[0].text.replace(/\s+/g, ' ').slice(0, 80)}"`));
    }
    return out;
  }

  function linkClusters(posts) {
    const by = new Map();
    for (const p of posts) {
      for (const u of new Set(p.urls.map(normalizeLink).filter(Boolean))) {
        if (!by.has(u)) by.set(u, []);
        by.get(u).push(p);
      }
    }
    const out = [];
    for (const [u, list] of by) {
      const n = distinctAuthors(list).size;
      if (n >= CONFIG.minSameLink) out.push(makeCluster('link', list, `${n} accounts shared the same link: ${u}`));
    }
    return out;
  }

  function minuteClusters(posts) {
    const by = new Map();
    for (const p of posts) {
      if (!p.createdAt) continue;
      const k = p.createdAt.slice(0, 16);
      if (!by.has(k)) by.set(k, []);
      by.get(k).push(p);
    }
    const out = [];
    for (const [k, list] of by) {
      const n = distinctAuthors(list).size;
      if (n >= CONFIG.minSameMinute) out.push(makeCluster('minute', list, `${n} accounts posted in the same minute (${k.replace('T', ' ')} UTC)`));
    }
    return out;
  }

  let analyzeToken = 0;

  async function analyze() {
    const token = ++analyzeToken;
    const posts = Array.from(state.posts.values()).filter((p) => p.author.handle);
    setStatus(`Analyzing ${posts.length} posts...`);
    const text = await textClusters(posts, token);
    if (token !== analyzeToken) return state.result;
    const clusters = [...burstClusters(posts), ...text, ...linkClusters(posts), ...minuteClusters(posts)]
      .sort((a, b) => b.score - a.score);
    const accounts = new Map();
    for (const c of clusters) {
      for (const cp of c.posts) {
        const p = state.posts.get(cp.id);
        const key = cp.handle.toLowerCase();
        if (!accounts.has(key)) {
          accounts.set(key, {
            handle: cp.handle,
            url: 'https://x.com/' + cp.handle,
            ageDays: p ? ageDays(p) : null,
            followers: p ? p.author.followers : null,
            defaultAvatar: p ? p.author.defaultAvatar : false,
            lowTrust: p ? isLowTrust(p) : false,
            clusterTypes: new Set(),
            clusters: 0,
          });
        }
        const a = accounts.get(key);
        if (!a.clusterTypes.has(c.type + ':' + c.reason)) {
          a.clusterTypes.add(c.type + ':' + c.reason);
          a.clusters++;
        }
      }
    }
    const accountList = Array.from(accounts.values()).map((a) => ({
      ...a,
      clusterTypes: Array.from(new Set(Array.from(a.clusterTypes).map((t) => t.split(':')[0]))),
    })).sort((x, y) => y.clusters - x.clusters || (x.followers || 0) - (y.followers || 0));
    const all = distinctAuthors(posts).size;
    const lowAll = distinctAuthors(posts.filter(isLowTrust)).size;
    state.result = {
      analyzedAt: nowIso(),
      page: location.href,
      posts: posts.length,
      accounts: all,
      lowTrustAccounts: lowAll,
      settings: { ...CONFIG },
      clusters,
      flaggedAccounts: accountList,
    };
    setStatus(`${posts.length} posts from ${all} accounts (${lowAll} new or small). ${clusters.length} clusters.`);
    renderResult();
    return state.result;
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
    domSweep();
    setStatus('Scanning...');
    for (let i = 0; i < CONFIG.maxScrolls; i++) {
      if (token !== runToken) return;
      const before = state.posts.size;
      window.scrollBy(0, Math.max(window.innerHeight * 2, 1200));
      await sleep(CONFIG.scrollDelay + Math.floor(Math.random() * 700));
      if (token !== runToken) return;
      domSweep();
      if (state.rateLimitedAt > startedAt || rateLimitShown()) { await finish('X is rate limiting (429 or a Retry button). Stopped scrolling.'); return; }
      if (state.posts.size >= CONFIG.maxPosts) { await finish(`Read ${state.posts.size} posts (maxPosts).`); return; }
      if (state.posts.size === before) {
        stalls++;
        if (stalls >= CONFIG.stallLimit) { await finish(`Nothing new after ${stalls} scrolls.`); return; }
      } else {
        stalls = 0;
      }
      setStatus(`Scanning... scroll ${i + 1}, ${state.posts.size} posts`);
    }
    await finish(`Reached maxScrolls (${CONFIG.maxScrolls}).`);
  }

  function stop() {
    if (!state.running) return;
    runToken++;
    finish('Stopped.');
  }

  async function finish(msg) {
    state.running = false;
    console.log('🌊 ' + msg);
    await analyze();
  }

  // ==========================================
  // EXPORT
  // ==========================================

  function csvCell(v) {
    if (typeof v === 'number') return String(v);
    let s = v == null ? '' : String(v);
    if (/^[=+\-@]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }

  function toCSV() {
    const r = state.result;
    const cols = ['clusterIndex', 'type', 'score', 'reason', 'handle', 'lowTrust', 'accountNote', 'createdAt', 'url', 'addresses', 'text'];
    const rows = [cols.map(csvCell).join(',')];
    if (!r) return rows.join('\r\n');
    r.clusters.forEach((c, i) => {
      for (const p of c.posts) rows.push([i + 1, c.type, c.score, c.reason, p.handle, p.lowTrust, p.note, p.createdAt || '', p.url, p.addresses.join(' '), p.text].map(csvCell).join(','));
    });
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

  async function exportAs(format = 'json') {
    if (!state.result) await analyze();
    if (format === 'csv') download(toCSV(), 'csv', 'text/csv;charset=utf-8');
    else download(JSON.stringify({ script: ID, exportedAt: nowIso(), ...state.result, allPosts: Array.from(state.posts.values()) }, null, 2), 'json', 'application/json');
  }

  function clear() {
    runToken++;
    analyzeToken++;
    state.running = false;
    state.posts.clear();
    state.result = null;
    renderResult();
    setStatus('Cleared.');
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
  style.textContent += `
    .card{border:1px solid #2f3336;border-radius:8px;padding:6px 8px;margin:6px 0}
    .card .t{font-weight:600}
    .card .r{color:#c4cbd1;margin:2px 0 4px}
    .pl{margin:1px 0;color:#8b98a5}
    details summary{cursor:pointer;color:#8b98a5}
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
  const resultEl = el('div');
  const body = el('div', { class: 'b' }, [
    el('div', { class: 'row' }, [
      el('button', { text: 'Scan', on: { click: () => start() } }),
      el('button', { class: 'g', text: 'Stop', on: { click: () => stop() } }),
      el('button', { class: 'g', text: 'Analyze', on: { click: () => analyze() } }),
      el('button', { class: 'g', text: 'CSV', on: { click: () => exportAs('csv') } }),
      el('button', { class: 'g', text: 'JSON', on: { click: () => exportAs('json') } }),
      el('button', { class: 'g', text: 'Clear', on: { click: () => clear() } }),
    ]),
    statusEl,
    resultEl,
  ]);
  const collapseBtn = el('button', { class: 'g', text: '-' });
  const header = el('div', { class: 'h' }, [
    el('b', { text: '🌊 Shill Wave Detector' }),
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

  const TYPE_LABEL = { burst: 'Burst of new or small accounts', text: 'Near-identical text', link: 'Shared link', minute: 'Same-minute posting' };

  function renderResult() {
    resultEl.textContent = '';
    const r = state.result;
    if (!r) return;
    if (!r.clusters.length) {
      resultEl.appendChild(el('div', { class: 'st', text: 'No clusters met the thresholds. That is a good sign, not a guarantee.' }));
      return;
    }
    for (const c of r.clusters.slice(0, 40)) {
      const list = el('div');
      for (const p of c.posts.slice(0, 25)) {
        list.appendChild(el('div', { class: 'pl' }, [
          el('a', { href: p.url, target: '_blank', rel: 'noopener noreferrer', text: '@' + p.handle }),
          document.createTextNode(`${p.note ? '(' + p.note + ') ' : ''}${fmtTime(p.createdAt)}: ${p.text.replace(/\s+/g, ' ').slice(0, 90)}`),
        ]));
      }
      if (c.posts.length > 25) list.appendChild(el('div', { class: 'pl', text: `${c.posts.length - 25} more in the export.` }));
      resultEl.appendChild(el('div', { class: 'card' }, [
        el('div', { class: 't', text: `${TYPE_LABEL[c.type]}: ${c.accounts} accounts (score ${c.score})` }),
        el('div', { class: 'r', text: c.reason + `. ${Math.round(c.lowTrustShare * 100)}% of these accounts are new or small` + (c.spanMinutes != null ? `, spread over ${c.spanMinutes} min.` : '.') }),
        el('details', {}, [el('summary', { text: `${c.posts.length} posts` }), list]),
      ]));
    }
    if (r.flaggedAccounts.length) {
      const tbody = el('tbody');
      for (const a of r.flaggedAccounts.slice(0, 50)) {
        tbody.appendChild(el('tr', {}, [
          el('td', {}, [el('a', { href: a.url, target: '_blank', rel: 'noopener noreferrer', text: '@' + a.handle })]),
          el('td', { text: a.ageDays == null ? '?' : a.ageDays + 'd' }),
          el('td', { text: a.followers == null ? '?' : String(a.followers) }),
          el('td', { text: a.clusterTypes.join(', ') + ` (${a.clusters})` }),
        ]));
      }
      resultEl.appendChild(el('div', { class: 'st', text: 'Accounts in clusters (most clusters first)' }));
      resultEl.appendChild(el('table', {}, [
        el('thead', {}, [el('tr', {}, ['Account', 'Age', 'Followers', 'Clusters'].map((h) => el('th', { text: h })))]),
        tbody,
      ]));
    }
  }

  function destroy() {
    runToken++;
    analyzeToken++;
    state.running = false;
    removeTap();
    host.remove();
    if (window.XActions[ID] === api) delete window.XActions[ID];
  }

  const api = {
    start,
    stop,
    analyze,
    result: () => state.result,
    posts: () => Array.from(state.posts.values()),
    export: exportAs,
    clear,
    destroy,
    config: CONFIG,
    normalizeText,
  };
  window.XActions[ID] = api;

  document.body.appendChild(host);
  installTap(onPayload);
  domSweep();
  setStatus('Listening. Press Scan to scroll, or Analyze after scrolling by hand.');
  console.log('🌊 Shill Wave Detector ready. Read-only: it never reports, blocks, buys, sells or clicks anything.');
})();
