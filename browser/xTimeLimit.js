// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * ⏳ X Time Limit
 * ============================================================
 *
 * @name        xTimeLimit.js
 * @description Set a daily minutes budget and quiet hours for X; when time is up the page dims behind an overlay
 *              offering "5 more minutes" or "Close", and every day is kept in a history you can export.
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
 * 4. A small timer bottom left shows minutes used today out of your budget.
 *    Click it to change the budget and quiet hours, see history and export.
 * 5. When the budget runs out, or during quiet hours, the page dims. Choose
 *    "5 more minutes" or "Close" (closes the tab, or leaves X if the browser
 *    will not let a script close it).
 *
 * Console:
 *   XActions.xTimeLimit.status()      minutes used, left, and whether X is blocked now
 *   XActions.xTimeLimit.settings({ dailyMinutes: 20, quietHours: [{ from: '22:30', to: '07:00' }] })
 *   XActions.xTimeLimit.history()     every day recorded
 *   XActions.xTimeLimit.export('csv') or export('json')
 *   XActions.xTimeLimit.off() / on()
 *   XActions.xTimeLimit.destroy()
 *
 * Time counts while an X tab is visible (one tab at a time, so several open tabs
 * do not add up). It only runs while the script is loaded: this is a nudge you
 * set for yourself, not a lock. Nothing on your account changes.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * dailyMinutes          minutes of X per day; 0 turns the budget off (quiet hours still apply)
 * quietHours            time windows with no X, local time, e.g. [{ from: '23:00', to: '06:00' }]
 * extraMinutes          minutes added by the "more" button
 * maxExtensionsPerDay   how many times per day "more" is offered; 0 means no limit
 * warnMinutesLeft       show a heads-up this many minutes before the budget runs out (0 = never)
 * focusedOnly           count only while the window has focus, not just visible
 */
