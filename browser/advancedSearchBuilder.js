// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🧮 Advanced Search Builder
 * ============================================================
 *
 * @name        advancedSearchBuilder.js
 * @description A panel form for every X search operator with a live preview of the query,
 *              buttons to open it on the Top or Latest tab, and saved presets.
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
 * 4. Fill in the fields you need. The query preview updates as you type.
 *    On a search page, "Load current search" splits the current query back
 *    into the form.
 * 5. Press "Open Top" or "Open Latest" to run the search in this tab (no
 *    reload), "Copy" to copy the query, or "Save preset" to keep it.
 * 6. Console: XActions.advancedSearchBuilder.build({ from: 'nasa', minFaves: 100 })
 *    returns a query string; .open(query, 'live') runs it.
 *
 * Operators covered: all / any / none / exact words, hashtags, from:, to:,
 * @mentions, min_faves:, min_retweets:, min_replies:, filter:links, media,
 * images, videos, replies, quote, nativeretweets, blue_verified (each one
 * "only" or "exclude"), lang:, since:, until:, url:, list:, conversation_id:,
 * quoted_tweet_id:, near: and within: (these two may not work anymore), and
 * a free text box for anything else.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * defaultTab   Tab used by Enter in any field: 'live' (Latest) or 'top'.
 * maxPresets   How many presets to keep in localStorage.
 * startOpen    Show the panel expanded (false = minimized).
 */

