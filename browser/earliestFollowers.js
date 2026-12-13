// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🐣 Earliest Followers
 * ============================================================
 *
 * @name        earliestFollowers.js
 * @description Scroll an account's followers list to the end and list the oldest followers
 *              X still shows, with how far down the list it could reach.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com/USERNAME/followers for the account you want to read
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. Check the handle in the panel and press Start. The script opens the
 *    followers list in the page and scrolls it to the end, reading X's own
 *    Followers responses (exact follower counts, account creation dates).
 * 5. X lists followers newest first, so the last rows reached are the oldest
 *    followers. The panel shows them oldest first; export JSON or CSV.
 *
 * LIMITS, PLEASE READ
 * X does not promise to show a whole followers list. For big accounts the
 * list often stops long before the very first followers: the "oldest"
 * rows here are the oldest X was willing to show, not always the first
 * people who followed. The panel compares how many were reached with the
 * account's follower count so you can see how much is missing.
 * Long lists take a while and X rate limits followers lists; the script
 * waits and continues on its own. Progress is saved in this browser: after
 * a reload, paste again and press Resume (scrolling restarts at the top,
 * already collected followers are kept in their original order).
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * handle         Account to read. Empty = the account in the current URL.
 * maxFollowers   Stop after this many followers (0 = go to the end of the list).
 * showOldest     How many of the oldest reached followers to show and mark in exports.
 * scrollDelay    ms to wait after each scroll (plus random jitter).
 * stallScrolls   Scrolls with nothing new before the list counts as finished.
 * navTimeoutMs   How long to wait for X to answer after opening the list.
 * backoffBaseMs  First wait after a rate limit; doubles each time, up to backoffMaxMs.
 * backoffMaxMs   Longest single wait after a rate limit.
 */

