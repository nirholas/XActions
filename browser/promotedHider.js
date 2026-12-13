// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🚫 Promoted Hider
 * ============================================================
 *
 * @name        promotedHider.js
 * @description Hide promoted posts, "Who to follow", "Topics to follow" and Premium upsells on X,
 *              optionally the trending sidebar too, and count what was hidden.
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
 * 4. The panel bottom right shows what was hidden and lets you pick what to hide.
 *
 * Console:
 *   XActions.promotedHider.off()      show everything again
 *   XActions.promotedHider.on()       hide again
 *   XActions.promotedHider.settings({ trending: true })
 *   XActions.promotedHider.stats()    counts by kind (this session and all time)
 *   XActions.promotedHider.destroy()
 *
 * Promoted posts are found two ways: from the timeline data X downloads (entries
 * marked as promoted) and, for anything already on screen, from the "Ad" label.
 * X is not told anything: no ad is clicked or dismissed, nothing changes on your account.
 * Labels are matched in English by default; add your language's words in CONFIG.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * promoted        hide promoted posts in timelines, search and replies
 * whoToFollow     hide "Who to follow" modules in the timeline and sidebar
 * topics          hide "Topics to follow" modules
 * premium         hide "Subscribe to Premium" and verification upsells
 * trending        hide the trending / "What's happening" sidebar box
 * adLabels        the small label X puts on ads
 * moduleHeadings  headings of timeline modules hidden under whoToFollow/topics/premium
 * trendingHeadings headings of the sidebar trending box
 */
