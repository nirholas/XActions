// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🚪 Leave Conversations
 * ============================================================
 *
 * @name        leaveConversations.js
 * @description Find threads where you are being mentioned by accounts that match your rules (not
 *              followed, keywords, many mentions) and leave them with X's "Leave this conversation" menu item. Dry run by default.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com (any page) while logged in, or x.com/notifications/mentions with source: 'current'
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Set the rules in CONFIG below
 * 4. Paste this entire script and press Enter, then click "Start"
 * 5. With source 'search' it opens a Latest search for "@you -from:you" inside the app
 *    and scrolls it. With source 'current' it scrolls the page you are on (for example
 *    your Mentions tab). It groups mentions by conversation and lists the threads that
 *    match, with the reasons. The first run is a dry run and leaves nothing.
 * 6. To leave them, set `dryRun: false`, paste again and click "Start". For each thread
 *    it opens one of the mentions, clicks "...", then "Leave this conversation".
 *
 * Console API: window.XActions.leaveConversations.start() / .stop() / .data() / .export('csv')
 *
 * Leaving a conversation removes your @ from it and stops its notifications; you can
 * still read it. X only offers the menu item on posts that mention you, so threads
 * where it is missing are reported as "not offered". Left threads are remembered in
 * localStorage. Threads where an account you follow or a whitelisted account
 * mentions you are skipped. Stops at the first sign of a rate limit. Menu labels are
 * matched in English.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * dryRun            true = only list threads. Set false to leave them.
 * source            'search' (Latest search for @you) or 'current' (scroll the page you are on).
 * notFollowed       Rule: you are mentioned by an account you don't follow.
 * keywords          Rule: a mention contains one of these words.
 * mentionsMoreThan  Rule: the thread mentions you more than this many times (0 = off).
 * matchMode         'any' = one enabled rule is enough, 'all' = every enabled rule must match.
 * whitelist         Handles whose threads are never left (without @).
 * protectFollowed   Skip threads where an account you follow mentions you.
 * maxActions        Most threads to leave in one run.
 * maxScan           Stop after reading this many mentions.
 * minDelay          Shortest wait between two leaves, in ms.
 * maxDelay          Longest wait between two leaves, in ms.
 * username          Your handle without @. Empty = read it from the sidebar.
 */
