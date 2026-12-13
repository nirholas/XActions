// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🖼️ Alt Text Audit
 * ============================================================
 *
 * @name        altTextAudit.js
 * @description List your own posts with images that have no alt text, with links, so you
 *              can find and fix them. Read-only: it never clicks an action button.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com (any page) while logged in
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. Click "Start" in the panel. The script opens your Media tab (or the source you
 *    set below) inside the app and scrolls it, reading the JSON X already downloads.
 * 5. Click "Export CSV" or "Export JSON" when it finishes.
 *
 * Console API: window.XActions.altTextAudit.start() / .stop() / .data() / .export('csv')
 *
 * Alt text is read from `ext_alt_text` on each photo and GIF in X's own responses.
 * Posts that were already on screen before you pasted the script are read from the
 * page as a fallback (English UI only: X labels a photo with no description "Image").
 * Videos are not counted, because X has no alt text field for them in the web app.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * username        Your handle without @. Leave empty to read it from the sidebar.
 * source          'media' (your Media tab, fastest), 'profile' (Posts tab) or
 *                 'replies' (Posts and replies tab).
 * includeGifs     Also flag animated GIFs with no alt text.
 * maxPosts        Stop after this many of your posts with media were checked.
 * scrollDelayMin  Shortest wait between scrolls, in ms.
 * scrollDelayMax  Longest wait between scrolls, in ms.
 * maxEmptyScrolls Stop after this many scrolls in a row bring nothing new.
 * responseTimeout How long to wait for X to answer after a scroll, in ms.
 */
