// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🗂️ Language Flashcards
 * ============================================================
 *
 * @name        languageFlashcards.js
 * @description Turn real posts in a language you are learning into flashcards, using X's own
 *              "Translate post" result for the back, and export them for Anki as TSV or CSV.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com (any page): the script opens the search for you
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. In the panel, set the language code (es, fr, de, ja, ...) and an
 *    optional topic, then press "Search and collect". The script opens
 *    "lang:xx topic" in Latest and scrolls. Pick "Current timeline" to
 *    collect from the page you are on instead.
 * 5. Sentences of the chosen length become card fronts. To fill the backs,
 *    press X's own "Translate post" under a post: the script reads the
 *    translation X shows and puts it on every card from that post. You can
 *    also type a back yourself.
 * 6. Export "Anki TSV" (File > Import in Anki, fields: Front, Back, Source),
 *    CSV or JSON. Cards are saved in this browser between visits.
 *
 * No outside translation service is called. The back is X's translation
 * of the whole post, not of the single sentence.
 *
 * Console: XActions.languageFlashcards.start() / .stop() / .cards()
 *          / .exportTsv() / .exportCsv() / .exportJson() / .clear()
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * lang          target language code as X uses it (lang:xx)
 * topic         extra search words, e.g. "football" (can be empty)
 * mode          "search" opens lang:xx topic, "timeline" uses the current page
 * minWords      shortest sentence to keep, in words
 * maxWords      longest sentence to keep, in words
 * minChars      shortest sentence for languages without spaces (ja, zh, th)
 * maxChars      longest sentence for those languages
 * maxPerPost    most cards taken from one post
 * maxCards      stop collecting when this many cards exist
 * scrollDelay   ms to wait after each scroll
 * stallLimit    stop after this many scrolls with nothing new
 */