(() => {
  'use strict';

  const CONFIG = {
    dryRun: true,           // true = list only, false = leave the threads
    source: 'search',       // 'search' or 'current'
    notFollowed: true,      // rule: mentioned by an account you don't follow
    keywords: [],           // rule: mention contains one of these words
    mentionsMoreThan: 0,    // rule: more than this many mentions in the thread (0 = off)
    matchMode: 'any',       // 'any' or 'all' enabled rules
    whitelist: [],          // handles whose threads are never left (without @)
    protectFollowed: true,  // skip threads where someone you follow mentions you
    maxActions: 20,         // most threads to leave per run
    maxScan: 1000,          // stop after reading this many mentions
    minDelay: 3000,         // ms, shortest wait between leaves
    maxDelay: 7000,         // ms, longest wait between leaves
    username: '',           // your handle without @, empty = read it from the sidebar
  };

  const ID = 'leaveConversations';
  const TAG = '🚪 [leaveConversations]';
  const LS_LEFT = `xactions.${ID}.left`;

  if (window.XActions && window.XActions[ID] && window.XActions[ID].running) {
    console.warn(TAG, 'Already running. Call window.XActions.leaveConversations.stop() first.');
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
  function loadLeft() {
    try { return new Set(JSON.parse(localStorage.getItem(LS_LEFT) || '[]')); } catch (e) { return new Set(); }
  }
  function saveLeft(set) {
    try { localStorage.setItem(LS_LEFT, JSON.stringify([...set].slice(-5000))); } catch (e) { /* quota: not fatal */ }
  }

  // ---------------------------------------------------------------- state
  const state = {
    running: false,
    stop: false,
    saw429: false,
    lastOpAt: {},
    me: '',
    mentions: new Map(),  // tweet id -> mention
    threads: new Map(),   // conversation id -> { id, mentions: [] }
    rows: new Map(),      // conversation id -> row
    left: loadLeft(),
    actions: 0,
  };

  // ---------------------------------------------------------------- response tap (GraphQL + the v2 notifications JSON)
  const GQL = /\/i\/api\/graphql\/[^/?]+\/([A-Za-z0-9_]+)/;
  const NOTIF = /\/i\/api\/2\/notifications\//;
  const origFetch = window.fetch;
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  let tapped = false;

  function opOf(url) {
    const m = url.match(GQL);
    if (m) return m[1];
    return NOTIF.test(url) ? 'Notifications' : '';
  }
  function installTap() {
    if (tapped) return;
    tapped = true;
    window.fetch = async function xaFetch(...args) {
      const res = await origFetch.apply(this, args);
      try {
        const url = String((args[0] && args[0].url) || args[0] || '');
        const method = String((args[1] && args[1].method) || (args[0] && args[0].method) || 'GET').toUpperCase();
        const op = opOf(url);
        if (op) {
          if (res.status === 429) state.saw429 = true;
          res.clone().json()
            .then((p) => { if (method === 'POST') noteWrite(op, res.status, p); handlePayload(op, p); })
            .catch(() => { if (method === 'POST') noteWrite(op, res.status, null); });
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
      const op = this.__xaUrl ? opOf(this.__xaUrl) : '';
      if (op) {
        this.addEventListener('load', () => {
          if (this.status === 429) state.saw429 = true;
          let payload = null;
          try { payload = JSON.parse(this.responseText); } catch (e) { /* not JSON */ }
          if (this.__xaMethod === 'POST') noteWrite(op, this.status, payload);
          if (payload) handlePayload(op, payload);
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
  function parseGqlTweet(raw) {
    const L = raw.legacy || {};
    const u = raw.core && raw.core.user_results && raw.core.user_results.result;
    const UL = (u && u.legacy) || {};
    const UC = (u && u.core) || {};
    const rp = (u && u.relationship_perspectives) || {};
    const note = raw.note_tweet && raw.note_tweet.note_tweet_results && raw.note_tweet.note_tweet_results.result &&
      raw.note_tweet.note_tweet_results.result.text;
    return {
      id: String(raw.rest_id),
      handle: UC.screen_name || UL.screen_name || '',
      // X omits legacy.following when false; a full legacy object without it means false.
      iFollow: boolOf(rp.following, UL.following, Object.keys(UL).length ? false : undefined),
      text: note || L.full_text || '',
      createdAt: toIso(L.created_at),
      conversationId: L.conversation_id_str || String(raw.rest_id),
      mentions: ((L.entities && L.entities.user_mentions) || []).map((m) => String(m.screen_name || '').toLowerCase()),
    };
  }
  /** The older REST shape: { globalObjects: { tweets: {...}, users: {...} } }. */
  function parseGlobalObjects(payload) {
    const g = payload && payload.globalObjects;
    if (!g || !g.tweets) return [];
    const users = g.users || {};
    return Object.values(g.tweets).map((t) => {
      const u = users[t.user_id_str] || {};
      return {
        id: String(t.id_str || ''),
        handle: u.screen_name || '',
        iFollow: typeof u.following === 'boolean' ? u.following : (u.screen_name ? false : null),
        text: t.full_text || t.text || '',
        createdAt: toIso(t.created_at),
        conversationId: t.conversation_id_str || String(t.id_str || ''),
        mentions: ((t.entities && t.entities.user_mentions) || []).map((m) => String(m.screen_name || '').toLowerCase()),
      };
    });
  }

  function handlePayload(op, payload) {
    state.lastOpAt[op] = Date.now();
    if (!state.running) return;
    let list;
    try {
      if (op === 'Notifications') list = parseGlobalObjects(payload);
      else {
        const nodes = [];
        collectTweetNodes(payload, nodes);
        list = nodes.map(parseGqlTweet);
      }
    } catch (e) { return; }
    for (const t of list) consider(t);
  }

  function consider(t) {
    const me = state.me.toLowerCase();
    if (!t.id || !t.handle || t.handle.toLowerCase() === me) return;
    if (!t.mentions.includes(me) || state.mentions.has(t.id) || state.mentions.size >= CONFIG.maxScan) return;
    state.mentions.set(t.id, t);
    let th = state.threads.get(t.conversationId);
    if (!th) { th = { id: t.conversationId, mentions: [] }; state.threads.set(t.conversationId, th); }
    th.mentions.push(t);
    const row = evaluateThread(th);
    if (row) {
      const isNew = !state.rows.has(th.id);
      state.rows.set(th.id, row);
      if (isNew) ui.addRow(row); else ui.rerender();
    } else if (state.rows.delete(th.id)) {
      ui.rerender();
    }
    ui.counts();
  }

  // ---------------------------------------------------------------- rules
  const WHITE = new Set(CONFIG.whitelist.map((h) => String(h).replace(/^@/, '').toLowerCase()));

  /** A row for the thread when it should be left, else null. */
  function evaluateThread(th) {
    if (state.left.has(th.id)) return null;
    const ms = th.mentions;
    if (ms.some((m) => WHITE.has(m.handle.toLowerCase()))) return null;
    // Unknown follow state (null) counts as followed: never leave on a guess.
    if (CONFIG.protectFollowed && ms.some((m) => m.iFollow !== false)) return null;
    const checks = [];
    if (CONFIG.notFollowed) {
      const strangers = [...new Set(ms.filter((m) => m.iFollow === false).map((m) => '@' + m.handle))];
      checks.push(strangers.length ? `not followed: ${strangers.slice(0, 3).join(', ')}` : false);
    }
    if (CONFIG.keywords.length) {
      const kw = CONFIG.keywords.find((k) => ms.some((m) => m.text.toLowerCase().includes(String(k).toLowerCase())));
      checks.push(kw ? `keyword "${kw}"` : false);
    }
    if (CONFIG.mentionsMoreThan > 0) checks.push(ms.length > CONFIG.mentionsMoreThan ? `${ms.length} mentions` : false);
    if (!checks.length) return null;
    const hits = checks.filter(Boolean);
    if (CONFIG.matchMode === 'all' ? hits.length !== checks.length : hits.length === 0) return null;
    const latest = ms.slice().sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))[0];
    const prev = state.rows.get(th.id);
    return {
      conversationId: th.id,
      mentions: ms.length,
      accounts: [...new Set(ms.map((m) => '@' + m.handle))].slice(0, 6).join(' '),
      reasons: hits.join('; '),
      lastMention: latest.createdAt,
      tweetId: latest.id,
      url: `https://x.com/${latest.handle}/status/${latest.id}`,
      sample: latest.text.replace(/\s+/g, ' ').slice(0, 200),
      status: prev ? prev.status : 'pending',
    };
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
  function anyOpSince(since) { return Object.values(state.lastOpAt).some((t) => t > since); }
  function rateLimited() {
    if (state.saw429) return true;
    const toast = document.querySelector('[data-testid="toast"], [role="alert"]');
    if (toast && /rate limit|try again later|too many requests/i.test(toast.textContent || '')) return true;
    const col = document.querySelector('[data-testid="primaryColumn"]');
    return !!col && [...col.querySelectorAll('button, [role="button"]')].some((b) => /^\s*retry\s*$/i.test(b.textContent || ''));
  }

  async function collect() {
    if (CONFIG.source === 'search') {
      const q = `@${state.me} -from:${state.me}`;
      const t0 = Date.now();
      goTo(`/search?q=${encodeURIComponent(q)}&src=typed_query&f=live`);
      await waitForOp(['SearchTimeline'], t0, 10000);
    } else {
      // Responses for what is already on screen arrived before the tap: start from the top again.
      window.scrollTo(0, 0);
      await sleep(800);
    }
    let empty = 0;
    while (!state.stop && empty < 4 && state.mentions.size < CONFIG.maxScan) {
      if (rateLimited()) return false;
      const before = state.mentions.size;
      const since = Date.now();
      window.scrollTo(0, document.body.scrollHeight);
      const end = Date.now() + 8000;
      while (Date.now() < end && !anyOpSince(since) && !state.stop) await sleep(250);
      await sleep(jitter(1500, 3000));
      empty = state.mentions.size === before ? empty + 1 : 0;
      ui.status(`Reading mentions... ${state.mentions.size} read, ${state.rows.size} threads match`);
    }
    return !rateLimited();
  }

  // ---------------------------------------------------------------- action
  function articleFor(id) {
    return [...document.querySelectorAll('article[data-testid="tweet"]')].find((a) => a.querySelector(`a[href$="/status/${id}"] time`));
  }
  async function leaveOne(row) {
    const t0 = Date.now();
    goTo(new URL(row.url).pathname);
    await waitForOp(['TweetDetail'], t0, 10000);
    const art = await waitFor(() => articleFor(row.tweetId), 8000);
    if (!art) return 'post not found on page';
    const caret = art.querySelector('[data-testid="caret"]');
    if (!caret) return 'no menu button';
    caret.click();
    const item = await waitFor(() => [...document.querySelectorAll('[role="menuitem"]')].find((m) => /leave this conversation/i.test(m.textContent || '')), 3000);
    if (!item) { pressEscape(); return 'not offered'; }
    const tClick = Date.now();
    item.click();
    await sleep(jitter(600, 1000));
    const sheet = document.querySelector('[data-testid="confirmationSheetConfirm"]');
    if (sheet) { sheet.click(); await sleep(jitter(400, 800)); }
    if (rateLimited()) return 'rate limited';
    const why = await confirmWrite(tClick);
    return why || 'left';
  }

  // ---------------------------------------------------------------- run
  async function start() {
    if (state.running) return;
    state.me = myHandle();
    if (!HANDLE_RE.test(state.me)) { ui.status('Could not find your handle. Set CONFIG.username and paste again.'); return; }
    state.running = true;
    state.stop = false;
    state.saw429 = false;
    api.running = true;
    installTap();
    console.log(TAG, `${CONFIG.dryRun ? 'DRY RUN' : 'LIVE'} (source: ${CONFIG.source})`);

    if (!(await collect())) { finish('Rate limited while reading mentions. Stopped.'); return; }
    const list = [...state.rows.values()];
    if (CONFIG.dryRun) {
      list.forEach((r) => { r.status = 'would leave'; });
      ui.rerender();
      finish(`Dry run: ${list.length} threads would be left (cap per real run: ${CONFIG.maxActions}).`);
      return;
    }
    for (const snap of list) {
      if (state.stop || state.actions >= CONFIG.maxActions) break;
      if (rateLimited()) { finish('Rate limit seen. Stopped; try again later.'); return; }
      // Thread pages opened while leaving add more mentions (e.g. from someone you follow):
      // act only on threads that still match, using the current row.
      const row = state.rows.get(snap.conversationId);
      if (!row) { snap.status = 'skipped: no longer matches'; continue; }
      ui.status(`Leaving ${state.actions + 1} of ${Math.min(list.length, CONFIG.maxActions)}...`);
      let result;
      try { result = await leaveOne(row); } catch (e) { result = 'error: ' + e.message; }
      row.status = result;
      row.at = new Date().toISOString();
      if (result === 'unconfirmed') state.actions++; // a click happened: it counts toward the cap
      if (result === 'left') {
        state.actions++;
        state.left.add(row.conversationId);
        saveLeft(state.left);
      }
      ui.rerender();
      console.log(TAG, result, row.url);
      if (result === 'rate limited') { finish('Rate limit seen. Stopped; try again later.'); return; }
      await sleep(jitter(CONFIG.minDelay, CONFIG.maxDelay));
    }
    finish(`Done. Left ${state.actions} conversations.`);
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
    return { me: state.me, dryRun: CONFIG.dryRun, mentionsRead: state.mentions.size, threads: [...state.rows.values()], generatedAt: new Date().toISOString() };
  }
  function exportData(fmt = 'json') {
    if (fmt === 'csv') download(toCsv(['conversationId', 'url', 'mentions', 'accounts', 'reasons', 'lastMention', 'status', 'at', 'sample'], [...state.rows.values()]), 'csv', 'text/csv');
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
    title.textContent = '🚪 Leave Conversations';
    const close = document.createElement('button');
    close.className = 'x';
    close.textContent = '✕';
    hd.append(title, close);
    const mode = document.createElement('div');
    mode.className = 'mode ' + (CONFIG.dryRun ? 'dry' : 'live');
    mode.textContent = CONFIG.dryRun ? 'DRY RUN: no thread will be left' : `LIVE: will leave up to ${CONFIG.maxActions} threads`;
    const st = document.createElement('div');
    st.className = 'st';
    st.textContent = 'Ready. Click Start.';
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
      meta.textContent = `${r.mentions} mention${r.mentions === 1 ? '' : 's'} · ${r.accounts} · ${r.status}`;
      const rs = document.createElement('div');
      rs.className = 'rs';
      rs.textContent = r.reasons;
      const tx = document.createElement('div');
      tx.className = 'tx';
      tx.textContent = r.sample.slice(0, 140) || '(no text)';
      const a = document.createElement('a');
      a.href = r.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = 'Open thread';
      d.append(meta, rs, tx, a);
      return d;
    }
    return {
      status(s) { st.textContent = s; },
      counts() { ct.textContent = `Mentions read: ${state.mentions.size} · Threads: ${state.threads.size} · Match: ${state.rows.size} · Left: ${state.actions}`; },
      addRow(r) { if (ls.childElementCount < 300) ls.append(rowEl(r)); },
      rerender() { ls.textContent = ''; [...state.rows.values()].slice(0, 300).forEach((r) => ls.append(rowEl(r))); this.counts(); },
    };
  })();

  const api = { running: false, start, stop, data, export: exportData, _evaluateThread: evaluateThread, _parseGlobalObjects: parseGlobalObjects };
  window.XActions = window.XActions || {};
  window.XActions[ID] = api;
  console.log(TAG, `Loaded (${CONFIG.dryRun ? 'dry run' : 'LIVE'}). Click Start in the panel, or run window.XActions.leaveConversations.start().`);
})();
