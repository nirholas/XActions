// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 💬 Bulk Who Can Reply
 * ============================================================
 *
 * @name        bulkWhoCanReply.js
 * @description Change "who can reply" on many of your own posts at once, picked by age, keyword
 *              or media, using the post menu X already offers. Dry run by default.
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
 * 3. Set the filters and `setTo` in CONFIG below
 * 4. Paste this entire script and press Enter, then click "Start"
 * 5. First run is a dry run: it opens your Posts tab in the app, collects matching
 *    posts and lists what it would change. Nothing is changed.
 * 6. To apply, set `dryRun: false`, paste again and click "Start". For each post it
 *    opens the post, clicks the "..." menu, "Change who can reply", then your choice.
 *
 * Console API: window.XActions.bulkWhoCanReply.start() / .stop() / .data() / .export('csv')
 *
 * Only top-level posts can change who can reply; replies and reposts are skipped.
 * The current setting is read from X's own data (`conversation_control`), so posts
 * already set to your choice are skipped. Posts it changed are remembered in
 * localStorage so a second run does not redo them. It stops at the first sign of a
 * rate limit. Menu labels are matched in English.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * dryRun          true = only list what would change. Set false to apply.
 * setTo           'everyone', 'following' (accounts you follow), 'verified' or
 *                 'mentioned' (only accounts you mention).
 * olderThanDays   Only posts at least this many days old (0 = any age).
 * newerThanDays   Only posts at most this many days old (0 = no limit).
 * keywords        Only posts containing one of these words (empty = all).
 * hasMedia        'any', 'yes' (only posts with photos/video) or 'no'.
 * maxActions      Most posts to change in one run.
 * maxScan         Stop collecting after this many of your posts.
 * minDelay        Shortest wait between two changes, in ms.
 * maxDelay        Longest wait between two changes, in ms.
 * username        Your handle without @. Empty = read it from the sidebar.
 */
