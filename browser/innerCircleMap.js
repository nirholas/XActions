// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🕸️ Inner Circle Map
 * ============================================================
 *
 * @name        innerCircleMap.js
 * @description Map who follows whom inside a set of X accounts, plus the outside accounts
 *              most of them follow, and export the graph for Gephi.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com/home
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. Type the handles (one per line or comma separated) and press Start.
 *    The script opens x.com/<handle>/following for each one inside the
 *    page, scrolls it (up to the cap per account) and reads X's own
 *    Following responses.
 * 5. When all lists are in, the panel shows mutual pairs, the most
 *    followed accounts inside the set, and the outsiders most of the set
 *    follows. Export GEXF (open in Gephi), CSV edges or JSON.
 *
 * NOTES
 * - Following lists are newest first. With a cap, older follows are not
 *   seen, so an edge can be missing; the JSON lists how much of each
 *   account's following was reached.
 * - Protected accounts you do not follow show no list; they are kept as
 *   nodes with no outgoing edges.
 * - Progress is saved in this browser. After a reload, paste the script
 *   again and press Resume: finished accounts are skipped.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * handles                  Accounts to map (the panel textarea starts with these).
 * capPerAccount            Most following entries to read per account (0 = whole list).
 * topOutsiders             How many outside accounts to report.
 * minOutsiderShared        An outsider must be followed by at least this many members.
 * includeOutsidersInGraph  Add the top outsiders as nodes in the GEXF/CSV export.
 * pauseBetweenAccountsMs   Wait between accounts (plus random jitter).
 * scrollDelay              ms to wait after each scroll (plus random jitter).
 * stallScrolls             Scrolls with nothing new before a list counts as finished.
 * navTimeoutMs             How long to wait for X to answer after opening a list.
 * backoffBaseMs            First wait after a rate limit; doubles each time, up to backoffMaxMs.
 * backoffMaxMs             Longest single wait after a rate limit.
 */

