// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🌡️ Cashtag Mood
 * ============================================================
 *
 * @name        cashtagMood.js
 * @description Read the live search for one or more cashtags and score each post bullish or bearish
 *              with a small editable crypto word list, shown as an hourly chart.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com/search (the script opens the Latest search for each cashtag itself)
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. Type cashtags in the panel ($SOL, $BONK, ...) and press Start. For each
 *    one the script opens the Latest tab and scrolls back up to `hoursBack` hours
 * 5. Pick a cashtag under the chart to see its hourly bullish and bearish counts.
 *    Hover a bar for the numbers
 * 6. "Edit words" opens the word list (one `term = score` per line, phrases and
 *    emoji allowed). Save rescores everything already collected
 * 7. Export the scored posts (CSV), the hourly series (CSV) or everything (JSON)
 *
 * HOW SCORING WORKS
 * Each post's full text is split into words. Every word or phrase in the list
 * adds its score (positive = bullish, negative = bearish). A negation word (not,
 * no, never, don't, isn't, can't, won't, ...) up to `negationWindow` words before
 * a term flips its sign, so "not a rug" counts as bullish. A post with a total
 * above zero is bullish, below zero bearish, zero neutral. With
 * `onePerAuthorPerHour`, an account that posts ten times in an hour counts once
 * in the chart. This is a rough word count, not a model: sarcasm and slang it
 * does not know are missed. Read the examples it shows before trusting a trend.
 *
 * WHAT IT DOES NOT DO
 * Read-only. It never clicks anything on X, never buys, sells or touches a
 * wallet, and cannot fetch prices: x.com's Content-Security-Policy blocks
 * requests to other sites. Compare the export with a price chart yourself.
 *
 * Console API: window.XActions.cashtagMood
 *   .start(['$SOL']) .stop() .posts() .series('$SOL') .score('text')
 *   .export('posts'|'hourly'|'json') .destroy()
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * cashtags             cashtags to read (the panel value wins once you press Start)
 * hoursBack            how far back to scroll in each search, in hours
 * maxPostsPerTag       stop a cashtag after this many posts
 * maxScrollsPerTag     stop a cashtag after this many scrolls
 * scrollDelay          ms to wait after each scroll (random jitter is added)
 * stallLimit           stop a cashtag after this many scrolls with nothing new
 * onePerAuthorPerHour  count each account once per hour in the chart
 * negationWindow       how many words before a term a negation still applies
 * lexicon              default word list: term -> score (edit it in the panel)
 */

