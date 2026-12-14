// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 💤 Inactive Unfollow
 * ============================================================
 *
 * @name        inactiveUnfollow.js
 * @description Find the accounts you follow whose newest post or reply is older than N days, with a
 *              whitelist and mutual protection, and unfollow them with the profile's follow button. Dry run by default.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com/USERNAME/following (your own Following list)
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter, then click "Start"
 * 4. It scrolls your Following list and reads it from X's own responses. Then it
 *    visits each account's "Replies" tab inside the app, one at a time with a pause,
 *    and reads the date of their newest post or reply.
 * 5. The first run is a dry run: it lists the inactive accounts and unfollows nobody.
 * 6. To unfollow, set `dryRun: false`, paste again and click "Start". On each inactive
 *    profile it clicks "Following", then "Unfollow" in the confirm sheet.
 *
 * Console API: window.XActions.inactiveUnfollow.start() / .stop() / .data() / .export('csv')
 *
 * Last-activity dates are cached in localStorage for `cacheDays`, so a second run
 * (for example after a dry run) does not visit every profile again. Accounts with
 * no readable posts (empty response, protected) are skipped, not unfollowed, unless
 * X reports they never posted at all. Stops at the first sign of a rate limit.
 * Checking profiles is slow on purpose: about one every 4 to 9 seconds.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * dryRun            true = only list inactive accounts. Set false to unfollow.
 * minDays           Inactive means the newest post or reply is at least this many days old.
 * whitelist         Handles never unfollowed (without @).
 * protectMutuals    Never unfollow accounts that follow you back.
 * protectVerified   Never unfollow verified accounts.
 * includeReplies    Count replies as activity (reads the Replies tab, recommended).
 * maxActions        Most accounts to unfollow in one run.
 * maxProfileChecks  Most profiles to visit in one run (cached ones do not count).
 * maxFollowing      Stop reading the Following list after this many accounts.
 * checkOrder        'oldestFirst' (accounts you followed longest ago) or 'newestFirst'.
 * cacheDays         Reuse a cached last-activity date for this many days.
 * visitDelayMin     Shortest wait between profile visits, in ms.
 * visitDelayMax     Longest wait between profile visits, in ms.
 * username          Your handle without @. Empty = read it from the sidebar.
 */
