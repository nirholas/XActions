// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🔊 Read Aloud
 * ============================================================
 *
 * @name        readAloud.js
 * @description Read the timeline aloud with your browser's built-in voices: author first,
 *              then the post, with the post being read highlighted and scrolled into view.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com/home (any timeline works: a profile, a list, a search)
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. Pick a voice and a speed in the panel, then press Play
 * 5. Pause, Next and Previous work from the panel or the keyboard:
 *    Alt+P play/pause, Alt+N next, Alt+B previous, Alt+S stop
 *
 * Ads are skipped. Long posts are read in full when X sent their text in a
 * response after you pasted the script; posts that were already on screen
 * are read from the page (up to "Show more"). Speech uses the browser's
 * speechSynthesis; nothing is sent anywhere and no button on X is clicked.
 *
 * Console: XActions.readAloud.start() / .pause() / .next() / .previous() / .stop()
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * rate               speaking speed, 0.5 to 2 (1 = normal)
 * pitch              voice pitch, 0 to 2
 * voiceName          exact voice name to use (empty = browser default or the
 *                    first voice matching your page language)
 * announceAuthor     say "<name> says" before each post
 * readReposts        read reposts (announced as "<name> reposted <name>")
 * readQuotedPost     also read the text of a quoted post
 * skipReplies        skip posts that are replies
 * sayLinks           say "link" where a URL is (false = drop URLs silently)
 * stopOnManualScroll stop reading when you scroll the page yourself
 * pauseBetweenMs     silence between two posts
 * highlightColor     outline color of the post being read
 */
