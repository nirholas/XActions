// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 📌 Always Following Tab
 * ============================================================
 *
 * @name        alwaysFollowingTab.js
 * @description Keep the Following tab selected on X's Home timeline, switching back whenever X returns you to For You,
 *              with a small badge, and optionally pick the "Recent" sort when X offers it.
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
 * 4. Home switches to Following and stays there. A badge bottom left shows how
 *    many times it switched back. Click the badge for settings.
 *
 * Console:
 *   XActions.alwaysFollowingTab.off()   stop switching
 *   XActions.alwaysFollowingTab.on()    switch again
 *   XActions.alwaysFollowingTab.settings({ sortLatest: true })
 *   XActions.alwaysFollowingTab.destroy()
 *
 * What it clicks: only Home's own tabs (and, with sortLatest, the Following
 * tab's sort menu). These choose what you are looking at; nothing on your
 * account changes. If you click For You (or a list tab) yourself, it leaves you
 * there until you leave Home, unless respectManualChoice is false.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * followingLabel       the Following tab's text in your language (falls back to the second tab)
 * respectManualChoice  if you pick another tab yourself, stay there until you leave Home
 * sortLatest           when X shows a sort menu on the Following tab, pick the "Recent" option once per page load
 * latestLabels         words that mark the newest-first option in that menu
 * enabled              master switch
 */