(() => {
  'use strict';

  const CONFIG = {
    dryRun: true,              // true = list only, false = unfollow
    minDays: 180,              // inactive if newest post/reply is at least this old
    whitelist: [],             // handles never unfollowed (without @)
    protectMutuals: true,      // never unfollow accounts that follow you
    protectVerified: false,    // never unfollow verified accounts
    includeReplies: true,      // count replies as activity
    maxActions: 25,            // most unfollows per run
    maxProfileChecks: 150,     // most profile visits per run
    maxFollowing: 5000,        // stop reading the Following list after this many
    checkOrder: 'oldestFirst', // 'oldestFirst' or 'newestFirst'
    cacheDays: 7,              // reuse cached activity dates this long
    visitDelayMin: 4000,       // ms, shortest wait between profile visits
    visitDelayMax: 9000,       // ms, longest wait between profile visits
    username: '',              // your handle without @, empty = read it from the sidebar
  };

  const ID = 'inactiveUnfollow';
  const TAG = '💤 [inactiveUnfollow]';
  const LS_CACHE = `xactions.${ID}.activity`;
  const DAY = 86400000;

  if (window.XActions && window.XActions[ID] && window.XActions[ID].running) {
    console.warn(TAG, 'Already running. Call window.XActions.inactiveUnfollow.stop() first.');
    return;
  }

  // ---------------------------------------------------------------- helpers
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const jitter = (a, b) => Math.floor(a + Math.random() * Math.max(0, b - a));
  const HANDLE_RE = /^[A-Za-z0-9_]{1,15}$/;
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
  function loadCache() {
    try { const v = JSON.parse(localStorage.getItem(LS_CACHE) || '{}'); return v && typeof v === 'object' ? v : {}; } catch (e) { return {}; }
  }
  function saveCache(c) {
    const entries = Object.entries(c).sort((a, b) => (b[1].checkedAt || '').localeCompare(a[1].checkedAt || '')).slice(0, 8000);
    try { localStorage.setItem(LS_CACHE, JSON.stringify(Object.fromEntries(entries))); } catch (e) { /* quota: not fatal */ }
  }

  // ---------------------------------------------------------------- state
  const state = {
    running: false,
    stop: false,
    saw429: false,
    lastOpAt: {},
    me: '',
    following: new Map(), // handle(lower) -> user, in list order
    visit: null,          // { handle, since, last, tweets, user }
    rows: new Map(),      // handle(lower) -> result row
    checks: 0,
    actions: 0,
    cache: loadCache(),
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
      statuses: numOf(L.statuses_count),
      verified: !!(u.is_blue_verified || (u.verification && u.verification.verified) || L.verified),
      protected: !!((u.privacy && u.privacy.protected) || L.protected),
      // X omits followed_by when false; a full legacy object without it means false.
      followsMe: boolOf(rp.followed_by, L.followed_by, Object.keys(L).length ? false : undefined),
    };
  }
  /** Users in a Following response, in order. */
  function collectUsers(node, out) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const n of node) collectUsers(n, out); return; }
    if (typeof node.entryId === 'string' && node.entryId.includes('promoted')) return;
    if (node.user_results && node.user_results.result) {
      const u = parseUser(node.user_results);
      if (u && u.handle) out.push(u);
      return;
    }
    for (const k of Object.keys(node)) collectUsers(node[k], out);
  }
  function collectTweetNodes(node, out) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const n of node) collectTweetNodes(n, out); return; }
    const c = node.__typename === 'TweetWithVisibilityResults' ? node.tweet : node;
    if (c && c.rest_id && c.legacy && typeof c.legacy.full_text === 'string') { out.push(c); return; }
    for (const k of Object.keys(node)) collectTweetNodes(node[k], out);
  }
  /** User from a UserByScreenName answer. */
  function findUser(node) {
    const r = node && node.data && node.data.user;
    return r ? parseUser(r) : null;
  }

  function handlePayload(op, payload) {
    state.lastOpAt[op] = Date.now();
    if (!state.running) return;
    if (op === 'Following') {
      const users = [];
      try { collectUsers(payload, users); } catch (e) { return; }
      for (const u of users) {
        const k = u.handle.toLowerCase();
        if (!state.following.has(k) && state.following.size < CONFIG.maxFollowing) state.following.set(k, u);
      }
      ui.counts();
      return;
    }
    const v = state.visit;
    if (!v) return;
    if (op === 'UserByScreenName') {
      const u = findUser(payload);
      if (u && u.handle.toLowerCase() === v.handle.toLowerCase()) v.user = u;
      return;
    }
    if (op === 'UserTweets' || op === 'UserTweetsAndReplies') {
      const n = newestBy(payload, v.handle);
      v.responses++;
      v.tweets += n.tweets;
      if (n.last > v.last) v.last = n.last;
    }
  }

  /** Newest created_at (ms) among posts, replies and reposts by `handle` in a payload. */
  function newestBy(payload, handle) {
    const nodes = [];
    try { collectTweetNodes(payload, nodes); } catch (e) { return { last: 0, tweets: 0 }; }
    let last = 0;
    let tweets = 0;
    for (const raw of nodes) {
      const u = raw.core && raw.core.user_results && raw.core.user_results.result;
      const h = u && ((u.core && u.core.screen_name) || (u.legacy && u.legacy.screen_name));
      if (!h || h.toLowerCase() !== handle.toLowerCase()) continue;
      const t = Date.parse((raw.legacy && raw.legacy.created_at) || '');
      if (Number.isFinite(t)) { tweets++; if (t > last) last = t; }
    }
    return { last, tweets };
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

  async function readFollowing() {
    const path = `/${state.me}/following`;
    if (location.pathname !== path) {
      const t0 = Date.now();
      goTo(path);
      await waitForOp(['Following'], t0, 10000);
    } else {
      // Already here: the first page was loaded before the tap. Leave and come back so X asks again.
      goTo(`/${state.me}`);
      await sleep(1500);
      const t0 = Date.now();
      goTo(path);
      await waitForOp(['Following'], t0, 10000);
    }
    let empty = 0;
    while (!state.stop && empty < 4 && state.following.size < CONFIG.maxFollowing) {
      if (rateLimited()) return false;
      const before = state.following.size;
      const since = Date.now();
      window.scrollTo(0, document.body.scrollHeight);
      await waitForOp(['Following'], since, 8000);
      await sleep(jitter(1500, 3000));
      empty = state.following.size === before ? empty + 1 : 0;
      ui.status(`Reading your Following list... ${state.following.size}`);
    }
    return !rateLimited();
  }

  /** Visit one profile and return {last, tweets, user} or null on timeout. */
  async function visitProfile(handle) {
    const op = CONFIG.includeReplies ? 'UserTweetsAndReplies' : 'UserTweets';
    state.visit = { handle, last: 0, tweets: 0, responses: 0, user: null };
    const t0 = Date.now();
    goTo(CONFIG.includeReplies ? `/${handle}/with_replies` : `/${handle}`);
    const got = await waitForOp([op], t0, 12000);
    await sleep(1200); // let a second page or the header settle
    const v = state.visit;
    state.visit = null;
    return got ? v : null;
  }

  async function unfollowHere(u) {
    // Match the button by user id: while X is still swapping profiles, the previous profile's
    // "-unfollow" button can be on the page, and a suffix match would unfollow that account.
    if (!/^\d+$/.test(u.id || '')) return 'no user id';
    const btn = await waitFor(() => document.querySelector(`[data-testid="placementTracking"] [data-testid="${u.id}-unfollow"]`), 6000);
    if (!btn) return 'unfollow button not found';
    if (CONFIG.protectMutuals && document.querySelector('[data-testid="userFollowIndicator"]')) return 'skipped: follows you';
    btn.click();
    const confirmBtn = await waitFor(() => document.querySelector('[data-testid="confirmationSheetConfirm"]'), 4000);
    if (confirmBtn) confirmBtn.click();
    const done = await waitFor(() => document.querySelector(`[data-testid="placementTracking"] [data-testid="${u.id}-follow"]`), 5000);
    if (rateLimited()) return 'rate limited';
    if (!done) return 'not confirmed';
    console.log(TAG, `Unfollowed @${u.handle}`);
    return 'unfollowed';
  }

  // ---------------------------------------------------------------- run
  function isProtected(u) {
    if (WHITE.has(u.handle.toLowerCase())) return 'whitelist';
    if (CONFIG.protectMutuals && u.followsMe) return 'mutual';
    if (CONFIG.protectVerified && u.verified) return 'verified';
    return '';
  }
  const WHITE = new Set(CONFIG.whitelist.map((h) => String(h).replace(/^@/, '').toLowerCase()));

  function record(u, last, note) {
    const days = last ? Math.floor((Date.now() - last) / DAY) : null;
    const row = {
      handle: u.handle,
      name: u.name,
      lastActive: last ? new Date(last).toISOString() : '',
      daysInactive: days,
      // A row kept by the profile's own data (mutual, verified, whitelist) is never a candidate, cached or not.
      inactive: !/^kept:/.test(note || '') && (note === 'never posted' || (days !== null && days >= CONFIG.minDays)),
      note,
      status: '',
      url: `https://x.com/${u.handle}`,
    };
    state.rows.set(u.handle.toLowerCase(), row);
    return row;
  }

  async function start() {
    if (state.running) return;
    state.me = myHandle();
    if (!HANDLE_RE.test(state.me)) { ui.status('Could not find your handle. Set CONFIG.username and paste again.'); return; }
    state.running = true;
    state.stop = false;
    state.saw429 = false;
    api.running = true;
    installTap();
    console.log(TAG, `${CONFIG.dryRun ? 'DRY RUN' : 'LIVE'}: min ${CONFIG.minDays} days inactive`);

    if (!(await readFollowing())) { finish('Rate limited while reading the Following list. Stopped.'); return; }
    let list = [...state.following.values()];
    if (CONFIG.checkOrder === 'oldestFirst') list = list.reverse();
    ui.status(`Following: ${list.length}. Checking activity...`);

    for (const u of list) {
      if (state.stop) break;
      if (state.actions >= CONFIG.maxActions && !CONFIG.dryRun) break;
      const why = isProtected(u);
      if (why) continue;
      const key = u.handle.toLowerCase();
      const cached = state.cache[key];
      let row;
      if (cached && cached.checkedAt && Date.now() - Date.parse(cached.checkedAt) < CONFIG.cacheDays * DAY) {
        row = record(u, cached.last ? Date.parse(cached.last) : 0, cached.note || 'cached');
      } else {
        if (state.checks >= CONFIG.maxProfileChecks) { console.log(TAG, 'Reached maxProfileChecks.'); break; }
        if (rateLimited()) { finish('Rate limit seen. Stopped; try again later.'); return; }
        state.checks++;
        ui.status(`Checking @${u.handle} (${state.checks}/${Math.min(CONFIG.maxProfileChecks, list.length)})...`);
        const v = await visitProfile(u.handle);
        if (rateLimited()) { finish('Rate limit seen. Stopped; try again later.'); return; }
        let note = '';
        let last = 0;
        if (!v) note = 'no answer';
        else if (v.tweets) last = v.last;
        else if ((v.user && v.user.statuses === 0) || u.statuses === 0) note = 'never posted';
        else note = 'no readable posts';
        // The profile's own answer may know the follow-back state the Following list left unknown.
        // Keep the row in the report, marked kept, so the account does not just vanish from it.
        const keptBy = v && v.user ? isProtected(v.user) : '';
        row = record(u, last, keptBy ? `kept: ${keptBy}` : note);
        if (note !== 'no answer') {
          state.cache[key] = { last: row.lastActive, note, checkedAt: new Date().toISOString() };
          saveCache(state.cache);
        }
        // Live run: we are already on the profile, so act now.
        if (row.inactive && !CONFIG.dryRun && state.actions < CONFIG.maxActions) {
          row.status = await unfollowHere(u);
          if (row.status === 'unfollowed' || row.status === 'not confirmed') state.actions++; // a click happened: counts toward the cap
          if (row.status === 'rate limited') { ui.addRow(row); finish('Rate limit seen. Stopped; try again later.'); return; }
        }
        await sleep(jitter(CONFIG.visitDelayMin, CONFIG.visitDelayMax));
      }
      if (row.inactive) {
        if (CONFIG.dryRun) row.status = 'would unfollow';
        else if (!row.status) {
          // Cached as inactive: open the profile to unfollow.
          if (rateLimited()) { finish('Rate limit seen. Stopped; try again later.'); return; }
          const t0 = Date.now();
          goTo(`/${u.handle}`);
          await waitForOp(['UserByScreenName', 'UserTweets'], t0, 10000);
          row.status = await unfollowHere(u);
          if (row.status === 'unfollowed' || row.status === 'not confirmed') state.actions++; // a click happened: counts toward the cap
          if (row.status === 'rate limited') { ui.addRow(row); finish('Rate limit seen. Stopped; try again later.'); return; }
          await sleep(jitter(CONFIG.visitDelayMin, CONFIG.visitDelayMax));
        }
        ui.addRow(row);
      }
      ui.counts();
    }
    goTo(`/${state.me}/following`);
    const inactive = [...state.rows.values()].filter((r) => r.inactive).length;
    finish(CONFIG.dryRun
      ? `Dry run done. ${inactive} inactive of ${state.rows.size} checked. Set dryRun: false to unfollow (cap ${CONFIG.maxActions}).`
      : `Done. Unfollowed ${state.actions}. ${inactive} inactive of ${state.rows.size} checked.`);
  }

  function finish(msg) {
    state.running = false;
    api.running = false;
    state.visit = null;
    removeTap();
    ui.status(msg);
    ui.counts();
    console.log(TAG, msg);
  }
  function stop() { state.stop = true; ui.status('Stopping after the current profile...'); }

  function data() {
    return { me: state.me, dryRun: CONFIG.dryRun, minDays: CONFIG.minDays, following: state.following.size, checked: [...state.rows.values()], generatedAt: new Date().toISOString() };
  }
  function exportData(fmt = 'json') {
    if (fmt === 'csv') download(toCsv(['handle', 'name', 'lastActive', 'daysInactive', 'inactive', 'note', 'status', 'url'], [...state.rows.values()]), 'csv', 'text/csv');
    else download(JSON.stringify(data(), null, 2), 'json', 'application/json');
  }
  function clearCache() { state.cache = {}; saveCache({}); console.log(TAG, 'Activity cache cleared.'); }

  // ---------------------------------------------------------------- panel (Shadow DOM, textContent only)
  const ui = (() => {
    const host = document.createElement('div');
    host.id = 'xactions-' + ID;
    host.style.cssText = 'position:fixed;top:12px;right:12px;z-index:2147483647;';
    const root = host.attachShadow({ mode: 'open' });
    const css = document.createElement('style');
    css.textContent = `
      .box{width:360px;max-height:70vh;display:flex;flex-direction:column;background:#0f1419;color:#e7e9ea;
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
      .mt{color:#71767b;font-size:12px}`;
    const box = document.createElement('div');
    box.className = 'box';
    const hd = document.createElement('div');
    hd.className = 'hd';
    const title = document.createElement('b');
    title.textContent = '💤 Inactive Unfollow';
    const close = document.createElement('button');
    close.className = 'x';
    close.textContent = '✕';
    hd.append(title, close);
    const mode = document.createElement('div');
    mode.className = 'mode ' + (CONFIG.dryRun ? 'dry' : 'live');
    mode.textContent = CONFIG.dryRun ? 'DRY RUN: nobody will be unfollowed' : `LIVE: will unfollow up to ${CONFIG.maxActions}`;
    const st = document.createElement('div');
    st.className = 'st';
    st.textContent = `Ready. Inactive = ${CONFIG.minDays}+ days. Click Start.`;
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

    return {
      status(s) { st.textContent = s; },
      counts() {
        const inactive = [...state.rows.values()].filter((r) => r.inactive).length;
        ct.textContent = `Following read: ${state.following.size} · Checked: ${state.rows.size} · Inactive: ${inactive} · Unfollowed: ${state.actions}`;
      },
      addRow(r) {
        if (ls.childElementCount >= 400) return;
        const d = document.createElement('div');
        d.className = 'row';
        const a = document.createElement('a');
        a.href = r.url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = '@' + r.handle;
        const meta = document.createElement('div');
        meta.className = 'mt';
        meta.textContent = `${r.lastActive ? 'last active ' + r.lastActive.slice(0, 10) + ` (${r.daysInactive} days)` : r.note} · ${r.status}`;
        d.append(a, meta);
        ls.append(d);
      },
    };
  })();

  const api = { running: false, start, stop, data, export: exportData, clearCache, _newestBy: newestBy, _collectUsers: (p) => { const o = []; collectUsers(p, o); return o; } };
  window.XActions = window.XActions || {};
  window.XActions[ID] = api;
  console.log(TAG, `Loaded (${CONFIG.dryRun ? 'dry run' : 'LIVE'}). Click Start in the panel, or run window.XActions.inactiveUnfollow.start().`);
})();
