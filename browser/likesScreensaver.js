// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🌌 Likes Screensaver
 * ============================================================
 *
 * @name        likesScreensaver.js
 * @description Collect the photos from your Likes or a List and play them as a full-screen
 *              slideshow with a slow Ken Burns pan, shuffle, and the author shown on hover.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com/USERNAME/likes, or a list page (x.com/i/lists/ID), or any timeline with photos
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. Press "Collect": the page scrolls by itself and gathers photo links
 *    until CONFIG.maxImages or the end of the timeline
 * 5. Press "Play" for the full-screen slideshow
 *    Esc exits, Right/Left arrows skip, Space pauses, S toggles shuffle.
 *    Move the mouse to see who posted the photo and a link to the post.
 *
 * Photos load straight from X's image server (pbs.twimg.com), the same
 * place the timeline loads them from. Read-only: no button on X is clicked.
 *
 * Console: XActions.likesScreensaver.collect() / .play() / .stop() / .images()
 *          / .export()
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * maxImages          stop collecting at this many photos
 * scrollDelay        ms to wait after each scroll while collecting
 * stallLimit         stop after this many scrolls with nothing new
 * intervalSec        seconds each photo stays on screen
 * fadeMs             crossfade length between photos
 * shuffle            random order (S toggles it during the show)
 * kenBurns           slow zoom and pan on each photo
 * fit                "contain" shows the whole photo, "cover" fills the screen
 * includeVideoThumbs also use the still frame of videos and GIFs
 * skipSensitive      leave out photos X marks as possibly sensitive
 */
