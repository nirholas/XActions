// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 📖 Auto Expand
 * ============================================================
 *
 * @name        autoExpand.js
 * @description Open "Show more" on long X posts as you scroll, optionally run "Translate post" too,
 *              and expand "Show additional replies" on a post page only when you ask.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com (any page with posts)
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. Scroll. Long posts open in place as they come near the screen.
 * 5. On a post page, click "Expand hidden replies" in the panel (bottom left)
 *    to open "Show additional replies" / "Show probable spam" sections.
 *
 * Console:
 *   XActions.autoExpand.expandReplies()   open hidden reply sections on this post page
 *   XActions.autoExpand.off() / on()
 *   XActions.autoExpand.settings({ translate: true })
 *   XActions.autoExpand.destroy()
 *
 * How long posts open: when X's "Show more" is a button it is clicked. When it is
 * a link to the post page (clicking would leave the timeline), the full text is
 * taken from the copy of the timeline data X already downloaded (note_tweet)
 * and shown in place as plain text; links in that text are not clickable.
 * Nothing on your account changes: these controls only reveal text.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * showMore          open long posts as they scroll into view
 * inlineFromData    when "Show more" is a link, show the full text from X's data instead
 * translate         also click "Translate post" on posts in other languages
 * translateLabels   button text for translation in your X language
 * replyLabels       button text patterns for hidden reply sections (used by expandReplies)
 * maxClicksPerMinute  safety cap on clicks
 * nearScreenPx      how far ahead of the screen to start expanding
 */