(() => {
  'use strict';

  const CONFIG = {
    handles: [],                   // e.g. ['nichxbt', 'someone', 'another']
    capPerAccount: 2000,           // following entries per account (0 = all)
    topOutsiders: 50,              // outsiders to report
    minOutsiderShared: 2,          // members that must follow an outsider
    includeOutsidersInGraph: true, // add top outsiders to the graph export
    pauseBetweenAccountsMs: 4000,  // wait between accounts (plus jitter)
    scrollDelay: 1500,             // ms after each scroll (plus jitter)
    stallScrolls: 4,               // scrolls with nothing new = end of list
    navTimeoutMs: 15000,           // wait for the first response
    backoffBaseMs: 60000,          // first wait after a rate limit
    backoffMaxMs: 900000,          // longest wait after a rate limit (15 min)
  };

  const ID = 'innerCircleMap';
  const LS_JOB = 'xactions.' + ID + '.job';
  const LS_UI = 'xactions.' + ID + '.ui';
  const DB_NAME = 'xactions-' + ID;

  const prev = window.XActions && window.XActions[ID];
  if (prev && typeof prev.destroy === 'function') { try { prev.destroy(); } catch (e) { /* ignore */ } }

  // ==========================================
  // SMALL UTILITIES
  // ==========================================

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const jitter = (ms) => ms + Math.floor(Math.random() * Math.max(200, ms * 0.3));
  const today = () => new Date().toISOString().slice(0, 10);
  const fmtInt = (n) => (n === null || n === undefined ? '?' : Number(n).toLocaleString());

  function fmtDuration(ms) {
    if (!Number.isFinite(ms) || ms < 0) return '?';
    const s = Math.round(ms / 1000);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (h > 0) return h + 'h ' + m + 'm';
    if (m > 0) return m + 'm ' + (s % 60) + 's';
    return s + 's';
  }

  function csvCell(v) {
    let s = v === null || v === undefined ? '' : String(v);
    if (/^[=+\-@]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }

  function csvTable(header, rows) {
    return [header.map(csvCell).join(','), ...rows.map((r) => r.map(csvCell).join(','))].join('\r\n');
  }

  function xmlEscape(v) {
    return String(v === null || v === undefined ? '' : v)
      .replace(/[^\t\n\r\u0020-\uFFFF]/g, '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
  }

  function download(content, ext, mime, suffix) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'xactions-' + ID + (suffix ? '-' + suffix : '') + '-' + today() + '.' + ext;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  function lsGet(key, fallback) {
    try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : fallback; } catch (e) { return fallback; }
  }

  function lsSet(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch (e) {
      log('⚠️ Could not save progress to localStorage (' + (e && e.name) + ').');
      return false;
    }
  }

  function lsDel(key) { try { localStorage.removeItem(key); } catch (e) { /* ignore */ } }

  /** "@a, b\nhttps://x.com/c" -> ['a', 'b', 'c'] (lowercase dedupe, original case kept). */
  function parseHandles(text) {
    const out = [];
    const seen = new Set();
    for (const raw of String(text || '').split(/[\s,;]+/)) {
      const m = raw.trim().replace(/^https?:\/\/(?:www\.)?(?:x|twitter)\.com\//i, '').replace(/^@/, '').match(/^[A-Za-z0-9_]{1,15}/);
      if (!m) continue;
      const h = m[0];
      if (seen.has(h.toLowerCase())) continue;
      seen.add(h.toLowerCase());
      out.push(h);
    }
    return out;
  }

  // ==========================================
  // USER PARSING (from X's GraphQL JSON)
  // ==========================================

  function countOrNull(...values) {
    for (const v of values) if (typeof v === 'number' && Number.isFinite(v)) return v;
    return null;
  }

  /** A user result in either shape X sends (fields in legacy, or moved to core/relationship_counts). */
  function userFromResult(userResult) {
    const u = (userResult && (userResult.result || userResult)) || null;
    if (!u || (u.__typename && u.__typename !== 'User')) return null;
    const legacy = u.legacy || {};
    const core = u.core || {};
    const counts = u.relationship_counts || {};
    const handle = core.screen_name || legacy.screen_name || '';
    if (!handle) return null;
    const created = core.created_at || legacy.created_at || '';
    const bio = (u.profile_bio && u.profile_bio.description) || legacy.description || '';
    return {
      key: handle.toLowerCase(),
      id: u.rest_id || '',
      handle,
      name: core.name || legacy.name || '',
      verified: !!(u.is_blue_verified || (u.verification && u.verification.verified) || legacy.verified),
      protected: !!((u.privacy && u.privacy.protected) || legacy.protected),
      followers: countOrNull(legacy.followers_count, counts.followers),
      following: countOrNull(legacy.friends_count, counts.following),
      posts: countOrNull(legacy.statuses_count),
      createdAt: created && !Number.isNaN(Date.parse(created)) ? new Date(created).toISOString() : null,
      bio,
    };
  }

  /** Users and the bottom cursor of a Following/Followers payload. */
  function collectUsers(json) {
    const users = [];
    let bottom = null;
    const walk = (node) => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) { for (const n of node) walk(n); return; }
      if (typeof node.entryId === 'string' && node.entryId.includes('promoted')) return;
      if (node.cursorType === 'Bottom' && typeof node.value === 'string') { bottom = node.value; return; }
      if (node.itemContent && node.itemContent.user_results) {
        const u = userFromResult(node.itemContent.user_results);
        if (u) users.push(u);
        return;
      }
      for (const k of Object.keys(node)) walk(node[k]);
    };
    walk(json);
    return { users, bottom };
  }

  // ==========================================
  // STORAGE (IndexedDB for lists, localStorage for the job)
  // ==========================================

  let dbPromise = null;

  function db() {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => req.result.createObjectStore('lists', { keyPath: 'key' });
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    return dbPromise;
  }

  async function dbPut(record) {
    try {
      const d = await db();
      await new Promise((resolve, reject) => {
        const tx = d.transaction('lists', 'readwrite');
        tx.objectStore('lists').put(record);
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    } catch (e) { log('⚠️ Could not save to IndexedDB: ' + (e && e.message)); }
  }

  async function dbGet(key) {
    try {
      const d = await db();
      return await new Promise((resolve, reject) => {
        const req = d.transaction('lists', 'readonly').objectStore('lists').get(key);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
    } catch (e) { return null; }
  }

  async function dbClear() {
    try {
      const d = await db();
      await new Promise((resolve) => {
        const tx = d.transaction('lists', 'readwrite');
        tx.objectStore('lists').clear();
        tx.oncomplete = resolve;
        tx.onerror = resolve;
      });
    } catch (e) { /* ignore */ }
  }

  // ==========================================
  // RUNTIME STATE
  // ==========================================

  const rt = {
    running: false,
    paused: false,
    stopRequested: false,
    destroyed: false,
    current: null,        // the list being collected right now
    rateLimitedAt: 0,
    backoffLevel: 0,
  };

  /** lowercase handle -> profile seen in a UserByScreenName / UserByRestId response */
  const profiles = new Map();
  /** user ids of lists already finished, so late responses for them are not misfiled */
  const doneUserIds = new Set();

  // ==========================================
  // NETWORK TAP (reads X's own responses, never alters them)
  // ==========================================

  const origFetch = window.fetch;
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;

  function opName(url) {
    const m = String(url || '').match(/\/i\/api\/graphql\/[^/]+\/([A-Za-z0-9_]+)/);
    return m ? m[1] : '';
  }

  function readVariables(url, body) {
    try {
      const v = new URL(url, location.origin).searchParams.get('variables');
      if (v) return JSON.parse(v);
    } catch (e) { /* fall through */ }
    try {
      if (typeof body === 'string' && body.startsWith('{')) return JSON.parse(body).variables || null;
    } catch (e) { /* ignore */ }
    return null;
  }

  function installTap() {
    window.fetch = async function (...args) {
      const res = await origFetch.apply(this, args);
      try {
        const input = args[0];
        const url = typeof input === 'string' ? input : (input && input.url) || '';
        const op = opName(url);
        if (op) {
          const body = args[1] && typeof args[1].body === 'string' ? args[1].body : null;
          const status = res.status;
          res.clone().json().then((json) => onResponse(op, url, body, status, json)).catch(() => {
            if (status === 429) onResponse(op, url, body, status, null);
          });
        }
      } catch (e) { /* never break X's own fetch */ }
      return res;
    };
    XMLHttpRequest.prototype.open = function (method, url, ...rest) {
      this.__xaUrl = String(url || '');
      return origOpen.call(this, method, url, ...rest);
    };
    XMLHttpRequest.prototype.send = function (body) {
      const op = opName(this.__xaUrl);
      if (op) {
        const url = this.__xaUrl;
        this.addEventListener('load', () => {
          let json = null;
          try { json = JSON.parse(this.responseText); } catch (e) { /* not JSON */ }
          onResponse(op, url, typeof body === 'string' ? body : null, this.status, json);
        });
      }
      return origSend.call(this, body);
    };
  }

  function removeTap() {
    window.fetch = origFetch;
    XMLHttpRequest.prototype.open = origOpen;
    XMLHttpRequest.prototype.send = origSend;
  }

  const LIST_OPS = { following: ['Following'], followers: ['Followers', 'BlueVerifiedFollowers'] };

  function onResponse(op, url, body, status, json) {
    if (rt.destroyed) return;
    if (status === 429 || (json && Array.isArray(json.errors) && json.errors.some((e) => /rate limit/i.test(e && e.message)))) {
      rt.rateLimitedAt = Date.now();
      return;
    }
    if (!json) return;
    if (op === 'UserByScreenName' || op === 'UserByRestId') {
      const u = userFromResult(json.data && json.data.user);
      if (u) {
        profiles.set(u.key, u);
        if (rt.current && rt.current.key === u.key) { rt.current.profile = u; rt.current.userId = rt.current.userId || u.id; }
      }
      return;
    }
    const cur = rt.current;
    if (!cur || !LIST_OPS[cur.kind].includes(op)) return;
    const vars = readVariables(url, body) || {};
    const uid = vars.userId ? String(vars.userId) : '';
    if (uid) {
      if (cur.userId && uid !== cur.userId) return;          // another account's list
      if (!cur.userId && doneUserIds.has(uid)) return;        // a late answer for a finished list
      if (!cur.userId) cur.userId = uid;
    }
    const { users, bottom } = collectUsers(json);
    cur.responses++;
    let fresh = 0;
    for (const u of users) {
      if (u.key === cur.key) continue;
      const old = cur.users.get(u.key);
      if (!old) { u.source = 'graphql'; cur.users.set(u.key, u); fresh++; }
      else if (old.source === 'dom') { u.source = 'graphql'; cur.users.set(u.key, Object.assign(old, u)); }
    }
    if (fresh === 0) cur.emptyResponses++;
    // X marks the last page of a follow list with a bottom cursor starting "0|"
    if ((bottom && /^0\|/.test(bottom)) || (users.length === 0 && cur.responses > 1)) cur.ended = true;
    onProgress();
  }

  // ==========================================
  // PAGE HELPERS (navigation, scrolling, read-only checks)
  // ==========================================

  function navigate(path) {
    history.pushState({}, '', path);
    window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
  }

  function primaryColumn() {
    return document.querySelector('[data-testid="primaryColumn"]') || document.body;
  }

  /** X's own "Retry" button or rate-limit toast: read only, never clicked. */
  function pageShowsRateLimit() {
    const toast = document.querySelector('[data-testid="toast"]');
    if (toast && /rate limit|try again later/i.test(toast.textContent || '')) return true;
    return Array.from(primaryColumn().querySelectorAll('button, [role="button"]'))
      .some((b) => !(host && host.contains(b)) && /^(retry|try again)$/i.test((b.textContent || '').trim()));
  }

  /** Empty list, protected account, or an account that does not exist. */
  function pageShowsEmpty() {
    return !!primaryColumn().querySelector('[data-testid="emptyState"]');
  }

  /**
   * Fallback for rows X rendered from its cache without a new request: read
   * handle and name from the user cells of the main column (no ids, no counts).
   */
  function domSweep(cur) {
    let added = 0;
    for (const cell of primaryColumn().querySelectorAll('[data-testid="UserCell"]')) {
      const link = Array.from(cell.querySelectorAll('a[href^="/"]')).find((a) => /^\/[A-Za-z0-9_]{1,15}$/.test(a.getAttribute('href') || ''));
      if (!link) continue;
      const handle = link.getAttribute('href').slice(1);
      const key = handle.toLowerCase();
      if (key === cur.key || cur.users.has(key)) continue;
      const nameEl = cell.querySelector('a[href^="/"] span');
      cur.users.set(key, {
        key, id: '', handle, name: nameEl ? nameEl.textContent.trim() : handle, verified: !!cell.querySelector('[data-testid="icon-verified"]'),
        protected: false, followers: null, following: null, posts: null, createdAt: null, bio: '', source: 'dom',
      });
      added++;
    }
    return added;
  }

  async function waitFor(check, timeoutMs) {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      if (rt.destroyed || rt.stopRequested || rt.paused) return false;
      if (check()) return true;
      await sleep(200);
    }
    return !!check();
  }

  async function rateLimitWait(reason) {
    const wait = Math.min(CONFIG.backoffMaxMs, CONFIG.backoffBaseMs * Math.pow(2, rt.backoffLevel));
    rt.backoffLevel++;
    log('⏳ ' + reason + '. Waiting ' + fmtDuration(wait) + ', then reopening the list.');
    const until = Date.now() + wait;
    while (Date.now() < until) {
      if (rt.destroyed || rt.stopRequested || rt.paused) return;
      setStatus('rate limited, retry in ' + fmtDuration(until - Date.now()));
      await sleep(1000);
    }
    rt.rateLimitedAt = 0;
  }

  const interrupted = () => rt.destroyed || rt.stopRequested || rt.paused;

  /**
   * Open /<handle>/<kind> in-app and scroll it until X sends nothing more,
   * the list ends, or `cap` users are collected (0 = no cap).
   * @returns {Promise<{status: 'end'|'cap'|'stalled'|'empty'|'failed'|'interrupted', cur: object}>}
   */
  async function collectList(handle, kind, cap, priorUsers, onSave) {
    const key = handle.toLowerCase();
    const known = profiles.get(key);
    const cur = {
      key, handle, kind,
      userId: known ? known.id : null,
      profile: known || null,
      users: new Map((priorUsers || []).map((u) => [u.key, u])),
      responses: 0,
      emptyResponses: 0,
      ended: false,
      startedAt: Date.now(),
    };
    rt.current = cur;
    const path = '/' + handle + '/' + kind;
    const done = (status) => { if (cur.userId) doneUserIds.add(cur.userId); rt.current = null; return { status, cur }; };
    const capHit = () => cap > 0 && cur.users.size >= cap;

    let attempt = 0;
    for (;;) {
      if (attempt === 1) { navigate('/' + handle); await sleep(1500); }
      navigate(path);
      window.scrollTo(0, 0);
      await waitFor(() => cur.responses > 0 || rt.rateLimitedAt > 0 || pageShowsEmpty() || domSweep(cur) > 0, CONFIG.navTimeoutMs);
      if (interrupted()) return done('interrupted');
      if (rt.rateLimitedAt > 0 || (cur.responses === 0 && pageShowsRateLimit())) {
        await rateLimitWait('X answered with a rate limit');
        if (interrupted()) return done('interrupted');
        continue;
      }
      if (cur.responses > 0 || cur.users.size > 0) break;
      if (pageShowsEmpty()) return done('empty');
      attempt++;
      if (attempt >= 3) return done('failed');
      log('… No answer from X for ' + path + ' yet, opening it again.');
    }

    let stalls = 0;
    let scrolls = 0;
    for (;;) {
      if (interrupted()) return done('interrupted');
      domSweep(cur);
      if (capHit()) return done('cap');
      if (cur.ended) return done('end');
      if (stalls >= CONFIG.stallScrolls) return done(pageShowsEmpty() && cur.users.size === 0 ? 'empty' : 'stalled');
      const before = cur.users.size;
      const responsesBefore = cur.responses;
      window.scrollTo(0, document.documentElement.scrollHeight);
      scrolls++;
      await waitFor(() => cur.responses > responsesBefore || rt.rateLimitedAt > 0 || cur.ended, jitter(CONFIG.scrollDelay) + 2500);
      if (rt.rateLimitedAt > 0 || pageShowsRateLimit()) {
        await rateLimitWait('Rate limit while scrolling ' + path);
        if (interrupted()) return done('interrupted');
        // Reopening starts at the top; users already collected are kept
        navigate('/' + handle);
        await sleep(1200);
        navigate(path);
        window.scrollTo(0, 0);
        await waitFor(() => cur.responses > responsesBefore, CONFIG.navTimeoutMs);
        stalls = 0;
        continue;
      }
      domSweep(cur);
      if (cur.users.size > before) { stalls = 0; rt.backoffLevel = 0; } else stalls++;
      onProgress();
      if (onSave && scrolls % 10 === 0) await onSave(cur);
      await sleep(jitter(Math.round(CONFIG.scrollDelay / 3)));
    }
  }

  // ==========================================
  // PANEL HELPERS (Shadow DOM)
  // ==========================================

  let host = null;
  let root = null;
  const ui = {};
  const cleanups = [];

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
    for (const c of children || []) node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    return node;
  }

  /** A small table built with textContent only. rows: arrays of strings/numbers or {text, href}. */
  function table(header, rows) {
    const t = el('table');
    t.appendChild(el('tr', null, header.map((h) => el('th', { text: h }))));
    for (const r of rows) {
      t.appendChild(el('tr', null, r.map((c) => {
        if (c && typeof c === 'object' && c.href) return el('td', null, [el('a', { href: c.href, target: '_blank', rel: 'noopener', text: c.text })]);
        return el('td', { text: c === null || c === undefined ? '' : String(c) });
      })));
    }
    return t;
  }

  const CSS = `
    :host { all: initial; }
    .panel { position: fixed; top: 70px; right: 20px; width: 380px; max-height: 88vh; display: flex; flex-direction: column;
      background: #15202b; color: #e7e9ea; border: 1px solid #38444d; border-radius: 14px; z-index: 2147483647;
      font: 13px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; box-shadow: 0 8px 28px rgba(0,0,0,.5); }
    .head { display: flex; align-items: center; justify-content: space-between; padding: 9px 12px; background: #1d9bf0;
      color: #fff; font-weight: 700; border-radius: 13px 13px 0 0; cursor: move; user-select: none; }
    .head button { background: rgba(255,255,255,.18); border: 0; color: #fff; border-radius: 6px; width: 24px; height: 22px; cursor: pointer; margin-left: 4px; }
    .body { padding: 10px 12px; overflow-y: auto; }
    .panel.min .body { display: none; }
    label { display: block; color: #8899a6; font-size: 11px; margin: 6px 0 2px; }
    input, textarea { width: 100%; box-sizing: border-box; background: #192734; color: #e7e9ea; border: 1px solid #38444d; border-radius: 8px; padding: 6px 8px; font-size: 12px; font-family: inherit; }
    textarea { min-height: 54px; resize: vertical; }
    .row { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
    .btns { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; margin: 10px 0 6px; }
    button.b { border: 0; border-radius: 9px; padding: 8px 0; font-weight: 700; cursor: pointer; color: #fff; background: #38444d; font-size: 12px; }
    button.b:disabled { opacity: .4; cursor: default; }
    button.go { background: #00ba7c; color: #04120c; }
    button.warn { background: #ffd400; color: #1a1400; }
    button.red { background: #f4212e; }
    .line { color: #8899a6; font-size: 12px; margin: 3px 0; word-break: break-word; }
    .line b { color: #e7e9ea; font-weight: 600; }
    .warnbox { background: #3a2f00; color: #ffd400; border-radius: 9px; padding: 7px 9px; font-size: 11.5px; margin: 6px 0; }
    .saved { background: #253341; border-radius: 9px; padding: 8px; margin-bottom: 8px; font-size: 12px; }
    .out { margin-top: 8px; }
    .out h4 { margin: 10px 0 4px; font-size: 12px; color: #e7e9ea; }
    table { width: 100%; border-collapse: collapse; font-size: 11.5px; }
    th, td { text-align: left; padding: 3px 4px; border-bottom: 1px solid #2f3b47; vertical-align: top; word-break: break-word; }
    th { color: #8899a6; font-weight: 600; }
    a { color: #1d9bf0; text-decoration: none; }
    .log { background: #0d1319; border-radius: 9px; padding: 6px 8px; font: 11px/1.45 ui-monospace, Menlo, monospace; color: #8899a6;
      max-height: 130px; overflow-y: auto; margin-top: 8px; white-space: pre-wrap; }
    .note { color: #8899a6; font-size: 11px; margin-top: 6px; }
  `;

  function mountPanel(title, bodyChildren) {
    host = document.createElement('div');
    host.id = 'xactions-' + ID;
    root = host.attachShadow({ mode: 'open' });
    root.appendChild(el('style', { text: CSS }));
    const panel = el('div', { class: 'panel' }, [
      el('div', { class: 'head' }, [
        el('span', { text: title }),
        el('span', null, [
          el('button', { title: 'Minimize', text: '_', onclick: () => panel.classList.toggle('min') }),
          el('button', { title: 'Close (saved progress stays)', text: 'x', onclick: () => destroy() }),
        ]),
      ]),
      el('div', { class: 'body' }, bodyChildren),
    ]);
    root.appendChild(panel);
    document.body.appendChild(host);
    makeDraggable(panel, panel.firstChild);
  }

  function makeDraggable(panel, handle) {
    const pos = lsGet(LS_UI, null);
    if (pos && Number.isFinite(pos.left) && Number.isFinite(pos.top)) {
      panel.style.left = Math.max(0, Math.min(window.innerWidth - 100, pos.left)) + 'px';
      panel.style.top = Math.max(0, Math.min(window.innerHeight - 40, pos.top)) + 'px';
      panel.style.right = 'auto';
    }
    let drag = null;
    handle.addEventListener('mousedown', (e) => {
      if (e.target.tagName === 'BUTTON') return;
      const r = panel.getBoundingClientRect();
      drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
      e.preventDefault();
    });
    function onMove(e) {
      if (!drag) return;
      panel.style.left = Math.max(0, e.clientX - drag.dx) + 'px';
      panel.style.top = Math.max(0, e.clientY - drag.dy) + 'px';
      panel.style.right = 'auto';
    }
    function onUp() {
      if (!drag) return;
      drag = null;
      const r = panel.getBoundingClientRect();
      lsSet(LS_UI, { left: Math.round(r.left), top: Math.round(r.top) });
    }
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    cleanups.push(() => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); });
  }

  function setStatus(text) {
    if (ui.status) ui.status.textContent = text;
  }

  function log(msg) {
    const line = new Date().toISOString().slice(11, 19) + ' ' + msg;
    console.log('[XActions ' + ID + '] ' + msg);
    if (ui.log) {
      ui.log.insertBefore(document.createTextNode(line + '\n'), ui.log.firstChild);
      while (ui.log.childNodes.length > 300) ui.log.removeChild(ui.log.lastChild);
    }
  }

  // ==========================================
  // ANALYSIS (pure)
  // ==========================================

  /**
   * @param {string[]} members  handles in the set
   * @param {Object<string, {users: object[], profile: object|null, status: string}>} lists  lowercase handle -> following list
   * @param {{topOutsiders: number, minOutsiderShared: number}} opts
   */
  function analyze(members, lists, opts) {
    const keys = members.map((h) => h.toLowerCase());
    const inSet = new Set(keys);
    const info = {};
    for (const h of members) {
      const k = h.toLowerCase();
      const L = lists[k];
      const p = (L && L.profile) || null;
      info[k] = { key: k, handle: (p && p.handle) || h, name: (p && p.name) || '', followers: p ? p.followers : null, inDegree: 0, outDegree: 0, followedBy: [], follows: [] };
    }
    // members can also be seen as rows in another member's list: take name and counts from there
    for (const k of keys) {
      const L = lists[k];
      if (!L) continue;
      for (const u of L.users) {
        if (inSet.has(u.key) && info[u.key] && !info[u.key].name) {
          info[u.key].name = u.name;
          if (info[u.key].followers === null) info[u.key].followers = u.followers;
          info[u.key].handle = u.handle;
        }
      }
    }
    const edges = [];
    const edgeSet = new Set();
    const outsiders = new Map();
    for (const k of keys) {
      const L = lists[k];
      if (!L) continue;
      for (const u of L.users) {
        if (u.key === k) continue;
        if (inSet.has(u.key)) {
          const id = k + '>' + u.key;
          if (edgeSet.has(id)) continue;
          edgeSet.add(id);
          edges.push({ source: k, target: u.key });
          info[k].outDegree++;
          info[k].follows.push(u.key);
          info[u.key].inDegree++;
          info[u.key].followedBy.push(k);
        } else {
          let o = outsiders.get(u.key);
          if (!o) { o = { key: u.key, handle: u.handle, name: u.name, followers: u.followers, verified: u.verified, followedBy: [] }; outsiders.set(u.key, o); }
          o.followedBy.push(k);
        }
      }
    }
    for (const e of edges) e.mutual = edgeSet.has(e.target + '>' + e.source);
    const mutualPairs = edges.filter((e) => e.mutual && e.source < e.target).map((e) => [info[e.source].handle, info[e.target].handle]);
    const n = keys.length;
    const central = Object.values(info).sort((a, b) => b.inDegree - a.inDegree || b.outDegree - a.outDegree || a.key.localeCompare(b.key));
    const minShared = Math.max(1, Math.min(opts.minOutsiderShared, n));
    const topOut = Array.from(outsiders.values())
      .filter((o) => o.followedBy.length >= minShared)
      .sort((a, b) => b.followedBy.length - a.followedBy.length || (b.followers || 0) - (a.followers || 0))
      .slice(0, opts.topOutsiders)
      .map((o) => Object.assign({}, o, { count: o.followedBy.length, share: n ? Math.round((o.followedBy.length / n) * 1000) / 10 : 0 }));
    const coverage = keys.map((k) => {
      const L = lists[k];
      const total = L && L.profile ? L.profile.following : null;
      return { handle: info[k].handle, status: L ? L.status : 'not collected', collected: L ? L.users.length : 0, followingCount: total };
    });
    return {
      members: n,
      edges,
      edgeCount: edges.length,
      density: n > 1 ? Math.round((edges.length / (n * (n - 1))) * 1000) / 1000 : 0,
      mutualPairs,
      central,
      isolated: central.filter((c) => c.inDegree === 0 && c.outDegree === 0).map((c) => c.handle),
      outsiders: topOut,
      coverage,
    };
  }

  function buildGexf(result, withOutsiders) {
    const nodes = result.central.map((c) => ({ id: c.key, label: '@' + c.handle, name: c.name, followers: c.followers, inSet: true, inDegree: c.inDegree }));
    const edges = result.edges.map((e) => ({ source: e.source, target: e.target, mutual: e.mutual }));
    if (withOutsiders) {
      for (const o of result.outsiders) {
        nodes.push({ id: o.key, label: '@' + o.handle, name: o.name, followers: o.followers, inSet: false, inDegree: o.count });
        for (const src of o.followedBy) edges.push({ source: src, target: o.key, mutual: false });
      }
    }
    const out = [];
    out.push('<?xml version="1.0" encoding="UTF-8"?>');
    out.push('<gexf xmlns="http://gexf.net/1.3" version="1.3">');
    out.push('  <meta lastmodifieddate="' + today() + '"><creator>XActions ' + ID + '</creator><description>Who follows whom inside the set</description></meta>');
    out.push('  <graph mode="static" defaultedgetype="directed">');
    out.push('    <attributes class="node">');
    out.push('      <attribute id="0" title="name" type="string"/>');
    out.push('      <attribute id="1" title="followers" type="integer"/>');
    out.push('      <attribute id="2" title="inSet" type="boolean"/>');
    out.push('      <attribute id="3" title="followedByMembers" type="integer"/>');
    out.push('    </attributes>');
    out.push('    <attributes class="edge"><attribute id="0" title="mutual" type="boolean"/></attributes>');
    out.push('    <nodes>');
    for (const nd of nodes) {
      out.push('      <node id="' + xmlEscape(nd.id) + '" label="' + xmlEscape(nd.label) + '"><attvalues>' +
        '<attvalue for="0" value="' + xmlEscape(nd.name) + '"/>' +
        (typeof nd.followers === 'number' ? '<attvalue for="1" value="' + nd.followers + '"/>' : '') +
        '<attvalue for="2" value="' + nd.inSet + '"/><attvalue for="3" value="' + nd.inDegree + '"/></attvalues></node>');
    }
    out.push('    </nodes>');
    out.push('    <edges>');
    edges.forEach((e, i) => {
      out.push('      <edge id="' + i + '" source="' + xmlEscape(e.source) + '" target="' + xmlEscape(e.target) + '"><attvalues><attvalue for="0" value="' + e.mutual + '"/></attvalues></edge>');
    });
    out.push('    </edges>');
    out.push('  </graph>');
    out.push('</gexf>');
    return out.join('\n');
  }

  function buildEdgesCsv(result, withOutsiders) {
    const rows = result.edges.map((e) => [e.source, e.target, e.mutual, true]);
    if (withOutsiders) for (const o of result.outsiders) for (const src of o.followedBy) rows.push([src, o.key, false, false]);
    return csvTable(['source', 'target', 'mutual', 'targetInSet'], rows);
  }

  // ==========================================
  // JOB
  // ==========================================

  let job = lsGet(LS_JOB, null); // { handles, cap, status, results: { key: {status, collected, complete} } }
  const lists = {};              // key -> { handle, users, profile, status }
  let lastResult = null;

  function saveJob() { if (job) lsSet(LS_JOB, job); }

  async function saveCur(cur) {
    const users = Array.from(cur.users.values());
    lists[cur.key] = { handle: cur.handle, users, profile: cur.profile, status: 'partial' };
    await dbPut({ key: 'following:' + cur.key, handle: cur.handle, users, profile: cur.profile, status: 'partial', updatedAt: new Date().toISOString() });
  }

  async function loadStored() {
    if (!job) return;
    for (const h of job.handles) {
      const rec = await dbGet('following:' + h.toLowerCase());
      if (rec) lists[h.toLowerCase()] = { handle: rec.handle, users: rec.users || [], profile: rec.profile || null, status: rec.status || 'partial' };
    }
  }

  async function run() {
    if (rt.running) return;
    rt.running = true;
    rt.stopRequested = false;
    rt.paused = false;
    job.status = 'running';
    saveJob();
    updateButtons();
    let failures = 0;
    try {
      for (let i = 0; i < job.handles.length; i++) {
        if (interrupted()) break;
        const h = job.handles[i];
        const k = h.toLowerCase();
        if (job.results[k] && job.results[k].complete) continue;
        ui.progress.textContent = (i + 1) + ' of ' + job.handles.length + ': @' + h;
        setStatus('reading @' + h + '/following');
        log('🔎 @' + h + '/following');
        const prior = lists[k] ? lists[k].users : [];
        const res = await collectList(h, 'following', job.cap, prior, saveCur);
        const users = Array.from(res.cur.users.values());
        if (res.status === 'interrupted') { await saveCur(res.cur); break; }
        const complete = res.status !== 'failed';
        lists[k] = { handle: h, users, profile: res.cur.profile, status: res.status };
        await dbPut({ key: 'following:' + k, handle: h, users, profile: res.cur.profile, status: res.status, updatedAt: new Date().toISOString() });
        job.results[k] = { status: res.status, collected: users.length, complete };
        saveJob();
        log((complete ? '✅ @' : '⚠️ @') + h + ': ' + fmtInt(users.length) + ' accounts (' + res.status + ').');
        if (!complete) {
          failures++;
          if (failures >= 2) {
            job.status = 'paused';
            log('⚠️ X stopped loading lists. Reload the page, paste the script again and press Resume.');
            break;
          }
        } else failures = 0;
        if (i < job.handles.length - 1) await sleep(jitter(CONFIG.pauseBetweenAccountsMs));
      }
      const allDone = job.handles.every((h) => job.results[h.toLowerCase()] && job.results[h.toLowerCase()].complete);
      if (allDone) {
        job.status = 'done';
        log('🏁 All ' + job.handles.length + ' lists are in.');
      } else if (job.status === 'running') job.status = 'paused';
      saveJob();
    } finally {
      rt.running = false;
      rt.current = null;
      setStatus(job ? job.status : 'idle');
      ui.progress.textContent = '';
      updateButtons();
      renderResults();
    }
  }

  async function start() {
    if (rt.running) { log('Already running.'); return; }
    const handles = parseHandles(ui.handles.value);
    if (handles.length < 2) { log('⚠️ Enter at least two handles.'); return; }
    if (job && job.status !== 'done' && Object.keys(job.results).length && !confirm('Start over? Saved lists will be cleared.')) return;
    await clearData(true);
    const cap = Math.max(0, Number(ui.cap.value) || 0);
    job = { handles, cap, status: 'running', results: {}, startedAt: new Date().toISOString() };
    saveJob();
    log('▶️ Mapping ' + handles.length + ' accounts, up to ' + (cap ? fmtInt(cap) : 'all') + ' follows each.');
    run();
  }

  async function resume() {
    if (rt.running) return;
    if (!job) { log('No saved job. Press Start.'); return; }
    if (job.status === 'done') { log('This job is finished. Export it, or press Start again.'); return; }
    await loadStored();
    log('▶️ Resuming. Finished accounts are skipped.');
    run();
  }

  function pause() {
    rt.paused = true;
    if (job && job.status === 'running') { job.status = 'paused'; saveJob(); }
    updateButtons();
  }

  async function clearData(silent) {
    for (const k of Object.keys(lists)) delete lists[k];
    job = null;
    lastResult = null;
    lsDel(LS_JOB);
    await dbClear();
    if (!silent) log('🗑️ Cleared saved lists.');
    renderResults();
    updateButtons();
  }

  function result() {
    if (!job) return null;
    lastResult = analyze(job.handles, lists, { topOutsiders: CONFIG.topOutsiders, minOutsiderShared: CONFIG.minOutsiderShared });
    return lastResult;
  }

  function exportAs(format) {
    const r = result();
    if (!r || !Object.keys(lists).length) { log('Nothing to export yet.'); return; }
    const f = String(format || 'json').toLowerCase();
    if (f === 'gexf') download(buildGexf(r, CONFIG.includeOutsidersInGraph), 'gexf', 'application/xml');
    else if (f === 'csv') download(buildEdgesCsv(r, CONFIG.includeOutsidersInGraph), 'csv', 'text/csv;charset=utf-8', 'edges');
    else {
      download(JSON.stringify({
        script: ID,
        exportedAt: new Date().toISOString(),
        handles: job.handles,
        capPerAccount: job.cap,
        status: job.status,
        summary: { members: r.members, edges: r.edgeCount, density: r.density, mutualPairs: r.mutualPairs.length },
        coverage: r.coverage,
        central: r.central,
        mutualPairs: r.mutualPairs,
        isolated: r.isolated,
        edges: r.edges,
        outsiders: r.outsiders,
      }, null, 2), 'json', 'application/json');
    }
    log('💾 Exported ' + f.toUpperCase() + '.');
  }

  // ==========================================
  // PANEL
  // ==========================================

  function renderResults() {
    if (!ui.out) return;
    ui.out.textContent = '';
    if (!job || !Object.keys(lists).length) return;
    const r = result();
    const partial = job.status !== 'done';
    ui.out.appendChild(el('div', { class: 'line' }, [
      (partial ? 'So far: ' : '') + r.members + ' accounts, ' + r.edgeCount + ' follow edges inside the set, ' +
      r.mutualPairs.length + ' mutual pairs, density ' + r.density + '.',
    ]));
    if (r.isolated.length && !partial) ui.out.appendChild(el('div', { class: 'line', text: 'No links inside the set: @' + r.isolated.join(', @') }));
    ui.out.appendChild(el('h4', { text: 'Most central (followed by most members)' }));
    ui.out.appendChild(table(['Account', 'Followed by', 'Follows'], r.central.slice(0, 15).map((c) => [
      { text: '@' + c.handle, href: 'https://x.com/' + c.handle }, c.inDegree, c.outDegree,
    ])));
    if (r.mutualPairs.length) {
      ui.out.appendChild(el('h4', { text: 'Mutual pairs' + (r.mutualPairs.length > 30 ? ' (first 30)' : '') }));
      ui.out.appendChild(table(['Account', 'Account'], r.mutualPairs.slice(0, 30).map((p) => ['@' + p[0], '@' + p[1]])));
    }
    if (r.outsiders.length) {
      ui.out.appendChild(el('h4', { text: 'Outsiders most of the set follows' }));
      ui.out.appendChild(table(['Account', 'Members', 'Share', 'Followers'], r.outsiders.slice(0, 20).map((o) => [
        { text: '@' + o.handle, href: 'https://x.com/' + o.handle }, o.count, o.share + '%', fmtInt(o.followers),
      ])));
    }
  }

  let lastRender = 0;
  function onProgress() {
    const now = Date.now();
    if (now - lastRender < 500 || !rt.current) return;
    lastRender = now;
    ui.count.textContent = fmtInt(rt.current.users.size);
  }

  function updateButtons() {
    if (!ui.start) return;
    ui.start.disabled = rt.running;
    ui.pause.disabled = !rt.running;
    ui.resume.disabled = rt.running || !job || job.status === 'done';
    if (job && !rt.running) {
      const done = job.handles.filter((h) => job.results[h.toLowerCase()] && job.results[h.toLowerCase()].complete).length;
      ui.saved.style.display = 'block';
      ui.saved.textContent = (job.status === 'done' ? 'Finished: ' : 'Saved job (' + job.status + '): ') + done + ' of ' + job.handles.length + ' lists collected.' + (job.status === 'done' ? '' : ' Press Resume to continue.');
    } else {
      ui.saved.style.display = 'none';
    }
  }

  function buildPanel() {
    ui.handles = el('textarea', { placeholder: 'one handle per line, or comma separated' });
    ui.handles.value = (job && job.handles ? job.handles : CONFIG.handles).join('\n');
    ui.cap = el('input', { type: 'number', min: '0', step: '100' });
    ui.cap.value = String(job ? job.cap : CONFIG.capPerAccount);
    ui.start = el('button', { class: 'b go', text: 'Start', onclick: () => start() });
    ui.pause = el('button', { class: 'b warn', text: 'Pause', onclick: () => { pause(); log('⏸️ Pausing...'); } });
    ui.resume = el('button', { class: 'b', text: 'Resume', onclick: () => resume() });
    ui.clear = el('button', { class: 'b red', text: 'Clear', onclick: () => { if (confirm('Delete the saved lists and progress?')) clearData(false); } });
    ui.status = el('b', { text: 'idle' });
    ui.progress = el('b', { text: '' });
    ui.count = el('b', { text: '0' });
    ui.saved = el('div', { class: 'saved' });
    ui.out = el('div', { class: 'out' });
    ui.log = el('div', { class: 'log' });
    mountPanel('🕸️ Inner Circle Map', [
      ui.saved,
      el('label', { text: 'Accounts in the set' }), ui.handles,
      el('label', { text: 'Following entries per account (0 = all)' }), ui.cap,
      el('div', { class: 'btns' }, [ui.start, ui.pause, ui.resume, ui.clear]),
      el('div', { class: 'line' }, ['Status: ', ui.status]),
      el('div', { class: 'line' }, ['Account: ', ui.progress, '  collected: ', ui.count]),
      el('div', { class: 'btns' }, [
        el('button', { class: 'b', text: 'GEXF', onclick: () => exportAs('gexf') }),
        el('button', { class: 'b', text: 'CSV edges', onclick: () => exportAs('csv') }),
        el('button', { class: 'b', text: 'JSON', onclick: () => exportAs('json') }),
        el('button', { class: 'b', text: 'Refresh', onclick: () => renderResults() }),
      ]),
      ui.out,
      ui.log,
      el('div', { class: 'note', text: 'Read only: this script opens Following lists and scrolls. It never clicks Follow or any other action.' }),
    ]);
  }

  function destroy() {
    rt.destroyed = true;
    rt.stopRequested = true;
    if (job && job.status === 'running') { job.status = 'paused'; saveJob(); }
    removeTap();
    for (const fn of cleanups.splice(0)) { try { fn(); } catch (e) { /* ignore */ } }
    if (host) host.remove();
    console.log('[XActions ' + ID + '] Closed. Saved lists stay in this browser.');
  }

  installTap();
  buildPanel();
  if (job) {
    if (job.status === 'running') { job.status = 'paused'; saveJob(); }
    loadStored().then(() => {
      log('💾 Found a saved job (' + job.handles.length + ' accounts).');
      updateButtons();
      renderResults();
    });
  }
  updateButtons();
  log('Ready. Enter the handles and press Start.');

  window.XActions = window.XActions || {};
  window.XActions[ID] = {
    start,
    pause,
    resume,
    stop: pause,
    clear: () => clearData(false),
    export: exportAs,
    data: () => lastResult || result(),
    lists: () => JSON.parse(JSON.stringify(lists)),
    destroy,
    config: CONFIG,
  };
})();
