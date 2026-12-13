// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🪞 Impersonator Finder
 * ============================================================
 *
 * @name        impersonatorFinder.js
 * @description Search People for your display name, your handle and look-alike handle variants, and
 *              list accounts that resemble yours with a similarity score so you can review and report them yourself.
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
 * 3. Paste this entire script and press Enter, then click "Start"
 * 4. It opens your profile in the app to read your name, bio and photo, runs a few
 *    People searches (your name, your handle, extra queries you add), then opens a
 *    short list of look-alike handles (yourname_, yourname1, y0urname ...) to see
 *    which exist. Each step waits a few seconds.
 * 5. Review the list. Each account has a score from 0 to 100 and the reasons.
 *    Open the profile and use X's own "Report" if it is impersonating you.
 * 6. Click "Export CSV" or "Export JSON" to keep the evidence.
 *
 * Console API: window.XActions.impersonatorFinder.start() / .stop() / .data() / .export('csv')
 *
 * Read-only: it never reports, blocks or messages anyone. The score adds up handle
 * and name distance after folding look-alike characters (0/o, 1/l/i, rn/m, vv/w,
 * Cyrillic а/е/о/р/с ...), the same profile photo URL, and shared bio words. A high
 * score means "look at this", not "this is a fake". X serves a re-uploaded copy of
 * your photo under a new URL, so "same photo" only catches exact reuse.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * username          Your handle without @. Empty = read it from the sidebar.
 * extraQueries      More People searches to run (other names you go by, your brand).
 * pagesPerQuery     How many times to scroll each People search.
 * checkVariants     Open look-alike handles directly to see if they exist.
 * maxVariantChecks  Most look-alike handles to open.
 * minScore          Hide accounts scoring below this.
 * delayMin          Shortest wait between page loads, in ms.
 * delayMax          Longest wait between page loads, in ms.
 */