(() => {
  'use strict';

  const CONFIG = {
    dryRun: true,          // true = list only, false = change the setting
    setTo: 'following',    // 'everyone', 'following', 'verified' or 'mentioned'
    olderThanDays: 30,     // only posts at least this old (0 = any)
    newerThanDays: 0,      // only posts at most this old (0 = no limit)
    keywords: [],          // only posts containing one of these words (empty = all)
    hasMedia: 'any',       // 'any', 'yes' or 'no'
    maxActions: 25,        // most posts to change per run
    maxScan: 1500,         // stop collecting after this many of your posts
    minDelay: 3000,        // ms, shortest wait between changes
    maxDelay: 7000,        // ms, longest wait between changes
    username: '',          // your handle without @, empty = read it from the sidebar
  };

  const ID = 'bulkWhoCanReply';
  const TAG = '💬 [bulkWhoCanReply]';
  const LS_DONE = `xactions.${ID}.done`;
  const TARGETS = {
    everyone: { label: /^\s*everyone\s*$/i, policy: '' },
    following: { label: /accounts you follow|people you follow/i, policy: 'Community' },
    verified: { label: /verified accounts/i, policy: 'Verified' },
    mentioned: { label: /only accounts you mention|only people you mention/i, policy: 'ByInvitation' },
  };

  if (window.XActions && window.XActions[ID] && window.XActions[ID].running) {
    console.warn(TAG, 'Already running. Call window.XActions.bulkWhoCanReply.stop() first.');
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
  function loadDone() {
    try { return new Set(JSON.parse(localStorage.getItem(LS_DONE) || '[]')); } catch (e) { return new Set(); }
  }
  function saveDone(set) {
    try { localStorage.setItem(LS_DONE, JSON.stringify([...set].slice(-5000))); } catch (e) { /* quota: not fatal */ }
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
  function pressEscape() {
    const t = document.activeElement || document.body;
    t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
  }

  // ---------------------------------------------------------------- state
  const state = {
    running: false,
    stop: false,
    saw429: false,
    lastOpAt: {},
    me: '',
    scanned: new Set(),
    candidates: new Map(), // id -> row
    newCount: 0,
    actions: 0,
    done: new Set(),
    log: [],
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
        const method = String((args[1] && args[1].method) || (args[0] && args[0].method) || 'GET').toUpperCase();
        const m = url.match(GQL);
        if (m) {
          if (res.status === 429) state.saw429 = true;
          res.clone().json()
            .then((p) => { if (method === 'POST') noteWrite(m[1], res.status, p); handlePayload(m[1], p); })
            .catch(() => { if (method === 'POST') noteWrite(m[1], res.status, null); });
        }
      } catch (e) { /* never break the page */ }
      return res;
    };
    XMLHttpRequest.prototype.open = function xaOpen(method, url, ...rest) {
      this.__xaUrl = String(url);
      this.__xaMethod = String(method || 'GET').toUpperCase();
      return origOpen.call(this, method, url, ...rest);
    };
    XMLHttpRequest.prototype.send = function xaSend(...args) {
      const m = this.__xaUrl && this.__xaUrl.match(GQL);
      if (m) {
        this.addEventListener('load', () => {
          if (this.status === 429) state.saw429 = true;
          let payload = null;
          try { payload = JSON.parse(this.responseText); } catch (e) { /* not JSON */ }
          if (this.__xaMethod === 'POST') noteWrite(m[1], this.status, payload);
          if (payload) handlePayload(m[1], payload);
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
  // ---------------------------------------------------------------- write confirmation
  // X reads with GET and writes with POST. After a click, a POST GraphQL answer without
  // errors is X saying the change was made, whatever the operation is called today.
  const writes = [];
  function noteWrite(op, status, payload) {
    const errors = payload && Array.isArray(payload.errors) && payload.errors.length;
    writes.push({ op, at: Date.now(), ok: status < 400 && !errors, error: errors ? String(payload.errors[0].message || '') : (status >= 400 ? 'HTTP ' + status : '') });
    if (writes.length > 50) writes.shift();
  }
  /** null when X confirmed a write since t0; otherwise why not ('unconfirmed', or X's refusal). */
  async function confirmWrite(t0, ms = 6000) {
    const hit = await waitFor(() => writes.find((w) => w.at >= t0), ms);
    if (!hit) return 'unconfirmed';
    return hit.ok ? null : `refused by X (${hit.op}${hit.error ? ': ' + hit.error.slice(0, 80) : ''})`;
  }


  function collectTweetNodes(node, out) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const n of node) collectTweetNodes(n, out); return; }
    if (typeof node.entryId === 'string' && node.entryId.includes('promoted')) return;
    const c = node.__typename === 'TweetWithVisibilityResults' ? node.tweet : node;
    if (c && c.rest_id && c.legacy && typeof c.legacy.full_text === 'string') { out.push(c); return; }
    for (const k of Object.keys(node)) collectTweetNodes(node[k], out);
  }
  function parseTweet(raw) {
    const L = raw.legacy || {};
    const u = raw.core && raw.core.user_results && raw.core.user_results.result;
    const handle = (u && ((u.core && u.core.screen_name) || (u.legacy && u.legacy.screen_name))) || '';
    const note = raw.note_tweet && raw.note_tweet.note_tweet_results && raw.note_tweet.note_tweet_results.result &&
      raw.note_tweet.note_tweet_results.result.text;
    const media = (L.extended_entities && L.extended_entities.media) || (L.entities && L.entities.media) || [];
    const cc = L.conversation_control || raw.conversation_control || null;
    return {
      id: String(raw.rest_id),
      handle,
      text: note || L.full_text || '',
      createdAt: toIso(L.created_at),
      isRetweet: !!L.retweeted_status_result,
      isReply: !!L.in_reply_to_status_id_str,
      hasMedia: media.length > 0,
      policy: cc && cc.policy ? String(cc.policy) : '',
    };
  }

  function handlePayload(op, payload) {
    state.lastOpAt[op] = Date.now();
    if (!state.running) return;
    const nodes = [];
    try { collectTweetNodes(payload, nodes); } catch (e) { return; }
    for (const raw of nodes) {
      try { consider(parseTweet(raw)); } catch (e) { /* skip malformed node */ }
    }
  }

  /** True when the post passes every filter. */
  function matches(t, now = Date.now()) {
    if (t.isRetweet || t.isReply) return false;
    const ageDays = t.createdAt ? (now - Date.parse(t.createdAt)) / 86400000 : NaN;
    if (CONFIG.olderThanDays > 0 && !(ageDays >= CONFIG.olderThanDays)) return false;
    if (CONFIG.newerThanDays > 0 && !(ageDays <= CONFIG.newerThanDays)) return false;
    if (CONFIG.hasMedia === 'yes' && !t.hasMedia) return false;
    if (CONFIG.hasMedia === 'no' && t.hasMedia) return false;
    if (CONFIG.keywords.length) {
      const text = t.text.toLowerCase();
      if (!CONFIG.keywords.some((k) => text.includes(String(k).toLowerCase()))) return false;
    }
    const target = TARGETS[CONFIG.setTo];
    if (target && (t.policy || '') === target.policy) return false;
    return true;
  }

  function consider(t) {
    if (!state.me || t.handle.toLowerCase() !== state.me.toLowerCase()) return;
    if (state.scanned.has(t.id)) return;
    state.scanned.add(t.id);
    state.newCount++;
    // Keyed by id AND target: a post changed to 'following' last run must still be changeable to 'everyone' now.
    if (!matches(t) || state.done.has(`${t.id}:${CONFIG.setTo}`)) return;
    const row = {
      id: t.id,
      url: `https://x.com/${state.me}/status/${t.id}`,
      date: t.createdAt,
      current: t.policy || 'everyone',
      setTo: CONFIG.setTo,
      text: t.text.replace(/\s+/g, ' ').slice(0, 200),
      status: 'pending',
    };
    state.candidates.set(t.id, row);
    ui.addRow(row);
    ui.counts();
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

  async function collect() {
    const path = `/${state.me}`;
    const t0 = Date.now();
    goTo(path);
    await waitForOp(['UserTweets'], t0, 10000);
    let empty = 0;
    while (!state.stop && empty < 4 && state.scanned.size < CONFIG.maxScan) {
      if (rateLimited()) return false;
      const before = state.newCount;
      const since = Date.now();
      window.scrollTo(0, document.body.scrollHeight);
      await waitForOp(['UserTweets'], since, 8000);
      await sleep(jitter(1500, 3000));
      empty = state.newCount === before ? empty + 1 : 0;
      ui.status(`Collecting... ${state.scanned.size} posts read, ${state.candidates.size} match`);
    }
    return !rateLimited();
  }

  // ---------------------------------------------------------------- action
  function focalArticle(id) {
    return [...document.querySelectorAll('article[data-testid="tweet"]')]
      .find((a) => a.querySelector(`a[href$="/status/${id}"] time`));
  }

  /** Open the post and change its reply setting. Returns 'changed' or a reason. */
  async function applyTo(row) {
    const t0 = Date.now();
    goTo(`/${state.me}/status/${row.id}`);
    await waitForOp(['TweetDetail'], t0, 10000);
    const art = await waitFor(() => focalArticle(row.id), 8000);
    if (!art) return 'post not found on page';
    const caret = art.querySelector('[data-testid="caret"]');
    if (!caret) return 'no menu button';
    caret.click();
    const item = await waitFor(() => [...document.querySelectorAll('[role="menuitem"]')]
      .find((m) => /who can reply/i.test(m.textContent || '')), 3000);
    if (!item) { pressEscape(); return 'menu has no "Change who can reply"'; }
    item.click();
    const target = TARGETS[CONFIG.setTo];
    // The smallest element whose text names the choice, so a wrapper holding every option is never picked.
    const option = await waitFor(() => [...document.querySelectorAll('[role="menuitem"], [role="radio"], [role="option"], [role="dialog"] [role="button"], [role="dialog"] label')]
      .filter((m) => target.label.test((m.textContent || '').trim()))
      .sort((a, b) => (a.textContent || '').length - (b.textContent || '').length)[0], 4000);
    if (!option) { pressEscape(); return 'option not found'; }
    const tClick = Date.now();
    option.click();
    await sleep(jitter(600, 1100));
    const sheet = document.querySelector('[data-testid="confirmationSheetConfirm"]');
    if (sheet) { sheet.click(); await sleep(jitter(500, 900)); }
    if (rateLimited()) return 'rate limited';
    const why = await confirmWrite(tClick);
    return why || 'changed';
  }

  // ---------------------------------------------------------------- run
  async function start() {
    if (state.running) return;
    if (!TARGETS[CONFIG.setTo]) { ui.status(`Unknown setTo "${CONFIG.setTo}".`); return; }
    state.me = myHandle();
    if (!HANDLE_RE.test(state.me)) { ui.status('Could not find your handle. Set CONFIG.username and paste again.'); return; }
    state.running = true;
    state.stop = false;
    state.saw429 = false;
    state.done = loadDone();
    api.running = true;
    installTap();
    console.log(TAG, `${CONFIG.dryRun ? 'DRY RUN' : 'LIVE'}: set who can reply to "${CONFIG.setTo}" on @${state.me}'s posts`);

    const ok = await collect();
    if (!ok) { finish('Rate limited while collecting. Stopped.'); return; }
    const list = [...state.candidates.values()];
    if (CONFIG.dryRun) {
      list.forEach((r) => { r.status = 'would change'; });
      ui.rerender();
      finish(`Dry run: ${list.length} posts would change (cap per real run: ${CONFIG.maxActions}). Set dryRun: false to apply.`);
      return;
    }
    for (const row of list) {
      if (state.stop || state.actions >= CONFIG.maxActions) break;
      if (rateLimited()) { finish('Rate limit seen. Stopped; try again later.'); return; }
      ui.status(`Changing ${state.actions + 1} of ${Math.min(list.length, CONFIG.maxActions)}...`);
      let result;
      try { result = await applyTo(row); } catch (e) { result = 'error: ' + e.message; }
      row.status = result;
      row.at = new Date().toISOString();
      state.log.push({ ...row });
      if (result === 'unconfirmed') state.actions++; // a click happened: it counts toward the cap
      if (result === 'changed') {
        state.actions++;
        state.done.add(`${row.id}:${CONFIG.setTo}`);
        saveDone(state.done);
      }
      ui.rerender();
      console.log(TAG, result, row.url);
      if (result === 'rate limited') { finish('Rate limit seen. Stopped; try again later.'); return; }
      await sleep(jitter(CONFIG.minDelay, CONFIG.maxDelay));
    }
    finish(`Done. Changed ${state.actions} posts.`);
  }

  function finish(msg) {
    state.running = false;
    api.running = false;
    removeTap();
    ui.status(msg);
    console.log(TAG, msg);
  }
  function stop() { state.stop = true; ui.status('Stopping after the current step...'); }

  function data() {
    return { me: state.me, dryRun: CONFIG.dryRun, setTo: CONFIG.setTo, scanned: state.scanned.size, posts: [...state.candidates.values()], generatedAt: new Date().toISOString() };
  }
  function exportData(fmt = 'json') {
    if (fmt === 'csv') download(toCsv(['date', 'url', 'current', 'setTo', 'status', 'at', 'text', 'id'], [...state.candidates.values()]), 'csv', 'text/csv');
    else download(JSON.stringify(data(), null, 2), 'json', 'application/json');
  }

  // ---------------------------------------------------------------- panel (Shadow DOM, textContent only)
  const ui = (() => {
    const host = document.createElement('div');
    host.id = 'xactions-' + ID;
    host.style.cssText = 'position:fixed;top:12px;right:12px;z-index:2147483647;';
    const root = host.attachShadow({ mode: 'open' });
    const css = document.createElement('style');
    css.textContent = `
      .box{width:370px;max-height:70vh;display:flex;flex-direction:column;background:#0f1419;color:#e7e9ea;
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
      .row a{color:#1d9bf0;text-decoration:none}
      .mt{color:#71767b;font-size:12px}
      .tx{white-space:pre-wrap;word-break:break-word}`;
    const box = document.createElement('div');
    box.className = 'box';
    const hd = document.createElement('div');
    hd.className = 'hd';
    const title = document.createElement('b');
    title.textContent = '💬 Bulk Who Can Reply';
    const close = document.createElement('button');
    close.className = 'x';
    close.textContent = '✕';
    hd.append(title, close);
    const mode = document.createElement('div');
    mode.className = 'mode ' + (CONFIG.dryRun ? 'dry' : 'live');
    mode.textContent = CONFIG.dryRun ? 'DRY RUN: nothing will change' : `LIVE: will change up to ${CONFIG.maxActions} posts`;
    const st = document.createElement('div');
    st.className = 'st';
    st.textContent = `Ready. Target: ${CONFIG.setTo}. Click Start.`;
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
    window.addEventListener('mousemove', (e) => { if (drag) { host.style.left = (e.clientX - drag.x) + 'px'; host.style.top = (e.clientY - drag.y) + 'px'; host.style.right = 'auto'; } });
    window.addEventListener('mouseup', () => { drag = null; });

    function rowEl(r) {
      const d = document.createElement('div');
      d.className = 'row';
      const meta = document.createElement('div');
      meta.className = 'mt';
      meta.textContent = `${r.date ? r.date.slice(0, 10) : ''} · now: ${r.current} · ${r.status}`;
      const tx = document.createElement('div');
      tx.className = 'tx';
      tx.textContent = r.text.slice(0, 140) || '(no text)';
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
      counts() { ct.textContent = `Read: ${state.scanned.size} · Match: ${state.candidates.size} · Changed: ${state.actions}`; },
      addRow(r) { if (ls.childElementCount < 300) ls.append(rowEl(r)); },
      rerender() { ls.textContent = ''; [...state.candidates.values()].slice(0, 300).forEach((r) => ls.append(rowEl(r))); this.counts(); },
    };
  })();

  const api = { running: false, start, stop, data, export: exportData, _matches: matches };
  window.XActions = window.XActions || {};
  window.XActions[ID] = api;
  console.log(TAG, `Loaded (${CONFIG.dryRun ? 'dry run' : 'LIVE'}). Click Start in the panel, or run window.XActions.bulkWhoCanReply.start().`);
})();