(() => {
  'use strict';

  const CONFIG = {
    lang: 'es',          // target language code
    topic: '',           // extra search words
    mode: 'search',      // 'search' or 'timeline'
    minWords: 4,         // shortest sentence in words
    maxWords: 14,        // longest sentence in words
    minChars: 6,         // shortest sentence for ja, zh, th
    maxChars: 40,        // longest sentence for ja, zh, th
    maxPerPost: 2,       // cards per post
    maxCards: 150,       // stop when this many cards exist
    scrollDelay: 2000,   // ms after each scroll
    stallLimit: 3,       // scrolls with nothing new before stopping
  };

  const ID = 'languageFlashcards';
  const LS = 'xactions.languageFlashcards.';
  const MAX_STORED = 3000;
  window.XActions = window.XActions || {};
  if (window.XActions[ID] && typeof window.XActions[ID].destroy === 'function') {
    try { window.XActions[ID].destroy(); } catch (e) { /* ignore */ }
  }

  // ---------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------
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

  function csvCell(v) {
    let s = String(v ?? '');
    if (/^[=+\-@]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }

  function tsvCell(v) {
    // Anki TSV: one line per card, so tabs and line breaks become spaces
    return String(v ?? '').replace(/[\t\r\n]+/g, ' ').trim();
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
      log('Could not save to localStorage (full?). Export your cards.');
      return false;
    }
  }

  // ---------------------------------------------------------------
  // State
  // ---------------------------------------------------------------
  const saved = lsGet('settings', {});
  for (const k of ['lang', 'topic', 'mode', 'minWords', 'maxWords']) if (saved[k] !== undefined) CONFIG[k] = saved[k];

  /** card: {key, postId, front, back, backSource, url, author, lang, createdAt, addedAt} */
  let cards = lsGet('cards', []);
  if (!Array.isArray(cards)) cards = [];
  const state = { running: false, stop: false, rateLimited: false };
  /** postId -> {text, lang, author, url, createdAt} for posts seen */
  const postIndex = new Map();
  /** postId -> translation text read from X */
  const translations = new Map(Object.entries(lsGet('translations', {})));

  function persist() {
    if (cards.length > MAX_STORED) cards = cards.slice(-MAX_STORED);
    lsSet('cards', cards);
    const t = {};
    for (const c of cards) if (translations.has(c.postId)) t[c.postId] = translations.get(c.postId);
    lsSet('translations', t);
  }

  // ---------------------------------------------------------------
  // Sentence picking
  // ---------------------------------------------------------------
  const NO_SPACE_LANGS = /^(ja|zh|th|lo|km|my)/;

  function cleanPostText(text) {
    return String(text || '')
      .replace(/https?:\/\/\S+/g, ' ')
      .replace(/^(\s*@\w+)+/, ' ')            // reply prefixes
      .replace(/(\s#[\p{L}\p{N}_]+)+\s*$/u, ' ') // trailing hashtag block
      .replace(/[ \t]+/g, ' ')
      .trim();
  }

  function splitSentences(text) {
    const out = [];
    for (const line of text.split(/\n+/)) {
      const parts = line.match(/[^.!?\u3002\uFF01\uFF1F\u2026]+[.!?\u3002\uFF01\uFF1F\u2026]*["'\u00BB\u201D\uFF09)]*/gu) || [];
      for (const p of parts) {
        const s = p.trim();
        if (s) out.push(s);
      }
    }
    return out;
  }

  function sentenceFits(s, lang) {
    if (/@\w|#\w/.test(s) && s.replace(/[@#]\w+/g, '').trim().split(/\s+/).length < 3) return false;
    if (!/\p{L}/u.test(s)) return false;
    if (NO_SPACE_LANGS.test(lang)) {
      const n = Array.from(s.replace(/\s+/g, '')).length;
      return n >= CONFIG.minChars && n <= CONFIG.maxChars;
    }
    const words = s.split(/\s+/).filter((w) => /\p{L}/u.test(w)).length;
    return words >= CONFIG.minWords && words <= CONFIG.maxWords;
  }

  function pickSentences(text, lang) {
    const seen = new Set();
    return splitSentences(cleanPostText(text))
      .filter((s) => sentenceFits(s, lang))
      .filter((s) => { const k = s.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; })
      .slice(0, CONFIG.maxPerPost);
  }

  function addPost(post) {
    if (!post || !post.id || postIndex.has(post.id)) return 0;
    postIndex.set(post.id, post);
    const want = String(CONFIG.lang || '').toLowerCase();
    if (want && post.lang && post.lang.toLowerCase() !== want) return 0;
    if (!post.lang && CONFIG.mode === 'timeline') return 0; // DOM posts with unknown language
    const fronts = new Set(cards.map((c) => c.front.toLowerCase()));
    let added = 0;
    pickSentences(post.text, post.lang || want).forEach((front, i) => {
      if (cards.length >= MAX_STORED || fronts.has(front.toLowerCase())) return;
      cards.push({
        key: `${post.id}#${i}`,
        postId: post.id,
        front,
        back: translations.get(post.id) || '',
        backSource: translations.has(post.id) ? 'x-translate' : '',
        url: post.url,
        author: post.author,
        lang: post.lang || want,
        createdAt: post.createdAt,
        addedAt: new Date().toISOString(),
      });
      added++;
    });
    return added;
  }

  function applyTranslation(postId, text) {
    const clean = String(text || '').trim();
    if (!postId || !clean) return;
    const post = postIndex.get(postId);
    if (post && clean === String(post.text || '').trim()) return; // not a translation
    translations.set(postId, clean);
    let n = 0;
    for (const c of cards) {
      if (c.postId === postId && (!c.back || c.backSource === 'x-translate')) {
        c.back = clean;
        c.backSource = 'x-translate';
        n++;
      }
    }
    if (n) {
      persist();
      render();
      log(`Filled ${n} card back(s) from X's translation of post ${postId}.`);
    }
  }

  // ---------------------------------------------------------------
  // Tap: GraphQL for posts, X's own translate call for backs
  // ---------------------------------------------------------------
  const API = /\/i\/api\//;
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
        if (API.test(url)) res.clone().json().then((json) => onPayload(json, url, res.status)).catch(() => { /* not JSON */ });
      } catch (e) { /* never break X */ }
      return res;
    };
    window.fetch = tap.ourFetch;
    XMLHttpRequest.prototype.open = function xactionsTapOpen(method, url, ...rest) {
      this.__xactionsUrl = String(url || '');
      return origOpen.call(this, method, url, ...rest);
    };
    XMLHttpRequest.prototype.send = function xactionsTapSend(...args) {
      if (this.__xactionsUrl && API.test(this.__xactionsUrl)) {
        this.addEventListener('load', () => {
          try { onPayload(JSON.parse(this.responseText), this.__xactionsUrl, this.status); } catch (e) { /* not JSON */ }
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

  function parseTweet(raw) {
    const legacy = raw.legacy || {};
    const rtRes = legacy.retweeted_status_result && legacy.retweeted_status_result.result;
    const rt = rtRes && (rtRes.__typename === 'TweetWithVisibilityResults' ? rtRes.tweet : rtRes);
    if (rt && rt.rest_id && rt.legacy) return parseTweet(rt);
    const u = raw.core && raw.core.user_results && raw.core.user_results.result;
    const handle = (u && ((u.core && u.core.screen_name) || (u.legacy && u.legacy.screen_name))) || '';
    const note = raw.note_tweet && raw.note_tweet.note_tweet_results && raw.note_tweet.note_tweet_results.result;
    return {
      id: raw.rest_id,
      text: (note && note.text) || legacy.full_text || '',
      lang: legacy.lang || '',
      author: handle,
      url: handle ? `https://x.com/${handle}/status/${raw.rest_id}` : `https://x.com/i/status/${raw.rest_id}`,
      createdAt: legacy.created_at ? new Date(legacy.created_at).toISOString() : null,
    };
  }

  /** Find {id, text} in X's translate response, whatever its exact shape. */
  function findTranslation(json, url) {
    let idFromUrl = '';
    try { idFromUrl = (decodeURIComponent(url).match(/tweetId=(\d+)/) || [])[1] || ''; } catch (e) { /* bad url */ }
    let found = null;
    const visit = (node, depth) => {
      if (found || !node || typeof node !== 'object' || depth > 12) return;
      if (typeof node.translation === 'string' && node.translation.trim()) {
        found = { id: String(node.id_str || node.tweetId || node.tweet_id || idFromUrl || ''), text: node.translation };
        return;
      }
      for (const k of Object.keys(node)) visit(node[k], depth + 1);
    };
    visit(json, 0);
    return found && found.id ? found : null;
  }

  function onPayload(json, url, status) {
    if (status === 429) { state.rateLimited = true; return; }
    if (/translat/i.test(url)) {
      const t = findTranslation(json, url);
      if (t) applyTranslation(t.id, t.text);
      return;
    }
    if (!GQL.test(url)) return;
    const nodes = [];
    try { collectTweetNodes(json, nodes); } catch (e) { return; }
    let added = 0;
    for (const n of nodes) {
      try { added += addPost(parseTweet(n)); } catch (e) { /* skip */ }
    }
    if (added) { persist(); render(); }
  }

  // ---------------------------------------------------------------
  // DOM: fallback for posts and for translations shown on the page
  // ---------------------------------------------------------------
  function articleId(article) {
    const timeEl = article.querySelector('time');
    const link = timeEl && timeEl.closest('a[href*="/status/"]');
    const m = link && (link.getAttribute('href') || '').match(/^\/([A-Za-z0-9_]+)\/status\/(\d+)/);
    return m ? { handle: m[1], id: m[2] } : null;
  }

  function mainTextEls(article) {
    return Array.from(article.querySelectorAll('[data-testid="tweetText"]')).filter((e) => !e.closest('div[role="link"]'));
  }

  function domSweep() {
    let added = 0;
    for (const a of document.querySelectorAll('article[data-testid="tweet"]')) {
      const ref = articleId(a);
      if (!ref || postIndex.has(ref.id)) continue;
      const textEl = mainTextEls(a)[0];
      if (!textEl) continue;
      const lang = textEl.getAttribute('lang') || '';
      const timeEl = a.querySelector('time');
      added += addPost({
        id: ref.id,
        text: textEl.innerText,
        lang,
        author: ref.handle,
        url: `https://x.com/${ref.handle}/status/${ref.id}`,
        createdAt: timeEl ? timeEl.getAttribute('datetime') : null,
      });
    }
    if (added) { persist(); render(); }
    return added;
  }

  /** After the user presses "Translate post", X shows the translation inside the post. */
  function domTranslations() {
    const wanted = new Set(cards.filter((c) => !c.back).map((c) => c.postId));
    if (!wanted.size) return;
    for (const a of document.querySelectorAll('article[data-testid="tweet"]')) {
      const ref = articleId(a);
      if (!ref || !wanted.has(ref.id)) continue;
      const els = mainTextEls(a);
      const marker = /Translated from|Show original/i.test(a.innerText || '');
      if (els.length >= 2 && marker) {
        applyTranslation(ref.id, els[els.length - 1].innerText);
      } else if (els.length === 1 && /Show original/i.test(a.innerText || '')) {
        applyTranslation(ref.id, els[0].innerText); // translation replaced the text in place
      }
    }
  }

  function rateLimitVisible() {
    for (const b of document.querySelectorAll('[role="button"], button')) {
      if ((b.textContent || '').trim() === 'Retry') return true;
    }
    const toast = document.querySelector('[data-testid="toast"]');
    return !!(toast && /rate limit|try again later/i.test(toast.textContent || ''));
  }

  function navigate(path) {
    history.pushState({}, '', path);
    window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
  }

  // ---------------------------------------------------------------
  // Collection
  // ---------------------------------------------------------------
  async function start() {
    if (state.running) return;
    readForm();
    if (!/^[a-z]{2,3}(-[a-z]{2,4})?$/i.test(CONFIG.lang)) {
      setStatus('Enter a language code like es, fr, de or ja.');
      return;
    }
    state.running = true;
    state.stop = false;
    state.rateLimited = false;
    if (CONFIG.mode === 'search') {
      const q = `lang:${CONFIG.lang} ${CONFIG.topic}`.trim();
      setStatus(`Opening search: ${q}`);
      navigate(`/search?q=${encodeURIComponent(q)}&src=typed_query&f=live`);
      await sleep(3500);
    }
    setStatus('Collecting...');
    domSweep();
    let stalls = 0;
    while (!state.stop && cards.length < CONFIG.maxCards) {
      const before = postIndex.size;
      window.scrollBy(0, Math.round(window.innerHeight * 0.9));
      await sleep(jitter(CONFIG.scrollDelay));
      domSweep();
      if (state.rateLimited || rateLimitVisible()) {
        setStatus('X shows a rate limit. Stopped; try again later.');
        break;
      }
      stalls = postIndex.size > before ? 0 : stalls + 1;
      if (stalls >= CONFIG.stallLimit) break;
    }
    state.running = false;
    if (!state.rateLimited) setStatus(`${cards.length} cards. Press "Translate post" under posts to fill backs.`);
  }

  function stop() {
    state.stop = true;
  }

  // ---------------------------------------------------------------
  // Exports
  // ---------------------------------------------------------------
  function buildTsv(list = cards) {
    const head = ['#separator:tab', '#html:false', '#columns:Front\tBack\tSource'];
    return head.concat(list.map((c) => [tsvCell(c.front), tsvCell(c.back), tsvCell(c.url)].join('\t'))).join('\n') + '\n';
  }

  function buildCsv(list = cards) {
    const rows = [['front', 'back', 'source', 'author', 'lang', 'post_created_at', 'back_source']];
    for (const c of list) rows.push([c.front, c.back, c.url, c.author, c.lang, c.createdAt || '', c.backSource || '']);
    return rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
  }

  function exportTsv() { download(buildTsv(), 'tsv', 'text/tab-separated-values;charset=utf-8'); }
  function exportCsv() { download(buildCsv(), 'csv', 'text/csv;charset=utf-8'); }
  function exportJson() { download(JSON.stringify({ exportedAt: new Date().toISOString(), cards }, null, 2), 'json', 'application/json'); }

  function clearAll() {
    cards = [];
    translations.clear();
    persist();
    render();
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
    input,select{font:inherit;background:#0f1419;color:#e7e9ea;border:1px solid #38444d;border-radius:6px;padding:3px 6px}
    .row{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
    .muted{color:#8b98a5;font-size:12px}
    .card{border:1px solid #38444d;border-radius:8px;padding:6px 8px;display:flex;flex-direction:column;gap:4px}
    .front{font-weight:600}
    .card input{width:100%;box-sizing:border-box}
    .list{display:flex;flex-direction:column;gap:6px}
    a{color:#1d9bf0}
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

  function readForm() {
    if (!ui.lang) return;
    CONFIG.lang = ui.lang.value.trim().toLowerCase();
    CONFIG.topic = ui.topic.value.trim();
    CONFIG.mode = ui.mode.value;
    CONFIG.minWords = Math.max(1, parseInt(ui.minW.value, 10) || CONFIG.minWords);
    CONFIG.maxWords = Math.max(CONFIG.minWords, parseInt(ui.maxW.value, 10) || CONFIG.maxWords);
    lsSet('settings', { lang: CONFIG.lang, topic: CONFIG.topic, mode: CONFIG.mode, minWords: CONFIG.minWords, maxWords: CONFIG.maxWords });
  }

  function showPost(postId) {
    for (const a of document.querySelectorAll('article[data-testid="tweet"]')) {
      const ref = articleId(a);
      if (ref && ref.id === postId) {
        a.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }
    }
    setStatus('That post is not on the page any more. Open it from the link.');
  }

  function render() {
    if (!ui.list) return;
    const filled = cards.filter((c) => c.back).length;
    ui.count.textContent = `${cards.length} cards, ${filled} with a back`;
    ui.list.textContent = '';
    const recent = cards.slice(-60).reverse();
    for (const c of recent) {
      const back = el('input', { type: 'text', placeholder: 'Back: press "Translate post" on X, or type it' });
      back.value = c.back || '';
      back.addEventListener('change', () => {
        c.back = back.value.trim();
        c.backSource = c.back ? 'manual' : '';
        persist();
        ui.count.textContent = `${cards.length} cards, ${cards.filter((x) => x.back).length} with a back`;
      });
      ui.list.append(el('div', { class: 'card' },
        el('div', { class: 'front', text: c.front }),
        back,
        el('div', { class: 'row muted' },
          el('span', { text: `@${c.author} · ${c.lang}` }),
          el('button', { class: 'ghost small', text: 'Show', onclick: () => showPost(c.postId) }),
          el('a', { href: c.url, target: '_blank', rel: 'noopener', text: 'Open' }),
          el('button', {
            class: 'ghost small',
            text: 'Delete',
            onclick: () => { cards = cards.filter((x) => x.key !== c.key); persist(); render(); },
          }))));
    }
    if (cards.length > recent.length) ui.list.append(el('div', { class: 'muted', text: `Showing the newest ${recent.length}. Exports include all.` }));
  }

  function buildUi() {
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;top:70px;right:16px;z-index:2147483646';
    const root = host.attachShadow({ mode: 'open' });
    root.append(el('style', { text: CSS }));
    const box = el('div', { class: 'box' });
    const head = el('div', { class: 'head' },
      el('span', { class: 'title', text: '🗂️ Language Flashcards' }),
      el('button', { class: 'icon', title: 'Collapse', text: '_', onclick: () => box.classList.toggle('collapsed') }),
      el('button', { class: 'icon', title: 'Close', text: 'x', onclick: () => destroy() }));
    ui.lang = el('input', { type: 'text', size: '4', value: CONFIG.lang, title: 'Language code' });
    ui.topic = el('input', { type: 'text', size: '14', value: CONFIG.topic, placeholder: 'topic (optional)' });
    ui.mode = el('select', {},
      el('option', { value: 'search', text: 'Search lang:xx' }),
      el('option', { value: 'timeline', text: 'Current timeline' }));
    ui.mode.value = CONFIG.mode;
    ui.minW = el('input', { type: 'number', min: '1', max: '50', value: String(CONFIG.minWords), style: 'width:48px' });
    ui.maxW = el('input', { type: 'number', min: '1', max: '80', value: String(CONFIG.maxWords), style: 'width:48px' });
    ui.status = el('div', { class: 'muted', text: 'Set a language, then collect.' });
    ui.count = el('div', { class: 'muted' });
    ui.list = el('div', { class: 'list' });
    const body = el('div', { class: 'body' },
      el('div', { class: 'row' }, el('span', { text: 'Lang' }), ui.lang, ui.topic),
      el('div', { class: 'row' }, ui.mode, el('span', { class: 'muted', text: 'words' }), ui.minW, el('span', { text: 'to' }), ui.maxW),
      el('div', { class: 'row' },
        el('button', { text: 'Search and collect', onclick: () => start() }),
        el('button', { class: 'ghost', text: 'Stop', onclick: () => stop() })),
      ui.status,
      el('div', { class: 'row' },
        el('button', { class: 'ghost small', text: 'Anki TSV', onclick: () => exportTsv() }),
        el('button', { class: 'ghost small', text: 'CSV', onclick: () => exportCsv() }),
        el('button', { class: 'ghost small', text: 'JSON', onclick: () => exportJson() }),
        el('button', {
          class: 'ghost small',
          text: 'Clear',
          onclick: () => { if (window.confirm('Delete all saved flashcards from this browser?')) clearAll(); },
        })),
      ui.count,
      ui.list);
    box.append(head, body);
    root.append(box);
    makeDraggable(host, head);
    document.body.append(host);
    ui.host = host;
    render();
  }

  function setStatus(text) {
    if (ui.status) ui.status.textContent = text;
  }
  function log(msg) {
    console.log(`🗂️ [${ID}] ${msg}`);
  }

  // Watch the page for translations X renders after "Translate post"
  let pending = 0;
  const observer = new MutationObserver(() => {
    if (pending) return;
    pending = setTimeout(() => { pending = 0; domTranslations(); }, 400);
  });

  function destroy() {
    state.stop = true;
    observer.disconnect();
    removeTap();
    if (ui.host) ui.host.remove();
  }

  installTap(onPayload);
  buildUi();
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });

  window.XActions[ID] = {
    start,
    stop,
    destroy,
    cards: () => cards.slice(),
    data: () => cards.slice(),
    tsv: () => buildTsv(),
    exportTsv,
    exportCsv,
    exportJson,
    export: exportTsv,
    clear: clearAll,
    config: CONFIG,
  };
  log(`Ready with ${cards.length} saved cards.`);
})();
