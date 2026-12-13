// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 📏 Doomscroll Meter
 * ============================================================
 *
 * @name        doomscrollMeter.js
 * @description Count how much of X you consume: posts seen, distance scrolled in metres and time on X today,
 *              with per-day history kept in this browser and a small on-screen HUD.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com (any page)
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. A HUD appears bottom left. Click it for the last 14 days, settings and export.
 *
 * Console:
 *   XActions.doomscrollMeter.today()      today's numbers
 *   XActions.doomscrollMeter.history()    every day recorded
 *   XActions.doomscrollMeter.export('csv') or export('json')
 *   XActions.doomscrollMeter.off() / on() pause or resume
 *   XActions.doomscrollMeter.destroy()
 *
 * What is counted:
 *   Posts seen: a post that stays at least half visible for 1 second, once per post per day.
 *   Distance: every pixel the page scrolls, converted as
 *     metres = CSS pixels x devicePixelRatio / assumedDpi x 0.0254.
 *     It ASSUMES your screen has 96 physical pixels per inch (assumedDpi). Most
 *     phones and laptops are denser, so the real distance under your finger is
 *     usually shorter. Set assumedDpi to your screen's real value to fix it.
 *   Time: seconds this tab is visible on x.com (focused only, if you choose).
 *     Several open X tabs count once: only one tab adds time at a time.
 * Only measured while the script runs (paste it again after a reload, or use
 * the userscript). Read-only: nothing is clicked.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * assumedDpi        physical pixels per inch assumed for your screen (96 is the CSS reference)
 * useDevicePixelRatio  multiply CSS pixels by devicePixelRatio before converting
 * seenAfterMs       how long a post must stay half visible to count as seen
 * focusedOnly       count time only while the window has focus, not just visible
 * keepDays          days of history kept
 */
