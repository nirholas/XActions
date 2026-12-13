// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🤖 Grok History Export
 * ============================================================
 *
 * @name        grokHistoryExport.js
 * @description Export your Grok conversation list and the messages of each conversation
 *              as Markdown and JSON, read from the responses the Grok page loads.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com/i/grok
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. Open Grok's history list once (the clock icon) so its links are on screen,
 *    then press "Start" in the panel. The script reads the conversation list from
 *    X's responses and from the history links, then opens each conversation by
 *    in-app navigation (`/i/grok?conversation=<id>`, no reload), one at a time with
 *    a 3 to 6 second pause, and records its messages.
 * 5. Export Markdown or JSON. Progress is saved, so a second Start skips the
 *    conversations already read.
 *
 * Read-only: nothing is sent to Grok and no button is pressed.
 *
 * Limits: Grok's internal endpoints (GrokHistory, GrokConversationItemsByRestId,
 * add_response.json) are not documented and change often, so the parser is a
 * heuristic that looks for message-shaped objects. When no response is seen for
 * a conversation, the script reads the text on screen instead (source "dom"):
 * who said what is guessed from bubble alignment and may be wrong.
 *
 * Console API: window.XActions.grokHistoryExport.start() / .stop() / .data() / .export('json'|'markdown')
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 *
 * maxConversations   Read at most this many conversations per run.
 * delayMs            Base pause between conversations (0 to 3 s of jitter is added).
 * responseTimeoutMs  How long to wait for Grok's response after opening a conversation.
 * historyScrolls     Scrolls of the history list to load older conversations.
 * conversationIds    Extra conversation ids to read (from ?conversation= in the URL).
 * skipDone           Skip conversations read in an earlier run.
 * domFallback        Read the screen when no response was seen.
 * returnWhenDone     Navigate back to the page you started on at the end.
 */
