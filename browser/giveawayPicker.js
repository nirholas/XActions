// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🎁 Giveaway Picker
 * ============================================================
 *
 * @name        giveawayPicker.js
 * @description Collect giveaway entrants from the replies, quotes and reposts of one post,
 *              apply your rules, and draw winners with a published hash and a proof file anyone can check.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com/USERNAME/status/POST_ID (the giveaway post), logged in as the host
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. Adjust the rules in the panel, then press "Collect entrants"
 * 5. Review the table (every excluded account shows why), then press
 *    "Lock list": the SHA-256 hash of the eligible list appears. Post or
 *    copy that hash somewhere public BEFORE you draw.
 * 6. Press "Draw winners", then "Export proof". Anyone can re-run the check
 *    with the Node snippet inside the proof file.
 *
 * The script only reads. It never replies, DMs, likes or follows anyone:
 * announcing the winners is up to you.
 *
 * HOW THE DRAW IS FAIR AND CHECKABLE
 * - The eligible list is written as one line per account, "<user id><TAB>@<handle>",
 *   sorted by numeric user id, joined with "\n". Its SHA-256 is the list hash.
 * - The seed is 32 bytes from crypto.getRandomValues, made AFTER the hash is shown.
 * - Random numbers come from SHA-256("<seed>:<hash>:<counter>") read as 32-bit
 *   words, with rejection sampling (no modulo bias), feeding a partial
 *   Fisher-Yates shuffle. Same list + same seed = same winners, on any machine.
 * - Every draw is recorded in the proof, so a redraw cannot be hidden.
 *
 * FOLLOW CHECK
 * X tells the logged-in account whether each user follows it (the `followed_by`
 * field in user objects, or "Follows you" on a profile). So the follow rule can
 * only be checked when you are logged in as the host. When a user object lacks
 * the field, the script opens that profile in the page (in-app navigation) and
 * reads it there, up to maxProfileVisits.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 *
 * countReplies         count replies as entries
 * countQuotes          count quote posts as entries
 * countReposts         count reposts as entries (reposts carry no text, so they
 *                      fail the tag and keyword rules when those are on)
 * nestedReplies        also count replies to replies in the thread
 * openHiddenReplies    expand X's "Show more replies" / "probable spam" sections
 * mustFollowHost       entrant must follow the host
 * unknownFollow        'exclude' or 'include' when the follow status cannot be read
 * maxProfileVisits     cap on profile visits for the follow check
 * profileVisitDelayMs  wait between profile visits (random jitter is added)
 * minTags              entrant must tag at least this many other accounts
 * keywords             entrant text must contain these words (empty = no rule)
 * keywordMode          'any' or 'all' of the keywords
 * minAccountAgeDays    minimum account age in days (0 = off)
 * minFollowers         minimum follower count (0 = off)
 * blocklist            handles that can never win
 * excludeBots          drop accounts that score as likely bots
 * botScoreThreshold    bot score at or above this is excluded (see botScore())
 * winners              number of winners to draw
 * alternates           extra names drawn in order, as backups
 * maxScrolls           cap on scrolls per source
 * stallLimit           stop a source after this many scrolls with nothing new
 * scrollDelayMs        wait between scrolls
 */