(() => {
  'use strict';

  const CONFIG = {
    rate: 1.05,                 // 0.5 to 2
    pitch: 1,                   // 0 to 2
    voiceName: '',              // empty = default voice
    announceAuthor: true,       // say who wrote the post first
    readReposts: true,          // read reposts too
    readQuotedPost: true,       // read the quoted post after the main text
    skipReplies: false,         // skip replies
    sayLinks: true,             // say "link" for URLs
    stopOnManualScroll: true,   // stop when you scroll by hand
    pauseBetweenMs: 600,        // pause between posts
    highlightColor: '#1d9bf0',  // outline color of the current post
  };

  const ID = 'readAloud';
  window.XActions = window.XActions || {};
  if (window.XActions[ID] && typeof window.XActions[ID].destroy === 'function') {
    try { window.XActions[ID].destroy(); } catch (e) { /* ignore */ }
  }

  if (!('speechSynthesis' in window)) {
    console.warn('🔊 [readAloud] This browser has no speechSynthesis. Nothing to do.');
    return;
  }
  const synth = window.speechSynthesis;

  const state = {
    playing: false,
    paused: false,
    currentId: '',
    history: [],          // ids read, oldest first
    session: 0,           // bumps on every skip/stop so stale callbacks are ignored
    ourScrollUntil: 0,    // ignore scroll events caused by us until this time
  };
  /** id -> full post record from X's responses */
  const fullText = new Map();
  /** ids X marked as promoted */
  const promoted = new Set();

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // ---------------------------------------------------------------
  // GraphQL tap: only to get full text of long posts and spot ads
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
        const url = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) || '';
        const m = String(url).match(GQL);
        if (m) res.clone().json().then((json) => onPayload(json, m[1], res.status)).catch(() => { /* not JSON */ });
      } catch (e) { /* never break X */ }
      return res;
    };
    window.fetch = tap.ourFetch;
    XMLHttpRequest.prototype.open = function xactionsTapOpen(method, url, ...rest) {
      this.__xactionsUrl = String(url || '');
      return origOpen.call(this, method, url, ...rest);
    };
    XMLHttpRequest.prototype.send = function xactionsTapSend(...args) {
      const m = this.__xactionsUrl && this.__xactionsUrl.match(GQL);
      if (m) {
        this.addEventListener('load', () => {
          try { onPayload(JSON.parse(this.responseText), m[1], this.status); } catch (e) { /* not JSON */ }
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

  function walk(node, onTweet, inPromoted, depth = 0) {
    if (!node || typeof node !== 'object' || depth > 80) return;
    if (Array.isArray(node)) { for (const n of node) walk(n, onTweet, inPromoted, depth + 1); return; }
    const promotedHere = inPromoted || (typeof node.entryId === 'string' && /promoted/i.test(node.entryId)) || !!node.promotedMetadata;
    const c = node.__typename === 'TweetWithVisibilityResults' ? node.tweet : node;
    if (c && c.rest_id && c.legacy && typeof c.legacy.full_text === 'string') {
      onTweet(c, promotedHere);
      return;
    }
    for (const k of Object.keys(node)) walk(node[k], onTweet, promotedHere, depth + 1);
  }

  function textOf(raw) {
    const note = raw.note_tweet && raw.note_tweet.note_tweet_results && raw.note_tweet.note_tweet_results.result;
    return (note && note.text) || (raw.legacy && raw.legacy.full_text) || '';
  }

  function onPayload(json) {
    walk(json, (raw, isAd) => {
      if (isAd) { promoted.add(raw.rest_id); return; }
      const legacy = raw.legacy || {};
      const rtRes = legacy.retweeted_status_result && legacy.retweeted_status_result.result;
      const rt = rtRes && (rtRes.__typename === 'TweetWithVisibilityResults' ? rtRes.tweet : rtRes);
      const target = rt && rt.rest_id ? rt : raw;
      fullText.set(target.rest_id, textOf(target));
      if (fullText.size > 3000) fullText.delete(fullText.keys().next().value);
    }, false);
  }

  // ---------------------------------------------------------------
  // Reading the page
  // ---------------------------------------------------------------
  function articleId(article) {
    const timeEl = article.querySelector('time');
    const link = timeEl && timeEl.closest('a[href*="/status/"]');
    const m = link && (link.getAttribute('href') || '').match(/\/status\/(\d+)/);
    return m ? m[1] : '';
  }

  function isAd(article) {
    if (!articleId(article)) return true; // ads carry no timestamp link
    if (promoted.has(articleId(article))) return true;
    for (const s of article.querySelectorAll('span')) {
      const t = (s.textContent || '').trim();
      if (t === 'Ad' || t === 'Promoted') return true;
    }
    return false;
  }

  function readableArticles() {
    return Array.from(document.querySelectorAll('article[data-testid="tweet"]')).filter((a) => !isAd(a));
  }

  function findArticle(id) {
    if (!id) return null;
    return readableArticles().find((a) => articleId(a) === id) || null;
  }

  function cleanForSpeech(text) {
    let t = String(text || '');
    t = t.replace(/https?:\/\/\S+/g, CONFIG.sayLinks ? ' link ' : ' ');
    t = t.replace(/(^|\s)#(\w+)/g, '$1hashtag $2');
    t = t.replace(/(^|\s)@(\w+)/g, '$1at $2');
    return t.replace(/\s+/g, ' ').trim();
  }

  function describe(article) {
    const id = articleId(article);
    const nameEl = article.querySelector('[data-testid="User-Name"]');
    const name = nameEl ? (nameEl.innerText || '').split('\n')[0].trim() : 'Someone';
    const social = article.querySelector('[data-testid="socialContext"]');
    const repostBy = social && /repost/i.test(social.textContent || '') ? (social.textContent || '').replace(/\s*reposted\s*$/i, '').trim() : '';
    const isReply = /^Replying to/m.test(article.innerText || '');
    const textEls = Array.from(article.querySelectorAll('[data-testid="tweetText"]'));
    const mainEl = textEls.find((e) => !e.closest('div[role="link"]')) || textEls[0];
    const quoteEl = textEls.find((e) => e.closest('div[role="link"]'));
    const text = fullText.get(id) || (mainEl ? mainEl.innerText : '');
    let quote = '';
    if (CONFIG.readQuotedPost && quoteEl) {
      const qBox = quoteEl.closest('div[role="link"]');
      const qNameEl = qBox && qBox.querySelector('[data-testid="User-Name"]');
      const qName = qNameEl ? (qNameEl.innerText || '').split('\n')[0].trim() : 'someone';
      quote = `Quoting ${qName}: ${quoteEl.innerText}`;
    }
    const hasMedia = !!article.querySelector('[data-testid="tweetPhoto"], video');
    return { id, name, repostBy, isReply, text, quote, hasMedia };
  }

  function speechFor(info) {
    const parts = [];
    if (CONFIG.announceAuthor) {
      parts.push(info.repostBy ? `${info.repostBy} reposted ${info.name}.` : `${info.name} says.`);
    }
    const body = cleanForSpeech(info.text);
    parts.push(body || (info.hasMedia ? 'A post with media and no text.' : 'A post with no text.'));
    if (info.quote) parts.push(cleanForSpeech(info.quote));
    return parts.join(' ');
  }

  /** Split long text: some browsers cut utterances off after about 15 seconds. */
  function chunks(text, max = 220) {
    const sentences = String(text).match(/[^.!?\n]+[.!?]*\s*/g) || [String(text)];
    const out = [];
    let cur = '';
    for (const s of sentences) {
      if ((cur + s).length > max && cur) { out.push(cur.trim()); cur = ''; }
      if (s.length > max) {
        const words = s.split(/\s+/);
        for (const w of words) {
          if ((cur + ' ' + w).length > max && cur) { out.push(cur.trim()); cur = ''; }
          cur += ' ' + w;
        }
      } else {
        cur += s;
      }
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  // ---------------------------------------------------------------
  // Voice
  // ---------------------------------------------------------------
  function voices() {
    return synth.getVoices();
  }

  function pickVoice() {
    const all = voices();
    if (ui.voice && ui.voice.value) return all.find((v) => v.name === ui.voice.value) || null;
    if (CONFIG.voiceName) return all.find((v) => v.name === CONFIG.voiceName) || null;
    const lang = (document.documentElement.lang || navigator.language || 'en').toLowerCase().slice(0, 2);
    return all.find((v) => v.default && v.lang.toLowerCase().startsWith(lang)) ||
      all.find((v) => v.lang.toLowerCase().startsWith(lang)) || null;
  }

  function speak(text, session) {
    return new Promise((resolve) => {
      const parts = chunks(text);
      let i = 0;
      const nextPart = () => {
        if (session !== state.session) return resolve(false);
        if (i >= parts.length) return resolve(true);
        const u = new SpeechSynthesisUtterance(parts[i++]);
        const v = pickVoice();
        if (v) { u.voice = v; u.lang = v.lang; }
        u.rate = Number(ui.rate ? ui.rate.value : CONFIG.rate) || 1;
        u.pitch = CONFIG.pitch;
        u.onend = nextPart;
        u.onerror = () => resolve(false);
        synth.speak(u);
      };
      nextPart();
    });
  }

  // ---------------------------------------------------------------
  // Highlight and scroll
  // ---------------------------------------------------------------
  let highlighted = null;
  function highlight(article) {
    unhighlight();
    if (!article) return;
    highlighted = { el: article, outline: article.style.outline, offset: article.style.outlineOffset };
    article.style.outline = `3px solid ${CONFIG.highlightColor}`;
    article.style.outlineOffset = '-3px';
    state.ourScrollUntil = Date.now() + 1500;
    article.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
  function unhighlight() {
    if (highlighted && highlighted.el) {
      highlighted.el.style.outline = highlighted.outline;
      highlighted.el.style.outlineOffset = highlighted.offset;
    }
    highlighted = null;
  }

  function onUserScroll(e) {
    if (!state.playing || !CONFIG.stopOnManualScroll) return;
    if (Date.now() < state.ourScrollUntil) return;
    if (e.type === 'keydown' && !['PageDown', 'PageUp', 'ArrowDown', 'ArrowUp', 'Home', 'End', ' '].includes(e.key)) return;
    if (e.type === 'keydown' && e.target && /input|textarea/i.test(e.target.tagName || '')) return;
    if (e.type === 'keydown' && e.target && e.target.isContentEditable) return;
    log('Manual scroll seen, stopping.');
    stop();
  }

  // ---------------------------------------------------------------
  // Playback loop
  // ---------------------------------------------------------------
  /** The next readable article after the current one, scrolling to load more if needed. */
  async function nextArticle(session) {
    for (let attempt = 0; attempt < 6; attempt++) {
      if (session !== state.session) return null;
      const list = readableArticles();
      let idx = -1;
      if (state.currentId) idx = list.findIndex((a) => articleId(a) === state.currentId);
      const candidates = idx >= 0 ? list.slice(idx + 1) : list.filter((a) => a.getBoundingClientRect().bottom > 0);
      const found = candidates.find((a) => {
        if (!CONFIG.readReposts && /repost/i.test((a.querySelector('[data-testid="socialContext"]') || {}).textContent || '')) return false;
        if (CONFIG.skipReplies && /^Replying to/m.test(a.innerText || '')) return false;
        return !state.history.includes(articleId(a)) || idx < 0;
      });
      if (found) return found;
      state.ourScrollUntil = Date.now() + 2500;
      window.scrollBy(0, Math.round(window.innerHeight * 0.8));
      await sleep(1500);
    }
    return null;
  }

  async function loop(session) {
    while (state.playing && session === state.session) {
      const article = await nextArticle(session);
      if (session !== state.session) return;
      if (!article) {
        log('No more posts found.');
        stop();
        return;
      }
      await readArticle(article, session);
      if (session !== state.session) return;
      await sleep(CONFIG.pauseBetweenMs);
    }
  }

  async function readArticle(article, session) {
    const info = describe(article);
    state.currentId = info.id;
    if (state.history[state.history.length - 1] !== info.id) state.history.push(info.id);
    if (state.history.length > 500) state.history.shift();
    highlight(article);
    setStatus(`Reading ${info.name}`);
    await speak(speechFor(info), session);
  }

  function start() {
    if (state.paused) return resume();
    if (state.playing) return;
    state.playing = true;
    state.paused = false;
    state.session++;
    synth.cancel();
    setStatus('Playing');
    loop(state.session);
  }

  function pause() {
    if (!state.playing) return;
    if (state.paused) return resume();
    synth.pause();
    state.paused = true;
    setStatus('Paused');
  }

  function resume() {
    synth.resume();
    state.paused = false;
    setStatus('Playing');
  }

  function togglePlay() {
    if (!state.playing) start();
    else pause();
  }

  function next() {
    state.session++;
    synth.cancel();
    state.paused = false;
    state.playing = true;
    loop(state.session);
  }

  async function previous() {
    state.session++;
    synth.cancel();
    state.paused = false;
    state.playing = true;
    const session = state.session;
    // history ends with the current post; the one before it is the target
    const idx = state.history.lastIndexOf(state.currentId);
    const prevId = idx > 0 ? state.history[idx - 1] : '';
    const article = findArticle(prevId);
    if (!article) {
      setStatus('Previous post is no longer on the page');
      state.playing = false;
      return;
    }
    state.history = state.history.slice(0, idx);
    await readArticle(article, session);
    if (session === state.session) {
      await sleep(CONFIG.pauseBetweenMs);
      loop(session);
    }
  }

  function stop() {
    state.session++;
    state.playing = false;
    state.paused = false;
    synth.cancel();
    unhighlight();
    setStatus('Stopped');
  }

  function onKey(e) {
    if (!e.altKey) return;
    const k = e.code;
    if (k === 'KeyP') { e.preventDefault(); togglePlay(); }
    else if (k === 'KeyN') { e.preventDefault(); next(); }
    else if (k === 'KeyB') { e.preventDefault(); previous(); }
    else if (k === 'KeyS') { e.preventDefault(); stop(); }
  }

  // ---------------------------------------------------------------
  // UI (Shadow DOM)
  // ---------------------------------------------------------------
  const CSS = `
    :host{all:initial}
    .box{width:290px;background:#15202b;color:#e7e9ea;font:13px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;border:1px solid #38444d;border-radius:12px;box-shadow:0 8px 28px rgba(0,0,0,.45);overflow:hidden}
    .head{display:flex;align-items:center;gap:6px;padding:8px 10px;background:#1e2732;cursor:move;user-select:none}
    .title{flex:1;font-weight:700}
    .body{padding:10px;display:flex;flex-direction:column;gap:8px}
    .collapsed .body{display:none}
    button{font:inherit;background:#1d9bf0;color:#fff;border:0;border-radius:999px;padding:5px 12px;cursor:pointer}
    button.ghost{background:transparent;border:1px solid #536471;color:#e7e9ea}
    button.icon{background:transparent;color:#8b98a5;padding:0 6px}
    select,input{font:inherit;background:#0f1419;color:#e7e9ea;border:1px solid #38444d;border-radius:6px;padding:3px 5px;max-width:100%}
    .row{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
    .muted{color:#8b98a5;font-size:12px}
    label{display:flex;gap:6px;align-items:center}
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

  function fillVoices() {
    if (!ui.voice) return;
    const keep = ui.voice.value || CONFIG.voiceName;
    ui.voice.textContent = '';
    ui.voice.append(el('option', { value: '', text: 'Default voice' }));
    for (const v of voices()) {
      const opt = el('option', { value: v.name, text: `${v.name} (${v.lang})` });
      if (v.name === keep) opt.selected = true;
      ui.voice.append(opt);
    }
  }

  function buildUi() {
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;bottom:20px;right:16px;z-index:2147483646';
    const root = host.attachShadow({ mode: 'open' });
    root.append(el('style', { text: CSS }));
    const box = el('div', { class: 'box' });
    const head = el('div', { class: 'head' },
      el('span', { class: 'title', text: '🔊 Read Aloud' }),
      el('button', { class: 'icon', title: 'Collapse', text: '_', onclick: () => box.classList.toggle('collapsed') }),
      el('button', { class: 'icon', title: 'Close', text: 'x', onclick: () => destroy() }));
    ui.voice = el('select', { title: 'Voice' });
    ui.rate = el('input', { type: 'range', min: '0.5', max: '2', step: '0.05', value: String(CONFIG.rate) });
    ui.rateLabel = el('span', { class: 'muted', text: `${CONFIG.rate}x` });
    ui.rate.addEventListener('input', () => { ui.rateLabel.textContent = `${ui.rate.value}x`; });
    ui.scrollStop = el('input', { type: 'checkbox' });
    ui.scrollStop.checked = CONFIG.stopOnManualScroll;
    ui.scrollStop.addEventListener('change', () => { CONFIG.stopOnManualScroll = ui.scrollStop.checked; });
    ui.status = el('div', { class: 'muted', text: 'Ready' });
    const body = el('div', { class: 'body' },
      ui.voice,
      el('label', {}, el('span', { text: 'Speed' }), ui.rate, ui.rateLabel),
      el('div', { class: 'row' },
        el('button', { class: 'ghost', title: 'Previous (Alt+B)', text: 'Prev', onclick: () => previous() }),
        el('button', { title: 'Play or pause (Alt+P)', text: 'Play / Pause', onclick: () => togglePlay() }),
        el('button', { class: 'ghost', title: 'Next (Alt+N)', text: 'Next', onclick: () => next() }),
        el('button', { class: 'ghost', title: 'Stop (Alt+S)', text: 'Stop', onclick: () => stop() })),
      el('label', { class: 'muted' }, ui.scrollStop, el('span', { text: 'Stop when I scroll myself' })),
      ui.status);
    box.append(head, body);
    root.append(box);
    makeDraggable(host, head);
    document.body.append(host);
    ui.host = host;
    fillVoices();
  }

  function setStatus(text) {
    if (ui.status) ui.status.textContent = text;
  }
  function log(msg) {
    console.log(`🔊 [${ID}] ${msg}`);
  }

  function destroy() {
    stop();
    removeTap();
    synth.removeEventListener('voiceschanged', fillVoices);
    window.removeEventListener('wheel', onUserScroll);
    window.removeEventListener('touchmove', onUserScroll);
    window.removeEventListener('keydown', onUserScroll, true);
    window.removeEventListener('keydown', onKey, true);
    if (ui.host) ui.host.remove();
  }

  installTap(onPayload);
  buildUi();
  synth.addEventListener('voiceschanged', fillVoices);
  window.addEventListener('wheel', onUserScroll, { passive: true });
  window.addEventListener('touchmove', onUserScroll, { passive: true });
  window.addEventListener('keydown', onUserScroll, true);
  window.addEventListener('keydown', onKey, true);

  window.XActions[ID] = {
    start,
    pause,
    resume,
    next,
    previous,
    stop,
    destroy,
    voices: () => voices().map((v) => ({ name: v.name, lang: v.lang, default: v.default })),
    data: () => ({ playing: state.playing, paused: state.paused, currentId: state.currentId, read: state.history.slice() }),
    config: CONFIG,
  };
  log('Ready. Press Play in the panel or Alt+P.');
})();