(() => {
  'use strict';

  const CONFIG = {
    defaultTab: 'live', // 'live' (Latest) or 'top'; used when pressing Enter in a field
    maxPresets: 100,    // presets kept in localStorage
    startOpen: true,    // false = start minimized
  };

  const ID = 'advancedSearchBuilder';
  const LS_PRESETS = 'xactions.' + ID + '.presets';
  const LS_UI = 'xactions.' + ID + '.ui';
  const LS_DRAFT = 'xactions.' + ID + '.draft';

  const prev = window.XActions && window.XActions[ID];
  if (prev && typeof prev.destroy === 'function') { try { prev.destroy(); } catch (e) { /* ignore */ } }

  // ==========================================
  // FIELDS
  // ==========================================

  const TRI = [['', 'Any'], ['only', 'Only'], ['exclude', 'Exclude']];

  /** Every form field: key, label, kind and hint. The form and the query builder both read this. */
  const FIELDS = [
    { group: 'Words' },
    { key: 'allWords', label: 'All of these words', ph: 'what is happening' },
    { key: 'exactPhrase', label: 'This exact phrase', ph: 'happy hour' },
    { key: 'anyWords', label: 'Any of these words', ph: 'cats dogs' },
    { key: 'noneWords', label: 'None of these words', ph: 'giveaway promo' },
    { key: 'hashtags', label: 'These hashtags (any)', ph: '#ThrowbackThursday' },
    { group: 'Accounts' },
    { key: 'from', label: 'From these accounts (any)', ph: '@nasa @esa' },
    { key: 'to', label: 'To these accounts (replies to)', ph: '@nasa' },
    { key: 'mentions', label: 'Mentioning these accounts', ph: '@sfgate' },
    { key: 'list', label: 'Posts from a list (list ID)', ph: '1234567890' },
    { group: 'Engagement' },
    { key: 'minReplies', label: 'Min replies', kind: 'number' },
    { key: 'minFaves', label: 'Min likes', kind: 'number' },
    { key: 'minRetweets', label: 'Min reposts', kind: 'number' },
    { group: 'Filters' },
    { key: 'f_links', label: 'Links', kind: 'tri', op: 'links' },
    { key: 'f_media', label: 'Media (any)', kind: 'tri', op: 'media' },
    { key: 'f_images', label: 'Images', kind: 'tri', op: 'images' },
    { key: 'f_videos', label: 'Videos', kind: 'tri', op: 'videos' },
    { key: 'f_replies', label: 'Replies', kind: 'tri', op: 'replies' },
    { key: 'f_quote', label: 'Quote posts', kind: 'tri', op: 'quote' },
    { key: 'f_verified', label: 'Verified authors', kind: 'tri', op: 'blue_verified' },
    { key: 'retweets', label: 'Reposts', kind: 'select', options: [['', 'X default (hidden)'], ['include', 'Include'], ['only', 'Only reposts']] },
    { key: 'lang', label: 'Language code', ph: 'en, ja, es ...' },
    { group: 'Dates' },
    { key: 'since', label: 'Since (YYYY-MM-DD)', ph: '2025-01-01' },
    { key: 'until', label: 'Until (YYYY-MM-DD, exclusive)', ph: '2025-02-01' },
    { group: 'Other' },
    { key: 'url', label: 'Links to (url: domain or word)', ph: 'github.com' },
    { key: 'conversationId', label: 'In conversation (post ID)', ph: '1800000000000000000' },
    { key: 'quotedTweetId', label: 'Quoting post (post ID)', ph: '1800000000000000000' },
    { key: 'near', label: 'Near place (may not work anymore)', ph: 'Paris' },
    { key: 'within', label: 'Within (may not work anymore)', ph: '15mi or 10km' },
    { key: 'extra', label: 'Anything else (added as typed)', ph: '-is:retweet OR ...' },
  ];

  const FILTER_KEYS = FIELDS.filter((f) => f.kind === 'tri');

  function emptyFields() {
    const o = {};
    for (const f of FIELDS) if (f.key) o[f.key] = '';
    return o;
  }

  // ==========================================
  // QUERY BUILDING (pure)
  // ==========================================

  const words = (s) => String(s || '').trim().split(/\s+/).filter(Boolean);
  const handleList = (s) => words(String(s || '').replace(/,/g, ' '))
    .map((h) => h.replace(/^@/, ''))
    .filter((h) => /^[A-Za-z0-9_]{1,15}$/.test(h));
  const orGroup = (items) => (items.length > 1 ? '(' + items.join(' OR ') + ')' : items[0] || '');
  const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '').trim()) && !Number.isNaN(Date.parse(String(s).trim()));
  const posInt = (v) => { const n = parseInt(v, 10); return Number.isFinite(n) && n > 0 ? n : 0; };
  const digits = (s) => (String(s || '').match(/\d{5,25}/) || [''])[0];

  function buildQuery(input) {
    const f = Object.assign(emptyFields(), input || {});
    const parts = [];
    parts.push(...words(f.allWords));
    const phrase = String(f.exactPhrase || '').replace(/"/g, '').trim();
    if (phrase) parts.push('"' + phrase + '"');
    const any = words(f.anyWords);
    if (any.length) parts.push(orGroup(any));
    for (const w of words(f.noneWords)) parts.push('-' + w.replace(/^-+/, ''));
    const tags = words(String(f.hashtags || '').replace(/,/g, ' ')).map((t) => '#' + t.replace(/^#+/, '')).filter((t) => t.length > 1);
    if (tags.length) parts.push(orGroup(tags));
    const from = handleList(f.from).map((h) => 'from:' + h);
    if (from.length) parts.push(orGroup(from));
    const to = handleList(f.to).map((h) => 'to:' + h);
    if (to.length) parts.push(orGroup(to));
    const ments = handleList(f.mentions).map((h) => '@' + h);
    if (ments.length) parts.push(orGroup(ments));
    const list = String(f.list || '').trim();
    if (list) parts.push('list:' + (digits(list) || list.replace(/\s+/g, '')));
    if (posInt(f.minReplies)) parts.push('min_replies:' + posInt(f.minReplies));
    if (posInt(f.minFaves)) parts.push('min_faves:' + posInt(f.minFaves));
    if (posInt(f.minRetweets)) parts.push('min_retweets:' + posInt(f.minRetweets));
    for (const fk of FILTER_KEYS) {
      if (f[fk.key] === 'only') parts.push('filter:' + fk.op);
      else if (f[fk.key] === 'exclude') parts.push('-filter:' + fk.op);
    }
    if (f.retweets === 'include') parts.push('include:nativeretweets');
    else if (f.retweets === 'only') parts.push('filter:nativeretweets');
    const lang = String(f.lang || '').trim().toLowerCase();
    if (/^[a-z]{2,3}(-[a-z]{2,4})?$/.test(lang)) parts.push('lang:' + lang);
    if (isDate(f.since)) parts.push('since:' + String(f.since).trim());
    if (isDate(f.until)) parts.push('until:' + String(f.until).trim());
    const url = String(f.url || '').trim().replace(/^https?:\/\//, '').replace(/\s+/g, '');
    if (url) parts.push('url:' + url);
    const conv = digits(f.conversationId);
    if (conv) parts.push('conversation_id:' + conv);
    const qt = digits(f.quotedTweetId);
    if (qt) parts.push('quoted_tweet_id:' + qt);
    const near = String(f.near || '').replace(/"/g, '').trim();
    if (near) {
      parts.push(/\s/.test(near) ? 'near:"' + near + '"' : 'near:' + near);
      const within = String(f.within || '').trim().toLowerCase();
      if (/^\d+(\.\d+)?(mi|km)$/.test(within)) parts.push('within:' + within);
    }
    const extra = String(f.extra || '').trim();
    if (extra) parts.push(extra);
    return parts.filter(Boolean).join(' ');
  }

  /** Problems worth showing under the preview. */
  function warnings(input) {
    const f = Object.assign(emptyFields(), input || {});
    const out = [];
    if (f.since && !isDate(f.since)) out.push('Since is not a YYYY-MM-DD date, so it is left out.');
    if (f.until && !isDate(f.until)) out.push('Until is not a YYYY-MM-DD date, so it is left out.');
    if (isDate(f.since) && isDate(f.until) && f.since.trim() >= f.until.trim()) out.push('Since must be before Until (Until is exclusive).');
    for (const k of ['from', 'to', 'mentions']) {
      const raw = words(String(f[k] || '').replace(/,/g, ' '));
      if (raw.length !== handleList(f[k]).length) out.push('Some handles in "' + k + '" are not valid X handles and were left out.');
    }
    if (f.lang && !/^[a-z]{2,3}(-[a-z]{2,4})?$/i.test(String(f.lang).trim())) out.push('Language must be a code like en or pt-br.');
    if (f.near) out.push('near: and within: are not documented anymore and may return nothing.');
    if (f.within && !f.near) out.push('within: only works together with near:.');
    for (const k of ['minReplies', 'minFaves', 'minRetweets']) {
      if (f[k] !== '' && !posInt(f[k])) out.push(k + ' must be a whole number above 0.');
    }
    if ((f.conversationId && !digits(f.conversationId)) || (f.quotedTweetId && !digits(f.quotedTweetId))) out.push('Post IDs are numbers (the digits after /status/ in a post link).');
    return out;
  }

  /** Split a query string back into form fields; anything not understood goes to "extra". */
  function parseQuery(q) {
    const f = emptyFields();
    const extra = [];
    const add = (k, v) => { f[k] = f[k] ? f[k] + ' ' + v : v; };
    const filterKey = (op) => {
      const hit = FILTER_KEYS.find((fk) => fk.op === op.toLowerCase());
      return hit ? hit.key : null;
    };
    const tokens = String(q || '').match(/[A-Za-z_]+:"[^"]*"|-?"[^"]*"|\([^)]*\)|\S+/g) || [];
    for (const tok of tokens) {
      let m;
      if (/^"[^"]*"$/.test(tok)) {
        if (!f.exactPhrase) f.exactPhrase = tok.slice(1, -1);
        else extra.push(tok);
      } else if (/^\(.*\)$/.test(tok)) {
        const items = tok.slice(1, -1).split(/\s+OR\s+/).map((s) => s.trim()).filter(Boolean);
        const all = (re) => items.length > 0 && items.every((i) => re.test(i));
        if (all(/^from:\w+$/i)) add('from', items.map((i) => i.slice(5)).join(' '));
        else if (all(/^to:\w+$/i)) add('to', items.map((i) => i.slice(3)).join(' '));
        else if (all(/^@\w+$/)) add('mentions', items.map((i) => i.slice(1)).join(' '));
        else if (all(/^#\S+$/)) add('hashtags', items.join(' '));
        else if (all(/^[^\s:()"-][^\s:()"]*$/)) add('anyWords', items.join(' '));
        else extra.push(tok);
      } else if ((m = tok.match(/^(-?)filter:(\w+)$/i))) {
        if (m[2].toLowerCase() === 'nativeretweets' && !m[1]) f.retweets = 'only';
        else if (filterKey(m[2])) f[filterKey(m[2])] = m[1] ? 'exclude' : 'only';
        else extra.push(tok);
      } else if (/^include:nativeretweets$/i.test(tok)) {
        if (!f.retweets) f.retweets = 'include';
      } else if ((m = tok.match(/^from:(\w+)$/i))) add('from', m[1]);
      else if ((m = tok.match(/^to:(\w+)$/i))) add('to', m[1]);
      else if ((m = tok.match(/^@(\w+)$/))) add('mentions', m[1]);
      else if (/^#\S+$/.test(tok)) add('hashtags', tok);
      else if ((m = tok.match(/^min_faves:(\d+)$/i))) f.minFaves = m[1];
      else if ((m = tok.match(/^min_retweets:(\d+)$/i))) f.minRetweets = m[1];
      else if ((m = tok.match(/^min_replies:(\d+)$/i))) f.minReplies = m[1];
      else if ((m = tok.match(/^lang:(\S+)$/i))) f.lang = m[1];
      else if ((m = tok.match(/^since:(\d{4}-\d{2}-\d{2})$/i))) f.since = m[1];
      else if ((m = tok.match(/^until:(\d{4}-\d{2}-\d{2})$/i))) f.until = m[1];
      else if ((m = tok.match(/^url:(\S+)$/i))) f.url = m[1];
      else if ((m = tok.match(/^list:(\S+)$/i))) f.list = m[1];
      else if ((m = tok.match(/^conversation_id:(\d+)$/i))) f.conversationId = m[1];
      else if ((m = tok.match(/^quoted_tweet_id:(\d+)$/i))) f.quotedTweetId = m[1];
      else if ((m = tok.match(/^near:"?([^"]*)"?$/i))) f.near = m[1];
      else if ((m = tok.match(/^within:(\S+)$/i))) f.within = m[1];
      else if (/^-[^\s:]+$/.test(tok) && tok.length > 1) add('noneWords', tok.slice(1));
      else if (/^[^\s:]+$/.test(tok) && tok !== 'OR') add('allWords', tok);
      else extra.push(tok);
    }
    f.extra = extra.join(' ');
    return f;
  }

  // ==========================================
  // SMALL UTILITIES
  // ==========================================

  function lsGet(key, fallback) {
    try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : fallback; } catch (e) { return fallback; }
  }

  function lsSet(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch (e) {
      say('Could not save to localStorage (' + (e && e.name) + ').');
      return false;
    }
  }

  function navigate(path) {
    history.pushState({}, '', path);
    window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
  }

  function searchPath(q, tab) {
    return '/search?q=' + encodeURIComponent(q) + '&src=typed_query' + (tab === 'live' ? '&f=live' : '');
  }

  function open(query, tab) {
    const q = String(query || '').trim();
    if (!q) { say('The query is empty.'); return false; }
    navigate(searchPath(q, tab === 'top' ? 'top' : 'live'));
    say('Opened on ' + (tab === 'top' ? 'Top' : 'Latest') + ': ' + q);
    return true;
  }

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (e) {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.cssText = 'position:fixed;opacity:0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        return ok;
      } catch (e2) { return false; }
    }
  }

  // ==========================================
  // PRESETS
  // ==========================================

  function presets() { return lsGet(LS_PRESETS, []).filter((p) => p && typeof p.name === 'string' && p.fields); }

  function savePreset(name, fields) {
    const n = String(name || '').trim().slice(0, 80);
    if (!n) { say('Give the preset a name first.'); return false; }
    const list = presets().filter((p) => p.name !== n);
    list.unshift({ name: n, fields: Object.assign(emptyFields(), fields), query: buildQuery(fields), savedAt: new Date().toISOString() });
    if (list.length > CONFIG.maxPresets) list.length = CONFIG.maxPresets;
    const ok = lsSet(LS_PRESETS, list);
    if (ok) say('Saved preset "' + n + '".');
    return ok;
  }

  function deletePreset(name) {
    lsSet(LS_PRESETS, presets().filter((p) => p.name !== name));
  }

  // ==========================================
  // PANEL (Shadow DOM)
  // ==========================================

  let host = null;
  const ui = { inputs: {} };
  const cleanups = [];

  function el(tag, props, children) {
    const node = document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (k === 'text') node.textContent = v;
        else if (k === 'class') node.className = v;
        else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
        else node.setAttribute(k, v);
      }
    }
    for (const c of children || []) node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    return node;
  }

  const CSS = `
    :host { all: initial; }
    .panel { position: fixed; top: 70px; right: 20px; width: 380px; max-height: 88vh; display: flex; flex-direction: column;
      background: #15202b; color: #e7e9ea; border: 1px solid #38444d; border-radius: 14px; z-index: 2147483647;
      font: 13px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; box-shadow: 0 8px 28px rgba(0,0,0,.5); }
    .head { display: flex; align-items: center; justify-content: space-between; padding: 9px 12px; background: #1d9bf0;
      color: #fff; font-weight: 700; border-radius: 13px 13px 0 0; cursor: move; user-select: none; }
    .head button { background: rgba(255,255,255,.18); border: 0; color: #fff; border-radius: 6px; width: 24px; height: 22px; cursor: pointer; margin-left: 4px; }
    .body { padding: 10px 12px; overflow-y: auto; }
    .panel.min .body { display: none; }
    h4 { margin: 10px 0 2px; font-size: 12px; color: #1d9bf0; text-transform: uppercase; letter-spacing: .4px; }
    label { display: block; color: #8899a6; font-size: 11px; margin: 5px 0 2px; }
    input, select { width: 100%; box-sizing: border-box; background: #192734; color: #e7e9ea; border: 1px solid #38444d;
      border-radius: 8px; padding: 5px 8px; font-size: 12px; }
    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 0 8px; }
    .preview { position: sticky; top: -10px; background: #0d1319; border: 1px solid #38444d; border-radius: 9px; padding: 8px;
      font: 12px/1.45 ui-monospace, Menlo, monospace; white-space: pre-wrap; word-break: break-word; min-height: 20px; z-index: 1; }
    .meta { color: #8899a6; font-size: 11px; margin: 3px 0; }
    .warn { color: #ffd400; font-size: 11px; margin: 2px 0; }
    .btns { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; margin: 8px 0; }
    button.b { border: 0; border-radius: 9px; padding: 7px 4px; font-weight: 700; cursor: pointer; color: #fff; background: #38444d; font-size: 12px; }
    button.go { background: #00ba7c; color: #04120c; }
    button.blue { background: #1d9bf0; }
    .preset { display: grid; grid-template-columns: 1fr auto auto auto; gap: 4px; align-items: center; background: #192734;
      border-radius: 8px; padding: 4px 6px; margin: 4px 0; }
    .preset span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; }
    .preset button { border: 0; border-radius: 6px; padding: 3px 6px; font-size: 11px; cursor: pointer; background: #38444d; color: #fff; }
    .status { color: #8899a6; font-size: 11px; margin-top: 6px; min-height: 14px; }
  `;

  function buildPanel() {
    host = document.createElement('div');
    host.id = 'xactions-' + ID;
    const root = host.attachShadow({ mode: 'open' });
    root.appendChild(el('style', { text: CSS }));

    ui.preview = el('div', { class: 'preview' });
    ui.meta = el('div', { class: 'meta' });
    ui.warns = el('div');
    ui.status = el('div', { class: 'status' });
    ui.presetName = el('input', { type: 'text', placeholder: 'Preset name' });
    ui.presetList = el('div');

    const form = el('div');
    let grid = null;
    for (const f of FIELDS) {
      if (f.group) {
        form.appendChild(el('h4', { text: f.group }));
        grid = el('div', { class: 'grid' });
        form.appendChild(grid);
        continue;
      }
      let input;
      if (f.kind === 'tri' || f.kind === 'select') {
        input = el('select');
        for (const [value, text] of f.kind === 'tri' ? TRI : f.options) input.appendChild(el('option', { value, text }));
      } else {
        input = el('input', { type: f.kind === 'number' ? 'number' : 'text', placeholder: f.ph || '' });
        if (f.kind === 'number') input.setAttribute('min', '0');
      }
      input.addEventListener('input', refresh);
      input.addEventListener('change', refresh);
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(currentQuery(), CONFIG.defaultTab); });
      ui.inputs[f.key] = input;
      const wide = ['allWords', 'exactPhrase', 'anyWords', 'noneWords', 'hashtags', 'extra', 'url'].includes(f.key);
      const cell = el('div', wide ? { style: 'grid-column: 1 / -1' } : null, [el('label', { text: f.label }), input]);
      grid.appendChild(cell);
    }

    const panel = el('div', { class: 'panel' + (CONFIG.startOpen ? '' : ' min') }, [
      el('div', { class: 'head' }, [
        el('span', { text: '🧮 Advanced Search Builder' }),
        el('span', null, [
          el('button', { title: 'Minimize', text: '_', onclick: () => panel.classList.toggle('min') }),
          el('button', { title: 'Close', text: 'x', onclick: () => destroy() }),
        ]),
      ]),
      el('div', { class: 'body' }, [
        ui.preview,
        ui.meta,
        ui.warns,
        el('div', { class: 'btns' }, [
          el('button', { class: 'b go', text: 'Open Latest', onclick: () => open(currentQuery(), 'live') }),
          el('button', { class: 'b blue', text: 'Open Top', onclick: () => open(currentQuery(), 'top') }),
          el('button', { class: 'b', text: 'Copy', onclick: async () => say((await copyText(currentQuery())) ? 'Copied the query.' : 'Copy failed. Click the page once and retry.') }),
          el('button', { class: 'b', text: 'Reset', onclick: () => { setForm(emptyFields()); say('Form cleared.'); } }),
        ]),
        el('div', { class: 'btns', style: 'grid-template-columns: 1fr' }, [
          el('button', { class: 'b', text: 'Load current search into the form', onclick: loadCurrent }),
        ]),
        form,
        el('h4', { text: 'Presets' }),
        el('div', { class: 'grid', style: 'grid-template-columns: 1fr auto; align-items: end' }, [
          ui.presetName,
          el('button', { class: 'b', text: 'Save preset', onclick: () => { if (savePreset(ui.presetName.value, readForm())) { ui.presetName.value = ''; renderPresets(); } } }),
        ]),
        ui.presetList,
        ui.status,
      ]),
    ]);
    root.appendChild(panel);
    document.body.appendChild(host);
    makeDraggable(panel, panel.firstChild);
  }

  function makeDraggable(panel, handle) {
    const pos = lsGet(LS_UI, null);
    if (pos && Number.isFinite(pos.left) && Number.isFinite(pos.top)) {
      panel.style.left = Math.max(0, Math.min(window.innerWidth - 100, pos.left)) + 'px';
      panel.style.top = Math.max(0, Math.min(window.innerHeight - 40, pos.top)) + 'px';
      panel.style.right = 'auto';
    }
    let drag = null;
    handle.addEventListener('mousedown', (e) => {
      if (e.target.tagName === 'BUTTON') return;
      const r = panel.getBoundingClientRect();
      drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
      e.preventDefault();
    });
    const onMove = (e) => {
      if (!drag) return;
      panel.style.left = Math.max(0, e.clientX - drag.dx) + 'px';
      panel.style.top = Math.max(0, e.clientY - drag.dy) + 'px';
      panel.style.right = 'auto';
    };
    const onUp = () => {
      if (!drag) return;
      drag = null;
      const r = panel.getBoundingClientRect();
      lsSet(LS_UI, { left: Math.round(r.left), top: Math.round(r.top) });
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    cleanups.push(() => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); });
  }

  function readForm() {
    const f = emptyFields();
    for (const k of Object.keys(ui.inputs)) f[k] = ui.inputs[k].value;
    return f;
  }

  function setForm(fields) {
    const f = Object.assign(emptyFields(), fields || {});
    for (const k of Object.keys(ui.inputs)) ui.inputs[k].value = f[k] || '';
    refresh();
  }

  function currentQuery() { return buildQuery(readForm()); }

  function refresh() {
    const form = readForm();
    const q = buildQuery(form);
    ui.preview.textContent = q || '(empty query)';
    ui.meta.textContent = q.length + ' characters';
    ui.warns.textContent = '';
    for (const w of warnings(form)) ui.warns.appendChild(el('div', { class: 'warn', text: w }));
    lsSet(LS_DRAFT, form);
  }

  function renderPresets() {
    ui.presetList.textContent = '';
    const list = presets();
    if (!list.length) { ui.presetList.appendChild(el('div', { class: 'meta', text: 'No presets yet.' })); return; }
    for (const p of list) {
      ui.presetList.appendChild(el('div', { class: 'preset', title: p.query || '' }, [
        el('span', { text: p.name }),
        el('button', { text: 'Load', onclick: () => { setForm(p.fields); say('Loaded "' + p.name + '".'); } }),
        el('button', { text: 'Latest', onclick: () => open(buildQuery(p.fields), 'live') }),
        el('button', { text: 'Delete', onclick: () => { if (confirm('Delete preset "' + p.name + '"?')) { deletePreset(p.name); renderPresets(); } } }),
      ]));
    }
  }

  function loadCurrent() {
    const q = location.pathname.startsWith('/search') ? new URLSearchParams(location.search).get('q') : '';
    if (!q) { say('Open a search first (x.com/search?q=...), then press this again.'); return; }
    setForm(parseQuery(q));
    say('Loaded the current search. Check "Anything else" for parts the form does not cover.');
  }

  function say(msg) {
    console.log('[XActions ' + ID + '] ' + msg);
    if (ui.status) ui.status.textContent = msg;
  }

  function destroy() {
    for (const fn of cleanups.splice(0)) { try { fn(); } catch (e) { /* ignore */ } }
    if (host) host.remove();
  }

  buildPanel();
  const draft = lsGet(LS_DRAFT, null);
  if (draft && typeof draft === 'object') setForm(draft);
  else if (location.pathname.startsWith('/search') && new URLSearchParams(location.search).get('q')) loadCurrent();
  else refresh();
  renderPresets();
  say('Ready. Fill in the fields, then open the search on Top or Latest.');

  window.XActions = window.XActions || {};
  window.XActions[ID] = {
    build: buildQuery,
    parse: parseQuery,
    warnings,
    open: (query, tab) => open(query || currentQuery(), tab || CONFIG.defaultTab),
    query: currentQuery,
    presets,
    savePreset: (name, fields) => { const ok = savePreset(name, fields || readForm()); renderPresets(); return ok; },
    load: setForm,
    destroy,
    config: CONFIG,
  };
})();
