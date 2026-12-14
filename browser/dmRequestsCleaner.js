// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 📨 DM Requests Cleaner
 * ============================================================
 *
 * @name        dmRequestsCleaner.js
 * @description Delete message requests that match your rules (spam keywords, links, brand-new
 *              accounts, no mutual follow), with a cap per run and a dry run by default.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com/messages/requests (or the "additional requests" page under it)
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Set the rules in CONFIG below
 * 4. Paste this entire script and press Enter, then click "Start"
 * 5. It scrolls the request list, then opens each request in turn (opening is not
 *    accepting) and reads the messages and sender details from X's own responses.
 *    The first run is a dry run: it lists what would be deleted and deletes nothing.
 * 6. To delete, set `dryRun: false`, paste again and click "Start". For each match it
 *    clicks "Delete" in the request, then confirms.
 *
 * Console API: window.XActions.dmRequestsCleaner.start() / .stop() / .data() / .export('csv')
 *
 * Deleting a request removes it from your list only; the sender is not told and is
 * not blocked. Requests from accounts in `whitelist` are never deleted. Opening a
 * request may mark it as seen. Stops at the first sign of a rate limit. Built for the
 * classic Messages page; if your account uses the newer Chat (x.com/i/chat), this
 * script will not find the request list. Button labels are matched in English.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * dryRun             true = only list what would be deleted. Set false to delete.
 * keywords           Rule: a message contains one of these words.
 * hasLinks           Rule: a message contains a link.
 * maxAccountAgeDays  Rule: the sender's account is younger than this (0 = off).
 * noMutual           Rule: you and the sender don't follow each other. Most requests
 *                    match this, so turning it on with matchMode 'any' clears nearly all.
 * matchMode          'any' = one enabled rule is enough, 'all' = every enabled rule must match.
 * includeGroups      Also consider group requests.
 * whitelist          Handles whose requests are never deleted (without @).
 * maxActions         Most requests to delete in one run.
 * maxRequests        Most requests to open in one run.
 * minDelay           Shortest wait between two requests, in ms.
 * maxDelay           Longest wait between two requests, in ms.
 * username           Your handle without @. Empty = read it from the sidebar.
 */
