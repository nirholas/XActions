// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🌡️ Quote Dunk Meter
 * ============================================================
 *
 * @name        quoteDunkMeter.js
 * @description Read the quote posts of one post and sort each into supportive, neutral or
 *              negative with a small word list, emoji cues and negation handling, then score the pile.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com/USERNAME/status/POST_ID/quotes (open a post, click its quote count)
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. Press Start. The page scrolls through the quotes and each one is scored.
 * 5. The panel shows the overall dunk score, the most negative and the most
 *    supportive quotes, and the words or emoji that decided each label.
 * 6. Export JSON or CSV, or use the console:
 *    XActions.quoteDunkMeter.report(), .export('csv'), .score('text to test')
 *
 * HOW A QUOTE IS SCORED (no AI, nothing leaves the page)
 *  - Each word or phrase in the built-in lists adds or removes points
 *    ("well said" +2.5, "clown" -2.5, "who asked" -2.5 ...).
 *  - "not", "never", "isn't" and similar within three words before a term flip it
 *    ("not wrong" counts as positive).
 *  - "very", "so", "really" before a term multiply it by 1.5.
 *  - Emoji count too: 👏 🙌 ❤️ up, 🤡 🙄 🤮 down. Laughing emoji in a quote
 *    often mock the original, so 😂 🤣 count a little negative.
 *  - Score >= +1 is supportive, <= -1 is negative, anything else neutral.
 *  - Dunk score = (negative share - supportive share), from -100 to +100.
 *    Above 0 means more people quoted it to push back than to agree.
 *
 * Limits: the word list is English only (other languages count as neutral and
 * are marked); sarcasm and images are not read. Treat the score as a rough
 * reading, and check the listed reasons.
 *
 * Read-only: it never clicks any action button.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * supportiveAt   score at or above which a quote counts as supportive
 * negativeAt     score at or below which a quote counts as negative
 * negationWindow how many words back a negation word reaches
 * autoScroll     scroll the quotes page after Start
 * maxScrolls     hard cap on scrolls per run
 * scrollDelay    ms between scrolls (a random 0 to 40% is added)
 * stallLimit     stop after this many scrolls bring nothing new
 * maxQuotes      stop after this many quotes
 * showTop        how many quotes to list in each extreme
 */