(() => {
  'use strict';

  const CONFIG = {
    username: '',          // your handle without @, empty = read it from the sidebar
    extraQueries: [],      // more People searches, e.g. other names you use
    pagesPerQuery: 3,      // scrolls per People search
    checkVariants: true,   // open look-alike handles to see if they exist
    maxVariantChecks: 12,  // most look-alike handles to open
    minScore: 45,          // hide accounts scoring below this
    delayMin: 3000,        // ms, shortest wait between page loads
    delayMax: 6000,        // ms, longest wait between page loads
  };

  const ID = 'impersonatorFinder';
  const TAG = '🪞 [impersonatorFinder]';

  if (window.XActions && window.XActions[ID] && window.XActions[ID].running) {
    console.warn(TAG, 'Already running. Call window.XActions.impersonatorFinder.stop() first.');
    return;
  }

  // ---------------------------------------------------------------- helpers
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const jitter = (a, b) => Math.floor(a + Math.random() * Math.max(0, b - a));
  const HANDLE_RE = /^[A-Za-z0-9_]{1,15}$/;
  const toIso = (v) => { const t = v ? Date.parse(v) : NaN; return Number.isFinite(t) ? new Date(t).toISOString() : ''; };
  const today = () => new Date().toISOString().slice(0, 10);
  const numOf = (...v) => { for (const x of v) if (typeof x === 'number' && Number.isFinite(x)) return x; return null; };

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

  // ---------------------------------------------------------------- similarity
  const CYRILLIC = { 'а': 'a', 'е': 'e', 'о': 'o', 'р': 'p', 'с': 'c', 'х': 'x', 'у': 'y', 'і': 'i', 'ј': 'j', 'ѕ': 's', 'ԁ': 'd', 'ӏ': 'l', 'һ': 'h', 'ԛ': 'q', 'ԝ': 'w', 'ɡ': 'g', 'ο': 'o', 'α': 'a', 'ι': 'i', 'ν': 'v', 'κ': 'k', 'τ': 't' };
  /** Lowercase, strip accents and emoji, fold Cyrillic and Greek look-alikes. */
  function foldName(s) {
    return String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
      .replace(/./gu, (c) => CYRILLIC[c] || c)
      .replace(/[^\p{L}\p{N} ]+/gu, ' ').replace(/\s+/g, ' ').trim();
  }
  /** A handle reduced to its look: digits and doubled letters that read as letters are folded. */
  function skeleton(h) {
    return foldName(h).replace(/\s/g, '').replace(/_/g, '')
      .replace(/rn/g, 'm').replace(/vv/g, 'w').replace(/cl/g, 'd')
      .replace(/0/g, 'o').replace(/[1i|]/g, 'l').replace(/3/g, 'e').replace(/4/g, 'a').replace(/5/g, 's')
      .replace(/7/g, 't').replace(/8/g, 'b').replace(/9/g, 'g');
  }
  function lev(a, b) {
    if (a === b) return 0;
    if (!a.length) return b.length;
    if (!b.length) return a.length;
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const cur = [i];
      for (let j = 1; j <= b.length; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
      prev = cur;
    }
    return prev[b.length];
  }
  const sim = (a, b) => (a || b ? 1 - lev(a, b) / Math.max(a.length, b.length) : 0);
  const avatarKey = (u) => String(u || '').replace(/_(normal|bigger|mini|200x200|400x400)(?=\.\w+$)/, '').replace(/^https?:/, '');
  function words(s) { return new Set(foldName(s).split(' ').filter((w) => w.length >= 3)); }
  function jaccard(a, b) {
    if (!a.size || !b.size) return 0;
    let inter = 0;
    for (const w of a) if (b.has(w)) inter++;
    return inter / (a.size + b.size - inter);
  }

  /** Score 0..100 and reasons for how much `u` looks like `me`. */
  function score(me, u, now = Date.now()) {
    const reasons = [];
    const hs = sim(skeleton(me.handle), skeleton(u.handle));
    const ns = me.name ? sim(foldName(me.name), foldName(u.name)) : 0;
    const bio = jaccard(words(me.bio), words(u.bio));
    const sameAvatar = !!me.avatar && !/default_profile/.test(me.avatar) && avatarKey(me.avatar) === avatarKey(u.avatar);
    let s = 100 * (0.45 * hs + 0.4 * ns + 0.15 * bio);
    if (hs >= 0.8) reasons.push(hs === 1 ? 'handle reads the same as yours' : `handle ${Math.round(hs * 100)}% like yours`);
    if (ns >= 0.8) reasons.push(ns === 1 ? 'same display name' : `name ${Math.round(ns * 100)}% like yours`);
    if (bio >= 0.2) reasons.push(`bio shares ${Math.round(bio * 100)}% of words`);
    if (sameAvatar) { s += 30; reasons.push('same profile photo URL'); }
    if (ns === 1 && me.handle.toLowerCase() !== u.handle.toLowerCase()) s += 10;
    const age = u.createdAt ? (now - Date.parse(u.createdAt)) / 86400000 : NaN;
    if (age < 90) { s += 5; reasons.push(`account ${Math.floor(age)} days old`); }
    return { score: Math.max(0, Math.min(100, Math.round(s))), handleSim: hs, nameSim: ns, bioOverlap: bio, sameAvatar, reasons };
  }

  /** Look-alike handles for a handle, most likely first, valid on X (1-15 of A-Z 0-9 _). */
  function variants(handle) {
    const h = handle.toLowerCase();
    const out = [];
    const add = (v) => { if (HANDLE_RE.test(v) && v.toLowerCase() !== h && !out.includes(v.toLowerCase())) out.push(v.toLowerCase()); };
    add(h + '_'); add('_' + h); add(h + '1'); add(h + 'x'); add('the' + h); add('real' + h); add(h + 'official'); add(h + '0');
    if (h.includes('_')) add(h.replace(/_/g, ''));
    const swaps = [['o', '0'], ['l', '1'], ['i', '1'], ['i', 'l'], ['l', 'i'], ['e', '3'], ['a', '4'], ['s', '5'], ['m', 'rn'], ['w', 'vv']];
    for (const [from, to] of swaps) {
      let idx = h.indexOf(from);
      while (idx !== -1) { add(h.slice(0, idx) + to + h.slice(idx + from.length)); idx = h.indexOf(from, idx + 1); }
    }
    for (let i = 0; i < h.length - 1; i++) {
      if (h[i] !== h[i + 1]) add(h.slice(0, i) + h[i + 1] + h[i] + h.slice(i + 2)); // swap neighbours
    }
    for (let i = 0; i < h.length; i++) add(h.slice(0, i + 1) + h[i] + h.slice(i + 1)); // double a letter
    for (let d = 2; d <= 9; d++) add(h + d);
    return out;
  }

  // ---------------------------------------------------------------- state
  const state = {
    running: false,
    stop: false,
    saw429: false,
    lastOpAt: {},
    me: null,
    meHandle: '',
    found: new Map(),   // handle(lower) -> row
    variantHits: [],
    lastUserByName: null,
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

  function parseUser(res) {
    const u = res && (res.result || res);
    if (!u || !u.rest_id || u.__typename === 'UserUnavailable') return null;
    const L = u.legacy || {};
    const C = u.core || {};
    return {
      id: String(u.rest_id),
      handle: C.screen_name || L.screen_name || '',
      name: C.name || L.name || '',
      bio: (u.profile_bio && u.profile_bio.description) || L.description || '',
      avatar: (u.avatar && u.avatar.image_url) || L.profile_image_url_https || '',
      createdAt: toIso(C.created_at || L.created_at),
      followers: numOf(L.followers_count, u.relationship_counts && u.relationship_counts.followers),
      verified: !!(u.is_blue_verified || (u.verification && u.verification.verified) || L.verified),
      suspended: false,
    };
  }
  function collectUsers(node, out) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const n of node) collectUsers(n, out); return; }
    if (typeof node.entryId === 'string' && node.entryId.includes('promoted')) return;
    if (node.user_results && node.user_results.result) {
      const u = parseUser(node.user_results);
      if (u && u.handle) out.push(u);
      return;
    }
    for (const k of Object.keys(node)) collectUsers(node[k], out);
  }

  function handlePayload(op, payload) {
    state.lastOpAt[op] = Date.now();
    if (!state.running) return;
    if (op === 'UserByScreenName') {
      const r = payload && payload.data && payload.data.user;
      state.lastUserByName = r ? parseUser(r) : null;
      return;
    }
    if (op === 'SearchTimeline') {
      const users = [];
      try { collectUsers(payload, users); } catch (e) { return; }
      for (const u of users) consider(u, 'search');
    }
  }

  function consider(u, via) {
    const me = state.me;
    if (!me || u.id === me.id || u.handle.toLowerCase() === me.handle.toLowerCase()) return;
    const key = u.handle.toLowerCase();
    if (state.found.has(key)) { const r = state.found.get(key); if (!r.via.includes(via)) r.via += ', ' + via; return; }
    const s = score(me, u);
    const row = {
      handle: u.handle,
      name: u.name,
      score: s.score,
      reasons: s.reasons.join('; '),
      handleSim: Math.round(s.handleSim * 100),
      nameSim: Math.round(s.nameSim * 100),
      bioOverlap: Math.round(s.bioOverlap * 100),
      sameAvatar: s.sameAvatar,
      createdAt: u.createdAt,
      followers: u.followers,
      verified: u.verified,
      bio: u.bio.replace(/\s+/g, ' ').slice(0, 200),
      url: `https://x.com/${u.handle}`,
      via,
    };
    state.found.set(key, row);
    if (row.score >= CONFIG.minScore) ui.rerender();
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

  /** Open /handle in the app and return the user X answers with, or null. */
  async function lookUp(handle) {
    state.lastUserByName = null;
    const t0 = Date.now();
    goTo(`/${handle}`);
    await waitForOp(['UserByScreenName'], t0, 10000);
    const u = state.lastUserByName;
    return u && u.handle.toLowerCase() === handle.toLowerCase() ? u : null;
  }

  async function searchPeople(q) {
    const t0 = Date.now();
    goTo(`/search?q=${encodeURIComponent(q)}&src=typed_query&f=user`);
    await waitForOp(['SearchTimeline'], t0, 10000);
    for (let i = 0; i < CONFIG.pagesPerQuery && !state.stop; i++) {
      if (rateLimited()) return false;
      const since = Date.now();
      window.scrollTo(0, document.body.scrollHeight);
      const more = await waitForOp(['SearchTimeline'], since, 6000);
      await sleep(jitter(1200, 2400));
      if (!more) break;
    }
    return !rateLimited();
  }

  // ---------------------------------------------------------------- run
  async function start() {
    if (state.running) return;
    state.meHandle = myHandle();
    if (!HANDLE_RE.test(state.meHandle)) { ui.status('Could not find your handle. Set CONFIG.username and paste again.'); return; }
    state.running = true;
    state.stop = false;
    state.saw429 = false;
    api.running = true;
    installTap();

    ui.status('Reading your profile...');
    if (location.pathname.toLowerCase() === '/' + state.meHandle.toLowerCase()) { goTo('/explore'); await sleep(1500); }
    state.me = await lookUp(state.meHandle);
    if (!state.me) {
      state.me = { id: '', handle: state.meHandle, name: '', bio: '', avatar: '', createdAt: '' };
      console.warn(TAG, 'Could not read your profile from X; scoring by handle only.');
    }
    console.log(TAG, `Looking for accounts like @${state.me.handle} (${state.me.name})`);

    const queries = [...new Set([state.me.name, state.me.handle, ...CONFIG.extraQueries].map((q) => String(q || '').trim()).filter(Boolean))];
    for (const q of queries) {
      if (state.stop) break;
      if (rateLimited()) { finish(true); return; }
      ui.status(`People search: ${q}`);
      if (!(await searchPeople(q))) { finish(true); return; }
      await sleep(jitter(CONFIG.delayMin, CONFIG.delayMax));
    }

    if (CONFIG.checkVariants) {
      const list = variants(state.me.handle).filter((v) => !state.found.has(v)).slice(0, CONFIG.maxVariantChecks);
      for (const [i, v] of list.entries()) {
        if (state.stop) break;
        if (rateLimited()) { finish(true); return; }
        ui.status(`Checking look-alike handle ${i + 1}/${list.length}: @${v}`);
        const u = await lookUp(v);
        if (u) { state.variantHits.push(v); consider(u, 'look-alike handle'); }
        await sleep(jitter(CONFIG.delayMin, CONFIG.delayMax));
      }
    }
    goTo(`/${state.me.handle}`);
    finish(false);
  }

  function shown() {
    return [...state.found.values()].filter((r) => r.score >= CONFIG.minScore).sort((a, b) => b.score - a.score);
  }
  function finish(limited) {
    state.running = false;
    api.running = false;
    removeTap();
    const rows = shown();
    const msg = `${limited ? 'Rate limited, partial result. ' : 'Done. '}${state.found.size} accounts seen, ${rows.length} at score ${CONFIG.minScore}+. Review them yourself; nothing was reported.`;
    ui.status(msg);
    console.log(TAG, msg);
    if (rows.length) console.table(rows.map((r) => ({ score: r.score, handle: '@' + r.handle, name: r.name, reasons: r.reasons })));
  }
  function stop() { state.stop = true; ui.status('Stopping after the current step...'); }

  function data() {
    return { me: state.me, minScore: CONFIG.minScore, accounts: shown(), allSeen: state.found.size, lookAlikeHandlesThatExist: state.variantHits, generatedAt: new Date().toISOString() };
  }
  function exportData(fmt = 'json') {
    if (fmt === 'csv') download(toCsv(['score', 'handle', 'name', 'reasons', 'handleSim', 'nameSim', 'bioOverlap', 'sameAvatar', 'createdAt', 'followers', 'verified', 'via', 'url', 'bio'], shown()), 'csv', 'text/csv');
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
      .box{width:380px;max-height:70vh;display:flex;flex-direction:column;background:#0f1419;color:#e7e9ea;
        font:13px/1.4 system-ui,sans-serif;border:1px solid #2f3336;border-radius:12px;box-shadow:0 8px 28px rgba(0,0,0,.5)}
      .hd{display:flex;align-items:center;justify-content:space-between;padding:10px 12px;border-bottom:1px solid #2f3336;cursor:move}
      .hd b{font-size:14px}
      .x{background:none;border:0;color:#71767b;font-size:16px;cursor:pointer}
      .st{padding:8px 12px;color:#71767b}
      .ct{padding:0 12px 8px}
      .bt{display:flex;flex-wrap:wrap;gap:6px;padding:0 12px 10px}
      button.b{background:#1d9bf0;color:#fff;border:0;border-radius:999px;padding:6px 12px;font-weight:600;cursor:pointer}
      button.s{background:#2f3336}
      .ls{overflow:auto;border-top:1px solid #2f3336}
      .row{padding:8px 12px;border-bottom:1px solid #16181c;display:flex;gap:10px}
      .sc{min-width:34px;height:34px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-weight:700;background:#2f3336}
      .hi{background:#3a0008;color:#f4212e}.md{background:#3a2a00;color:#ffd400}
      .row a{color:#1d9bf0;text-decoration:none}
      .mt{color:#71767b;font-size:12px}
      .rs{color:#e7e9ea;font-size:12px}`;
    const box = document.createElement('div');
    box.className = 'box';
    const hd = document.createElement('div');
    hd.className = 'hd';
    const title = document.createElement('b');
    title.textContent = '🪞 Impersonator Finder';
    const close = document.createElement('button');
    close.className = 'x';
    close.textContent = '✕';
    hd.append(title, close);
    const st = document.createElement('div');
    st.className = 'st';
    st.textContent = 'Ready. Click Start. Nothing is reported for you.';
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
      const sc = document.createElement('div');
      sc.className = 'sc ' + (r.score >= 75 ? 'hi' : r.score >= 55 ? 'md' : '');
      sc.textContent = String(r.score);
      const body = document.createElement('div');
      const a = document.createElement('a');
      a.href = r.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = `@${r.handle}`;
      const nm = document.createElement('div');
      nm.textContent = r.name;
      const meta = document.createElement('div');
      meta.className = 'mt';
      meta.textContent = `${r.createdAt ? 'joined ' + r.createdAt.slice(0, 10) : ''}${r.followers !== null ? ' · ' + r.followers + ' followers' : ''}${r.verified ? ' · verified' : ''} · via ${r.via}`;
      const rs = document.createElement('div');
      rs.className = 'rs';
      rs.textContent = r.reasons || 'weak resemblance';
      body.append(a, nm, meta, rs);
      d.append(sc, body);
      return d;
    }
    return {
      status(s) { st.textContent = s; },
      counts() { ct.textContent = `Accounts seen: ${state.found.size} · Score ${CONFIG.minScore}+: ${shown().length}`; },
      rerender() { ls.textContent = ''; shown().slice(0, 200).forEach((r) => ls.append(rowEl(r))); },
    };
  })();

  const api = { running: false, start, stop, data, export: exportData, _score: score, _variants: variants, _skeleton: skeleton };
  window.XActions = window.XActions || {};
  window.XActions[ID] = api;
  console.log(TAG, 'Loaded. Click Start in the panel, or run window.XActions.impersonatorFinder.start().');
})();