(() => {
  'use strict';

  const CONFIG = {
    followingLabel: 'Following',      // tab text; second tab is used if not found
    respectManualChoice: true,        // let a tab you clicked yourself stay
    sortLatest: false,                // pick "Recent" when X offers a sort menu
    latestLabels: ['Recent', 'Latest', 'Most recent'], // newest-first option names
    enabled: true,                    // master switch
  };

  const W = window;
  const ID = 'alwaysFollowingTab';
  const NS = 'xactions.' + ID + '.';
  const TAG = '📌 [alwaysFollowingTab]';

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

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const stats = Object.assign({ switches: 0, since: new Date().toISOString() }, lsGet('stats', {}));
  const state = { manual: false, lastClick: 0, attempts: 0, sortDone: false, sorting: false, path: location.pathname };

  // ---------------------------------------------------------------- tabs
  function homeTabs() {
    return [...document.querySelectorAll('[data-testid="primaryColumn"] [role="tablist"] [role="tab"]')];
  }
  function tabText(tab) { return (tab.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase(); }
  function followingTabIn(tabs) {
    const want = String(S.followingLabel || '').trim().toLowerCase();
    return (want && tabs.find((t) => tabText(t) === want)) || tabs[1] || null;
  }
  function isSelected(tab) { return !!tab && tab.getAttribute('aria-selected') === 'true'; }

  // A real click on a Home tab by you (not by this script) sets or clears the manual choice.
  function onUserClick(e) {
    if (!e.isTrusted) return;
    const tab = e.target && e.target.closest && e.target.closest('[role="tab"]');
    if (!tab || location.pathname !== '/home') return;
    const tabs = homeTabs();
    if (!tabs.includes(tab)) return;
    state.manual = tab !== followingTabIn(tabs);
    if (state.manual && S.respectManualChoice) console.log(TAG, 'You picked another tab; staying there until you leave Home.');
    render();
  }

  function check() {
    if (location.pathname !== state.path) {
      state.path = location.pathname;
      state.manual = false;
      state.attempts = 0;
    }
    if (!S.enabled || location.pathname !== '/home') { render(); return; }
    const tabs = homeTabs();
    const target = followingTabIn(tabs);
    if (!target) return;
    if (isSelected(target)) {
      state.attempts = 0;
      if (S.sortLatest && !state.sortDone && !state.sorting) pickLatest(target);
      render();
      return;
    }
    if (state.manual && S.respectManualChoice) return;
    const now = Date.now();
    if (now - state.lastClick < 1500) return;
    if (state.attempts >= 5) {
      if (state.attempts === 5) { console.warn(TAG, 'The Following tab did not stay selected after 5 tries; waiting until you leave Home.'); state.attempts++; }
      return;
    }
    state.lastClick = now;
    state.attempts++;
    const tabEl = target.querySelector('a, [role="link"]') || target;
    tabEl.click();
    stats.switches++;
    lsSet('stats', stats);
    render();
  }

  async function pickLatest(tab) {
    state.sorting = true;
    try {
      // On X the sort menu opens when you click the Following tab while it is already selected.
      const tabEl = tab.querySelector('a, [role="link"]') || tab;
      tabEl.click();
      let menu = null;
      for (let i = 0; i < 15 && !menu; i++) { await sleep(100); menu = document.querySelector('[role="menu"]'); }
      if (!menu) { console.log(TAG, 'X shows no sort menu on the Following tab here; nothing to pick.'); return; }
      const labels = (S.latestLabels || []).map((l) => String(l).toLowerCase());
      const options = [...menu.querySelectorAll('[role="menuitem"], [role="menuitemradio"], [role="option"]')];
      const match = options.find((o) => labels.some((l) => (o.textContent || '').toLowerCase().includes(l)));
      if (match) {
        match.click();
        console.log(TAG, 'Picked "' + (match.textContent || '').trim().slice(0, 40) + '" in the Following sort menu.');
      } else {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
        console.log(TAG, 'The sort menu had no option matching', labels.join(', '));
      }
    } catch (e) {
      console.warn(TAG, 'Sort menu step failed:', e && e.message);
    } finally {
      state.sortDone = true;
      state.sorting = false;
    }
  }

  // ---------------------------------------------------------------- badge + settings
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
    .pill { background: #15202b; border: 1px solid #38444d; border-radius: 999px; padding: 4px 10px; cursor: pointer; box-shadow: 0 4px 14px rgba(0,0,0,.35); }
    .pill.off { opacity: .6; }
    .card { display: none; margin-bottom: 6px; background: #15202b; border: 1px solid #38444d; border-radius: 12px; padding: 8px 10px; width: 230px; }
    .open .card { display: block; }
    label { display: flex; align-items: center; gap: 6px; margin: 3px 0; }
    input[type=text] { width: 100%; box-sizing: border-box; background: #192734; color: #e7e9ea; border: 1px solid #38444d; border-radius: 6px; padding: 3px 5px; }
    .muted { color: #8b98a5; }
    button { background: #38444d; color: #e7e9ea; border: 0; border-radius: 999px; padding: 4px 10px; cursor: pointer; margin-top: 6px; }
  `;
  const ui = {};
  function buildBadge() {
    const host = h('div', { id: 'xactions-' + ID });
    const root = host.attachShadow({ mode: 'open' });
    root.append(h('style', { text: CSS }));
    const wrap = h('div', { class: 'wrap' });
    const checkbox = (key, text) => {
      const input = h('input', { type: 'checkbox' });
      input.checked = !!S[key];
      input.addEventListener('change', () => {
        S[key] = input.checked; saveSettings();
        if (key === 'sortLatest') state.sortDone = false;
        if (key === 'enabled') { state.manual = false; state.attempts = 0; }
        check2();
      });
      ui['chk_' + key] = input;
      return h('label', {}, [input, text]);
    };
    const label = h('input', { type: 'text' });
    label.value = S.followingLabel;
    label.addEventListener('change', () => { S.followingLabel = label.value.trim(); saveSettings(); check2(); });
    const card = h('div', { class: 'card' }, [
      checkbox('enabled', 'Keep Following selected'),
      checkbox('respectManualChoice', 'Respect a tab I pick myself'),
      checkbox('sortLatest', 'Pick "Recent" sort if offered'),
      h('div', { class: 'muted', text: 'Following tab text' }), label,
      ui.info = h('div', { class: 'muted' }),
      h('button', { text: 'Remove', onclick: () => api.destroy() }),
    ]);
    ui.pill = h('div', { class: 'pill', title: 'Click for settings', onclick: () => wrap.classList.toggle('open') });
    wrap.append(card, ui.pill);
    root.append(wrap);
    ui.host = host;
    document.body.appendChild(host);
    render();
  }
  function check2() { check(); render(); }
  function render() {
    if (!ui.pill) return;
    const paused = state.manual && S.respectManualChoice && location.pathname === '/home';
    ui.pill.textContent = !S.enabled ? '📌 Following lock: off' : paused ? '📌 Following lock: paused (your tab)' : `📌 Following lock · ${stats.switches} switch${stats.switches === 1 ? '' : 'es'}`;
    ui.pill.className = 'pill' + (S.enabled ? '' : ' off');
    if (ui.info) ui.info.textContent = `${stats.switches} switches since ${String(stats.since).slice(0, 10)}.`;
    for (const k of ['enabled', 'respectManualChoice', 'sortLatest']) if (ui['chk_' + k]) ui['chk_' + k].checked = !!S[k];
  }

  // ---------------------------------------------------------------- lifecycle
  let timer = 0;
  function schedule() {
    if (timer) return;
    timer = setTimeout(() => { timer = 0; check(); }, 200);
  }
  let observer = null;
  let interval = 0;
  const api = {
    on() { S.enabled = true; state.manual = false; state.attempts = 0; saveSettings(); check2(); console.log(TAG, 'On.'); },
    off() { S.enabled = false; saveSettings(); render(); console.log(TAG, 'Off.'); },
    start() { api.on(); },
    stop() { api.off(); },
    settings(patch) {
      if (patch && typeof patch === 'object') {
        for (const k of Object.keys(patch)) if (Object.prototype.hasOwnProperty.call(CONFIG, k)) S[k] = patch[k];
        if ('sortLatest' in patch) state.sortDone = false;
        saveSettings(); check2();
      }
      return JSON.parse(JSON.stringify(S));
    },
    data() { return { ...stats, manualChoice: state.manual }; },
    destroy() {
      if (observer) observer.disconnect();
      observer = null;
      clearInterval(interval);
      clearTimeout(timer);
      document.removeEventListener('click', onUserClick, true);
      if (ui.host) ui.host.remove();
      if (W.XActions[ID] === api) delete W.XActions[ID];
      console.log(TAG, 'Removed.');
    },
  };
  W.XActions[ID] = api;

  document.addEventListener('click', onUserClick, true);
  observer = new MutationObserver(schedule);
  observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-selected'] });
  interval = setInterval(check, 2000); // catches URL changes that bring no DOM change
  buildBadge();
  check();
  console.log(TAG, location.pathname === '/home' ? 'Keeping Home on Following.' : 'Loaded. It acts when you open x.com/home.');
})();