(() => {
  'use strict';

  const CONFIG = {
    dryRun: true,            // true = list only, false = delete
    keywords: [
      'crypto', 'investment', 'invest', 'forex', 'airdrop', 'giveaway', 'whatsapp', 'telegram',
      'sugar daddy', 'onlyfans', 'promotion', 'promote your', 'dm me on', 'profit',
    ],                       // rule: message contains one of these
    hasLinks: true,          // rule: message contains a link
    maxAccountAgeDays: 30,   // rule: sender account younger than this (0 = off)
    noMutual: false,         // rule: no mutual follow (matches most requests)
    matchMode: 'any',        // 'any' or 'all' enabled rules
    includeGroups: true,     // also consider group requests
    whitelist: [],           // handles never deleted (without @)
    maxActions: 30,          // most requests to delete per run
    maxRequests: 200,        // most requests to open per run
    minDelay: 2500,          // ms, shortest wait between requests
    maxDelay: 6000,          // ms, longest wait between requests
    username: '',            // your handle without @, empty = read it from the sidebar
  };

  const ID = 'dmRequestsCleaner';
  const TAG = '📨 [dmRequestsCleaner]';

  if (window.XActions && window.XActions[ID] && window.XActions[ID].running) {
    console.warn(TAG, 'Already running. Call window.XActions.dmRequestsCleaner.stop() first.');
    return;
  }

  // ---------------------------------------------------------------- helpers
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const jitter = (a, b) => Math.floor(a + Math.random() * Math.max(0, b - a));
  const HANDLE_RE = /^[A-Za-z0-9_]{1,15}$/;
  const toIso = (v) => { const t = v ? Date.parse(v) : NaN; return Number.isFinite(t) ? new Date(t).toISOString() : ''; };
  const today = () => new Date().toISOString().slice(0, 10);
  const LINK_RE = /\bhttps?:\/\/\S+|\bwww\.\S+|\b[a-z0-9-]+\.(?:com|io|xyz|net|org|me|ly|gg|link|site|top|club|app)\/\S*/i;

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
  async function waitFor(fn, timeout = 4000, step = 150) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const v = fn();
      if (v) return v;
      await sleep(step);
    }
    return null;
  }

  // ---------------------------------------------------------------- state
  const state = {
    running: false,
    stop: false,
    saw429: false,
    lastDmAt: 0,
    me: '',
    meId: '',
    listPath: '/messages/requests',
    users: new Map(),     // user id -> user
    convs: new Map(),     // conversation id -> { id, type, trusted, participants: [ids] }
    messages: new Map(),  // conversation id -> Map(message id -> { text, senderId, urls })
    rows: new Map(),      // conversation id -> row
    seenCells: new Set(), // list rows already opened, by their text
    seenCids: new Set(),  // conversation ids already checked
    opened: 0,
    actions: 0,
  };

  // ---------------------------------------------------------------- response tap (DM REST JSON)
  const DM = /\/i\/api\/1\.1\/dm\//;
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
        if (DM.test(url) || /\/i\/api\/graphql\//.test(url)) {
          if (res.status === 429) state.saw429 = true;
          if (DM.test(url)) res.clone().json().then((p) => ingestDm(p)).catch(() => { /* not JSON */ });
        }
      } catch (e) { /* never break the page */ }
      return res;
    };
    XMLHttpRequest.prototype.open = function xaOpen(method, url, ...rest) {
      this.__xaUrl = String(url);
      return origOpen.call(this, method, url, ...rest);
    };
    XMLHttpRequest.prototype.send = function xaSend(...args) {
      if (this.__xaUrl && DM.test(this.__xaUrl)) {
        this.addEventListener('load', () => {
          if (this.status === 429) state.saw429 = true;
          try { ingestDm(JSON.parse(this.responseText)); } catch (e) { /* not JSON */ }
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

  /** Merge any DM payload shape (inbox_initial_state, inbox_timeline, user_events, conversation_timeline). */
  function ingestDm(payload) {
    state.lastDmAt = Date.now();
    if (!payload || typeof payload !== 'object') return;
    const boxes = ['inbox_initial_state', 'inbox_timeline', 'user_events', 'conversation_timeline']
      .map((k) => payload[k]).filter((b) => b && typeof b === 'object');
    if (!boxes.length) boxes.push(payload);
    for (const box of boxes) {
      for (const [id, u] of Object.entries(box.users || {})) {
        state.users.set(String(id), {
          id: String(id),
          handle: u.screen_name || '',
          name: u.name || '',
          createdAt: toIso(u.created_at),
          following: u.following === true,
          followedBy: u.followed_by === true,
          followers: typeof u.followers_count === 'number' ? u.followers_count : null,
        });
        if (state.me && String(u.screen_name || '').toLowerCase() === state.me.toLowerCase()) state.meId = String(id);
      }
      for (const [id, c] of Object.entries(box.conversations || {})) {
        state.convs.set(String(id), {
          id: String(id),
          type: c.type || '',
          trusted: c.trusted !== false,
          participants: (c.participants || []).map((p) => String(p.user_id)),
        });
      }
      for (const e of box.entries || []) {
        const msg = e && e.message;
        if (!msg || !msg.conversation_id || !msg.message_data) continue;
        const md = msg.message_data;
        const cid = String(msg.conversation_id);
        if (!state.messages.has(cid)) state.messages.set(cid, new Map());
        state.messages.get(cid).set(String(msg.id || md.id || Math.random()), {
          text: md.text || '',
          senderId: String(md.sender_id || ''),
          urls: ((md.entities && md.entities.urls) || []).map((u) => u.expanded_url || u.url || '').filter(Boolean),
        });
      }
    }
  }

  // ---------------------------------------------------------------- rules
  const WHITE = new Set(CONFIG.whitelist.map((h) => String(h).replace(/^@/, '').toLowerCase()));

  /**
   * @param {{senders: object[], texts: string[], urls: string[], group: boolean}} req
   * @returns {string[]|null} reasons, or null when the request is kept
   */
  function evaluate(req, now = Date.now()) {
    if (req.group && !CONFIG.includeGroups) return null;
    if (req.senders.some((u) => u.handle && WHITE.has(u.handle.toLowerCase()))) return null;
    // A sender whose handle is unknown could be whitelisted: keep rather than guess.
    if (WHITE.size && (!req.senders.length || req.senders.some((u) => !u.handle))) return null;
    const checks = [];
    const all = req.texts.join('\n').toLowerCase();
    if (CONFIG.keywords.length) {
      const k = CONFIG.keywords.find((w) => all.includes(String(w).toLowerCase()));
      checks.push(k ? `keyword "${k}"` : false);
    }
    if (CONFIG.hasLinks) checks.push(req.urls.length || LINK_RE.test(all) ? 'has a link' : false);
    if (CONFIG.maxAccountAgeDays > 0) {
      const young = req.senders.find((u) => u.createdAt && (now - Date.parse(u.createdAt)) / 86400000 < CONFIG.maxAccountAgeDays);
      checks.push(young ? `@${young.handle} account ${Math.floor((now - Date.parse(young.createdAt)) / 86400000)} days old` : false);
    }
    if (CONFIG.noMutual) {
      const known = req.senders.filter((u) => u.id);
      checks.push(known.length && known.every((u) => !(u.following && u.followedBy)) ? 'no mutual follow' : false);
    }
    if (!checks.length) return null;
    const hits = checks.filter(Boolean);
    if (CONFIG.matchMode === 'all' ? hits.length !== checks.length : hits.length === 0) return null;
    return hits;
  }

  /** Everything known about one request, from responses first and the page second. */
  function describe(cid) {
    const conv = state.convs.get(cid);
    const msgs = [...(state.messages.get(cid) || new Map()).values()];
    const others = conv ? conv.participants.filter((p) => p !== state.meId) : [...new Set(msgs.map((m) => m.senderId))].filter((p) => p && p !== state.meId);
    const senders = others.map((id) => state.users.get(id) || { id, handle: '', name: '', createdAt: '' })
      .filter((u) => !state.me || u.handle.toLowerCase() !== state.me.toLowerCase());
    let texts = msgs.filter((m) => !state.meId || m.senderId !== state.meId).map((m) => m.text);
    if (!texts.length) {
      // Page fallback: message bubbles in the open conversation.
      texts = [...document.querySelectorAll('[data-testid="messageEntry"], [data-testid="tweetText"]')].map((n) => n.textContent || '').filter(Boolean);
    }
    return {
      senders,
      texts,
      urls: msgs.flatMap((m) => m.urls),
      group: conv ? conv.type === 'GROUP_DM' || conv.participants.length > 2 : false,
      trusted: conv ? conv.trusted : null,
    };
  }

  // ---------------------------------------------------------------- navigation
  function goTo(path) {
    history.pushState({}, '', path);
    window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
  }
  function rateLimited() {
    if (state.saw429) return true;
    const toast = document.querySelector('[data-testid="toast"], [role="alert"]');
    return !!toast && /rate limit|try again later|too many requests/i.test(toast.textContent || '');
  }
  function cells() { return [...document.querySelectorAll('[data-testid="conversation"]')]; }
  const signature = (cell) => (cell.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 160);

  async function backToList() {
    if (location.pathname !== state.listPath) goTo(state.listPath);
    await waitFor(() => cells().length || document.querySelector('[data-testid="emptyState"]'), 8000);
    await sleep(600);
  }

  /** Scroll the request list until it stops growing. */
  async function loadList() {
    let empty = 0;
    let last = -1;
    while (!state.stop && empty < 3) {
      const n = cells().length;
      empty = n === last ? empty + 1 : 0;
      last = n;
      const list = cells()[n - 1];
      if (list) list.scrollIntoView({ block: 'end' });
      await sleep(jitter(1200, 2000));
    }
  }

  /** Open the next request we have not looked at. Returns the conversation id or null. */
  async function openNext() {
    for (let pass = 0; pass < 6 && !state.stop; pass++) {
      const cell = cells().find((c) => !state.seenCells.has(signature(c)));
      if (cell) {
        state.seenCells.add(signature(cell));
        const before = location.pathname;
        (cell.querySelector('[role="link"]') || cell).click();
        const ok = await waitFor(() => location.pathname !== before && /^\/messages\/[\d-]+/.test(location.pathname), 6000);
        if (!ok) continue;
        const cid = location.pathname.split('/')[2];
        await waitFor(() => state.messages.has(cid) || document.querySelector('[data-testid="messageEntry"]'), 5000);
        await sleep(800);
        return { cid, label: signature(cell).slice(0, 80) };
      }
      // Nothing new on screen: scroll for more.
      const all = cells();
      if (!all.length) return null;
      all[all.length - 1].scrollIntoView({ block: 'end' });
      await sleep(jitter(1200, 2000));
    }
    return null;
  }

  async function deleteOpen() {
    // Exactly one "Delete" button, or none at all: with two on the page there is no telling
    // which one belongs to the open request, so nothing is clicked.
    const deletes = () => [...document.querySelectorAll('button, [role="button"]')]
      .filter((b) => /^\s*delete\s*$/i.test(b.textContent || ''));
    const found = await waitFor(() => (deletes().length ? deletes() : null), 5000);
    if (!found) return 'no Delete button (not a request?)';
    if (found.length !== 1) return `skipped: ${found.length} Delete buttons on the page`;
    const btn = found[0];
    btn.click();
    const confirmBtn = await waitFor(() => document.querySelector('[data-testid="confirmationSheetConfirm"]'), 4000);
    if (confirmBtn) confirmBtn.click();
    await sleep(jitter(800, 1400));
    if (rateLimited()) return 'rate limited';
    return 'deleted';
  }

  // ---------------------------------------------------------------- run
  async function start() {
    if (state.running) return;
    state.me = myHandle();
    if (!HANDLE_RE.test(state.me)) { ui.status('Could not find your handle. Set CONFIG.username and paste again.'); return; }
    if (!/^\/messages\/requests/.test(location.pathname)) { ui.status('Open x.com/messages/requests first.'); return; }
    state.listPath = location.pathname;
    for (const u of state.users.values()) if (u.handle.toLowerCase() === state.me.toLowerCase()) state.meId = u.id;
    state.running = true;
    state.stop = false;
    state.saw429 = false;
    api.running = true;
    installTap();
    console.log(TAG, `${CONFIG.dryRun ? 'DRY RUN' : 'LIVE'} on ${state.listPath}`);

    ui.status('Loading the request list...');
    await loadList();
    window.scrollTo(0, 0);
    const listBox = cells()[0];
    if (listBox) listBox.scrollIntoView({ block: 'start' });

    while (!state.stop && state.opened < CONFIG.maxRequests) {
      if (!CONFIG.dryRun && state.actions >= CONFIG.maxActions) break;
      if (rateLimited()) { finish('Rate limit seen. Stopped; try again later.'); return; }
      const next = await openNext();
      if (!next) break;
      if (state.seenCids.has(next.cid)) { await backToList(); continue; }
      state.seenCids.add(next.cid);
      state.opened++;
      const req = describe(next.cid);
      if (req.trusted === true) { await backToList(); continue; } // an accepted chat, not a request
      const reasons = evaluate(req);
      const who = req.senders.map((u) => (u.handle ? '@' + u.handle : u.id)).join(', ') || next.label;
      ui.status(`Request ${state.opened}: ${who}`);
      if (reasons) {
        const row = {
          conversationId: next.cid,
          from: who,
          reasons: reasons.join('; '),
          preview: req.texts.join(' | ').replace(/\s+/g, ' ').slice(0, 200),
          status: CONFIG.dryRun ? 'would delete' : 'pending',
          url: `https://x.com/messages/${next.cid}`,
        };
        state.rows.set(next.cid, row);
        if (!CONFIG.dryRun) {
          row.status = await deleteOpen();
          row.at = new Date().toISOString();
          if (row.status === 'deleted') state.actions++;
          console.log(TAG, row.status, who);
        }
        ui.rerender();
        if (row.status === 'rate limited') { finish('Rate limit seen. Stopped; try again later.'); return; }
      }
      ui.counts();
      await backToList();
      await sleep(jitter(CONFIG.minDelay, CONFIG.maxDelay));
    }
    finish(CONFIG.dryRun
      ? `Dry run: ${state.rows.size} of ${state.opened} requests would be deleted (cap per real run: ${CONFIG.maxActions}).`
      : `Done. Deleted ${state.actions} of ${state.opened} requests opened.`);
  }

  function finish(msg) {
    state.running = false;
    api.running = false;
    removeTap();
    ui.status(msg);
    ui.counts();
    console.log(TAG, msg);
  }
  function stop() { state.stop = true; ui.status('Stopping after the current request...'); }

  function data() {
    return { me: state.me, dryRun: CONFIG.dryRun, opened: state.opened, requests: [...state.rows.values()], generatedAt: new Date().toISOString() };
  }
  function exportData(fmt = 'json') {
    if (fmt === 'csv') download(toCsv(['from', 'reasons', 'status', 'at', 'preview', 'conversationId'], [...state.rows.values()]), 'csv', 'text/csv');
    else download(JSON.stringify(data(), null, 2), 'json', 'application/json');
  }

  // ---------------------------------------------------------------- panel (Shadow DOM, textContent only)
  const ui = (() => {
    const host = document.createElement('div');
    host.id = 'xactions-' + ID;
    host.style.cssText = 'position:fixed;bottom:12px;right:12px;z-index:2147483647;';
    const root = host.attachShadow({ mode: 'open' });
    const css = document.createElement('style');
    css.textContent = `
      .box{width:360px;max-height:60vh;display:flex;flex-direction:column;background:#0f1419;color:#e7e9ea;
        font:13px/1.4 system-ui,sans-serif;border:1px solid #2f3336;border-radius:12px;box-shadow:0 8px 28px rgba(0,0,0,.5)}
      .hd{display:flex;align-items:center;justify-content:space-between;padding:10px 12px;border-bottom:1px solid #2f3336;cursor:move}
      .hd b{font-size:14px}
      .x{background:none;border:0;color:#71767b;font-size:16px;cursor:pointer}
      .mode{margin:8px 12px 0;padding:4px 8px;border-radius:6px;font-weight:700;text-align:center}
      .dry{background:#003a1f;color:#00ba7c}.live{background:#3a0008;color:#f4212e}
      .st{padding:8px 12px;color:#71767b}
      .ct{padding:0 12px 8px}
      .bt{display:flex;flex-wrap:wrap;gap:6px;padding:0 12px 10px}
      button.b{background:#1d9bf0;color:#fff;border:0;border-radius:999px;padding:6px 12px;font-weight:600;cursor:pointer}
      button.s{background:#2f3336}
      .ls{overflow:auto;border-top:1px solid #2f3336}
      .row{padding:8px 12px;border-bottom:1px solid #16181c}
      .mt{color:#71767b;font-size:12px}
      .rs{color:#ffd400;font-size:12px}
      .tx{white-space:pre-wrap;word-break:break-word}`;
    const box = document.createElement('div');
    box.className = 'box';
    const hd = document.createElement('div');
    hd.className = 'hd';
    const title = document.createElement('b');
    title.textContent = '📨 DM Requests Cleaner';
    const close = document.createElement('button');
    close.className = 'x';
    close.textContent = '✕';
    hd.append(title, close);
    const mode = document.createElement('div');
    mode.className = 'mode ' + (CONFIG.dryRun ? 'dry' : 'live');
    mode.textContent = CONFIG.dryRun ? 'DRY RUN: nothing will be deleted' : `LIVE: will delete up to ${CONFIG.maxActions} requests`;
    const st = document.createElement('div');
    st.className = 'st';
    st.textContent = 'Ready. Click Start on your Message requests page.';
    const ct = document.createElement('div');
    ct.className = 'ct';
    const bt = document.createElement('div');
    bt.className = 'bt';
    const mk = (label, fn, cls = 'b') => { const b = document.createElement('button'); b.className = cls; b.textContent = label; b.addEventListener('click', fn); bt.appendChild(b); };
    mk('Start', () => start());
    mk('Stop', () => stop(), 'b s');
    mk('Export CSV', () => exportData('csv'), 'b s');
    mk('Export JSON', () => exportData('json'), 'b s');
    const ls = document.createElement('div');
    ls.className = 'ls';
    box.append(hd, mode, st, ct, bt, ls);
    root.append(css, box);
    document.body.appendChild(host);

    close.addEventListener('click', () => { stop(); host.remove(); });
    let drag = null;
    hd.addEventListener('mousedown', (e) => { drag = { x: e.clientX - host.offsetLeft, y: e.clientY - host.offsetTop }; });
    window.addEventListener('mousemove', (e) => { if (drag) { host.style.left = (e.clientX - drag.x) + 'px'; host.style.top = (e.clientY - drag.y) + 'px'; host.style.right = 'auto'; host.style.bottom = 'auto'; } });
    window.addEventListener('mouseup', () => { drag = null; });

    function rowEl(r) {
      const d = document.createElement('div');
      d.className = 'row';
      const meta = document.createElement('div');
      meta.className = 'mt';
      meta.textContent = `${r.from} · ${r.status}`;
      const rs = document.createElement('div');
      rs.className = 'rs';
      rs.textContent = r.reasons;
      const tx = document.createElement('div');
      tx.className = 'tx';
      tx.textContent = r.preview.slice(0, 140) || '(no text)';
      d.append(meta, rs, tx);
      return d;
    }
    return {
      status(s) { st.textContent = s; },
      counts() { ct.textContent = `Opened: ${state.opened} · Match: ${state.rows.size} · Deleted: ${state.actions}`; },
      rerender() { ls.textContent = ''; [...state.rows.values()].slice(-300).reverse().forEach((r) => ls.append(rowEl(r))); this.counts(); },
    };
  })();

  // Responses that arrive before Start still help (the request list loads as you scroll).
  installTap();

  const api = { running: false, start, stop, data, export: exportData, _evaluate: evaluate, _ingestDm: ingestDm, _describe: describe };
  window.XActions = window.XActions || {};
  window.XActions[ID] = api;
  console.log(TAG, `Loaded (${CONFIG.dryRun ? 'dry run' : 'LIVE'}). Click Start in the panel, or run window.XActions.dmRequestsCleaner.start().`);
})();
