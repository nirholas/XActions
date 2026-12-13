// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🎲 Tweet Roulette
 * ============================================================
 *
 * @name        tweetRoulette.js
 * @description Open a random old post from any account: the script picks a random month since
 *              the account joined, searches that month, and opens one of its posts in the app.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com/USERNAME (the profile you want a random post from)
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. Check the handle in the panel (it is filled from the page) and press Spin
 * 5. The script reads the join date, picks a random month, runs
 *    "from:handle since:YYYY-MM-01 until:YYYY-MM-01" in Latest, retries
 *    empty months, then opens one post. Every pick goes into the history.
 *
 * It only opens pages inside x.com (search and the post). It never likes,
 * reposts or clicks any button on X. Search covers public posts only.
 *
 * Console: XActions.tweetRoulette.spin('handle') / .history() / .export('json'|'csv')
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * handle           account to spin (empty = the profile you are on)
 * maxTries         months to try before giving up
 * includeReplies   allow replies to be picked
 * waitMs           how long to wait for X's search answer, in ms
 * pauseBetweenMs   pause between two tries (some jitter is added)
 * openPick         open the picked post in the app when found
 * historyLimit     most picks kept in the history
 */
(() => {
  'use strict';

  const CONFIG = {
    handle: '',            // empty = profile in the URL
    maxTries: 8,           // months to try before giving up
    includeReplies: false, // allow replies in the pick
    waitMs: 10000,         // wait for search results, ms
    pauseBetweenMs: 2500,  // pause between tries
    openPick: true,        // open the picked post
    historyLimit: 300,     // picks kept in history
  };

  const ID = 'tweetRoulette';
  const LS = 'xactions.tweetRoulette.';
  window.XActions = window.XActions || {};
  if (window.XActions[ID] && typeof window.XActions[ID].destroy === 'function') {
    try { window.XActions[ID].destroy(); } catch (e) { /* ignore */ }
  }

  // ---------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const jitter = (ms) => ms + Math.floor(Math.random() * ms * 0.5);
  const today = () => new Date().toISOString().slice(0, 10);

  function download(content, ext, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `xactions-${ID}-${today()}.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  function csvCell(v) {
    let s = String(v ?? '');
    if (/^[=+\-@]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }

  function lsGet(key, fallback) {
    try {
      const raw = localStorage.getItem(LS + key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function lsSet(key, value) {
    try {
      localStorage.setItem(LS + key, JSON.stringify(value));
    } catch (e) {
      log('Could not save to localStorage.');
    }
  }

  function navigate(path) {
    history.pushState({}, '', path);
    window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
  }

  const RESERVED = new Set(['home', 'explore', 'search', 'notifications', 'messages', 'i', 'settings', 'compose', 'jobs', 'communities', 'premium', 'tos', 'privacy']);
  function handleFromUrl() {
    const seg = location.pathname.split('/').filter(Boolean)[0] || '';
    return /^[A-Za-z0-9_]{1,15}$/.test(seg) && !RESERVED.has(seg.toLowerCase()) ? seg : '';
  }

  // ---------------------------------------------------------------
  // Month math (UTC)
  // ---------------------------------------------------------------
  function monthKey(y, m) {
    return `${y}-${String(m + 1).padStart(2, '0')}`;
  }

  /** Every month from the join month to the current month, as {y, m} with m 0-11. */
  function monthsSince(joined, now = new Date()) {
    const out = [];
    let y = joined.getUTCFullYear();
    let m = joined.getUTCMonth();
    const endY = now.getUTCFullYear();
    const endM = now.getUTCMonth();
    while (y < endY || (y === endY && m <= endM)) {
      out.push({ y, m });
      m++;
      if (m > 11) { m = 0; y++; }
      if (out.length > 600) break;
    }
    return out;
  }

  function monthQuery(handle, y, m, includeReplies) {
    const since = `${monthKey(y, m)}-01`;
    const ny = m === 11 ? y + 1 : y;
    const nm = m === 11 ? 0 : m + 1;
    const until = `${monthKey(ny, nm)}-01`;
    return `from:${handle} since:${since} until:${until}${includeReplies ? '' : ' -filter:replies'}`;
  }

  const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
  /** "Joined March 2009" (English UI) to a Date, or null. */
  function parseJoinText(text) {
    const m = String(text || '').toLowerCase().match(/([a-z]+)\s+(\d{4})/);
    if (!m) return null;
    const idx = MONTHS.findIndex((name) => name.startsWith(m[1].slice(0, 3)));
    return idx >= 0 ? new Date(Date.UTC(Number(m[2]), idx, 1)) : null;
  }

  // ---------------------------------------------------------------
  // GraphQL tap with waiters
  // ---------------------------------------------------------------
  const GQL = /\/i\/api\/graphql\/[^/?]+\/([A-Za-z0-9_]+)/;
  const tap = { fetch: null, open: null, send: null, ourFetch: null };
  const waiters = [];
  const state = { busy: false, rateLimited: false, cancel: false };

  function installTap(onPayload) {
    if (tap.fetch) return;
    const origFetch = window.fetch;
    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;
    tap.fetch = origFetch;
    tap.open = origOpen;
    tap.send = origSend;
    tap.ourFetch = async function xactionsTapFetch(...args) {
      const res = await origFetch.apply(this, args);
      try {
        const url = String(typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) || '');
        const m = url.match(GQL);
        if (m) res.clone().json().then((json) => onPayload(json, m[1], res.status, url)).catch(() => { /* not JSON */ });
      } catch (e) { /* never break X */ }
      return res;
    };
    window.fetch = tap.ourFetch;
    XMLHttpRequest.prototype.open = function xactionsTapOpen(method, url, ...rest) {
      this.__xactionsUrl = String(url || '');
      return origOpen.call(this, method, url, ...rest);
    };
    XMLHttpRequest.prototype.send = function xactionsTapSend(...args) {
      const m = this.__xactionsUrl && this.__xactionsUrl.match(GQL);
      if (m) {
        this.addEventListener('load', () => {
          try { onPayload(JSON.parse(this.responseText), m[1], this.status, this.__xactionsUrl); } catch (e) { /* not JSON */ }
        });
      }
      return origSend.apply(this, args);
    };
  }

  function removeTap() {
    if (!tap.fetch) return;
    if (window.fetch === tap.ourFetch) window.fetch = tap.fetch;
    XMLHttpRequest.prototype.open = tap.open;
    XMLHttpRequest.prototype.send = tap.send;
    tap.fetch = null;
  }

  function variablesOf(url) {
    try {
      const v = new URL(url, location.origin).searchParams.get('variables');
      return v ? JSON.parse(v) : null;
    } catch (e) {
      return null;
    }
  }

  function onPayload(json, op, status, url) {
    if (status === 429) state.rateLimited = true;
    for (const w of waiters.slice()) {
      if (w.test(op, url, json)) {
        waiters.splice(waiters.indexOf(w), 1);
        w.resolve({ json, status });
      }
    }
  }

  function waitFor(test, timeout) {
    return new Promise((resolve) => {
      const w = { test, resolve };
      waiters.push(w);
      setTimeout(() => {
        const i = waiters.indexOf(w);
        if (i >= 0) { waiters.splice(i, 1); resolve(null); }
      }, timeout);
    });
  }

  function collectTweetNodes(node, out, depth = 0) {
    if (!node || typeof node !== 'object' || depth > 80) return;
    if (Array.isArray(node)) { for (const n of node) collectTweetNodes(n, out, depth + 1); return; }
    if (typeof node.entryId === 'string' && /promoted/i.test(node.entryId)) return;
    if (node.promotedMetadata) return;
    const c = node.__typename === 'TweetWithVisibilityResults' ? node.tweet : node;
    if (c && c.rest_id && c.legacy && typeof c.legacy.full_text === 'string') { out.push(c); return; }
    for (const k of Object.keys(node)) collectTweetNodes(node[k], out, depth + 1);
  }

  function findUser(node, handle, depth = 0) {
    if (!node || typeof node !== 'object' || depth > 30) return null;
    if (Array.isArray(node)) {
      for (const n of node) { const r = findUser(n, handle, depth + 1); if (r) return r; }
      return null;
    }
    const sn = (node.core && node.core.screen_name) || (node.legacy && node.legacy.screen_name);
    if (node.rest_id && sn && sn.toLowerCase() === handle.toLowerCase()) return node;
    for (const k of Object.keys(node)) { const r = findUser(node[k], handle, depth + 1); if (r) return r; }
    return null;
  }

  function parseTweet(raw) {
    const legacy = raw.legacy || {};
    const u = raw.core && raw.core.user_results && raw.core.user_results.result;
    const handle = (u && ((u.core && u.core.screen_name) || (u.legacy && u.legacy.screen_name))) || '';
    const note = raw.note_tweet && raw.note_tweet.note_tweet_results && raw.note_tweet.note_tweet_results.result;
    return {
      id: raw.rest_id,
      handle,
      text: (note && note.text) || legacy.full_text || '',
      createdAt: legacy.created_at ? new Date(legacy.created_at).toISOString() : null,
      isReply: !!legacy.in_reply_to_status_id_str,
      isRepost: !!legacy.retweeted_status_result,
    };
  }

  function domPosts(handle) {
    const out = [];
    for (const a of document.querySelectorAll('article[data-testid="tweet"]')) {
      const timeEl = a.querySelector('time');
      const link = timeEl && timeEl.closest('a[href*="/status/"]');
      const m = link && (link.getAttribute('href') || '').match(/^\/([A-Za-z0-9_]+)\/status\/(\d+)/);
      if (!m || m[1].toLowerCase() !== handle.toLowerCase()) continue;
      const textEl = a.querySelector('[data-testid="tweetText"]');
      out.push({ id: m[2], handle: m[1], text: textEl ? textEl.innerText : '', createdAt: timeEl.getAttribute('datetime'), isReply: false, isRepost: false });
    }
    return out;
  }

  function emptyStateVisible() {
    return !!document.querySelector('[data-testid="emptyState"]');
  }

  function rateLimitVisible() {
    for (const b of document.querySelectorAll('[role="button"], button')) {
      if ((b.textContent || '').trim() === 'Retry') return true;
    }
    const toast = document.querySelector('[data-testid="toast"]');
    return !!(toast && /rate limit|try again later/i.test(toast.textContent || ''));
  }

  // ---------------------------------------------------------------
  // Join date
  // ---------------------------------------------------------------
  async function joinDate(handle) {
    const cache = lsGet('joined', {});
    const key = handle.toLowerCase();
    if (cache[key]) return new Date(cache[key]);

    const onProfile = handleFromUrl().toLowerCase() === key;
    let joined = null;
    if (!onProfile) {
      const wait = waitFor((op, url) => op === 'UserByScreenName' &&
        String(((variablesOf(url) || {}).screen_name) || key).toLowerCase() === key, CONFIG.waitMs);
      setStatus(`Opening @${handle} to read the join date...`);
      navigate(`/${handle}`);
      const res = await wait;
      const user = res && findUser(res.json, handle);
      const created = user && ((user.core && user.core.created_at) || (user.legacy && user.legacy.created_at));
      if (created && !Number.isNaN(Date.parse(created))) joined = new Date(created);
    }
    // The profile header shows "Joined Month YYYY"; works when X served the user from its cache
    for (let i = 0; !joined && i < 10; i++) {
      const el = document.querySelector('[data-testid="UserJoinDate"]');
      if (el) joined = parseJoinText(el.textContent);
      if (!joined) await sleep(500);
    }
    if (!joined) return null;
    cache[key] = joined.toISOString();
    lsSet('joined', cache);
    return joined;
  }

  // ---------------------------------------------------------------
  // Spin
  // ---------------------------------------------------------------
  async function searchMonth(handle, y, m) {
    const q = monthQuery(handle, y, m, CONFIG.includeReplies);
    const wait = waitFor((op, url) => {
      if (op !== 'SearchTimeline') return false;
      const v = variablesOf(url);
      return !v || !v.rawQuery || v.rawQuery === q;
    }, CONFIG.waitMs);
    navigate(`/search?q=${encodeURIComponent(q)}&src=typed_query&f=live`);
    const res = await wait;
    let list = [];
    if (res && res.status !== 429) {
      const nodes = [];
      collectTweetNodes(res.json, nodes);
      list = nodes.map(parseTweet);
    } else {
      // X may answer from its cache without a request: read the page instead
      for (let i = 0; i < 8 && !list.length && !emptyStateVisible(); i++) {
        await sleep(600);
        list = domPosts(handle);
      }
    }
    // Keep only posts inside the month (guards against a page left over from the last try)
    const DAY = 86400000; // one day of slack for time zones
    const from = Date.UTC(y, m, 1) - DAY;
    const to = Date.UTC(m === 11 ? y + 1 : y, m === 11 ? 0 : m + 1, 1) + DAY;
    return list.filter((t) => t.handle.toLowerCase() === handle.toLowerCase() && !t.isRepost &&
      (CONFIG.includeReplies || !t.isReply) &&
      (!t.createdAt || (Date.parse(t.createdAt) >= from && Date.parse(t.createdAt) < to)));
  }

  async function spin(handleArg) {
    if (state.busy) return null;
    const handle = String(handleArg || (ui.handle && ui.handle.value) || CONFIG.handle || handleFromUrl()).replace(/^@/, '').trim();
    if (!/^[A-Za-z0-9_]{1,15}$/.test(handle)) {
      setStatus('Enter a valid handle first.');
      return null;
    }
    state.busy = true;
    state.cancel = false;
    state.rateLimited = false;
    try {
      const joined = await joinDate(handle);
      if (!joined) {
        setStatus(`Could not read when @${handle} joined. Open the profile and try again.`);
        return null;
      }
      const months = monthsSince(joined);
      const tried = new Set();
      for (let attempt = 1; attempt <= CONFIG.maxTries && tried.size < months.length; attempt++) {
        if (state.cancel) { setStatus('Cancelled.'); return null; }
        let pick;
        do { pick = months[Math.floor(Math.random() * months.length)]; } while (tried.has(monthKey(pick.y, pick.m)));
        tried.add(monthKey(pick.y, pick.m));
        setStatus(`Try ${attempt}/${CONFIG.maxTries}: searching ${monthKey(pick.y, pick.m)}...`);
        const list = await searchMonth(handle, pick.y, pick.m);
        if (state.rateLimited || rateLimitVisible()) {
          setStatus('X shows a rate limit. Stopped; wait a few minutes.');
          return null;
        }
        if (list.length) {
          const t = list[Math.floor(Math.random() * list.length)];
          const entry = {
            id: t.id,
            handle,
            url: `https://x.com/${handle}/status/${t.id}`,
            month: monthKey(pick.y, pick.m),
            createdAt: t.createdAt,
            text: String(t.text || '').slice(0, 280),
            candidates: list.length,
            pickedAt: new Date().toISOString(),
          };
          picks.unshift(entry);
          if (picks.length > CONFIG.historyLimit) picks.length = CONFIG.historyLimit;
          lsSet('history', picks);
          renderHistory();
          setStatus(`Picked a post from ${entry.month} (${list.length} found that month).`);
          log(`Picked ${entry.url}`);
          if (CONFIG.openPick) {
            await sleep(400);
            navigate(`/${handle}/status/${t.id}`);
          }
          return entry;
        }
        await sleep(jitter(CONFIG.pauseBetweenMs));
      }
      setStatus(`No posts found in ${tried.size} random months. Spin again or raise maxTries.`);
      return null;
    } finally {
      state.busy = false;
    }
  }

  // ---------------------------------------------------------------
  // History, exports
  // ---------------------------------------------------------------
  let picks = lsGet('history', []);
  if (!Array.isArray(picks)) picks = [];

  function exportData(format = 'json') {
    if (format === 'csv') {
      const rows = [['picked_at', 'handle', 'month', 'post_created_at', 'url', 'text']];
      for (const p of picks) rows.push([p.pickedAt, p.handle, p.month, p.createdAt || '', p.url, p.text]);
      download(rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n', 'csv', 'text/csv;charset=utf-8');
    } else {
      download(JSON.stringify({ exportedAt: new Date().toISOString(), picks }, null, 2), 'json', 'application/json');
    }
  }

  // ---------------------------------------------------------------
  // UI
  // ---------------------------------------------------------------
  const CSS = `
    :host{all:initial}
    .box{width:320px;max-height:80vh;display:flex;flex-direction:column;background:#15202b;color:#e7e9ea;font:13px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;border:1px solid #38444d;border-radius:12px;box-shadow:0 8px 28px rgba(0,0,0,.45);overflow:hidden}
    .head{display:flex;align-items:center;gap:6px;padding:8px 10px;background:#1e2732;cursor:move;user-select:none}
    .title{flex:1;font-weight:700}
    .body{padding:10px;display:flex;flex-direction:column;gap:8px;overflow:auto}
    .collapsed .body{display:none}
    button{font:inherit;background:#1d9bf0;color:#fff;border:0;border-radius:999px;padding:5px 12px;cursor:pointer}
    button.ghost{background:transparent;border:1px solid #536471;color:#e7e9ea}
    button.icon{background:transparent;color:#8b98a5;padding:0 6px}
    button.small{padding:2px 8px;font-size:12px}
    input{font:inherit;background:#0f1419;color:#e7e9ea;border:1px solid #38444d;border-radius:6px;padding:4px 6px}
    .row{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
    .muted{color:#8b98a5;font-size:12px}
    .pick{border-top:1px solid #38444d;padding-top:6px;display:flex;flex-direction:column;gap:2px}
    .pick a{color:#1d9bf0;cursor:pointer;text-decoration:none}
    .snippet{white-space:pre-wrap;word-break:break-word}
  `;
  const ui = {};

  function el(tag, attrs, ...kids) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === 'text') node.textContent = v;
      else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v);
    }
    for (const kid of kids) if (kid != null) node.append(kid);
    return node;
  }

  function makeDraggable(host, handle) {
    handle.addEventListener('mousedown', (e) => {
      if (e.target.closest('button')) return;
      const rect = host.getBoundingClientRect();
      const dx = e.clientX - rect.left;
      const dy = e.clientY - rect.top;
      const move = (ev) => {
        host.style.left = Math.max(0, ev.clientX - dx) + 'px';
        host.style.top = Math.max(0, ev.clientY - dy) + 'px';
        host.style.right = 'auto';
      };
      const up = () => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); };
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up);
    });
  }

  function renderHistory() {
    if (!ui.history) return;
    ui.history.textContent = '';
    for (const p of picks.slice(0, 40)) {
      const link = el('a', { href: p.url, text: `@${p.handle} · ${p.createdAt ? p.createdAt.slice(0, 10) : p.month}` });
      link.addEventListener('click', (e) => {
        if (e.ctrlKey || e.metaKey || e.shiftKey) return;
        e.preventDefault();
        navigate(`/${p.handle}/status/${p.id}`);
      });
      ui.history.append(el('div', { class: 'pick' }, link, el('div', { class: 'snippet muted', text: p.text.slice(0, 140) })));
    }
    if (!picks.length) ui.history.append(el('div', { class: 'muted', text: 'No picks yet.' }));
  }

  function buildUi() {
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;top:70px;right:16px;z-index:2147483646';
    const root = host.attachShadow({ mode: 'open' });
    root.append(el('style', { text: CSS }));
    const box = el('div', { class: 'box' });
    const head = el('div', { class: 'head' },
      el('span', { class: 'title', text: '🎲 Tweet Roulette' }),
      el('button', { class: 'icon', title: 'Collapse', text: '_', onclick: () => box.classList.toggle('collapsed') }),
      el('button', { class: 'icon', title: 'Close', text: 'x', onclick: () => destroy() }));
    ui.handle = el('input', { type: 'text', size: '16', placeholder: 'handle', value: CONFIG.handle || handleFromUrl() });
    ui.status = el('div', { class: 'muted', text: 'Ready.' });
    ui.history = el('div', {});
    const body = el('div', { class: 'body' },
      el('div', { class: 'row' }, el('span', { text: '@' }), ui.handle,
        el('button', { text: 'Spin', onclick: () => spin() }),
        el('button', { class: 'ghost small', text: 'Cancel', onclick: () => { state.cancel = true; } })),
      ui.status,
      el('div', { class: 'row' },
        el('span', { class: 'muted', text: 'History' }),
        el('button', { class: 'ghost small', text: 'JSON', onclick: () => exportData('json') }),
        el('button', { class: 'ghost small', text: 'CSV', onclick: () => exportData('csv') }),
        el('button', { class: 'ghost small', text: 'Clear', onclick: () => { picks = []; lsSet('history', picks); renderHistory(); } })),
      ui.history);
    box.append(head, body);
    root.append(box);
    makeDraggable(host, head);
    document.body.append(host);
    ui.host = host;
    renderHistory();
  }

  function setStatus(text) {
    if (ui.status) ui.status.textContent = text;
  }
  function log(msg) {
    console.log(`🎲 [${ID}] ${msg}`);
  }

  function destroy() {
    state.cancel = true;
    removeTap();
    if (ui.host) ui.host.remove();
  }

  installTap(onPayload);
  buildUi();

  window.XActions[ID] = {
    spin,
    start: spin,
    stop: () => { state.cancel = true; },
    destroy,
    history: () => picks.slice(),
    data: () => picks.slice(),
    export: exportData,
    config: CONFIG,
  };
  log('Ready. Press Spin, or run XActions.tweetRoulette.spin("handle").');
})();
