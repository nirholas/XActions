// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🧹 List Cleaner
 * ============================================================
 *
 * @name        listCleaner.js
 * @description Find members of one of your Lists who have been silent for N days or match your rules,
 *              and remove them from the list, with a dry run by default.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com/i/lists/LIST_ID (open the List you want to clean; you must own it)
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Set silentDays and the rules in CONFIG below
 * 4. Paste this entire script and press Enter
 * 5. Press "Preview". The script reads the members, then works out who is
 *    silent:
 *      a. it reads the list's own timeline back silentDays; anyone who posted
 *         there is active, no visit needed
 *      b. it opens the profile of each remaining member inside X and reads
 *         the date of their newest post from X's own response (at most
 *         maxChecks visits per run; results are cached for cacheHours)
 *    It then shows who it WOULD remove and why. Nothing changes.
 * 6. Press "Apply for real" (it asks you to confirm). For each member it opens
 *    the profile, uses "Add/remove from Lists" in the ... menu, unticks the
 *    list, and checks X's own reply that the removal went through.
 *
 * Members whose newest post cannot be read (protected accounts you do not
 * follow, a profile that did not load) are kept, never guessed.
 *
 * Safety:
 *   - dryRun is true by default; Preview never clicks anything
 *   - at most maxActions removals per run, random 2.5 to 6 s wait between
 *   - stops at once on a rate limit (HTTP 429, "rate limit" toast, Retry button)
 *   - stops if X ever reports an add instead of a removal, and undoes it
 *
 * Console API: window.XActions.listCleaner
 *   .preview() .apply() .start({ dryRun }) .stop() .plan() .export('csv'|'json') .clearCache()
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * listId                 the List to clean ('' = read it from the page address)
 * listName               name of the List as shown in X ('' = read it from X)
 * silentDays             remove members with no post in this many days (0 = rules only)
 * countRepostsAsActivity a repost counts as a post
 * useListTimeline        read the list timeline first to skip active members
 * timelineMaxScrolls     scrolls through the list timeline
 * maxChecks              most profile visits for the silence check per run
 * cacheHours             reuse a member's newest-post date for this long
 * minFollowers           remove members with fewer followers (0 = off)
 * removeProtected        remove protected accounts
 * removeIfNoPosts        remove accounts that have never posted
 * nameWords              remove members whose name contains any of these
 * bioWords               remove members whose bio contains any of these
 * removeHandles          always remove these accounts
 * keepHandles            never remove these accounts
 * maxMembersScan         cap on members read
 * dryRun                 true = only show what would happen
 * maxActions             most removals per run
 * minDelay               shortest wait between removals (ms)
 * maxDelay               longest wait between removals (ms)
 * visitDelayMin          shortest wait between profile visits (ms)
 * visitDelayMax          longest wait between profile visits (ms)
 */