(() => {
  'use strict';

  const CONFIG = {
    username: '',          // your handle without @, empty = read it from the sidebar
    source: 'media',       // 'media', 'profile' or 'replies'
    includeGifs: true,     // also flag GIFs with no alt text
    maxPosts: 3000,        // stop after this many posts with media were checked
    scrollDelayMin: 1500,  // ms, shortest wait between scrolls
    scrollDelayMax: 3200,  // ms, longest wait between scrolls
    maxEmptyScrolls: 4,    // stop after this many scrolls with nothing new
    responseTimeout: 8000, // ms to wait for X to answer after a scroll
  };

  const ID = 'altTextAudit';
  const TAG = '🖼️ [altTextAudit]';
  const OPS = { media: ['UserMedia'], profile: ['UserTweets'], replies: ['UserTweetsAndReplies'] };

  if (window.XActions && window.XActions[ID] && window.XActions[ID].running) {
    console.warn(TAG, 'Already running. Call window.XActions.altTextAudit.stop() first.');
    return;
  }

  // ---------------------------------------------------------------- helpers
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const jitter = (a, b) => Math.floor(a + Math.random() * Math.max(0, b - a));
  const HANDLE_RE = /^[A-Za-z0-9_]{1,15}$/;
  const toIso = (v) => { const t = v ? Date.parse(v) : NaN; return Number.isFinite(t) ? new Date(t).toISOString() : ''; };
  const today = () => new Date().toISOString().slice(0, 10);

  function csvCell(v) {
    let s = v === null || v === undefined ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }
  function toCsv(headers, rows) {
    return [headers.map(csvCell).join(','), ...rows.map((r) => headers.map((h) => csvCell(r[h])).join(','))].join('\r\n');
  }
  function download(content, ext, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `xactions-${ID}-${today()}.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
  function myHandle() {
    if (CONFIG.username) return CONFIG.username.replace(/^@/, '');
    const a = document.querySelector('[data-testid="AppTabBar_Profile_Link"]');
    const m = a && (a.getAttribute('href') || '').match(/^\/([A-Za-z0-9_]{1,15})$/);
    return m ? m[1] : '';
  }

  // ---------------------------------------------------------------- state
  const state = {
    running: false,
    stop: false,
    saw429: false,
    lastOpAt: {},
    me: '',
    checked: new Map(),  // id -> post with media (own posts only)
    flagged: new Map(),  // id -> flagged row
    newCount: 0,
  };

  // ---------------------------------------------------------------- GraphQL tap
  const GQL = /\/i\/api\/graphql\/[^/?]+\/([A-Za-z0-9_]+)/;
  const origFetch = window.fetch;
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  let tapped = false;

  function installTap() {
    if (tapped) return;
    tapped = true;
    window.fetch = async function xaFetch(...args) {
      const res = await origFetch.apply(this, args);
      try {
        const url = String((args[0] && args[0].url) || args[0] || '');
        const m = url.match(GQL);
        if (m) {
          if (res.status === 429) state.saw429 = true;
          res.clone().json().then((p) => handlePayload(m[1], p)).catch(() => { /* not JSON */ });
        }
      } catch (e) { /* never break the page */ }
      return res;
    };
    XMLHttpRequest.prototype.open = function xaOpen(method, url, ...rest) {
      this.__xaUrl = String(url);
      return origOpen.call(this, method, url, ...rest);
    };
    XMLHttpRequest.prototype.send = function xaSend(...args) {
      const m = this.__xaUrl && this.__xaUrl.match(GQL);
      if (m) {
        this.addEventListener('load', () => {
          if (this.status === 429) state.saw429 = true;
          try { handlePayload(m[1], JSON.parse(this.responseText)); } catch (e) { /* not JSON */ }
        });
      }
      return origSend.apply(this, args);
    };
  }
  function removeTap() {
    if (!tapped) return;
    if (window.fetch.name === 'xaFetch') window.fetch = origFetch;
    XMLHttpRequest.prototype.open = origOpen;
    XMLHttpRequest.prototype.send = origSend;
    tapped = false;
  }

  function collectTweetNodes(node, out) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const n of node) collectTweetNodes(n, out); return; }
    if (typeof node.entryId === 'string' && node.entryId.includes('promoted')) return;
    const c = node.__typename === 'TweetWithVisibilityResults' ? node.tweet : node;
    if (c && c.rest_id && c.legacy && typeof c.legacy.full_text === 'string') { out.push(c); return; }
    for (const k of Object.keys(node)) collectTweetNodes(node[k], out);
  }
  function authorHandle(raw) {
    const u = raw.core && raw.core.user_results && raw.core.user_results.result;
    if (!u) return '';
    return (u.core && u.core.screen_name) || (u.legacy && u.legacy.screen_name) || '';
  }
  function parseTweet(raw) {
    const L = raw.legacy || {};
    const note = raw.note_tweet && raw.note_tweet.note_tweet_results && raw.note_tweet.note_tweet_results.result &&
      raw.note_tweet.note_tweet_results.result.text;
    const media = ((L.extended_entities && L.extended_entities.media) || (L.entities && L.entities.media) || [])
      .map((m) => ({ type: m.type, url: m.media_url_https || '', alt: typeof m.ext_alt_text === 'string' ? m.ext_alt_text.trim() : '' }));
    const handle = authorHandle(raw);
    return {
      id: String(raw.rest_id),
      handle,
      text: note || L.full_text || '',
      createdAt: toIso(L.created_at),
      isRetweet: !!L.retweeted_status_result,
      media,
      url: `https://x.com/${HANDLE_RE.test(handle) ? handle : 'i'}/status/${raw.rest_id}`,
      source: 'response',
    };
  }

  function handlePayload(op, payload) {
    state.lastOpAt[op] = Date.now();
    const nodes = [];
    try { collectTweetNodes(payload, nodes); } catch (e) { return; }
    for (const raw of nodes) {
      try { consider(parseTweet(raw)); } catch (e) { /* skip malformed node */ }
    }
  }

  function consider(t) {
    if (!state.running || !t.id) return;
    if (!state.me || t.handle.toLowerCase() !== state.me.toLowerCase()) return;
    if (t.isRetweet || t.media.length === 0) return;
    const prev = state.checked.get(t.id);
    if (prev && prev.source === 'response') return;
    state.checked.set(t.id, t);
    if (!prev) state.newCount++;
    const audited = t.media.filter((m) => m.type === 'photo' || (CONFIG.includeGifs && m.type === 'animated_gif'));
    const missing = audited.filter((m) => !m.alt);
    if (missing.length) {
      const row = {
        id: t.id,
        url: t.url,
        date: t.createdAt,
        images: audited.length,
        missingAlt: missing.length,
        types: missing.map((m) => m.type).join(' '),
        text: t.text.replace(/\s+/g, ' ').slice(0, 280),
        source: t.source,
      };
      state.flagged.set(t.id, row);
      ui.addRow(row);
    } else if (state.flagged.has(t.id)) {
      state.flagged.delete(t.id);
      ui.rerender();
    }
    ui.counts();
  }

  // Posts rendered before the tap was installed: read what the page shows.
  function domSweep() {
    for (const art of document.querySelectorAll('article[data-testid="tweet"]')) {
      const link = art.querySelector('a[href*="/status/"] time') && art.querySelector('a[href*="/status/"] time').closest('a');
      const m = link && (link.getAttribute('href') || '').match(/^\/([A-Za-z0-9_]{1,15})\/status\/(\d+)/);
      if (!m) continue;
      const [, handle, id] = m;
      if (state.checked.has(id)) continue;
      if (art.querySelector('[data-testid="socialContext"] a')) continue; // a repost
      const imgs = [...art.querySelectorAll('[data-testid="tweetPhoto"] img')];
      if (!imgs.length) continue;
      const textEl = art.querySelector('[data-testid="tweetText"]');
      const timeEl = art.querySelector('time');
      consider({
        id,
        handle,
        text: textEl ? textEl.innerText : '',
        createdAt: timeEl ? toIso(timeEl.getAttribute('datetime')) : '',
        isRetweet: false,
        media: imgs.map((img) => ({ type: 'photo', url: img.src, alt: img.alt === 'Image' ? '' : img.alt })),
        url: `https://x.com/${handle}/status/${id}`,
        source: 'dom',
      });
    }
  }

  // ---------------------------------------------------------------- navigation
  function goTo(path) {
    history.pushState({}, '', path);
    window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
  }
  async function waitForOp(ops, since, timeout) {
    const end = Date.now() + timeout;
    while (Date.now() < end && !state.stop) {
      if (ops.some((op) => (state.lastOpAt[op] || 0) > since)) return true;
      await sleep(250);
    }
    return false;
  }
  function rateLimited() {
    if (state.saw429) return true;
    const toast = document.querySelector('[data-testid="toast"], [role="alert"]');
    if (toast && /rate limit|try again later|too many requests/i.test(toast.textContent || '')) return true;
    const col = document.querySelector('[data-testid="primaryColumn"]');
    return !!col && [...col.querySelectorAll('button, [role="button"]')].some((b) => /^\s*retry\s*$/i.test(b.textContent || ''));
  }

  // ---------------------------------------------------------------- run
  async function start() {
    if (state.running) return;
    state.me = myHandle();
    if (!HANDLE_RE.test(state.me)) {
      ui.status('Could not find your handle. Set CONFIG.username and paste again.');
      console.error(TAG, 'Could not find your handle. Set CONFIG.username.');
      return;
    }
    const ops = OPS[CONFIG.source] || OPS.media;
    const path = CONFIG.source === 'profile' ? `/${state.me}` : CONFIG.source === 'replies' ? `/${state.me}/with_replies` : `/${state.me}/media`;
    state.running = true;
    state.stop = false;
    state.saw429 = false;
    api.running = true;
    installTap();
    ui.status(`Opening ${path} ...`);
    console.log(TAG, `Scanning @${state.me} via ${path}`);

    const t0 = Date.now();
    if (location.pathname !== path) goTo(path);
    await waitForOp(ops, t0, CONFIG.responseTimeout);
    await sleep(1200);
    domSweep();

    let empty = 0;
    while (!state.stop && empty < CONFIG.maxEmptyScrolls && state.checked.size < CONFIG.maxPosts) {
      if (rateLimited()) {
        ui.status('X is rate limiting. Stopped with partial results; try again in 15 minutes.');
        console.warn(TAG, 'Rate limit seen, stopping.');
        break;
      }
      const before = state.newCount;
      const since = Date.now();
      window.scrollTo(0, document.body.scrollHeight);
      await waitForOp(ops, since, CONFIG.responseTimeout);
      await sleep(jitter(CONFIG.scrollDelayMin, CONFIG.scrollDelayMax));
      domSweep();
      empty = state.newCount === before ? empty + 1 : 0;
      ui.status(`Scanning... ${state.checked.size} posts with media checked`);
    }
    finish();
  }

  function finish() {
    state.running = false;
    api.running = false;
    removeTap();
    const msg = `Done. ${state.checked.size} posts with media checked, ${state.flagged.size} missing alt text.`;
    ui.status(msg);
    console.log(TAG, msg);
    if (state.flagged.size) console.table([...state.flagged.values()].map((r) => ({ date: r.date, missing: r.missingAlt, url: r.url })));
  }

  function stop() {
    state.stop = true;
    ui.status('Stopping...');
  }

  function data() {
    return { me: state.me, checked: state.checked.size, flagged: [...state.flagged.values()], generatedAt: new Date().toISOString() };
  }
  function exportData(fmt = 'json') {
    const rows = [...state.flagged.values()];
    if (fmt === 'csv') {
      download(toCsv(['date', 'url', 'images', 'missingAlt', 'types', 'text', 'source', 'id'], rows), 'csv', 'text/csv');
    } else {
      download(JSON.stringify(data(), null, 2), 'json', 'application/json');
    }
  }

  // ---------------------------------------------------------------- panel (Shadow DOM, textContent only)
  const ui = (() => {
    const host = document.createElement('div');
    host.id = 'xactions-' + ID;
    host.style.cssText = 'position:fixed;top:12px;right:12px;z-index:2147483647;';
    const root = host.attachShadow({ mode: 'open' });
    const css = document.createElement('style');
    css.textContent = `
      .box{width:360px;max-height:70vh;display:flex;flex-direction:column;background:#0f1419;color:#e7e9ea;
        font:13px/1.4 system-ui,sans-serif;border:1px solid #2f3336;border-radius:12px;box-shadow:0 8px 28px rgba(0,0,0,.5)}
      .hd{display:flex;align-items:center;justify-content:space-between;padding:10px 12px;border-bottom:1px solid #2f3336;cursor:move}
      .hd b{font-size:14px}
      .x{background:none;border:0;color:#71767b;font-size:16px;cursor:pointer}
      .st{padding:8px 12px;color:#71767b}
      .ct{padding:0 12px 8px;color:#e7e9ea}
      .bt{display:flex;flex-wrap:wrap;gap:6px;padding:0 12px 10px}
      button.b{background:#1d9bf0;color:#fff;border:0;border-radius:999px;padding:6px 12px;font-weight:600;cursor:pointer}
      button.s{background:#2f3336}
      .ls{overflow:auto;border-top:1px solid #2f3336}
      .row{padding:8px 12px;border-bottom:1px solid #16181c}
      .row a{color:#1d9bf0;text-decoration:none}
      .mt{color:#71767b;font-size:12px}
      .tx{white-space:pre-wrap;word-break:break-word}`;
    const box = document.createElement('div');
    box.className = 'box';
    const hd = document.createElement('div');
    hd.className = 'hd';
    const title = document.createElement('b');
    title.textContent = '🖼️ Alt Text Audit';
    const close = document.createElement('button');
    close.className = 'x';
    close.textContent = '✕';
    close.title = 'Close panel';
    hd.append(title, close);
    const st = document.createElement('div');
    st.className = 'st';
    st.textContent = 'Ready. Click Start.';
    const ct = document.createElement('div');
    ct.className = 'ct';
    const bt = document.createElement('div');
    bt.className = 'bt';
    const mk = (label, fn, cls = 'b') => { const b = document.createElement('button'); b.className = cls; b.textContent = label; b.addEventListener('click', fn); bt.appendChild(b); return b; };
    mk('Start', () => start());
    mk('Stop', () => stop(), 'b s');
    mk('Export CSV', () => exportData('csv'), 'b s');
    mk('Export JSON', () => exportData('json'), 'b s');
    const ls = document.createElement('div');
    ls.className = 'ls';
    box.append(hd, st, ct, bt, ls);
    root.append(css, box);
    document.body.appendChild(host);

    close.addEventListener('click', () => { stop(); host.remove(); });
    let drag = null;
    hd.addEventListener('mousedown', (e) => { drag = { x: e.clientX - host.offsetLeft, y: e.clientY - host.offsetTop }; });
    window.addEventListener('mousemove', (e) => { if (drag) { host.style.left = (e.clientX - drag.x) + 'px'; host.style.top = (e.clientY - drag.y) + 'px'; host.style.right = 'auto'; } });
    window.addEventListener('mouseup', () => { drag = null; });

    function rowEl(r) {
      const d = document.createElement('div');
      d.className = 'row';
      const meta = document.createElement('div');
      meta.className = 'mt';
      meta.textContent = `${r.date ? r.date.slice(0, 10) : 'no date'} · ${r.missingAlt} of ${r.images} without alt text`;
      const tx = document.createElement('div');
      tx.className = 'tx';
      tx.textContent = r.text ? r.text.slice(0, 140) : '(no text)';
      const a = document.createElement('a');
      a.href = r.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = 'Open post';
      d.append(meta, tx, a);
      return d;
    }
    return {
      status(s) { st.textContent = s; },
      counts() { ct.textContent = `Checked: ${state.checked.size} · Missing alt text: ${state.flagged.size}`; },
      addRow(r) { if (ls.childElementCount < 300) ls.prepend(rowEl(r)); },
      rerender() { ls.textContent = ''; [...state.flagged.values()].slice(-300).forEach((r) => ls.prepend(rowEl(r))); },
    };
  })();

  const api = { running: false, start, stop, data, export: exportData };
  window.XActions = window.XActions || {};
  window.XActions[ID] = api;
  console.log(TAG, 'Loaded. Click Start in the panel, or run window.XActions.altTextAudit.start().');
})();
