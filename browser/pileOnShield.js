// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🛡️ Pile-On Shield
 * ============================================================
 *
 * @name        pileOnShield.js
 * @description When a post goes viral, mute (not block) the repliers and quoters you don't follow who
 *              use hostile words or have brand-new accounts, and export the list so it can be undone. Dry run by default.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com/USERNAME/status/POST_ID (the post that is getting piled on)
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter, then click "Start"
 * 4. The script reloads the post in the app, reads the replies, then opens the
 *    post's Quotes page and reads the quotes. It lists who it would mute and why.
 *    The first run is a dry run and mutes nobody.
 * 5. To mute them, set `dryRun: false`, paste again and click "Start". For each
 *    account it opens the profile in the app, clicks "...", then "Mute @name".
 * 6. Click "Export CSV" / "Export JSON" to keep the list of muted accounts.
 *
 * Console API: window.XActions.pileOnShield.start() / .stop() / .data() / .export('csv')
 *
 * Accounts you follow (and so every mutual) are never muted, nor anyone in
 * `whitelist`. Muting is silent and reversible: they are not told, and they can
 * still see and reply to you. To undo, unmute the accounts in the export from
 * x.com/settings/muted/all, or run browser/massUnmute.js there (note: massUnmute
 * unmutes every muted account except the ones in its keepMuted list). The list of
 * accounts this script muted is also kept in localStorage, so Export works after a
 * reload. Stops at the first sign of a rate limit. Menu labels are matched in English.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * dryRun             true = only list who would be muted. Set false to mute.
 * includeReplies     Read replies to the post.
 * includeQuotes      Read quotes of the post (opens its Quotes page).
 * hostileWords       Small lexicon of hostility cues (edit freely; `*` at the end = longer forms).
 * maxAccountAgeDays  Also mute accounts younger than this many days (0 = off).
 * requireBoth        true = only mute when a hostile word AND a new account match.
 * protectFollowers   Never mute accounts that follow you.
 * protectVerified    Never mute verified accounts.
 * whitelist          Handles never muted (without @).
 * maxActions         Most accounts to mute in one run.
 * maxRead            Stop reading after this many replies plus quotes.
 * minDelay           Shortest wait between two mutes, in ms.
 * maxDelay           Longest wait between two mutes, in ms.
 * username           Your handle without @. Empty = read it from the sidebar.
 */