(() => {
  'use strict';

  const CONFIG = {
    showMore: true,            // open long posts while scrolling
    inlineFromData: true,      // use X's own full text when "Show more" is a link
    translate: false,          // click "Translate post" too
    translateLabels: ['Translate post', 'Translate'],                    // translate button text
    replyLabels: ['Show additional replies', 'Show probable spam', 'Show more replies'], // hidden replies buttons
    maxClicksPerMinute: 40,    // click cap
    nearScreenPx: 600,         // expand this far ahead of the visible area
    enabled: true,             // master switch
  };

  const W = window;
  const ID = 'autoExpand';
  const NS = 'xactions.' + ID + '.';
  const TAG = '📖 [autoExpand]';
  const ATTR = 'data-xa-autoexpand';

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
  const counts = { expanded: 0, inline: 0, translated: 0, replySections: 0 };

  // ---------------------------------------------------------------- click budget
  const clickTimes = [];
  function mayClick() {
    const now = Date.now();
    while (clickTimes.length && now - clickTimes[0] > 60000) clickTimes.shift();
    if (clickTimes.length >= Math.max(1, Number(S.maxClicksPerMinute) || 40)) return false;
    clickTimes.push(now);
    return true;
  }

  // ---------------------------------------------------------------- GraphQL tap (full text of long posts)
  const GQL = /\/i\/api\/graphql\//;
  const fullText = new Map(); // tweet id -> untruncated text
  const tap = { active: true };
  function harvest(node, depth) {
    if (!node || typeof node !== 'object' || depth > 50) return;
    if (Array.isArray(node)) { for (const n of node) harvest(n, depth + 1); return; }
    if (node.rest_id && node.note_tweet && node.note_tweet.note_tweet_results) {
      const r = node.note_tweet.note_tweet_results.result;
      if (r && r.text) {
        fullText.set(String(node.rest_id), r.text);
        if (fullText.size > 3000) fullText.delete(fullText.keys().next().value);
      }
    }
    for (const k in node) {
      const v = node[k];
      if (v && typeof v === 'object') harvest(v, depth + 1);
    }
  }
  function ingest(payload) {
    if (!tap.active) return;
    try { harvest(payload, 0); } catch (e) { return; }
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
      this.__xaAutoExpandUrl = String(url || '');
      return tap.origOpen.call(this, method, url, ...rest);
    };
    tap.xhrSend = function (...args) {
      if (tap.active && GQL.test(this.__xaAutoExpandUrl || '')) {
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

  // ---------------------------------------------------------------- expanding
  function idFromHref(href) {
    const m = String(href || '').match(/\/status\/(\d+)/);
    return m ? m[1] : '';
  }
  function tweetIdOf(article) {
    for (const a of article.querySelectorAll('a[href*="/status/"]')) {
      if (a.querySelector('time')) return idFromHref(a.getAttribute('href'));
    }
    return '';
  }
  function isLink(el) {
    const a = el.closest('a[href]');
    return !!(a && /\/status\/\d+/.test(a.getAttribute('href') || ''));
  }
  // X's React code owns the post text, so it is never edited: it is hidden and a
  // copy with the full text is placed right after it (same classes, so same font).
  const inlined = []; // [{ textEl, copy, a }] so destroy() can put X's text back
  function showInline(textEl, link, text) {
    const copy = document.createElement('div');
    copy.className = textEl.className;
    copy.setAttribute(ATTR + '-inline', '1');
    copy.setAttribute('lang', textEl.getAttribute('lang') || '');
    copy.setAttribute('dir', 'auto');
    copy.style.whiteSpace = 'pre-wrap';
    copy.textContent = text;
    textEl.style.display = 'none';
    textEl.after(copy);
    const a = link.closest('a') || link;
    a.style.display = 'none';
    inlined.push({ textEl, copy, a });
  }
  /** The post text a "Show more" belongs to: the last tweetText before it (quoted posts have their own). */
  function textBefore(article, more) {
    let found = null;
    for (const t of article.querySelectorAll('[data-testid="tweetText"]')) {
      if (t.compareDocumentPosition(more) & Node.DOCUMENT_POSITION_FOLLOWING) found = t;
    }
    return found;
  }
  function expandArticle(article) {
    if (!S.enabled) return;
    const id = tweetIdOf(article);
    const done = (article.getAttribute(ATTR) || '').split(',');
    if (S.showMore) {
      for (const more of article.querySelectorAll('[data-testid="tweet-text-show-more-link"]')) {
        if (more.getAttribute(ATTR + '-done')) continue;
        if (!isLink(more)) {
          if (!mayClick()) return;
          more.setAttribute(ATTR + '-done', '1');
          const btn = more.closest('button, [role="button"]') || more;
          btn.click();
          counts.expanded++;
        } else if (S.inlineFromData) {
          const textEl = textBefore(article, more);
          const linkEl = more.closest('a');
          const target = (linkEl && idFromHref(linkEl.getAttribute('href'))) || id;
          const text = fullText.get(target);
          if (textEl && text) {
            more.setAttribute(ATTR + '-done', '1');
            showInline(textEl, more, text);
            counts.inline++;
          }
        }
      }
    }
    if (S.translate && !done.includes('t')) {
      const labels = (S.translateLabels || []).map((l) => String(l).trim().toLowerCase()).filter(Boolean);
      for (const el of article.querySelectorAll('button, [role="button"]')) {
        const label = (el.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
        if (!labels.includes(label)) continue;
        if (!mayClick()) return;
        el.click();
        counts.translated++;
        article.setAttribute(ATTR, [...done, 't'].filter(Boolean).join(','));
        break;
      }
    }
    render();
  }

  // Only posts near the screen are expanded, so scrolling stays smooth.
  let io = null;
  const near = new Set();
  function ioCallback(entries) {
    for (const e of entries) {
      if (e.isIntersecting) { near.add(e.target); expandArticle(e.target); } else near.delete(e.target);
    }
  }
  function scan() {
    if (!S.enabled) return;
    for (const article of document.querySelectorAll('article[data-testid="tweet"]')) {
      if (!article.hasAttribute(ATTR + '-seen')) {
        article.setAttribute(ATTR + '-seen', '1');
        io.observe(article);
      } else if (near.has(article)) {
        if (!article.isConnected) { near.delete(article); continue; }
        expandArticle(article); // new "Show more" or translate button rendered later
      }
    }
  }

  let expanding = false;
  async function expandReplies(opts) {
    const rounds = Math.max(1, Math.min(20, Number(opts && opts.rounds) || 8));
    if (!/\/status\/\d+/.test(location.pathname)) { console.log(TAG, 'Open a post page first; hidden replies live there.'); return 0; }
    if (expanding) return 0;
    expanding = true;
    let opened = 0;
    try {
      const patterns = (S.replyLabels || []).map((l) => String(l).trim().toLowerCase()).filter(Boolean);
      for (let r = 0; r < rounds; r++) {
        const col = document.querySelector('[data-testid="primaryColumn"]') || document.body;
        const btns = [...col.querySelectorAll('button, [role="button"]')].filter((b) => {
          if (b.getAttribute(ATTR + '-done')) return false;
          const t = (b.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
          return patterns.some((p) => t.startsWith(p));
        });
        if (!btns.length) break;
        for (const btn of btns) {
          if (!mayClick()) { console.log(TAG, 'Click cap reached; try again in a minute.'); return opened; }
          btn.setAttribute(ATTR + '-done', '1');
          if (typeof btn.scrollIntoView === 'function') btn.scrollIntoView({ block: 'center' });
          btn.click();
          opened++;
          counts.replySections++;
          render();
          await sleep(900 + Math.random() * 600);
        }
        await sleep(1200);
      }
      console.log(TAG, opened ? `Opened ${opened} hidden reply section(s).` : 'No hidden reply sections on this page.');
      return opened;
    } finally {
      expanding = false;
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
    .box { position: fixed; z-index: 2147483000; width: 220px; background: #15202b; color: #e7e9ea; border: 1px solid #38444d;
      border-radius: 12px; font: 12px/1.4 system-ui, sans-serif; box-shadow: 0 6px 24px rgba(0,0,0,.4); }
    .head { display: flex; align-items: center; gap: 6px; padding: 8px 10px; cursor: move; border-bottom: 1px solid #38444d; user-select: none; }
    .head b { flex: 1; font-size: 13px; }
    .head button { background: none; border: 0; color: #8b98a5; cursor: pointer; font-size: 14px; padding: 0 4px; }
    .body { padding: 8px 10px; }
    .collapsed .body { display: none; }
    label { display: flex; align-items: center; gap: 6px; margin: 2px 0; }
    .muted { color: #8b98a5; margin-top: 4px; }
    .go { width: 100%; margin-top: 6px; background: #1d9bf0; color: #fff; border: 0; border-radius: 999px; padding: 5px 8px; cursor: pointer; }
  `;
  const ui = { checks: {} };
  function buildPanel() {
    const host = h('div', { id: 'xactions-' + ID });
    const root = host.attachShadow({ mode: 'open' });
    root.append(h('style', { text: CSS }));
    const pos = lsGet('panelPos', { left: 12, bottom: 12 });
    const box = h('div', { class: 'box', style: `left:${Number(pos.left) || 12}px;bottom:${Number(pos.bottom) || 12}px;` });
    if (lsGet('collapsed', false)) box.classList.add('collapsed');
    const master = h('input', { type: 'checkbox', title: 'On' });
    master.addEventListener('change', () => (master.checked ? api.on() : api.off()));
    ui.master = master;
    const head = h('div', { class: 'head' }, [
      master, h('b', { text: '📖 Auto Expand' }),
      h('button', { title: 'Collapse', text: '▾', onclick: () => { box.classList.toggle('collapsed'); lsSet('collapsed', box.classList.contains('collapsed')); } }),
      h('button', { title: 'Close', text: '✕', onclick: () => api.destroy() }),
    ]);
    const body = h('div', { class: 'body' });
    for (const [key, text] of [['showMore', 'Open long posts'], ['inlineFromData', 'Full text from X data'], ['translate', 'Translate posts']]) {
      const input = h('input', { type: 'checkbox' });
      input.checked = !!S[key];
      input.addEventListener('change', () => { S[key] = input.checked; saveSettings(); refresh(); });
      ui.checks[key] = input;
      body.append(h('label', {}, [input, text]));
    }
    ui.go = h('button', { class: 'go', text: 'Expand hidden replies', onclick: () => expandReplies() });
    ui.info = h('div', { class: 'muted' });
    body.append(ui.go, ui.info);
    box.append(head, body);
    root.append(box);
    head.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button, input')) return;
      const sx = e.clientX; const sy = e.clientY;
      const r = box.getBoundingClientRect();
      const move = (ev) => {
        box.style.left = Math.max(0, r.left + ev.clientX - sx) + 'px';
        box.style.bottom = Math.max(0, innerHeight - r.bottom - (ev.clientY - sy)) + 'px';
      };
      const up = () => {
        removeEventListener('pointermove', move);
        removeEventListener('pointerup', up);
        lsSet('panelPos', { left: parseInt(box.style.left, 10), bottom: parseInt(box.style.bottom, 10) });
      };
      addEventListener('pointermove', move);
      addEventListener('pointerup', up);
    });
    ui.host = host;
    document.body.appendChild(host);
    render();
  }
  function render() {
    if (!ui.info) return;
    ui.master.checked = !!S.enabled;
    for (const [k, input] of Object.entries(ui.checks)) input.checked = !!S[k];
    ui.go.disabled = !/\/status\/\d+/.test(location.pathname);
    ui.go.style.opacity = ui.go.disabled ? '0.5' : '1';
    ui.go.title = ui.go.disabled ? 'Open a post page first' : 'Open "Show additional replies" sections';
    ui.info.textContent = `Opened ${counts.expanded + counts.inline} long posts, translated ${counts.translated}, reply sections ${counts.replySections}.`;
  }

  // ---------------------------------------------------------------- lifecycle
  let timer = 0;
  function schedule() {
    if (timer) return;
    timer = setTimeout(() => { timer = 0; scan(); render(); }, 150);
  }
  function refresh() {
    for (const a of near) if (a.isConnected) expandArticle(a);
    render();
  }
  let observer = null;
  const api = {
    on() { S.enabled = true; saveSettings(); scan(); refresh(); console.log(TAG, 'On.'); },
    off() { S.enabled = false; saveSettings(); render(); console.log(TAG, 'Off. Posts already opened stay open.'); },
    start() { api.on(); },
    stop() { api.off(); },
    settings(patch) {
      if (patch && typeof patch === 'object') {
        for (const k of Object.keys(patch)) if (Object.prototype.hasOwnProperty.call(CONFIG, k)) S[k] = patch[k];
        saveSettings(); refresh();
      }
      return JSON.parse(JSON.stringify(S));
    },
    expandReplies,
    data() { return { ...counts, fullTextsKnown: fullText.size }; },
    destroy() {
      if (observer) observer.disconnect();
      if (io) io.disconnect();
      observer = null;
      clearTimeout(timer);
      removeTap();
      for (const { textEl, copy, a } of inlined) {
        copy.remove();
        textEl.style.display = '';
        a.style.display = '';
      }
      for (const el of document.querySelectorAll(`[${ATTR}], [${ATTR}-seen], [${ATTR}-done]`)) {
        el.removeAttribute(ATTR); el.removeAttribute(ATTR + '-seen'); el.removeAttribute(ATTR + '-done');
      }
      if (ui.host) ui.host.remove();
      if (W.XActions[ID] === api) delete W.XActions[ID];
      console.log(TAG, 'Removed.');
    },
  };
  W.XActions[ID] = api;

  installTap();
  io = new IntersectionObserver(ioCallback, { rootMargin: `${Math.max(0, Number(S.nearScreenPx) || 600)}px 0px` });
  observer = new MutationObserver(schedule);
  observer.observe(document.body, { childList: true, subtree: true });
  buildPanel();
  scan();
  console.log(TAG, 'Opening long posts as you scroll. Panel bottom left, or XActions.autoExpand.expandReplies().');
})();
