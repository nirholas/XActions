// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 📥 List From Search
 * ============================================================
 *
 * @name        listFromSearch.js
 * @description Add the authors of a search's results to one of your Lists, filtered by followers, verified,
 *              not already in the list and an exclude list, with a dry run by default.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com/i/lists/LIST_ID (open the List you want to fill; you must own it)
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Set CONFIG.query (and the filters) below
 * 4. Paste this entire script and press Enter
 * 5. Press "Preview" in the panel. The script reads the list's members,
 *    runs the search inside X, and shows who it WOULD add. Nothing changes.
 * 6. Press "Apply for real" (it asks you to confirm) to add them. For each
 *    person it opens their profile, uses "Add/remove from Lists" in the ...
 *    menu, ticks your list, and checks X's own reply that the add went through.
 *
 * Safety:
 *   - dryRun is true by default; Preview never clicks anything
 *   - at most maxActions adds per run, with a random 2.5 to 6 s wait between
 *   - stops at once on a rate limit (HTTP 429, "rate limit" toast, Retry button)
 *   - stops if X ever reports a remove instead of an add, and undoes it
 *
 * Console API: window.XActions.listFromSearch
 *   .preview() .apply() .start({ dryRun }) .stop() .plan() .export('csv'|'json')
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * listId          the List to fill ('' = read it from the page address)
 * listName        name of the List as shown in X ('' = read it from X)
 * query           X search whose authors you want to add
 * searchTab       'live' (Latest), 'top' or 'user' (People results)
 * minFollowers    skip authors with fewer followers
 * verifiedOnly    only add verified accounts
 * skipProtected   skip protected accounts
 * excludeListIds  skip anyone who is a member of these Lists
 * excludeHandles  never add these accounts
 * maxScrolls      scrolls through the search
 * scrollDelay     ms to wait after each scroll
 * maxMembersScan  cap on members read from each list
 * dryRun          true = only show what would happen
 * maxActions      most adds per run
 * minDelay        shortest wait between adds (ms)
 * maxDelay        longest wait between adds (ms)
 */