(() => {
  'use strict';

  const CONFIG = {
    handle: '',             // empty = take it from the current URL
    maxFollowers: 0,        // 0 = scroll to the end of the list
    showOldest: 100,        // oldest reached followers to show and flag
    scrollDelay: 1500,      // ms after each scroll (plus jitter)
    stallScrolls: 4,        // scrolls with nothing new = end of list
    navTimeoutMs: 15000,    // wait for the first response
    backoffBaseMs: 60000,   // first wait after a rate limit
    backoffMaxMs: 900000,   // longest wait after a rate limit (15 min)
  };

  const ID = 'earliestFollowers';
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
  // JOB
  // ==========================================

  let job = lsGet(LS_JOB, null);   // { handle, maxFollowers, status, reason, profile, reached, startedAt, finishedAt }
  let list = [];                   // collected followers in list order (index 0 = newest follower)

  function saveJob() { if (job) lsSet(LS_JOB, job); }

  async function saveList(cur) {
    if (!job) return;
    const users = cur ? Array.from(cur.users.values()) : list;
    list = users;
    job.reached = users.length;
    if (cur && cur.profile) job.profile = cur.profile;
    saveJob();
    await dbPut({ key: 'followers:' + job.handle.toLowerCase(), handle: job.handle, users, updatedAt: new Date().toISOString() });
  }

  function handleFromUrl() {
    const m = location.pathname.match(/^\/([A-Za-z0-9_]{1,15})(?:\/|$)/);
    if (!m) return '';
    const reserved = ['home', 'explore', 'search', 'notifications', 'messages', 'i', 'settings', 'compose', 'login', 'logout'];
    return reserved.includes(m[1].toLowerCase()) ? '' : m[1];
  }

  async function run() {
    if (rt.running) return;
    rt.running = true;
    rt.stopRequested = false;
    rt.paused = false;
    job.status = 'running';
    saveJob();
    updateButtons();
    setStatus('collecting @' + job.handle);
    try {
      const result = await collectList(job.handle, 'followers', job.maxFollowers, list, saveList);
      const cur = result.cur;
      list = Array.from(cur.users.values());
      if (cur.profile) job.profile = cur.profile;
      await saveList(null);
      if (result.status === 'interrupted') {
        if (job.status === 'running') job.status = 'paused';
        log('⏸️ Paused with ' + fmtInt(list.length) + ' followers. Press Resume to continue.');
      } else if (result.status === 'failed') {
        job.status = 'paused';
        log('⚠️ X did not load the followers list. Reload the page, paste the script again and press Resume.');
      } else {
        job.status = 'done';
        job.reason = result.status;
        job.finishedAt = new Date().toISOString();
        const why = { end: 'X reported the end of the list.', cap: 'Reached the maxFollowers cap.', stalled: 'X sent nothing more after several scrolls.', empty: 'The list is empty, protected or the account does not exist.' }[result.status] || result.status;
        log('🏁 ' + why + ' ' + fmtInt(list.length) + ' followers reached.');
      }
      saveJob();
    } finally {
      rt.running = false;
      rt.current = null;
      setStatus(job ? job.status : 'idle');
      updateButtons();
      renderResults();
    }
  }

  async function start() {
    if (rt.running) { log('Already running.'); return; }
    const handle = (ui.handle && ui.handle.value.trim().replace(/^@/, '')) || CONFIG.handle || handleFromUrl();
    if (!/^[A-Za-z0-9_]{1,15}$/.test(handle)) { log('⚠️ Enter a valid @handle.'); return; }
    if (job && list.length && job.status !== 'done' && !confirm('Start over? The saved progress (' + list.length + ' followers) will be cleared.')) return;
    await clearData(true);
    const max = ui.max ? Math.max(0, Number(ui.max.value) || 0) : CONFIG.maxFollowers;
    job = { handle, maxFollowers: max, status: 'running', reason: '', profile: profiles.get(handle.toLowerCase()) || null, reached: 0, startedAt: new Date().toISOString(), finishedAt: null };
    saveJob();
    log('▶️ Reading @' + handle + '/followers ' + (max ? '(up to ' + fmtInt(max) + ')' : 'to the end') + '.');
    run();
  }

  async function resume() {
    if (rt.running) return;
    if (!job) { log('No saved job. Press Start.'); return; }
    if (job.status === 'done') { log('This job is finished. Export it, or press Start again.'); return; }
    if (!list.length) await loadStored();
    log('▶️ Resuming @' + job.handle + ' with ' + fmtInt(list.length) + ' followers kept. Scrolling restarts at the top.');
    run();
  }

  function pause() {
    rt.paused = true;
    if (job && job.status === 'running') { job.status = 'paused'; saveJob(); }
    updateButtons();
  }

  async function clearData(silent) {
    list = [];
    job = null;
    lsDel(LS_JOB);
    await dbClear();
    if (!silent) log('🗑️ Cleared saved progress.');
    renderResults();
    updateButtons();
  }

  async function loadStored() {
    if (!job) return;
    const rec = await dbGet('followers:' + job.handle.toLowerCase());
    list = rec && Array.isArray(rec.users) ? rec.users : [];
    renderResults();
  }

  // ==========================================
  // RESULTS
  // ==========================================

  /** The oldest reached followers, oldest first, with their position counted from the newest. */
  function oldest(n) {
    const count = Math.max(1, n || CONFIG.showOldest);
    const out = [];
    for (let i = list.length - 1; i >= 0 && out.length < count; i--) {
      out.push(Object.assign({ position: i + 1, fromEnd: list.length - i }, list[i]));
    }
    return out;
  }

  function coverage() {
    const total = job && job.profile ? job.profile.followers : null;
    const reached = list.length;
    const pct = total ? Math.min(100, (reached / total) * 100) : null;
    return { reached, total, percent: pct === null ? null : Math.round(pct * 10) / 10 };
  }

  function coverageNote() {
    const c = coverage();
    if (!job) return '';
    if (c.total === null) return 'Reached ' + fmtInt(c.reached) + ' followers (account follower count not seen yet).';
    let s = 'Reached ' + fmtInt(c.reached) + ' of ' + fmtInt(c.total) + ' followers (' + c.percent + '%).';
    if (job.status === 'done' && job.reason !== 'cap' && c.total - c.reached > Math.max(20, c.total * 0.02)) {
      s += ' X ended the list early, so the very first followers of this account are not reachable here.';
    }
    return s;
  }

  function buildJSON() {
    return JSON.stringify({
      script: ID,
      exportedAt: new Date().toISOString(),
      account: job ? job.handle : '',
      profile: job ? job.profile : null,
      status: job ? job.status : 'none',
      finishReason: job ? job.reason : '',
      coverage: coverage(),
      note: 'X lists followers newest first. "oldest" are the oldest followers X showed; for big accounts X may stop before the very first followers.',
      oldest: oldest(CONFIG.showOldest),
      followers: list.map((u, i) => Object.assign({ position: i + 1 }, u)),
    }, null, 2);
  }

  function buildCSV() {
    const header = ['position', 'positionFromEnd', 'handle', 'name', 'id', 'accountCreatedAt', 'followers', 'following', 'posts', 'verified', 'protected', 'bio', 'source', 'url'];
    const rows = [];
    for (let i = list.length - 1; i >= 0; i--) {
      const u = list[i];
      rows.push([i + 1, list.length - i, u.handle, u.name, u.id, u.createdAt, u.followers, u.following, u.posts, u.verified, u.protected, u.bio, u.source, 'https://x.com/' + u.handle]);
    }
    return csvTable(header, rows);
  }

  function exportAs(format) {
    if (!list.length) { log('Nothing to export yet.'); return; }
    const f = String(format || 'json').toLowerCase();
    const who = job ? job.handle : '';
    if (f === 'csv') download(buildCSV(), 'csv', 'text/csv;charset=utf-8', who);
    else download(buildJSON(), 'json', 'application/json', who);
    log('💾 Exported ' + fmtInt(list.length) + ' followers as ' + f.toUpperCase() + ' (oldest first in CSV).');
  }

  // ==========================================
  // PANEL
  // ==========================================

  function renderResults() {
    if (!ui.out) return;
    ui.count.textContent = fmtInt(rt.current ? rt.current.users.size : list.length);
    ui.cover.textContent = coverageNote();
    ui.out.textContent = '';
    if (!list.length) return;
    const rows = oldest(Math.min(25, CONFIG.showOldest)).map((u) => [
      '#' + fmtInt(u.position), { text: '@' + u.handle, href: 'https://x.com/' + u.handle }, u.name,
      u.createdAt ? u.createdAt.slice(0, 10) : '', fmtInt(u.followers),
    ]);
    ui.out.appendChild(el('h4', { text: 'Oldest reached followers (oldest first)' }));
    ui.out.appendChild(table(['Pos', 'Handle', 'Name', 'Joined X', 'Followers'], rows));
  }

  let lastRender = 0;
  function onProgress() {
    const now = Date.now();
    if (now - lastRender < 500) return;
    lastRender = now;
    if (rt.current) list = Array.from(rt.current.users.values());
    if (rt.current && rt.current.profile && job) job.profile = rt.current.profile;
    renderResults();
  }

  function updateButtons() {
    if (!ui.start) return;
    ui.start.disabled = rt.running;
    ui.pause.disabled = !rt.running;
    ui.resume.disabled = rt.running || !job || job.status === 'done';
    ui.saved.textContent = '';
    if (job && !rt.running) {
      ui.saved.style.display = 'block';
      ui.saved.textContent = (job.status === 'done' ? 'Finished: @' : 'Saved job (' + job.status + '): @') + job.handle + ', ' + fmtInt(list.length || job.reached) + ' followers.' + (job.status === 'done' ? '' : ' Press Resume to continue.');
    } else {
      ui.saved.style.display = 'none';
    }
  }

  function buildPanel() {
    ui.handle = el('input', { type: 'text', placeholder: 'handle' });
    ui.handle.value = CONFIG.handle || (job && job.handle) || handleFromUrl();
    ui.max = el('input', { type: 'number', min: '0', step: '100' });
    ui.max.value = String(CONFIG.maxFollowers);
    ui.start = el('button', { class: 'b go', text: 'Start', onclick: () => start() });
    ui.pause = el('button', { class: 'b warn', text: 'Pause', onclick: () => { pause(); log('⏸️ Pausing...'); } });
    ui.resume = el('button', { class: 'b', text: 'Resume', onclick: () => resume() });
    ui.clear = el('button', { class: 'b red', text: 'Clear', onclick: () => { if (confirm('Delete the saved followers and progress?')) clearData(false); } });
    ui.status = el('b', { text: 'idle' });
    ui.count = el('b', { text: '0' });
    ui.cover = el('div', { class: 'line' });
    ui.saved = el('div', { class: 'saved' });
    ui.out = el('div', { class: 'out' });
    ui.log = el('div', { class: 'log' });
    mountPanel('🐣 Earliest Followers', [
      ui.saved,
      el('div', { class: 'row' }, [
        el('div', null, [el('label', { text: 'Account' }), ui.handle]),
        el('div', null, [el('label', { text: 'Max followers (0 = to the end)' }), ui.max]),
      ]),
      el('div', { class: 'warnbox', text: 'X lists followers newest first and may stop the list before the very first followers, especially for big accounts. The oldest rows below are the oldest X would show, not guaranteed to be the first followers.' }),
      el('div', { class: 'btns' }, [ui.start, ui.pause, ui.resume, ui.clear]),
      el('div', { class: 'line' }, ['Status: ', ui.status]),
      el('div', { class: 'line' }, ['Followers collected: ', ui.count]),
      ui.cover,
      el('div', { class: 'btns' }, [
        el('button', { class: 'b', text: 'JSON', onclick: () => exportAs('json') }),
        el('button', { class: 'b', text: 'CSV', onclick: () => exportAs('csv') }),
      ]),
      ui.out,
      ui.log,
      el('div', { class: 'note', text: 'Read only: this script opens the list and scrolls. It never clicks Follow or any other action.' }),
    ]);
  }

  function destroy() {
    rt.destroyed = true;
    rt.stopRequested = true;
    if (job && job.status === 'running') { job.status = 'paused'; saveJob(); }
    removeTap();
    for (const fn of cleanups.splice(0)) { try { fn(); } catch (e) { /* ignore */ } }
    if (host) host.remove();
    console.log('[XActions ' + ID + '] Closed. Saved progress stays in this browser.');
  }

  installTap();
  buildPanel();
  if (job) {
    if (job.status === 'running') { job.status = 'paused'; saveJob(); }
    loadStored().then(() => {
      log('💾 Found saved progress for @' + job.handle + ' (' + fmtInt(list.length) + ' followers).');
      updateButtons();
    });
  }
  updateButtons();
  renderResults();
  log('Ready. Check the account and press Start.');

  window.XActions = window.XActions || {};
  window.XActions[ID] = {
    start,
    pause,
    resume,
    stop: pause,
    clear: () => clearData(false),
    export: exportAs,
    data: () => list.slice(),
    oldest: (n) => oldest(n),
    coverage,
    destroy,
    config: CONFIG,
  };
})();
