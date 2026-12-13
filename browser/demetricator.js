// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🙈 Demetricator
 * ============================================================
 *
 * @name        demetricator.js
 * @description Hide the numbers on X: like, repost, reply, view, quote and bookmark counts on posts,
 *              and follower, following and post counts on profiles and hovercards, with the buttons still working.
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
 * 4. Counts disappear. The small panel bottom right switches each kind on or off.
 *    Settings are saved in this browser.
 *
 * Console:
 *   XActions.demetricator.off()        show the numbers again
 *   XActions.demetricator.on()         hide them again
 *   XActions.demetricator.toggle()     flip between the two
 *   XActions.demetricator.settings({ views: false })   keep view counts visible
 *   XActions.demetricator.destroy()    remove everything
 *
 * The numbers are hidden with CSS (visibility), so every button keeps its size
 * and still works. Screen readers still hear the counts in X's own labels.
 * Nothing is clicked and nothing on your account changes.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * replies, reposts, likes, quotes, bookmarks, views   counts on posts
 * followers, following                                counts on profiles and hovercards
 * postCount        the "12.3K posts" line at the top of a profile
 * revealOnHover    show a count while the pointer is over its button
 * enabled          master switch
 */
(() => {
  'use strict';

  const CONFIG = {
    replies: true,        // hide reply counts
    reposts: true,        // hide repost counts
    likes: true,          // hide like counts
    quotes: true,         // hide quote counts (post page)
    bookmarks: true,      // hide bookmark counts
    views: true,          // hide view counts
    followers: true,      // hide follower counts (profiles, hovercards)
    following: true,      // hide following counts (profiles, hovercards)
    postCount: true,      // hide "N posts" on profiles
    revealOnHover: false, // show a count while hovering its button
    enabled: true,        // master switch
  };

  const W = window;
  const ID = 'demetricator';
  const NS = 'xactions.' + ID + '.';
  const TAG = '🙈 [demetricator]';
  const ATTR = 'data-xa-demetric';
  const KINDS = ['replies', 'reposts', 'likes', 'quotes', 'bookmarks', 'views', 'followers', 'following', 'postCount'];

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

  // ---------------------------------------------------------------- page style
  // One global stylesheet: it has to reach X's own elements, so it cannot live in the shadow root.
  const style = document.createElement('style');
  style.id = 'xactions-demetricator-style';
  function renderStyle() {
    if (!S.enabled) { style.textContent = ''; return; }
    const on = KINDS.filter((k) => S[k]);
    if (!on.length) { style.textContent = ''; return; }
    const sel = on.map((k) => `[${ATTR}="${k}"]`).join(',');
    let css = `${sel}{visibility:hidden !important;}`;
    if (S.revealOnHover) {
      const hover = on.map((k) => `button:hover [${ATTR}="${k}"],a:hover [${ATTR}="${k}"],a:hover[${ATTR}="${k}"]`).join(',');
      css += `${hover}{visibility:visible !important;}`;
    }
    style.textContent = css;
  }

  // ---------------------------------------------------------------- marking
  const NUM = /^[\s\d.,\u00a0\u202f']*\d[\s\d.,\u00a0\u202f']*[KMBkmb万億亿]?\+?$/;
  const BUTTON_KIND = {
    reply: 'replies', retweet: 'reposts', unretweet: 'reposts',
    like: 'likes', unlike: 'likes', bookmark: 'bookmarks',
  };
  function mark(el, kind) {
    if (el && el.getAttribute(ATTR) !== kind) el.setAttribute(ATTR, kind);
  }
  function leafNumbers(root) {
    const out = [];
    for (const el of root.querySelectorAll('span, div')) {
      if (el.childElementCount === 0 && NUM.test(el.textContent || '')) out.push(el);
    }
    return out;
  }
  function markArticle(article) {
    // Action bar: X wraps each count in app-text-transition-container.
    for (const c of article.querySelectorAll('[role="group"] [data-testid="app-text-transition-container"]')) {
      const btn = c.closest('[data-testid]:not([data-testid="app-text-transition-container"])');
      const testid = btn ? btn.getAttribute('data-testid') : '';
      // A bookmarked post's button has a different test id; match it by pattern.
      const kind = BUTTON_KIND[testid] || (/bookmark/i.test(testid) ? 'bookmarks' : '');
      if (kind) mark(c, kind);
      else if (c.closest('a[href$="/analytics"]')) mark(c, 'views');
    }
    // Post page: "12 Reposts", "3 Quotes", "40 Likes", "2 Bookmarks" links.
    const links = { '/retweets': 'reposts', '/quotes': 'quotes', '/likes': 'likes', '/bookmarks': 'bookmarks' };
    for (const a of article.querySelectorAll('a[href*="/status/"]')) {
      const href = a.getAttribute('href') || '';
      for (const suffix of Object.keys(links)) {
        if (href.endsWith(suffix)) for (const n of leafNumbers(a)) mark(n, links[suffix]);
      }
    }
    // Post page: "45.1K Views" next to the timestamp.
    for (const n of leafNumbers(article)) {
      if (n.hasAttribute(ATTR) || n.closest('[data-testid="tweetText"]')) continue;
      let up = n.parentElement;
      for (let i = 0; i < 3 && up && up !== article; i++, up = up.parentElement) {
        if (/^\s*[\d.,\s\u00a0KMBkmb]+\s*Views?\s*$/i.test(up.textContent || '')) { mark(n, 'views'); break; }
      }
    }
  }
  function markProfiles(root) {
    const pairs = [
      ['a[href$="/following"]', 'following'],
      ['a[href$="/followers"]', 'followers'],
      ['a[href$="/verified_followers"]', 'followers'],
    ];
    for (const [sel, kind] of pairs) {
      for (const a of root.querySelectorAll(sel)) {
        if (a.closest('article')) continue;
        for (const n of leafNumbers(a)) mark(n, kind);
      }
    }
    // "12.3K posts" under the name in the sticky profile header.
    const col = root.querySelector('[data-testid="primaryColumn"]');
    if (col) {
      for (const el of col.querySelectorAll('h2 ~ div, h2 + div, [role="heading"] ~ div')) {
        if (el.childElementCount === 0 && /^\s*[\d.,\s\u00a0]+[KMBkmb]?\s+(?:posts?|photos? & videos?|likes?|replies)\s*$/i.test(el.textContent || '')) mark(el, 'postCount');
      }
    }
  }
  function scan() {
    if (!S.enabled) return;
    for (const article of document.querySelectorAll('article')) {
      try { markArticle(article); } catch (e) { /* skip odd posts */ }
    }
    try { markProfiles(document); } catch (e) { /* layout changed */ }
  }
  let timer = 0;
  function schedule() {
    if (timer) return;
    timer = setTimeout(() => { timer = 0; scan(); }, 100);
  }
  let observer = null;
  function observe() {
    if (observer) return;
    observer = new MutationObserver(schedule);
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  }
  function unmarkAll() {
    for (const el of document.querySelectorAll('[' + ATTR + ']')) el.removeAttribute(ATTR);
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
    .box { position: fixed; z-index: 2147483000; width: 220px; background: #15202b; color: #e7e9ea; border: 1px solid #38444d;
      border-radius: 12px; font: 12px/1.4 system-ui, sans-serif; box-shadow: 0 6px 24px rgba(0,0,0,.4); }
    .head { display: flex; align-items: center; gap: 6px; padding: 8px 10px; cursor: move; border-bottom: 1px solid #38444d; user-select: none; }
    .head b { flex: 1; font-size: 13px; }
    .head button { background: none; border: 0; color: #8b98a5; cursor: pointer; font-size: 14px; padding: 0 4px; }
    .body { padding: 8px 10px; columns: 2; }
    .collapsed .body { display: none; }
    label { display: flex; align-items: center; gap: 5px; margin: 2px 0; break-inside: avoid; }
    .on { color: #00ba7c; } .off { color: #f4212e; }
  `;
  const LABELS = {
    replies: 'Replies', reposts: 'Reposts', likes: 'Likes', quotes: 'Quotes', bookmarks: 'Bookmarks',
    views: 'Views', followers: 'Followers', following: 'Following', postCount: 'Post count', revealOnHover: 'Peek on hover',
  };
  const ui = { checks: {} };
  function buildPanel() {
    const host = h('div', { id: 'xactions-' + ID });
    const root = host.attachShadow({ mode: 'open' });
    root.append(h('style', { text: CSS }));
    const pos = lsGet('panelPos', { right: 12, bottom: 12 });
    const box = h('div', { class: 'box', style: `right:${Number(pos.right) || 12}px;bottom:${Number(pos.bottom) || 12}px;` });
    if (lsGet('collapsed', false)) box.classList.add('collapsed');
    ui.state = h('span');
    const master = h('input', { type: 'checkbox', title: 'Hide counts' });
    master.addEventListener('change', () => (master.checked ? api.on() : api.off()));
    ui.master = master;
    const head = h('div', { class: 'head' }, [
      master,
      h('b', { text: '🙈 Counts ' }, ui.state),
      h('button', { title: 'Collapse', text: '▾', onclick: () => { box.classList.toggle('collapsed'); lsSet('collapsed', box.classList.contains('collapsed')); } }),
      h('button', { title: 'Close (shows counts again)', text: '✕', onclick: () => api.destroy() }),
    ]);
    const body = h('div', { class: 'body' });
    for (const key of [...KINDS, 'revealOnHover']) {
      const input = h('input', { type: 'checkbox' });
      input.addEventListener('change', () => { S[key] = input.checked; saveSettings(); renderStyle(); });
      ui.checks[key] = input;
      body.append(h('label', {}, [input, LABELS[key]]));
    }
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
    renderPanel();
  }
  function renderPanel() {
    if (!ui.state) return;
    ui.state.textContent = S.enabled ? 'hidden' : 'shown';
    ui.state.className = S.enabled ? 'on' : 'off';
    ui.master.checked = !!S.enabled;
    for (const [k, input] of Object.entries(ui.checks)) input.checked = !!S[k];
  }

  const api = {
    on() { S.enabled = true; saveSettings(); scan(); renderStyle(); renderPanel(); console.log(TAG, 'Counts hidden.'); },
    off() { S.enabled = false; saveSettings(); renderStyle(); renderPanel(); console.log(TAG, 'Counts shown.'); },
    toggle() { return S.enabled ? api.off() : api.on(); },
    start() { api.on(); },
    stop() { api.off(); },
    settings(patch) {
      if (patch && typeof patch === 'object') {
        for (const k of Object.keys(patch)) if (Object.prototype.hasOwnProperty.call(CONFIG, k)) S[k] = patch[k];
        saveSettings(); scan(); renderStyle(); renderPanel();
      }
      return JSON.parse(JSON.stringify(S));
    },
    data() { return { settings: api.settings(), marked: document.querySelectorAll('[' + ATTR + ']').length }; },
    destroy() {
      if (observer) observer.disconnect();
      observer = null;
      clearTimeout(timer);
      style.remove();
      unmarkAll();
      if (ui.host) ui.host.remove();
      if (W.XActions[ID] === api) delete W.XActions[ID];
      console.log(TAG, 'Removed. Counts are back.');
    },
  };
  W.XActions[ID] = api;

  (document.head || document.documentElement).appendChild(style);
  renderStyle();
  buildPanel();
  observe();
  scan();
  console.log(TAG, S.enabled ? 'Counts hidden. Panel bottom right, or XActions.demetricator.toggle().' : 'Loaded with counts shown. XActions.demetricator.on() to hide.');
})();