(() => {
  'use strict';

  const CONFIG = {
    listId: '',                           // '' = from the page address
    listName: '',                         // '' = read from X
    query: '#buildinpublic',              // search whose authors to add
    searchTab: 'live',                    // 'live' | 'top' | 'user'
    minFollowers: 100,                    // minimum followers
    verifiedOnly: false,                  // verified accounts only
    skipProtected: true,                  // skip protected accounts
    excludeListIds: [],                   // members of these lists are skipped
    excludeHandles: [],                   // never add these
    maxScrolls: 10,                       // scrolls through the search
    scrollDelay: 2200,                    // ms after each scroll
    maxMembersScan: 5000,                 // cap on members read per list
    dryRun: true,                         // preview only
    maxActions: 25,                       // most adds per run
    minDelay: 2500,                       // ms, shortest gap between adds
    maxDelay: 6000,                       // ms, longest gap between adds
  };

  const ID = 'listFromSearch';
  const LS_LOG = 'xactions.listFromSearch.log';

  window.XActions = window.XActions || {};
  if (window.XActions[ID] && typeof window.XActions[ID].destroy === 'function') {
    try { window.XActions[ID].destroy(); } catch (e) { /* old instance already gone */ }
  }

  // ---------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const today = () => new Date().toISOString().slice(0, 10);
  const jitter = (min, max) => Math.round(min + Math.random() * Math.max(0, max - min));

  async function waitUntil(check, timeoutMs) {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      const v = check();
      if (v) return v;
      await sleep(200);
    }
    return check();
  }

  function csvCell(v) {
    let s = v === null || v === undefined ? '' : String(v);
    if (/^[=+\-@]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }

  function toCsv(header, rows) {
    return [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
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

  function readJson(key, fallback) {
    try { const v = JSON.parse(localStorage.getItem(key) || 'null'); return v === null ? fallback : v; } catch (e) { return fallback; }
  }

  function writeJson(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { console.warn(`⚠️ ${ID}: could not save to localStorage (full?)`); }
  }

  // ---------------------------------------------------------------
  // GraphQL tap
  // ---------------------------------------------------------------
  const GQL = /\/i\/api\/graphql\/[^/?]+\/([A-Za-z0-9_]+)/;
  const tap = { installed: false, fetch: null, open: null, send: null, listeners: new Set() };

  function emitGraphql(payload, url, status) {
    const m = String(url).match(GQL);
    const op = m ? m[1] : '';
    for (const fn of tap.listeners) {
      try { fn(payload, { url: String(url), op, status }); } catch (e) { console.warn(`⚠️ ${ID} listener error`, e); }
    }
  }

  function installTap() {
    if (tap.installed) return;
    tap.installed = true;
    tap.fetch = window.fetch;
    tap.open = XMLHttpRequest.prototype.open;
    tap.send = XMLHttpRequest.prototype.send;
    const origFetch = tap.fetch;
    window.fetch = function xactionsFetch(...args) {
      const promise = origFetch.apply(this, args);
      promise.then((res) => {
        try {
          const a0 = args[0];
          const url = typeof a0 === 'string' ? a0 : (a0 && a0.url) || String(a0 || '');
          if (!GQL.test(url)) return;
          const status = res.status;
          res.clone().json()
            .then((json) => emitGraphql(json, url, status))
            .catch(() => emitGraphql(null, url, status));
        } catch (e) { /* never disturb X's own request */ }
      }).catch(() => { /* network errors are X's to handle */ });
      return promise;
    };
    const origOpen = tap.open;
    const origSend = tap.send;
    XMLHttpRequest.prototype.open = function xactionsOpen(method, url, ...rest) {
      this.__xactionsUrl = url;
      return origOpen.call(this, method, url, ...rest);
    };
    XMLHttpRequest.prototype.send = function xactionsSend(...args) {
      const url = this.__xactionsUrl ? String(this.__xactionsUrl) : '';
      if (url && GQL.test(url)) {
        this.addEventListener('load', () => {
          let json;
          try { json = JSON.parse(this.responseText); } catch (e) { json = null; }
          emitGraphql(json, url, this.status);
        });
      }
      return origSend.apply(this, args);
    };
  }

  function removeTap() {
    if (!tap.installed) return;
    window.fetch = tap.fetch;
    XMLHttpRequest.prototype.open = tap.open;
    XMLHttpRequest.prototype.send = tap.send;
    tap.installed = false;
  }

  function spaNavigate(path) {
    history.pushState({}, '', path);
    window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
  }

  function hasRateLimitError(payload) {
    const errs = payload && Array.isArray(payload.errors) ? payload.errors : [];
    return errs.some((e) => e && (e.code === 88 || /rate limit/i.test(e.message || '')));
  }

  function rateLimitOnPage() {
    const toast = document.querySelector('[data-testid="toast"], [role="alert"]');
    if (toast && /rate limit|try again later|too many requests|limit/i.test(toast.textContent || '')) return true;
    return Array.from(document.querySelectorAll('main button, main [role="button"], [role="dialog"] [role="button"]'))
      .some((b) => /^(retry|try again)$/i.test((b.textContent || '').trim()));
  }

  // ---------------------------------------------------------------
  // Parsers
  // ---------------------------------------------------------------
  function num(...values) {
    for (const v of values) if (typeof v === 'number' && Number.isFinite(v)) return v;
    return null;
  }

  function userFromResult(r) {
    const u = (r && (r.result || r)) || null;
    if (!u || !u.rest_id) return null;
    const legacy = u.legacy || {};
    const core = u.core || {};
    const counts = u.relationship_counts || {};
    return {
      id: u.rest_id,
      handle: core.screen_name || legacy.screen_name || '',
      name: core.name || legacy.name || '',
      verified: !!(u.is_blue_verified || (u.verification && u.verification.verified) || legacy.verified),
      followers: num(legacy.followers_count, counts.followers),
      protected: !!((u.privacy && u.privacy.protected) || legacy.protected),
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

  /** Users from timeline user rows (list members, People search). */
  function collectUserRows(node, out) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const item of node) collectUserRows(item, out); return; }
    if (typeof node.entryId === 'string' && node.entryId.includes('promoted')) return;
    if (node.itemType === 'TimelineUser' && node.user_results) {
      const u = userFromResult(node.user_results);
      if (u) out.push(u);
      return;
    }
    for (const key of Object.keys(node)) collectUserRows(node[key], out);
  }

  /** The list object (name, member count) from a ListByRestId answer. */
  function findListInfo(node, listId, depth = 0) {
    if (!node || typeof node !== 'object' || depth > 8) return null;
    if (!Array.isArray(node) && node.id_str === listId && typeof node.name === 'string') {
      return { name: node.name, memberCount: num(node.member_count) };
    }
    for (const key of Object.keys(node)) {
      const hit = findListInfo(node[key], listId, depth + 1);
      if (hit) return hit;
    }
    return null;
  }

  // ---------------------------------------------------------------
  // Filtering (pure)
  // ---------------------------------------------------------------
  /** @returns {{add: object[], skipped: object[]}} */
  function buildPlan(candidates, ctx) {
    const add = [];
    const skipped = [];
    const exclude = new Set((ctx.excludeHandles || []).map((h) => String(h).replace(/^@/, '').toLowerCase()));
    for (const u of candidates) {
      const h = (u.handle || '').toLowerCase();
      let why = '';
      if (!u.handle) why = 'no handle';
      else if (ctx.selfHandle && h === ctx.selfHandle.toLowerCase()) why = 'your own account';
      else if (ctx.memberIds.has(u.id)) why = 'already in list';
      else if (ctx.excludeIds.has(u.id)) why = 'in an exclude list';
      else if (exclude.has(h)) why = 'in excludeHandles';
      else if (ctx.skipProtected && u.protected) why = 'protected';
      else if (ctx.verifiedOnly && !u.verified) why = 'not verified';
      else if (ctx.minFollowers > 0 && (u.followers === null || u.followers < ctx.minFollowers)) why = `under ${ctx.minFollowers} followers`;
      if (why) skipped.push(Object.assign({}, u, { reason: why }));
      else add.push(Object.assign({}, u, { reason: 'matches filters' }));
    }
    add.sort((a, b) => (b.followers || 0) - (a.followers || 0));
    return { add, skipped };
  }

  // ---------------------------------------------------------------
  // State
  // ---------------------------------------------------------------
  const run = { active: false, stopRequested: false, rateLimited: false };
  const mutation = { op: '', status: 0, error: '', at: 0 };
  let lastPlan = null;
  const results = readJson(LS_LOG, []);

  function onMutation(payload, meta) {
    if (meta.op !== 'ListAddMember' && meta.op !== 'ListRemoveMember') return;
    mutation.op = meta.op;
    mutation.status = meta.status;
    mutation.at = Date.now();
    const errs = payload && Array.isArray(payload.errors) ? payload.errors : [];
    mutation.error = meta.status >= 400 || errs.length ? (errs[0] && errs[0].message) || `HTTP ${meta.status}` : '';
    if (meta.status === 429 || hasRateLimitError(payload)) run.rateLimited = true;
  }

  function resolveListId() {
    if (/^\d+$/.test(String(CONFIG.listId).trim())) return String(CONFIG.listId).trim();
    const m = location.pathname.match(/\/i\/lists\/(\d+)/);
    return m ? m[1] : '';
  }

  /** The list name from the list page header, read once at paste time as a fallback. */
  function listNameFromPage() {
    if (!/\/i\/lists\/\d+/.test(location.pathname)) return '';
    const h2 = document.querySelector('[data-testid="primaryColumn"] h2');
    const fromHeader = h2 ? String(h2.innerText || h2.textContent || '').split('\n')[0].trim() : '';
    if (fromHeader) return fromHeader;
    const fromTitle = document.title.replace(/\s*\/\s*X\s*$/, '').replace(/^\(\d+\)\s*/, '').trim();
    return fromTitle && !/^(x|home|lists?)$/i.test(fromTitle) ? fromTitle : '';
  }
  const pageListName = listNameFromPage();

  function selfHandle() {
    const a = document.querySelector('[data-testid="AppTabBar_Profile_Link"]');
    const m = a && (a.getAttribute('href') || '').match(/^\/([A-Za-z0-9_]{1,15})$/);
    return m ? m[1] : '';
  }

  /** Scroll whatever holds the rows: a modal's scroller or the page. */
  function scrollOnce() {
    const cells = document.querySelectorAll('[data-testid="UserCell"], article[data-testid="tweet"]');
    const last = cells[cells.length - 1];
    if (last) last.scrollIntoView({ block: 'end' });
    window.scrollBy(0, Math.round(window.innerHeight * 0.9));
  }

  /** Read every member of a list from X's ListMembers answers. */
  async function scanMembers(listId, label) {
    const members = new Map();
    let info = null;
    let responses = 0;
    let limited = false;
    const listener = (payload, meta) => {
      if (meta.op === 'ListByRestId' || meta.op === 'ListByRestIdQuery') {
        info = findListInfo(payload, listId) || info;
        return;
      }
      if (meta.op !== 'ListMembers') return;
      responses++;
      if (meta.status === 429 || hasRateLimitError(payload)) { limited = true; return; }
      const rows = [];
      collectUserRows(payload, rows);
      for (const u of rows) members.set(u.id, u);
    };
    tap.listeners.add(listener);
    try {
      spaNavigate(`/i/lists/${listId}/members`);
      await waitUntil(() => responses > 0 || limited || run.stopRequested, 15000);
      let stalls = 0;
      while (!limited && !run.stopRequested && members.size < CONFIG.maxMembersScan) {
        const before = members.size;
        const beforeResponses = responses;
        scrollOnce();
        await waitUntil(() => responses > beforeResponses || limited || run.stopRequested, 5000);
        await sleep(jitter(900, 1600));
        if (members.size === before) { if (++stalls >= 3) break; } else stalls = 0;
        setStatus(`Reading ${label}: ${members.size} members`);
      }
    } finally {
      tap.listeners.delete(listener);
    }
    return { members, info, limited, responses };
  }

  async function scanSearch() {
    const found = new Map();
    let responses = 0;
    let limited = false;
    const listener = (payload, meta) => {
      if (meta.op !== 'SearchTimeline') return;
      responses++;
      if (meta.status === 429 || hasRateLimitError(payload)) { limited = true; return; }
      if (CONFIG.searchTab === 'user') {
        const rows = [];
        collectUserRows(payload, rows);
        for (const u of rows) if (!found.has(u.id)) found.set(u.id, u);
        return;
      }
      const nodes = [];
      collectTweetNodes(payload, nodes);
      for (const n of nodes) {
        if (n.legacy && n.legacy.retweeted_status_result) continue; // the reposter is not the author
        const u = userFromResult(n.core && n.core.user_results);
        if (u && !found.has(u.id)) found.set(u.id, u);
      }
    };
    tap.listeners.add(listener);
    try {
      const tab = CONFIG.searchTab === 'top' ? '' : `&f=${CONFIG.searchTab === 'user' ? 'user' : 'live'}`;
      spaNavigate(`/search?q=${encodeURIComponent(CONFIG.query)}&src=typed_query${tab}`);
      await waitUntil(() => responses > 0 || limited || run.stopRequested, 15000);
      let stalls = 0;
      for (let i = 0; i < CONFIG.maxScrolls && !limited && !run.stopRequested; i++) {
        const before = found.size;
        const beforeResponses = responses;
        window.scrollTo(0, document.documentElement.scrollHeight);
        await waitUntil(() => responses > beforeResponses || limited || run.stopRequested, CONFIG.scrollDelay + 4000);
        await sleep(jitter(CONFIG.scrollDelay * 0.8, CONFIG.scrollDelay * 1.2));
        if (rateLimitOnPage()) limited = true;
        if (found.size === before) { if (++stalls >= 3) break; } else stalls = 0;
        setStatus(`Search: ${found.size} authors`);
      }
    } finally {
      tap.listeners.delete(listener);
    }
    return { authors: Array.from(found.values()), limited };
  }

  // ---------------------------------------------------------------
  // Profile menu: "Add/remove from Lists"
  // ---------------------------------------------------------------
  function profileShows(handle) {
    if (location.pathname.toLowerCase() !== `/${handle.toLowerCase()}`) return null;
    const name = document.querySelector('[data-testid="UserName"]');
    if (!name || !(name.textContent || '').toLowerCase().includes(`@${handle.toLowerCase()}`)) return null;
    return document.querySelector('[data-testid="userActions"]');
  }

  function findListsMenuItem() {
    return Array.from(document.querySelectorAll('[role="menuitem"]'))
      .find((i) => /\blists?\b/i.test(i.textContent || '') && /add|remove/i.test(i.textContent || '')) || null;
  }

  function findListsDialog(listName) {
    const want = listName.trim().toLowerCase();
    return Array.from(document.querySelectorAll('[role="dialog"], [aria-modal="true"]'))
      .find((d) => (d.textContent || '').toLowerCase().includes(want)) || null;
  }

  function findListRow(dialog, listName) {
    const want = listName.trim().toLowerCase();
    // Two of your lists with the same name: the dialog gives no way to tell them apart,
    // so act on neither rather than toggle the wrong one.
    const leaves = Array.from(dialog.querySelectorAll('span, div'))
      .filter((n) => n.childElementCount === 0 && (n.textContent || '').trim().toLowerCase() === want);
    if (leaves.length !== 1) return null;
    const leaf = leaves[0];
    return leaf.closest('[role="checkbox"], [aria-checked], [role="option"], [data-testid="listCell"], [role="button"], [tabindex="0"]') || leaf;
  }

  /** true / false when X exposes the state, null when it does not. */
  function rowChecked(row) {
    const own = row.getAttribute('aria-checked');
    if (own === 'true' || own === 'false') return own === 'true';
    const inner = row.querySelector('[aria-checked]');
    if (inner) return inner.getAttribute('aria-checked') === 'true';
    const svg = row.querySelector('svg[aria-label]');
    if (svg && /checked|selected/i.test(svg.getAttribute('aria-label') || '')) return true;
    return null;
  }

  function closeOverlays() {
    const closeBtn = document.querySelector('[role="dialog"] [data-testid="app-bar-close"]');
    if (closeBtn) { closeBtn.click(); return; }
    const target = document.activeElement || document.body;
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
  }

  /**
   * Tick (want=true) or untick the list for the profile on screen, then wait for
   * X's ListAddMember / ListRemoveMember answer to confirm.
   */
  async function setMembership(listName, want) {
    const menuBtn = profileShows(location.pathname.slice(1));
    if (!menuBtn) return { status: 'error', note: 'profile menu not found' };
    menuBtn.click();
    const item = await waitUntil(findListsMenuItem, 4000);
    if (!item) { closeOverlays(); return { status: 'error', note: 'no "Add/remove from Lists" item in the menu' }; }
    item.click();
    const dialog = await waitUntil(() => findListsDialog(listName), 8000);
    if (!dialog) { closeOverlays(); return { status: 'error', note: `list "${listName}" not shown in your Lists dialog` }; }
    const row = findListRow(dialog, listName);
    if (!row) { closeOverlays(); return { status: 'error', note: 'list row not found' }; }
    const state = rowChecked(row);
    if (state === want) { closeOverlays(); return { status: want ? 'already in list' : 'not in list' }; }
    const since = Date.now();
    row.scrollIntoView({ block: 'center' });
    row.click();
    const seen = () => mutation.at >= since;
    await waitUntil(seen, 4000);
    const saveBtn = Array.from(dialog.querySelectorAll('[role="button"], button'))
      .find((b) => /^(save|done)$/i.test((b.textContent || '').trim()));
    if (saveBtn) saveBtn.click();
    await waitUntil(seen, 6000);
    await sleep(700);
    if (document.contains(dialog)) closeOverlays();
    if (!seen()) return { status: 'unconfirmed', note: 'X sent no add/remove answer' };
    if (run.rateLimited || mutation.status === 429) return { status: 'rate limited' };
    const expected = want ? 'ListAddMember' : 'ListRemoveMember';
    if (mutation.op !== expected) return { status: 'wrong toggle', note: `X reported ${mutation.op}` };
    if (mutation.error) return { status: 'error', note: mutation.error };
    return { status: want ? 'added' : 'removed' };
  }

  async function openProfile(handle) {
    spaNavigate(`/${handle}`);
    const ok = await waitUntil(() => profileShows(handle) || run.stopRequested, 12000);
    await sleep(jitter(600, 1200));
    return !!ok && !run.stopRequested;
  }

  // ---------------------------------------------------------------
  // Run
  // ---------------------------------------------------------------
  async function buildFreshPlan(listId) {
    log('Reading the list members...');
    const target = await scanMembers(listId, 'list');
    if (target.limited) return { error: 'rate limited while reading the list' };
    if (!target.responses) log('No member data came back. If the list is new or empty that is fine; otherwise reload and retry.');
    const listName = (CONFIG.listName || (target.info && target.info.name) || pageListName || '').trim();
    if (!listName) return { error: 'could not read the list name; set CONFIG.listName' };
    log(`List "${listName}": ${target.members.size} members read.`);
    const excludeIds = new Set();
    for (const ex of CONFIG.excludeListIds) {
      if (run.stopRequested) break;
      if (!/^\d+$/.test(String(ex))) continue;
      await sleep(jitter(1500, 3000));
      const r = await scanMembers(String(ex), `exclude list ${ex}`);
      if (r.limited) return { error: 'rate limited while reading an exclude list' };
      for (const id of r.members.keys()) excludeIds.add(id);
      log(`Exclude list ${ex}: ${r.members.size} members.`);
    }
    await sleep(jitter(1500, 3000));
    log(`Searching: ${CONFIG.query}`);
    const search = await scanSearch();
    if (search.limited) log('X rate limited the search; planning with what was read.');
    const plan = buildPlan(search.authors, {
      memberIds: new Set(target.members.keys()),
      excludeIds,
      excludeHandles: CONFIG.excludeHandles,
      selfHandle: selfHandle(),
      skipProtected: CONFIG.skipProtected,
      verifiedOnly: CONFIG.verifiedOnly,
      minFollowers: CONFIG.minFollowers,
    });
    const memberCount = (target.info && target.info.memberCount) || target.members.size;
    return { listId, listName, memberCount, createdAt: Date.now(), add: plan.add, skipped: plan.skipped, searched: search.authors.length };
  }

  async function start(opts = {}) {
    if (run.active) { log('Already running.'); return null; }
    const dryRun = opts.dryRun === undefined ? CONFIG.dryRun : !!opts.dryRun;
    const listId = resolveListId();
    if (!listId) { log('No list id. Open the list (x.com/i/lists/...) or set CONFIG.listId.'); return null; }
    if (!String(CONFIG.query).trim()) { log('Set CONFIG.query.'); return null; }
    run.active = true;
    run.stopRequested = false;
    run.rateLimited = false;
    installTap();
    tap.listeners.add(onMutation);
    const startPath = location.pathname + location.search;
    const done = [];
    try {
      const reuse = opts.usePlan && lastPlan && lastPlan.listId === listId && Date.now() - lastPlan.createdAt < 30 * 60000;
      const plan = reuse ? lastPlan : await buildFreshPlan(listId);
      if (plan.error) { log(`Stopped: ${plan.error}.`); return null; }
      lastPlan = plan;
      renderPlan(plan);
      const room = Math.max(0, 5000 - (plan.memberCount || 0));
      // A reused plan keeps accounts handled by an earlier Apply; clicking them again (state unreadable) would remove them.
      const todo = plan.add.filter((u) => !u.handled).slice(0, Math.min(CONFIG.maxActions, room));
      log(`${plan.add.length} authors match, ${plan.skipped.length} skipped. This run handles ${todo.length} (maxActions ${CONFIG.maxActions}).`);
      if (dryRun) {
        for (const u of todo) log(`[dry run] would add @${u.handle} (${u.followers ?? '?'} followers)`);
        log('Dry run only, nothing changed. Press "Apply for real" to add them.');
        console.log(`📥 List From Search (dry run): would add ${todo.length} to "${plan.listName}".`, todo.map((u) => '@' + u.handle));
        return plan;
      }
      for (let i = 0; i < todo.length; i++) {
        if (run.stopRequested) { log('Stopped by you.'); break; }
        const u = todo[i];
        if (!(await openProfile(u.handle))) {
          done.push({ handle: u.handle, status: 'skipped', note: 'profile did not load' });
          log(`@${u.handle}: profile did not load, skipped.`);
          continue;
        }
        if (rateLimitOnPage()) { run.rateLimited = true; }
        const r = run.rateLimited ? { status: 'rate limited' } : await setMembership(plan.listName, true);
        done.push(Object.assign({ handle: u.handle, at: new Date().toISOString() }, r));
        log(`@${u.handle}: ${r.status}${r.note ? ` (${r.note})` : ''}`);
        if (r.status === 'added') plan.memberCount = (plan.memberCount || 0) + 1;
        if (r.status === 'added' || r.status === 'already in list' || r.status === 'wrong toggle' || r.status === 'unconfirmed') u.handled = true;
        if (r.status === 'rate limited' || run.rateLimited || rateLimitOnPage()) {
          log('X is rate limiting. Stopped. Wait at least 15 minutes before running again.');
          break;
        }
        if (r.status === 'wrong toggle') {
          log(`X removed @${u.handle} instead of adding. Putting them back and stopping.`);
          await sleep(1500);
          const fix = await setMembership(plan.listName, true);
          log(`@${u.handle} restore: ${fix.status}`);
          break;
        }
        if (i < todo.length - 1) await sleep(jitter(CONFIG.minDelay, CONFIG.maxDelay));
      }
      const added = done.filter((d) => d.status === 'added').length;
      log(`Done: ${added} added.`);
      console.log(`📥 List From Search: ${added} added to "${plan.listName}".`);
      return plan;
    } finally {
      for (const d of done) results.push(d);
      writeJson(LS_LOG, results.slice(-2000));
      tap.listeners.delete(onMutation);
      removeTap();
      run.active = false;
      setStatus(run.rateLimited ? 'Stopped (rate limited)' : 'Idle');
      if (startPath !== location.pathname + location.search) spaNavigate(startPath);
      renderResults();
    }
  }

  function stop() {
    run.stopRequested = true;
    log('Stop requested; finishing the current step.');
  }

  function preview() { return start({ dryRun: true }); }

  function apply() {
    const n = lastPlan ? Math.min(lastPlan.add.length, CONFIG.maxActions) : CONFIG.maxActions;
    if (!window.confirm(`Add up to ${n} accounts to your list for real?`)) return null;
    return start({ dryRun: false, usePlan: true });
  }

  function exportData(format) {
    const plan = lastPlan || { add: [], skipped: [] };
    if (format === 'json') {
      download(JSON.stringify({ exportedAt: new Date().toISOString(), config: CONFIG, plan, results }, null, 2), 'json', 'application/json');
      return;
    }
    const rows = [
      ...plan.add.map((u) => ['would add', u.handle, u.name, u.followers ?? '', u.verified ? 'yes' : 'no', u.reason]),
      ...plan.skipped.map((u) => ['skip', u.handle, u.name, u.followers ?? '', u.verified ? 'yes' : 'no', u.reason]),
      ...results.map((r) => ['result', r.handle, '', '', '', `${r.status}${r.note ? `: ${r.note}` : ''} ${r.at || ''}`.trim()]),
    ];
    download(toCsv(['kind', 'handle', 'name', 'followers', 'verified', 'reason_or_status'], rows), 'csv', 'text/csv');
  }

  // ---------------------------------------------------------------
  // Panel (Shadow DOM)
  // ---------------------------------------------------------------
  let host = null;
  const ui = {};

  function el(tag, props, children) {
    const node = document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (k === 'text') node.textContent = v;
        else if (k === 'class') node.className = v;
        else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
        else node.setAttribute(k, v);
      }
    }
    for (const c of children || []) if (c) node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    return node;
  }

  const CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .panel { position: fixed; top: 70px; right: 20px; width: 380px; max-height: 84vh; display: flex; flex-direction: column; background: #15202b; color: #e7e9ea; border: 1px solid #38444d; border-radius: 14px; font: 13px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; box-shadow: 0 8px 28px rgba(0,0,0,.45); }
    .head { display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-bottom: 1px solid #38444d; cursor: move; }
    .head b { flex: 1; }
    .body { padding: 10px 12px; overflow-y: auto; }
    .row { display: flex; gap: 6px; flex-wrap: wrap; margin: 8px 0; }
    button { font: inherit; padding: 5px 10px; border-radius: 999px; border: 1px solid #38444d; background: transparent; color: inherit; cursor: pointer; }
    button.primary { background: #1d9bf0; border-color: #1d9bf0; color: #fff; }
    button.danger { border-color: #f4212e; color: #f4212e; }
    .status { color: #8b98a5; }
    .note { color: #8b98a5; margin: 4px 0; }
    .log { background: #0b0f14; border-radius: 8px; padding: 6px; height: 120px; overflow-y: auto; font: 11px ui-monospace, Menlo, monospace; white-space: pre-wrap; color: #8b98a5; }
    .u { border-top: 1px solid #38444d; padding: 4px 0; display: flex; gap: 6px; }
    .u span { color: #8b98a5; margin-left: auto; }
    .min .body { display: none; }
  `;

  function buildPanel() {
    host = document.createElement('div');
    host.id = 'xactions-list-from-search';
    host.style.cssText = 'position:fixed;z-index:2147483000;top:0;left:0;';
    const root = host.attachShadow({ mode: 'open' });
    root.appendChild(el('style', { text: CSS }));
    ui.status = el('span', { class: 'status', text: 'Idle' });
    ui.log = el('div', { class: 'log' });
    ui.plan = el('div');
    const head = el('div', { class: 'head' }, [
      el('b', { text: '📥 List From Search' }), ui.status,
      el('button', { text: '_', title: 'Minimize', onclick: () => ui.panel.classList.toggle('min') }),
      el('button', { text: 'x', title: 'Close', onclick: destroy }),
    ]);
    ui.panel = el('div', { class: 'panel' }, [head, el('div', { class: 'body' }, [
      el('div', { class: 'note', text: `Search: ${CONFIG.query}` }),
      el('div', { class: 'note', text: `Filters: min ${CONFIG.minFollowers} followers${CONFIG.verifiedOnly ? ', verified only' : ''}${CONFIG.skipProtected ? ', no protected' : ''}. Max ${CONFIG.maxActions} per run.` }),
      el('div', { class: 'row' }, [
        el('button', { class: 'primary', text: 'Preview', onclick: preview }),
        el('button', { class: 'danger', text: 'Apply for real', onclick: apply }),
        el('button', { text: 'Stop', onclick: stop }),
        el('button', { text: 'Export CSV', onclick: () => exportData('csv') }),
        el('button', { text: 'Export JSON', onclick: () => exportData('json') }),
      ]),
      ui.log,
      ui.plan,
    ])]);
    root.appendChild(ui.panel);
    makeDraggable(head, ui.panel);
    document.documentElement.appendChild(host);
  }

  function makeDraggable(handle, box) {
    handle.addEventListener('mousedown', (e) => {
      if (e.target && e.target.tagName === 'BUTTON') return;
      const r = box.getBoundingClientRect();
      const dx = e.clientX - r.left;
      const dy = e.clientY - r.top;
      const move = (ev) => { box.style.left = `${ev.clientX - dx}px`; box.style.top = `${ev.clientY - dy}px`; box.style.right = 'auto'; };
      const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    });
  }

  function setStatus(s) { if (ui.status) ui.status.textContent = s; }

  function log(msg) {
    console.log(`📥 ${msg}`);
    if (ui.log) {
      ui.log.appendChild(document.createTextNode(`${new Date().toLocaleTimeString()} ${msg}\n`));
      ui.log.scrollTop = ui.log.scrollHeight;
    }
  }

  function renderPlan(plan) {
    if (!ui.plan) return;
    ui.plan.textContent = '';
    ui.plan.appendChild(el('div', { class: 'note', text: `List "${plan.listName}": ${plan.add.length} to add, ${plan.skipped.length} skipped (of ${plan.searched} authors).` }));
    for (const u of plan.add.slice(0, 60)) {
      ui.plan.appendChild(el('div', { class: 'u' }, [
        el('b', { text: '@' + u.handle }),
        el('span', { text: `${u.followers ?? '?'} followers${u.verified ? ', verified' : ''}` }),
      ]));
    }
  }

  function renderResults() {
    if (!ui.plan || !results.length) return;
    const recent = results.slice(-10).map((r) => `@${r.handle}: ${r.status}`).join(', ');
    ui.plan.appendChild(el('div', { class: 'note', text: `Recent results: ${recent}` }));
  }

  function destroy() {
    run.stopRequested = true;
    tap.listeners.delete(onMutation);
    if (!run.active) removeTap();
    if (host) host.remove();
    host = null;
    for (const k of Object.keys(ui)) delete ui[k];
  }

  window.XActions[ID] = {
    start, stop, preview, apply, destroy,
    plan: () => lastPlan,
    data: () => ({ plan: lastPlan, results }),
    export: exportData,
    _test: { buildPlan, collectUserRows, findListInfo, rowChecked, csvCell, setMembership, installTap, removeTap, onMutation },
  };

  buildPanel();
  log(`Ready. dryRun is ${CONFIG.dryRun ? 'ON' : 'OFF'}. Press Preview to see who would be added.`);
})();
