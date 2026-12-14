// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🔮 Prediction Tracker
 * ============================================================
 *
 * @name        predictionTracker.js
 * @description Collect prediction posts from chosen accounts ("will hit", "by 2027", price targets,
 *              "mark my words") into a saved list with the deadline parsed, and show which are due.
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
 * 4. Type the handles you track and press Save (or leave it empty on a profile
 *    to track that profile). "Search tracked" opens a Latest search for
 *    from:a OR from:b, 15 handles at a time
 * 5. Press Scan. New prediction posts are added to the list in this browser
 *    (IndexedDB); ones already saved are skipped, and the scan stops once it
 *    reaches posts it already has
 * 6. The "Due" view lists predictions whose deadline has passed. Mark each one
 *    hit, miss or void after you check it; the grade is saved with it
 * 7. Export CSV or JSON for grading elsewhere
 *
 * WHAT COUNTS AS A PREDICTION
 * A post with a prediction phrase ("mark my words", "will hit", "gonna reach",
 * "price target", "calling it", "screenshot this", "10x from here", ...), or a
 * post with a deadline and a target or a "will". Targets are $ amounts and
 * numbers with k/m/b suffixes or "x" multiples. Deadlines understood: dates
 * (2027-06-30, by 6/30, by March 15, end of March), quarters (by Q3), years
 * (by 2027, before 2027), end of year/month, next week/month/year, in N
 * days/weeks/months/years, by Friday, tomorrow, tonight, by Christmas. The
 * matched words are saved as `deadlineText` so you can judge the reading.
 * "by 2027" is read as the end of 2027 unless you set byYearMeans to 'start'.
 *
 * WHAT IT DOES NOT DO
 * Read-only on X: it never clicks anything there, never buys, sells or touches
 * a wallet, and cannot fetch prices: x.com's Content-Security-Policy blocks
 * requests to other sites. You decide each grade.
 *
 * Console API: window.XActions.predictionTracker
 *   .start() .stop() .list() .due() .setAccounts(['a','b']) .searchTracked()
 *   .grade(postId, 'hit'|'miss'|'void'|'') .detect(text, postedAtIso)
 *   .export('csv'|'json') .clearList() .destroy()
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * accounts          handles to track, without @ (the panel value wins once saved)
 * includeReplies    also collect predictions made in replies
 * onlyWithDeadline  keep only predictions with a parsed deadline
 * byYearMeans       'end' reads "by 2027" as 2027-12-31, 'start' as 2027-01-01
 * searchExtra       extra words added to the tracked search, e.g. "will OR by"
 * maxScrolls        stop the auto-scroll after this many scrolls
 * scrollDelay       ms to wait after each scroll (random jitter is added)
 * stallLimit        stop after this many scrolls that load no new posts
 * stopAfterKnown    stop after this many already-saved predictions in a row (0 = never)
 * rows              rows shown in the panel list
 */