(() => {
  'use strict';

  const CONFIG = {
    assumedDpi: 96,             // physical pixels per inch (assumption, see header)
    useDevicePixelRatio: true,  // CSS px x devicePixelRatio = physical px
    seenAfterMs: 1000,          // ms at 50% visible to count a post as seen
    focusedOnly: false,         // time only while the window is focused
    keepDays: 400,              // history length
    enabled: true,              // counting on or off
  };

  const W = window;
  const ID = 'doomscrollMeter';
  const NS = 'xactions.' + ID + '.';
  const TAG = '📏 [doomscrollMeter]';
  const ATTR = 'data-xa-doomscrollmeter';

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

  // ---------------------------------------------------------------- days
  function dayKey(d) {
    const x = d || new Date();
    return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
  }
  // Pending deltas are added to whatever is stored at flush time, so two tabs never overwrite each other.
  const pending = { posts: 0, px: 0, seconds: 0 };
  let currentDay = dayKey();
  let seen = new Set();
  function loadSeen() {
    const s = lsGet('seen', null);
    seen = new Set(s && s.day === currentDay && Array.isArray(s.ids) ? s.ids : []);
  }
  loadSeen();
  function days() {
    const d = lsGet('days', {});
    return d && typeof d === 'object' ? d : {};
  }
  function flush() {
    const all = days();
    const rec = all[currentDay] || { posts: 0, px: 0, seconds: 0 };
    rec.posts += pending.posts;
    rec.px += pending.px;
    rec.seconds += pending.seconds;
    rec.dpr = devicePixelRatio || 1;
    all[currentDay] = rec;
    pending.posts = 0; pending.px = 0; pending.seconds = 0;
    const keys = Object.keys(all).sort();
    const keep = Math.max(7, Number(S.keepDays) || 400);
    for (const k of keys.slice(0, Math.max(0, keys.length - keep))) delete all[k];
    lsSet('days', all);
    const stored = lsGet('seen', null);
    const merged = stored && stored.day === currentDay && Array.isArray(stored.ids) ? new Set([...stored.ids, ...seen]) : seen;
    seen = merged;
    lsSet('seen', { day: currentDay, ids: [...merged].slice(-6000) });
  }
  function rollover() {
    const k = dayKey();
    if (k === currentDay) return;
    flush();
    currentDay = k;
    seen = new Set();
    lsSet('seen', { day: currentDay, ids: [] });
  }
  function metres(px, dpr) {
    const ratio = S.useDevicePixelRatio ? (dpr || devicePixelRatio || 1) : 1;
    return (px * ratio / Math.max(1, Number(S.assumedDpi) || 96)) * 0.0254;
  }
  function todayTotals() {
    const rec = days()[currentDay] || { posts: 0, px: 0, seconds: 0 };
    const px = rec.px + pending.px;
    return { day: currentDay, posts: rec.posts + pending.posts, pixels: Math.round(px), metres: Math.round(metres(px, rec.dpr) * 10) / 10, seconds: Math.round(rec.seconds + pending.seconds) };
  }

  // ---------------------------------------------------------------- posts seen
  const timers = new Map(); // article -> timeout
  function tweetIdOf(article) {
    for (const a of article.querySelectorAll('a[href*="/status/"]')) {
      if (!a.querySelector('time')) continue;
      const m = (a.getAttribute('href') || '').match(/\/status\/(\d+)/);
      if (m) return m[1];
    }
    return '';
  }
  function markSeen(article) {
    timers.delete(article);
    if (!S.enabled || document.visibilityState !== 'visible' || !article.isConnected) return;
    const id = tweetIdOf(article);
    if (!id) return;
    rollover();
    if (seen.has(id)) return;
    seen.add(id);
    pending.posts++;
    render();
  }
  function ioCallback(entries) {
    const vh = innerHeight || 800;
    for (const e of entries) {
      const el = e.target;
      const half = e.isIntersecting && (e.intersectionRatio >= 0.5 || e.intersectionRect.height >= vh * 0.5);
      if (half && !timers.has(el)) timers.set(el, setTimeout(() => markSeen(el), Math.max(100, Number(S.seenAfterMs) || 1000)));
      if (!half && timers.has(el)) { clearTimeout(timers.get(el)); timers.delete(el); }
    }
  }
  let io = null;
  function scan() {
    for (const article of document.querySelectorAll('article[data-testid="tweet"]')) {
      if (article.hasAttribute(ATTR)) continue;
      article.setAttribute(ATTR, '1');
      io.observe(article);
    }
  }

  // ---------------------------------------------------------------- distance
  let lastY = scrollY;
  function onScroll() {
    const y = scrollY;
    const d = Math.abs(y - lastY);
    lastY = y;
    if (!S.enabled || d === 0 || d > 20000) return; // huge jumps are page changes, not scrolling
    pending.px += d;
  }

  // ---------------------------------------------------------------- time (one tab at a time)
  const tabId = Math.random().toString(36).slice(2);
  function ownsClock() {
    const now = Date.now();
    const lock = lsGet('clock', null);
    if (!lock || lock.tab === tabId || now - lock.ts > 3000) {
      lsSet('clock', { tab: tabId, ts: now });
      return true;
    }
    return false;
  }
  let lastTick = Date.now();
  let ticks = 0;
  function tick() {
    const now = Date.now();
    const dt = Math.min(2000, now - lastTick) / 1000;
    lastTick = now;
    rollover();
    const active = document.visibilityState === 'visible' && (!S.focusedOnly || document.hasFocus());
    if (S.enabled && active && ownsClock()) pending.seconds += dt;
    ticks++;
    if (ticks % 5 === 0) flush();
    render();
  }

  // ---------------------------------------------------------------- HUD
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
  function fmtTime(sec) {
    const s = Math.round(sec);
    const hh = Math.floor(s / 3600);
    const mm = Math.floor((s % 3600) / 60);
    return hh ? `${hh}h ${String(mm).padStart(2, '0')}m` : `${mm}m ${String(s % 60).padStart(2, '0')}s`;
  }
  function fmtDist(m) { return m >= 1000 ? (m / 1000).toFixed(2) + ' km' : m.toFixed(1) + ' m'; }
  const CSS = `
    :host { all: initial; }
    .wrap { position: fixed; z-index: 2147483000; font: 12px/1.4 system-ui, sans-serif; color: #e7e9ea; }
    .hud { background: rgba(21,32,43,.92); border: 1px solid #38444d; border-radius: 999px; padding: 4px 10px; cursor: pointer;
      box-shadow: 0 4px 14px rgba(0,0,0,.35); white-space: nowrap; user-select: none; }
    .hud.off { opacity: .55; }
    .card { display: none; margin-bottom: 6px; background: #15202b; border: 1px solid #38444d; border-radius: 12px; padding: 8px 10px; width: 270px; }
    .open .card { display: block; }
    table { width: 100%; border-collapse: collapse; } td, th { padding: 1px 2px; text-align: right; } td:first-child, th:first-child { text-align: left; }
    th { color: #8b98a5; font-weight: 500; }
    label { display: flex; align-items: center; gap: 6px; margin: 3px 0; }
    input[type=number] { width: 60px; background: #192734; color: #e7e9ea; border: 1px solid #38444d; border-radius: 6px; padding: 2px 4px; }
    .muted { color: #8b98a5; margin: 4px 0; }
    .row { display: flex; gap: 6px; margin-top: 6px; }
    .row button { flex: 1; background: #1d9bf0; color: #fff; border: 0; border-radius: 999px; padding: 4px 8px; cursor: pointer; font-size: 12px; }
    .row button.alt { background: #38444d; }
  `;
  const ui = {};
  function buildHud() {
    const host = h('div', { id: 'xactions-' + ID });
    const root = host.attachShadow({ mode: 'open' });
    root.append(h('style', { text: CSS }));
    const pos = lsGet('panelPos', { left: 12, bottom: 12 });
    const wrap = h('div', { class: 'wrap', style: `left:${Number(pos.left) || 12}px;bottom:${Number(pos.bottom) || 12}px;` });
    ui.hud = h('div', { class: 'hud', title: 'Click for history and settings. Drag to move.' });
    const enabled = h('input', { type: 'checkbox' });
    enabled.addEventListener('change', () => (enabled.checked ? api.on() : api.off()));
    ui.enabled = enabled;
    const focused = h('input', { type: 'checkbox' });
    focused.checked = !!S.focusedOnly;
    focused.addEventListener('change', () => { S.focusedOnly = focused.checked; saveSettings(); });
    const dpi = h('input', { type: 'number', min: '50', max: '1000', step: '1' });
    dpi.value = String(S.assumedDpi);
    dpi.addEventListener('change', () => { S.assumedDpi = Math.max(50, Math.min(1000, Number(dpi.value) || 96)); saveSettings(); render(); });
    ui.table = h('table');
    ui.note = h('div', { class: 'muted' });
    const card = h('div', { class: 'card' }, [
      ui.table,
      ui.note,
      h('label', {}, [enabled, 'Counting on']),
      h('label', {}, [focused, 'Count time only when focused']),
      h('label', {}, ['Assumed screen dpi', dpi]),
      h('div', { class: 'row' }, [
        h('button', { text: 'CSV', onclick: () => exportAs('csv') }),
        h('button', { text: 'JSON', onclick: () => exportAs('json') }),
        h('button', { class: 'alt', text: 'Remove', onclick: () => api.destroy() }),
      ]),
    ]);
    wrap.append(card, ui.hud);
    root.append(wrap);
    // Click toggles the card; drag moves the HUD.
    ui.hud.addEventListener('pointerdown', (e) => {
      const sx = e.clientX; const sy = e.clientY;
      const r = wrap.getBoundingClientRect();
      let moved = false;
      const move = (ev) => {
        if (Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) > 4) moved = true;
        if (!moved) return;
        wrap.style.left = Math.max(0, r.left + ev.clientX - sx) + 'px';
        wrap.style.bottom = Math.max(0, innerHeight - r.bottom - (ev.clientY - sy)) + 'px';
      };
      const up = () => {
        removeEventListener('pointermove', move);
        removeEventListener('pointerup', up);
        if (moved) lsSet('panelPos', { left: parseInt(wrap.style.left, 10), bottom: parseInt(wrap.style.bottom, 10) });
        else { wrap.classList.toggle('open'); render(); }
      };
      addEventListener('pointermove', move);
      addEventListener('pointerup', up);
    });
    ui.wrap = wrap;
    ui.host = host;
    document.body.appendChild(host);
    render();
  }
  function render() {
    if (!ui.hud) return;
    const t = todayTotals();
    ui.hud.textContent = `👀 ${t.posts} posts · 📏 ${fmtDist(t.metres)} · ⏱ ${fmtTime(t.seconds)} today`;
    ui.hud.className = 'hud' + (S.enabled ? '' : ' off');
    ui.enabled.checked = !!S.enabled;
    if (!ui.wrap.classList.contains('open')) return;
    const rows = history().slice(0, 14);
    ui.table.replaceChildren(h('tr', {}, [h('th', { text: 'Day' }), h('th', { text: 'Posts' }), h('th', { text: 'Distance' }), h('th', { text: 'Time' })]));
    for (const r of rows) {
      ui.table.append(h('tr', {}, [h('td', { text: r.day.slice(5) }), h('td', { text: String(r.posts) }), h('td', { text: fmtDist(r.metres) }), h('td', { text: fmtTime(r.seconds) })]));
    }
    ui.note.textContent = `Distance assumes ${S.assumedDpi} physical px per inch${S.useDevicePixelRatio ? ` and devicePixelRatio ${devicePixelRatio || 1}` : ''}; real screens are often denser, so true distance is usually shorter.`;
  }

  function history() {
    flush();
    const all = days();
    return Object.keys(all).sort().reverse().map((day) => {
      const r = all[day];
      return { day, posts: r.posts || 0, pixels: Math.round(r.px || 0), metres: Math.round(metres(r.px || 0, r.dpr) * 10) / 10, seconds: Math.round(r.seconds || 0), devicePixelRatio: r.dpr || 1 };
    });
  }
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
    a.download = `xactions-${ID}-${new Date().toISOString().slice(0, 10)}.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
  function exportAs(format) {
    const rows = history();
    if (format === 'csv') {
      const cols = ['day', 'posts', 'metres', 'pixels', 'seconds', 'devicePixelRatio'];
      download([cols.map(csvCell).join(','), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))].join('\r\n'), 'csv', 'text/csv;charset=utf-8');
    } else {
      download(JSON.stringify({ exportedAt: new Date().toISOString(), assumption: { assumedDpi: S.assumedDpi, useDevicePixelRatio: S.useDevicePixelRatio, formula: 'metres = cssPx * devicePixelRatio / assumedDpi * 0.0254' }, days: rows }, null, 2), 'json', 'application/json');
    }
  }

  // ---------------------------------------------------------------- lifecycle
  let observer = null;
  let interval = 0;
  let scanTimer = 0;
  function schedule() {
    if (scanTimer) return;
    scanTimer = setTimeout(() => { scanTimer = 0; scan(); }, 200);
  }
  function onHide() { lastTick = Date.now(); flush(); }
  const api = {
    on() { S.enabled = true; saveSettings(); lastTick = Date.now(); lastY = scrollY; render(); console.log(TAG, 'Counting.'); },
    off() { S.enabled = false; saveSettings(); flush(); render(); console.log(TAG, 'Paused.'); },
    start() { api.on(); },
    stop() { api.off(); },
    settings(patch) {
      if (patch && typeof patch === 'object') {
        for (const k of Object.keys(patch)) if (Object.prototype.hasOwnProperty.call(CONFIG, k)) S[k] = patch[k];
        saveSettings(); render();
      }
      return JSON.parse(JSON.stringify(S));
    },
    today: todayTotals,
    history,
    data() { return history(); },
    export(format) { exportAs(format === 'csv' ? 'csv' : 'json'); },
    destroy() {
      flush();
      if (observer) observer.disconnect();
      if (io) io.disconnect();
      observer = null;
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
      clearInterval(interval);
      clearTimeout(scanTimer);
      removeEventListener('scroll', onScroll);
      document.removeEventListener('visibilitychange', onHide);
      removeEventListener('pagehide', flush);
      for (const el of document.querySelectorAll('[' + ATTR + ']')) el.removeAttribute(ATTR);
      if (ui.host) ui.host.remove();
      if (W.XActions[ID] === api) delete W.XActions[ID];
      console.log(TAG, 'Removed. History is kept in localStorage.');
    },
  };
  W.XActions[ID] = api;

  io = new IntersectionObserver(ioCallback, { threshold: [0, 0.25, 0.5, 0.75, 1] });
  observer = new MutationObserver(schedule);
  observer.observe(document.body, { childList: true, subtree: true });
  addEventListener('scroll', onScroll, { passive: true });
  document.addEventListener('visibilitychange', onHide);
  addEventListener('pagehide', flush);
  interval = setInterval(tick, 1000);
  buildHud();
  scan();
  console.log(TAG, 'Measuring. Distance assumes ' + S.assumedDpi + ' dpi (see the header). HUD bottom left.');
})();