(() => {
  'use strict';

  const ID = 'quoteDunkMeter';
  const TITLE = 'Quote Dunk Meter';

  const CONFIG = {
    supportiveAt: 1,      // score >= this is supportive
    negativeAt: -1,       // score <= this is negative
    negationWindow: 3,    // words back a "not" reaches
    autoScroll: true,     // scroll the quotes page after Start
    maxScrolls: 80,       // hard cap on scrolls per run
    scrollDelay: 1800,    // ms between scrolls, plus random jitter
    stallLimit: 4,        // stop after N scrolls with nothing new
    maxQuotes: 2000,      // stop after this many quotes
    showTop: 5,           // quotes listed in each extreme
  };

  window.XActions = window.XActions || {};
  const previous = window.XActions[ID];
  if (previous && typeof previous.destroy === 'function') {
    try { previous.destroy(); } catch (e) { /* the old instance is already gone */ }
  }

  const LS_REPORT = `xactions.${ID}.lastReport`;
  const state = { running: false, destroyed: false, added: 0, rateLimited: '', status: 'Ready. Press Start.' };
  const quotes = new Map(); // id -> post record
  const targetId = (location.pathname.match(/\/status\/(\d+)/) || [])[1] || '';

  // ==========================================
  // LEXICON (small and visible on purpose: edit it if you like)
  // ==========================================

  const WORDS = {
    // supportive
    love: 2, loved: 2, loving: 1.5, great: 2, amazing: 2, awesome: 2, excellent: 2, brilliant: 2.5,
    agree: 2, agreed: 2, facts: 2, correct: 1.5, true: 1, right: 0.5, congrats: 2, congratulations: 2,
    thank: 1.5, thanks: 1.5, beautiful: 2, smart: 1.5, wise: 1.5, important: 1, exactly: 2, yes: 1,
    incredible: 2, insightful: 2.5, helpful: 2, nice: 1, good: 1, best: 1.5, legend: 2, legendary: 2,
    goat: 2, perfect: 2, wholesome: 2, respect: 1.5, proud: 1.5, inspiring: 2, inspired: 1.5,
    underrated: 1.5, valid: 1, based: 1.5, fantastic: 2, superb: 2, impressive: 2, cool: 1,
    hilarious: 1, wow: 1, bravo: 2, agreeing: 1.5, supporting: 1, recommend: 1.5, needed: 1,
    // negative
    wrong: -2, stupid: -2.5, idiot: -3, idiotic: -3, dumb: -2.5, moron: -3, lie: -2, lies: -2, liar: -3,
    lying: -2, fake: -2, terrible: -2, awful: -2, worst: -2, horrible: -2, cringe: -2, clown: -2.5,
    clowns: -2.5, ratio: -2, ratioed: -2, bad: -1.5, garbage: -2.5, trash: -2.5, nonsense: -2,
    delusional: -2.5, embarrassing: -2, pathetic: -2.5, shameful: -2, disgusting: -2.5, hate: -2,
    ridiculous: -2, bullshit: -2.5, bs: -1.5, misinformation: -2, disinformation: -2, grifter: -3,
    grift: -2, scam: -2.5, scammer: -3, cope: -2, seethe: -2, yikes: -1.5, unhinged: -1.5,
    braindead: -3, clueless: -2, hypocrite: -2.5, hypocrisy: -2, propaganda: -2, ignorant: -2,
    laughable: -2, absurd: -1.5, gross: -2, evil: -2, mid: -1.5, fraud: -2.5, joke: -1.5, shill: -2,
    dishonest: -2.5, misleading: -2, false: -1.5, debunked: -2, sad: -1, lmao: -0.5, smh: -1.5,
    weird: -1, insane: -1, nobody: -0.5, worse: -1.5, failed: -1.5, fail: -1.5, loser: -2.5,
  };
  // Single capital letters used as slang: "W" (win) and "L" (loss). Matched case-sensitively.
  const CAPS_SLANG = { W: 1.5, L: -1.5 };

  const PHRASES = [
    ['couldn\'t agree more', 3], ['could not agree more', 3], ['well said', 2.5], ['spot on', 2.5],
    ['so true', 2], ['great point', 2.5], ['good point', 2], ['great thread', 2.5], ['must read', 2],
    ['love this', 2.5], ['this is great', 2.5], ['big w', 2], ['huge w', 2], ['w take', 2.5],
    ['based take', 2], ['thank you', 2], ['need to hear this', 1.5], ['needs to hear this', 1.5],
    ['nailed it', 2.5], ['100%', 1.5], ['this is the way', 1.5], ['no lies detected', 2],
    ['who asked', -2.5], ['nobody asked', -2.5], ['touch grass', -2.5], ['this you', -2], ['this u', -2],
    ['bad take', -2.5], ['worst take', -3], ['terrible take', -3], ['dumb take', -3], ['l take', -2.5],
    ['l + ratio', -3], ['community note', -2], ['community notes', -2], ['delete this', -2.5],
    ['log off', -2], ['imagine thinking', -2.5], ['imagine believing', -2.5], ['get a job', -2],
    ['what a joke', -2.5], ['say you don\'t', -2], ['tell me you', -1.5], ['this aged', -1.5],
    ['aged like milk', -3], ['main character', -1.5], ['ok boomer', -2], ['so wrong', -2.5],
  ];

  const NEGATORS = new Set(['not', 'no', 'never', 'isnt', 'isn\'t', 'dont', 'don\'t', 'doesnt', 'doesn\'t',
    'wasnt', 'wasn\'t', 'arent', 'aren\'t', 'cant', 'can\'t', 'wont', 'won\'t', 'aint', 'ain\'t', 'didnt',
    'didn\'t', 'shouldnt', 'shouldn\'t', 'wouldnt', 'wouldn\'t', 'couldnt', 'couldn\'t', 'hardly', 'nothing',
    'neither', 'nor', 'without', 'barely']);
  const BOOSTERS = new Set(['very', 'so', 'really', 'extremely', 'absolutely', 'totally', 'completely',
    'literally', 'super', 'truly', 'incredibly', 'most']);

  const EMOJI = [
    ['❤', 1.5], ['😍', 1.5], ['🥰', 1.5], ['👏', 1.5], ['🙌', 1.5], ['💯', 1.5], ['🔥', 1], ['🎉', 1.5],
    ['🙏', 1], ['💪', 1], ['🫡', 1], ['👍', 1], ['🤝', 1], ['😊', 1], ['💙', 1], ['💚', 1], ['💜', 1],
    ['🏆', 1], ['🐐', 1.5], ['✅', 0.5],
    ['🤡', -2.5], ['🙄', -2], ['🤮', -2.5], ['🤢', -2], ['😬', -1], ['🤦', -2], ['👎', -2], ['😡', -1.5],
    ['🤬', -2], ['💩', -2], ['🗑', -2], ['🚮', -2], ['❌', -1], ['🥱', -1.5], ['🧢', -2], ['💀', -1],
    ['😂', -0.5], ['🤣', -0.5], ['😹', -0.5],
  ];

  // ==========================================
  // SCORER (pure function, testable from the console with .score(text))
  // ==========================================

  function scoreText(rawText, lang) {
    const reasons = [];
    let score = 0;
    let text = String(rawText || '')
      .replace(/https?:\/\/\S+/g, ' ')
      .replace(/(^|\s)@\w+/g, ' ');

    for (const [emoji, weight] of EMOJI) {
      const count = text.split(emoji).length - 1;
      if (!count) continue;
      const used = Math.min(count, 2);
      score += weight * used;
      reasons.push(`${emoji}${used > 1 ? ' x' + used : ''} ${weight > 0 ? '+' : ''}${weight * used}`);
    }

    const scorable = !lang || lang === 'en' || lang === 'und' || lang === 'qme' || lang === 'zxx' || lang === 'art';
    if (!scorable) {
      reasons.push(`language "${lang}" is not in the English word list, words not scored`);
      return { score: Math.round(score * 100) / 100, reasons, scoredWords: false };
    }

    // Phrases first, then blank them out so their words are not counted twice.
    const flat = text.replace(/[’‘]/g, '\'').replace(/\s+/g, ' ');
    let lower = ' ' + flat.toLowerCase() + ' ';
    for (const [phrase, weight] of PHRASES) {
      const re = new RegExp('(^|[^a-z0-9])' + phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?=[^a-z0-9]|$)', 'g');
      let m;
      while ((m = re.exec(lower)) !== null) {
        const start = m.index + m[1].length;
        const before = lower.slice(0, start).trim().split(/\s+/).slice(-CONFIG.negationWindow);
        const negated = before.some((w) => NEGATORS.has(w.replace(/[^a-z']/g, '')));
        const w = negated ? -weight : weight;
        score += w;
        reasons.push(`"${phrase}"${negated ? ' (negated)' : ''} ${w > 0 ? '+' : ''}${w}`);
        lower = lower.slice(0, start) + ' '.repeat(phrase.length) + lower.slice(start + phrase.length);
        re.lastIndex = start + phrase.length;
      }
    }

    // Standalone capital W or L, unless a phrase above already used it ("L take").
    const slangRe = /(^|[^A-Za-z0-9'])([WL])(?=[^A-Za-z0-9']|$)/g;
    let sm;
    while ((sm = slangRe.exec(flat)) !== null) {
      const at = sm.index + sm[1].length;
      if (lower[at + 1] === ' ') continue;
      const w = CAPS_SLANG[sm[2]];
      score += w;
      reasons.push(`"${sm[2]}" (slang) ${w > 0 ? '+' : ''}${w}`);
    }
    const tokens = lower.trim().split(/\s+/);
    for (let i = 0; i < tokens.length; i++) {
      const word = tokens[i].replace(/^[^a-z0-9']+|[^a-z0-9']+$/g, '');
      const base = WORDS[word];
      if (!base || word.length < 2) continue;
      const before = tokens.slice(Math.max(0, i - CONFIG.negationWindow), i).map((t) => t.replace(/[^a-z']/g, ''));
      const negated = before.some((t) => NEGATORS.has(t));
      const boosted = i > 0 && BOOSTERS.has(tokens[i - 1].replace(/[^a-z]/g, ''));
      let w = base * (boosted ? 1.5 : 1) * (negated ? -1 : 1);
      w = Math.round(w * 100) / 100;
      score += w;
      reasons.push(`"${word}"${boosted ? ' (boosted)' : ''}${negated ? ' (negated)' : ''} ${w > 0 ? '+' : ''}${w}`);
    }
    return { score: Math.round(score * 100) / 100, reasons, scoredWords: true };
  }

  function labelFor(score) {
    if (score >= CONFIG.supportiveAt) return 'supportive';
    if (score <= CONFIG.negativeAt) return 'negative';
    return 'neutral';
  }

  // ==========================================
  // SMALL HELPERS
  // ==========================================

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const jitter = (ms) => ms + Math.floor(Math.random() * ms * 0.4);
  const today = () => new Date().toISOString().slice(0, 10);
  const log = (...args) => console.log(`🌡️ [XActions ${TITLE}]`, ...args);
  const fmt = (n) => Number(n || 0).toLocaleString('en-US');
  const clip = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

  function csvCell(v) {
    let s = v == null ? '' : String(v);
    // Formula guard for text; numbers we computed (like -2.5) stay numeric.
    if (typeof v !== 'number' && /^[=+\-@]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }

  function toCsv(rows, columns) {
    const lines = [columns.map(csvCell).join(',')];
    for (const r of rows) lines.push(columns.map((c) => csvCell(r[c])).join(','));
    return lines.join('\r\n');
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
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function safeUrl(u) {
    const s = String(u || '');
    return /^https:\/\/(x\.com|pbs\.twimg\.com)\//.test(s) ? s : 'https://x.com/';
  }

  // ==========================================
  // GRAPHQL TAP (reads what X already downloads, never alters it)
  // ==========================================

  const GQL_URL = /\/i\/api\/graphql\//;
  const origFetch = window.fetch;
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  let patchedFetch = null;

  function installTap() {
    if (patchedFetch) return;
    patchedFetch = async function xactionsFetch(...args) {
      const res = await origFetch.apply(this, args);
      try {
        const url = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) || '';
        if (GQL_URL.test(url)) {
          if (res.status === 429) markRateLimit('X answered HTTP 429 (rate limited)');
          res.clone().json().then((body) => onGraphql(body)).catch(() => { /* not JSON */ });
        }
      } catch (e) { /* never break X's own fetch */ }
      return res;
    };
    window.fetch = patchedFetch;
    XMLHttpRequest.prototype.open = function xactionsOpen(method, url, ...rest) {
      this.__xactionsUrl = String(url || '');
      return origOpen.call(this, method, url, ...rest);
    };
    XMLHttpRequest.prototype.send = function xactionsSend(...args) {
      if (this.__xactionsUrl && GQL_URL.test(this.__xactionsUrl)) {
        this.addEventListener('load', () => {
          if (this.status === 429) markRateLimit('X answered HTTP 429 (rate limited)');
          try { onGraphql(JSON.parse(this.responseText)); } catch (e) { /* not JSON */ }
        });
      }
      return origSend.apply(this, args);
    };
  }

  function removeTap() {
    if (!patchedFetch) return;
    if (window.fetch === patchedFetch) window.fetch = origFetch;
    XMLHttpRequest.prototype.open = origOpen;
    XMLHttpRequest.prototype.send = origSend;
    patchedFetch = null;
  }

  function markRateLimit(reason) {
    if (!state.rateLimited) state.rateLimited = reason;
  }

  function collectTweetNodes(node, out) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const item of node) collectTweetNodes(item, out); return; }
    if (typeof node.entryId === 'string' && node.entryId.includes('promoted')) return;
    const candidate = node.__typename === 'TweetWithVisibilityResults' ? node.tweet : node;
    if (candidate && candidate.rest_id && candidate.legacy && typeof candidate.legacy.full_text === 'string') {
      out.push(candidate);
      return;
    }
    for (const key of Object.keys(node)) collectTweetNodes(node[key], out);
  }

  function userFromResult(userResult) {
    const u = (userResult && (userResult.result || userResult)) || {};
    const legacy = u.legacy || {};
    const core = u.core || {};
    return {
      id: u.rest_id || '',
      handle: core.screen_name || legacy.screen_name || '',
      name: core.name || legacy.name || '',
      followers: typeof legacy.followers_count === 'number' ? legacy.followers_count : null,
    };
  }

  function normalizeTweet(raw) {
    const legacy = raw.legacy || {};
    const author = userFromResult(raw.core && raw.core.user_results);
    const note = raw.note_tweet && raw.note_tweet.note_tweet_results &&
      raw.note_tweet.note_tweet_results.result && raw.note_tweet.note_tweet_results.result.text;
    let text = note || legacy.full_text || '';
    // Drop the trailing t.co link X appends for the quoted post or media.
    if (!note && Array.isArray(legacy.display_text_range)) text = Array.from(text).slice(0, legacy.display_text_range[1]).join('');
    text = text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    return {
      id: raw.rest_id,
      url: `https://x.com/${author.handle || 'i'}/status/${raw.rest_id}`,
      author,
      text,
      lang: legacy.lang || '',
      createdAt: legacy.created_at ? new Date(legacy.created_at).toISOString() : null,
      quotedId: legacy.quoted_status_id_str || '',
      hasMedia: !!(legacy.extended_entities && legacy.extended_entities.media && legacy.extended_entities.media.length),
      likes: legacy.favorite_count || 0,
      approx: false,
    };
  }

  function onGraphql(body) {
    if (state.destroyed || !body) return;
    const nodes = [];
    try { collectTweetNodes(body, nodes); } catch (e) { return; }
    let added = 0;
    for (const node of nodes) {
      try {
        const rec = normalizeTweet(node);
        // On the quotes page every result quotes the target; when the target is known, check it.
        if (targetId ? rec.quotedId !== targetId : !rec.quotedId) continue;
        if (addQuote(rec)) added++;
      } catch (e) { /* one odd node never stops the batch */ }
    }
    if (added) render();
  }

  function addQuote(rec) {
    if (!rec || !rec.id || rec.id === targetId) return false;
    const existing = quotes.get(rec.id);
    if (existing && !existing.approx) return false;
    if (!existing && quotes.size >= CONFIG.maxQuotes) return false;
    quotes.set(rec.id, rec);
    if (!existing) state.added++;
    return true;
  }

  // ==========================================
  // DOM FALLBACK (quotes rendered before the script was pasted)
  // ==========================================

  function domSweep() {
    document.querySelectorAll('article[data-testid="tweet"]').forEach((art) => {
      try {
        const timeEl = art.querySelector('time');
        const anchor = timeEl && timeEl.closest('a[href*="/status/"]');
        const m = anchor && anchor.getAttribute('href').match(/\/([^/]+)\/status\/(\d+)/);
        if (!m || m[2] === targetId || quotes.has(m[2])) return;
        const textEl = art.querySelector('[data-testid="tweetText"]');
        addQuote({
          id: m[2],
          url: `https://x.com/${m[1]}/status/${m[2]}`,
          author: { id: '', handle: m[1], name: m[1], followers: null },
          text: textEl ? textEl.innerText : '',
          lang: textEl ? (textEl.getAttribute('lang') || '') : '',
          createdAt: timeEl.getAttribute('datetime'),
          quotedId: targetId,
          hasMedia: !!art.querySelector('[data-testid="tweetPhoto"]'),
          likes: 0,
          approx: true,
        });
      } catch (e) { /* skip an article that is still rendering */ }
    });
  }

  // ==========================================
  // SCROLL ENGINE
  // ==========================================

  function rateLimitSeen() {
    if (state.rateLimited) return state.rateLimited;
    const col = document.querySelector('[data-testid="primaryColumn"]') || document.body;
    const retry = Array.from(col.querySelectorAll('button, [role="button"]'))
      .find((b) => /^\s*retry\s*$/i.test(b.textContent || ''));
    if (retry) return 'X shows a "Retry" button: the timeline stopped loading';
    const toast = document.querySelector('[data-testid="toast"]');
    if (toast && /rate limit|try again later/i.test(toast.textContent || '')) return 'X shows: ' + clip(toast.textContent, 80);
    return '';
  }

  async function scrollCollect() {
    let stalls = 0;
    for (let i = 0; i < CONFIG.maxScrolls; i++) {
      if (!state.running) return 'stopped';
      const before = state.added;
      window.scrollBy(0, Math.round(window.innerHeight * 0.9));
      await sleep(jitter(CONFIG.scrollDelay));
      domSweep();
      const limited = rateLimitSeen();
      if (limited) return 'rate limit: ' + limited + '. Wait a few minutes before running again.';
      if (quotes.size >= CONFIG.maxQuotes) return `reached maxQuotes (${CONFIG.maxQuotes})`;
      stalls = state.added === before ? stalls + 1 : 0;
      if (stalls >= CONFIG.stallLimit) return 'no new quotes after ' + stalls + ' scrolls';
      setStatus(`Scrolling ${i + 1}/${CONFIG.maxScrolls}, ${quotes.size} quotes read`);
    }
    return `reached maxScrolls (${CONFIG.maxScrolls})`;
  }

  // ==========================================
  // REPORT
  // ==========================================

  function scored() {
    return Array.from(quotes.values()).map((q) => {
      const s = scoreText(q.text, q.lang);
      const reasons = s.reasons.slice();
      if (!q.text.trim()) reasons.push(q.hasMedia ? 'image or video only, nothing to read' : 'no text');
      return {
        id: q.id, url: q.url, handle: q.author.handle, createdAt: q.createdAt, likes: q.likes,
        lang: q.lang, text: q.text, score: s.score, label: labelFor(s.score), reasons, approx: q.approx,
      };
    });
  }

  function verdict(dunk) {
    if (dunk >= 25) return 'Getting dunked on';
    if (dunk >= 5) return 'Leaning negative';
    if (dunk > -5) return 'Mixed';
    if (dunk > -25) return 'Leaning supportive';
    return 'Supportive';
  }

  function report() {
    const rows = scored();
    const n = rows.length;
    const count = { supportive: 0, neutral: 0, negative: 0 };
    const weight = { supportive: 0, neutral: 0, negative: 0 };
    for (const r of rows) {
      count[r.label]++;
      weight[r.label] += Math.log10(2 + r.likes); // well-liked quotes weigh a bit more
    }
    const pct = (x) => (n ? Math.round((x / n) * 1000) / 10 : 0);
    const wTotal = weight.supportive + weight.neutral + weight.negative;
    const dunk = n ? Math.round(((count.negative - count.supportive) / n) * 100) : 0;
    const dunkWeighted = wTotal ? Math.round(((weight.negative - weight.supportive) / wTotal) * 100) : 0;
    const byScore = rows.slice().sort((a, b) => a.score - b.score || b.likes - a.likes);
    return {
      script: ID,
      page: location.href,
      targetPostId: targetId,
      generatedAt: new Date().toISOString(),
      config: { ...CONFIG },
      quotesRead: n,
      counts: count,
      shares: { supportive: pct(count.supportive), neutral: pct(count.neutral), negative: pct(count.negative) },
      dunkScore: dunk,
      dunkScoreLikeWeighted: dunkWeighted,
      verdict: verdict(dunk),
      mostNegative: byScore.filter((r) => r.label === 'negative').slice(0, CONFIG.showTop),
      mostSupportive: byScore.filter((r) => r.label === 'supportive').reverse().slice(0, CONFIG.showTop),
      quotes: rows,
    };
  }

  function saveReport(r) {
    try {
      localStorage.setItem(LS_REPORT, JSON.stringify({ ...r, quotes: r.quotes.slice(0, 300) }));
    } catch (e) { /* storage full or blocked: the export still works */ }
  }

  function exportAs(kind) {
    const r = report();
    saveReport(r);
    if (kind === 'csv') {
      const rows = r.quotes.map((q) => ({ ...q, reasons: q.reasons.join('; ') }));
      download(toCsv(rows, ['label', 'score', 'reasons', 'handle', 'likes', 'lang', 'createdAt', 'url', 'approx', 'text']), 'csv', 'text/csv;charset=utf-8');
    } else {
      download(JSON.stringify(r, null, 2), 'json', 'application/json');
    }
    log(`Exported ${r.quotesRead} scored quotes as ${kind === 'csv' ? 'CSV' : 'JSON'}.`);
  }

  // ==========================================
  // PANEL (Shadow DOM, all data rendered as text)
  // ==========================================

  const CSS = `
    :host{all:initial}
    .panel{font:13px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:#e7e9ea;background:#15202b;border:1px solid #38444d;border-radius:12px;width:420px;max-height:80vh;display:flex;flex-direction:column;box-shadow:0 8px 28px rgba(0,0,0,.45)}
    .hd{display:flex;align-items:center;gap:8px;padding:10px 12px;cursor:move;border-bottom:1px solid #38444d;user-select:none}
    .hd .t{font-weight:700;flex:1}
    .hd button{background:none;border:0;color:#8b98a5;cursor:pointer;font-size:15px}
    .bd{padding:10px 12px;overflow:auto}
    .collapsed .bd{display:none}
    .row{display:flex;flex-wrap:wrap;gap:6px;margin:6px 0;align-items:center}
    button.b{background:#1d9bf0;color:#fff;border:0;border-radius:999px;padding:6px 12px;font-weight:600;cursor:pointer}
    button.b.sec{background:#273340}
    button.b:disabled{opacity:.5;cursor:default}
    .st{color:#8b98a5;font-size:12px;margin:4px 0}
    .note{background:#1e2a36;border-radius:8px;padding:6px 8px;color:#c4cfd6;font-size:12px;margin:6px 0}
    .kpi{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin:6px 0}
    .kpi div{background:#1e2a36;border-radius:8px;padding:6px;text-align:center;color:#8b98a5;font-size:11px}
    .kpi b{display:block;font-size:16px;color:#e7e9ea}
    .bar{display:flex;height:10px;border-radius:5px;overflow:hidden;margin:6px 0;background:#273340}
    .bar span{display:block;height:100%}
    .verdict{font-size:15px;font-weight:700;margin:6px 0}
    h4{margin:10px 0 2px;font-size:13px}
    .item{border-top:1px solid #2f3b47;padding:8px 0}
    .item a{color:#1d9bf0;text-decoration:none}
    .pos{color:#00ba7c;font-weight:700}
    .neg{color:#f4212e;font-weight:700}
    .why{color:#ffd400;font-size:12px}
    .txt{color:#c4cfd6;font-size:12px;white-space:pre-wrap;word-break:break-word}
  `;

  const ui = {};

  function h(tag, props, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v);
    }
    for (const kid of kids.flat()) {
      if (kid == null || kid === false) continue;
      n.appendChild(typeof kid === 'object' ? kid : document.createTextNode(String(kid)));
    }
    return n;
  }

  function buildPanel() {
    const host = h('div', { id: `xactions-${ID}-host` });
    host.style.cssText = 'position:fixed;top:72px;right:16px;z-index:2147483646';
    const root = host.attachShadow({ mode: 'open' });
    root.appendChild(h('style', { text: CSS }));

    ui.start = h('button', { class: 'b', text: 'Start', onclick: () => start() });
    ui.stopBtn = h('button', { class: 'b sec', text: 'Stop', onclick: () => stop() });
    ui.status = h('div', { class: 'st' });
    ui.verdict = h('div', { class: 'verdict' });
    ui.bar = h('div', { class: 'bar' });
    ui.kpi = h('div', { class: 'kpi' });
    ui.list = h('div', {});
    const collapse = h('button', { text: '−', title: 'Collapse' });
    const close = h('button', { text: '✕', title: 'Close and stop' });
    const header = h('div', { class: 'hd' }, h('span', { class: 't', text: '🌡️ ' + TITLE }), collapse, close);
    const panel = h('div', { class: 'panel' }, header, h('div', { class: 'bd' },
      h('div', { class: 'row' }, ui.start, ui.stopBtn,
        h('button', { class: 'b sec', text: 'JSON', onclick: () => exportAs('json') }),
        h('button', { class: 'b sec', text: 'CSV', onclick: () => exportAs('csv') })),
      ui.status,
      targetId ? null : h('div', { class: 'note', text: 'This is not a /quotes page. Open a post, click its quote count, and paste again for a clean reading.' }),
      ui.verdict, ui.bar, ui.kpi,
      h('div', { class: 'note', text: 'Word list + emoji + negation, English only. Each quote shows the terms that decided its label. Sarcasm and images are not read.' }),
      ui.list));
    root.appendChild(panel);

    collapse.addEventListener('click', () => panel.classList.toggle('collapsed'));
    close.addEventListener('click', () => destroy());
    let drag = null;
    header.addEventListener('pointerdown', (e) => {
      if (e.target.tagName === 'BUTTON') return;
      const r = host.getBoundingClientRect();
      drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
      header.setPointerCapture(e.pointerId);
    });
    header.addEventListener('pointermove', (e) => {
      if (!drag) return;
      host.style.left = Math.max(0, e.clientX - drag.dx) + 'px';
      host.style.top = Math.max(0, e.clientY - drag.dy) + 'px';
      host.style.right = 'auto';
    });
    header.addEventListener('pointerup', () => { drag = null; });
    document.body.appendChild(host);
    ui.host = host;
  }

  function setStatus(text) {
    state.status = text;
    if (ui.status) ui.status.textContent = text;
  }

  function quoteItem(r) {
    return h('div', { class: 'item' },
      h('div', {}, h('span', { class: r.score > 0 ? 'pos' : 'neg', text: (r.score > 0 ? '+' : '') + r.score + ' ' }),
        h('a', { href: safeUrl(r.url), target: '_blank', rel: 'noopener', text: '@' + r.handle }),
        ' · ' + fmt(r.likes) + ' likes'),
      h('div', { class: 'why', text: r.reasons.join(', ') || 'no cues found' }),
      h('div', { class: 'txt', text: clip(r.text, 240) }));
  }

  let renderQueued = false;
  function render() {
    if (renderQueued || !ui.list) return;
    renderQueued = true;
    requestAnimationFrame(() => {
      renderQueued = false;
      const r = report();
      ui.start.disabled = state.running;
      ui.stopBtn.disabled = !state.running;
      ui.status.textContent = state.status;
      ui.verdict.textContent = r.quotesRead
        ? `${r.verdict}: dunk score ${r.dunkScore > 0 ? '+' : ''}${r.dunkScore} (like-weighted ${r.dunkScoreLikeWeighted > 0 ? '+' : ''}${r.dunkScoreLikeWeighted})`
        : 'No quotes read yet.';
      const seg = (share, color) => { const s = h('span', {}); s.style.cssText = `width:${share}%;background:${color}`; return s; };
      ui.bar.replaceChildren(seg(r.shares.supportive, '#00ba7c'), seg(r.shares.neutral, '#8b98a5'), seg(r.shares.negative, '#f4212e'));
      ui.kpi.replaceChildren(
        h('div', {}, h('b', { text: r.shares.supportive + '%' }), `supportive (${r.counts.supportive})`),
        h('div', {}, h('b', { text: r.shares.neutral + '%' }), `neutral (${r.counts.neutral})`),
        h('div', {}, h('b', { text: r.shares.negative + '%' }), `negative (${r.counts.negative})`));
      ui.list.replaceChildren(
        h('h4', { text: 'Most negative' }),
        ...(r.mostNegative.length ? r.mostNegative.map(quoteItem) : [h('div', { class: 'st', text: 'None yet.' })]),
        h('h4', { text: 'Most supportive' }),
        ...(r.mostSupportive.length ? r.mostSupportive.map(quoteItem) : [h('div', { class: 'st', text: 'None yet.' })]));
    });
  }

  // ==========================================
  // CONTROL
  // ==========================================

  async function start() {
    if (state.running || state.destroyed) return;
    state.running = true;
    state.rateLimited = '';
    installTap();
    domSweep();
    setStatus('Reading quotes...');
    render();
    let why = 'done';
    if (CONFIG.autoScroll) why = await scrollCollect();
    state.running = false;
    const r = report();
    saveReport(r);
    setStatus(`Finished (${why}). ${r.quotesRead} quotes scored.`);
    log(`${r.verdict}: dunk score ${r.dunkScore} over ${r.quotesRead} quotes.`, r.shares);
    render();
  }

  function stop() {
    state.running = false;
    setStatus('Stopped. The tap keeps reading quotes while you scroll by hand.');
    render();
  }

  function destroy() {
    state.running = false;
    state.destroyed = true;
    removeTap();
    if (ui.host) ui.host.remove();
    if (window.XActions[ID] === api) delete window.XActions[ID];
  }

  const api = {
    config: CONFIG,
    lexicon: { words: WORDS, phrases: PHRASES, emoji: EMOJI, negators: Array.from(NEGATORS), boosters: Array.from(BOOSTERS) },
    start,
    stop,
    destroy,
    report,
    score: (text, lang) => { const s = scoreText(text, lang); return { ...s, label: labelFor(s.score) }; },
    data: () => Array.from(quotes.values()),
    export: (kind) => exportAs(kind === 'csv' ? 'csv' : 'json'),
    lastReport: () => { try { return JSON.parse(localStorage.getItem(LS_REPORT) || 'null'); } catch (e) { return null; } },
  };
  window.XActions[ID] = api;

  buildPanel();
  installTap();
  domSweep();
  render();
  log(targetId ? `Ready for quotes of post ${targetId}. Press Start.` : 'Not on a /quotes page: open a post\'s quotes first for a clean reading.');
})();