(() => {
  'use strict';

  const CONFIG = {
    dryRun: true,            // true = list only, false = mute
    includeReplies: true,    // read replies
    includeQuotes: true,     // read quotes (opens the Quotes page)
    hostileWords: [
      'idiot*', 'stupid', 'moron*', 'imbecile*', 'braindead', 'clown', 'loser*', 'pathetic',
      'disgusting', 'shut up', 'stfu', 'nobody asked', 'kys', 'kill yourself', 'go die',
      'trash', 'garbage', 'grifter*', 'fraud', 'liar', 'scum*', 'ratio', 'cope', 'seethe',
    ],                       // hostility cues, edit freely
    maxAccountAgeDays: 30,   // also mute accounts younger than this (0 = off)
    requireBoth: false,      // true = hostile word AND new account
    protectFollowers: false, // never mute accounts that follow you
    protectVerified: false,  // never mute verified accounts
    whitelist: [],           // handles never muted (without @)
    maxActions: 40,          // most accounts to mute per run
    maxRead: 3000,           // stop reading after this many replies plus quotes
    minDelay: 3000,          // ms, shortest wait between mutes
    maxDelay: 7000,          // ms, longest wait between mutes
    username: '',            // your handle without @, empty = read it from the sidebar
  };

  const ID = 'pileOnShield';
  const TAG = '🛡️ [pileOnShield]';
  const LS_MUTED = `xactions.${ID}.muted`;

  if (window.XActions && window.XActions[ID] && window.XActions[ID].running) {
    console.warn(TAG, 'Already running. Call window.XActions.pileOnShield.stop() first.');
    return;
  }

  // ---------------------------------------------------------------- helpers
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const jitter = (a, b) => Math.floor(a + Math.random() * Math.max(0, b - a));
  const HANDLE_RE = /^[A-Za-z0-9_]{1,15}$/;
  const toIso = (v) => { const t = v ? Date.parse(v) : NaN; return Number.isFinite(t) ? new Date(t).toISOString() : ''; };
  const today = () => new Date().toISOString().slice(0, 10);
  const boolOf = (...v) => { for (const x of v) if (typeof x === 'boolean') return x; return null; };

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
  function loadMuted() {
    try { const v = JSON.parse(localStorage.getItem(LS_MUTED) || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; }
  }
  function saveMuted(list) {
    try { localStorage.setItem(LS_MUTED, JSON.stringify(list.slice(-5000))); } catch (e) { console.warn(TAG, 'Could not save the muted list (storage full). Export it now.'); }
  }

  // ---------------------------------------------------------------- rules
  const WHITE = new Set(CONFIG.whitelist.map((h) => String(h).replace(/^@/, '').toLowerCase()));
  const LEXICON = CONFIG.hostileWords.map((w) => {
    const word = String(w).trim().toLowerCase();
    const stem = word.endsWith('*');
    const core = (stem ? word.slice(0, -1) : word).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    try { return { word, re: new RegExp(`(?<![\\p{L}\\p{N}])${core}${stem ? '\\p{L}*' : ''}(?![\\p{L}\\p{N}])`, 'iu') }; } catch (e) { return null; }
  }).filter(Boolean);

  /** Reasons to mute this author for this post, or null. */
  function evaluate(item, now = Date.now()) {
    const u = item.author;
    if (!u || !HANDLE_RE.test(u.handle) || WHITE.has(u.handle.toLowerCase())) return null;
    if (u.iFollow !== false) return null; // followed, mutual, or unknown: never muted
    if (CONFIG.protectFollowers && u.followsMe !== false) return null; // follows you or unknown
    if (CONFIG.protectVerified && u.verified) return null;
    const body = item.text.replace(/https?:\/\/\S+/g, ' ');
    const words = LEXICON.filter((l) => l.re.test(body)).map((l) => l.word);
    const age = u.createdAt ? (now - Date.parse(u.createdAt)) / 86400000 : NaN;
    const young = CONFIG.maxAccountAgeDays > 0 && age < CONFIG.maxAccountAgeDays;
    const reasons = [];
    if (words.length) reasons.push(`hostile: ${words.slice(0, 4).join(', ')}`);
    if (young) reasons.push(`account ${Math.floor(age)} days old`);
    if (CONFIG.requireBoth ? (words.length && young) : reasons.length) return reasons;
    return null;
  }

  // ---------------------------------------------------------------- state
  const state = {
    running: false,
    stop: false,
    saw429: false,
    lastOpAt: {},
    me: '',
    postId: '',
    postAuthor: '',
    phase: '',
    read: new Set(),
    candidates: new Map(), // handle(lower) -> row
    muted: loadMuted(),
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
        const m = url.match(GQL);
        if (m) {
          if (res.status === 429) state.saw429 = true;
          res.clone().json().then((p) => handlePayload(m[1], p)).catch(() => { /* not JSON */ });
        }
      } catch (e) { /* never break the page */ }
      return res;
    };
    XMLHttpRequest.prototype.open = function xaOpen(method, url, ...rest) {
      this.__xaUrl = String(url);
      return origOpen.call(this, method, url, ...rest);
    };
    XMLHttpRequest.prototype.send = function xaSend(...args) {
      const m = this.__xaUrl && this.__xaUrl.match(GQL);
      if (m) {
        this.addEventListener('load', () => {
          if (this.status === 429) state.saw429 = true;
          try { handlePayload(m[1], JSON.parse(this.responseText)); } catch (e) { /* not JSON */ }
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
    return {
      id: String(u.rest_id),
      handle: C.screen_name || L.screen_name || '',
      name: C.name || L.name || '',
      createdAt: toIso(C.created_at || L.created_at),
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
    const q = raw.quoted_status_result && raw.quoted_status_result.result;
    const qNode = q && (q.__typename === 'TweetWithVisibilityResults' ? q.tweet : q);
    return {
      id: String(raw.rest_id),
      author: parseUser(raw.core && raw.core.user_results),
      text: note || L.full_text || '',
      conversationId: L.conversation_id_str || '',
      quotedId: L.quoted_status_id_str || (qNode && qNode.rest_id) || '',
    };
  }

  function handlePayload(op, payload) {
    state.lastOpAt[op] = Date.now();
    if (!state.running || (op !== 'TweetDetail' && op !== 'SearchTimeline')) return;
    const nodes = [];
    try { collectTweetNodes(payload, nodes); } catch (e) { return; }
    for (const raw of nodes) {
      try { consider(parseTweet(raw)); } catch (e) { /* skip malformed node */ }
    }
  }

  function consider(t) {
    if (!t.author || t.id === state.postId || state.read.has(t.id) || state.read.size >= CONFIG.maxRead) return;
    const kind = t.quotedId === state.postId ? 'quote' : t.conversationId === state.postId ? 'reply' : '';
    if (!kind || (kind === 'reply' && !CONFIG.includeReplies) || (kind === 'quote' && !CONFIG.includeQuotes)) return;
    const h = t.author.handle.toLowerCase();
    if (h === state.me.toLowerCase() || h === state.postAuthor.toLowerCase()) return;
    state.read.add(t.id);
    const reasons = evaluate(t);
    if (reasons) {
      const prev = state.candidates.get(h);
      if (prev) {
        prev.count++;
        for (const r of reasons) if (!prev.reasons.includes(r)) prev.reasons += '; ' + r;
      } else {
        const row = {
          handle: t.author.handle,
          name: t.author.name,
          userId: t.author.id,
          kind,
          reasons: reasons.join('; '),
          count: 1,
          sample: t.text.replace(/\s+/g, ' ').slice(0, 200),
          url: `https://x.com/${t.author.handle}/status/${t.id}`,
          profile: `https://x.com/${t.author.handle}`,
          status: 'pending',
        };
        state.candidates.set(h, row);
        ui.addRow(row);
      }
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
  function expandSections() {
    const col = document.querySelector('[data-testid="primaryColumn"]');
    if (!col) return 0;
    let n = 0;
    for (const b of col.querySelectorAll('button, [role="button"]')) {
      const t = (b.textContent || '').trim();
      if (/^show (more|additional) replies|^show probable spam/i.test(t) && !b.dataset.xaExpanded) {
        b.dataset.xaExpanded = '1';
        b.click();
        n++;
      }
    }
    return n;
  }

  async function readPage(path, op) {
    const t0 = Date.now();
    goTo(path);
    await waitForOp([op], t0, 10000);
    await sleep(1000);
    let empty = 0;
    while (!state.stop && empty < 4 && state.read.size < CONFIG.maxRead) {
      if (rateLimited()) return false;
      const before = state.read.size;
      const since = Date.now();
      const expanded = op === 'TweetDetail' ? expandSections() : 0;
      window.scrollTo(0, document.body.scrollHeight);
      await waitForOp([op], since, expanded ? 8000 : 5000);
      await sleep(jitter(1200, 2500));
      empty = state.read.size === before ? empty + 1 : 0;
      ui.status(`Reading ${state.phase}... ${state.read.size} read, ${state.candidates.size} to mute`);
    }
    return !rateLimited();
  }

  // ---------------------------------------------------------------- action
  /** Open the profile in-app and mute from its "..." menu. */
  async function muteOne(row) {
    if (!/^\d+$/.test(row.userId || '') || !HANDLE_RE.test(row.handle)) return 'bad user id or handle';
    const t0 = Date.now();
    goTo(`/${row.handle}`);
    await waitForOp(['UserByScreenName', 'UserTweets'], t0, 8000);
    // Wait for THIS user's follow button: until then the previous profile (and its "..." menu) can still be on the page.
    const own = (s) => document.querySelector(`[data-testid="placementTracking"] [data-testid="${row.userId}-${s}"]`);
    const loaded = await waitFor(() => own('follow') || own('unfollow'), 8000);
    if (!loaded) return 'profile not loaded';
    // Second check on the live page: never mute someone you follow.
    if (own('unfollow')) return 'skipped: you follow them';
    const more = await waitFor(() => document.querySelector('[data-testid="userActions"]'), 8000);
    if (!more) return 'profile menu not found';
    more.click();
    const muteRe = new RegExp(`^\\s*(un)?mute @${row.handle}(?![A-Za-z0-9_])`, 'i');
    const item = await waitFor(() => [...document.querySelectorAll('[role="menuitem"]')].find((m) => muteRe.test(m.textContent || '')), 3000);
    if (!item) { pressEscape(); return 'menu has no Mute item'; }
    if (/^\s*unmute/i.test(item.textContent || '')) { pressEscape(); return 'already muted'; }
    item.click();
    await sleep(jitter(600, 1000));
    const sheet = document.querySelector('[data-testid="confirmationSheetConfirm"]');
    if (sheet) { sheet.click(); await sleep(jitter(400, 800)); }
    if (rateLimited()) return 'rate limited';
    return 'muted';
  }

  // ---------------------------------------------------------------- run
  async function start() {
    if (state.running) return;
    state.me = myHandle();
    const m = location.pathname.match(/^\/([A-Za-z0-9_]{1,15})\/status\/(\d+)/);
    if (!HANDLE_RE.test(state.me)) { ui.status('Could not find your handle. Set CONFIG.username and paste again.'); return; }
    if (!m) { ui.status('Open the post first (x.com/USERNAME/status/ID).'); return; }
    state.postAuthor = m[1];
    state.postId = m[2];
    state.running = true;
    state.stop = false;
    state.saw429 = false;
    api.running = true;
    installTap();
    console.log(TAG, `${CONFIG.dryRun ? 'DRY RUN' : 'LIVE'} on post ${state.postId}`);
    const postPath = `/${state.postAuthor}/status/${state.postId}`;

    let ok = true;
    if (CONFIG.includeReplies) {
      state.phase = 'replies';
      goTo(`/${state.postAuthor}`);
      await sleep(1500);
      ok = await readPage(postPath, 'TweetDetail');
    }
    if (ok && CONFIG.includeQuotes && !state.stop) {
      state.phase = 'quotes';
      ok = await readPage(postPath + '/quotes', 'SearchTimeline');
    }
    if (!ok) { finish('Rate limited while reading. Stopped with what was found.'); return; }

    const list = [...state.candidates.values()];
    if (CONFIG.dryRun) {
      list.forEach((r) => { r.status = 'would mute'; });
      ui.rerender();
      finish(`Dry run: ${list.length} accounts would be muted (cap per real run: ${CONFIG.maxActions}).`);
      return;
    }
    const already = new Set(state.muted.map((x) => String(x.handle).toLowerCase()));
    for (const row of list) {
      if (state.stop || state.actions >= CONFIG.maxActions) break;
      if (already.has(row.handle.toLowerCase())) { row.status = 'muted earlier'; continue; }
      if (rateLimited()) { finish('Rate limit seen. Stopped; try again later.'); return; }
      ui.status(`Muting ${state.actions + 1} of ${Math.min(list.length, CONFIG.maxActions)}: @${row.handle}`);
      let result;
      try { result = await muteOne(row); } catch (e) { result = 'error: ' + e.message; }
      row.status = result;
      row.at = new Date().toISOString();
      if (result === 'muted') {
        state.actions++;
        state.muted.push({ handle: row.handle, userId: row.userId, reasons: row.reasons, post: postPath, at: row.at });
        saveMuted(state.muted);
      }
      ui.rerender();
      console.log(TAG, result, '@' + row.handle);
      if (result === 'rate limited') { finish('Rate limit seen. Stopped; try again later.'); return; }
      await sleep(jitter(CONFIG.minDelay, CONFIG.maxDelay));
    }
    goTo(postPath);
    finish(`Done. Muted ${state.actions} accounts. Export the list to keep a record.`);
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
    return {
      me: state.me,
      post: state.postId ? `https://x.com/${state.postAuthor}/status/${state.postId}` : '',
      dryRun: CONFIG.dryRun,
      read: state.read.size,
      candidates: [...state.candidates.values()],
      mutedByThisScript: state.muted,
      undo: 'Unmute these at x.com/settings/muted/all, or run browser/massUnmute.js there (it unmutes everyone except its keepMuted list).',
      generatedAt: new Date().toISOString(),
    };
  }
  function exportData(fmt = 'json') {
    if (fmt === 'csv') {
      const rows = state.muted.length ? state.muted.map((m) => ({ ...m, status: 'muted' })) : [...state.candidates.values()];
      download(toCsv(['handle', 'status', 'reasons', 'post', 'at', 'userId', 'kind', 'count', 'url'], rows), 'csv', 'text/csv');
    } else {
      download(JSON.stringify(data(), null, 2), 'json', 'application/json');
    }
  }
  function clearLog() { state.muted = []; saveMuted([]); ui.counts(); }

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
      .row a{color:#1d9bf0;text-decoration:none;margin-right:10px}
      .mt{color:#71767b;font-size:12px}
      .rs{color:#ffd400;font-size:12px}
      .tx{white-space:pre-wrap;word-break:break-word}`;
    const box = document.createElement('div');
    box.className = 'box';
    const hd = document.createElement('div');
    hd.className = 'hd';
    const title = document.createElement('b');
    title.textContent = '🛡️ Pile-On Shield';
    const close = document.createElement('button');
    close.className = 'x';
    close.textContent = '✕';
    hd.append(title, close);
    const mode = document.createElement('div');
    mode.className = 'mode ' + (CONFIG.dryRun ? 'dry' : 'live');
    mode.textContent = CONFIG.dryRun ? 'DRY RUN: nobody will be muted' : `LIVE: will mute up to ${CONFIG.maxActions} accounts`;
    const st = document.createElement('div');
    st.className = 'st';
    st.textContent = 'Ready. Click Start on the post.';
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

    const link = (href, text) => { const a = document.createElement('a'); a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = text; return a; };
    function rowEl(r) {
      const d = document.createElement('div');
      d.className = 'row';
      const meta = document.createElement('div');
      meta.className = 'mt';
      meta.textContent = `@${r.handle} · ${r.kind}${r.count > 1 ? ' x' + r.count : ''} · ${r.status}`;
      const rs = document.createElement('div');
      rs.className = 'rs';
      rs.textContent = r.reasons;
      const tx = document.createElement('div');
      tx.className = 'tx';
      tx.textContent = r.sample.slice(0, 140) || '(no text)';
      d.append(meta, rs, tx, link(r.url, 'Open post'), link(r.profile, 'Profile'));
      return d;
    }
    return {
      status(s) { st.textContent = s; },
      counts() { ct.textContent = `Read: ${state.read.size} · To mute: ${state.candidates.size} · Muted this run: ${state.actions} · Muted by this script (saved): ${state.muted.length}`; },
      addRow(r) { if (ls.childElementCount < 300) ls.append(rowEl(r)); },
      rerender() { ls.textContent = ''; [...state.candidates.values()].slice(0, 300).forEach((r) => ls.append(rowEl(r))); this.counts(); },
    };
  })();
  ui.counts();

  const api = { running: false, start, stop, data, export: exportData, clearLog, _evaluate: evaluate };
  window.XActions = window.XActions || {};
  window.XActions[ID] = api;
  console.log(TAG, `Loaded (${CONFIG.dryRun ? 'dry run' : 'LIVE'}). Click Start in the panel, or run window.XActions.pileOnShield.start().`);
})();
