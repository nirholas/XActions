// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🥗 Feed Diet
 * ============================================================
 *
 * @name        feedDiet.js
 * @description See which accounts take up your X timelines: posts shown and seconds on screen per account,
 *              as a live leaderboard with each account's share, exportable as CSV or JSON.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com (any timeline: home, lists, search, profiles)
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. Scroll as usual. A post counts as on screen while at least half of it is
 *    visible (or it fills half the window) and the tab is in front.
 * 5. The leaderboard (bottom right) sorts by time or by posts. "CSV"/"JSON" download it.
 *
 * Console:
 *   XActions.feedDiet.leaderboard()     rows sorted by screen time
 *   XActions.feedDiet.export('csv')     or export('json')
 *   XActions.feedDiet.off() / on()      pause or resume counting
 *   XActions.feedDiet.clear()           start over
 *   XActions.feedDiet.destroy()
 *
 * Totals add up across page loads in this browser until you clear them. Only
 * the tab you pasted it into is measured. Read-only: nothing is clicked.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * credit       "author" counts a repost for the original author, "reposter" for whoever reposted it
 * minVisible   share of a post that must be visible to count as on screen (0.1 to 1)
 * topN         rows on the leaderboard
 * maxAccounts  accounts kept; the least-seen are dropped past this
 */
