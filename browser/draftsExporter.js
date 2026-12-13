// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 📝 Drafts Exporter
 * ============================================================
 *
 * @name        draftsExporter.js
 * @description Back up your unsent drafts and scheduled posts from the compose dialog as JSON
 *              and Markdown, without changing or sending anything.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com/compose/post/unsent/drafts
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. Press "Start" in the panel. The script opens the Drafts and Scheduled tabs of
 *    the dialog by in-app navigation (no clicks, no reload), reads X's own
 *    FetchDraftTweets and FetchScheduledTweets responses, scrolls the list to load
 *    more, and also reads the visible list as a fallback.
 * 5. Export JSON or Markdown. The last result is kept in localStorage.
 *
 * Read-only: nothing is edited, deleted or sent. The JSON export keeps X's raw
 * draft object under `raw` so nothing is lost.
 *
 * Limits: X may rename these operations at any time. Items read from the page
 * (source "dom") are approximate: the list can shorten long text and only shows
 * the time as printed.
 *
 * Console API: window.XActions.draftsExporter.start() / .data() / .export('json'|'markdown')
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 *
 * responseTimeoutMs  How long to wait for X to answer after opening a tab.
 * scrollRounds       Max scrolls inside the dialog list per tab.
 * scrollDelayMs      Wait between those scrolls.
 * stallScrolls       Stop scrolling a tab after this many scrolls bring nothing new.
 * includeRaw         Keep X's raw draft object in the JSON export.
 * returnWhenDone     Navigate back to the page you started on at the end.
 */