(() => {
  'use strict';

  const ID = 'grokHistoryExport';
  const TAG = '🤖 [XActions grokHistoryExport]';

  const CONFIG = {
    maxConversations: 200,   // per run
    delayMs: 3000,           // base pause between conversations, plus 0 to 3 s jitter
    responseTimeoutMs: 15000, // wait for Grok's response per conversation
    historyScrolls: 15,      // scrolls of the history list
    conversationIds: [],     // extra ids to read
    skipDone: true,          // skip conversations already read
    domFallback: true,       // read the screen when no response was seen
    returnWhenDone: true,    // go back to the start page at the end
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

  // ---------------------------------------------------------------
  // Persistence: localStorage when small, IndexedDB when large
  // ---------------------------------------------------------------
  const LS_KEY = `xactions.${ID}.state`;
  const LS_WHERE = `xactions.${ID}.where`;

  function idbOpen() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(`xactions-${ID}`, 1);
      req.onupgradeneeded = () => req.result.createObjectStore('kv');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbPut(key, value) {
    const db = await idbOpen();
    await new Promise((resolve, reject) => {
      const tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').put(value, key);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }

  async function idbGet(key) {
    const db = await idbOpen();
    const value = await new Promise((resolve, reject) => {
      const req = db.transaction('kv', 'readonly').objectStore('kv').get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return value;
  }

  async function saveState(value) {
    const json = JSON.stringify(value);
    if (json.length < 1500000) {
      try {
        localStorage.setItem(LS_KEY, json);
        localStorage.setItem(LS_WHERE, 'local');
        return;
      } catch (e) { /* QuotaExceededError: fall through to IndexedDB */ }
    }
    try {
      await idbPut('state', json);
      try { localStorage.removeItem(LS_KEY); localStorage.setItem(LS_WHERE, 'idb'); } catch (e) { /* storage blocked */ }
    } catch (e) {
      console.warn(TAG, 'could not save progress', e);
    }
  }

  async function loadState() {
    try {
      if (localStorage.getItem(LS_WHERE) === 'idb') {
        const json = await idbGet('state');
        return json ? JSON.parse(json) : null;
      }
      const raw = localStorage.getItem(LS_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  // ---------------------------------------------------------------
  // Tap: X GraphQL plus Grok's REST and streaming endpoints
  // ---------------------------------------------------------------
  const OP_RE = /\/i\/api\/graphql\/[^/?]+\/([A-Za-z0-9_]+)/;
  const tap = { active: false, listeners: new Set(), last429: 0 };

  /** 'GrokHistory' for GraphQL, 'rest:add_response' for Grok REST, '' for everything else. */
  function grokOpName(url) {
    let u;
    try { u = new URL(String(url || ''), location.href); } catch (e) { return ''; }
    if (!/(^|\.)(x|twitter)\.com$/.test(u.hostname)) return '';
    const m = u.pathname.match(OP_RE);
    if (m) return m[1];
    if (/grok/i.test(u.hostname + u.pathname)) {
      const last = u.pathname.split('/').filter(Boolean).pop() || 'grok';
      return `rest:${last.replace(/\.json$/, '')}`;
    }
    return '';
  }

  /** Whole-body JSON, else newline-delimited JSON lines; null when neither parses. */
  function parseBody(text) {
    const body = String(text || '').trim();
    if (!body) return null;
    try { return { json: JSON.parse(body), lines: null }; } catch (e) { /* maybe NDJSON */ }
    const lines = [];
    for (const line of body.split('\n')) {
      const t = line.trim();
      if (!t) continue;
      try { lines.push(JSON.parse(t)); } catch (e) { /* partial or non-JSON line */ }
    }
    return lines.length ? { json: null, lines } : null;
  }

  function requestBodyJson(body) {
    if (typeof body !== 'string') return null;
    try { return JSON.parse(body); } catch (e) { return null; }
  }

  function tapEmit(url, op, status, parsed, reqBody) {
    if (status === 429) tap.last429 = Date.now();
    const r = { op, url: String(url), status, json: parsed && parsed.json, lines: parsed && parsed.lines, reqBody };
    for (const fn of Array.from(tap.listeners)) {
      try { fn(r); } catch (e) { console.warn(TAG, 'listener error', e); }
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
        const op = tap.active ? grokOpName(url) : '';
        if (op && (/grok/i.test(op) || res.status === 429)) {
          const status = res.status;
          const reqBody = requestBodyJson(args[1] && args[1].body);
          res.clone().text().then((text) => tapEmit(url, op, status, parseBody(text), reqBody), () => tapEmit(url, op, status, null, reqBody));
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
      const op = tap.active ? grokOpName(url) : '';
      if (op) {
        const reqBody = requestBodyJson(args[0]);
        this.addEventListener('load', () => {
          if (!/grok/i.test(op) && this.status !== 429) return;
          let parsed;
          try {
            parsed = this.responseType === 'json' ? { json: this.response, lines: null } : parseBody(this.responseText);
          } catch (e) { parsed = null; }
          tapEmit(url, op, this.status, parsed, reqBody);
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

  /** Resolve with the next response passing `test`, or null after the timeout. */
  function waitForResponse(test, timeoutMs) {
    return new Promise((resolve) => {
      let timer = null;
      const fn = (r) => {
        if (!test(r)) return;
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
  // Heuristic parsers for Grok payloads
  // ---------------------------------------------------------------
  /** The conversation a request was about, from its GraphQL `variables` or the page URL. */
  function conversationFromUrl(url) {
    try {
      const u = new URL(String(url || ''), location.href);
      const vars = u.searchParams.get('variables');
      if (vars) {
        const v = JSON.parse(vars);
        const id = v.restId || v.rest_id || v.conversationId || v.conversation_id;
        if (id) return String(id);
      }
      const c = u.searchParams.get('conversation');
      if (c) return c;
    } catch (e) { /* not a URL */ }
    return '';
  }

  function currentConversation() {
    try { return new URL(location.href).searchParams.get('conversation') || ''; } catch (e) { return ''; }
  }

  /** Conversation list entries: {id, title, createdAt, updatedAt}. */
  function findConversations(node, out = [], depth = 0) {
    if (!node || typeof node !== 'object' || depth > 30) return out;
    if (Array.isArray(node)) { for (const x of node) findConversations(x, out, depth + 1); return out; }
    let id = '';
    const src = node;
    if (node.grokConversation && typeof node.grokConversation === 'object' && node.grokConversation.rest_id) {
      id = String(node.grokConversation.rest_id);
    } else if (node.rest_id && (/GrokConversation/i.test(node.__typename || '') || (typeof node.title === 'string' && (node.created_at_ms || node.updated_at_ms)))) {
      id = String(node.rest_id);
    } else if ((node.conversationId || node.conversation_id) && typeof node.title === 'string') {
      id = String(node.conversationId || node.conversation_id);
    }
    if (id) {
      const inner = node.grokConversation || {};
      out.push({
        id,
        title: String(src.title || inner.title || ''),
        createdAt: toIso(src.created_at_ms || inner.created_at_ms || src.createdAt || src.created_at),
        updatedAt: toIso(src.updated_at_ms || inner.updated_at_ms || src.updatedAt || src.updated_at),
      });
      return out;
    }
    for (const k of Object.keys(node)) findConversations(node[k], out, depth + 1);
    return out;
  }

  function roleOf(node) {
    const s = node.sender_type != null ? node.sender_type : node.sender;
    if (s === 1 || /^(user|human)$/i.test(String(s))) return 'user';
    if (s === 2 || /^(agent|assistant|grok|bot)$/i.test(String(s))) return 'grok';
    return '';
  }

  function linksFrom(node) {
    const web = [];
    const posts = [];
    const media = [];
    for (const [k, v] of Object.entries(node)) {
      if (!Array.isArray(v)) continue;
      if (/web_results|webresults|cited_web/i.test(k)) {
        for (const w of v) if (w && (w.url || w.link)) web.push({ title: String(w.title || ''), url: String(w.url || w.link) });
      } else if (/post_ids|tweet_ids|xpost|cited_post/i.test(k)) {
        for (const p of v) {
          const pid = typeof p === 'object' && p ? (p.rest_id || p.id || p.post_id || '') : p;
          if (/^\d+$/.test(String(pid))) posts.push(`https://x.com/i/status/${pid}`);
        }
      } else if (/media_urls|image_urls|file_attachments|attachments/i.test(k)) {
        for (const m of v) {
          const u = typeof m === 'string' ? m : (m && (m.url || m.media_url || m.fileUri || ''));
          if (u) media.push(String(u));
        }
      }
    }
    return { webResults: web, postLinks: posts, media };
  }

  /** Message-shaped objects: a `message` string plus a sender or chat item id. */
  function findMessages(node, out = [], depth = 0) {
    if (!node || typeof node !== 'object' || depth > 30) return out;
    if (Array.isArray(node)) { for (const x of node) findMessages(x, out, depth + 1); return out; }
    if (typeof node.message === 'string' && (node.sender_type != null || node.sender != null || node.chat_item_id)) {
      const role = roleOf(node) || 'grok';
      const links = linksFrom(node);
      out.push({
        id: String(node.chat_item_id || node.rest_id || `${role}-${hashText(node.message)}`),
        role,
        text: node.message,
        createdAt: toIso(node.created_at_ms || node.created_at),
        mode: node.grok_mode || node.mode || null,
        webResults: links.webResults,
        postLinks: links.postLinks,
        media: links.media,
        source: 'response',
      });
      return out;
    }
    for (const k of Object.keys(node)) findMessages(node[k], out, depth + 1);
    return out;
  }

  /** Join a streamed add_response answer (one JSON object per line) into one Grok message. */
  function assembleStream(lines) {
    const res = { conversationId: '', text: '', thinking: '', chatItemId: '', userChatItemId: '', webResults: [], postLinks: [] };
    for (const line of lines || []) {
      if (!line || typeof line !== 'object') continue;
      const r = line.result || line;
      const cid = line.conversationId || r.conversationId || (r.conversation && r.conversation.conversationId);
      if (cid) res.conversationId = String(cid);
      if (r.responseChatItemId || r.agentChatItemId) res.chatItemId = String(r.responseChatItemId || r.agentChatItemId);
      if (r.userChatItemId) res.userChatItemId = String(r.userChatItemId);
      if (typeof r.message === 'string' && roleOf(r) !== 'user') {
        if (r.isThinking) res.thinking += r.message;
        else res.text += r.message;
      }
      const links = linksFrom(r);
      res.webResults.push(...links.webResults);
      res.postLinks.push(...links.postLinks);
    }
    return res;
  }

  /** The user's own prompt from an add_response request body. */
  function promptFromRequest(body) {
    if (!body || typeof body !== 'object') return '';
    const list = Array.isArray(body.responses) ? body.responses : [];
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i] && typeof list[i].message === 'string' && roleOf(list[i]) !== 'grok') return list[i].message;
    }
    return typeof body.message === 'string' ? body.message : '';
  }

  // ---------------------------------------------------------------
  // DOM fallbacks
  // ---------------------------------------------------------------
  function readHistoryLinks() {
    const out = [];
    for (const a of document.querySelectorAll('a[href*="conversation="]')) {
      try {
        const id = new URL(a.href, location.href).searchParams.get('conversation');
        if (id && /^[\w-]+$/.test(id)) out.push({ id, title: (a.textContent || '').trim().slice(0, 200), createdAt: null, updatedAt: null });
      } catch (e) { /* bad href */ }
    }
    return out;
  }

  function historyScroller() {
    const link = document.querySelector('a[href*="conversation="]');
    let el = link && link.parentElement;
    while (el && el !== document.body) {
      const st = getComputedStyle(el);
      if (el.scrollHeight > el.clientHeight + 20 && /(auto|scroll)/.test(st.overflowY)) return el;
      el = el.parentElement;
    }
    return null;
  }

  /** Visible conversation text, role guessed from alignment (user bubbles sit to the right). */
  function readConversationDom() {
    const main = document.querySelector('main [data-testid="primaryColumn"]') || document.querySelector('main');
    if (!main) return [];
    const mainRect = main.getBoundingClientRect();
    const blocks = Array.from(main.querySelectorAll('[dir="auto"], [dir="ltr"]'))
      .filter((el) => !el.closest('textarea, form, nav, header, button, [role="button"], a[href*="conversation="]'))
      .filter((el, _i, arr) => !arr.some((o) => o !== el && o.contains(el)))
      .filter((el) => (el.textContent || '').trim());
    const turns = [];
    for (const el of blocks) {
      const r = el.getBoundingClientRect();
      const centre = r.left + r.width / 2;
      const role = r.width < mainRect.width * 0.75 && centre > mainRect.left + mainRect.width * 0.6 ? 'user' : 'grok';
      const text = (el.innerText || el.textContent || '').trim();
      const last = turns[turns.length - 1];
      if (last && last.role === role) last.text += `\n\n${text}`;
      else turns.push({ role, text });
    }
    return turns.map((t, i) => ({
      id: `dom-${i}-${hashText(t.text)}`, role: t.role, text: t.text, createdAt: null, mode: null,
      webResults: [], postLinks: [], media: [], source: 'dom',
    }));
  }

  // ---------------------------------------------------------------
  // State
  // ---------------------------------------------------------------
  const state = {
    running: false,
    token: 0,
    startPath: '',
    conversations: new Map(), // id -> {id, title, createdAt, updatedAt}
    messages: new Map(),      // conversation id -> Map(message id -> message)
    done: new Set(),
    seenFor: '',              // conversation whose response arrived last
  };

  function addConversation(c) {
    const prev = state.conversations.get(c.id);
    if (!prev) { state.conversations.set(c.id, c); return true; }
    state.conversations.set(c.id, {
      id: c.id,
      title: prev.title || c.title,
      createdAt: prev.createdAt || c.createdAt,
      updatedAt: prev.updatedAt || c.updatedAt,
    });
    return false;
  }

  function addMessages(convId, list) {
    if (!convId || !list.length) return 0;
    if (!state.conversations.has(convId)) addConversation({ id: convId, title: '', createdAt: null, updatedAt: null });
    const map = state.messages.get(convId) || new Map();
    let added = 0;
    for (const m of list) {
      // A response copy replaces a screen copy or a streamed copy of the same text.
      let keepOld = false;
      for (const [k, old] of map) {
        if (old.role === m.role && old.text.trim() === m.text.trim() && k !== m.id) {
          if (old.source === 'response' && m.source !== 'response') { keepOld = true; break; }
          map.delete(k);
        }
      }
      if (keepOld) continue;
      if (!map.has(m.id)) added++;
      map.set(m.id, m);
    }
    state.messages.set(convId, map);
    return added;
  }

  function onResponse(r) {
    let changed = 0;
    if (r.json) {
      for (const c of findConversations(r.json)) if (addConversation(c)) changed++;
      const msgs = findMessages(r.json);
      if (msgs.length) {
        const conv = conversationFromUrl(r.url) || currentConversation();
        changed += addMessages(conv, msgs);
        if (conv) state.seenFor = conv;
      }
    }
    if (r.lines && r.lines.length) {
      const s = assembleStream(r.lines);
      const conv = s.conversationId || conversationFromUrl(r.url) || currentConversation();
      const out = [];
      const prompt = promptFromRequest(r.reqBody);
      if (prompt) out.push({ id: s.userChatItemId || `user-${hashText(prompt)}`, role: 'user', text: prompt, createdAt: new Date().toISOString(), mode: null, webResults: [], postLinks: [], media: [], source: 'response' });
      if (s.text) out.push({ id: s.chatItemId || `grok-${hashText(s.text)}`, role: 'grok', text: s.text, thinking: s.thinking || undefined, createdAt: new Date().toISOString(), mode: null, webResults: s.webResults, postLinks: s.postLinks, media: [], source: 'response' });
      changed += addMessages(conv, out);
      if (conv && out.length) state.seenFor = conv;
    }
    if (changed) render();
  }

  function snapshot() {
    return {
      savedAt: new Date().toISOString(),
      conversations: Array.from(state.conversations.values()),
      messages: Object.fromEntries(Array.from(state.messages, ([k, m]) => [k, Array.from(m.values())])),
      done: Array.from(state.done),
    };
  }

  async function persist() { await saveState(snapshot()); }

  async function restore() {
    const s = await loadState();
    if (!s) return;
    for (const c of s.conversations || []) addConversation(c);
    for (const [k, list] of Object.entries(s.messages || {})) state.messages.set(k, new Map(list.map((m) => [m.id, m])));
    for (const id of s.done || []) state.done.add(id);
    render();
  }

  // ---------------------------------------------------------------
  // Run
  // ---------------------------------------------------------------
  const isGrok = (r) => /grok/i.test(r.op);

  async function loadHistory(token) {
    if (!/^\/i\/grok/.test(location.pathname)) {
      const wait = waitForResponse(isGrok, CONFIG.responseTimeoutMs);
      spaNavigate('/i/grok');
      await wait;
    }
    for (const c of readHistoryLinks()) addConversation(c);
    let stalls = 0;
    for (let i = 0; i < CONFIG.historyScrolls && stalls < 3; i++) {
      if (token !== state.token) return;
      const sc = historyScroller();
      if (!sc) break;
      const before = state.conversations.size;
      sc.scrollTop += sc.clientHeight;
      await sleep(jitter(1500, 800));
      for (const c of readHistoryLinks()) addConversation(c);
      if (state.conversations.size === before) stalls++;
      else stalls = 0;
    }
    for (const id of CONFIG.conversationIds || []) addConversation({ id: String(id), title: '', createdAt: null, updatedAt: null });
    render();
  }

  async function readConversation(id, token) {
    const count = () => (state.messages.get(id) ? state.messages.get(id).size : 0);
    const before = count();
    state.seenFor = '';
    const wait = waitForResponse((r) => isGrok(r) && (conversationFromUrl(r.url) === id || currentConversation() === id), CONFIG.responseTimeoutMs);
    spaNavigate(`/i/grok?conversation=${encodeURIComponent(id)}`);
    const got = await wait;
    if (token !== state.token) return false;
    await sleep(1500);
    if (got && got.status === 429) {
      log('Rate limited by X. Waiting 60s.');
      const until = Date.now() + 60000;
      while (Date.now() < until && token === state.token) await sleep(1000);
      return false;
    }
    if (count() === 0 && CONFIG.domFallback) {
      const dom = readConversationDom();
      if (dom.length) {
        addMessages(id, dom);
        log(`${id}: no response seen, read ${dom.length} turn(s) from the screen.`);
      }
    }
    log(`${id}: ${count()} message(s)${count() > before ? '' : ' (nothing new)'}.`);
    return count() > 0;
  }

  async function start() {
    if (state.running) return;
    state.running = true;
    const token = ++state.token;
    state.startPath = location.pathname + location.search;
    installTap();
    tap.listeners.add(onResponse);
    setStatus('Loading the conversation list...');
    await loadHistory(token);
    const queue = Array.from(state.conversations.keys())
      .filter((id) => !(CONFIG.skipDone && state.done.has(id)))
      .slice(0, CONFIG.maxConversations);
    log(`${state.conversations.size} conversation(s) known, ${queue.length} to read.`);
    if (queue.length === 0 && state.conversations.size === 0) {
      log('No conversations found. Open the history list (clock icon) so its links show, then press Start again.');
    }
    for (let i = 0; i < queue.length; i++) {
      if (token !== state.token) return;
      setStatus(`Reading ${i + 1} of ${queue.length}...`);
      if (await readConversation(queue[i], token)) state.done.add(queue[i]);
      await persist();
      if (i < queue.length - 1) await sleep(jitter(CONFIG.delayMs, 3000));
    }
    if (token !== state.token) return;
    state.running = false;
    await persist();
    setStatus(`Done. ${state.done.size} conversation(s) read.`);
    log('Done.');
    if (CONFIG.returnWhenDone && state.startPath && location.pathname + location.search !== state.startPath) spaNavigate(state.startPath);
    render();
  }

  function stop() {
    if (!state.running) return;
    state.token++;
    state.running = false;
    persist();
    setStatus('Stopped. Progress saved.');
  }

  async function clearData() {
    state.conversations.clear();
    state.messages.clear();
    state.done.clear();
    try { localStorage.removeItem(LS_KEY); localStorage.removeItem(LS_WHERE); } catch (e) { /* storage blocked */ }
    try { await idbPut('state', ''); } catch (e) { /* IndexedDB unavailable */ }
    render();
  }

  // ---------------------------------------------------------------
  // Export
  // ---------------------------------------------------------------
  function exportData() {
    const convs = Array.from(state.conversations.values()).map((c) => {
      const msgs = Array.from((state.messages.get(c.id) || new Map()).values());
      if (msgs.every((m) => m.createdAt)) msgs.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
      return { ...c, url: `https://x.com/i/grok?conversation=${encodeURIComponent(c.id)}`, messages: msgs };
    });
    convs.sort((a, b) => String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')));
    return convs;
  }

  function buildJson() {
    const conversations = exportData();
    return JSON.stringify({ script: ID, exportedAt: new Date().toISOString(), count: conversations.length, conversations }, null, 2);
  }

  function buildMarkdown() {
    const convs = exportData();
    const md = ['# Grok conversation history', '', `Exported ${new Date().toISOString()}. ${convs.length} conversation(s).`, ''];
    for (const c of convs) {
      md.push(`## ${c.title || `Conversation ${c.id}`}`, '');
      md.push(`- Id: ${c.id}`, `- Link: ${c.url}`);
      if (c.createdAt) md.push(`- Created: ${c.createdAt}`);
      if (c.updatedAt) md.push(`- Updated: ${c.updatedAt}`);
      md.push('');
      if (c.messages.length === 0) md.push('_No messages read._', '');
      for (const m of c.messages) {
        md.push(`### ${m.role === 'user' ? 'You' : 'Grok'}${m.createdAt ? ` (${m.createdAt})` : ''}${m.source === 'dom' ? ' [from screen]' : ''}`, '');
        md.push(m.text, '');
        for (const w of m.webResults || []) md.push(`- Source: [${(w.title || w.url).replace(/[[\]]/g, '')}](${w.url})`);
        for (const p of m.postLinks || []) md.push(`- Post: ${p}`);
        for (const u of m.media || []) md.push(`- Media: ${u}`);
        if ((m.webResults || []).length || (m.postLinks || []).length || (m.media || []).length) md.push('');
      }
    }
    return md.join('\n');
  }

  function exportAs(format) {
    if (state.conversations.size === 0) { log('Nothing to export yet.'); return; }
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
    .conv { background: #192734; border-radius: 9px; padding: 6px 9px; margin-bottom: 5px; word-break: break-word; }
    .meta { color: #8899a6; font-size: 11px; }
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
    ui.status = h('div', { class: 'status', text: 'Idle. Open the history list, then press Start.' });
    ui.list = h('div');
    ui.log = h('div', { class: 'log' });
    ui.wrap = h('div', { class: 'wrap' },
      h('div', { class: 'hd' }, h('span', { text: '🤖 Grok History Export' }), h('span', {},
        h('button', { title: 'Minimize', text: '_', onclick: () => ui.wrap.classList.toggle('min') }),
        h('button', { title: 'Close (progress stays saved)', text: 'x', onclick: () => destroy() }))),
      h('div', { class: 'bd' },
        ui.status,
        h('div', { class: 'row' },
          h('button', { class: 'btn go', text: 'Start', onclick: () => start() }),
          h('button', { class: 'btn stop', text: 'Stop', onclick: () => stop() }),
          h('button', { class: 'btn', text: 'Markdown', onclick: () => exportAs('markdown') }),
          h('button', { class: 'btn', text: 'JSON', onclick: () => exportAs('json') }),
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
    const convs = exportData();
    ui.list.append(h('div', { class: 'meta', text: `${convs.length} conversation(s), ${state.done.size} read.` }));
    for (const c of convs.slice(0, 150)) {
      ui.list.append(h('div', { class: 'conv' },
        c.title || c.id,
        h('div', { class: 'meta', text: `${c.messages.length} message(s)${state.done.has(c.id) ? ' | read' : ''}${c.updatedAt || c.createdAt ? ` | ${(c.updatedAt || c.createdAt).slice(0, 10)}` : ''}` })));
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
  restore();

  window.XActions[ID] = {
    start,
    stop,
    destroy,
    clear: clearData,
    data: () => exportData(),
    export: exportAs,
    config: CONFIG,
  };
  console.log(`${TAG} Ready. Open the history list, then press Start or run window.XActions.${ID}.start()`);
})();