(() => {
  'use strict';

  const ID = 'cashtagMood';

  const CONFIG = {
    cashtags: ['$SOL'],          // cashtags to read
    hoursBack: 24,               // how far back to scroll, in hours
    maxPostsPerTag: 600,         // stop a cashtag after this many posts
    maxScrollsPerTag: 60,        // stop a cashtag after this many scrolls
    scrollDelay: 2000,           // ms to wait after each scroll
    stallLimit: 4,               // stop a cashtag after this many empty scrolls
    onePerAuthorPerHour: true,   // count each account once per hour in the chart
    negationWindow: 3,           // words before a term that a negation reaches
    lexicon: {                   // term -> score; phrases and emoji allowed
      'moon': 2, 'mooning': 2, 'to the moon': 2, 'send': 1, 'sending': 2, 'send it': 2,
      'ape': 1, 'aped': 1, 'aping': 1, 'pumping': 2, 'bullish': 2, 'bull': 1, 'long': 1,
      'buy': 1, 'buying': 1, 'bought': 1, 'accumulate': 1, 'accumulating': 1, 'breakout': 2,
      'ath': 2, 'gem': 1, 'lfg': 2, 'wagmi': 2, 'hodl': 1, 'hold': 1, 'holding': 1,
      'undervalued': 2, 'parabolic': 2, 'rally': 1, 'green': 1, 'higher': 1, 'strong': 1,
      'rug': -3, 'rugged': -3, 'rugging': -3, 'rugpull': -3, 'rug pull': -3, 'dump': -2,
      'dumping': -2, 'dumped': -2, 'pump and dump': -3, 'scam': -3, 'scammer': -3,
      'honeypot': -3, 'bearish': -2, 'bear': -1, 'short': -1, 'shorting': -1, 'sell': -1,
      'selling': -1, 'sold': -1, 'dead': -2, 'rekt': -2, 'ngmi': -2, 'crash': -2,
      'crashing': -2, 'bleed': -2, 'bleeding': -2, 'red': -1, 'overvalued': -2, 'avoid': -2,
      'fud': -1, 'lower': -1, 'jeet': -1, 'jeets': -1, 'exploit': -2, 'hacked': -3,
      'drained': -2, 'weak': -1,
      '🚀': 2, '🌙': 1, '📈': 1, '💎': 1, '🔥': 1, '📉': -1, '🩸': -1, '💀': -1, '🤡': -1,
    },
  };

  window.XActions = window.XActions || {};
  if (window.XActions[ID] && typeof window.XActions[ID].destroy === 'function') {
    try { window.XActions[ID].destroy(); } catch (e) { /* ignore */ }
  }

  const LS_LEXICON = 'xactions.' + ID + '.lexicon';
  const LS_TAGS = 'xactions.' + ID + '.cashtags';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const nowIso = () => new Date().toISOString();
  const today = () => new Date().toISOString().slice(0, 10);

  // ==========================================
  // SCORING
  // ==========================================

  const NEGATORS = new Set(['not', 'no', 'never', 'dont', 'doesnt', 'didnt', 'isnt', 'arent', 'wasnt', 'werent',
    'wont', 'cant', 'cannot', 'aint', 'nobody', 'nothing', 'neither', 'nor', 'without', 'hardly', 'shouldnt', 'wouldnt']);

  let lexicon = loadLexicon();
  let phrases = compileLexicon(lexicon);

  function loadLexicon() {
    try {
      const v = JSON.parse(localStorage.getItem(LS_LEXICON) || 'null');
      if (v && typeof v === 'object' && !Array.isArray(v)) return v;
    } catch (e) { /* ignore */ }
    return { ...CONFIG.lexicon };
  }

  /** Map of "word word" -> score, and the longest phrase length in words. */
  function compileLexicon(lex) {
    const map = new Map();
    let maxLen = 1;
    for (const k of Object.keys(lex)) {
      const toks = tokenize(k).filter((t) => t !== '|');
      const w = Number(lex[k]);
      if (!toks.length || !Number.isFinite(w) || w === 0) continue;
      map.set(toks.join(' '), w);
      maxLen = Math.max(maxLen, toks.length);
    }
    return { map, maxLen };
  }

  /** Lowercase words, emoji as their own tokens, and "|" at clause breaks. */
  function tokenize(text) {
    const t = String(text || '').toLowerCase()
      .replace(/https?:\/\/\S+/g, ' ')
      .replace(/[’']/g, '');
    const out = [];
    for (const m of t.matchAll(/[a-z0-9$#]+|[.!?;,\n]+|\p{Extended_Pictographic}/gu)) {
      const tok = m[0];
      out.push(/^[.!?;,\n]+$/.test(tok) ? '|' : tok);
    }
    return out;
  }

  /**
   * @returns {{score: number, label: 'bullish'|'bearish'|'neutral', hits: Array<{term, weight, negated}>}}
   */
  function score(text) {
    const toks = tokenize(text);
    const hits = [];
    let total = 0;
    for (let i = 0; i < toks.length;) {
      let matched = 0;
      for (let n = Math.min(phrases.maxLen, toks.length - i); n >= 1; n--) {
        const term = toks.slice(i, i + n).join(' ');
        if (term.includes('|') || !phrases.map.has(term)) continue;
        let weight = phrases.map.get(term);
        let negated = false;
        for (let j = i - 1; j >= 0 && j >= i - CONFIG.negationWindow; j--) {
          if (toks[j] === '|') break;
          if (NEGATORS.has(toks[j])) { negated = true; break; }
        }
        if (negated) weight = -weight;
        total += weight;
        hits.push({ term, weight, negated });
        matched = n;
        break;
      }
      i += matched || 1;
    }
    return { score: total, label: total > 0 ? 'bullish' : total < 0 ? 'bearish' : 'neutral', hits };
  }

  function normalizeTag(t) {
    const s = String(t || '').trim().replace(/^\$/, '').toUpperCase();
    return /^[A-Z][A-Z0-9_]{0,14}$/.test(s) ? '$' + s : '';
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
    posts: new Map(),         // post id -> scored post
    queryAt: {},              // upper-case rawQuery -> last response time
    running: false,
    current: '',              // cashtag being read now
    rateLimitedAt: 0,
    tags: [],
  };
  let runToken = 0;

  function onRateLimit() { state.rateLimitedAt = Date.now(); }

  function savedTags() {
    try {
      const v = JSON.parse(localStorage.getItem(LS_TAGS) || 'null');
      if (Array.isArray(v) && v.length) return v;
    } catch (e) { /* ignore */ }
    return CONFIG.cashtags;
  }

  function rawQueryOf(url) {
    try {
      const vars = new URL(url, location.origin).searchParams.get('variables');
      const v = vars ? JSON.parse(vars) : null;
      return v && typeof v.rawQuery === 'string' ? v.rawQuery : '';
    } catch (e) { return ''; }
  }

  /** Which of the tracked cashtags a post belongs to. */
  function tagsFor(rec, rawQuery) {
    const upper = rec.text.toUpperCase();
    const syms = new Set(rec.symbols || []);
    const q = rawQuery.toUpperCase();
    return state.tags.filter((tag) => {
      const bare = tag.slice(1);
      if (syms.has(bare)) return true;
      if (new RegExp('\\$' + bare + '(?![A-Z0-9_])').test(upper)) return true;
      return q && new RegExp('\\$' + bare + '(?![A-Z0-9_])').test(q);
    });
  }

  function addPost(rec, rawQuery) {
    if (!rec || !rec.id || !rec.text) return;
    const tags = tagsFor(rec, rawQuery);
    if (!tags.length) return;
    const prev = state.posts.get(rec.id);
    if (prev) {
      for (const t of tags) if (!prev.tags.includes(t)) prev.tags.push(t);
      return;
    }
    const s = score(rec.text);
    state.posts.set(rec.id, {
      id: rec.id,
      url: rec.url,
      handle: rec.author.handle,
      createdAt: rec.createdAt,
      text: rec.text,
      tags,
      score: s.score,
      label: s.label,
      hits: s.hits,
      source: rec.source,
    });
  }

  function onPayload(payload, url) {
    const rawQuery = rawQueryOf(url);
    if (rawQuery) state.queryAt[rawQuery.toUpperCase()] = Date.now();
    const nodes = [];
    try { collectTweetNodes(payload, nodes); } catch (e) { return; }
    for (const node of nodes) {
      try {
        const rec = parseTweet(node, false);
        // A repost repeats someone else's post; score the original once
        addPost(rec.retweeted || rec, rawQuery);
      } catch (e) { /* skip */ }
    }
    scheduleRender();
  }

  function rescoreAll() {
    phrases = compileLexicon(lexicon);
    for (const p of state.posts.values()) {
      const s = score(p.text);
      p.score = s.score;
      p.label = s.label;
      p.hits = s.hits;
    }
    scheduleRender();
  }

  // ==========================================
  // SERIES
  // ==========================================

  const HOUR = 3600000;

  /** Hourly buckets (UTC) for one cashtag over the last hoursBack hours. */
  function series(tag) {
    const t = normalizeTag(tag);
    const end = Math.floor(Date.now() / HOUR) * HOUR;
    const start = end - (CONFIG.hoursBack - 1) * HOUR;
    const buckets = [];
    const index = new Map();
    for (let h = start; h <= end; h += HOUR) {
      const b = { hour: new Date(h).toISOString(), posts: 0, bullish: 0, bearish: 0, neutral: 0, netScore: 0 };
      index.set(h, b);
      buckets.push(b);
    }
    const counted = new Set();
    const posts = Array.from(state.posts.values())
      .filter((p) => p.tags.includes(t) && p.createdAt)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    for (const p of posts) {
      const h = Math.floor(new Date(p.createdAt).getTime() / HOUR) * HOUR;
      const b = index.get(h);
      if (!b) continue;
      const key = h + ':' + (p.handle || '').toLowerCase();
      if (CONFIG.onePerAuthorPerHour && counted.has(key)) continue;
      counted.add(key);
      b.posts++;
      b[p.label]++;
      b.netScore += p.score;
    }
    for (const b of buckets) {
      b.moodIndex = b.bullish + b.bearish ? Math.round(((b.bullish - b.bearish) / (b.bullish + b.bearish)) * 100) / 100 : null;
    }
    return buckets;
  }

  // ==========================================
  // COLLECTION
  // ==========================================

  function rateLimitShown() {
    const toast = document.querySelector('[data-testid="toast"]');
    if (toast && /rate limit|try again later/i.test(toast.textContent || '')) return true;
    return Array.from(document.querySelectorAll('button, [role="button"]'))
      .some((b) => /^(retry|try again)$/i.test((b.textContent || '').trim()));
  }

  function spaNavigate(path) {
    history.pushState({}, '', path);
    window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
  }

  async function waitFor(check, timeoutMs, token) {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      if (token !== runToken) return false;
      if (check()) return true;
      await sleep(250);
    }
    return check();
  }

  async function start(tagsArg) {
    if (state.running) return;
    const input = Array.isArray(tagsArg) ? tagsArg : tagsInput.value.split(/[\s,]+/);
    const tags = Array.from(new Set(input.map(normalizeTag).filter(Boolean)));
    if (!tags.length) { setStatus('Type at least one cashtag, like $SOL.'); return; }
    try { localStorage.setItem(LS_TAGS, JSON.stringify(tags)); } catch (e) { /* ignore */ }
    tagsInput.value = tags.join(', ');
    state.tags = Array.from(new Set([...state.tags, ...tags]));
    state.running = true;
    const token = ++runToken;
    const startedAt = Date.now();
    const cutoff = Date.now() - CONFIG.hoursBack * HOUR;
    renderTagSelect();

    for (const tag of tags) {
      if (token !== runToken) return;
      state.current = tag;
      const navAt = Date.now();
      spaNavigate('/search?q=' + encodeURIComponent(tag) + '&src=typed_query&f=live');
      setStatus(`Opening the Latest search for ${tag}...`);
      const ok = await waitFor(() => (state.queryAt[tag] || 0) > navAt, 15000, token);
      if (token !== runToken) return;
      if (!ok) setStatus(`No search response for ${tag} yet; scrolling anyway.`);
      let stalls = 0;
      for (let i = 0; i < CONFIG.maxScrollsPerTag; i++) {
        if (token !== runToken) return;
        const mine = Array.from(state.posts.values()).filter((p) => p.tags.includes(tag));
        const before = mine.length;
        const oldest = mine.reduce((m, p) => (p.createdAt && p.createdAt < m ? p.createdAt : m), '9999');
        if (before >= CONFIG.maxPostsPerTag) break;
        if (oldest !== '9999' && new Date(oldest).getTime() < cutoff) break;
        window.scrollBy(0, Math.max(window.innerHeight * 2, 1200));
        await sleep(CONFIG.scrollDelay + Math.floor(Math.random() * 800));
        if (token !== runToken) return;
        if (state.rateLimitedAt > startedAt || rateLimitShown()) {
          finish('X is rate limiting (429 or a Retry button). Stopped. Wait a few minutes, then start again.');
          return;
        }
        const after = Array.from(state.posts.values()).filter((p) => p.tags.includes(tag)).length;
        if (after === before) {
          stalls++;
          if (stalls >= CONFIG.stallLimit) break;
        } else {
          stalls = 0;
        }
        setStatus(`${tag}: ${after} posts, scroll ${i + 1}`);
      }
      chartTag = tag;
      renderTagSelect();
      scheduleRender();
      await sleep(2000 + Math.floor(Math.random() * 2000));
    }
    finish(`Done: ${tags.join(', ')}.`);
  }

  function stop() {
    if (!state.running) return;
    runToken++;
    finish('Stopped.');
  }

  function finish(msg) {
    state.running = false;
    state.current = '';
    setStatus(msg);
    console.log('🌡️ ' + msg);
    scheduleRender();
  }

  // ==========================================
  // EXPORT
  // ==========================================

  function posts() {
    return Array.from(state.posts.values()).sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  }

  function csvCell(v) {
    if (typeof v === 'number') return String(v);
    let s = v == null ? '' : String(v);
    if (/^[=+\-@]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }

  function postsCSV() {
    const cols = ['createdAt', 'cashtags', 'handle', 'label', 'score', 'terms', 'url', 'text'];
    const rows = [cols.map(csvCell).join(',')];
    for (const p of posts()) {
      rows.push([p.createdAt || '', p.tags.join(' '), p.handle, p.label, p.score,
        p.hits.map((h) => (h.negated ? 'not ' : '') + h.term + ' ' + h.weight).join('; '), p.url, p.text].map(csvCell).join(','));
    }
    return rows.join('\r\n');
  }

  function hourlyCSV() {
    const cols = ['cashtag', 'hourUtc', 'posts', 'bullish', 'bearish', 'neutral', 'netScore', 'moodIndex'];
    const rows = [cols.map(csvCell).join(',')];
    for (const tag of state.tags) {
      for (const b of series(tag)) {
        rows.push([tag, b.hour, b.posts, b.bullish, b.bearish, b.neutral, b.netScore, b.moodIndex == null ? '' : b.moodIndex].map(csvCell).join(','));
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
    if (format === 'posts' || format === 'csv') download(postsCSV(), 'csv', 'text/csv;charset=utf-8');
    else if (format === 'hourly') download(hourlyCSV(), 'csv', 'text/csv;charset=utf-8');
    else {
      const hourly = {};
      for (const tag of state.tags) hourly[tag] = series(tag);
      download(JSON.stringify({ script: ID, exportedAt: nowIso(), hoursBack: CONFIG.hoursBack, onePerAuthorPerHour: CONFIG.onePerAuthorPerHour, lexicon, hourly, posts: posts() }, null, 2), 'json', 'application/json');
    }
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
    canvas{width:100%;height:200px;display:block;background:#191919;border-radius:8px}
    .tip{position:absolute;pointer-events:none;background:#000;border:1px solid #2f3336;border-radius:6px;padding:4px 6px;font-size:11px;white-space:pre;display:none}
    .lg{display:inline-flex;align-items:center;gap:4px;margin-right:10px;color:#8b98a5}
    .sw{width:10px;height:10px;border-radius:2px;display:inline-block}
    textarea{width:100%;height:160px;background:#000;color:#e7e9ea;border:1px solid #2f3336;border-radius:6px;font:11px ui-monospace,monospace}
    .ex{margin:2px 0;color:#c4cbd1}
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

  const BULL = '#338ced';
  const BEAR = '#e5484d';
  let chartTag = '';

  const statusEl = el('div', { class: 'st' });
  const tagsInput = el('input', { placeholder: '$SOL, $BONK', size: '30' });
  const tagSelect = el('select');
  const summaryEl = el('div', { class: 'st' });
  const canvas = el('canvas', { width: '600', height: '200' });
  const tip = el('div', { class: 'tip' });
  const chartWrap = el('div', { style: 'position:relative' }, [canvas, tip]);
  const examplesEl = el('div');
  const lexArea = el('textarea');
  const lexBox = el('div', { style: 'display:none' }, [
    lexArea,
    el('div', { class: 'row' }, [
      el('button', { class: 'g', text: 'Save words', on: { click: () => saveLexicon() } }),
      el('button', { class: 'g', text: 'Reset to default', on: { click: () => resetLexicon() } }),
    ]),
  ]);
  const body = el('div', { class: 'b' }, [
    el('div', { class: 'row' }, [
      tagsInput,
      el('button', { text: 'Start', on: { click: () => start() } }),
      el('button', { class: 'g', text: 'Stop', on: { click: () => stop() } }),
    ]),
    statusEl,
    el('div', { class: 'row' }, [
      tagSelect,
      el('span', { class: 'lg' }, [el('span', { class: 'sw', style: 'background:' + BULL }), document.createTextNode('bullish posts')]),
      el('span', { class: 'lg' }, [el('span', { class: 'sw', style: 'background:' + BEAR }), document.createTextNode('bearish posts')]),
    ]),
    summaryEl,
    chartWrap,
    examplesEl,
    el('div', { class: 'row', style: 'margin-top:6px' }, [
      el('button', { class: 'g', text: 'Edit words', on: { click: () => { lexBox.style.display = lexBox.style.display === 'none' ? '' : 'none'; } } }),
      el('button', { class: 'g', text: 'Posts CSV', on: { click: () => exportAs('posts') } }),
      el('button', { class: 'g', text: 'Hourly CSV', on: { click: () => exportAs('hourly') } }),
      el('button', { class: 'g', text: 'JSON', on: { click: () => exportAs('json') } }),
    ]),
    lexBox,
  ]);
  const collapseBtn = el('button', { class: 'g', text: '-' });
  const header = el('div', { class: 'h' }, [
    el('b', { text: '🌡️ Cashtag Mood' }),
    collapseBtn,
    el('button', { class: 'g', text: '×', on: { click: () => destroy() } }),
  ]);
  collapseBtn.addEventListener('click', () => {
    const hidden = body.style.display === 'none';
    body.style.display = hidden ? '' : 'none';
    collapseBtn.textContent = hidden ? '-' : '+';
  });
  root.appendChild(el('div', { class: 'p' }, [header, body]));
  tagSelect.addEventListener('change', () => { chartTag = tagSelect.value; scheduleRender(); });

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

  function lexiconText() {
    return Object.keys(lexicon).map((k) => `${k} = ${lexicon[k]}`).join('\n');
  }

  function saveLexicon() {
    const next = {};
    let bad = 0;
    for (const line of lexArea.value.split('\n')) {
      const m = line.trim().match(/^(.+?)\s*[=:]\s*(-?\d+(?:\.\d+)?)$/);
      if (m) next[m[1].trim().toLowerCase()] = Number(m[2]);
      else if (line.trim()) bad++;
    }
    lexicon = next;
    try { localStorage.setItem(LS_LEXICON, JSON.stringify(lexicon)); } catch (e) { /* ignore */ }
    rescoreAll();
    setStatus(`Saved ${Object.keys(lexicon).length} terms${bad ? `, skipped ${bad} lines that were not "term = score"` : ''}. Rescored.`);
  }

  function resetLexicon() {
    lexicon = { ...CONFIG.lexicon };
    try { localStorage.removeItem(LS_LEXICON); } catch (e) { /* ignore */ }
    lexArea.value = lexiconText();
    rescoreAll();
    setStatus('Word list reset to the default. Rescored.');
  }

  function renderTagSelect() {
    if (!chartTag && state.tags.length) chartTag = state.tags[0];
    tagSelect.textContent = '';
    for (const t of state.tags) {
      const o = el('option', { value: t, text: t });
      if (t === chartTag) o.selected = true;
      tagSelect.appendChild(o);
    }
  }

  let renderTimer = 0;
  function scheduleRender() {
    if (renderTimer) return;
    renderTimer = setTimeout(() => { renderTimer = 0; render(); }, 400);
  }

  let lastSeries = [];

  function render() {
    const tag = chartTag;
    const mine = tag ? Array.from(state.posts.values()).filter((p) => p.tags.includes(tag)) : [];
    const bull = mine.filter((p) => p.label === 'bullish').length;
    const bear = mine.filter((p) => p.label === 'bearish').length;
    summaryEl.textContent = tag
      ? `${tag}: ${mine.length} posts, ${bull} bullish, ${bear} bearish, ${mine.length - bull - bear} neutral` +
        (bull + bear ? `, mood ${(((bull - bear) / (bull + bear)) * 100).toFixed(0)} (from -100 to 100)` : '')
      : 'No cashtag read yet.';
    lastSeries = tag ? series(tag) : [];
    drawChart(lastSeries);
    examplesEl.textContent = '';
    const sorted = mine.slice().sort((a, b) => b.score - a.score);
    const show = (label, list) => {
      if (!list.length) return;
      examplesEl.appendChild(el('div', { class: 'st', text: label }));
      for (const p of list) {
        examplesEl.appendChild(el('div', { class: 'ex' }, [
          el('a', { href: p.url, target: '_blank', rel: 'noopener noreferrer', text: `${p.score > 0 ? '+' : ''}${p.score} @${p.handle}` }),
          document.createTextNode(p.text.replace(/\s+/g, ' ').slice(0, 120)),
        ]));
      }
    };
    show('Most bullish', sorted.filter((p) => p.score > 0).slice(0, 3));
    show('Most bearish', sorted.filter((p) => p.score < 0).reverse().slice(0, 3));
  }

  const PAD = { l: 32, r: 8, t: 10, b: 22 };

  function drawChart(buckets) {
    const ctx = canvas.getContext && canvas.getContext('2d');
    if (!ctx) return;
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth || 600;
    const h = canvas.clientHeight || 200;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (!buckets.length) return;
    const max = Math.max(1, ...buckets.map((b) => Math.max(b.bullish, b.bearish)));
    const plotW = w - PAD.l - PAD.r;
    const plotH = h - PAD.t - PAD.b;
    const mid = PAD.t + plotH / 2;
    const slot = plotW / buckets.length;
    const barW = Math.max(2, slot - 2);
    ctx.font = '10px system-ui, sans-serif';
    ctx.fillStyle = '#9c9c9c';
    ctx.textAlign = 'right';
    ctx.fillText(String(max), PAD.l - 4, PAD.t + 8);
    ctx.fillText('0', PAD.l - 4, mid + 3);
    ctx.fillText(String(max), PAD.l - 4, PAD.t + plotH);
    ctx.strokeStyle = '#383838';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(PAD.l, mid + 0.5);
    ctx.lineTo(w - PAD.r, mid + 0.5);
    ctx.stroke();
    const half = plotH / 2 - 2;
    const roundBar = (x, y, bw, bh, up) => {
      if (bh <= 0) return;
      const r = Math.min(4, bw / 2, bh);
      ctx.beginPath();
      if (up) {
        ctx.moveTo(x, y + bh); ctx.lineTo(x, y + r); ctx.quadraticCurveTo(x, y, x + r, y);
        ctx.lineTo(x + bw - r, y); ctx.quadraticCurveTo(x + bw, y, x + bw, y + r); ctx.lineTo(x + bw, y + bh);
      } else {
        ctx.moveTo(x, y); ctx.lineTo(x, y + bh - r); ctx.quadraticCurveTo(x, y + bh, x + r, y + bh);
        ctx.lineTo(x + bw - r, y + bh); ctx.quadraticCurveTo(x + bw, y + bh, x + bw, y + bh - r); ctx.lineTo(x + bw, y);
      }
      ctx.closePath();
      ctx.fill();
    };
    buckets.forEach((b, i) => {
      const x = PAD.l + i * slot + 1;
      const up = (b.bullish / max) * half;
      const down = (b.bearish / max) * half;
      ctx.fillStyle = BULL;
      roundBar(x, mid - 1 - up, barW, up, true);
      ctx.fillStyle = BEAR;
      roundBar(x, mid + 2, barW, down, false);
    });
    ctx.fillStyle = '#9c9c9c';
    ctx.textAlign = 'center';
    const every = Math.max(1, Math.ceil(buckets.length / 8));
    buckets.forEach((b, i) => {
      if (i % every) return;
      const d = new Date(b.hour);
      ctx.fillText(String(d.getHours()).padStart(2, '0') + ':00', PAD.l + i * slot + slot / 2, h - 6);
    });
  }

  canvas.addEventListener('mousemove', (ev) => {
    if (!lastSeries.length) return;
    const r = canvas.getBoundingClientRect();
    const slot = (r.width - PAD.l - PAD.r) / lastSeries.length;
    const i = Math.floor((ev.clientX - r.left - PAD.l) / slot);
    const b = lastSeries[i];
    if (!b) { tip.style.display = 'none'; return; }
    const d = new Date(b.hour);
    tip.textContent = `${d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}\n` +
      `bullish ${b.bullish}, bearish ${b.bearish}, neutral ${b.neutral}\nnet score ${b.netScore}`;
    tip.style.display = 'block';
    tip.style.left = Math.min(r.width - 170, Math.max(0, ev.clientX - r.left + 10)) + 'px';
    tip.style.top = '8px';
  });
  canvas.addEventListener('mouseleave', () => { tip.style.display = 'none'; });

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
    posts,
    series,
    score: (text) => score(text),
    export: exportAs,
    destroy,
    config: CONFIG,
  };
  window.XActions[ID] = api;

  document.body.appendChild(host);
  tagsInput.value = savedTags().map(normalizeTag).filter(Boolean).join(', ');
  lexArea.value = lexiconText();
  installTap(onPayload);
  setStatus('Type cashtags and press Start.');
  console.log('🌡️ Cashtag Mood ready. Read-only: it reads posts and scores words, it never buys, sells or clicks anything.');
})();