(() => {
  'use strict';

  const ID = 'draftsExporter';
  const TAG = '📝 [XActions draftsExporter]';

  const CONFIG = {
    responseTimeoutMs: 15000, // wait for X's response per tab
    scrollRounds: 20,         // max scrolls in the dialog list per tab
    scrollDelayMs: 1500,      // ms between scrolls
    stallScrolls: 3,          // empty scrolls before moving on
    includeRaw: true,         // keep X's raw object in the JSON export
    returnWhenDone: true,     // go back to the start page at the end
  };

  window.XActions = window.XActions || {};
  if (window.XActions[ID] && typeof window.XActions[ID].destroy === 'function') {
    try { window.XActions[ID].destroy(); } catch (e) { console.warn(TAG, 'old instance', e); }
  }

  // ---------------------------------------------------------------
  // Small helpers
  // ---------------------------------------------------------------
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const jitter = (base, spread) => base + Math.floor(Math.random() * spread);
  const todayStamp = () => new Date().toISOString().slice(0, 10);
  const log = (...args) => { console.log(TAG, ...args); uiLog(args.join(' ')); };

  function hashText(s) {
    let h = 5381;
    const str = String(s || '');
    for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36);
  }

  function toIso(v) {
    if (v == null || v === '') return null;
    if (typeof v === 'number' || /^\d+$/.test(String(v))) {
      const n = Number(v);
      const d = new Date(n < 1e12 ? n * 1000 : n);
      return Number.isNaN(d.getTime()) ? null : d.toISOString();
    }
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }

  function download(content, ext, mime) {
    const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `xactions-${ID}-${todayStamp()}.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  function saveLocal(key, value) {
    try {
      const json = JSON.stringify(value);
      if (json.length > 2000000) return false;
      localStorage.setItem(`xactions.${ID}.${key}`, json);
      return true;
    } catch (e) {
      return false; // QuotaExceededError or storage blocked
    }
  }

  function loadLocal(key, fallback) {
    try {
      const raw = localStorage.getItem(`xactions.${ID}.${key}`);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) {
      return fallback;
    }
  }

  // ---------------------------------------------------------------
  // GraphQL tap: read the responses X's own page downloads
  // ---------------------------------------------------------------
  const OP_RE = /\/i\/api\/graphql\/[^/?]+\/([A-Za-z0-9_]+)/;
  const tap = { active: false, listeners: new Set(), last429: 0 };

  function tapEmit(url, status, json) {
    const m = String(url || '').match(OP_RE);
    const op = m ? m[1] : '';
    if (status === 429) tap.last429 = Date.now();
    for (const fn of Array.from(tap.listeners)) {
      try { fn({ op, url: String(url), status, json }); } catch (e) { console.warn(TAG, 'listener error', e); }
    }
  }

  function installTap() {
    if (tap.active) return;
    tap.active = true;
    const origFetch = window.fetch;
    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;
    tap.origFetch = origFetch;
    tap.origOpen = origOpen;
    tap.origSend = origSend;
    tap.fetchWrapper = async function (...args) {
      const res = await origFetch.apply(this, args);
      try {
        const url = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) || '';
        if (tap.active && OP_RE.test(url)) {
          const status = res.status;
          res.clone().json().then((json) => tapEmit(url, status, json), () => tapEmit(url, status, null));
        }
      } catch (e) { /* never break X's own request */ }
      return res;
    };
    tap.openWrapper = function (method, url, ...rest) {
      this.__xactionsUrl = url;
      return origOpen.call(this, method, url, ...rest);
    };
    tap.sendWrapper = function (...args) {
      const url = String(this.__xactionsUrl || '');
      if (tap.active && OP_RE.test(url)) {
        this.addEventListener('load', () => {
          let json;
          try { json = this.responseType === 'json' ? this.response : JSON.parse(this.responseText); } catch (e) { json = null; }
          tapEmit(url, this.status, json);
        });
      }
      return origSend.apply(this, args);
    };
    window.fetch = tap.fetchWrapper;
    XMLHttpRequest.prototype.open = tap.openWrapper;
    XMLHttpRequest.prototype.send = tap.sendWrapper;
  }

  function removeTap() {
    tap.active = false;
    if (window.fetch === tap.fetchWrapper) window.fetch = tap.origFetch;
    if (XMLHttpRequest.prototype.open === tap.openWrapper) XMLHttpRequest.prototype.open = tap.origOpen;
    if (XMLHttpRequest.prototype.send === tap.sendWrapper) XMLHttpRequest.prototype.send = tap.origSend;
    tap.listeners.clear();
  }

  /** Resolve with the next response whose op passes `test`, or null after the timeout. */
  function waitForResponse(test, timeoutMs) {
    return new Promise((resolve) => {
      let timer = null;
      const fn = (r) => {
        if (!test(r.op)) return;
        tap.listeners.delete(fn);
        clearTimeout(timer);
        resolve(r);
      };
      tap.listeners.add(fn);
      timer = setTimeout(() => { tap.listeners.delete(fn); resolve(null); }, timeoutMs);
    });
  }

  /** Change the route inside X's single-page app, the way a link click does. */
  function spaNavigate(path) {
    history.pushState({}, '', path);
    window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
  }

  // ---------------------------------------------------------------
  // Parsers for draft and scheduled post objects
  // ---------------------------------------------------------------
  /** Read-only list operations: FetchDraftTweets, FetchScheduledTweets and renamed variants. */
  function isListOp(op) {
    return /Draft|Scheduled/i.test(op) && !/^(Create|Delete|Edit|Update|Remove)/i.test(op);
  }

  /** Every object carrying a tweet_create_request, with the nearest kind hint. */
  function collectDraftNodes(node, out) {
    if (!node || typeof node !== 'object') return out;
    if (Array.isArray(node)) { for (const item of node) collectDraftNodes(item, out); return out; }
    if (node.tweet_create_request && typeof node.tweet_create_request === 'object') { out.push(node); return out; }
    for (const key of Object.keys(node)) collectDraftNodes(node[key], out);
    return out;
  }

  /** Any pbs/video twimg URL found inside the object (media previews). */
  function findMediaUrls(node, out, depth = 0) {
    if (depth > 8 || node == null) return out;
    if (typeof node === 'string') {
      if (/^https:\/\/(pbs|video)\.twimg\.com\//.test(node) && !out.includes(node)) out.push(node);
      return out;
    }
    if (typeof node !== 'object') return out;
    for (const v of Array.isArray(node) ? node : Object.values(node)) findMediaUrls(v, out, depth + 1);
    return out;
  }

  function parseDraftNode(node, opName) {
    const req = node.tweet_create_request || {};
    const si = node.scheduling_info || {};
    const kind = (node.scheduling_info || /Scheduled/i.test(opName || '')) ? 'scheduled' : 'draft';
    const text = String(req.status || req.text || req.tweet_text || '');
    const reply = req.reply || {};
    const replyTo = String(req.in_reply_to_status_id || req.in_reply_to_tweet_id || reply.in_reply_to_tweet_id || '');
    const quoteUrl = String(req.attachment_url || '');
    const mediaIds = [].concat(req.media_ids || req.media || []).map((m) => (typeof m === 'object' ? (m.media_id || m.id || '') : m)).filter(Boolean).map(String);
    const mediaEntities = [].concat(node.media_entities || []).map((m) => ({
      mediaKey: m.media_key || '',
      mediaId: String(m.media_id || m.id || ''),
      urls: findMediaUrls(m, []),
    }));
    const id = String(node.rest_id || node.id || node.draft_id || `${kind}-${hashText(text + replyTo)}`);
    return {
      id,
      kind,
      source: 'graphql',
      operation: opName || '',
      text,
      replyTo: replyTo || null,
      quoteUrl: quoteUrl || null,
      scheduledFor: kind === 'scheduled' ? toIso(si.execute_at) : null,
      state: si.state || null,
      mediaCount: Math.max(mediaIds.length, mediaEntities.length),
      mediaIds,
      media: mediaEntities,
      mediaUrls: findMediaUrls(node.media_entities || [], []),
      raw: node,
    };
  }

  function parseDraftPayload(json, opName) {
    return collectDraftNodes(json, []).map((n) => parseDraftNode(n, opName));
  }

  // ---------------------------------------------------------------
  // DOM fallback: the visible list in the compose dialog
  // ---------------------------------------------------------------
  const UI_LABELS = /^(edit|done|select|select all|deselect all|delete|drafts|scheduled|unsent posts|back|close)$/i;

  function dialogRoot() {
    const dialogs = Array.from(document.querySelectorAll('[role="dialog"]'));
    return dialogs[dialogs.length - 1] || null;
  }

  function scrollContainer(root) {
    if (!root) return null;
    const all = Array.from(root.querySelectorAll('div'));
    return all.find((el) => {
      const st = getComputedStyle(el);
      return el.scrollHeight > el.clientHeight + 20 && /(auto|scroll)/.test(st.overflowY);
    }) || null;
  }

  function readDomList(kind) {
    const root = dialogRoot();
    if (!root) return [];
    let rows = Array.from(root.querySelectorAll('[data-testid="cellInnerDiv"]'));
    if (rows.length === 0) rows = Array.from(root.querySelectorAll('[role="listitem"]'));
    if (rows.length === 0) {
      const sc = scrollContainer(root);
      rows = sc ? Array.from(sc.children) : [];
    }
    const items = [];
    for (const row of rows) {
      const lines = String(row.innerText || row.textContent || '').split('\n').map((l) => l.trim()).filter((l) => l && !UI_LABELS.test(l));
      if (lines.length === 0) continue;
      const timeEl = row.querySelector('time');
      const timeLine = lines.find((l) => /^(will (send|post) on|scheduled for)/i.test(l)) || '';
      const textLines = lines.filter((l) => l !== timeLine);
      const text = textLines.join('\n');
      if (!text) continue;
      items.push({
        id: `dom-${kind}-${hashText(text)}`,
        kind,
        source: 'dom',
        operation: '',
        text,
        replyTo: null,
        quoteUrl: null,
        scheduledFor: timeEl ? toIso(timeEl.getAttribute('datetime')) : null,
        scheduledText: timeLine || null,
        state: null,
        mediaCount: row.querySelectorAll('img[src*="pbs.twimg.com/media"], video').length,
        mediaIds: [],
        media: [],
        mediaUrls: Array.from(row.querySelectorAll('img[src*="pbs.twimg.com/media"]')).map((img) => img.src),
      });
    }
    return items;
  }

  // ---------------------------------------------------------------
  // State
  // ---------------------------------------------------------------
  const state = { running: false, token: 0, items: new Map(), startPath: '' };

  const saved = loadLocal('last', null);
  if (saved && Array.isArray(saved.items)) for (const it of saved.items) state.items.set(it.id, it);

  function addItems(list) {
    let added = 0;
    for (const it of list) {
      const prev = state.items.get(it.id);
      if (prev && prev.source === 'graphql' && it.source === 'dom') continue;
      if (!prev) added++;
      state.items.set(it.id, it);
    }
    if (added) render();
    return added;
  }

  function onResponse(r) {
    if (!isListOp(r.op) || !r.json) return;
    const n = addItems(parseDraftPayload(r.json, r.op));
    if (n) log(`${r.op}: ${n} new item(s).`);
  }

  /** GraphQL items first; page items only when no GraphQL item has the same text. */
  function mergedItems(items) {
    const gql = items.filter((i) => i.source !== 'dom');
    const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
    const known = gql.map((i) => norm(i.text));
    const dom = items.filter((i) => i.source === 'dom' && !known.some((k) => {
      const d = norm(i.text).replace(/(\.\.\.|…)$/, '');
      return k === d || (d.length >= 20 && k.startsWith(d.slice(0, 60)));
    }));
    return gql.concat(dom);
  }

  function grouped() {
    const all = mergedItems(Array.from(state.items.values()));
    return {
      drafts: all.filter((i) => i.kind === 'draft'),
      scheduled: all.filter((i) => i.kind === 'scheduled')
        .sort((a, b) => String(a.scheduledFor || '').localeCompare(String(b.scheduledFor || ''))),
    };
  }

  // ---------------------------------------------------------------
  // Run
  // ---------------------------------------------------------------
  async function readTab(tab, token) {
    const kind = tab === 'scheduled' ? 'scheduled' : 'draft';
    const path = `/compose/post/unsent/${tab}`;
    const wait = waitForResponse(isListOp, CONFIG.responseTimeoutMs);
    if (location.pathname !== path) spaNavigate(path);
    const got = await wait;
    if (token !== state.token) return;
    if (!got) log(`${tab}: no response from X (it may have been loaded before the script started). Reading the list on screen.`);
    await sleep(1200);
    addItems(readDomList(kind));
    let stalls = 0;
    for (let i = 0; i < CONFIG.scrollRounds && stalls < CONFIG.stallScrolls; i++) {
      if (token !== state.token) return;
      const sc = scrollContainer(dialogRoot());
      if (!sc) break;
      const before = state.items.size;
      const top = sc.scrollTop;
      sc.scrollTop = top + sc.clientHeight;
      await sleep(jitter(CONFIG.scrollDelayMs, 500));
      addItems(readDomList(kind));
      if (state.items.size === before || sc.scrollTop === top) stalls++;
      else stalls = 0;
    }
  }

  async function start() {
    if (state.running) return;
    state.running = true;
    const token = ++state.token;
    state.startPath = location.pathname + location.search;
    installTap();
    tap.listeners.add(onResponse);
    setStatus('Reading drafts and scheduled posts...');
    // The tab already open was likely fetched before the tap existed, so visit it last.
    const order = /\/scheduled/.test(location.pathname) ? ['drafts', 'scheduled'] : ['scheduled', 'drafts'];
    addItems(readDomList(/\/scheduled/.test(location.pathname) ? 'scheduled' : 'draft'));
    for (const tab of order) {
      if (token !== state.token) break;
      await readTab(tab, token);
    }
    if (token !== state.token) return;
    state.running = false;
    persist();
    const g = grouped();
    setStatus(`Done. ${g.drafts.length} draft(s), ${g.scheduled.length} scheduled.`);
    log(`Done. ${g.drafts.length} draft(s), ${g.scheduled.length} scheduled.`);
    if (CONFIG.returnWhenDone && state.startPath && location.pathname + location.search !== state.startPath) spaNavigate(state.startPath);
    render();
  }

  function stop() {
    if (!state.running) return;
    state.token++;
    state.running = false;
    persist();
    setStatus('Stopped.');
  }

  function persist() {
    saveLocal('last', { savedAt: new Date().toISOString(), items: Array.from(state.items.values()).slice(0, 2000) });
  }

  function clearData() {
    state.items.clear();
    try { localStorage.removeItem(`xactions.${ID}.last`); } catch (e) { /* storage blocked */ }
    render();
  }

  // ---------------------------------------------------------------
  // Export
  // ---------------------------------------------------------------
  function exportItem(it) {
    const copy = { ...it };
    if (!CONFIG.includeRaw) delete copy.raw;
    return copy;
  }

  function buildJson() {
    const g = grouped();
    return JSON.stringify({
      script: ID,
      exportedAt: new Date().toISOString(),
      counts: { drafts: g.drafts.length, scheduled: g.scheduled.length },
      drafts: g.drafts.map(exportItem),
      scheduled: g.scheduled.map(exportItem),
    }, null, 2);
  }

  function itemMarkdown(it, n) {
    const md = [`### ${n}. ${it.kind === 'scheduled' ? (it.scheduledFor || it.scheduledText || 'scheduled, time unknown') : 'Draft'}`, ''];
    md.push(it.text ? it.text.split('\n').map((l) => `> ${l}`).join('\n') : '> (no text)', '');
    const facts = [];
    if (it.replyTo) facts.push(`- Reply to: https://x.com/i/status/${it.replyTo}`);
    if (it.quoteUrl) facts.push(`- Quoting: ${it.quoteUrl}`);
    if (it.mediaCount) facts.push(`- Media: ${it.mediaCount}`);
    for (const u of it.mediaUrls || []) facts.push(`  - ${u}`);
    if (it.state) facts.push(`- State: ${it.state}`);
    facts.push(`- Source: ${it.source}${it.source === 'dom' ? ' (approximate)' : ''}`);
    md.push(...facts, '');
    return md.join('\n');
  }

  function buildMarkdown() {
    const g = grouped();
    const md = ['# X drafts and scheduled posts', '', `Exported ${new Date().toISOString()}.`, '',
      `## Drafts (${g.drafts.length})`, ''];
    g.drafts.forEach((it, i) => md.push(itemMarkdown(it, i + 1)));
    md.push(`## Scheduled (${g.scheduled.length})`, '');
    g.scheduled.forEach((it, i) => md.push(itemMarkdown(it, i + 1)));
    return md.join('\n');
  }

  function exportAs(format) {
    if (state.items.size === 0) { log('Nothing to export yet.'); return; }
    if (format === 'markdown' || format === 'md') download(buildMarkdown(), 'md', 'text/markdown');
    else download(buildJson(), 'json', 'application/json');
  }

  // ---------------------------------------------------------------
  // Panel (Shadow DOM, all data rendered with textContent)
  // ---------------------------------------------------------------
  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === 'style') el.style.cssText = v;
      else if (k === 'text') el.textContent = v;
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (v !== false && v != null) el.setAttribute(k, v === true ? '' : String(v));
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid);
    return el;
  }

  const CSS = `
    :host { all: initial; }
    .wrap { position: fixed; top: 72px; right: 16px; width: 360px; max-height: 80vh; display: flex; flex-direction: column;
      background: #15202b; color: #e7e9ea; border: 1px solid #38444d; border-radius: 14px; z-index: 2147483647;
      font: 13px/1.4 -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; box-shadow: 0 8px 28px rgba(0,0,0,.5); }
    .hd { display: flex; align-items: center; justify-content: space-between; padding: 9px 12px; background: #1d9bf0;
      color: #fff; font-weight: 700; border-radius: 13px 13px 0 0; cursor: move; user-select: none; }
    .hd button { background: rgba(255,255,255,.18); border: 0; color: #fff; border-radius: 6px; width: 24px; height: 24px; cursor: pointer; margin-left: 4px; }
    .bd { padding: 10px 12px; overflow-y: auto; }
    .min .bd { display: none; }
    .row { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 8px; }
    .btn { background: #192734; color: #e7e9ea; border: 1px solid #38444d; border-radius: 9px; padding: 6px 10px; cursor: pointer; font: inherit; }
    .btn.go { background: #00ba7c; color: #04120c; border-color: #00ba7c; font-weight: 700; }
    .btn.stop { background: #f4212e; border-color: #f4212e; color: #fff; }
    .status { color: #8899a6; margin-bottom: 8px; }
    .sec { font-weight: 700; margin: 10px 0 4px; color: #1d9bf0; }
    .item { background: #192734; border-radius: 9px; padding: 7px 9px; margin-bottom: 6px; white-space: pre-wrap; word-break: break-word; }
    .meta { color: #8899a6; font-size: 11px; margin-top: 4px; }
    .log { background: #0d1319; border-radius: 9px; padding: 6px 8px; font: 11px ui-monospace, Menlo, monospace; color: #8899a6; max-height: 90px; overflow-y: auto; margin-top: 8px; }
  `;

  const ui = {};

  function buildPanel() {
    const old = document.getElementById(`xactions-${ID}`);
    if (old) old.remove();
    const host = h('div', { id: `xactions-${ID}` });
    const root = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = CSS;
    ui.status = h('div', { class: 'status', text: 'Idle. Press Start.' });
    ui.list = h('div');
    ui.log = h('div', { class: 'log' });
    ui.wrap = h('div', { class: 'wrap' },
      h('div', { class: 'hd' }, h('span', { text: '📝 Drafts Exporter' }), h('span', {},
        h('button', { title: 'Minimize', text: '_', onclick: () => ui.wrap.classList.toggle('min') }),
        h('button', { title: 'Close (data stays in this tab)', text: 'x', onclick: () => destroy() }))),
      h('div', { class: 'bd' },
        ui.status,
        h('div', { class: 'row' },
          h('button', { class: 'btn go', text: 'Start', onclick: () => start() }),
          h('button', { class: 'btn stop', text: 'Stop', onclick: () => stop() }),
          h('button', { class: 'btn', text: 'JSON', onclick: () => exportAs('json') }),
          h('button', { class: 'btn', text: 'Markdown', onclick: () => exportAs('markdown') }),
          h('button', { class: 'btn', text: 'Clear', onclick: () => clearData() })),
        ui.list,
        ui.log));
    root.append(style, ui.wrap);
    document.body.appendChild(host);
    ui.host = host;
    makeDraggable(ui.wrap, ui.wrap.querySelector('.hd'));
  }

  function makeDraggable(box, handleEl) {
    let sx = 0, sy = 0, ox = 0, oy = 0, dragging = false;
    handleEl.addEventListener('mousedown', (e) => {
      if (e.target.tagName === 'BUTTON') return;
      dragging = true;
      const r = box.getBoundingClientRect();
      sx = e.clientX; sy = e.clientY; ox = r.left; oy = r.top;
      e.preventDefault();
    });
    window.addEventListener('mousemove', ui.onMove = (e) => {
      if (!dragging) return;
      box.style.left = `${Math.max(0, ox + e.clientX - sx)}px`;
      box.style.top = `${Math.max(0, oy + e.clientY - sy)}px`;
      box.style.right = 'auto';
    });
    window.addEventListener('mouseup', ui.onUp = () => { dragging = false; });
  }

  function setStatus(text) { if (ui.status) ui.status.textContent = text; }

  function uiLog(text) {
    if (!ui.log) return;
    ui.log.prepend(h('div', { text: `${new Date().toTimeString().slice(0, 8)} ${text}` }));
    while (ui.log.children.length > 50) ui.log.lastChild.remove();
  }

  function render() {
    if (!ui.list) return;
    ui.list.replaceChildren();
    const g = grouped();
    for (const [label, list] of [['Drafts', g.drafts], ['Scheduled', g.scheduled]]) {
      ui.list.append(h('div', { class: 'sec', text: `${label} (${list.length})` }));
      for (const it of list.slice(0, 200)) {
        const meta = [it.scheduledFor || it.scheduledText || '', it.mediaCount ? `${it.mediaCount} media` : '',
          it.replyTo ? 'reply' : '', it.source === 'dom' ? 'from page' : ''].filter(Boolean).join(' | ');
        ui.list.append(h('div', { class: 'item' }, it.text || '(no text)', meta ? h('div', { class: 'meta', text: meta }) : null));
      }
    }
  }

  function destroy() {
    state.token++;
    state.running = false;
    removeTap();
    if (ui.onMove) window.removeEventListener('mousemove', ui.onMove);
    if (ui.onUp) window.removeEventListener('mouseup', ui.onUp);
    if (ui.host) ui.host.remove();
  }

  buildPanel();
  render();

  window.XActions[ID] = {
    start,
    stop,
    destroy,
    clear: clearData,
    data: () => grouped(),
    export: exportAs,
    config: CONFIG,
  };
  console.log(`${TAG} Ready. Press Start in the panel, or run window.XActions.${ID}.start()`);
})();
