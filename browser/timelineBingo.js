// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🎱 Timeline Bingo
 * ============================================================
 *
 * @name        timelineBingo.js
 * @description Build a 5x5 bingo card from the stock phrases of your timeline or a search, then
 *              watch new posts mark the squares for you and celebrate when you get a line.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com/home, or any search or list page
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. Press "New card". The script scrolls to read a sample of posts, finds
 *    the most repeated 2 to 4 word phrases (phrases that start or end
 *    with filler words like "the", "of" or "and" are skipped) and lays
 *    out 24 of them around a FREE square. Put your own phrases in
 *    CONFIG.phrases to skip the sampling.
 * 5. Keep browsing. Every post that shows up after the card was made is
 *    checked; a square is marked when a post contains its phrase. A full
 *    row, column or diagonal gets a celebration.
 * 6. "Export HTML" saves the card with the posts that marked each square.
 *
 * The card is saved in this browser, so a reload keeps your game.
 * Read-only: no button on X is clicked and nothing is sent anywhere.
 *
 * Console: XActions.timelineBingo.newCard() / .card() / .exportHtml() / .exportJson()
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * phrases         your own phrases (24 or more uses them instead of sampling)
 * samplePosts     posts to read before building the card
 * minPhraseCount  a phrase must appear in at least this many posts
 * scrollDelay     ms to wait after each scroll while sampling
 * stallLimit      stop sampling after this many scrolls with nothing new
 * autoScroll      keep scrolling slowly after the card is made, to bring
 *                 in more posts (false = only what you scroll to yourself)
 * autoScrollDelay ms between those scrolls
 * sound           play a short beep on a line
 * extraStopwords  more words to ignore at phrase edges
 */