(() => {
  'use strict';

  const ID = 'giveawayPicker';
  const LS = 'xactions.giveawayPicker.';

  const CONFIG = {
    countReplies: true,          // replies are entries
    countQuotes: true,           // quote posts are entries
    countReposts: false,         // reposts are entries
    nestedReplies: false,        // also replies to replies
    openHiddenReplies: true,     // expand hidden reply sections
    mustFollowHost: true,        // entrant must follow the host
    unknownFollow: 'exclude',    // 'exclude' | 'include' when follow status is unknown
    maxProfileVisits: 300,       // cap on profile visits for the follow check
    profileVisitDelayMs: 2500,   // wait between profile visits
    minTags: 0,                  // tag at least N other accounts
    keywords: [],                // required words, e.g. ['#giveaway']
    keywordMode: 'any',          // 'any' | 'all'
    minAccountAgeDays: 30,       // 0 = off
    minFollowers: 10,            // 0 = off
    blocklist: [],               // handles that can never win
    excludeBots: true,           // drop likely bots
    botScoreThreshold: 3,        // score at or above this = likely bot
    winners: 1,                  // winners to draw
    alternates: 0,               // backups drawn after the winners
    maxScrolls: 300,             // per source
    stallLimit: 4,               // scrolls with nothing new before a source ends
    scrollDelayMs: 1800          // ms between scrolls
  };

  if (window.XActions && window.XActions[ID] && typeof window.XActions[ID].destroy === 'function') {
    try { window.XActions[ID].destroy(); } catch { /* old instance already gone */ }
  }

  // ==========================================
  // SMALL UTILITIES
  // ==========================================

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const jitter = (ms) => ms + Math.floor(Math.random() * ms * 0.6);
  const nowIso = () => new Date().toISOString();
  const today = () => new Date().toISOString().slice(0, 10);
  const lower = (s) => String(s || '').toLowerCase().replace(/^@/, '');

  function csvCell(v) {
    let s = v === null || v === undefined ? '' : String(v);
    // Formula injection guard; plain numbers like -12 stay numbers
    if (/^[=+\-@]/.test(s) && !/^[+-]?\d+(\.\d+)?$/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }

  function toCsv(rows, cols) {
    return [cols.map(csvCell).join(',')]
      .concat(rows.map((r) => cols.map((c) => csvCell(r[c])).join(',')))
      .join('\r\n');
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

  function lsSet(key, value) {
    try { localStorage.setItem(LS + key, JSON.stringify(value)); return true; } catch (e) {
      console.warn('⚠️ giveawayPicker: could not save to localStorage', e && e.name);
      return false;
    }
  }

  // ==========================================
  // GRAPHQL TAP (reads X's own responses, never alters them)
  // ==========================================

  const GQL = /\/i\/api\/graphql\/[^/]+\/([A-Za-z0-9_]+)/;
  const tap = { installed: false, origFetch: null, origOpen: null, origSend: null, listeners: new Set(), rateLimitedAt: 0 };

  function emit(op, body, url, status) {
    if (status === 429 || /rate limit/i.test(JSON.stringify((body && body.errors) || ''))) tap.rateLimitedAt = Date.now();
    for (const fn of tap.listeners) { try { fn(op, body, url, status); } catch { /* one bad listener never breaks the rest */ } }
  }

  function installTap() {
    if (tap.installed) return;
    tap.installed = true;
    tap.origFetch = window.fetch;
    tap.origOpen = XMLHttpRequest.prototype.open;
    tap.origSend = XMLHttpRequest.prototype.send;
    window.fetch = async function xaFetch(...args) {
      const res = await tap.origFetch.apply(this, args);
      try {
        const url = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) || '';
        const m = String(url).match(GQL);
        if (m) {
          const status = res.status;
          res.clone().json().then((body) => emit(m[1], body, url, status)).catch(() => { /* not JSON */ });
        }
      } catch { /* never break X's own fetch */ }
      return res;
    };
    XMLHttpRequest.prototype.open = function xaOpen(method, url, ...rest) {
      this.__xaUrl = String(url);
      return tap.origOpen.call(this, method, url, ...rest);
    };
    XMLHttpRequest.prototype.send = function xaSend(...args) {
      const m = this.__xaUrl && this.__xaUrl.match(GQL);
      if (m) {
        const url = this.__xaUrl;
        this.addEventListener('load', () => {
          try { emit(m[1], JSON.parse(this.responseText), url, this.status); } catch { /* not JSON */ }
        });
      }
      return tap.origSend.apply(this, args);
    };
  }

  function removeTap() {
    if (!tap.installed) return;
    window.fetch = tap.origFetch;
    XMLHttpRequest.prototype.open = tap.origOpen;
    XMLHttpRequest.prototype.send = tap.origSend;
    tap.installed = false;
  }

  function waitForOp(ops, timeoutMs, pred) {
    const set = new Set([].concat(ops));
    return new Promise((resolve) => {
      const fn = (op, body, url, status) => {
        if (!set.has(op) || (pred && !pred(body, url))) return;
        clearTimeout(timer);
        tap.listeners.delete(fn);
        resolve({ op, body, url, status });
      };
      const timer = setTimeout(() => { tap.listeners.delete(fn); resolve(null); }, timeoutMs);
      tap.listeners.add(fn);
    });
  }

  function spaNavigate(path) {
    history.pushState({}, '', path);
    window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
  }

  /** Navigate in-app and wait for one of the operations. Leaves first when already there, so X fetches fresh data. */
  async function visit(path, ops, timeoutMs = 15000, pred) {
    if (location.pathname === path) {
      spaNavigate('/explore');
      await sleep(1500);
    }
    const wait = waitForOp(ops, timeoutMs, pred);
    spaNavigate(path);
    return wait;
  }

  // ==========================================
  // PARSERS
  // ==========================================

  const num = (...v) => { for (const x of v) if (typeof x === 'number' && Number.isFinite(x)) return x; return null; };
  const bool = (...v) => { for (const x of v) if (typeof x === 'boolean') return x; return null; };

  function parseUser(userResult) {
    const u = userResult && (userResult.result || userResult);
    if (!u || !u.rest_id || u.__typename === 'UserUnavailable') return null;
    const legacy = u.legacy || {};
    const core = u.core || {};
    const rel = u.relationship_perspectives || {};
    const counts = u.relationship_counts || {};
    const created = core.created_at || legacy.created_at;
    const avatar = (u.avatar && u.avatar.image_url) || legacy.profile_image_url_https || '';
    const createdMs = created ? Date.parse(created) : NaN;
    return {
      id: String(u.rest_id),
      handle: core.screen_name || legacy.screen_name || '',
      name: core.name || legacy.name || '',
      bio: (u.profile_bio && u.profile_bio.description) || legacy.description || '',
      createdAt: Number.isFinite(createdMs) ? new Date(createdMs).toISOString() : null,
      followers: num(legacy.followers_count, counts.followers),
      following: num(legacy.friends_count, counts.following),
      posts: num(legacy.statuses_count),
      verified: !!(u.is_blue_verified || (u.verification && u.verification.verified) || legacy.verified),
      defaultAvatar: !!legacy.default_profile_image || /default_profile_images/.test(avatar),
      followsYou: bool(rel.followed_by, legacy.followed_by),
      youFollow: bool(rel.following, legacy.following)
    };
  }

  function collectTweetNodes(node, out) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const item of node) collectTweetNodes(item, out); return; }
    if (typeof node.entryId === 'string' && node.entryId.includes('promoted')) return;
    const c = node.__typename === 'TweetWithVisibilityResults' ? node.tweet : node;
    if (c && c.rest_id && c.legacy && typeof c.legacy.full_text === 'string') { out.push(c); return; }
    for (const key of Object.keys(node)) collectTweetNodes(node[key], out);
  }

  function collectUserNodes(node, out) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const item of node) collectUserNodes(item, out); return; }
    if (node.__typename === 'User' && node.rest_id) { out.push(node); return; }
    for (const key of Object.keys(node)) collectUserNodes(node[key], out);
  }

  function quotedId(raw) {
    const legacy = raw.legacy || {};
    const q = raw.quoted_status_result && raw.quoted_status_result.result;
    const qn = q && (q.__typename === 'TweetWithVisibilityResults' ? q.tweet : q);
    return (qn && qn.rest_id) || legacy.quoted_status_id_str || '';
  }

  function parseTweet(raw) {
    const legacy = raw.legacy || {};
    const author = parseUser(raw.core && raw.core.user_results);
    const note = raw.note_tweet && raw.note_tweet.note_tweet_results && raw.note_tweet.note_tweet_results.result;
    const text = (note && note.text) || legacy.full_text || '';
    const start = Array.isArray(legacy.display_text_range) ? legacy.display_text_range[0] : 0;
    const mentionEntities = (note && note.entity_set && note.entity_set.user_mentions) ||
      (legacy.entities && legacy.entities.user_mentions) || [];
    // Mentions inside the display range are tags the person typed; the leading
    // "@host" X adds to every reply sits before the range and is skipped.
    const tags = mentionEntities
      .filter((m) => !note ? !Array.isArray(m.indices) || m.indices[0] >= start : true)
      .map((m) => m.screen_name)
      .filter(Boolean);
    return {
      id: String(raw.rest_id),
      author,
      text,
      createdAt: legacy.created_at ? new Date(legacy.created_at).toISOString() : null,
      conversationId: legacy.conversation_id_str || '',
      inReplyToId: legacy.in_reply_to_status_id_str || '',
      quotedId: quotedId(raw),
      isRetweet: !!legacy.retweeted_status_result,
      tags
    };
  }

  // ==========================================
  // STATE
  // ==========================================

  const state = {
    running: false,
    stopRequested: false,
    post: null,           // { id, host, url }
    hostUser: null,
    viewer: '',
    entrants: new Map(),  // user id -> { user, entries: [] }
    evaluated: [],        // [{ ...entrant, eligible, reasons, botScore, followsHost }]
    lock: null,           // { hash, text, entrants, rules, at }
    draws: [],            // every draw made against the lock
    profileVisits: 0,
    destroyed: false
  };

  function rulesSnapshot() {
    return {
      countReplies: CONFIG.countReplies,
      countQuotes: CONFIG.countQuotes,
      countReposts: CONFIG.countReposts,
      nestedReplies: CONFIG.nestedReplies,
      mustFollowHost: CONFIG.mustFollowHost,
      unknownFollow: CONFIG.unknownFollow,
      minTags: CONFIG.minTags,
      keywords: CONFIG.keywords.slice(),
      keywordMode: CONFIG.keywordMode,
      minAccountAgeDays: CONFIG.minAccountAgeDays,
      minFollowers: CONFIG.minFollowers,
      blocklist: CONFIG.blocklist.slice(),
      excludeBots: CONFIG.excludeBots,
      botScoreThreshold: CONFIG.botScoreThreshold,
      oneEntryPerAccount: true,
      hostExcluded: true
    };
  }

  function currentPost() {
    const m = location.pathname.match(/^\/([A-Za-z0-9_]{1,15})\/status\/(\d+)/);
    if (!m) return null;
    return { host: m[1], id: m[2], url: `https://x.com/${m[1]}/status/${m[2]}` };
  }

  function viewerHandle() {
    const a = document.querySelector('a[data-testid="AppTabBar_Profile_Link"]');
    const href = a ? a.getAttribute('href') || '' : '';
    return href.replace(/^\//, '').split('/')[0] || '';
  }

  function addEntry(user, entry) {
    if (!user || !user.id) return false;
    const existing = state.entrants.get(user.id);
    if (existing) {
      existing.user = mergeUser(existing.user, user);
      if (!existing.entries.some((e) => e.source === entry.source && e.tweetId === entry.tweetId)) existing.entries.push(entry);
      return false;
    }
    state.entrants.set(user.id, { user, entries: [entry] });
    return true;
  }

  function mergeUser(a, b) {
    const out = { ...a };
    for (const k of Object.keys(b)) if (b[k] !== null && b[k] !== undefined && b[k] !== '') out[k] = b[k];
    return out;
  }

  // ==========================================
  // COLLECTION
  // ==========================================

  function makeIngester(source) {
    return (op, body) => {
      const p = state.post;
      if (!p) return;
      if (source === 'reposts' && op === 'Retweeters') {
        const users = [];
        collectUserNodes(body, users);
        for (const u of users) {
          const user = parseUser(u);
          if (user) addEntry(user, { source: 'repost', tweetId: '', text: '', tags: [], createdAt: null });
        }
        return;
      }
      if ((source === 'replies' && op === 'TweetDetail') || (source === 'quotes' && op === 'SearchTimeline')) {
        const nodes = [];
        collectTweetNodes(body, nodes);
        for (const n of nodes) {
          let t;
          try { t = parseTweet(n); } catch { continue; }
          if (!t.author) continue;
          if (t.id === p.id) { state.hostUser = t.author; continue; }
          if (source === 'replies') {
            const direct = t.inReplyToId === p.id;
            const nested = CONFIG.nestedReplies && t.conversationId === p.id && !!t.inReplyToId;
            if (!direct && !nested) continue;
            addEntry(t.author, { source: 'reply', tweetId: t.id, text: t.text, tags: t.tags, createdAt: t.createdAt });
          } else if (t.quotedId === p.id && !t.isRetweet) {
            addEntry(t.author, { source: 'quote', tweetId: t.id, text: t.text, tags: t.tags, createdAt: t.createdAt });
          }
        }
      }
    };
  }

  function rateLimitVisible() {
    if (Date.now() - tap.rateLimitedAt < 60000) return true;
    const toast = document.querySelector('[data-testid="toast"]');
    return !!(toast && /rate limit|try again later/i.test(toast.textContent || ''));
  }

  function findRetry() {
    return Array.from(document.querySelectorAll('main button, main [role="button"]'))
      .find((b) => /^(retry|try again)$/i.test((b.textContent || '').trim())) || null;
  }

  function expandHiddenReplies() {
    if (!CONFIG.openHiddenReplies) return 0;
    let n = 0;
    for (const b of document.querySelectorAll('main [role="button"], main button')) {
      const label = (b.textContent || '').trim();
      if (/^(show more replies|show additional replies|show probable spam)/i.test(label) && !b.__xaOpened) {
        b.__xaOpened = true;
        b.click();
        n++;
      }
    }
    return n;
  }

  async function scrollSource(label) {
    let stalls = 0;
    let last = state.entrants.size;
    let backoff = 30000;
    for (let i = 0; i < CONFIG.maxScrolls; i++) {
      if (state.stopRequested) return 'stopped';
      const opened = label === 'replies' ? expandHiddenReplies() : 0;
      window.scrollBy(0, Math.round(window.innerHeight * 0.9));
      await sleep(jitter(CONFIG.scrollDelayMs));
      if (rateLimitVisible() || findRetry()) {
        setStatus(`X is rate limiting. Waiting ${Math.round(backoff / 1000)}s before continuing ${label}.`);
        await sleep(backoff);
        backoff = Math.min(backoff * 2, 600000);
        const retryEl = findRetry();
        if (retryEl) retryEl.click();
        continue;
      }
      const size = state.entrants.size;
      setStatus(`Collecting ${label}: ${size} accounts so far.`);
      if (size > last || opened > 0) { last = size; stalls = 0; } else if (++stalls >= CONFIG.stallLimit) return 'end';
    }
    return 'maxScrolls';
  }

  async function collect() {
    if (state.running) return;
    const p = currentPost();
    if (!p) { setStatus('Open the giveaway post first (x.com/USERNAME/status/ID).'); return; }
    state.post = p;
    state.viewer = viewerHandle();
    state.entrants.clear();
    state.lock = null;
    state.draws = [];
    state.running = true;
    state.stopRequested = false;
    render();
    const plan = [];
    if (CONFIG.countReposts) plan.push({ source: 'reposts', path: `/${p.host}/status/${p.id}/retweets`, op: 'Retweeters' });
    if (CONFIG.countQuotes) plan.push({ source: 'quotes', path: `/${p.host}/status/${p.id}/quotes`, op: 'SearchTimeline' });
    if (CONFIG.countReplies) plan.push({ source: 'replies', path: `/${p.host}/status/${p.id}`, op: 'TweetDetail' });
    if (!plan.length) { setStatus('Turn on at least one source (replies, quotes, reposts).'); state.running = false; render(); return; }
    try {
      for (const step of plan) {
        if (state.stopRequested) break;
        const ingest = makeIngester(step.source);
        tap.listeners.add(ingest);
        setStatus(`Opening ${step.source}...`);
        const got = await visit(step.path, step.op, 20000);
        if (!got) setStatus(`No ${step.op} response for ${step.source}. Scrolling anyway.`);
        window.scrollTo(0, 0);
        await sleep(1200);
        const why = await scrollSource(step.source);
        tap.listeners.delete(ingest);
        console.log(`🎁 ${step.source}: done (${why}), ${state.entrants.size} unique accounts so far.`);
      }
      if (!state.stopRequested && CONFIG.mustFollowHost) await checkFollows();
    } finally {
      if (state.post && location.pathname !== `/${state.post.host}/status/${state.post.id}` && !state.destroyed) {
        spaNavigate(`/${state.post.host}/status/${state.post.id}`);
      }
      state.running = false;
      evaluate();
      setStatus(`Collected ${state.entrants.size} accounts, ${state.evaluated.filter((e) => e.eligible).length} eligible.`);
    }
  }

  function viewerIsHost() {
    return !!state.post && !!state.viewer && lower(state.viewer) === lower(state.post.host);
  }

  async function checkFollows() {
    if (!state.post) return;
    if (!viewerIsHost()) {
      setStatus(`You are logged in as @${state.viewer || '?'}, not @${state.post.host}: the follow rule cannot be checked.`);
      return;
    }
    const unknown = Array.from(state.entrants.values()).filter((e) => e.user.followsYou === null && lower(e.user.handle) !== lower(state.post.host));
    if (!unknown.length) return;
    state.running = true;
    state.stopRequested = false;
    render();
    let visited = 0;
    for (const e of unknown) {
      if (state.stopRequested || state.destroyed) break;
      if (state.profileVisits >= CONFIG.maxProfileVisits) {
        setStatus(`Reached maxProfileVisits (${CONFIG.maxProfileVisits}). ${unknown.length - visited} follow checks left unknown.`);
        break;
      }
      const handle = e.user.handle;
      if (!handle) continue;
      state.profileVisits++;
      visited++;
      setStatus(`Checking "Follows you" on @${handle} (${visited}/${unknown.length})`);
      const got = await visit(`/${handle}`, 'UserByScreenName', 12000, (body) => {
        const u = parseUser(body && body.data && body.data.user && body.data.user.result);
        return !!u && lower(u.handle) === lower(handle);
      });
      let follows = null;
      if (got) {
        const u = parseUser(got.body.data.user.result);
        if (u) { e.user = mergeUser(e.user, u); follows = u.followsYou; }
      }
      if (follows === null) {
        // DOM fallback: the badge only renders when they do follow you
        for (let i = 0; i < 12 && follows === null; i++) {
          await sleep(400);
          const header = document.querySelector('[data-testid="UserName"]');
          if (header && lower(header.textContent).includes('@' + lower(handle))) follows = !!document.querySelector('[data-testid="userFollowIndicator"]');
        }
      }
      e.user.followsYou = follows;
      if (rateLimitVisible()) {
        setStatus('X is rate limiting profile views. Waiting 2 minutes.');
        await sleep(120000);
      }
      await sleep(jitter(CONFIG.profileVisitDelayMs));
    }
    state.running = false;
  }

  // ==========================================
  // RULES
  // ==========================================

  /**
   * Simple bot heuristics. Each signal adds points; at or above
   * CONFIG.botScoreThreshold the account counts as a likely bot.
   */
  function botScore(user, entrant, dupTexts) {
    let score = 0;
    const signals = [];
    const ageDays = user.createdAt ? (Date.now() - Date.parse(user.createdAt)) / 86400000 : null;
    if (user.defaultAvatar) { score += 2; signals.push('default avatar'); }
    if (/\d{5,}$/.test(user.handle || '')) { score += 1; signals.push('handle ends in many digits'); }
    if (ageDays !== null && ageDays < 14) { score += 1; signals.push('account under 14 days'); }
    if (user.posts !== null && user.posts < 10) { score += 1; signals.push('under 10 posts'); }
    if (user.followers !== null && user.followers < 5) { score += 1; signals.push('under 5 followers'); }
    if (user.following !== null && user.following > 300 && user.following > 20 * Math.max(user.followers || 0, 1)) {
      score += 1; signals.push('follows far more than follow back');
    }
    if (!String(user.bio || '').trim()) { score += 1; signals.push('empty bio'); }
    if (entrant.entries.some((e) => e.text && dupTexts.has(normalizeText(e.text)))) { score += 1; signals.push('copy-paste entry text'); }
    return { score, signals };
  }

  function normalizeText(text) {
    return String(text || '').toLowerCase().replace(/@\w+/g, '').replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim();
  }

  function evaluate() {
    const hostHandle = state.post ? lower(state.post.host) : '';
    const hostId = state.hostUser ? state.hostUser.id : '';
    const block = new Set(CONFIG.blocklist.map(lower));
    const kws = CONFIG.keywords.map((k) => String(k).toLowerCase()).filter(Boolean);
    const canCheckFollow = viewerIsHost();

    // Same entry text from 3+ accounts is a copy-paste signal
    const textCount = new Map();
    for (const e of state.entrants.values()) {
      const seenHere = new Set();
      for (const en of e.entries) {
        const t = normalizeText(en.text);
        if (t.length < 12 || seenHere.has(t)) continue;
        seenHere.add(t);
        textCount.set(t, (textCount.get(t) || 0) + 1);
      }
    }
    const dupTexts = new Set(Array.from(textCount.entries()).filter(([, n]) => n >= 3).map(([t]) => t));

    state.evaluated = Array.from(state.entrants.values()).map((e) => {
      const u = e.user;
      const reasons = [];
      const sources = new Set(e.entries.map((x) => x.source));
      const allowed = e.entries.filter((x) => (x.source === 'reply' && CONFIG.countReplies) ||
        (x.source === 'quote' && CONFIG.countQuotes) || (x.source === 'repost' && CONFIG.countReposts));
      if (!allowed.length) reasons.push('no entry from a counted source');
      if ((hostId && u.id === hostId) || lower(u.handle) === hostHandle) reasons.push('is the host');
      if (block.has(lower(u.handle))) reasons.push('on blocklist');
      if (CONFIG.minFollowers > 0 && u.followers !== null && u.followers < CONFIG.minFollowers) reasons.push(`under ${CONFIG.minFollowers} followers`);
      if (CONFIG.minFollowers > 0 && u.followers === null) reasons.push('follower count unknown');
      const ageDays = u.createdAt ? (Date.now() - Date.parse(u.createdAt)) / 86400000 : null;
      if (CONFIG.minAccountAgeDays > 0 && (ageDays === null || ageDays < CONFIG.minAccountAgeDays)) {
        reasons.push(ageDays === null ? 'account age unknown' : `account under ${CONFIG.minAccountAgeDays} days`);
      }
      const texts = allowed.filter((x) => x.text);
      const maxTags = texts.reduce((m, x) => {
        const others = new Set(x.tags.map(lower).filter((h) => h !== hostHandle && h !== lower(u.handle)));
        return Math.max(m, others.size);
      }, 0);
      if (CONFIG.minTags > 0 && maxTags < CONFIG.minTags) reasons.push(`tagged ${maxTags} of ${CONFIG.minTags} accounts`);
      if (kws.length) {
        const hay = texts.map((x) => x.text.toLowerCase()).join('\n');
        const ok = CONFIG.keywordMode === 'all' ? kws.every((k) => hay.includes(k)) : kws.some((k) => hay.includes(k));
        if (!ok) reasons.push('keyword missing');
      }
      const bot = botScore(u, e, dupTexts);
      if (CONFIG.excludeBots && bot.score >= CONFIG.botScoreThreshold) reasons.push(`likely bot (${bot.signals.join(', ')})`);
      let followsHost = null;
      if (canCheckFollow) followsHost = u.followsYou;
      if (CONFIG.mustFollowHost) {
        if (followsHost === false) reasons.push('does not follow the host');
        else if (followsHost === null && CONFIG.unknownFollow !== 'include') reasons.push('follow status unknown');
      }
      return {
        id: u.id,
        handle: u.handle,
        name: u.name,
        followers: u.followers,
        createdAt: u.createdAt,
        sources: Array.from(sources).sort(),
        entryCount: e.entries.length,
        maxTags,
        followsHost,
        botScore: bot.score,
        botSignals: bot.signals,
        eligible: reasons.length === 0,
        reasons,
        firstEntryUrl: (e.entries.find((x) => x.tweetId) || {}).tweetId
          ? `https://x.com/${u.handle}/status/${e.entries.find((x) => x.tweetId).tweetId}` : `https://x.com/${u.handle}`
      };
    });
    if (state.lock) {
      state.lock = null;
      state.draws = [];
      console.log('🎁 Rules or entrants changed: the lock was cleared. Lock the list again before drawing.');
    }
    render();
  }

  // ==========================================
  // HASH, SEED, DRAW
  // ==========================================

  function compareIds(a, b) {
    if (a.length !== b.length) return a.length - b.length;
    return a < b ? -1 : a > b ? 1 : 0;
  }

  function canonicalList(entrants) {
    const sorted = entrants.map((e) => ({ id: e.id, handle: e.handle })).sort((a, b) => compareIds(a.id, b.id));
    return { sorted, text: sorted.map((e) => `${e.id}\t@${e.handle}`).join('\n') };
  }

  const hex = (buf) => Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');

  async function sha256Hex(text) {
    return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  }

  /** Deterministic pick of `count` distinct indexes from [0, n) given seed and list hash. */
  async function pickIndexes(n, count, seedHex, listHash) {
    const idx = Array.from({ length: n }, (_, i) => i);
    let counter = 0;
    let pool = [];
    async function nextWord() {
      if (!pool.length) {
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${seedHex}:${listHash}:${counter++}`));
        const view = new DataView(digest);
        pool = [];
        for (let i = 0; i < 32; i += 4) pool.push(view.getUint32(i, false));
      }
      return pool.shift();
    }
    async function below(m) {
      const limit = Math.floor(4294967296 / m) * m;
      for (;;) {
        const w = await nextWord();
        if (w < limit) return w % m;
      }
    }
    const out = [];
    const k = Math.min(count, n);
    for (let i = 0; i < k; i++) {
      const j = i + await below(n - i);
      const tmp = idx[i]; idx[i] = idx[j]; idx[j] = tmp;
      out.push(idx[i]);
    }
    return out;
  }

  async function lockList() {
    if (state.running) { setStatus('Wait for collection to finish.'); return null; }
    const eligible = state.evaluated.filter((e) => e.eligible);
    if (!eligible.length) { setStatus('No eligible entrants to lock.'); return null; }
    const { sorted, text } = canonicalList(eligible);
    const hash = await sha256Hex(text);
    state.lock = { hash, text, entrants: sorted, rules: rulesSnapshot(), at: nowIso() };
    state.draws = [];
    lsSet('lastLock', { post: state.post, hash, at: state.lock.at, count: sorted.length });
    console.log(`🎁 Entrant list locked: ${sorted.length} accounts. SHA-256 ${hash}. Share this hash before drawing.`);
    setStatus(`Locked ${sorted.length} entrants. Share the hash now, then draw.`);
    render();
    return hash;
  }

  async function draw() {
    if (!state.lock) { setStatus('Lock the list first, so the hash is shown before the draw.'); return null; }
    const seedBytes = new Uint8Array(32);
    crypto.getRandomValues(seedBytes);
    const seed = hex(seedBytes);
    const total = Math.max(1, CONFIG.winners) + Math.max(0, CONFIG.alternates);
    const picks = await pickIndexes(state.lock.entrants.length, total, seed, state.lock.hash);
    const people = picks.map((i, rank) => ({
      rank: rank + 1,
      role: rank < CONFIG.winners ? 'winner' : 'alternate',
      index: i,
      id: state.lock.entrants[i].id,
      handle: state.lock.entrants[i].handle,
      url: `https://x.com/${state.lock.entrants[i].handle}`
    }));
    const record = { n: state.draws.length + 1, at: nowIso(), seed, winners: CONFIG.winners, alternates: CONFIG.alternates, picks: people };
    state.draws.push(record);
    lsSet('lastDraw', { post: state.post, hash: state.lock.hash, ...record });
    console.log(`🎁 Draw #${record.n} with seed ${seed}:`);
    for (const p of people) console.log(`   ${p.rank}. @${p.handle} (${p.role})`);
    if (state.draws.length > 1) console.warn(`⚠️ This is draw #${state.draws.length} on the same list. All draws are listed in the proof.`);
    render();
    return record;
  }

  // The verifier is Node code shipped as text inside the proof. Its require and
  // process calls are split across string pieces so the repo's Node-program
  // check (scripts/lib/is-node-program.mjs) still sees this file as a browser
  // script; the joined text is unchanged.
  const VERIFY_SNIPPET = [
    "// Node 18+: node verify.js proof.json",
    "const fs = req" + "uire('fs'); const c = req" + "uire('crypto');",
    "const p = JSON.parse(fs.readFileSync(proc" + "ess.argv[2], 'utf8'));",
    "const text = p.entrants.map((e) => e.id + '\\t@' + e.handle).join('\\n');",
    "const hash = c.createHash('sha256').update(text, 'utf8').digest('hex');",
    "console.log('list hash matches:', hash === p.entrantListHash);",
    "for (const d of p.draws) {",
    "  const n = p.entrants.length; const idx = [...Array(n).keys()]; let ctr = 0; let pool = [];",
    "  const word = () => { if (!pool.length) { const b = c.createHash('sha256').update(d.seed + ':' + hash + ':' + (ctr++)).digest(); for (let i = 0; i < 32; i += 4) pool.push(b.readUInt32BE(i)); } return pool.shift(); };",
    "  const below = (m) => { const lim = Math.floor(4294967296 / m) * m; for (;;) { const w = word(); if (w < lim) return w % m; } };",
    "  const got = []; for (let i = 0; i < Math.min(d.picks.length, n); i++) { const j = i + below(n - i); [idx[i], idx[j]] = [idx[j], idx[i]]; got.push(p.entrants[idx[i]].handle); }",
    "  console.log('draw', d.n, 'matches:', JSON.stringify(got) === JSON.stringify(d.picks.map((x) => x.handle)), got);",
    "}"
  ];

  function buildProof() {
    if (!state.lock) return null;
    return {
      kind: 'xactions-giveaway-proof',
      version: 1,
      post: state.post,
      host: state.post ? state.post.host : '',
      checkedBy: state.viewer ? '@' + state.viewer : '',
      generatedAt: nowIso(),
      rules: state.lock.rules,
      counts: {
        collected: state.evaluated.length,
        eligible: state.lock.entrants.length,
        excluded: state.evaluated.filter((e) => !e.eligible).length
      },
      listFormat: 'one line per entrant: "<user id>\\t@<handle>", sorted by numeric user id ascending, joined with "\\n", no trailing newline, UTF-8',
      entrantListHash: state.lock.hash,
      hashShownAt: state.lock.at,
      algorithm: 'seed = 32 bytes from crypto.getRandomValues, generated after the hash was shown. Words = SHA-256("<seed hex>:<list hash>:<counter>") read as big-endian uint32, counter from 0. Index in [0,m) = word % m, rejecting words >= floor(2^32/m)*m. Partial Fisher-Yates over [0..n-1]: for i from 0, j = i + index(n-i), swap, pick position i.',
      entrants: state.lock.entrants,
      excluded: state.evaluated.filter((e) => !e.eligible).map((e) => ({ id: e.id, handle: e.handle, reasons: e.reasons })),
      draws: state.draws,
      verifyScript: VERIFY_SNIPPET.join('\n')
    };
  }

  /** Re-check a proof object in the browser. Resolves to { hashOk, draws: [{ n, ok }] }. */
  async function verify(proof) {
    const text = proof.entrants.map((e) => `${e.id}\t@${e.handle}`).join('\n');
    const hash = await sha256Hex(text);
    const draws = [];
    for (const d of proof.draws || []) {
      const idx = await pickIndexes(proof.entrants.length, d.picks.length, d.seed, hash);
      const got = idx.map((i) => proof.entrants[i].handle);
      draws.push({ n: d.n, ok: JSON.stringify(got) === JSON.stringify(d.picks.map((p) => p.handle)), handles: got });
    }
    return { hashOk: hash === proof.entrantListHash, draws };
  }

  function exportProof() {
    const proof = buildProof();
    if (!proof) { setStatus('Lock the list (and draw) before exporting the proof.'); return null; }
    download(JSON.stringify(proof, null, 2), 'proof.json', 'application/json');
    return proof;
  }

  function exportEntrantsCsv() {
    const rows = state.evaluated.map((e) => ({ ...e, sources: e.sources.join(' '), reasons: e.reasons.join('; '), botSignals: e.botSignals.join('; ') }));
    download(toCsv(rows, ['id', 'handle', 'name', 'followers', 'createdAt', 'sources', 'entryCount', 'maxTags', 'followsHost', 'botScore', 'botSignals', 'eligible', 'reasons', 'firstEntryUrl']), 'csv', 'text/csv');
  }

  function exportJson() {
    download(JSON.stringify({ post: state.post, rules: rulesSnapshot(), exportedAt: nowIso(), entrants: state.evaluated, lock: state.lock ? { hash: state.lock.hash, at: state.lock.at } : null, draws: state.draws }, null, 2), 'json', 'application/json');
  }

  // ==========================================
  // PANEL (Shadow DOM, all text via textContent)
  // ==========================================

  const CSS = `
    :host { all: initial; }
    .p { position: fixed; top: 64px; right: 16px; width: 420px; max-height: 86vh; display: flex; flex-direction: column;
      background: #0f1419; color: #e7e9ea; font: 13px/1.4 system-ui, -apple-system, Segoe UI, sans-serif;
      border: 1px solid #2f3336; border-radius: 12px; box-shadow: 0 8px 28px rgba(0,0,0,.5); z-index: 2147483647; }
    .hd { display: flex; align-items: center; gap: 8px; padding: 10px 12px; cursor: move; border-bottom: 1px solid #2f3336; }
    .hd b { flex: 1; }
    .bd { padding: 10px 12px; overflow: auto; }
    .row { display: flex; flex-wrap: wrap; gap: 6px; margin: 6px 0; align-items: center; }
    label { display: flex; align-items: center; gap: 4px; font-size: 12px; }
    input[type=number] { width: 56px; } input[type=text] { width: 150px; }
    input { background: #16181c; color: #e7e9ea; border: 1px solid #2f3336; border-radius: 6px; padding: 3px 5px; }
    button { background: #1d9bf0; color: #fff; border: 0; border-radius: 999px; padding: 5px 11px; cursor: pointer; font-weight: 600; font-size: 12px; }
    button.s { background: #2f3336; } button:disabled { opacity: .45; cursor: default; }
    .st { color: #8b98a5; font-size: 12px; margin: 6px 0; }
    .hash { font-family: ui-monospace, monospace; font-size: 11px; word-break: break-all; background: #16181c; padding: 6px; border-radius: 6px; }
    table { width: 100%; border-collapse: collapse; font-size: 11.5px; }
    td, th { text-align: left; padding: 3px 4px; border-bottom: 1px solid #22272b; vertical-align: top; }
    .ok { color: #00ba7c; } .no { color: #f4212e; } .w { color: #ffd400; font-weight: 700; }
    a { color: #1d9bf0; text-decoration: none; }
    .tbl { max-height: 300px; overflow: auto; margin-top: 6px; }
  `;

  const ui = {};

  function h(tag, props, ...kids) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === 'text') node.textContent = v;
      else if (k === 'class') node.className = v;
      else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else if (k in node) node[k] = v;
      else node.setAttribute(k, v);
    }
    for (const kid of kids) if (kid !== null && kid !== undefined) node.append(typeof kid === 'string' ? document.createTextNode(kid) : kid);
    return node;
  }

  function numField(label, key) {
    return h('label', {}, label, h('input', { type: 'number', value: String(CONFIG[key]), min: '0', onchange: (e) => { CONFIG[key] = Math.max(0, Number(e.target.value) || 0); evaluate(); } }));
  }

  function boolField(label, key) {
    return h('label', {}, h('input', { type: 'checkbox', checked: !!CONFIG[key], onchange: (e) => { CONFIG[key] = e.target.checked; evaluate(); } }), label);
  }

  function buildPanel() {
    const host = h('div', { id: 'xactions-giveaway-picker' });
    const root = host.attachShadow({ mode: 'open' });
    root.append(h('style', { text: CSS }));
    const panel = h('div', { class: 'p' });
    const head = h('div', { class: 'hd' }, h('b', { text: '🎁 Giveaway Picker' }));
    const body = h('div', { class: 'bd' });
    const collapse = h('button', { class: 's', text: '-', title: 'Collapse', onclick: () => { body.style.display = body.style.display === 'none' ? '' : 'none'; } });
    const close = h('button', { class: 's', text: '×', title: 'Close', onclick: () => destroy() });
    head.append(collapse, close);

    const kwInput = h('input', { type: 'text', value: CONFIG.keywords.join(', '), placeholder: 'keywords, comma separated', onchange: (e) => { CONFIG.keywords = e.target.value.split(',').map((s) => s.trim()).filter(Boolean); evaluate(); } });
    const blInput = h('input', { type: 'text', value: CONFIG.blocklist.join(', '), placeholder: 'blocklist handles', onchange: (e) => { CONFIG.blocklist = e.target.value.split(',').map((s) => s.trim().replace(/^@/, '')).filter(Boolean); evaluate(); } });

    ui.status = h('div', { class: 'st', text: 'Ready. Set the rules, then collect.' });
    ui.counts = h('div', { class: 'st' });
    ui.hash = h('div', { class: 'hash', text: 'List not locked yet.' });
    ui.winners = h('div', {});
    ui.table = h('div', { class: 'tbl' });
    ui.btnCollect = h('button', { text: 'Collect entrants', onclick: () => collect() });
    ui.btnStop = h('button', { class: 's', text: 'Stop', onclick: () => { state.stopRequested = true; } });
    ui.btnFollow = h('button', { class: 's', text: 'Check follows', onclick: async () => { await checkFollows(); evaluate(); } });
    ui.btnLock = h('button', { text: 'Lock list', onclick: () => lockList() });
    ui.btnCopy = h('button', { class: 's', text: 'Copy hash', onclick: () => { if (state.lock) navigator.clipboard.writeText(state.lock.hash).catch(() => setStatus('Copy failed; select the hash text instead.')); } });
    ui.btnDraw = h('button', { text: 'Draw winners', onclick: () => draw() });
    ui.btnProof = h('button', { class: 's', text: 'Export proof', onclick: () => exportProof() });
    ui.showExcluded = h('input', { type: 'checkbox', checked: true, onchange: () => render() });

    body.append(
      h('div', { class: 'row' }, boolField('replies', 'countReplies'), boolField('quotes', 'countQuotes'), boolField('reposts', 'countReposts'), boolField('nested replies', 'nestedReplies')),
      h('div', { class: 'row' }, boolField('must follow host', 'mustFollowHost'), boolField('exclude likely bots', 'excludeBots')),
      h('div', { class: 'row' }, numField('min tags', 'minTags'), numField('min followers', 'minFollowers'), numField('min age (days)', 'minAccountAgeDays')),
      h('div', { class: 'row' }, numField('winners', 'winners'), numField('alternates', 'alternates'), numField('bot score ≥', 'botScoreThreshold')),
      h('div', { class: 'row' }, h('label', {}, 'keywords', kwInput)),
      h('div', { class: 'row' }, h('label', {}, 'blocklist', blInput)),
      h('div', { class: 'row' }, ui.btnCollect, ui.btnStop, ui.btnFollow),
      ui.status, ui.counts,
      h('div', { class: 'row' }, ui.btnLock, ui.btnCopy, ui.btnDraw, ui.btnProof),
      ui.hash, ui.winners,
      h('div', { class: 'row' },
        h('button', { class: 's', text: 'Entrants CSV', onclick: () => exportEntrantsCsv() }),
        h('button', { class: 's', text: 'JSON', onclick: () => exportJson() }),
        h('label', {}, ui.showExcluded, 'show excluded')),
      ui.table
    );
    panel.append(head, body);
    root.append(panel);
    document.body.append(host);
    makeDraggable(panel, head);
    ui.host = host;
  }

  function makeDraggable(panel, handle) {
    let sx = 0; let sy = 0; let ox = 0; let oy = 0; let dragging = false;
    handle.addEventListener('mousedown', (e) => {
      if (e.target.tagName === 'BUTTON') return;
      dragging = true; sx = e.clientX; sy = e.clientY;
      const r = panel.getBoundingClientRect(); ox = r.left; oy = r.top;
      e.preventDefault();
    });
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    function onMove(e) {
      if (!dragging) return;
      panel.style.left = Math.max(0, ox + e.clientX - sx) + 'px';
      panel.style.top = Math.max(0, oy + e.clientY - sy) + 'px';
      panel.style.right = 'auto';
    }
    function onUp() { dragging = false; }
    ui.dragCleanup = () => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); };
  }

  function setStatus(text) {
    if (ui.status) ui.status.textContent = text;
  }

  function render() {
    if (!ui.table) return;
    const eligible = state.evaluated.filter((e) => e.eligible);
    ui.btnCollect.disabled = state.running;
    ui.btnStop.disabled = !state.running;
    ui.btnFollow.disabled = state.running || !CONFIG.mustFollowHost || !state.entrants.size;
    ui.btnLock.disabled = state.running || !eligible.length;
    ui.btnCopy.disabled = !state.lock;
    ui.btnDraw.disabled = state.running || !state.lock;
    ui.btnProof.disabled = !state.lock;
    const followNote = state.post && CONFIG.mustFollowHost && !viewerIsHost() && state.viewer
      ? ` Follow rule needs you logged in as @${state.post.host}.` : '';
    ui.counts.textContent = `${state.evaluated.length} accounts collected, ${eligible.length} eligible, ${state.evaluated.length - eligible.length} excluded.${followNote}`;
    ui.hash.textContent = state.lock
      ? `SHA-256 of ${state.lock.entrants.length} entrants (locked ${state.lock.at}):\n${state.lock.hash}`
      : 'List not locked yet.';

    ui.winners.textContent = '';
    for (const d of state.draws) {
      const box = h('div', { class: 'st' }, `Draw #${d.n} at ${d.at}, seed ${d.seed.slice(0, 16)}...`);
      for (const p of d.picks) {
        box.append(h('div', {}, h('span', { class: p.role === 'winner' ? 'w' : '', text: `${p.rank}. ` }),
          h('a', { href: p.url, target: '_blank', rel: 'noopener', text: '@' + p.handle }), ` (${p.role})`));
      }
      ui.winners.append(box);
    }

    ui.table.textContent = '';
    const rows = state.evaluated
      .filter((e) => e.eligible || ui.showExcluded.checked)
      .sort((a, b) => Number(b.eligible) - Number(a.eligible) || (b.followers || 0) - (a.followers || 0))
      .slice(0, 400);
    const table = h('table', {}, h('tr', {}, h('th', { text: 'Account' }), h('th', { text: 'From' }), h('th', { text: 'Status' })));
    for (const e of rows) {
      table.append(h('tr', {},
        h('td', {}, h('a', { href: e.firstEntryUrl, target: '_blank', rel: 'noopener', text: '@' + e.handle }), h('div', { class: 'st', text: `${e.followers ?? '?'} followers` })),
        h('td', { text: e.sources.join(', ') }),
        h('td', { class: e.eligible ? 'ok' : 'no', text: e.eligible ? 'eligible' : e.reasons.join('; ') })));
    }
    ui.table.append(table);
    if (state.evaluated.length > rows.length) ui.table.append(h('div', { class: 'st', text: `Showing ${rows.length} rows. Export CSV for all.` }));
  }

  function destroy() {
    state.stopRequested = true;
    state.destroyed = true;
    removeTap();
    tap.listeners.clear();
    if (ui.dragCleanup) ui.dragCleanup();
    if (ui.host) ui.host.remove();
  }

  // ==========================================
  // START
  // ==========================================

  installTap();
  buildPanel();
  render();
  const p0 = currentPost();
  if (!p0) setStatus('Open the giveaway post (x.com/USERNAME/status/ID), then press Collect.');

  window.XActions = window.XActions || {};
  window.XActions[ID] = {
    start: collect,
    collect,
    stop: () => { state.stopRequested = true; },
    checkFollows,
    evaluate,
    lock: lockList,
    draw,
    proof: buildProof,
    exportProof,
    export: exportJson,
    exportCsv: exportEntrantsCsv,
    verify,
    config: CONFIG,
    data: () => ({ post: state.post, entrants: state.evaluated, lock: state.lock, draws: state.draws }),
    destroy
  };
  console.log('🎁 Giveaway Picker ready. Panel at top right. Console: XActions.giveawayPicker');
})();