(() => {
  'use strict';

  const CONFIG = {
    maxImages: 400,            // photos to collect at most
    scrollDelay: 1600,         // ms after each scroll
    stallLimit: 3,             // scrolls with nothing new before stopping
    intervalSec: 8,            // seconds per photo
    fadeMs: 1200,              // crossfade length
    shuffle: true,             // random order
    kenBurns: true,            // slow zoom and pan
    fit: 'contain',            // 'contain' or 'cover'
    includeVideoThumbs: false, // use video still frames too
    skipSensitive: false,      // drop posts marked sensitive
  };

  const ID = 'likesScreensaver';
  window.XActions = window.XActions || {};
  if (window.XActions[ID] && typeof window.XActions[ID].destroy === 'function') {
    try { window.XActions[ID].destroy(); } catch (e) { /* ignore */ }
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const jitter = (ms) => ms + Math.floor(Math.random() * ms * 0.4);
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

  /** key (image base url) -> {src, postUrl, handle, name, w, h} */
  const images = new Map();
  const state = { collecting: false, stop: false, rateLimited: false, playing: false, paused: false, order: [], pos: -1, timer: 0, captionTimer: 0 };

  // ---------------------------------------------------------------
  // GraphQL tap
  // ---------------------------------------------------------------
  const GQL = /\/i\/api\/graphql\/[^/?]+\/([A-Za-z0-9_]+)/;
  const tap = { fetch: null, open: null, send: null, ourFetch: null };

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
        if (GQL.test(url)) res.clone().json().then((json) => onPayload(json, res.status)).catch(() => { /* not JSON */ });
      } catch (e) { /* never break X */ }
      return res;
    };
    window.fetch = tap.ourFetch;
    XMLHttpRequest.prototype.open = function xactionsTapOpen(method, url, ...rest) {
      this.__xactionsUrl = String(url || '');
      return origOpen.call(this, method, url, ...rest);
    };
    XMLHttpRequest.prototype.send = function xactionsTapSend(...args) {
      if (this.__xactionsUrl && GQL.test(this.__xactionsUrl)) {
        this.addEventListener('load', () => {
          try { onPayload(JSON.parse(this.responseText), this.status); } catch (e) { /* not JSON */ }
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

  function collectTweetNodes(node, out, depth = 0) {
    if (!node || typeof node !== 'object' || depth > 80) return;
    if (Array.isArray(node)) { for (const n of node) collectTweetNodes(n, out, depth + 1); return; }
    if (typeof node.entryId === 'string' && /promoted/i.test(node.entryId)) return;
    if (node.promotedMetadata) return;
    const c = node.__typename === 'TweetWithVisibilityResults' ? node.tweet : node;
    if (c && c.rest_id && c.legacy && typeof c.legacy.full_text === 'string') { out.push(c); return; }
    for (const k of Object.keys(node)) collectTweetNodes(node[k], out, depth + 1);
  }

  function imageKey(src) {
    return String(src || '').replace(/\?.*$/, '').replace(/\.(jpg|jpeg|png|webp)$/i, '');
  }

  function largeUrl(src) {
    const clean = String(src || '').replace(/\?.*$/, '');
    if (/\.(jpg|jpeg|png|webp)$/i.test(clean)) return clean + '?name=large';
    return clean + '?format=jpg&name=large';
  }

  function addImage(img) {
    if (!/^https:\/\/pbs\.twimg\.com\//.test(img.src)) return false;
    const key = imageKey(img.src);
    if (images.has(key)) {
      // Prefer the response data (sizes, real name) over the DOM version
      if (img.fromResponse && !images.get(key).fromResponse) images.set(key, img);
      return false;
    }
    images.set(key, img);
    return true;
  }

  function onPayload(json, status) {
    if (status === 429) { state.rateLimited = true; return; }
    const nodes = [];
    try { collectTweetNodes(json, nodes); } catch (e) { return; }
    let added = 0;
    for (const raw of nodes) {
      try {
        const rtRes = raw.legacy.retweeted_status_result && raw.legacy.retweeted_status_result.result;
        const rt = rtRes && (rtRes.__typename === 'TweetWithVisibilityResults' ? rtRes.tweet : rtRes);
        const t = rt && rt.legacy ? rt : raw;
        const legacy = t.legacy || {};
        if (CONFIG.skipSensitive && legacy.possibly_sensitive) continue;
        const u = (t.core && t.core.user_results && t.core.user_results.result) || {};
        const handle = (u.core && u.core.screen_name) || (u.legacy && u.legacy.screen_name) || '';
        const name = (u.core && u.core.name) || (u.legacy && u.legacy.name) || handle;
        const media = (legacy.extended_entities && legacy.extended_entities.media) || [];
        for (const m of media) {
          if (m.type !== 'photo' && !CONFIG.includeVideoThumbs) continue;
          const size = (m.original_info) || {};
          if (addImage({
            src: m.media_url_https,
            postUrl: `https://x.com/${handle || 'i'}/status/${t.rest_id}`,
            handle,
            name,
            w: size.width || 0,
            h: size.height || 0,
            fromResponse: true,
          })) added++;
        }
      } catch (e) { /* skip */ }
    }
    if (added) updateCount();
  }

  function domSweep() {
    let added = 0;
    for (const a of document.querySelectorAll('article[data-testid="tweet"]')) {
      const timeEl = a.querySelector('time');
      const link = timeEl && timeEl.closest('a[href*="/status/"]');
      const m = link && (link.getAttribute('href') || '').match(/^\/([A-Za-z0-9_]+)\/status\/(\d+)/);
      if (!m) continue;
      const nameEl = a.querySelector('[data-testid="User-Name"]');
      const name = nameEl ? (nameEl.innerText || '').split('\n')[0].trim() : m[1];
      for (const img of a.querySelectorAll('[data-testid="tweetPhoto"] img')) {
        if (img.closest('div[role="link"]')) continue; // quoted post
        const src = img.getAttribute('src') || '';
        if (!/\/media\//.test(src) && !CONFIG.includeVideoThumbs) continue;
        if (addImage({ src: src.replace(/\?.*$/, ''), postUrl: `https://x.com/${m[1]}/status/${m[2]}`, handle: m[1], name, w: 0, h: 0, fromResponse: false })) added++;
      }
    }
    if (added) updateCount();
  }

  function rateLimitVisible() {
    for (const b of document.querySelectorAll('[role="button"], button')) {
      if ((b.textContent || '').trim() === 'Retry') return true;
    }
    const toast = document.querySelector('[data-testid="toast"]');
    return !!(toast && /rate limit|try again later/i.test(toast.textContent || ''));
  }

  async function collect() {
    if (state.collecting) return;
    state.collecting = true;
    state.stop = false;
    state.rateLimited = false;
    setStatus('Collecting photos...');
    domSweep();
    let stalls = 0;
    let lastHeight = 0;
    while (!state.stop && images.size < CONFIG.maxImages) {
      const before = images.size;
      window.scrollBy(0, Math.round(window.innerHeight * 0.9));
      await sleep(jitter(CONFIG.scrollDelay));
      domSweep();
      if (state.rateLimited || rateLimitVisible()) { setStatus('X shows a rate limit. Stopped; you can still play what was collected.'); break; }
      const height = document.documentElement.scrollHeight;
      stalls = images.size > before || height > lastHeight ? 0 : stalls + 1;
      lastHeight = height;
      if (stalls >= CONFIG.stallLimit) break;
    }
    state.collecting = false;
    if (!state.rateLimited) setStatus(`${images.size} photos ready. Press Play.`);
  }

  // ---------------------------------------------------------------
  // Slideshow
  // ---------------------------------------------------------------
  function shuffled(n) {
    const a = Array.from({ length: n }, (_, i) => i);
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  function list() {
    return Array.from(images.values());
  }

  function makeOrder() {
    const n = images.size;
    state.order = CONFIG.shuffle ? shuffled(n) : Array.from({ length: n }, (_, i) => i);
  }

  function kenBurnsFrames() {
    const r = (min, max) => min + Math.random() * (max - min);
    const dirX = Math.random() < 0.5 ? -1 : 1;
    const dirY = Math.random() < 0.5 ? -1 : 1;
    const s1 = r(1.0, 1.08);
    const s2 = r(1.15, 1.25);
    const zoomIn = Math.random() < 0.6;
    const a = `scale(${s1.toFixed(3)}) translate(${(dirX * r(0, 2)).toFixed(2)}%, ${(dirY * r(0, 2)).toFixed(2)}%)`;
    const b = `scale(${s2.toFixed(3)}) translate(${(-dirX * r(1.5, 4)).toFixed(2)}%, ${(-dirY * r(1, 3)).toFixed(2)}%)`;
    return zoomIn ? [{ transform: a }, { transform: b }] : [{ transform: b }, { transform: a }];
  }

  function loadInto(imgEl, src) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (ok) => { if (!done) { done = true; resolve(ok); } };
      imgEl.onload = () => finish(true);
      imgEl.onerror = () => finish(false);
      setTimeout(() => finish(false), 10000);
      imgEl.src = src;
    });
  }

  let front = 0; // which of the two layers is visible
  async function show(pos) {
    const all = list();
    if (!all.length || !state.playing) return;
    if (!state.order.length || state.order.length !== all.length) makeOrder();
    state.pos = ((pos % state.order.length) + state.order.length) % state.order.length;
    const item = all[state.order[state.pos]];
    const layer = ui.layers[1 - front];
    const ok = await loadInto(layer, largeUrl(item.src));
    if (!state.playing) return;
    if (!ok) { schedule(200); return; } // skip broken images quickly
    layer.getAnimations().forEach((an) => an.cancel());
    if (CONFIG.kenBurns) {
      layer.animate(kenBurnsFrames(), { duration: CONFIG.intervalSec * 1000 + CONFIG.fadeMs * 2, easing: 'linear', fill: 'forwards' });
    }
    layer.style.opacity = '1';
    ui.layers[front].style.opacity = '0';
    front = 1 - front;
    ui.capName.textContent = item.name || item.handle;
    ui.capHandle.textContent = item.handle ? `@${item.handle}` : '';
    ui.capLink.href = item.postUrl;
    ui.capCount.textContent = `${state.pos + 1} / ${state.order.length}${CONFIG.shuffle ? ' (shuffle)' : ''}`;
    // Preload the next one
    const nextItem = all[state.order[(state.pos + 1) % state.order.length]];
    if (nextItem) { const pre = new Image(); pre.src = largeUrl(nextItem.src); }
    schedule(CONFIG.intervalSec * 1000);
  }

  function schedule(ms) {
    clearTimeout(state.timer);
    if (state.paused || !state.playing) return;
    state.timer = setTimeout(() => show(state.pos + 1), ms);
  }

  function play() {
    if (!images.size) { setStatus('No photos yet. Press Collect first.'); return; }
    if (state.playing) return;
    state.playing = true;
    state.paused = false;
    makeOrder();
    ui.stage.style.display = 'block';
    ui.layers.forEach((l) => { l.style.opacity = '0'; l.style.objectFit = CONFIG.fit === 'cover' ? 'cover' : 'contain'; });
    const req = ui.stage.requestFullscreen ? ui.stage.requestFullscreen() : null;
    if (req && req.catch) req.catch(() => { /* full screen refused; the overlay still covers the page */ });
    document.addEventListener('keydown', onKey, true);
    show(0);
  }

  function stop() {
    if (!state.playing) return;
    state.playing = false;
    clearTimeout(state.timer);
    clearTimeout(state.captionTimer);
    document.removeEventListener('keydown', onKey, true);
    ui.stage.style.display = 'none';
    ui.layers.forEach((l) => { l.getAnimations().forEach((an) => an.cancel()); l.removeAttribute('src'); });
    if (document.fullscreenElement) document.exitFullscreen().catch(() => { /* ignore */ });
  }

  function togglePause() {
    state.paused = !state.paused;
    ui.layers.forEach((l) => l.getAnimations().forEach((an) => (state.paused ? an.pause() : an.play())));
    flashCaption(state.paused ? 'Paused' : '');
    if (!state.paused) schedule(CONFIG.intervalSec * 1000);
    else clearTimeout(state.timer);
  }

  function onKey(e) {
    if (!state.playing) return;
    const k = e.key;
    if (k === 'Escape') { e.preventDefault(); stop(); }
    else if (k === 'ArrowRight') { e.preventDefault(); show(state.pos + 1); }
    else if (k === 'ArrowLeft') { e.preventDefault(); show(state.pos - 1); }
    else if (k === ' ') { e.preventDefault(); togglePause(); }
    else if (k === 's' || k === 'S') {
      e.preventDefault();
      CONFIG.shuffle = !CONFIG.shuffle;
      const current = state.order[state.pos];
      makeOrder();
      state.pos = Math.max(0, state.order.indexOf(current));
      flashCaption(CONFIG.shuffle ? 'Shuffle on' : 'Shuffle off');
    } else { return; }
    e.stopPropagation();
  }

  function flashCaption(note) {
    ui.capNote.textContent = note || '';
    ui.caption.classList.add('show');
    ui.stage.classList.remove('hidecursor');
    clearTimeout(state.captionTimer);
    state.captionTimer = setTimeout(() => {
      ui.caption.classList.remove('show');
      ui.stage.classList.add('hidecursor');
    }, 2500);
  }

  function onFullscreenChange() {
    // Leaving full screen with the browser's own Esc ends the show too
    if (state.playing && !document.fullscreenElement && ui.wasFullscreen) stop();
    ui.wasFullscreen = !!document.fullscreenElement;
  }

  // ---------------------------------------------------------------
  // UI
  // ---------------------------------------------------------------
  const CSS = `
    :host{all:initial}
    .box{width:280px;background:#15202b;color:#e7e9ea;font:13px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;border:1px solid #38444d;border-radius:12px;box-shadow:0 8px 28px rgba(0,0,0,.45);overflow:hidden}
    .head{display:flex;align-items:center;gap:6px;padding:8px 10px;background:#1e2732;cursor:move;user-select:none}
    .title{flex:1;font-weight:700}
    .body{padding:10px;display:flex;flex-direction:column;gap:8px}
    .collapsed .body{display:none}
    button{font:inherit;background:#1d9bf0;color:#fff;border:0;border-radius:999px;padding:5px 12px;cursor:pointer}
    button.ghost{background:transparent;border:1px solid #536471;color:#e7e9ea}
    button.icon{background:transparent;color:#8b98a5;padding:0 6px}
    input[type=number]{font:inherit;width:56px;background:#0f1419;color:#e7e9ea;border:1px solid #38444d;border-radius:6px;padding:3px 5px}
    .row{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
    .muted{color:#8b98a5;font-size:12px}
    .big{font-size:22px;font-weight:700}
    label{display:flex;gap:4px;align-items:center}
    .stage{display:none;position:fixed;inset:0;background:#000;overflow:hidden;z-index:2147483647}
    .stage.hidecursor{cursor:none}
    .stage img{position:absolute;inset:0;width:100%;height:100%;opacity:0;transition:opacity var(--fade) ease-in-out;will-change:transform,opacity}
    .cap{position:absolute;left:24px;bottom:24px;padding:10px 14px;border-radius:12px;background:rgba(0,0,0,.6);color:#fff;font:14px/1.4 system-ui,sans-serif;opacity:0;transition:opacity .3s;display:flex;flex-direction:column;gap:2px;max-width:60vw}
    .cap.show{opacity:1}
    .cap .n{font-weight:700;font-size:16px}
    .cap a{color:#8ecdf8}
    .cap .h,.cap .c{color:#cfd9de;font-size:13px}
    .hint{position:absolute;right:24px;bottom:24px;color:#cfd9de;font:12px system-ui,sans-serif;opacity:0;transition:opacity .3s}
    .cap.show + .hint{opacity:.8}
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

  function buildUi() {
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;top:70px;right:16px;z-index:2147483646';
    const root = host.attachShadow({ mode: 'open' });
    root.append(el('style', { text: CSS }));
    const box = el('div', { class: 'box' });
    const head = el('div', { class: 'head' },
      el('span', { class: 'title', text: '🌌 Likes Screensaver' }),
      el('button', { class: 'icon', title: 'Collapse', text: '_', onclick: () => box.classList.toggle('collapsed') }),
      el('button', { class: 'icon', title: 'Close', text: 'x', onclick: () => destroy() }));
    ui.count = el('div', { class: 'big', text: '0' });
    ui.status = el('div', { class: 'muted', text: 'Press Collect, then Play.' });
    ui.interval = el('input', { type: 'number', min: '2', max: '120', value: String(CONFIG.intervalSec) });
    ui.interval.addEventListener('change', () => { CONFIG.intervalSec = Math.min(120, Math.max(2, Number(ui.interval.value) || 8)); });
    ui.shuffle = el('input', { type: 'checkbox' });
    ui.shuffle.checked = CONFIG.shuffle;
    ui.shuffle.addEventListener('change', () => { CONFIG.shuffle = ui.shuffle.checked; });
    const body = el('div', { class: 'body' },
      el('div', { class: 'row' }, ui.count, el('span', { class: 'muted', text: 'photos' })),
      ui.status,
      el('div', { class: 'row' },
        el('button', { class: 'ghost', text: 'Collect', onclick: () => collect() }),
        el('button', { class: 'ghost', text: 'Stop', onclick: () => { state.stop = true; } }),
        el('button', { text: 'Play', onclick: () => play() })),
      el('div', { class: 'row' },
        el('label', {}, el('span', { text: 'Seconds' }), ui.interval),
        el('label', {}, ui.shuffle, el('span', { text: 'Shuffle' })),
        el('button', { class: 'ghost', text: 'JSON', onclick: () => exportJson() })));
    box.append(head, body);

    // Full-screen stage
    ui.layers = [el('img', { alt: '' }), el('img', { alt: '' })];
    ui.capName = el('span', { class: 'n' });
    ui.capHandle = el('span', { class: 'h' });
    ui.capLink = el('a', { href: '#', target: '_blank', rel: 'noopener', text: 'Open post' });
    ui.capCount = el('span', { class: 'c' });
    ui.capNote = el('span', { class: 'c' });
    ui.caption = el('div', { class: 'cap' }, ui.capName, ui.capHandle, ui.capLink, ui.capCount, ui.capNote);
    ui.stage = el('div', { class: 'stage hidecursor' }, ...ui.layers, ui.caption,
      el('div', { class: 'hint', text: 'Esc exit · arrows skip · Space pause · S shuffle' }));
    ui.stage.style.setProperty('--fade', `${CONFIG.fadeMs}ms`);
    ui.stage.addEventListener('mousemove', () => flashCaption(state.paused ? 'Paused' : ''));
    ui.stage.addEventListener('click', (e) => { if (!e.target.closest('a')) togglePause(); });

    root.append(box, ui.stage);
    makeDraggable(host, head);
    document.body.append(host);
    ui.host = host;
  }

  function updateCount() {
    if (ui.count) ui.count.textContent = String(images.size);
  }
  function setStatus(text) {
    if (ui.status) ui.status.textContent = text;
  }

  function exportJson() {
    download(JSON.stringify({ page: location.href, exportedAt: new Date().toISOString(), images: list().map((i) => ({ url: largeUrl(i.src), post: i.postUrl, handle: i.handle, name: i.name, width: i.w, height: i.h })) }, null, 2),
      'json', 'application/json');
  }

  function destroy() {
    state.stop = true;
    stop();
    removeTap();
    document.removeEventListener('fullscreenchange', onFullscreenChange);
    if (ui.host) ui.host.remove();
  }

  installTap(onPayload);
  buildUi();
  domSweep();
  document.addEventListener('fullscreenchange', onFullscreenChange);

  window.XActions[ID] = {
    collect,
    start: collect,
    play,
    stop,
    destroy,
    images: () => list().map((i) => ({ ...i })),
    data: () => list().map((i) => ({ ...i })),
    export: exportJson,
    config: CONFIG,
  };
  console.log(`🌌 [${ID}] Ready. Press Collect, then Play.`);
})();
