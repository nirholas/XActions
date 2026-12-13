// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 📜 Quote Collector
 * ============================================================
 *
 * @name        quoteCollector.js
 * @description Keep a private collection of passages from posts: a small "Save quote" button on
 *              each post, or select text and press a shortcut, then search, tag and export.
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
 * 4. Each post gets a small "Save quote" button next to its action bar.
 *    Press it to save the whole post, or first select part of the post's
 *    text to save only that passage.
 * 5. Or select text inside a post and press Alt+Q (CONFIG.shortcutKey)
 * 6. In the panel: search, add tags (comma separated), remove entries, and
 *    export Markdown or JSON
 *
 * Saving only writes to this browser's localStorage. It does not bookmark,
 * like or quote anything on X, and the account is never touched.
 *
 * Console: XActions.quoteCollector.quotes() / .search('word') / .export('md'|'json')
 *          / .importJson(text) / .destroy()
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * shortcutKey     key pressed with Alt to save the selected text
 * defaultTags     tags added to every new quote
 * showButtons     add the "Save quote" button to posts
 * maxQuotes       most quotes kept (oldest are dropped past this)
 * panelOpen       open the panel when the script starts
 */
(() => {
  'use strict';

  const CONFIG = {
    shortcutKey: 'q',     // Alt + this key saves the selection
    defaultTags: [],      // tags added to new quotes
    showButtons: true,    // add "Save quote" buttons to posts
    maxQuotes: 5000,      // cap on stored quotes
    panelOpen: true,      // show the panel at start
  };

  const ID = 'quoteCollector';
  const LS = 'xactions.quoteCollector.';
  const MARK = 'data-xactions-quote';
  window.XActions = window.XActions || {};
  if (window.XActions[ID] && typeof window.XActions[ID].destroy === 'function') {
    try { window.XActions[ID].destroy(); } catch (e) { /* ignore */ }
  }

  // ---------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------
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

  function lsGet(key, fallback) {
    try {
      const raw = localStorage.getItem(LS + key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function lsSet(key, value) {
    try {
      localStorage.setItem(LS + key, JSON.stringify(value));
      return true;
    } catch (e) {
      toast('Storage is full. Export and remove some quotes.');
      return false;
    }
  }

  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function parseTags(str) {
    return Array.from(new Set(String(str || '').split(',')
      .map((t) => t.trim().replace(/^#/, '').toLowerCase().replace(/\s+/g, '-'))
      .filter((t) => t && t.length <= 40)));
  }

  // ---------------------------------------------------------------
  // Store
  // ---------------------------------------------------------------
  /** quote: {id, postId, url, author: {handle, name}, passage, partial, postCreatedAt, tags, savedAt} */
  let quotes = lsGet('quotes', []);
  if (!Array.isArray(quotes)) quotes = [];

  function persist() {
    if (quotes.length > CONFIG.maxQuotes) quotes = quotes.slice(-CONFIG.maxQuotes);
    lsSet('quotes', quotes);
  }

  function addQuote(q) {
    const passage = String(q.passage || '').trim();
    if (!passage) return null;
    const dupe = quotes.find((x) => x.postId === q.postId && x.passage === passage);
    if (dupe) { toast('Already in your collection.'); return dupe; }
    const entry = {
      id: uid(),
      postId: q.postId,
      url: q.url,
      author: { handle: q.author.handle, name: q.author.name },
      passage: passage.slice(0, 5000),
      partial: !!q.partial,
      postCreatedAt: q.postCreatedAt || null,
      tags: parseTags((CONFIG.defaultTags || []).join(',')),
      savedAt: new Date().toISOString(),
    };
    quotes.push(entry);
    persist();
    render();
    toast(`Saved quote from @${entry.author.handle}`);
    return entry;
  }

  function search(term, list = quotes) {
    const t = String(term || '').trim().toLowerCase();
    if (!t) return list.slice();
    const words = t.split(/\s+/);
    return list.filter((q) => {
      const hay = `${q.passage} ${q.author.handle} ${q.author.name} ${q.tags.map((x) => '#' + x).join(' ')}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    });
  }

  // ---------------------------------------------------------------
  // Full text from X's responses (DOM text stops at "Show more")
  // ---------------------------------------------------------------
  const fullText = new Map();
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
        if (GQL.test(url)) res.clone().json().then((json) => onPayload(json)).catch(() => { /* not JSON */ });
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
          try { onPayload(JSON.parse(this.responseText)); } catch (e) { /* not JSON */ }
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

  function walk(node, depth = 0) {
    if (!node || typeof node !== 'object' || depth > 80) return;
    if (Array.isArray(node)) { for (const n of node) walk(n, depth + 1); return; }
    const c = node.__typename === 'TweetWithVisibilityResults' ? node.tweet : node;
    if (c && c.rest_id && c.legacy && typeof c.legacy.full_text === 'string') {
      const note = c.note_tweet && c.note_tweet.note_tweet_results && c.note_tweet.note_tweet_results.result;
      if (note && note.text) {
        fullText.set(c.rest_id, { text: note.text, createdAt: c.legacy.created_at ? new Date(c.legacy.created_at).toISOString() : null });
        if (fullText.size > 3000) fullText.delete(fullText.keys().next().value);
      }
    }
    for (const k of Object.keys(node)) walk(node[k], depth + 1);
  }

  function onPayload(json) {
    try { walk(json); } catch (e) { /* ignore */ }
  }

  // ---------------------------------------------------------------
  // Reading a post from the page
  // ---------------------------------------------------------------
  function articleInfo(article) {
    const timeEl = article.querySelector('time');
    const link = timeEl && timeEl.closest('a[href*="/status/"]');
    const m = link && (link.getAttribute('href') || '').match(/^\/([A-Za-z0-9_]+)\/status\/(\d+)/);
    if (!m) return null;
    const nameEl = article.querySelector('[data-testid="User-Name"]');
    const textEl = Array.from(article.querySelectorAll('[data-testid="tweetText"]')).find((e) => !e.closest('div[role="link"]'));
    const full = fullText.get(m[2]);
    return {
      postId: m[2],
      url: `https://x.com/${m[1]}/status/${m[2]}`,
      author: { handle: m[1], name: nameEl ? (nameEl.innerText || '').split('\n')[0].trim() : m[1] },
      text: full ? full.text : (textEl ? textEl.innerText : ''),
      textEl,
      postCreatedAt: timeEl.getAttribute('datetime'),
    };
  }

  /** Selected text when the selection sits inside this article's post text. */
  function selectionIn(article) {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return '';
    const range = sel.getRangeAt(0);
    const node = range.commonAncestorContainer;
    const elNode = node.nodeType === 1 ? node : node.parentElement;
    if (!elNode || !article.contains(elNode)) return '';
    return sel.toString().trim();
  }

  function saveFromArticle(article) {
    const info = articleInfo(article);
    if (!info) { toast('This post has no link (an ad?).'); return null; }
    const selected = selectionIn(article);
    return addQuote({
      postId: info.postId,
      url: info.url,
      author: info.author,
      passage: selected || info.text,
      partial: !!selected,
      postCreatedAt: info.postCreatedAt,
    });
  }

  function onKey(e) {
    if (!e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.code !== `Key${String(CONFIG.shortcutKey || 'q').toUpperCase()}`) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return;
    const node = sel.getRangeAt(0).commonAncestorContainer;
    const elNode = node.nodeType === 1 ? node : node.parentElement;
    const article = elNode && elNode.closest('article[data-testid="tweet"]');
    if (!article) { toast('Select text inside a post first.'); return; }
    e.preventDefault();
    saveFromArticle(article);
  }

  // ---------------------------------------------------------------
  // "Save quote" buttons on posts
  // ---------------------------------------------------------------
  function addButton(article) {
    if (article.querySelector(`[${MARK}]`)) return;
    const bar = Array.from(article.querySelectorAll('[role="group"]')).pop();
    if (!bar || !articleInfo(article)) return;
    const btn = document.createElement('button');
    btn.setAttribute(MARK, '1');
    btn.type = 'button';
    btn.title = 'Save quote (only to this browser). Select text first to save a part.';
    btn.textContent = '❝ Save quote';
    btn.style.cssText = 'all:unset;cursor:pointer;font:12px system-ui,sans-serif;color:#536471;padding:2px 8px;border-radius:999px;border:1px solid rgba(83,100,113,.4);margin-left:8px;align-self:center;white-space:nowrap';
    // Keep the press from reaching X's own handlers (which would open the post)
    const swallow = (e) => { e.stopPropagation(); };
    btn.addEventListener('mousedown', (e) => { swallow(e); e.preventDefault(); }); // keeps the text selection
    btn.addEventListener('pointerdown', swallow);
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (saveFromArticle(article)) btn.textContent = '❝ Saved';
    });
    bar.append(btn);
  }

  function decorate() {
    if (!CONFIG.showButtons) return;
    document.querySelectorAll('article[data-testid="tweet"]').forEach((a) => {
      try { addButton(a); } catch (e) { /* skip */ }
    });
  }

  let pending = 0;
  const observer = new MutationObserver(() => {
    if (pending) return;
    pending = setTimeout(() => { pending = 0; decorate(); }, 300);
  });

  // ---------------------------------------------------------------
  // Exports
  // ---------------------------------------------------------------
  function mdEscapeLinkText(s) {
    return String(s ?? '').replace(/([\\[\]])/g, '\\$1');
  }

  function buildMarkdown(list = quotes) {
    const out = [`# Quotes`, '', `Exported ${new Date().toISOString()} with XActions. ${list.length} quote(s).`, ''];
    for (const q of list) {
      for (const line of q.passage.split('\n')) out.push(`> ${line}`);
      out.push('>');
      const date = q.postCreatedAt ? q.postCreatedAt.slice(0, 10) : '';
      out.push(`> ${mdEscapeLinkText(q.author.name)} ([@${q.author.handle}](https://x.com/${q.author.handle})), [post](${q.url})${date ? `, ${date}` : ''}${q.partial ? ', excerpt' : ''}`);
      if (q.tags.length) out.push('', `Tags: ${q.tags.map((t) => '#' + t).join(' ')}`);
      out.push('', '---', '');
    }
    return out.join('\n');
  }

  function exportData(format = 'md', list) {
    const items = list || filtered();
    if (format === 'json') {
      download(JSON.stringify({ exportedAt: new Date().toISOString(), quotes: items }, null, 2), 'json', 'application/json');
    } else {
      download(buildMarkdown(items), 'md', 'text/markdown;charset=utf-8');
    }
  }

  function importJson(text) {
    let data;
    try { data = JSON.parse(text); } catch (e) { toast('That is not valid JSON.'); return 0; }
    const list = Array.isArray(data) ? data : (data && data.quotes) || [];
    let added = 0;
    for (const q of list) {
      if (!q || typeof q.passage !== 'string' || !q.author || !/^[A-Za-z0-9_]{1,15}$/.test(String(q.author.handle || ''))) continue;
      if (!/^\d+$/.test(String(q.postId || ''))) continue;
      if (quotes.some((x) => x.postId === q.postId && x.passage === q.passage)) continue;
      quotes.push({
        id: uid(),
        postId: String(q.postId),
        url: `https://x.com/${q.author.handle}/status/${q.postId}`,
        author: { handle: String(q.author.handle), name: String(q.author.name || q.author.handle) },
        passage: q.passage.slice(0, 5000),
        partial: !!q.partial,
        postCreatedAt: q.postCreatedAt || null,
        tags: parseTags((q.tags || []).join(',')),
        savedAt: q.savedAt || new Date().toISOString(),
      });
      added++;
    }
    persist();
    render();
    toast(`Imported ${added} quote(s).`);
    return added;
  }

  // ---------------------------------------------------------------
  // UI
  // ---------------------------------------------------------------
  const CSS = `
    :host{all:initial}
    .box{width:360px;max-height:82vh;display:flex;flex-direction:column;background:#15202b;color:#e7e9ea;font:13px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;border:1px solid #38444d;border-radius:12px;box-shadow:0 8px 28px rgba(0,0,0,.45);overflow:hidden}
    .head{display:flex;align-items:center;gap:6px;padding:8px 10px;background:#1e2732;cursor:move;user-select:none}
    .title{flex:1;font-weight:700}
    .body{padding:10px;display:flex;flex-direction:column;gap:8px;overflow:auto}
    .collapsed .body{display:none}
    button{font:inherit;background:#1d9bf0;color:#fff;border:0;border-radius:999px;padding:5px 12px;cursor:pointer}
    button.ghost{background:transparent;border:1px solid #536471;color:#e7e9ea}
    button.icon{background:transparent;color:#8b98a5;padding:0 6px}
    button.small{padding:2px 8px;font-size:12px}
    button.tag{background:#1e2732;color:#8b98a5;border:1px solid #38444d;padding:1px 8px;font-size:12px}
    button.tag.on{background:#1d9bf0;color:#fff;border-color:#1d9bf0}
    input{font:inherit;background:#0f1419;color:#e7e9ea;border:1px solid #38444d;border-radius:6px;padding:4px 6px;box-sizing:border-box}
    .row{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
    .muted{color:#8b98a5;font-size:12px}
    .q{border:1px solid #38444d;border-radius:8px;padding:6px 8px;display:flex;flex-direction:column;gap:4px}
    .passage{white-space:pre-wrap;word-break:break-word;border-left:3px solid #1d9bf0;padding-left:8px}
    .q input{width:100%}
    a{color:#1d9bf0}
    .toast{position:fixed;bottom:24px;left:50%;transform:translateX(-50%);background:#1d9bf0;color:#fff;padding:8px 14px;border-radius:999px;font:13px system-ui,sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.4)}
  `;
  const ui = { tag: '' };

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

  function filtered() {
    let list = search(ui.search ? ui.search.value : '');
    if (ui.tag) list = list.filter((q) => q.tags.includes(ui.tag));
    return list;
  }

  function render() {
    if (!ui.list) return;
    const allTags = Array.from(new Set(quotes.flatMap((q) => q.tags))).sort();
    if (ui.tag && !allTags.includes(ui.tag)) ui.tag = '';
    ui.tags.textContent = '';
    for (const t of allTags) {
      ui.tags.append(el('button', {
        class: t === ui.tag ? 'tag on' : 'tag',
        text: '#' + t,
        onclick: () => { ui.tag = ui.tag === t ? '' : t; render(); },
      }));
    }
    const list = filtered();
    ui.count.textContent = `${list.length} of ${quotes.length} quote(s)`;
    ui.list.textContent = '';
    for (const q of list.slice().reverse().slice(0, 100)) {
      const tagInput = el('input', { type: 'text', placeholder: 'tags, comma separated' });
      tagInput.value = q.tags.join(', ');
      tagInput.addEventListener('change', () => { q.tags = parseTags(tagInput.value); persist(); render(); });
      ui.list.append(el('div', { class: 'q' },
        el('div', { class: 'passage', text: q.passage }),
        el('div', { class: 'row muted' },
          el('span', { text: `${q.author.name} @${q.author.handle}${q.partial ? ' (excerpt)' : ''}` }),
          el('a', { href: q.url, target: '_blank', rel: 'noopener', text: 'Post' }),
          el('button', {
            class: 'ghost small',
            text: 'Copy',
            onclick: () => { navigator.clipboard.writeText(`"${q.passage}" (@${q.author.handle}) ${q.url}`).then(() => toast('Copied'), () => toast('Copy blocked')); },
          }),
          el('button', {
            class: 'ghost small',
            text: 'Remove',
            onclick: () => { quotes = quotes.filter((x) => x.id !== q.id); persist(); render(); },
          })),
        tagInput));
    }
    if (list.length > 100) ui.list.append(el('div', { class: 'muted', text: 'Showing the newest 100. Search to narrow down; exports include all matches.' }));
  }

  function toast(text) {
    if (!ui.root) return;
    const t = el('div', { class: 'toast', text });
    ui.root.append(t);
    setTimeout(() => t.remove(), 2200);
  }

  function buildUi() {
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;top:70px;right:16px;z-index:2147483646';
    const root = host.attachShadow({ mode: 'open' });
    root.append(el('style', { text: CSS }));
    const box = el('div', { class: CONFIG.panelOpen ? 'box' : 'box collapsed' });
    const head = el('div', { class: 'head' },
      el('span', { class: 'title', text: '📜 Quote Collector' }),
      el('button', { class: 'icon', title: 'Collapse', text: '_', onclick: () => box.classList.toggle('collapsed') }),
      el('button', { class: 'icon', title: 'Close', text: 'x', onclick: () => destroy() }));
    ui.search = el('input', { type: 'search', placeholder: 'Search text, author or #tag', style: 'width:100%' });
    ui.search.addEventListener('input', () => render());
    ui.tags = el('div', { class: 'row' });
    ui.count = el('div', { class: 'muted' });
    ui.list = el('div', { style: 'display:flex;flex-direction:column;gap:6px' });
    ui.file = el('input', { type: 'file', accept: 'application/json,.json', style: 'display:none' });
    ui.file.addEventListener('change', () => {
      const f = ui.file.files && ui.file.files[0];
      if (f) f.text().then(importJson);
      ui.file.value = '';
    });
    const body = el('div', { class: 'body' },
      el('div', { class: 'muted', text: `Press "Save quote" on a post, or select text in a post and press Alt+${String(CONFIG.shortcutKey).toUpperCase()}.` }),
      ui.search,
      ui.tags,
      el('div', { class: 'row' },
        ui.count,
        el('button', { class: 'ghost small', text: 'Markdown', onclick: () => exportData('md') }),
        el('button', { class: 'ghost small', text: 'JSON', onclick: () => exportData('json') }),
        el('button', { class: 'ghost small', text: 'Import', onclick: () => ui.file.click() })),
      ui.file,
      ui.list);
    box.append(head, body);
    root.append(box);
    makeDraggable(host, head);
    document.body.append(host);
    ui.host = host;
    ui.root = root;
    render();
  }

  function destroy() {
    observer.disconnect();
    clearTimeout(pending);
    removeTap();
    document.removeEventListener('keydown', onKey, true);
    document.querySelectorAll(`[${MARK}]`).forEach((b) => b.remove());
    if (ui.host) ui.host.remove();
  }

  installTap(onPayload);
  buildUi();
  decorate();
  observer.observe(document.body, { childList: true, subtree: true });
  document.addEventListener('keydown', onKey, true);

  window.XActions[ID] = {
    quotes: () => quotes.slice(),
    data: () => quotes.slice(),
    search: (term) => search(term),
    export: (format = 'md') => exportData(format, quotes),
    markdown: () => buildMarkdown(quotes),
    importJson,
    destroy,
    config: CONFIG,
  };
  console.log(`📜 [${ID}] Ready with ${quotes.length} saved quote(s).`);
})();