(() => {
  'use strict';

  const ID = 'predictionTracker';

  const CONFIG = {
    accounts: [],             // handles to track, without @
    includeReplies: true,     // also collect predictions made in replies
    onlyWithDeadline: false,  // keep only predictions with a parsed deadline
    byYearMeans: 'end',       // 'end' = Dec 31 of that year, 'start' = Jan 1
    searchExtra: '',          // extra words for the tracked search
    maxScrolls: 150,          // stop the auto-scroll after this many scrolls
    scrollDelay: 2000,        // ms to wait after each scroll
    stallLimit: 4,            // stop after this many scrolls with nothing new
    stopAfterKnown: 10,       // stop after N saved predictions in a row (0 = never)
    rows: 80,                 // rows in the panel list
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
  // PREDICTION DETECTION
  // ==========================================

  const PHRASES = [
    ['mark my words', /\bmark my words\b/i],
    ['screenshot this', /\bscreenshot this\b/i],
    ['bookmark this', /\bbookmark this\b/i],
    ['save this', /\bsave this (?:post|tweet)\b/i],
    ['remember this', /\bremember (?:this (?:post|tweet)|i said)\b/i],
    ['heard it here first', /\byou heard it here first\b/i],
    ['calling it', /\bcalling it\b/i],
    ['i predict', /\bi(?:'m| am)? predict(?:ing)?\b/i],
    ['prediction', /\b(?:my|bold) prediction\b|\bprediction:/i],
    ['will hit/reach/flip', /\b(?:will|gonna|going to|is going to) (?:hit|reach|touch|see|flip|break|cross|surpass|top|retest|go to|be at|be worth|trade at|dump to|drop to|fall to|crash to|moon|100x|10x|go to zero|die)\b/i],
    ['price target', /\bprice target\b|\bPT:?\s*\$?\d/],
    ['target', /\btargets?:?\s*\$\d/i],
    ['next stop', /\bnext stop:?\s*\$?\d/i],
    ['multiple from here', /\b\d{1,5}x (?:from here|incoming|minimum|at least|soon)\b/i],
    ['not if but when', /\bnot if,? but when\b/i],
    ['set a reminder', /\bset a reminder\b/i],
    ['see you at', /\bsee you at \$?\d/i],
  ];

  const TARGET_RES = [
    /\$\s?\d[\d,]*(?:\.\d+)?\s?(?:k|m|b|t|million|billion|trillion)?\b/gi,
    /\b\d+(?:\.\d+)?\s?(?:k|m|b|million|billion|trillion)\b(?!\s*(?:followers|views|likes|subs|members|impressions|people|users))/gi,
    /\b\d{1,5}x\b/gi,
  ];

  const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
  const MONTH_RE = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
  const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const NUMWORDS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12 };

  const eod = (y, m, d) => new Date(Date.UTC(y, m, d, 23, 59, 59));
  const eom = (y, m) => new Date(Date.UTC(y, m + 1, 0, 23, 59, 59));

  /**
   * The deadline a post names, relative to when it was posted. Dates are UTC.
   * @returns {{deadline: string, deadlineText: string}|null}
   */
  function parseDeadline(text, postedAt) {
    const base = postedAt ? new Date(postedAt) : new Date();
    const Y = base.getUTCFullYear();
    const M = base.getUTCMonth();
    const D = base.getUTCDate();
    const t = ' ' + String(text || '').toLowerCase().replace(/[’']/g, "'") + ' ';
    const hit = (date, m) => ({ deadline: date.toISOString(), deadlineText: m.trim() });
    let m;

    if ((m = t.match(/\b(20\d\d)-(\d{1,2})-(\d{1,2})\b/))) return hit(eod(+m[1], +m[2] - 1, +m[3]), m[0]);

    if ((m = t.match(/\b(?:by|before|on|until|till)\s+(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?\b/))) {
      const mo = +m[1] - 1;
      const d = +m[2];
      if (mo >= 0 && mo < 12 && d >= 1 && d <= 31) {
        let y = m[3] ? (m[3].length === 2 ? 2000 + +m[3] : +m[3]) : Y;
        if (!m[3] && eod(y, mo, d) < base) y++;
        return hit(eod(y, mo, d), m[0]);
      }
    }

    const monthRe = new RegExp('\\b(by|before|until|till|in|on|end of|eo)\\s+(?:the\\s+)?(?:end of\\s+)?' + MONTH_RE +
      '\\.?(?:\\s+(\\d{1,2})(?:st|nd|rd|th)?)?(?:,?\\s+(20\\d\\d))?\\b');
    if ((m = t.match(monthRe))) {
      const mo = MONTHS[m[2].slice(0, 3)];
      const day = m[3] ? +m[3] : 0;
      // "in may" / "on may" alone reads too often as the verb
      const loose = mo === 4 && (m[1] === 'in' || m[1] === 'on') && !day && !m[4];
      if (!loose && (!day || day <= 31)) {
        let y = m[4] ? +m[4] : Y;
        let date = day ? eod(y, mo, day) : eom(y, mo);
        if (!m[4] && date < base) { y++; date = day ? eod(y, mo, day) : eom(y, mo); }
        return hit(date, m[0]);
      }
    }

    if ((m = t.match(/\b(?:by|before|in|end of|eo)\s+(?:the\s+)?(?:end of\s+)?q([1-4])(?:\s*'?(20\d\d|\d\d))?\b/))) {
      const y = m[2] ? (m[2].length === 2 ? 2000 + +m[2] : +m[2]) : Y;
      let date = eom(y, +m[1] * 3 - 1);
      if (!m[2] && date < base) date = eom(y + 1, +m[1] * 3 - 1);
      return hit(date, m[0]);
    }

    if ((m = t.match(/\bend of next year\b|\bby next year\b/))) return hit(eod(Y + 1, 11, 31), m[0]);
    if ((m = t.match(/\b(?:eoy|end of (?:the |this )?year|year[- ]end|by new year'?s?)\b/))) return hit(eod(Y, 11, 31), m[0]);
    if ((m = t.match(/\b(?:eom|end of (?:the |this )?month)\b/))) return hit(eom(Y, M), m[0]);
    if ((m = t.match(/\b(?:by |before |end of )?next month\b/))) return hit(eom(Y, M + 1), m[0]);

    if ((m = t.match(/\b(?:in|within|next)\s+(\d{1,3}|a|an|one|two|three|four|five|six|seven|eight|nine|ten|twelve)\s+(day|week|month|year)s?\b/))) {
      const n = /^\d+$/.test(m[1]) ? +m[1] : NUMWORDS[m[1]];
      const d = new Date(base.getTime());
      if (m[2] === 'day') d.setUTCDate(d.getUTCDate() + n);
      else if (m[2] === 'week') d.setUTCDate(d.getUTCDate() + 7 * n);
      else if (m[2] === 'month') d.setUTCMonth(d.getUTCMonth() + n);
      else d.setUTCFullYear(d.getUTCFullYear() + n);
      return hit(eod(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()), m[0]);
    }
    if ((m = t.match(/\b(?:by |before |within )?next week\b|\bwithin a week\b/))) return hit(eod(Y, M, D + 7), m[0]);

    if ((m = t.match(/\b(by|before|in|until|till|for)\s+(?:the\s+)?(end of\s+)?(20[2-9]\d)\b/))) {
      const y = +m[3];
      if (y >= Y) {
        if (m[1] === 'before') return hit(eod(y - 1, 11, 31), m[0]);
        if (CONFIG.byYearMeans === 'start' && m[1] === 'by' && !m[2]) return hit(new Date(Date.UTC(y, 0, 1)), m[0]);
        return hit(eod(y, 11, 31), m[0]);
      }
    }

    if ((m = t.match(/\b(?:by |before )?tomorrow\b/))) return hit(eod(Y, M, D + 1), m[0]);
    if ((m = t.match(/\b(?:by |before )?(?:tonight|eod|end of (?:the )?day)\b|\bby today\b/))) return hit(eod(Y, M, D), m[0]);
    if ((m = t.match(/\b(?:this weekend|by (?:the )?weekend|this week|end of (?:the )?week)\b/))) {
      return hit(eod(Y, M, D + ((7 - base.getUTCDay()) % 7)), m[0]);
    }
    if ((m = t.match(/\b(?:by|before|on|until|till)\s+(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/))) {
      let add = (WEEKDAYS.indexOf(m[1]) - base.getUTCDay() + 7) % 7;
      if (add === 0) add = 7;
      return hit(eod(Y, M, D + add), m[0]);
    }
    if ((m = t.match(/\bby christmas\b/))) {
      const y = eod(Y, 11, 25) < base ? Y + 1 : Y;
      return hit(eod(y, 11, 25), m[0]);
    }
    return null;
  }

  const TICKER_RE = /(^|[^\w$])\$([A-Za-z][A-Za-z0-9_]{0,14})(?!\w)/g;

  /**
   * @returns {{phrases: string[], targets: string[], deadline: string|null, deadlineText: string, assets: string[]}|null}
   */
  function detect(text, postedAt, urls) {
    const s = String(text || '').replace(/https?:\/\/\S+/g, ' ');
    const phrases = PHRASES.filter(([, re]) => re.test(s)).map(([name]) => name);
    const targets = new Set();
    for (const re of TARGET_RES) for (const m of s.matchAll(re)) targets.add(m[0].replace(/\s+/g, ''));
    const dl = parseDeadline(s, postedAt);
    const keep = phrases.length > 0 || (dl && (targets.size > 0 || /\b(?:will|gonna|going to)\b/i.test(s)));
    if (!keep) return null;
    if (CONFIG.onlyWithDeadline && !dl) return null;
    const assets = new Set();
    for (const m of String(text || '').matchAll(TICKER_RE)) assets.add('$' + m[2].toUpperCase());
    for (const c of findAddresses(text, urls || [], 'post')) assets.add(c.address);
    return {
      phrases,
      targets: Array.from(targets),
      deadline: dl ? dl.deadline : null,
      deadlineText: dl ? dl.deadlineText : '',
      assets: Array.from(assets),
    };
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
  // STORAGE (IndexedDB, falls back to memory)
  // ==========================================

  const DB_NAME = 'xactions-' + ID;
  const STORE = 'predictions';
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
      tx.onerror = () => { console.warn('🔮 Could not save a prediction:', tx.error); resolve(); };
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
    items: new Map(),     // post id -> prediction
    seenIds: new Set(),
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

  function tracked() {
    const list = cleanHandles(savedAccounts());
    if (list.length) return new Set(list.map((h) => h.toLowerCase()));
    const p = profileHandle();
    return new Set(p ? [p.toLowerCase()] : []);
  }

  function setAccounts(list) {
    const clean = cleanHandles(list);
    try { localStorage.setItem(LS_ACCOUNTS, JSON.stringify(clean)); } catch (e) { console.warn('🔮 Could not save accounts:', e); }
    state.searchChunk = 0;
    if (accountsInput) accountsInput.value = clean.join(', ');
    scheduleRender();
    return clean;
  }

  function considerPost(rec) {
    if (!rec || !rec.id) return;
    const fresh = !state.seenIds.has(rec.id);
    state.seenIds.add(rec.id);
    if (rec.retweeted) return; // someone else's words
    if (!rec.author.handle || !tracked().has(rec.author.handle.toLowerCase())) return;
    if (rec.replyTo && !CONFIG.includeReplies) return;
    if (rec.source === 'graphql') {
      if (state.gqlIds.has(rec.id)) return;
      state.gqlIds.add(rec.id);
    } else if (!fresh) {
      return;
    }
    const found = detect(rec.text, rec.createdAt, rec.urls);
    if (!found) return;
    const existing = state.items.get(rec.id);
    if (existing && !(existing.source === 'dom' && rec.source === 'graphql')) {
      state.knownStreak++;
      return;
    }
    state.knownStreak = 0;
    const item = {
      postId: rec.id,
      url: rec.url,
      handle: rec.author.handle,
      name: rec.author.name || '',
      postedAt: rec.createdAt,
      savedAt: existing ? existing.savedAt : nowIso(),
      text: rec.text,
      isReply: !!rec.replyTo,
      ...found,
      grade: existing ? existing.grade : '',
      gradedAt: existing ? existing.gradedAt : null,
      source: rec.source,
    };
    if (!existing) {
      state.newThisRun++;
      console.log(`🔮 New prediction by @${item.handle}${item.deadline ? ' (due ' + item.deadline.slice(0, 10) + ')' : ''}: ${item.text.replace(/\s+/g, ' ').slice(0, 100)}`);
    }
    state.items.set(rec.id, item);
    dbPut(item);
  }

  function onPayload(payload) {
    const nodes = [];
    try { collectTweetNodes(payload, nodes); } catch (e) { return; }
    for (const node of nodes) {
      try { considerPost(parseTweet(node, false)); } catch (e) { /* skip */ }
    }
    scheduleRender();
  }

  function domSweep() {
    document.querySelectorAll('article[data-testid="tweet"]').forEach((art) => {
      try {
        const time = art.querySelector('a[href*="/status/"] time');
        const a = time && time.closest('a');
        const m = a && a.getAttribute('href').match(/^\/([^/]+)\/status\/(\d+)/);
        if (!m || state.seenIds.has(m[2])) return;
        const ctx = art.querySelector('[data-testid="socialContext"]');
        if (ctx && ctx.closest('a')) return; // a repost
        const textEl = art.querySelector('[data-testid="tweetText"]');
        considerPost({
          id: m[2],
          url: `https://x.com/${m[1]}/status/${m[2]}`,
          author: { id: '', handle: m[1], name: '' },
          text: textEl ? textEl.textContent : '',
          urls: [],
          createdAt: toIso(time.getAttribute('datetime')),
          replyTo: null,
          retweeted: null,
          source: 'dom',
        });
      } catch (e) { /* skip */ }
    });
    scheduleRender();
  }

  function statusOf(p, now = Date.now()) {
    if (p.grade) return 'graded';
    if (!p.deadline) return 'none';
    return new Date(p.deadline).getTime() <= now ? 'due' : 'open';
  }

  function grade(postId, value) {
    const p = state.items.get(String(postId));
    if (!p) return false;
    const v = ['hit', 'miss', 'void'].includes(value) ? value : '';
    p.grade = v;
    p.gradedAt = v ? nowIso() : null;
    dbPut(p);
    scheduleRender();
    return true;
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
        finish(`Reached predictions already saved (${state.knownStreak} in a row).`);
        return;
      }
      if (state.seenIds.size === before) {
        stalls++;
        if (stalls >= CONFIG.stallLimit) { finish(`Nothing new after ${stalls} scrolls.`); return; }
      } else {
        stalls = 0;
      }
      setStatus(`Scanning... scroll ${i + 1}, ${state.newThisRun} new predictions`);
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
    const due = list().filter((p) => statusOf(p) === 'due').length;
    setStatus(`${msg} ${state.newThisRun} new this run, ${state.items.size} saved, ${due} due for grading.`);
    console.log('🔮 ' + statusEl.textContent);
  }

  function spaNavigate(path) {
    history.pushState({}, '', path);
    window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
  }

  async function searchTracked() {
    const handles = cleanHandles(savedAccounts());
    if (!handles.length) { setStatus('Save some handles first.'); return; }
    const chunks = [];
    for (let i = 0; i < handles.length; i += 15) chunks.push(handles.slice(i, i + 15));
    const idx = state.searchChunk % chunks.length;
    state.searchChunk = idx + 1;
    let q = chunks[idx].map((h) => 'from:' + h).join(' OR ');
    if (CONFIG.searchExtra.trim()) q = `(${q}) (${CONFIG.searchExtra.trim()})`;
    stop();
    spaNavigate('/search?q=' + encodeURIComponent(q) + '&src=typed_query&f=live');
    setStatus(`Opened search group ${idx + 1} of ${chunks.length}. Starting the scan shortly...`);
    await sleep(3000);
    start();
  }

  // ==========================================
  // EXPORT
  // ==========================================

  function list() {
    return Array.from(state.items.values()).sort((a, b) => {
      // Due first (oldest deadline first), then open by nearest deadline, then the rest newest first
      const rank = { due: 0, open: 1, none: 2, graded: 3 };
      const ra = rank[statusOf(a)];
      const rb = rank[statusOf(b)];
      if (ra !== rb) return ra - rb;
      if (ra <= 1) return String(a.deadline).localeCompare(String(b.deadline));
      return String(b.postedAt || '').localeCompare(String(a.postedAt || ''));
    });
  }

  function csvCell(v) {
    if (typeof v === 'number') return String(v);
    let s = v == null ? '' : String(v);
    if (/^[=+\-@]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }

  function toCSV() {
    const cols = ['status', 'deadline', 'deadlineText', 'handle', 'postedAt', 'phrases', 'targets', 'assets', 'grade', 'gradedAt', 'url', 'text', 'postId'];
    const rows = [cols.map(csvCell).join(',')];
    for (const p of list()) {
      rows.push([statusOf(p), p.deadline || '', p.deadlineText, p.handle, p.postedAt || '', p.phrases.join('; '), p.targets.join(' '),
        p.assets.join(' '), p.grade, p.gradedAt || '', p.url, p.text, p.postId].map(csvCell).join(','));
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
    else download(JSON.stringify({ script: ID, exportedAt: nowIso(), accounts: cleanHandles(savedAccounts()), predictions: list().map((p) => ({ status: statusOf(p), ...p })) }, null, 2), 'json', 'application/json');
  }

  async function clearList() {
    if (!window.confirm(`Delete all ${state.items.size} saved predictions (and their grades) from this browser? Export first if you want a copy.`)) return;
    state.items.clear();
    state.seenIds.clear();
    state.gqlIds.clear();
    await dbClear();
    setStatus('List cleared.');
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
  style.textContent += `
    .pill{display:inline-block;border-radius:999px;padding:0 6px;font-size:10px;font-weight:600}
    .due{background:#5c1f22;color:#ffd5d6}
    .open{background:#14324f;color:#cfe6ff}
    .none{background:#2f3336;color:#c4cbd1}
    .graded{background:#1c3b26;color:#d3f5dc}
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
  const viewSel = el('select', {}, [
    el('option', { value: 'due', text: 'Due' }),
    el('option', { value: 'open', text: 'Open' }),
    el('option', { value: 'none', text: 'No deadline' }),
    el('option', { value: 'graded', text: 'Graded' }),
    el('option', { value: 'all', text: 'All' }),
  ]);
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
      el('button', { class: 'g', text: 'Clear list', on: { click: () => clearList() } }),
    ]),
    statusEl,
    el('div', { class: 'row' }, [viewSel, summaryEl]),
    el('table', {}, [
      el('thead', {}, [el('tr', {}, ['Deadline', 'Account', 'Prediction', 'Grade'].map((h) => el('th', { text: h })))]),
      tbody,
    ]),
  ]);
  const collapseBtn = el('button', { class: 'g', text: '-' });
  const header = el('div', { class: 'h' }, [
    el('b', { text: '🔮 Prediction Tracker' }),
    collapseBtn,
    el('button', { class: 'g', text: '×', on: { click: () => destroy() } }),
  ]);
  collapseBtn.addEventListener('click', () => {
    const hidden = body.style.display === 'none';
    body.style.display = hidden ? '' : 'none';
    collapseBtn.textContent = hidden ? '-' : '+';
  });
  root.appendChild(el('div', { class: 'p' }, [header, body]));
  viewSel.addEventListener('change', () => scheduleRender());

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

  function relDays(iso) {
    const days = Math.round((new Date(iso).getTime() - Date.now()) / 86400000);
    if (days === 0) return 'today';
    return days > 0 ? `in ${days}d` : `${-days}d ago`;
  }

  function render() {
    const all = list();
    const counts = { due: 0, open: 0, none: 0, graded: 0 };
    for (const p of all) counts[statusOf(p)]++;
    summaryEl.textContent = `${all.length} saved: ${counts.due} due, ${counts.open} open, ${counts.none} without a deadline, ${counts.graded} graded. ` +
      `Tracking: ${Array.from(tracked()).map((h) => '@' + h).join(' ') || '(none yet)'}`;
    const view = viewSel.value;
    const rows = view === 'all' ? all : all.filter((p) => statusOf(p) === view);
    tbody.textContent = '';
    for (const p of rows.slice(0, CONFIG.rows)) {
      const st = statusOf(p);
      const gradeSel = el('select', {}, ['', 'hit', 'miss', 'void'].map((g) => {
        const o = el('option', { value: g, text: g || '(not graded)' });
        if (g === p.grade) o.selected = true;
        return o;
      }));
      gradeSel.addEventListener('change', () => grade(p.postId, gradeSel.value));
      const details = [p.targets.length ? 'targets ' + p.targets.join(' ') : '', p.assets.length ? 'assets ' + p.assets.slice(0, 4).join(' ') : '', p.phrases.join(', ')].filter(Boolean).join(' | ');
      tbody.appendChild(el('tr', {}, [
        el('td', {}, [
          el('span', { class: 'pill ' + st, text: st === 'none' ? 'no date' : st }),
          el('div', { text: p.deadline ? p.deadline.slice(0, 10) + ' (' + relDays(p.deadline) + ')' : '' }),
          el('div', { class: 'st', text: p.deadlineText }),
        ]),
        el('td', {}, [el('a', { href: p.url, target: '_blank', rel: 'noopener noreferrer', text: '@' + p.handle }), el('div', { class: 'st', text: (p.postedAt || '').slice(0, 10) })]),
        el('td', {}, [el('div', { text: p.text.replace(/\s+/g, ' ').slice(0, 200) }), el('div', { class: 'st', text: details })]),
        el('td', {}, [gradeSel]),
      ]));
    }
    if (!rows.length) tbody.appendChild(el('tr', {}, [el('td', { colspan: '4', text: 'Nothing in this view.' })]));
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
    list,
    due: () => list().filter((p) => statusOf(p) === 'due'),
    setAccounts,
    searchTracked,
    grade,
    detect: (text, postedAt) => detect(text, postedAt || nowIso(), []),
    export: exportAs,
    clearList,
    destroy,
    config: CONFIG,
  };
  window.XActions[ID] = api;

  document.body.appendChild(host);
  accountsInput.value = cleanHandles(savedAccounts()).join(', ');
  setStatus('Loading saved predictions...');
  openDb()
    .then((d) => { db = d; return dbAll(); })
    .then((rows) => {
      for (const r of rows) if (r && r.postId) state.items.set(r.postId, r);
      const due = list().filter((p) => statusOf(p) === 'due').length;
      setStatus(`Loaded ${state.items.size} predictions, ${due} due for grading. Press Scan to add new ones.`);
    })
    .catch((e) => {
      db = null;
      setStatus('IndexedDB is not available here, so predictions are kept only until you reload. Export before leaving.');
      console.warn('🔮 IndexedDB unavailable:', e);
    })
    .finally(() => {
      installTap(onPayload);
      domSweep();
      scheduleRender();
    });
  console.log('🔮 Prediction Tracker ready. Read-only on X: it never buys, sells or clicks anything there.');
})();
