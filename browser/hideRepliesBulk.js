// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🙈 Hide Replies in Bulk
 * ============================================================
 *
 * @name        hideRepliesBulk.js
 * @description On one of your own posts, hide the replies that match your rules (keywords, regex,
 *              accounts you don't follow, new accounts, likely bots) with X's "Hide reply" menu item. Dry run by default.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com/USERNAME/status/POST_ID (one of your own posts)
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Set the rules in CONFIG below
 * 4. Paste this entire script and press Enter, then click "Start"
 * 5. The script reloads the post in the app, scrolls through the replies, opens
 *    "Show more replies" / "Show probable spam" sections, and lists the replies that
 *    match with the reasons. The first run is a dry run and hides nothing.
 * 6. To hide them, set `dryRun: false`, paste again and click "Start".
 *
 * Console API: window.XActions.hideRepliesBulk.start() / .stop() / .data() / .export('csv')
 *
 * Hidden replies stay reachable behind the "hidden replies" icon on your post, and you
 * can unhide each one from the same menu. Account age, follow state and bot signals
 * come from X's own data for each reply author. Accounts you follow and accounts in
 * `whitelist` are never hidden. Stops at the first sign of a rate limit.
 * Menu labels are matched in English.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * dryRun             true = only list what would be hidden. Set false to hide.
 * keywords           Hide replies containing any of these words or phrases.
 * regexes            Hide replies matching any of these patterns (strings, case-insensitive).
 * notFollowed        Rule: the author is an account you don't follow.
 * maxAccountAgeDays  Rule: the author's account is younger than this (0 = off).
 * likelyBots         Rule: the author scores at least `botMinScore` on simple bot signals.
 * botMinScore        Bot signals needed (default avatar, digits handle, new, no bio,
 *                    few posts, follows many but few follow back, link-only reply).
 * matchMode          'any' = one enabled rule is enough, 'all' = every enabled rule must match.
 * whitelist          Handles that are never hidden (without @).
 * protectFollowed    Never hide replies from accounts you follow.
 * protectVerified    Never hide replies from verified accounts.
 * maxActions         Most replies to hide in one run.
 * maxReplies         Stop reading after this many replies.
 * minDelay           Shortest wait between two hides, in ms.
 * maxDelay           Longest wait between two hides, in ms.
 * username           Your handle without @. Empty = read it from the sidebar.
 */
(() => {
  'use strict';

  const CONFIG = {
    dryRun: true,            // true = list only, false = hide
    keywords: [],            // hide replies containing any of these
    regexes: [],             // patterns as strings, e.g. 't\\.me/'
    notFollowed: false,      // rule: author is not someone you follow
    maxAccountAgeDays: 0,    // rule: author account younger than this many days (0 = off)
    likelyBots: true,        // rule: simple bot heuristics
    botMinScore: 3,          // bot signals needed for the bot rule
    matchMode: 'any',        // 'any' or 'all' enabled rules
    whitelist: [],           // handles never hidden (without @)
    protectFollowed: true,   // never hide accounts you follow
    protectVerified: false,  // never hide verified accounts
    maxActions: 30,          // most replies to hide per run
    maxReplies: 2000,        // stop reading after this many replies
    minDelay: 2500,          // ms, shortest wait between hides
    maxDelay: 6000,          // ms, longest wait between hides
    username: '',            // your handle without @, empty = read it from the sidebar
  };

  const ID = 'hideRepliesBulk';
  const TAG = '🙈 [hideRepliesBulk]';

  if (window.XActions && window.XActions[ID] && window.XActions[ID].running) {
    console.warn(TAG, 'Already running. Call window.XActions.hideRepliesBulk.stop() first.');
    return;
  }

  // ---------------------------------------------------------------- helpers
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const jitter = (a, b) => Math.floor(a + Math.random() * Math.max(0, b - a));
  const HANDLE_RE = /^[A-Za-z0-9_]{1,15}$/;
  const toIso = (v) => { const t = v ? Date.parse(v) : NaN; return Number.isFinite(t) ? new Date(t).toISOString() : ''; };
  const today = () => new Date().toISOString().slice(0, 10);
  const boolOf = (...v) => { for (const x of v) if (typeof x === 'boolean') return x; return null; };
  const numOf = (...v) => { for (const x of v) if (typeof x === 'number' && Number.isFinite(x)) return x; return null; };

  function csvCell(v) {
    let s = v === null || v === undefined ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }
  function toCsv(headers, rows) {
    return [headers.map(csvCell).join(','), ...rows.map((r) => headers.map((h) => csvCell(r[h])).join(','))].join('\r\n');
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
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
  function myHandle() {
    if (CONFIG.username) return CONFIG.username.replace(/^@/, '');
    const a = document.querySelector('[data-testid="AppTabBar_Profile_Link"]');
    const m = a && (a.getAttribute('href') || '').match(/^\/([A-Za-z0-9_]{1,15})$/);
    return m ? m[1] : '';
  }
  async function waitFor(fn, timeout = 4000, step = 150) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const v = fn();
      if (v) return v;
      await sleep(step);
    }
    return null;
  }
  function pressEscape() {
    const t = document.activeElement || document.body;
    t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
  }

  // ---------------------------------------------------------------- rules
  const REGEXES = CONFIG.regexes.map((r) => { try { return new RegExp(String(r), 'iu'); } catch (e) { console.warn(TAG, 'Bad regex skipped:', r); return null; } }).filter(Boolean);
  const WHITE = new Set(CONFIG.whitelist.map((h) => String(h).replace(/^@/, '').toLowerCase()));

  /** Simple bot signals for one reply. Returns {score, signals}. */
  function botSignals(r, now = Date.now()) {
    const u = r.author;
    const s = [];
    if (u.defaultAvatar) s.push('default avatar');
    if (/\d{6,}$/.test(u.handle)) s.push('handle ends in many digits');
    const age = u.createdAt ? (now - Date.parse(u.createdAt)) / 86400000 : NaN;
    if (age < 30) s.push('account under 30 days');
    if (!u.bio) s.push('no bio');
    if (u.statuses !== null && u.statuses < 20) s.push('under 20 posts');
    if (u.followers !== null && u.followingCount !== null && u.followers < 10 && u.followingCount > 300) s.push('follows many, few followers');
    const words = r.text.replace(/@\w+/g, '').replace(/https?:\/\/\S+/g, '').trim();
    if (r.hasLink && words.length < 15) s.push('link with almost no text');
    return { score: s.length, signals: s };
  }

  /** Reasons a reply matches, or null when it does not (or is protected). */
  function evaluate(r, now = Date.now()) {
    const u = r.author;
    if (WHITE.has(u.handle.toLowerCase())) return null;
    if (CONFIG.protectFollowed && u.iFollow !== false) return null; // followed or unknown: never hidden
    if (CONFIG.protectVerified && u.verified) return null;
    const checks = [];
    const text = r.text.toLowerCase();
    if (CONFIG.keywords.length) {
      const k = CONFIG.keywords.find((w) => text.includes(String(w).toLowerCase()));
      checks.push(k ? `keyword "${k}"` : false);
    }
    if (REGEXES.length) {
      const re = REGEXES.find((x) => x.test(r.text));
      checks.push(re ? `regex ${re}` : false);
    }
    if (CONFIG.notFollowed) checks.push(u.iFollow === false ? 'not followed' : false);
    if (CONFIG.maxAccountAgeDays > 0) {
      const age = u.createdAt ? (now - Date.parse(u.createdAt)) / 86400000 : NaN;
      checks.push(age < CONFIG.maxAccountAgeDays ? `account ${Math.floor(age)} days old` : false);
    }
    if (CONFIG.likelyBots) {
      const b = botSignals(r, now);
      checks.push(b.score >= CONFIG.botMinScore ? `bot signals: ${b.signals.join(', ')}` : false);
    }
    if (!checks.length) return null;
    const hits = checks.filter(Boolean);
    if (CONFIG.matchMode === 'all' ? hits.length !== checks.length : hits.length === 0) return null;
    return hits;
  }

  // ---------------------------------------------------------------- state
  const state = {
    running: false,
    stop: false,
    saw429: false,
    lastOpAt: {},
    me: '',
    postId: '',
    replies: new Map(),    // id -> reply
    candidates: new Map(), // id -> row
    actions: 0,
  };

  // ---------------------------------------------------------------- GraphQL tap
  const GQL = /\/i\/api\/graphql\/[^/?]+\/([A-Za-z0-9_]+)/;
  const origFetch = window.fetch;
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  let tapped = false;

  function installTap() {
    if (tapped) return;
    tapped = true;
    window.fetch = async function xaFetch(...args) {
      const res = await origFetch.apply(this, args);
      try {
        const url = String((args[0] && args[0].url) || args[0] || '');
        const method = String((args[1] && args[1].method) || (args[0] && args[0].method) || 'GET').toUpperCase();
        const m = url.match(GQL);
        if (m) {
          if (res.status === 429) state.saw429 = true;
          res.clone().json()
            .then((p) => { if (method === 'POST') noteWrite(m[1], res.status, p); handlePayload(m[1], p); })
            .catch(() => { if (method === 'POST') noteWrite(m[1], res.status, null); });
        }
      } catch (e) { /* never break the page */ }
      return res;
    };
    XMLHttpRequest.prototype.open = function xaOpen(method, url, ...rest) {
      this.__xaUrl = String(url);
      this.__xaMethod = String(method || 'GET').toUpperCase();
      return origOpen.call(this, method, url, ...rest);
    };
    XMLHttpRequest.prototype.send = function xaSend(...args) {
      const m = this.__xaUrl && this.__xaUrl.match(GQL);
      if (m) {
        this.addEventListener('load', () => {
          if (this.status === 429) state.saw429 = true;
          let payload = null;
          try { payload = JSON.parse(this.responseText); } catch (e) { /* not JSON */ }
          if (this.__xaMethod === 'POST') noteWrite(m[1], this.status, payload);
          if (payload) handlePayload(m[1], payload);
        });
      }
      return origSend.apply(this, args);
    };
  }
  function removeTap() {
    if (!tapped) return;
    if (window.fetch.name === 'xaFetch') window.fetch = origFetch;
    XMLHttpRequest.prototype.open = origOpen;
    XMLHttpRequest.prototype.send = origSend;
    tapped = false;
  }
  // ---------------------------------------------------------------- write confirmation
  // X reads with GET and writes with POST. After a click, a POST GraphQL answer without
  // errors is X saying the change was made, whatever the operation is called today.
  const writes = [];
  function noteWrite(op, status, payload) {
    const errors = payload && Array.isArray(payload.errors) && payload.errors.length;
    writes.push({ op, at: Date.now(), ok: status < 400 && !errors, error: errors ? String(payload.errors[0].message || '') : (status >= 400 ? 'HTTP ' + status : '') });
    if (writes.length > 50) writes.shift();
  }
  /** null when X confirmed a write since t0; otherwise why not ('unconfirmed', or X's refusal). */
  async function confirmWrite(t0, ms = 6000) {
    const hit = await waitFor(() => writes.find((w) => w.at >= t0), ms);
    if (!hit) return 'unconfirmed';
    return hit.ok ? null : `refused by X (${hit.op}${hit.error ? ': ' + hit.error.slice(0, 80) : ''})`;
  }


  function collectTweetNodes(node, out) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const n of node) collectTweetNodes(n, out); return; }
    if (typeof node.entryId === 'string' && node.entryId.includes('promoted')) return;
    const c = node.__typename === 'TweetWithVisibilityResults' ? node.tweet : node;
    if (c && c.rest_id && c.legacy && typeof c.legacy.full_text === 'string') { out.push(c); return; }
    for (const k of Object.keys(node)) collectTweetNodes(node[k], out);
  }
  function parseUser(res) {
    const u = res && (res.result || res);
    if (!u || !u.rest_id) return null;
    const L = u.legacy || {};
    const C = u.core || {};
    const rp = u.relationship_perspectives || {};
    const rc = u.relationship_counts || {};
    return {
      id: String(u.rest_id),
      handle: C.screen_name || L.screen_name || '',
      name: C.name || L.name || '',
      createdAt: toIso(C.created_at || L.created_at),
      bio: (u.profile_bio && u.profile_bio.description) || L.description || '',
      defaultAvatar: !!L.default_profile_image || /default_profile_images/.test((u.avatar && u.avatar.image_url) || L.profile_image_url_https || ''),
      followers: numOf(L.followers_count, rc.followers),
      followingCount: numOf(L.friends_count, rc.following),
      statuses: numOf(L.statuses_count),
      verified: !!(u.is_blue_verified || (u.verification && u.verification.verified) || L.verified),
      // X omits legacy.following / followed_by when false, so a full legacy object without them means false.
      iFollow: boolOf(rp.following, L.following, Object.keys(L).length ? false : undefined),
      followsMe: boolOf(rp.followed_by, L.followed_by, Object.keys(L).length ? false : undefined),
    };
  }
  function parseTweet(raw) {
    const L = raw.legacy || {};
    const note = raw.note_tweet && raw.note_tweet.note_tweet_results && raw.note_tweet.note_tweet_results.result &&
      raw.note_tweet.note_tweet_results.result.text;
    return {
      id: String(raw.rest_id),
      author: parseUser(raw.core && raw.core.user_results),
      text: note || L.full_text || '',
      createdAt: toIso(L.created_at),
      conversationId: L.conversation_id_str || '',
      hasLink: ((L.entities && L.entities.urls) || []).length > 0,
    };
  }

  function handlePayload(op, payload) {
    state.lastOpAt[op] = Date.now();
    if (!state.running || op !== 'TweetDetail') return;
    const nodes = [];
    try { collectTweetNodes(payload, nodes); } catch (e) { return; }
    for (const raw of nodes) {
      try { consider(parseTweet(raw)); } catch (e) { /* skip malformed node */ }
    }
  }

  function consider(r) {
    if (!r.author || r.conversationId !== state.postId || r.id === state.postId) return;
    if (r.author.handle.toLowerCase() === state.me.toLowerCase()) return;
    if (state.replies.has(r.id) || state.replies.size >= CONFIG.maxReplies) return;
    state.replies.set(r.id, r);
    const reasons = evaluate(r);
    if (reasons) {
      const row = {
        id: r.id,
        url: `https://x.com/${r.author.handle}/status/${r.id}`,
        handle: r.author.handle,
        name: r.author.name,
        accountCreated: r.author.createdAt,
        reasons: reasons.join('; '),
        text: r.text.replace(/\s+/g, ' ').slice(0, 200),
        status: 'pending',
      };
      state.candidates.set(r.id, row);
      ui.addRow(row);
    }
    ui.counts();
  }

  // ---------------------------------------------------------------- navigation
  function goTo(path) {
    history.pushState({}, '', path);
    window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
  }
  async function waitForOp(ops, since, timeout) {
    const end = Date.now() + timeout;
    while (Date.now() < end && !state.stop) {
      if (ops.some((op) => (state.lastOpAt[op] || 0) > since)) return true;
      await sleep(250);
    }
    return false;
  }
  function rateLimited() {
    if (state.saw429) return true;
    const toast = document.querySelector('[data-testid="toast"], [role="alert"]');
    if (toast && /rate limit|try again later|too many requests/i.test(toast.textContent || '')) return true;
    const col = document.querySelector('[data-testid="primaryColumn"]');
    return !!col && [...col.querySelectorAll('button, [role="button"]')].some((b) => /^\s*retry\s*$/i.test(b.textContent || ''));
  }
  /** "Show more replies", "Show probable spam", "Show additional replies": expand, never act. */
  function expandSections() {
    const col = document.querySelector('[data-testid="primaryColumn"]');
    if (!col) return 0;
    let n = 0;
    for (const b of col.querySelectorAll('button, [role="button"]')) {
      const t = (b.textContent || '').trim();
      if (/^show (more|additional) replies|^show probable spam|^show replies$/i.test(t) && !b.dataset.xaExpanded) {
        b.dataset.xaExpanded = '1';
        b.click();
        n++;
      }
    }
    return n;
  }

  async function collect() {
    const path = `/${state.me}/status/${state.postId}`;
    goTo(`/${state.me}`);
    await sleep(1500);
    const t0 = Date.now();
    goTo(path);
    await waitForOp(['TweetDetail'], t0, 10000);
    await sleep(1000);
    let empty = 0;
    while (!state.stop && empty < 4 && state.replies.size < CONFIG.maxReplies) {
      if (rateLimited()) return false;
      const before = state.replies.size;
      const since = Date.now();
      const expanded = expandSections();
      window.scrollTo(0, document.body.scrollHeight);
      await waitForOp(['TweetDetail'], since, expanded ? 8000 : 5000);
      await sleep(jitter(1200, 2500));
      empty = state.replies.size === before ? empty + 1 : 0;
      ui.status(`Reading replies... ${state.replies.size} read, ${state.candidates.size} match`);
    }
    return !rateLimited();
  }

  // ---------------------------------------------------------------- action
  function replyArticle(id) {
    return [...document.querySelectorAll('article[data-testid="tweet"]')].find((a) => a.querySelector(`a[href$="/status/${id}"] time`));
  }
  async function findOnPage(id) {
    let art = replyArticle(id);
    if (art) return art;
    window.scrollTo(0, 0);
    await sleep(800);
    let lastY = -1;
    for (let i = 0; i < 60 && !state.stop; i++) {
      art = replyArticle(id);
      if (art) return art;
      expandSections();
      window.scrollBy(0, Math.round(window.innerHeight * 0.8));
      await sleep(jitter(500, 900));
      if (window.scrollY === lastY) break;
      lastY = window.scrollY;
    }
    return replyArticle(id);
  }

  async function hideOne(row) {
    const art = await findOnPage(row.id);
    if (!art) return 'reply not found on page';
    art.scrollIntoView({ block: 'center' });
    await sleep(jitter(300, 600));
    const caret = art.querySelector('[data-testid="caret"]');
    if (!caret) return 'no menu button';
    caret.click();
    const item = await waitFor(() => [...document.querySelectorAll('[role="menuitem"]')].find((m) => /^\s*hide reply/i.test(m.textContent || '')), 3000);
    if (!item) {
      const unhide = [...document.querySelectorAll('[role="menuitem"]')].some((m) => /unhide reply/i.test(m.textContent || ''));
      pressEscape();
      return unhide ? 'already hidden' : 'menu has no "Hide reply"';
    }
    const tClick = Date.now();
    item.click();
    await sleep(jitter(600, 1000));
    const confirmBtn = document.querySelector('[data-testid="confirmationSheetConfirm"]');
    if (confirmBtn) { confirmBtn.click(); await sleep(jitter(400, 800)); }
    // First hide on an account: X explains hidden replies in a sheet with one button.
    const info = [...document.querySelectorAll('[role="dialog"] [role="button"], [role="dialog"] button')].find((b) => /^(got it|ok|okay)$/i.test((b.textContent || '').trim()));
    if (info) { info.click(); await sleep(400); }
    if (rateLimited()) return 'rate limited';
    const why = await confirmWrite(tClick);
    return why || 'hidden';
  }

  // ---------------------------------------------------------------- run
  async function start() {
    if (state.running) return;
    state.me = myHandle();
    const m = location.pathname.match(/^\/([A-Za-z0-9_]{1,15})\/status\/(\d+)/);
    if (!HANDLE_RE.test(state.me)) { ui.status('Could not find your handle. Set CONFIG.username and paste again.'); return; }
    if (!m) { ui.status('Open one of your own posts (x.com/you/status/ID) first.'); return; }
    if (m[1].toLowerCase() !== state.me.toLowerCase()) { ui.status(`This post is by @${m[1]}. You can only hide replies on your own posts.`); return; }
    state.postId = m[2];
    state.running = true;
    state.stop = false;
    state.saw429 = false;
    api.running = true;
    installTap();
    console.log(TAG, `${CONFIG.dryRun ? 'DRY RUN' : 'LIVE'} on post ${state.postId}`);

    const ok = await collect();
    if (!ok) { finish('Rate limited while reading replies. Stopped.'); return; }
    const list = [...state.candidates.values()];
    if (CONFIG.dryRun) {
      list.forEach((r) => { r.status = 'would hide'; });
      ui.rerender();
      finish(`Dry run: ${list.length} of ${state.replies.size} replies would be hidden (cap per real run: ${CONFIG.maxActions}).`);
      return;
    }
    for (const row of list) {
      if (state.stop || state.actions >= CONFIG.maxActions) break;
      if (rateLimited()) { finish('Rate limit seen. Stopped; try again later.'); return; }
      ui.status(`Hiding ${state.actions + 1} of ${Math.min(list.length, CONFIG.maxActions)}...`);
      let result;
      try { result = await hideOne(row); } catch (e) { result = 'error: ' + e.message; }
      row.status = result;
      row.at = new Date().toISOString();
      if (result === 'hidden' || result === 'unconfirmed') state.actions++; // unconfirmed: a click happened
      ui.rerender();
      console.log(TAG, result, '@' + row.handle, row.url);
      if (result === 'rate limited') { finish('Rate limit seen. Stopped; try again later.'); return; }
      await sleep(jitter(CONFIG.minDelay, CONFIG.maxDelay));
    }
    finish(`Done. Hid ${state.actions} replies.`);
  }

  function finish(msg) {
    state.running = false;
    api.running = false;
    removeTap();
    ui.status(msg);
    console.log(TAG, msg);
  }
  function stop() { state.stop = true; ui.status('Stopping after the current step...'); }

  function data() {
    return { me: state.me, postId: state.postId, dryRun: CONFIG.dryRun, repliesRead: state.replies.size, replies: [...state.candidates.values()], generatedAt: new Date().toISOString() };
  }
  function exportData(fmt = 'json') {
    if (fmt === 'csv') download(toCsv(['handle', 'name', 'url', 'reasons', 'status', 'at', 'accountCreated', 'text', 'id'], [...state.candidates.values()]), 'csv', 'text/csv');
    else download(JSON.stringify(data(), null, 2), 'json', 'application/json');
  }

  // ---------------------------------------------------------------- panel (Shadow DOM, textContent only)
  const ui = (() => {
    const host = document.createElement('div');
    host.id = 'xactions-' + ID;
    host.style.cssText = 'position:fixed;top:12px;right:12px;z-index:2147483647;';
    const root = host.attachShadow({ mode: 'open' });
    const css = document.createElement('style');
    css.textContent = `
      .box{width:380px;max-height:70vh;display:flex;flex-direction:column;background:#0f1419;color:#e7e9ea;
        font:13px/1.4 system-ui,sans-serif;border:1px solid #2f3336;border-radius:12px;box-shadow:0 8px 28px rgba(0,0,0,.5)}
      .hd{display:flex;align-items:center;justify-content:space-between;padding:10px 12px;border-bottom:1px solid #2f3336;cursor:move}
      .hd b{font-size:14px}
      .x{background:none;border:0;color:#71767b;font-size:16px;cursor:pointer}
      .mode{margin:8px 12px 0;padding:4px 8px;border-radius:6px;font-weight:700;text-align:center}
      .dry{background:#003a1f;color:#00ba7c}.live{background:#3a0008;color:#f4212e}
      .st{padding:8px 12px;color:#71767b}
      .ct{padding:0 12px 8px}
      .bt{display:flex;flex-wrap:wrap;gap:6px;padding:0 12px 10px}
      button.b{background:#1d9bf0;color:#fff;border:0;border-radius:999px;padding:6px 12px;font-weight:600;cursor:pointer}
      button.s{background:#2f3336}
      .ls{overflow:auto;border-top:1px solid #2f3336}
      .row{padding:8px 12px;border-bottom:1px solid #16181c}
      .row a{color:#1d9bf0;text-decoration:none}
      .mt{color:#71767b;font-size:12px}
      .rs{color:#ffd400;font-size:12px}
      .tx{white-space:pre-wrap;word-break:break-word}`;
    const box = document.createElement('div');
    box.className = 'box';
    const hd = document.createElement('div');
    hd.className = 'hd';
    const title = document.createElement('b');
    title.textContent = '🙈 Hide Replies in Bulk';
    const close = document.createElement('button');
    close.className = 'x';
    close.textContent = '✕';
    hd.append(title, close);
    const mode = document.createElement('div');
    mode.className = 'mode ' + (CONFIG.dryRun ? 'dry' : 'live');
    mode.textContent = CONFIG.dryRun ? 'DRY RUN: nothing will be hidden' : `LIVE: will hide up to ${CONFIG.maxActions} replies`;
    const st = document.createElement('div');
    st.className = 'st';
    st.textContent = 'Ready. Click Start on one of your posts.';
    const ct = document.createElement('div');
    ct.className = 'ct';
    const bt = document.createElement('div');
    bt.className = 'bt';
    const mk = (label, fn, cls = 'b') => { const b = document.createElement('button'); b.className = cls; b.textContent = label; b.addEventListener('click', fn); bt.appendChild(b); };
    mk('Start', () => start());
    mk('Stop', () => stop(), 'b s');
    mk('Export CSV', () => exportData('csv'), 'b s');
    mk('Export JSON', () => exportData('json'), 'b s');
    const ls = document.createElement('div');
    ls.className = 'ls';
    box.append(hd, mode, st, ct, bt, ls);
    root.append(css, box);
    document.body.appendChild(host);

    close.addEventListener('click', () => { stop(); host.remove(); });
    let drag = null;
    hd.addEventListener('mousedown', (e) => { drag = { x: e.clientX - host.offsetLeft, y: e.clientY - host.offsetTop }; });
    window.addEventListener('mousemove', (e) => { if (drag) { host.style.left = (e.clientX - drag.x) + 'px'; host.style.top = (e.clientY - drag.y) + 'px'; host.style.right = 'auto'; } });
    window.addEventListener('mouseup', () => { drag = null; });

    function rowEl(r) {
      const d = document.createElement('div');
      d.className = 'row';
      const meta = document.createElement('div');
      meta.className = 'mt';
      meta.textContent = `@${r.handle} · ${r.status}`;
      const rs = document.createElement('div');
      rs.className = 'rs';
      rs.textContent = r.reasons;
      const tx = document.createElement('div');
      tx.className = 'tx';
      tx.textContent = r.text.slice(0, 140) || '(no text)';
      const a = document.createElement('a');
      a.href = r.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = 'Open reply';
      d.append(meta, rs, tx, a);
      return d;
    }
    return {
      status(s) { st.textContent = s; },
      counts() { ct.textContent = `Replies read: ${state.replies.size} · Match: ${state.candidates.size} · Hidden: ${state.actions}`; },
      addRow(r) { if (ls.childElementCount < 300) ls.append(rowEl(r)); },
      rerender() { ls.textContent = ''; [...state.candidates.values()].slice(0, 300).forEach((r) => ls.append(rowEl(r))); this.counts(); },
    };
  })();

  const api = { running: false, start, stop, data, export: exportData, _evaluate: evaluate, _botSignals: botSignals };
  window.XActions = window.XActions || {};
  window.XActions[ID] = api;
  console.log(TAG, `Loaded (${CONFIG.dryRun ? 'dry run' : 'LIVE'}). Click Start in the panel, or run window.XActions.hideRepliesBulk.start().`);
})();