(() => {
  'use strict';

  const CONFIG = {
    credit: 'author',     // 'author' | 'reposter'
    minVisible: 0.5,      // visible share needed to count time
    topN: 12,             // leaderboard rows
    maxAccounts: 2000,    // stored accounts cap
    enabled: true,        // counting on or off
  };

  const W = window;
  const ID = 'feedDiet';
  const NS = 'xactions.' + ID + '.';
  const TAG = '🥗 [feedDiet]';
  const ATTR = 'data-xa-feeddiet';

  W.XActions = W.XActions || {};
  if (W.XActions[ID] && typeof W.XActions[ID].destroy === 'function') {
    try { W.XActions[ID].destroy(); } catch (e) { /* old copy already gone */ }
  }

  function lsGet(key, fallback) {
    try {
      const raw = localStorage.getItem(NS + key);
      return raw == null ? fallback : JSON.parse(raw);
    } catch (e) { return fallback; }
  }
  function lsSet(key, value) {
    try { localStorage.setItem(NS + key, JSON.stringify(value)); return true; } catch (e) {
      console.warn(TAG, 'Could not save to localStorage:', e && e.name);
      return false;
    }
  }
  function loadSettings() {
    const out = JSON.parse(JSON.stringify(CONFIG));
    const saved = lsGet('settings', null);
    if (saved && saved.values && saved.base) {
      for (const k of Object.keys(out)) {
        if (Object.prototype.hasOwnProperty.call(saved.values, k) &&
          JSON.stringify(saved.base[k]) === JSON.stringify(CONFIG[k])) out[k] = saved.values[k];
      }
    }
    return out;
  }
  const S = loadSettings();
  function saveSettings() { lsSet('settings', { base: CONFIG, values: S }); }

  // accounts: handle(lowercase) -> { handle, name, posts, ms, reposts, firstSeen, lastSeen }
  let store = lsGet('data', null);
  if (!store || typeof store !== 'object' || !store.accounts) store = { since: new Date().toISOString(), accounts: {}, totalMs: 0, totalPosts: 0 };
  let seenIds = new Set(lsGet('seenIds', []));
  let dirty = false;
  function persist() {
    if (!dirty) return;
    dirty = false;
    const keys = Object.keys(store.accounts);
    const cap = Math.max(50, Number(S.maxAccounts) || 2000);
    if (keys.length > cap) {
      keys.sort((a, b) => store.accounts[a].ms - store.accounts[b].ms);
      for (const k of keys.slice(0, keys.length - cap)) delete store.accounts[k];
    }
    if (seenIds.size > 20000) seenIds = new Set([...seenIds].slice(-10000));
    lsSet('data', store);
    lsSet('seenIds', [...seenIds]);
  }

  // ---------------------------------------------------------------- reading posts
  function tweetIdOf(article) {
    for (const a of article.querySelectorAll('a[href*="/status/"]')) {
      if (!a.querySelector('time')) continue;
      const m = (a.getAttribute('href') || '').match(/\/status\/(\d+)/);
      if (m) return m[1];
    }
    return '';
  }
  function authorOf(article) {
    const un = article.querySelector('[data-testid="User-Name"]');
    if (!un) return null;
    let handle = '';
    for (const a of un.querySelectorAll('a[href^="/"]')) {
      const href = a.getAttribute('href') || '';
      if (/^\/[A-Za-z0-9_]{1,15}$/.test(href)) { handle = href.slice(1); break; }
    }
    const nameEl = un.querySelector('a span');
    return handle ? { handle, name: nameEl ? (nameEl.textContent || '').trim() : '' } : null;
  }
  function reposterOf(article) {
    const ctx = article.querySelector('[data-testid="socialContext"]');
    if (!ctx) return null;
    const a = ctx.closest('a[href^="/"]') || ctx.querySelector('a[href^="/"]') ||
      (ctx.parentElement && ctx.parentElement.querySelector('a[href^="/"]'));
    const href = a ? a.getAttribute('href') || '' : '';
    if (!/^\/[A-Za-z0-9_]{1,15}$/.test(href)) return null;
    return { handle: href.slice(1), name: (ctx.textContent || '').replace(/\s*(?:reposted|retweeted).*$/i, '').trim() };
  }
  function creditFor(article) {
    const author = authorOf(article);
    const reposter = reposterOf(article);
    if (S.credit === 'reposter' && reposter) return { who: reposter, isRepost: true };
    return author ? { who: author, isRepost: !!reposter } : null;
  }
  function account(who) {
    const key = who.handle.toLowerCase();
    let a = store.accounts[key];
    if (!a) {
      a = { handle: who.handle, name: who.name || '', posts: 0, ms: 0, reposts: 0, firstSeen: new Date().toISOString(), lastSeen: '' };
      store.accounts[key] = a;
    }
    if (who.name && !a.name) a.name = who.name;
    return a;
  }

  // ---------------------------------------------------------------- visibility
  const visible = new Map(); // article -> { key, id }
  const meta = new WeakMap(); // article -> { id, credit }
  let io = null;
  function ioCallback(entries) {
    const vh = innerHeight || 800;
    const need = Math.min(1, Math.max(0.1, Number(S.minVisible) || 0.5));
    for (const e of entries) {
      const el = e.target;
      const m = meta.get(el);
      if (!m) continue;
      const on = e.isIntersecting && (e.intersectionRatio >= need || e.intersectionRect.height >= vh * need);
      if (on) visible.set(el, m);
      else visible.delete(el);
    }
  }
  function track(article) {
    const id = tweetIdOf(article);
    if (!id || article.getAttribute(ATTR) === id) return;
    const credit = creditFor(article);
    if (!credit) return;
    article.setAttribute(ATTR, id);
    meta.set(article, { id, credit });
    if (!seenIds.has(id)) {
      seenIds.add(id);
      const a = account(credit.who);
      a.posts++;
      if (credit.isRepost) a.reposts++;
      a.lastSeen = new Date().toISOString();
      store.totalPosts++;
      dirty = true;
    }
    io.observe(article);
  }
  function scan() {
    if (!S.enabled) return;
    for (const article of document.querySelectorAll('article[data-testid="tweet"]')) {
      try { track(article); } catch (e) { /* skip odd posts */ }
    }
  }

  let lastTick = Date.now();
  let ticks = 0;
  function tick() {
    const now = Date.now();
    const dt = Math.min(2000, now - lastTick);
    lastTick = now;
    if (!S.enabled) return;
    if (document.visibilityState === 'visible' && visible.size) {
      for (const [el, m] of visible) {
        if (!el.isConnected) { visible.delete(el); if (io) io.unobserve(el); continue; }
        const a = account(m.credit.who);
        a.ms += dt;
        store.totalMs += dt;
      }
      dirty = true;
    }
    if (++ticks % 5 === 0) persist();
    if (ticks % 2 === 0) render();
  }

  // ---------------------------------------------------------------- results
  let sortBy = 'ms';
  function leaderboard() {
    const rows = Object.values(store.accounts).map((a) => ({
      handle: a.handle,
      name: a.name,
      posts: a.posts,
      reposts: a.reposts,
      seconds: Math.round(a.ms / 1000),
      postShare: store.totalPosts ? Math.round((a.posts / store.totalPosts) * 1000) / 10 : 0,
      timeShare: store.totalMs ? Math.round((a.ms / store.totalMs) * 1000) / 10 : 0,
      firstSeen: a.firstSeen,
      lastSeen: a.lastSeen,
    }));
    rows.sort((x, y) => (sortBy === 'posts' ? y.posts - x.posts || y.seconds - x.seconds : y.seconds - x.seconds || y.posts - x.posts));
    return rows;
  }
  function fmt(sec) {
    const s = Math.round(sec);
    if (s < 60) return s + 's';
    const m = Math.floor(s / 60);
    if (m < 60) return m + 'm ' + String(s % 60).padStart(2, '0') + 's';
    return Math.floor(m / 60) + 'h ' + String(m % 60).padStart(2, '0') + 'm';
  }
  function today() { return new Date().toISOString().slice(0, 10); }
  function csvCell(v) {
    let s = v == null ? '' : String(v);
    if (/^[=+\-@]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }
  function download(text, ext, mime) {
    const blob = new Blob([text], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `xactions-${ID}-${today()}.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
  const COLS = ['handle', 'name', 'posts', 'reposts', 'seconds', 'postShare', 'timeShare', 'firstSeen', 'lastSeen'];
  function exportAs(format) {
    persist();
    const rows = leaderboard();
    if (format === 'csv') {
      download([COLS.map(csvCell).join(','), ...rows.map((r) => COLS.map((k) => csvCell(r[k])).join(','))].join('\r\n'), 'csv', 'text/csv;charset=utf-8');
    } else {
      download(JSON.stringify({ exportedAt: new Date().toISOString(), since: store.since, credit: S.credit, totalPosts: store.totalPosts, totalSeconds: Math.round(store.totalMs / 1000), accounts: rows }, null, 2), 'json', 'application/json');
    }
  }

  // ---------------------------------------------------------------- panel
  function h(tag, props, kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === 'style') el.style.cssText = v;
      else if (k === 'text') el.textContent = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v);
    }
    for (const kid of [].concat(kids == null ? [] : kids)) if (kid != null) el.append(kid);
    return el;
  }
  const CSS = `
    :host { all: initial; }
    .box { position: fixed; z-index: 2147483000; width: 290px; background: #15202b; color: #e7e9ea; border: 1px solid #38444d;
      border-radius: 12px; font: 12px/1.4 system-ui, sans-serif; box-shadow: 0 6px 24px rgba(0,0,0,.4); }
    .head { display: flex; align-items: center; gap: 6px; padding: 8px 10px; cursor: move; border-bottom: 1px solid #38444d; user-select: none; }
    .head b { flex: 1; font-size: 13px; }
    .head button { background: none; border: 0; color: #8b98a5; cursor: pointer; font-size: 14px; padding: 0 4px; }
    .body { padding: 8px 10px; }
    .collapsed .body { display: none; }
    .muted { color: #8b98a5; margin-bottom: 4px; }
    table { width: 100%; border-collapse: collapse; }
    th { text-align: left; color: #8b98a5; font-weight: 500; cursor: pointer; }
    td, th { padding: 2px 2px; white-space: nowrap; }
    td.h { max-width: 110px; overflow: hidden; text-overflow: ellipsis; }
    td.n, th.n { text-align: right; }
    .share { display: inline-block; height: 4px; background: #1d9bf0; border-radius: 2px; vertical-align: middle; }
    a { color: #e7e9ea; text-decoration: none; }
    .row { display: flex; gap: 6px; margin-top: 8px; }
    .row button, .row select { flex: 1; background: #1d9bf0; color: #fff; border: 0; border-radius: 999px; padding: 5px 8px; cursor: pointer; font-size: 12px; }
    .row .alt { background: #38444d; }
  `;
  const ui = {};
  function buildPanel() {
    const host = h('div', { id: 'xactions-' + ID });
    const root = host.attachShadow({ mode: 'open' });
    root.append(h('style', { text: CSS }));
    const pos = lsGet('panelPos', { right: 12, bottom: 12 });
    const box = h('div', { class: 'box', style: `right:${Number(pos.right) || 12}px;bottom:${Number(pos.bottom) || 12}px;` });
    if (lsGet('collapsed', false)) box.classList.add('collapsed');
    const master = h('input', { type: 'checkbox', title: 'Counting' });
    master.addEventListener('change', () => (master.checked ? api.on() : api.off()));
    ui.master = master;
    const head = h('div', { class: 'head' }, [
      master, h('b', { text: '🥗 Feed Diet' }),
      h('button', { title: 'Collapse', text: '▾', onclick: () => { box.classList.toggle('collapsed'); lsSet('collapsed', box.classList.contains('collapsed')); } }),
      h('button', { title: 'Close (totals are kept)', text: '✕', onclick: () => api.destroy() }),
    ]);
    const credit = h('select', { class: 'alt', title: 'Who gets credit for a repost' }, [
      h('option', { value: 'author', text: 'Repost: author' }),
      h('option', { value: 'reposter', text: 'Repost: reposter' }),
    ]);
    credit.value = S.credit === 'reposter' ? 'reposter' : 'author';
    credit.addEventListener('change', () => { S.credit = credit.value; saveSettings(); console.log(TAG, 'Reposts now credit the ' + S.credit + ' (applies to posts from now on).'); });
    ui.sum = h('div', { class: 'muted' });
    ui.table = h('table');
    const body = h('div', { class: 'body' }, [
      ui.sum, ui.table,
      h('div', { class: 'row' }, [
        h('button', { text: 'CSV', onclick: () => exportAs('csv') }),
        h('button', { text: 'JSON', onclick: () => exportAs('json') }),
        h('button', { class: 'alt', text: 'Clear', onclick: () => { if (confirm('Clear all Feed Diet totals?')) api.clear(); } }),
      ]),
      h('div', { class: 'row' }, credit),
    ]);
    box.append(head, body);
    root.append(box);
    head.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button, input')) return;
      const sx = e.clientX; const sy = e.clientY;
      const r = box.getBoundingClientRect();
      const move = (ev) => {
        box.style.right = Math.max(0, innerWidth - r.right - (ev.clientX - sx)) + 'px';
        box.style.bottom = Math.max(0, innerHeight - r.bottom - (ev.clientY - sy)) + 'px';
      };
      const up = () => {
        removeEventListener('pointermove', move);
        removeEventListener('pointerup', up);
        lsSet('panelPos', { right: parseInt(box.style.right, 10), bottom: parseInt(box.style.bottom, 10) });
      };
      addEventListener('pointermove', move);
      addEventListener('pointerup', up);
    });
    ui.host = host;
    document.body.appendChild(host);
    render();
  }
  function render() {
    if (!ui.table) return;
    ui.master.checked = !!S.enabled;
    const rows = leaderboard();
    ui.sum.textContent = `${rows.length} accounts, ${store.totalPosts} posts, ${fmt(store.totalMs / 1000)} on screen since ${String(store.since).slice(0, 10)}.${S.enabled ? '' : ' Paused.'}`;
    const sortHead = (label, key, cls) => h('th', { class: cls || '', title: 'Sort', text: label + (sortBy === key ? ' ▾' : ''), onclick: () => { sortBy = key; render(); } });
    const max = rows.length ? Math.max(...rows.map((r) => (sortBy === 'posts' ? r.postShare : r.timeShare)), 1) : 1;
    ui.table.replaceChildren(h('tr', {}, [h('th', { text: 'Account' }), sortHead('Posts', 'posts', 'n'), sortHead('Time', 'ms', 'n'), h('th', { class: 'n', text: 'Share' })]));
    for (const r of rows.slice(0, Math.max(1, Number(S.topN) || 12))) {
      const share = sortBy === 'posts' ? r.postShare : r.timeShare;
      ui.table.append(h('tr', { title: r.name || '' }, [
        h('td', { class: 'h' }, h('a', { href: 'https://x.com/' + encodeURIComponent(r.handle), target: '_blank', rel: 'noopener', text: '@' + r.handle })),
        h('td', { class: 'n', text: String(r.posts) }),
        h('td', { class: 'n', text: fmt(r.seconds) }),
        h('td', { class: 'n' }, [h('span', { class: 'share', style: `width:${Math.round((share / max) * 30)}px` }), ' ' + share + '%']),
      ]));
    }
  }

  // ---------------------------------------------------------------- lifecycle
  let timer = 0;
  function schedule() {
    if (timer) return;
    timer = setTimeout(() => { timer = 0; scan(); }, 150);
  }
  let observer = null;
  let interval = 0;
  function onVisibility() { lastTick = Date.now(); persist(); }

  const api = {
    on() { S.enabled = true; saveSettings(); lastTick = Date.now(); scan(); render(); console.log(TAG, 'Counting.'); },
    off() { S.enabled = false; saveSettings(); persist(); render(); console.log(TAG, 'Paused.'); },
    start() { api.on(); },
    stop() { api.off(); },
    settings(patch) {
      if (patch && typeof patch === 'object') {
        for (const k of Object.keys(patch)) if (Object.prototype.hasOwnProperty.call(CONFIG, k)) S[k] = patch[k];
        saveSettings(); render();
      }
      return JSON.parse(JSON.stringify(S));
    },
    leaderboard,
    data() { persist(); return { since: store.since, totalPosts: store.totalPosts, totalSeconds: Math.round(store.totalMs / 1000), accounts: leaderboard() }; },
    export(format) { exportAs(format === 'csv' ? 'csv' : 'json'); },
    clear() {
      store = { since: new Date().toISOString(), accounts: {}, totalMs: 0, totalPosts: 0 };
      seenIds = new Set();
      visible.clear();
      for (const el of document.querySelectorAll('[' + ATTR + ']')) el.removeAttribute(ATTR);
      dirty = true; persist(); scan(); render();
    },
    destroy() {
      if (observer) observer.disconnect();
      if (io) io.disconnect();
      observer = null; io = null;
      clearInterval(interval);
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      dirty = true; persist();
      for (const el of document.querySelectorAll('[' + ATTR + ']')) el.removeAttribute(ATTR);
      if (ui.host) ui.host.remove();
      if (W.XActions[ID] === api) delete W.XActions[ID];
      console.log(TAG, 'Removed. Totals are kept in localStorage.');
    },
  };
  W.XActions[ID] = api;

  io = new IntersectionObserver(ioCallback, { threshold: [0, 0.1, 0.25, 0.5, 0.75, 1] });
  observer = new MutationObserver(schedule);
  observer.observe(document.body, { childList: true, subtree: true });
  interval = setInterval(tick, 1000);
  document.addEventListener('visibilitychange', onVisibility);
  buildPanel();
  scan();
  console.log(TAG, 'Measuring. Leaderboard bottom right, or XActions.feedDiet.leaderboard().');
})();