(() => {
  'use strict';

  const CONFIG = {
    promoted: true,      // hide promoted posts
    whoToFollow: true,   // hide "Who to follow"
    topics: true,        // hide "Topics to follow"
    premium: true,       // hide Premium upsells
    trending: false,     // hide the trending sidebar box
    adLabels: ['Ad', 'Promoted'],                                 // ad label text
    moduleHeadings: ['Who to follow', 'Topics to follow', 'Subscribe to Premium', 'Get Verified', 'Creators for you'], // timeline module headings
    trendingHeadings: ["What's happening", 'Trends for you', 'Trending now'], // sidebar trending headings
    enabled: true,       // master switch
  };

  const W = window;
  const ID = 'promotedHider';
  const NS = 'xactions.' + ID + '.';
  const TAG = '🚫 [promotedHider]';
  const ATTR = 'data-xa-promotedhider';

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

  const KINDS = ['promoted', 'whoToFollow', 'topics', 'premium', 'trending'];
  const session = Object.fromEntries(KINDS.map((k) => [k, 0]));
  const total = Object.assign(Object.fromEntries(KINDS.map((k) => [k, 0])), lsGet('totals', {}));
  // Count each ad id or module element once, even when the page is re-checked.
  const countedIds = new Set();
  const countedEls = new WeakSet();
  function bump(kind, key) {
    if (typeof key === 'string') {
      if (countedIds.has(key)) return;
      countedIds.add(key);
    } else if (key) {
      if (countedEls.has(key)) return;
      countedEls.add(key);
    }
    session[kind]++;
    total[kind]++;
    lsSet('totals', total);
    renderStats();
  }

  // ---------------------------------------------------------------- GraphQL tap
  const GQL = /\/i\/api\/graphql\//;
  const promotedIds = new Set();
  const tap = { active: true };
  function unwrap(r) {
    if (!r) return null;
    const t = r.__typename === 'TweetWithVisibilityResults' ? r.tweet : r;
    return t && t.rest_id ? t : null;
  }
  function walk(node, entryId, depth) {
    if (!node || typeof node !== 'object' || depth > 40) return;
    if (Array.isArray(node)) { for (const n of node) walk(n, entryId, depth + 1); return; }
    if (typeof node.entryId === 'string') entryId = node.entryId;
    if (node.tweet_results && node.tweet_results.result) {
      if (node.promotedMetadata || /promoted/i.test(entryId || '')) {
        const t = unwrap(node.tweet_results.result);
        if (t && !promotedIds.has(t.rest_id)) {
          promotedIds.add(t.rest_id);
          // A cell already checked before this response arrived gets checked again.
          for (const cell of document.querySelectorAll('[' + ATTR + '="' + t.rest_id.replace(/\D/g, '') + '"]')) cell.removeAttribute(ATTR);
        }
      }
      return;
    }
    for (const k in node) {
      const v = node[k];
      if (v && typeof v === 'object') walk(v, entryId, depth + 1);
    }
  }
  function ingest(payload) {
    if (!tap.active) return;
    try { walk(payload, '', 0); } catch (e) { return; }
    if (promotedIds.size > 3000) promotedIds.delete(promotedIds.values().next().value);
    schedule();
  }
  function installTap() {
    tap.origFetch = W.fetch;
    tap.fetch = function (...args) {
      const p = tap.origFetch.apply(this, args);
      try {
        const req = args[0];
        const url = typeof req === 'string' ? req : (req && req.url) || '';
        if (tap.active && GQL.test(url)) p.then((res) => res.clone().json()).then(ingest).catch(() => { /* not JSON */ });
      } catch (e) { /* never break the page's own fetch */ }
      return p;
    };
    W.fetch = tap.fetch;
    const XP = W.XMLHttpRequest && W.XMLHttpRequest.prototype;
    if (!XP) return;
    tap.origOpen = XP.open;
    tap.origSend = XP.send;
    tap.xhrOpen = function (method, url, ...rest) {
      this.__xaPromotedHiderUrl = String(url || '');
      return tap.origOpen.call(this, method, url, ...rest);
    };
    tap.xhrSend = function (...args) {
      if (tap.active && GQL.test(this.__xaPromotedHiderUrl || '')) {
        this.addEventListener('load', () => {
          try { ingest(JSON.parse(this.responseText)); } catch (e) { /* not JSON */ }
        });
      }
      return tap.origSend.apply(this, args);
    };
    XP.open = tap.xhrOpen;
    XP.send = tap.xhrSend;
  }
  function removeTap() {
    tap.active = false;
    if (W.fetch === tap.fetch) W.fetch = tap.origFetch;
    const XP = W.XMLHttpRequest && W.XMLHttpRequest.prototype;
    if (XP && XP.open === tap.xhrOpen) XP.open = tap.origOpen;
    if (XP && XP.send === tap.xhrSend) XP.send = tap.origSend;
  }

  // ---------------------------------------------------------------- detection
  const norm = (s) => String(s || '').replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();
  function tweetIdOf(article) {
    for (const a of article.querySelectorAll('a[href*="/status/"]')) {
      if (!a.querySelector('time')) continue;
      const m = (a.getAttribute('href') || '').match(/\/status\/(\d+)/);
      if (m) return m[1];
    }
    return '';
  }
  function hasAdLabel(article) {
    const labels = (S.adLabels || []).map(norm).filter(Boolean);
    if (!labels.length) return false;
    for (const el of article.querySelectorAll('span')) {
      if (el.childElementCount) continue;
      // Skip post text, quoted posts and links (a display name can be "Ad" too).
      if (el.closest('[data-testid="tweetText"], div[role="link"], a')) continue;
      if (labels.includes(norm(el.textContent))) return true;
    }
    return false;
  }
  function headingOf(cell) {
    const h = cell.querySelector('h2, [role="heading"]');
    return h ? norm(h.textContent) : '';
  }
  function moduleKind(heading) {
    if (!heading) return '';
    const known = (S.moduleHeadings || []).map(norm);
    if (!known.includes(heading)) return '';
    if (/topic/.test(heading)) return 'topics';
    if (/premium|verified|subscribe/.test(heading)) return 'premium';
    return 'whoToFollow';
  }

  const hidden = new Set(); // elements we set display:none on
  function hideEl(el, kind) {
    if (!el || el.getAttribute(ATTR + '-hidden')) return false;
    el.setAttribute(ATTR + '-hidden', kind);
    el.style.setProperty('display', 'none', 'important');
    hidden.add(el);
    return true;
  }
  function restoreAll() {
    for (const el of hidden) {
      el.style.removeProperty('display');
      el.removeAttribute(ATTR + '-hidden');
    }
    hidden.clear();
    for (const el of document.querySelectorAll('[' + ATTR + ']')) el.removeAttribute(ATTR);
  }
  // Hide the cell's content, not the cell, so X's virtual list keeps measuring it.
  function hideCell(cell, kind) {
    return hideEl(cell.firstElementChild || cell, kind);
  }

  function scanTimeline() {
    const cells = document.querySelectorAll('[data-testid="cellInnerDiv"]');
    let moduleOpen = ''; // kind of module whose follow-up cells we are hiding
    for (const cell of cells) {
      const article = cell.querySelector('article');
      if (article) {
        moduleOpen = '';
        const id = tweetIdOf(article) || 'x';
        if (cell.getAttribute(ATTR) === id) continue;
        cell.setAttribute(ATTR, id);
        if (S.promoted && (promotedIds.has(id) || hasAdLabel(article))) {
          if (hideCell(cell, 'promoted')) bump('promoted', id);
        }
        continue;
      }
      const heading = headingOf(cell);
      const kind = moduleKind(heading);
      if (kind) {
        moduleOpen = S[kind] ? kind : '';
        if (moduleOpen && hideCell(cell, kind)) bump(kind, cell);
        continue;
      }
      if (heading) { moduleOpen = ''; continue; }
      // Follow-up cells of an open module: user rows, "Show more", the spacer after it.
      if (moduleOpen) {
        const isRow = cell.querySelector('[data-testid="UserCell"], a[href^="/i/connect_people"], a[href^="/i/topics"], [data-testid="TopicCell"]');
        const isSpacer = !(cell.textContent || '').trim();
        if (isRow || isSpacer) { hideCell(cell, moduleOpen); if (isSpacer) moduleOpen = ''; continue; }
        moduleOpen = '';
      }
      if (S.premium && cell.querySelector('a[href*="premium_sign_up"], a[href^="/i/premium"], a[href*="/i/verified-choose"], [data-testid*="upsell" i]')) {
        if (hideCell(cell, 'premium')) bump('premium', cell);
      }
    }
  }

  function topBlock(el, column) {
    let node = el;
    while (node.parentElement && node.parentElement !== column && node.parentElement.childElementCount === 1) node = node.parentElement;
    return node;
  }
  function scanSidebar() {
    const column = document.querySelector('[data-testid="sidebarColumn"]');
    if (!column) return;
    const trendHeads = (S.trendingHeadings || []).map(norm);
    for (const sec of column.querySelectorAll('section, aside')) {
      if (sec.getAttribute(ATTR + '-hidden') || sec.closest('[' + ATTR + '-hidden]')) continue;
      const label = norm(sec.getAttribute('aria-label') || '');
      const heading = norm((sec.querySelector('h2, [role="heading"]') || {}).textContent || '');
      let kind = '';
      if (S.whoToFollow && (/who to follow/.test(label) || heading === 'who to follow')) kind = 'whoToFollow';
      else if (S.premium && (sec.querySelector('a[href*="premium_sign_up"], a[href^="/i/premium"]') || /premium/.test(heading))) kind = 'premium';
      else if (S.trending && (/trending|timeline: trend/.test(label) || trendHeads.includes(heading))) kind = 'trending';
      if (kind && hideEl(topBlock(sec, column), kind)) bump(kind, sec);
    }
  }

  function scan() {
    if (!S.enabled) return;
    try { scanTimeline(); } catch (e) { console.warn(TAG, 'Timeline scan failed:', e && e.message); }
    try { scanSidebar(); } catch (e) { console.warn(TAG, 'Sidebar scan failed:', e && e.message); }
  }
  let timer = 0;
  function schedule() {
    if (timer) return;
    timer = setTimeout(() => { timer = 0; scan(); }, 120);
  }
  let observer = null;
  function observe() {
    if (observer) return;
    observer = new MutationObserver(schedule);
    observer.observe(document.body, { childList: true, subtree: true });
  }
  function reapply() { restoreAll(); scan(); }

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
    .box { position: fixed; z-index: 2147483000; width: 230px; background: #15202b; color: #e7e9ea; border: 1px solid #38444d;
      border-radius: 12px; font: 12px/1.4 system-ui, sans-serif; box-shadow: 0 6px 24px rgba(0,0,0,.4); }
    .head { display: flex; align-items: center; gap: 6px; padding: 8px 10px; cursor: move; border-bottom: 1px solid #38444d; user-select: none; }
    .head b { flex: 1; font-size: 13px; }
    .head button { background: none; border: 0; color: #8b98a5; cursor: pointer; font-size: 14px; padding: 0 4px; }
    .body { padding: 8px 10px; }
    .collapsed .body { display: none; }
    label { display: flex; align-items: center; gap: 6px; margin: 2px 0; }
    label span { flex: 1; } label i { color: #8b98a5; font-style: normal; }
    .foot { color: #8b98a5; margin-top: 6px; }
  `;
  const LABELS = { promoted: 'Promoted posts', whoToFollow: 'Who to follow', topics: 'Topics to follow', premium: 'Premium upsells', trending: 'Trending sidebar' };
  const ui = { checks: {}, counts: {} };
  function buildPanel() {
    const host = h('div', { id: 'xactions-' + ID });
    const root = host.attachShadow({ mode: 'open' });
    root.append(h('style', { text: CSS }));
    const pos = lsGet('panelPos', { right: 12, bottom: 220 });
    const box = h('div', { class: 'box', style: `right:${Number(pos.right) || 12}px;bottom:${Number(pos.bottom) || 220}px;` });
    if (lsGet('collapsed', false)) box.classList.add('collapsed');
    const master = h('input', { type: 'checkbox', title: 'Hide' });
    master.addEventListener('change', () => (master.checked ? api.on() : api.off()));
    ui.master = master;
    ui.title = h('b', { text: '🚫 Promoted' });
    const head = h('div', { class: 'head' }, [
      master, ui.title,
      h('button', { title: 'Collapse', text: '▾', onclick: () => { box.classList.toggle('collapsed'); lsSet('collapsed', box.classList.contains('collapsed')); } }),
      h('button', { title: 'Close (shows everything again)', text: '✕', onclick: () => api.destroy() }),
    ]);
    const body = h('div', { class: 'body' });
    for (const k of KINDS) {
      const input = h('input', { type: 'checkbox' });
      input.checked = !!S[k];
      input.addEventListener('change', () => { S[k] = input.checked; saveSettings(); reapply(); });
      ui.checks[k] = input;
      ui.counts[k] = h('i');
      body.append(h('label', {}, [input, h('span', { text: LABELS[k] }), ui.counts[k]]));
    }
    ui.foot = h('div', { class: 'foot' });
    body.append(ui.foot);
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
    renderStats();
  }
  function renderStats() {
    if (!ui.foot) return;
    for (const k of KINDS) ui.counts[k].textContent = String(session[k]);
    const all = KINDS.reduce((s, k) => s + total[k], 0);
    const now = KINDS.reduce((s, k) => s + session[k], 0);
    ui.foot.textContent = `This session: ${now} hidden. All time: ${all}.`;
    ui.master.checked = !!S.enabled;
  }

  const api = {
    on() { S.enabled = true; saveSettings(); reapply(); renderStats(); console.log(TAG, 'Hiding.'); },
    off() { S.enabled = false; saveSettings(); restoreAll(); renderStats(); console.log(TAG, 'Off. Everything is visible.'); },
    start() { api.on(); },
    stop() { api.off(); },
    settings(patch) {
      if (patch && typeof patch === 'object') {
        for (const k of Object.keys(patch)) if (Object.prototype.hasOwnProperty.call(CONFIG, k)) S[k] = patch[k];
        saveSettings(); reapply();
        for (const k of KINDS) if (ui.checks[k]) ui.checks[k].checked = !!S[k];
        renderStats();
      }
      return JSON.parse(JSON.stringify(S));
    },
    stats() { return { session: { ...session }, allTime: { ...total }, promotedIdsSeen: promotedIds.size }; },
    data() { return api.stats(); },
    destroy() {
      if (observer) observer.disconnect();
      observer = null;
      clearTimeout(timer);
      removeTap();
      restoreAll();
      if (ui.host) ui.host.remove();
      if (W.XActions[ID] === api) delete W.XActions[ID];
      console.log(TAG, 'Removed. Page restored.');
    },
  };
  W.XActions[ID] = api;

  installTap();
  buildPanel();
  observe();
  scan();
  console.log(TAG, 'Running. Panel bottom right, or XActions.promotedHider.stats().');
})();