(() => {
  'use strict';

  const CONFIG = {
    listId: '',                           // '' = from the page address
    listName: '',                         // '' = read from X
    silentDays: 90,                       // 0 = rules only
    countRepostsAsActivity: true,         // reposts count as posts
    useListTimeline: true,                // skip members seen in the list timeline
    timelineMaxScrolls: 30,               // scrolls through the list timeline
    maxChecks: 60,                        // profile visits per run
    cacheHours: 72,                       // reuse newest-post dates this long
    minFollowers: 0,                      // 0 = off
    removeProtected: false,               // remove protected accounts
    removeIfNoPosts: true,                // remove accounts with zero posts
    nameWords: [],                        // name contains any
    bioWords: [],                         // bio contains any
    removeHandles: [],                    // always remove
    keepHandles: [],                      // never remove
    maxMembersScan: 5000,                 // cap on members read
    dryRun: true,                         // preview only
    maxActions: 25,                       // most removals per run
    minDelay: 2500,                       // ms, shortest gap between removals
    maxDelay: 6000,                       // ms, longest gap between removals
    visitDelayMin: 2000,                  // ms, shortest gap between profile visits
    visitDelayMax: 4500,                  // ms, longest gap between profile visits
  };

  const ID = 'listCleaner';
  const LS_LOG = 'xactions.listCleaner.log';
  const LS_CACHE = 'xactions.listCleaner.activity';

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
      posts: num(legacy.statuses_count, counts.tweets),
      protected: !!((u.privacy && u.privacy.protected) || legacy.protected),
      bio: (u.profile_bio && u.profile_bio.description) || legacy.description || '',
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
  // Rules and silence (pure)
  // ---------------------------------------------------------------
  /** Reasons a member matches the removal rules, without visiting them. */
  function ruleReasons(m, c) {
    const out = [];
    const h = (m.handle || '').toLowerCase();
    const has = (text, words) => (words || []).find((w) => w && String(text || '').toLowerCase().includes(String(w).toLowerCase()));
    if ((c.removeHandles || []).some((x) => String(x).replace(/^@/, '').toLowerCase() === h)) out.push('in removeHandles');
    if (c.minFollowers > 0 && m.followers !== null && m.followers < c.minFollowers) out.push(`under ${c.minFollowers} followers`);
    if (c.removeProtected && m.protected) out.push('protected');
    if (c.removeIfNoPosts && m.posts === 0) out.push('never posted');
    const nw = has(m.name, c.nameWords);
    if (nw) out.push(`name has "${nw}"`);
    const bw = has(m.bio, c.bioWords);
    if (bw) out.push(`bio has "${bw}"`);
    return out;
  }

  /** Newest post date of one user in a timeline payload (UserTweets, list timeline). */
  function newestByAuthor(payload, countReposts) {
    const nodes = [];
    collectTweetNodes(payload, nodes);
    const newest = new Map();
    for (const n of nodes) {
      const legacy = n.legacy || {};
      if (!legacy.created_at) continue;
      if (!countReposts && legacy.retweeted_status_result) continue;
      const author = userFromResult(n.core && n.core.user_results);
      if (!author) continue;
      const ts = Date.parse(legacy.created_at);
      if (!Number.isFinite(ts)) continue;
      if (!newest.has(author.id) || ts > newest.get(author.id)) newest.set(author.id, ts);
    }
    return newest;
  }

  function silenceVerdict(newestTs, silentDays, now) {
    if (newestTs === null || newestTs === undefined) return { silent: null, note: 'newest post unknown' };
    const days = Math.floor(((now || Date.now()) - newestTs) / 86400000);
    return { silent: days >= silentDays, days, note: `last post ${new Date(newestTs).toISOString().slice(0, 10)} (${days}d ago)` };
  }

  // ---------------------------------------------------------------
  // State
  // ---------------------------------------------------------------
  const run = { active: false, stopRequested: false, rateLimited: false };
  const mutation = { op: '', status: 0, error: '', at: 0 };
  let lastPlan = null;
  const results = readJson(LS_LOG, []);
  const cache = readJson(LS_CACHE, {});

  function saveCache() {
    const entries = Object.entries(cache).sort((a, b) => (b[1].checkedAt || 0) - (a[1].checkedAt || 0)).slice(0, 5000);
    const out = {};
    for (const [k, v] of entries) out[k] = v;
    writeJson(LS_CACHE, out);
  }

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

  /** Scroll whatever holds the rows: a modal's scroller or the page. */
  function scrollOnce() {
    const cells = document.querySelectorAll('[data-testid="UserCell"], article[data-testid="tweet"]');
    const last = cells[cells.length - 1];
    if (last) last.scrollIntoView({ block: 'end' });
    window.scrollBy(0, Math.round(window.innerHeight * 0.9));
  }

  /** Read every member of a list from X's ListMembers answers. */
  async function scanMembers(listId) {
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
        setStatus(`Reading members: ${members.size}`);
      }
    } finally {
      tap.listeners.delete(listener);
    }
    return { members, info, limited, responses };
  }

  /** Authors who posted in the list timeline since the cutoff. */
  async function scanListTimeline(listId, cutoffMs) {
    const active = new Map();
    let responses = 0;
    let limited = false;
    let oldest = Infinity;
    const listener = (payload, meta) => {
      if (meta.op !== 'ListLatestTweetsTimeline') return;
      responses++;
      if (meta.status === 429 || hasRateLimitError(payload)) { limited = true; return; }
      for (const [id, ts] of newestByAuthor(payload, CONFIG.countRepostsAsActivity)) {
        oldest = Math.min(oldest, ts);
        if (ts >= cutoffMs && (!active.has(id) || ts > active.get(id))) active.set(id, ts);
      }
    };
    tap.listeners.add(listener);
    try {
      spaNavigate('/home');
      await sleep(900);
      spaNavigate(`/i/lists/${listId}`);
      await waitUntil(() => responses > 0 || limited || run.stopRequested, 15000);
      let stalls = 0;
      for (let i = 0; i < CONFIG.timelineMaxScrolls && !limited && !run.stopRequested; i++) {
        if (oldest < cutoffMs) break;
        const beforeResponses = responses;
        const before = active.size;
        window.scrollTo(0, document.documentElement.scrollHeight);
        await waitUntil(() => responses > beforeResponses || limited || run.stopRequested, 6000);
        await sleep(jitter(1500, 2500));
        if (rateLimitOnPage()) limited = true;
        if (responses === beforeResponses && active.size === before) { if (++stalls >= 3) break; } else stalls = 0;
        setStatus(`List timeline: ${active.size} active`);
      }
    } finally {
      tap.listeners.delete(listener);
    }
    return { active, limited };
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

  /** Visit a member and read their newest post date from X's UserTweets answer. */
  async function checkNewest(member) {
    let ts = null;
    let got = false;
    let limited = false;
    const listener = (payload, meta) => {
      if (meta.op !== 'UserTweets') return;
      let vars;
      try { vars = decodeURIComponent(meta.url); } catch (e) { vars = meta.url; }
      if (!vars.includes(`"userId":"${member.id}"`)) return;
      if (meta.status === 429 || hasRateLimitError(payload)) { limited = true; return; }
      got = true;
      const map = newestByAuthor(payload, CONFIG.countRepostsAsActivity);
      const mine = map.get(member.id);
      if (mine !== undefined && (ts === null || mine > ts)) ts = mine;
    };
    tap.listeners.add(listener);
    try {
      spaNavigate(`/${member.handle}`);
      await waitUntil(() => got || limited || run.stopRequested, 12000);
      await sleep(800); // a second page of the same answer can follow
    } finally {
      tap.listeners.delete(listener);
    }
    if (limited || rateLimitOnPage()) return { limited: true };
    if (!got) return { newest: null, known: false };
    // An empty answer only proves "never posted" when X's own count says zero
    if (ts === null && member.posts !== 0) return { newest: null, known: false };
    return { newest: ts, known: true };
  }

  // ---------------------------------------------------------------
  // Run
  // ---------------------------------------------------------------
  async function buildFreshPlan(listId) {
    log('Reading the list members...');
    const scan = await scanMembers(listId);
    if (scan.limited) return { error: 'rate limited while reading the list' };
    const listName = (CONFIG.listName || (scan.info && scan.info.name) || pageListName || '').trim();
    if (!listName) return { error: 'could not read the list name; set CONFIG.listName' };
    const members = Array.from(scan.members.values());
    log(`List "${listName}": ${members.length} members read.`);
    const keep = new Set(CONFIG.keepHandles.map((h) => String(h).replace(/^@/, '').toLowerCase()));
    const remove = [];
    const kept = [];
    const unknown = [];
    const needsCheck = [];
    for (const m of members) {
      if (keep.has((m.handle || '').toLowerCase())) { kept.push(Object.assign({}, m, { reason: 'in keepHandles' })); continue; }
      const reasons = ruleReasons(m, CONFIG);
      if (reasons.length) remove.push(Object.assign({}, m, { reason: reasons.join('; ') }));
      else if (CONFIG.silentDays > 0) needsCheck.push(m);
      else kept.push(Object.assign({}, m, { reason: 'no rule matched' }));
    }
    let limited = false;
    if (CONFIG.silentDays > 0 && needsCheck.length) {
      const cutoff = Date.now() - CONFIG.silentDays * 86400000;
      let active = new Map();
      if (CONFIG.useListTimeline) {
        log(`Reading the list timeline back ${CONFIG.silentDays} days...`);
        const tl = await scanListTimeline(listId, cutoff);
        active = tl.active;
        limited = tl.limited;
        log(`${active.size} members posted in the list timeline in that time.`);
      }
      let visits = 0;
      for (const m of needsCheck) {
        if (run.stopRequested) break;
        if (active.has(m.id)) { kept.push(Object.assign({}, m, { reason: silenceVerdict(active.get(m.id), CONFIG.silentDays).note })); continue; }
        const cached = cache[m.id];
        let newest;
        let known = false;
        if (cached && Date.now() - cached.checkedAt < CONFIG.cacheHours * 3600000) {
          newest = cached.newest;
          known = true;
        } else if (!limited && visits < CONFIG.maxChecks) {
          visits++;
          setStatus(`Checking @${m.handle} (${visits}/${Math.min(CONFIG.maxChecks, needsCheck.length)})`);
          const r = await checkNewest(m);
          if (r.limited) { limited = true; log('X is rate limiting profile visits; stopping the silence check.'); } else if (r.known) {
            newest = r.newest;
            known = true;
            cache[m.id] = { handle: m.handle, newest: r.newest, checkedAt: Date.now() };
          }
          await sleep(jitter(CONFIG.visitDelayMin, CONFIG.visitDelayMax));
        }
        if (!known) { unknown.push(Object.assign({}, m, { reason: limited ? 'not checked (rate limited)' : visits >= CONFIG.maxChecks ? 'not checked this run (maxChecks)' : 'newest post unknown' })); continue; }
        const v = newest === null ? { silent: true, note: 'no posts found' } : silenceVerdict(newest, CONFIG.silentDays);
        if (v.silent) remove.push(Object.assign({}, m, { reason: `silent ${CONFIG.silentDays}d+: ${v.note}` }));
        else kept.push(Object.assign({}, m, { reason: v.note }));
      }
      saveCache();
    }
    return { listId, listName, createdAt: Date.now(), remove, kept, unknown, limited };
  }

  async function start(opts = {}) {
    if (run.active) { log('Already running.'); return null; }
    const dryRun = opts.dryRun === undefined ? CONFIG.dryRun : !!opts.dryRun;
    const listId = resolveListId();
    if (!listId) { log('No list id. Open the list (x.com/i/lists/...) or set CONFIG.listId.'); return null; }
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
      // A reused plan keeps members handled by an earlier Apply; clicking them again (state unreadable) would re-add them.
      const todo = plan.remove.filter((m) => !m.handled).slice(0, CONFIG.maxActions);
      log(`${plan.remove.length} to remove, ${plan.kept.length} kept, ${plan.unknown.length} unknown. This run handles ${todo.length} (maxActions ${CONFIG.maxActions}).`);
      if (dryRun) {
        for (const m of todo) log(`[dry run] would remove @${m.handle}: ${m.reason}`);
        log('Dry run only, nothing changed. Press "Apply for real" to remove them.');
        console.log(`🧹 List Cleaner (dry run): would remove ${todo.length} from "${plan.listName}".`, todo.map((m) => `@${m.handle} (${m.reason})`));
        return plan;
      }
      if (plan.limited) { log('The plan was cut short by a rate limit. Wait 15 minutes before applying.'); return plan; }
      for (let i = 0; i < todo.length; i++) {
        if (run.stopRequested) { log('Stopped by you.'); break; }
        const m = todo[i];
        if (!(await openProfile(m.handle))) {
          done.push({ handle: m.handle, status: 'skipped', note: 'profile did not load' });
          log(`@${m.handle}: profile did not load, skipped.`);
          continue;
        }
        if (rateLimitOnPage()) run.rateLimited = true;
        const r = run.rateLimited ? { status: 'rate limited' } : await setMembership(plan.listName, false);
        done.push(Object.assign({ handle: m.handle, reason: m.reason, at: new Date().toISOString() }, r));
        log(`@${m.handle}: ${r.status}${r.note ? ` (${r.note})` : ''}`);
        if (r.status === 'removed' || r.status === 'not in list' || r.status === 'wrong toggle' || r.status === 'unconfirmed') m.handled = true;
        if (r.status === 'rate limited' || run.rateLimited || rateLimitOnPage()) {
          log('X is rate limiting. Stopped. Wait at least 15 minutes before running again.');
          break;
        }
        if (r.status === 'wrong toggle') {
          log(`X added @${m.handle} instead of removing. Undoing and stopping.`);
          await sleep(1500);
          const fix = await setMembership(plan.listName, false);
          log(`@${m.handle} undo: ${fix.status}`);
          break;
        }
        if (i < todo.length - 1) await sleep(jitter(CONFIG.minDelay, CONFIG.maxDelay));
      }
      const removed = done.filter((d) => d.status === 'removed').length;
      log(`Done: ${removed} removed.`);
      console.log(`🧹 List Cleaner: ${removed} removed from "${plan.listName}".`);
      return plan;
    } finally {
      for (const d of done) results.push(d);
      writeJson(LS_LOG, results.slice(-2000));
      tap.listeners.delete(onMutation);
      removeTap();
      run.active = false;
      setStatus(run.rateLimited ? 'Stopped (rate limited)' : 'Idle');
      if (startPath !== location.pathname + location.search) spaNavigate(startPath);
    }
  }

  function stop() {
    run.stopRequested = true;
    log('Stop requested; finishing the current step.');
  }

  function preview() { return start({ dryRun: true }); }

  function apply() {
    const n = lastPlan ? Math.min(lastPlan.remove.length, CONFIG.maxActions) : CONFIG.maxActions;
    if (!window.confirm(`Remove up to ${n} members from your list for real?`)) return null;
    return start({ dryRun: false, usePlan: true });
  }

  function clearCache() {
    for (const k of Object.keys(cache)) delete cache[k];
    saveCache();
    log('Cleared cached newest-post dates.');
  }

  function exportData(format) {
    const plan = lastPlan || { remove: [], kept: [], unknown: [] };
    if (format === 'json') {
      download(JSON.stringify({ exportedAt: new Date().toISOString(), config: CONFIG, plan, results }, null, 2), 'json', 'application/json');
      return;
    }
    const row = (kind) => (m) => [kind, m.handle, m.name, m.followers ?? '', m.posts ?? '', m.reason];
    const rows = [
      ...plan.remove.map(row('would remove')),
      ...plan.unknown.map(row('unknown')),
      ...plan.kept.map(row('keep')),
      ...results.map((r) => ['result', r.handle, '', '', '', `${r.status}${r.note ? `: ${r.note}` : ''} ${r.at || ''}`.trim()]),
    ];
    download(toCsv(['kind', 'handle', 'name', 'followers', 'posts', 'reason_or_status'], rows), 'csv', 'text/csv');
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
    .u { border-top: 1px solid #38444d; padding: 4px 0; }
    .u span { color: #8b98a5; display: block; }
    .min .body { display: none; }
  `;

  function buildPanel() {
    host = document.createElement('div');
    host.id = 'xactions-list-cleaner';
    host.style.cssText = 'position:fixed;z-index:2147483000;top:0;left:0;';
    const root = host.attachShadow({ mode: 'open' });
    root.appendChild(el('style', { text: CSS }));
    ui.status = el('span', { class: 'status', text: 'Idle' });
    ui.log = el('div', { class: 'log' });
    ui.plan = el('div');
    const head = el('div', { class: 'head' }, [
      el('b', { text: '🧹 List Cleaner' }), ui.status,
      el('button', { text: '_', title: 'Minimize', onclick: () => ui.panel.classList.toggle('min') }),
      el('button', { text: 'x', title: 'Close', onclick: destroy }),
    ]);
    const rules = [
      CONFIG.silentDays > 0 ? `silent ${CONFIG.silentDays}+ days` : '',
      CONFIG.minFollowers > 0 ? `under ${CONFIG.minFollowers} followers` : '',
      CONFIG.removeProtected ? 'protected' : '',
      CONFIG.removeIfNoPosts ? 'never posted' : '',
      CONFIG.nameWords.length ? 'name words' : '',
      CONFIG.bioWords.length ? 'bio words' : '',
      CONFIG.removeHandles.length ? `${CONFIG.removeHandles.length} named handles` : '',
    ].filter(Boolean).join(', ') || 'none';
    ui.panel = el('div', { class: 'panel' }, [head, el('div', { class: 'body' }, [
      el('div', { class: 'note', text: `Remove when: ${rules}. Max ${CONFIG.maxActions} per run.` }),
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
    console.log(`🧹 ${msg}`);
    if (ui.log) {
      ui.log.appendChild(document.createTextNode(`${new Date().toLocaleTimeString()} ${msg}\n`));
      ui.log.scrollTop = ui.log.scrollHeight;
    }
  }

  function renderPlan(plan) {
    if (!ui.plan) return;
    ui.plan.textContent = '';
    ui.plan.appendChild(el('div', { class: 'note', text: `List "${plan.listName}": ${plan.remove.length} to remove, ${plan.kept.length} kept, ${plan.unknown.length} unknown.` }));
    for (const m of plan.remove.slice(0, 80)) {
      ui.plan.appendChild(el('div', { class: 'u' }, [el('b', { text: '@' + m.handle }), el('span', { text: m.reason })]));
    }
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
    start, stop, preview, apply, destroy, clearCache,
    plan: () => lastPlan,
    data: () => ({ plan: lastPlan, results }),
    export: exportData,
    _test: { ruleReasons, newestByAuthor, silenceVerdict, collectUserRows, findListInfo, rowChecked, csvCell, setMembership, checkNewest, installTap, removeTap, onMutation },
  };

  buildPanel();
  log(`Ready. dryRun is ${CONFIG.dryRun ? 'ON' : 'OFF'}. Press Preview to see who would be removed.`);
})();