(() => {
  'use strict';

  const CONFIG = {
    phrases: [],             // your own phrases, 24+ to skip sampling
    samplePosts: 150,        // posts read before building the card
    minPhraseCount: 2,       // phrase must be in this many posts
    scrollDelay: 1600,       // ms after each sampling scroll
    stallLimit: 3,           // scrolls with nothing new before stopping
    autoScroll: false,       // keep scrolling after the card is made
    autoScrollDelay: 6000,   // ms between those scrolls
    sound: true,             // beep on a line
    extraStopwords: [],      // more words to ignore at phrase edges
  };

  const ID = 'timelineBingo';
  const LS = 'xactions.timelineBingo.';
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

  function htmlEscape(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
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
    } catch (e) {
      log('Could not save the card to localStorage.');
    }
  }

  function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  // ---------------------------------------------------------------
  // Phrase mining
  // ---------------------------------------------------------------
  const STOPWORDS = new Set((
    'a an and are as at be been being but by can could did do does doing done for from had has have having he her ' +
    'here hers him his how i if in into is it its just me more most my no not now of off on once only or other our ' +
    'out over own same she should so some such than that the their them then there these they this those through ' +
    'to too under until up very was we were what when where which while who whom why will with would you your yours ' +
    'im ive id ill youre youve dont doesnt didnt isnt wasnt cant wont about after again all also am any because ' +
    'before below between both down during each few further let lets get got go going gonna like rt via amp us ' +
    'one two new day today really still even much many every way want know think see make people thing things'
  ).split(/\s+/).concat(CONFIG.extraStopwords.map((w) => String(w).toLowerCase())));

  const EDGE_WORDS = new Set('a an the and or but of to in on at for from by with as into than via amp rt'.split(' '));

  function tokens(text) {
    return String(text || '')
      .toLowerCase()
      .replace(/https?:\/\/\S+/g, ' ')
      .replace(/[@#][\p{L}\p{N}_]+/gu, ' ')
      .replace(/[\u2019']/g, '')
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter(Boolean);
  }

  function normalizePhrase(p) {
    return tokens(p).join(' ');
  }

  function containsPhrase(text, phrase) {
    const hay = ' ' + tokens(text).join(' ') + ' ';
    return phrase ? hay.includes(' ' + phrase + ' ') : false;
  }

  /** Most frequent 2 to 4 word phrases, counted once per post, without overlaps. */
  function minePhrases(texts, want = 24, minCount = 2) {
    const df = new Map();
    for (const text of texts) {
      const toks = tokens(text);
      const seen = new Set();
      for (let n = 2; n <= 4; n++) {
        for (let i = 0; i + n <= toks.length; i++) {
          const gram = toks.slice(i, i + n);
          // Articles, prepositions and conjunctions never sit at an edge; other common
          // words may start a 3 to 4 word phrase ("we are so back") or end a 2 word one ("ship it")
          if (EDGE_WORDS.has(gram[0]) || EDGE_WORDS.has(gram[n - 1])) continue;
          if (n === 2 && STOPWORDS.has(gram[0])) continue;
          if (n > 2 && STOPWORDS.has(gram[n - 1]) && STOPWORDS.has(gram[0])) continue;
          if (gram.every((w) => STOPWORDS.has(w) || /^\d+$/.test(w))) continue;
          if (gram.some((w) => w.length > 24)) continue;
          const key = gram.join(' ');
          if (seen.has(key)) continue;
          seen.add(key);
          df.set(key, (df.get(key) || 0) + 1);
        }
      }
    }
    const ranked = Array.from(df.entries())
      .filter(([, c]) => c >= minCount)
      .sort((a, b) => b[1] - a[1] || b[0].split(' ').length - a[0].split(' ').length || a[0].localeCompare(b[0]));
    const kept = [];
    for (const [phrase, count] of ranked) {
      const padded = ' ' + phrase + ' ';
      const overlaps = kept.some((k) => (' ' + k.phrase + ' ').includes(padded) || padded.includes(' ' + k.phrase + ' '));
      if (overlaps) continue;
      kept.push({ phrase, count });
      if (kept.length >= want) break;
    }
    return kept;
  }

  /** Indices of every completed line (rows, columns, diagonals) on a 5x5 board. */
  function completedLines(marked) {
    const lines = [];
    for (let r = 0; r < 5; r++) lines.push([0, 1, 2, 3, 4].map((c) => r * 5 + c));
    for (let c = 0; c < 5; c++) lines.push([0, 1, 2, 3, 4].map((r) => r * 5 + c));
    lines.push([0, 6, 12, 18, 24], [4, 8, 12, 16, 20]);
    return lines.map((line, i) => ({ i, line })).filter(({ line }) => line.every((idx) => marked[idx]));
  }

  // ---------------------------------------------------------------
  // State
  // ---------------------------------------------------------------
  /** card: {createdAt, page, squares: [{phrase, count, free?}], marks: {idx: {id,url,author,text,at}}, lines: [i], seen: [ids]} */
  let card = lsGet('card', null);
  const posts = new Map();       // id -> {id, url, author, text}
  const state = { phase: card ? 'playing' : 'idle', stop: false, rateLimited: false };
  const seenBefore = new Set(card && Array.isArray(card.seen) ? card.seen : []);

  function saveCard() {
    if (!card) return;
    card.seen = Array.from(seenBefore).slice(-3000);
    lsSet('card', card);
  }

  // ---------------------------------------------------------------
  // Tap and DOM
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
        const url = String(typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) || '');
        const m = url.match(GQL);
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
      url: `https://x.com/${handle || 'i'}/status/${raw.rest_id}`,
      author: handle,
      text: (note && note.text) || legacy.full_text || '',
    };
  }

  function addPost(p) {
    if (!p || !p.id || posts.has(p.id)) return false;
    posts.set(p.id, p);
    if (posts.size > 5000) posts.delete(posts.keys().next().value);
    if (state.phase === 'sampling') seenBefore.add(p.id);
    else if (state.phase === 'playing') checkPost(p);
    return true;
  }

  function onPayload(json, op, status) {
    if (status === 429) { state.rateLimited = true; return; }
    if (/^(UserByScreenName|UserByRestId)$/.test(op)) return;
    const nodes = [];
    try { collectTweetNodes(json, nodes); } catch (e) { return; }
    let added = 0;
    for (const n of nodes) {
      try { if (addPost(parseTweet(n))) added++; } catch (e) { /* skip */ }
    }
    if (added) updateStatus();
  }

  function domSweep() {
    let added = 0;
    for (const a of document.querySelectorAll('article[data-testid="tweet"]')) {
      const timeEl = a.querySelector('time');
      const link = timeEl && timeEl.closest('a[href*="/status/"]');
      const m = link && (link.getAttribute('href') || '').match(/^\/([A-Za-z0-9_]+)\/status\/(\d+)/);
      if (!m || posts.has(m[2])) continue;
      const textEl = a.querySelector('[data-testid="tweetText"]');
      if (addPost({ id: m[2], url: `https://x.com/${m[1]}/status/${m[2]}`, author: m[1], text: textEl ? textEl.innerText : '' })) added++;
    }
    if (added) updateStatus();
    return added;
  }

  function rateLimitVisible() {
    for (const b of document.querySelectorAll('[role="button"], button')) {
      if ((b.textContent || '').trim() === 'Retry') return true;
    }
    const toast = document.querySelector('[data-testid="toast"]');
    return !!(toast && /rate limit|try again later/i.test(toast.textContent || ''));
  }

  // ---------------------------------------------------------------
  // Game
  // ---------------------------------------------------------------
  function buildSquares(list) {
    const squares = shuffle(list.slice(0, 24)).map((p) => ({ phrase: p.phrase, count: p.count || 0 }));
    squares.splice(12, 0, { phrase: 'FREE', count: 0, free: true });
    return squares;
  }

  async function newCard() {
    if (state.phase === 'sampling') return;
    state.stop = false;
    state.rateLimited = false;
    const own = (CONFIG.phrases || []).map(normalizePhrase).filter(Boolean);
    const uniqueOwn = Array.from(new Set(own));
    let list;
    if (uniqueOwn.length >= 24) {
      list = uniqueOwn.map((phrase) => ({ phrase, count: 0 }));
      for (const id of posts.keys()) seenBefore.add(id);
    } else {
      state.phase = 'sampling';
      seenBefore.clear();
      for (const id of posts.keys()) seenBefore.add(id);
      setStatus('Reading a sample of posts...');
      domSweep();
      let stalls = 0;
      while (!state.stop && posts.size < CONFIG.samplePosts) {
        const before = posts.size;
        window.scrollBy(0, Math.round(window.innerHeight * 0.9));
        await sleep(jitter(CONFIG.scrollDelay));
        domSweep();
        if (state.rateLimited || rateLimitVisible()) { log('X shows a rate limit; building the card from what was read.'); break; }
        stalls = posts.size > before ? 0 : stalls + 1;
        if (stalls >= CONFIG.stallLimit) break;
        setStatus(`Reading a sample of posts... ${posts.size}/${CONFIG.samplePosts}`);
      }
      const mined = minePhrases(Array.from(posts.values()).map((p) => p.text), 24, CONFIG.minPhraseCount);
      const fill = uniqueOwn.filter((p) => !mined.some((m) => m.phrase === p)).map((phrase) => ({ phrase, count: 0 }));
      list = fill.concat(mined).slice(0, 24);
      if (list.length < 24) {
        state.phase = card ? 'playing' : 'idle';
        setStatus(`Only ${list.length} repeated phrases found in ${posts.size} posts. Scroll more, lower minPhraseCount, or add CONFIG.phrases.`);
        return;
      }
    }
    card = {
      createdAt: new Date().toISOString(),
      page: location.href,
      squares: buildSquares(list),
      marks: { 12: { free: true } },
      lines: [],
      seen: [],
    };
    state.phase = 'playing';
    saveCard();
    renderCard();
    setStatus('Card ready. New posts will mark squares as they appear.');
    log(`New card with ${card.squares.length - 1} phrases.`);
    window.scrollTo(0, 0);
  }

  function checkPost(p) {
    if (!card || seenBefore.has(p.id)) return;
    seenBefore.add(p.id);
    let changed = false;
    card.squares.forEach((sq, idx) => {
      if (sq.free || card.marks[idx]) return;
      if (containsPhrase(p.text, sq.phrase)) {
        card.marks[idx] = { id: p.id, url: p.url, author: p.author, text: String(p.text).slice(0, 280), at: new Date().toISOString() };
        changed = true;
        log(`Marked "${sq.phrase}" from @${p.author}`);
      }
    });
    if (!changed) return;
    const done = completedLines(card.marks).map((l) => l.i);
    const fresh = done.filter((i) => !card.lines.includes(i));
    card.lines = done;
    saveCard();
    renderCard();
    if (fresh.length) celebrate(done.length);
  }

  function resetMarks() {
    if (!card) return;
    card.marks = { 12: { free: true } };
    card.lines = [];
    for (const id of posts.keys()) seenBefore.add(id);
    saveCard();
    renderCard();
  }

  // ---------------------------------------------------------------
  // Celebration
  // ---------------------------------------------------------------
  function beep() {
    if (!CONFIG.sound) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      const ctx = new AC();
      [523, 659, 784, 1047].forEach((freq, i) => {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.type = 'triangle';
        o.frequency.value = freq;
        g.gain.setValueAtTime(0.0001, ctx.currentTime + i * 0.12);
        g.gain.exponentialRampToValueAtTime(0.2, ctx.currentTime + i * 0.12 + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + i * 0.12 + 0.25);
        o.connect(g).connect(ctx.destination);
        o.start(ctx.currentTime + i * 0.12);
        o.stop(ctx.currentTime + i * 0.12 + 0.3);
      });
      setTimeout(() => ctx.close(), 1500);
    } catch (e) { /* audio blocked */ }
  }

  function celebrate(lineCount) {
    beep();
    if (!ui.root) return;
    const layer = el('div', { class: 'party' });
    layer.append(el('div', { class: 'bingo', text: lineCount > 1 ? `BINGO x${lineCount}!` : 'BINGO!' }));
    const colors = ['#1d9bf0', '#f91880', '#00ba7c', '#ffd400', '#7856ff'];
    for (let i = 0; i < 80; i++) {
      const bit = el('i', {});
      bit.style.left = Math.random() * 100 + 'vw';
      bit.style.background = colors[i % colors.length];
      bit.style.animationDelay = (Math.random() * 0.8).toFixed(2) + 's';
      bit.style.animationDuration = (1.8 + Math.random() * 1.4).toFixed(2) + 's';
      layer.append(bit);
    }
    ui.root.append(layer);
    setTimeout(() => layer.remove(), 3800);
    log(`BINGO! ${lineCount} line(s).`);
  }

  // ---------------------------------------------------------------
  // Export
  // ---------------------------------------------------------------
  function buildHtml() {
    if (!card) return '';
    const lineCells = new Set();
    const L = [];
    for (let r = 0; r < 5; r++) L.push([0, 1, 2, 3, 4].map((c) => r * 5 + c));
    for (let c = 0; c < 5; c++) L.push([0, 1, 2, 3, 4].map((r) => r * 5 + c));
    L.push([0, 6, 12, 18, 24], [4, 8, 12, 16, 20]);
    for (const i of card.lines) for (const idx of L[i]) lineCells.add(idx);
    const cells = card.squares.map((sq, idx) => {
      const mark = card.marks[idx];
      const cls = ['cell', mark ? 'on' : '', lineCells.has(idx) ? 'line' : ''].join(' ').trim();
      const proof = mark && mark.url ? `<a href="${htmlEscape(mark.url)}">@${htmlEscape(mark.author)}</a>` : '';
      return `<td class="${cls}"><div class="p">${htmlEscape(sq.phrase)}</div>${proof}</td>`;
    });
    const rows = [0, 1, 2, 3, 4].map((r) => `<tr>${cells.slice(r * 5, r * 5 + 5).join('')}</tr>`).join('\n');
    const marked = card.squares.map((sq, idx) => ({ sq, mark: card.marks[idx] })).filter((x) => x.mark && x.mark.url);
    const list = marked.map((x) => `<li><strong>${htmlEscape(x.sq.phrase)}</strong>: <a href="${htmlEscape(x.mark.url)}">@${htmlEscape(x.mark.author)}</a> ${htmlEscape(x.mark.text)}</li>`).join('\n');
    return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Timeline Bingo ${htmlEscape(card.createdAt.slice(0, 10))}</title>
<style>
body{font:15px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;max-width:860px;margin:24px auto;padding:0 16px;color:#0f1419}
table{border-collapse:collapse;width:100%;table-layout:fixed}
td{border:2px solid #cfd9de;height:110px;text-align:center;vertical-align:middle;padding:6px;word-wrap:break-word}
td.on{background:#d6ecfd}
td.line{background:#1d9bf0;color:#fff}
td.line a{color:#fff}
.p{font-weight:700;margin-bottom:4px}
a{color:#1d9bf0;font-size:12px}
li{margin:6px 0}
.muted{color:#536471;font-size:13px}
</style></head><body>
<h1>Timeline Bingo</h1>
<p class="muted">Card made ${htmlEscape(card.createdAt)} from ${htmlEscape(card.page)}. ${card.lines.length} line(s). Exported ${htmlEscape(new Date().toISOString())}.</p>
<table>
${rows}
</table>
<h2>Posts that marked a square</h2>
<ul>
${list || '<li class="muted">None yet.</li>'}
</ul>
</body></html>
`;
  }

  function exportHtml() {
    if (!card) return log('No card yet.');
    download(buildHtml(), 'html', 'text/html;charset=utf-8');
  }

  function exportJson() {
    if (!card) return log('No card yet.');
    download(JSON.stringify(card, null, 2), 'json', 'application/json');
  }

  // ---------------------------------------------------------------
  // UI
  // ---------------------------------------------------------------
  const CSS = `
    :host{all:initial}
    .box{width:380px;max-height:86vh;display:flex;flex-direction:column;background:#15202b;color:#e7e9ea;font:13px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;border:1px solid #38444d;border-radius:12px;box-shadow:0 8px 28px rgba(0,0,0,.45);overflow:hidden}
    .head{display:flex;align-items:center;gap:6px;padding:8px 10px;background:#1e2732;cursor:move;user-select:none}
    .title{flex:1;font-weight:700}
    .body{padding:10px;display:flex;flex-direction:column;gap:8px;overflow:auto}
    .collapsed .body{display:none}
    button{font:inherit;background:#1d9bf0;color:#fff;border:0;border-radius:999px;padding:5px 12px;cursor:pointer}
    button.ghost{background:transparent;border:1px solid #536471;color:#e7e9ea}
    button.icon{background:transparent;color:#8b98a5;padding:0 6px}
    button.small{padding:2px 8px;font-size:12px}
    .row{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
    .muted{color:#8b98a5;font-size:12px}
    .grid{display:grid;grid-template-columns:repeat(5,1fr);gap:3px}
    .sq{aspect-ratio:1/1;border:1px solid #38444d;border-radius:6px;display:flex;align-items:center;justify-content:center;text-align:center;font-size:11px;line-height:1.15;padding:3px;overflow:hidden;word-break:break-word;cursor:default}
    .sq.on{background:#1d4f73;border-color:#1d9bf0}
    .sq.free{background:#2f3336;font-weight:700}
    .sq.line{background:#1d9bf0;color:#fff;font-weight:700}
    .sq a{color:inherit;text-decoration:none}
    .party{position:fixed;inset:0;pointer-events:none;overflow:hidden;z-index:2}
    .party i{position:absolute;top:-12px;width:9px;height:14px;border-radius:2px;animation-name:fall;animation-timing-function:linear;animation-fill-mode:forwards}
    .bingo{position:fixed;top:40%;left:50%;transform:translate(-50%,-50%);font:900 64px/1 system-ui,sans-serif;color:#fff;text-shadow:0 4px 24px #1d9bf0,0 0 2px #000;animation:pop .6s ease-out}
    @keyframes fall{to{transform:translateY(105vh) rotate(720deg)}}
    @keyframes pop{from{transform:translate(-50%,-50%) scale(.2);opacity:0}to{transform:translate(-50%,-50%) scale(1);opacity:1}}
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

  function renderCard() {
    if (!ui.grid) return;
    ui.grid.textContent = '';
    if (!card) {
      ui.grid.append(el('div', { class: 'muted', style: 'grid-column:1/-1', text: 'No card yet. Press "New card".' }));
      return;
    }
    const lineCells = new Set();
    const all = [];
    for (let r = 0; r < 5; r++) all.push([0, 1, 2, 3, 4].map((c) => r * 5 + c));
    for (let c = 0; c < 5; c++) all.push([0, 1, 2, 3, 4].map((r) => r * 5 + c));
    all.push([0, 6, 12, 18, 24], [4, 8, 12, 16, 20]);
    for (const i of card.lines) for (const idx of all[i]) lineCells.add(idx);
    card.squares.forEach((sq, idx) => {
      const mark = card.marks[idx];
      const cls = ['sq', sq.free ? 'free' : '', mark && !sq.free ? 'on' : '', lineCells.has(idx) ? 'line' : ''].join(' ');
      const cell = el('div', { class: cls, title: mark && mark.author ? `Marked by @${mark.author}: ${mark.text}` : (sq.count ? `${sq.phrase} (in ${sq.count} sampled posts)` : sq.phrase) });
      if (mark && mark.url) cell.append(el('a', { href: mark.url, target: '_blank', rel: 'noopener', text: sq.phrase }));
      else cell.textContent = sq.phrase;
      ui.grid.append(cell);
    });
    updateStatus();
  }

  function updateStatus() {
    if (!ui.info) return;
    if (!card) { ui.info.textContent = `${posts.size} posts read.`; return; }
    const marked = Object.keys(card.marks).length - 1;
    ui.info.textContent = `${marked}/24 marked, ${card.lines.length} line(s). ${posts.size} posts read this visit.`;
  }

  function buildUi() {
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;top:70px;right:16px;z-index:2147483646';
    const root = host.attachShadow({ mode: 'open' });
    root.append(el('style', { text: CSS }));
    const box = el('div', { class: 'box' });
    const head = el('div', { class: 'head' },
      el('span', { class: 'title', text: '🎱 Timeline Bingo' }),
      el('button', { class: 'icon', title: 'Collapse', text: '_', onclick: () => box.classList.toggle('collapsed') }),
      el('button', { class: 'icon', title: 'Close', text: 'x', onclick: () => destroy() }));
    ui.grid = el('div', { class: 'grid' });
    ui.status = el('div', { class: 'muted' });
    ui.info = el('div', { class: 'muted' });
    const body = el('div', { class: 'body' },
      el('div', { class: 'row' },
        el('button', { text: 'New card', onclick: () => newCard() }),
        el('button', { class: 'ghost small', text: 'Stop', onclick: () => { state.stop = true; } }),
        el('button', { class: 'ghost small', text: 'Reset marks', onclick: () => resetMarks() })),
      ui.grid,
      ui.info,
      ui.status,
      el('div', { class: 'row' },
        el('button', { class: 'ghost small', text: 'Export HTML', onclick: () => exportHtml() }),
        el('button', { class: 'ghost small', text: 'JSON', onclick: () => exportJson() })));
    box.append(head, body);
    root.append(box);
    makeDraggable(host, head);
    document.body.append(host);
    ui.host = host;
    ui.root = root;
    renderCard();
    setStatus(card ? 'Saved card loaded. New posts will mark squares.' : 'Press "New card" to start.');
  }

  function setStatus(text) {
    if (ui.status) ui.status.textContent = text;
  }
  function log(msg) {
    console.log(`🎱 [${ID}] ${msg}`);
  }

  // Posts rendered from X's cache never pass through the tap, so sweep the page too
  const sweepTimer = setInterval(() => { if (state.phase === 'playing') domSweep(); }, 3000);
  async function autoScrollLoop() {
    while (CONFIG.autoScroll && !state.destroyed) {
      await sleep(jitter(CONFIG.autoScrollDelay));
      if (state.phase !== 'playing' || state.destroyed) continue;
      if (rateLimitVisible()) { log('Rate limit visible; auto scroll stopped.'); return; }
      window.scrollBy(0, Math.round(window.innerHeight * 0.7));
    }
  }

  function destroy() {
    state.stop = true;
    state.destroyed = true;
    clearInterval(sweepTimer);
    removeTap();
    if (ui.host) ui.host.remove();
  }

  installTap(onPayload);
  buildUi();
  autoScrollLoop();

  window.XActions[ID] = {
    newCard,
    start: newCard,
    stop: () => { state.stop = true; },
    destroy,
    resetMarks,
    card: () => (card ? JSON.parse(JSON.stringify(card)) : null),
    data: () => (card ? JSON.parse(JSON.stringify(card)) : null),
    phrases: (n = 24) => minePhrases(Array.from(posts.values()).map((p) => p.text), n, CONFIG.minPhraseCount),
    exportHtml,
    exportJson,
    export: exportHtml,
    config: CONFIG,
  };
  log(card ? 'Saved card loaded.' : 'Ready. Press "New card".');
})();