(() => {
  'use strict';

  const CONFIG = {
    dailyMinutes: 30,                          // daily budget in minutes (0 = no budget)
    quietHours: [{ from: '23:00', to: '06:00' }], // no-X windows, local time
    extraMinutes: 5,                           // minutes per "more" click
    maxExtensionsPerDay: 3,                    // "more" offers per day (0 = unlimited)
    warnMinutesLeft: 5,                        // heads-up before time is up
    focusedOnly: false,                        // count only with window focus
    enabled: true,                             // master switch
  };

  const W = window;
  const ID = 'xTimeLimit';
  const NS = 'xactions.' + ID + '.';
  const TAG = '⏳ [xTimeLimit]';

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
  function days() {
    const d = lsGet('days', {});
    return d && typeof d === 'object' ? d : {};
  }
  const blank = () => ({ seconds: 0, extraMinutes: 0, extensions: 0, overlays: 0, budgetMinutes: 0 });
  // Deltas are added to the stored day at flush, so two tabs never overwrite each other.
  const pending = { seconds: 0, extraMinutes: 0, extensions: 0, overlays: 0 };
  function flush() {
    const all = days();
    const key = dayKey();
    const rec = Object.assign(blank(), all[key] || {});
    for (const k of Object.keys(pending)) { rec[k] += pending[k]; pending[k] = 0; }
    rec.budgetMinutes = Number(S.dailyMinutes) || 0;
    all[key] = rec;
    const keys = Object.keys(all).sort();
    for (const k of keys.slice(0, Math.max(0, keys.length - 400))) delete all[k];
    lsSet('days', all);
  }
  function today() {
    const rec = Object.assign(blank(), days()[dayKey()] || {});
    for (const k of Object.keys(pending)) rec[k] += pending[k];
    return rec;
  }

  // ---------------------------------------------------------------- rules
  function toMinutes(hhmm) {
    const m = String(hhmm || '').trim().match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return null;
    const v = Number(m[1]) * 60 + Number(m[2]);
    return v >= 0 && v <= 24 * 60 ? v : null;
  }
  /** The quiet window active at `date`, as "23:00 to 06:00", or ''. */
  function quietWindow(date) {
    const now = date.getHours() * 60 + date.getMinutes();
    for (const w of Array.isArray(S.quietHours) ? S.quietHours : []) {
      const from = toMinutes(w && w.from);
      const to = toMinutes(w && w.to);
      if (from == null || to == null || from === to) continue;
      const inside = from < to ? now >= from && now < to : now >= from || now < to;
      if (inside) return `${w.from} to ${w.to}`;
    }
    return '';
  }
  function status(date) {
    const now = date || new Date();
    const rec = today();
    const budget = Math.max(0, Number(S.dailyMinutes) || 0);
    const allowedSec = (budget + rec.extraMinutes) * 60;
    const usedMin = Math.floor(rec.seconds / 60);
    const leftSec = budget ? Math.max(0, allowedSec - rec.seconds) : null;
    const snoozeUntil = Number(lsGet('snoozeUntil', 0)) || 0;
    const quiet = quietWindow(now);
    let blocked = '';
    if (S.enabled && now.getTime() >= snoozeUntil) {
      if (quiet) blocked = 'quiet';
      else if (budget && rec.seconds >= allowedSec) blocked = 'budget';
    }
    const maxExt = Math.max(0, Number(S.maxExtensionsPerDay) || 0);
    return {
      day: dayKey(now),
      usedMinutes: usedMin,
      usedSeconds: Math.round(rec.seconds),
      budgetMinutes: budget,
      extraMinutes: rec.extraMinutes,
      leftMinutes: leftSec == null ? null : Math.ceil(leftSec / 60),
      quietWindow: quiet,
      blocked,
      extensionsUsed: rec.extensions,
      canExtend: maxExt === 0 || rec.extensions < maxExt,
    };
  }

  // ---------------------------------------------------------------- clock (one tab at a time)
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
  let lastDay = dayKey();
  let warnedFor = '';
  function tick() {
    const now = Date.now();
    const dt = Math.min(2000, now - lastTick) / 1000;
    lastTick = now;
    if (dayKey() !== lastDay) { flush(); lastDay = dayKey(); }
    const st = status();
    const active = document.visibilityState === 'visible' && (!S.focusedOnly || document.hasFocus());
    if (S.enabled && active && !st.blocked && ownsClock()) pending.seconds += dt;
    if (++ticks % 5 === 0) flush();
    if (st.blocked) showOverlay(st); else hideOverlay();
    const warn = Number(S.warnMinutesLeft) || 0;
    if (S.enabled && warn && st.leftMinutes != null && st.leftMinutes <= warn && st.leftMinutes > 0 && warnedFor !== st.day + ':' + st.extraMinutes) {
      warnedFor = st.day + ':' + st.extraMinutes;
      toast(`${st.leftMinutes} minute${st.leftMinutes === 1 ? '' : 's'} of X left today.`);
    }
    render(st);
  }

  // ---------------------------------------------------------------- UI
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
    .wrap { position: fixed; left: 12px; bottom: 12px; z-index: 2147483000; font: 12px/1.4 system-ui, sans-serif; color: #e7e9ea; }
    .pill { background: rgba(21,32,43,.92); border: 1px solid #38444d; border-radius: 999px; padding: 4px 10px; cursor: pointer; box-shadow: 0 4px 14px rgba(0,0,0,.35); white-space: nowrap; }
    .pill.low { border-color: #ffd400; } .pill.off { opacity: .55; }
    .card { display: none; margin-bottom: 6px; background: #15202b; border: 1px solid #38444d; border-radius: 12px; padding: 8px 10px; width: 260px; }
    .open .card { display: block; }
    label { display: flex; align-items: center; gap: 6px; margin: 3px 0; }
    input[type=number] { width: 60px; } input[type=number], textarea { background: #192734; color: #e7e9ea; border: 1px solid #38444d; border-radius: 6px; padding: 2px 4px; font: 12px system-ui, sans-serif; }
    textarea { width: 100%; box-sizing: border-box; height: 40px; }
    .muted { color: #8b98a5; margin: 4px 0; }
    table { width: 100%; border-collapse: collapse; } td, th { padding: 1px 2px; text-align: right; } td:first-child, th:first-child { text-align: left; }
    th { color: #8b98a5; font-weight: 500; }
    .row { display: flex; gap: 6px; margin-top: 6px; }
    .row button { flex: 1; background: #1d9bf0; color: #fff; border: 0; border-radius: 999px; padding: 4px 8px; cursor: pointer; font-size: 12px; }
    .row button.alt { background: #38444d; }
    .toast { position: fixed; left: 50%; top: 16px; transform: translateX(-50%); background: #1d9bf0; color: #fff; padding: 8px 14px; border-radius: 999px; z-index: 2147483001; }
    .veil { position: fixed; inset: 0; z-index: 2147483646; background: rgba(0,0,0,.82); backdrop-filter: blur(6px); display: flex; align-items: center; justify-content: center; }
    .dialog { background: #15202b; border: 1px solid #38444d; border-radius: 16px; padding: 24px 28px; max-width: 360px; text-align: center; font: 15px/1.45 system-ui, sans-serif; color: #e7e9ea; }
    .dialog h2 { margin: 0 0 8px; font-size: 20px; }
    .dialog .row button { padding: 9px 12px; font-size: 14px; }
  `;
  const ui = {};
  function buildUi() {
    const host = h('div', { id: 'xactions-' + ID });
    const root = host.attachShadow({ mode: 'open' });
    root.append(h('style', { text: CSS }));
    const wrap = h('div', { class: 'wrap' });
    const enabled = h('input', { type: 'checkbox' });
    enabled.addEventListener('change', () => (enabled.checked ? api.on() : api.off()));
    const budget = h('input', { type: 'number', min: '0', max: '1440', step: '5' });
    budget.addEventListener('change', () => { S.dailyMinutes = Math.max(0, Math.min(1440, Number(budget.value) || 0)); saveSettings(); tick(); });
    const quiet = h('textarea', { placeholder: '23:00-06:00 (one window per line)' });
    quiet.addEventListener('change', () => {
      const list = [];
      for (const line of quiet.value.split('\n')) {
        const m = line.trim().match(/^(\d{1,2}:\d{2})\s*(?:-|to)\s*(\d{1,2}:\d{2})$/i);
        if (m && toMinutes(m[1]) != null && toMinutes(m[2]) != null) list.push({ from: m[1], to: m[2] });
        else if (line.trim()) console.warn(TAG, 'Ignoring quiet hours line (use HH:MM-HH:MM):', line.trim());
      }
      S.quietHours = list; saveSettings(); tick();
    });
    const focused = h('input', { type: 'checkbox' });
    focused.addEventListener('change', () => { S.focusedOnly = focused.checked; saveSettings(); });
    ui.inputs = { enabled, budget, quiet, focused };
    ui.table = h('table');
    const card = h('div', { class: 'card' }, [
      h('label', {}, [enabled, 'Time limit on']),
      h('label', {}, ['Daily minutes', budget]),
      h('div', { class: 'muted', text: 'Quiet hours (no X), local time' }), quiet,
      h('label', {}, [focused, 'Count only when focused']),
      h('div', { class: 'muted', text: 'Last 14 days' }), ui.table,
      h('div', { class: 'row' }, [
        h('button', { text: 'CSV', onclick: () => exportAs('csv') }),
        h('button', { text: 'JSON', onclick: () => exportAs('json') }),
        h('button', { class: 'alt', text: 'Remove', onclick: () => api.destroy() }),
      ]),
    ]);
    ui.pill = h('div', { class: 'pill', title: 'Click for settings and history', onclick: () => { wrap.classList.toggle('open'); fillInputs(); render(); } });
    wrap.append(card, ui.pill);
    root.append(wrap);
    ui.wrap = wrap;
    ui.root = root;
    ui.host = host;
    document.body.appendChild(host);
    fillInputs();
  }
  function fillInputs() {
    const i = ui.inputs;
    if (!i) return;
    i.enabled.checked = !!S.enabled;
    i.budget.value = String(S.dailyMinutes);
    i.quiet.value = (Array.isArray(S.quietHours) ? S.quietHours : []).map((w) => `${w.from}-${w.to}`).join('\n');
    i.focused.checked = !!S.focusedOnly;
  }
  function render(st) {
    if (!ui.pill) return;
    const s = st || status();
    let text;
    if (!S.enabled) text = '⏳ Time limit off';
    else if (s.budgetMinutes) text = `⏳ ${s.usedMinutes}/${s.budgetMinutes + s.extraMinutes} min today`;
    else text = `⏳ ${s.usedMinutes} min today`;
    if (S.enabled && s.quietWindow) text += ' · quiet hours';
    ui.pill.textContent = text;
    ui.pill.className = 'pill' + (!S.enabled ? ' off' : s.leftMinutes != null && s.leftMinutes <= (Number(S.warnMinutesLeft) || 0) ? ' low' : '');
    if (!ui.wrap.classList.contains('open')) return;
    ui.table.replaceChildren(h('tr', {}, [h('th', { text: 'Day' }), h('th', { text: 'Minutes' }), h('th', { text: 'Budget' }), h('th', { text: '+More' })]));
    for (const r of history().slice(0, 14)) {
      ui.table.append(h('tr', {}, [h('td', { text: r.day.slice(5) }), h('td', { text: String(r.minutes) }), h('td', { text: r.budgetMinutes ? String(r.budgetMinutes) : '-' }), h('td', { text: String(r.extensions) })]));
    }
  }
  let toastTimer = 0;
  function toast(text) {
    if (!ui.root) return;
    const old = ui.root.querySelector('.toast');
    if (old) old.remove();
    const t = h('div', { class: 'toast', text });
    ui.root.append(t);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.remove(), 6000);
  }

  // ---------------------------------------------------------------- overlay
  let overlayKind = '';
  function showOverlay(st) {
    const kind = st.blocked + ':' + st.canExtend;
    if (overlayKind === kind && ui.veil && ui.veil.isConnected) return;
    hideOverlay();
    overlayKind = kind;
    pending.overlays++;
    const title = st.blocked === 'quiet' ? 'Quiet hours' : 'Time is up';
    const msg = st.blocked === 'quiet'
      ? `You set X off from ${st.quietWindow}.`
      : `You have used your ${st.budgetMinutes + st.extraMinutes} minutes of X for today.`;
    const more = Math.max(1, Number(S.extraMinutes) || 5);
    const buttons = [];
    if (st.canExtend) buttons.push(h('button', { class: 'alt', text: `${more} more minutes`, onclick: () => extend() }));
    buttons.push(h('button', { text: 'Close', onclick: () => closeX() }));
    ui.veil = h('div', { class: 'veil' }, h('div', { class: 'dialog' }, [
      h('h2', { text: '⏳ ' + title }),
      h('div', { text: msg }),
      h('div', { class: 'muted', text: st.canExtend ? `Extensions used today: ${st.extensionsUsed}.` : 'No more extensions today.' }),
      h('div', { class: 'row' }, buttons),
    ]));
    // Keep keys and wheel from reaching X underneath.
    for (const type of ['wheel', 'touchmove', 'keydown']) ui.veil.addEventListener(type, (e) => e.stopPropagation(), { passive: true });
    ui.root.append(ui.veil);
    document.documentElement.style.setProperty('overflow', 'hidden', 'important');
    for (const v of document.querySelectorAll('video')) { try { v.pause(); } catch (e) { /* not playing */ } }
  }
  function hideOverlay() {
    if (ui.veil) ui.veil.remove();
    ui.veil = null;
    overlayKind = '';
    document.documentElement.style.removeProperty('overflow');
  }
  function extend() {
    const st = status();
    if (!st.canExtend) return;
    const more = Math.max(1, Number(S.extraMinutes) || 5);
    pending.extensions++;
    if (st.blocked === 'quiet') lsSet('snoozeUntil', Date.now() + more * 60000);
    else pending.extraMinutes += more;
    flush();
    hideOverlay();
    console.log(TAG, `${more} more minutes.`);
    tick();
  }
  function closeX() {
    flush();
    W.close();
    // Browsers only let scripts close tabs they opened; otherwise leave X.
    setTimeout(() => { location.href = 'about:blank'; }, 300);
  }

  // ---------------------------------------------------------------- history + export
  function history() {
    flush();
    const all = days();
    return Object.keys(all).sort().reverse().map((day) => {
      const r = Object.assign(blank(), all[day]);
      return { day, minutes: Math.round(r.seconds / 60), seconds: Math.round(r.seconds), budgetMinutes: r.budgetMinutes, extraMinutes: r.extraMinutes, extensions: r.extensions, overlays: r.overlays };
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
      const cols = ['day', 'minutes', 'seconds', 'budgetMinutes', 'extraMinutes', 'extensions', 'overlays'];
      download([cols.map(csvCell).join(','), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))].join('\r\n'), 'csv', 'text/csv;charset=utf-8');
    } else {
      download(JSON.stringify({ exportedAt: new Date().toISOString(), settings: { dailyMinutes: S.dailyMinutes, quietHours: S.quietHours }, days: rows }, null, 2), 'json', 'application/json');
    }
  }

  // ---------------------------------------------------------------- lifecycle
  let interval = 0;
  function onHide() { lastTick = Date.now(); flush(); }
  const api = {
    on() { S.enabled = true; saveSettings(); fillInputs(); tick(); console.log(TAG, 'On.'); },
    off() { S.enabled = false; saveSettings(); hideOverlay(); fillInputs(); render(); console.log(TAG, 'Off.'); },
    start() { api.on(); },
    stop() { api.off(); },
    settings(patch) {
      if (patch && typeof patch === 'object') {
        for (const k of Object.keys(patch)) if (Object.prototype.hasOwnProperty.call(CONFIG, k)) S[k] = patch[k];
        saveSettings(); fillInputs(); tick();
      }
      return JSON.parse(JSON.stringify(S));
    },
    status,
    history,
    data() { return history(); },
    export(format) { exportAs(format === 'csv' ? 'csv' : 'json'); },
    destroy() {
      flush();
      clearInterval(interval);
      clearTimeout(toastTimer);
      hideOverlay();
      document.removeEventListener('visibilitychange', onHide);
      removeEventListener('pagehide', flush);
      if (ui.host) ui.host.remove();
      if (W.XActions[ID] === api) delete W.XActions[ID];
      console.log(TAG, 'Removed. History is kept in localStorage.');
    },
  };
  W.XActions[ID] = api;

  buildUi();
  document.addEventListener('visibilitychange', onHide);
  addEventListener('pagehide', flush);
  interval = setInterval(tick, 1000);
  tick();
  const st = status();
  console.log(TAG, st.budgetMinutes ? `Budget ${st.budgetMinutes} min, used ${st.usedMinutes} today.` : `No budget; quiet hours only. Used ${st.usedMinutes} min today.`);
})();
