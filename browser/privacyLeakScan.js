// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🕵️ Privacy Leak Scan
 * ============================================================
 *
 * @name        privacyLeakScan.js
 * @description Scan your own posts and replies for personal details you may not want public
 *              (phone numbers, emails, addresses, birth dates, ID numbers, coordinates) and list each hit with a link.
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
 * 3. Paste this entire script and press Enter
 * 4. Click "Start". The script opens your "Posts and replies" tab (or a date-sliced
 *    `from:you` search, see `source`) inside the app and scrolls it.
 * 5. Review the hits. Each one shows the match masked (like "ja••@•••••••.••m")
 *    and an "Open post" link so you can delete it yourself.
 * 6. Click "Export CSV" or "Export JSON" for a local file.
 *
 * Console API: window.XActions.privacyLeakScan.start() / .stop() / .data() / .export('csv')
 *
 * Read-only. Nothing is deleted and nothing is sent anywhere: the scan runs in this
 * tab on the JSON X already downloads. Matching is pattern based, so expect some
 * false alarms (order numbers that look like phones) and some misses (an address
 * written without a number). Posts with photos or videos are listed as "media" for a
 * manual look: X strips EXIF location from uploads, but the picture itself can show
 * a house number, a street sign, a plate or a document.
 *
 * The profile tabs only reach back about 3,200 posts. For older posts use
 * source: 'search', which walks `from:you since:... until:...` in date slices.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * username            Your handle without @. Empty = read it from the sidebar.
 * source              'replies' (Posts and replies tab), 'profile' (Posts tab) or
 *                     'search' (date-sliced from:you search, reaches older posts).
 * searchSince         Oldest date for source 'search' (YYYY-MM-DD).
 * sliceDays           Days per search slice.
 * stopAfterEmptySlices Stop the search after this many slices in a row with no posts.
 * checks              Turn single detectors on or off.
 * flagMedia           List posts with photos or videos for a manual check.
 * maskInExport        Mask matches in the CSV/JSON too (the panel always masks).
 * maxPosts            Stop after this many of your posts were scanned.
 * scrollDelayMin      Shortest wait between scrolls, in ms.
 * scrollDelayMax      Longest wait between scrolls, in ms.
 * maxEmptyScrolls     Treat a page as finished after this many empty scrolls.
 * responseTimeout     How long to wait for X to answer, in ms.
 */
(() => {
  'use strict';

  const CONFIG = {
    username: '',               // your handle without @, empty = read it from the sidebar
    source: 'replies',          // 'replies', 'profile' or 'search'
    searchSince: '2006-03-21',  // oldest day for source 'search'
    sliceDays: 90,              // days per search slice
    stopAfterEmptySlices: 6,    // stop the search after this many empty slices in a row
    checks: {
      phone: true,
      email: true,
      address: true,
      postcode: true,
      plate: true,
      birthDate: true,
      addressPhrase: true,
      governmentId: true,
      cardNumber: true,
      coordinates: true,
      locationTag: true,
    },                          // detectors, set any to false to skip it
    flagMedia: true,            // list posts with photos or videos for a manual look
    maskInExport: true,         // mask matches in the export files too
    maxPosts: 5000,             // stop after this many of your posts were scanned
    scrollDelayMin: 1500,       // ms, shortest wait between scrolls
    scrollDelayMax: 3200,       // ms, longest wait between scrolls
    maxEmptyScrolls: 4,         // a page is finished after this many empty scrolls
    responseTimeout: 8000,      // ms to wait for X to answer
  };

  const ID = 'privacyLeakScan';
  const TAG = '🕵️ [privacyLeakScan]';

  if (window.XActions && window.XActions[ID] && window.XActions[ID].running) {
    console.warn(TAG, 'Already running. Call window.XActions.privacyLeakScan.stop() first.');
    return;
  }

  // ---------------------------------------------------------------- helpers
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const jitter = (a, b) => Math.floor(a + Math.random() * Math.max(0, b - a));
  const HANDLE_RE = /^[A-Za-z0-9_]{1,15}$/;
  const toIso = (v) => { const t = v ? Date.parse(v) : NaN; return Number.isFinite(t) ? new Date(t).toISOString() : ''; };
  const today = () => new Date().toISOString().slice(0, 10);
  const ymd = (d) => d.toISOString().slice(0, 10);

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

  /** Keep the first two and last character of letters and digits, hide the rest. */
  function mask(s) {
    const str = String(s);
    const chars = [...str];
    const idx = [];
    chars.forEach((c, i) => { if (/[\p{L}\p{N}]/u.test(c)) idx.push(i); });
    const keepHead = idx.length > 6 ? 2 : 1;
    const keepTail = idx.length > 4 ? 1 : 0;
    idx.forEach((pos, n) => { if (n >= keepHead && n < idx.length - keepTail) chars[pos] = '•'; });
    return chars.join('');
  }

  // ---------------------------------------------------------------- detectors
  const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
  const DATE = `(?:\\d{1,2}[/.-]\\d{1,2}[/.-](?:19|20)?\\d{2}|(?:19|20)\\d{2}-\\d{2}-\\d{2}|${MONTH}\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+(?:19|20)\\d{2}|\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH}\\.?,?\\s+(?:19|20)\\d{2})`;
  const STREET_WORDS = /\b(?:street|st\.|avenue|ave\.?|road|rd\.?|lane|ln\.?|drive|dr\.|blvd|boulevard|court|ct\.|apt\.?|apartment|suite|unit|flat|floor|close|crescent|terrace|highway|straße|strasse|rue|calle|via|zip|postcode|post code|postal code)\b/i;
  const digitsOf = (s) => s.replace(/\D/g, '');

  function luhn(num) {
    let sum = 0;
    let dbl = false;
    for (let i = num.length - 1; i >= 0; i--) {
      let d = num.charCodeAt(i) - 48;
      if (dbl) { d *= 2; if (d > 9) d -= 9; }
      sum += d;
      dbl = !dbl;
    }
    return sum % 10 === 0;
  }

  const DETECTORS = [
    { check: 'email', label: 'Email address', re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g },
    { check: 'phone', label: 'Phone number', re: /(?:\+|\b00)[1-9]\d{0,2}[\s.-]?(?:\(\d{1,4}\)[\s.-]?)?\d{1,4}(?:[\s.-]?\d{2,4}){1,4}\b/g, ok: (m) => { const n = digitsOf(m).length; return n >= 9 && n <= 15; } },
    { check: 'phone', label: 'Phone number', re: /(?:\(\d{3}\)\s?|\b\d{3}[\s.-])\d{3}[\s.-]\d{4}\b/g },
    { check: 'phone', label: 'Phone number', re: /\b0\d{2,4}[\s.-]?\d{3,4}[\s.-]?\d{3,4}\b/g, ok: (m) => { const n = digitsOf(m).length; return n >= 10 && n <= 11 && !/^(?:19|20)\d{2}[-./]\d{2}[-./]\d{2}$/.test(m); } },
    { check: 'phone', label: 'Phone number', re: /\b0[1-9](?:[\s.]\d{2}){4}\b/g },
    { check: 'address', label: 'Street address', re: /\b\d{1,5}[A-Za-z]?,?\s+(?:[A-Z][a-z]+\.?\s+){1,4}(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Lane|Ln|Drive|Dr|Court|Ct|Way|Place|Pl|Terrace|Close|Crescent|Highway|Hwy|Parkway|Pkwy|Square|Sq|Circle|Cir)\b\.?/g },
    { check: 'address', label: 'Street address', re: /\b[A-ZÄÖÜ][a-zäöüß]+(?:straße|strasse|str\.|weg|gasse|platz|allee|laan|gracht|straat)\s+\d{1,4}[a-z]?\b/g },
    { check: 'address', label: 'Street address', re: /\b\d{1,4}(?:\s?(?:bis|ter))?,?\s+(?:rue|avenue|boulevard|chemin|allée|impasse|place)\s+(?:de\s+la\s+|du\s+|des\s+|de\s+|d')?[A-ZÉ][\w'-]+/gi },
    { check: 'address', label: 'Street address', re: /\b(?:calle|avenida|av\.|carrer|via|viale|rua)\s+[A-ZÁÉÍÓÚ][\wáéíóúñ]+(?:\s+[A-Za-záéíóúñ]+){0,3},?\s+(?:n[º°o]\.?\s*)?\d{1,4}\b/gi },
    { check: 'addressPhrase', label: 'Address phrase', re: /\b(?:my (?:home |new |current )?address is|i live (?:at|on) \d|my (?:house|flat|apartment) is (?:at|on)|come (?:over )?to my (?:house|place|flat|apartment) (?:at|on))\b[^\n]{0,60}/gi },
    { check: 'birthDate', label: 'Date of birth', re: new RegExp(`\\b(?:d\\.?o\\.?b\\.?|date of birth|born on|born|birthday is|my birthday|bday is)\\b[:\\s]*(?:is\\s+|on\\s+|was\\s+)?${DATE}`, 'gi') },
    { check: 'birthDate', label: 'Birth year', re: /\b(?:i was born in|born in the year)\s+(?:19|20)\d{2}\b/gi },
    { check: 'governmentId', label: 'US SSN-like number', re: /\b(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b/g },
    { check: 'governmentId', label: 'UK NI-like number', re: /\b[A-CEGHJ-PR-TW-Z][A-CEGHJ-NPR-TW-Z]\s?\d{2}\s?\d{2}\s?\d{2}\s?[A-D]\b/g },
    { check: 'governmentId', label: 'ID number', re: /\b(?:passport|ssn|social security|national insurance|ni number|driver'?s? licen[cs]e|id number|id no|aadhaar|nif|nie|dni|cpf|tax id|personnummer|bsn)\b[^\n\d]{0,15}([A-Z0-9][A-Z0-9 .-]{4,18}\d)/gi, ok: (m) => digitsOf(m).length >= 5 },
    { check: 'cardNumber', label: 'Card-like number', re: /\b\d(?:[ -]?\d){12,18}\b/g, ok: (m) => { const d = digitsOf(m); return d.length >= 13 && d.length <= 19 && !/^(\d)\1+$/.test(d) && luhn(d); } },
    { check: 'plate', label: 'Licence plate', re: /\b(?:number plate|licen[cs]e plate|plate(?: number)?|reg(?:istration)?(?: number| no\.?)?)\s*(?:is|:|#)?\s*([A-Z0-9]{1,4}[\s-]?[A-Z0-9]{1,4}(?:[\s-]?[A-Z0-9]{1,3})?)\b/gi, ok: (m, g) => /\d/.test(g || '') && /[A-Za-z]/.test(g || '') },
    { check: 'plate', label: 'Licence plate (UK format)', re: /\b[A-Z]{2}\d{2}\s?[A-Z]{3}\b/g },
    { check: 'coordinates', label: 'GPS coordinates', re: /(-?\d{1,2}\.\d{4,})\s*,\s*(-?\d{1,3}\.\d{4,})/g, ok: (m, a, b) => Math.abs(+a) <= 90 && Math.abs(+b) <= 180 },
    { check: 'coordinates', label: 'GPS coordinates', re: /\d{1,3}°\s?\d{1,2}['′]\s?\d{1,2}(?:\.\d+)?["″]?\s?[NS][,\s]+\d{1,3}°\s?\d{1,2}['′]\s?\d{1,2}(?:\.\d+)?["″]?\s?[EW]/g },
  ];
  const POSTCODES = [
    { label: 'ZIP code', re: /\b\d{5}(?:-\d{4})?\b/g },
    { label: 'UK postcode', re: /\b[A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2}\b/g },
    { label: 'Canadian postcode', re: /\b[A-Z]\d[A-Z]\s?\d[A-Z]\d\b/g },
    { label: 'Postcode', re: /\b\d{4}\s?[A-Z]{2}\b/g },
  ];

  /** Every hit in one text: [{type, match}] */
  function scanText(text, urls) {
    const hits = [];
    const seen = new Set();
    const add = (type, match) => {
      const k = type + '|' + match.toLowerCase();
      if (!seen.has(k)) { seen.add(k); hits.push({ type, match: match.trim() }); }
    };
    const body = String(text || '').replace(/https?:\/\/\S+/g, ' ');
    for (const d of DETECTORS) {
      if (!CONFIG.checks[d.check]) continue;
      d.re.lastIndex = 0;
      for (const m of body.matchAll(d.re)) {
        if (d.ok && !d.ok(m[0], m[1], m[2])) continue;
        add(d.label, m[0]);
      }
    }
    if (CONFIG.checks.postcode) {
      for (const p of POSTCODES) {
        for (const m of body.matchAll(p.re)) {
          const around = body.slice(Math.max(0, m.index - 60), m.index + m[0].length + 60);
          if (STREET_WORDS.test(around)) add(p.label + ' near street words', m[0]);
        }
      }
    }
    for (const u of urls || []) {
      if (CONFIG.checks.coordinates) {
        const g = u.match(/(?:[@=/]|q=|ll=)(-?\d{1,2}\.\d{3,}),\s?(-?\d{1,3}\.\d{3,})/);
        if (g && Math.abs(+g[1]) <= 90 && Math.abs(+g[2]) <= 180) add('Map link with coordinates', g[1] + ',' + g[2]);
      }
      if (CONFIG.checks.email && /^mailto:/i.test(u)) add('Email address', u.replace(/^mailto:/i, '').split('?')[0]);
      if (CONFIG.checks.phone && /^tel:/i.test(u)) add('Phone number', u.replace(/^tel:/i, ''));
    }
    return hits;
  }

  // ---------------------------------------------------------------- state
  const state = {
    running: false,
    stop: false,
    saw429: false,
    lastOpAt: {},
    me: '',
    scanned: new Map(),  // id -> source ('response' | 'dom')
    hits: [],            // rows
    hitKeys: new Set(),
    newCount: 0,
    sliceCount: 0,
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
    const place = raw.place || L.place;
    return {
      id: String(raw.rest_id),
      handle,
      text: note || L.full_text || '',
      createdAt: toIso(L.created_at),
      isRetweet: !!L.retweeted_status_result,
      isReply: !!L.in_reply_to_status_id_str,
      mediaTypes: media.map((m) => m.type),
      urls: ((L.entities && L.entities.urls) || []).map((x) => x.expanded_url || x.url || '').filter(Boolean),
      place: place && (place.full_name || place.name) ? String(place.full_name || place.name) : '',
      hasCoordinates: !!(L.coordinates || L.geo),
      source: 'response',
    };
  }

  function handlePayload(op, payload) {
    state.lastOpAt[op] = Date.now();
    const nodes = [];
    try { collectTweetNodes(payload, nodes); } catch (e) { return; }
    for (const raw of nodes) {
      try { consider(parseTweet(raw)); } catch (e) { /* skip malformed node */ }
    }
  }

  function addHit(t, type, match) {
    const key = t.id + '|' + type + '|' + match.toLowerCase();
    if (state.hitKeys.has(key)) return;
    state.hitKeys.add(key);
    const row = {
      id: t.id,
      url: `https://x.com/${state.me}/status/${t.id}`,
      date: t.createdAt,
      kind: t.isReply ? 'reply' : 'post',
      type,
      masked: mask(match),
      match,
      source: t.source,
    };
    state.hits.push(row);
    ui.addRow(row);
  }

  function consider(t) {
    if (!state.running || !t.id) return;
    if (!state.me || t.handle.toLowerCase() !== state.me.toLowerCase() || t.isRetweet) return;
    const prev = state.scanned.get(t.id);
    if (prev === 'response') return;
    state.scanned.set(t.id, t.source);
    if (!prev) state.newCount++;
    for (const h of scanText(t.text, t.urls)) addHit(t, h.type, h.match);
    if (CONFIG.checks.locationTag && t.place) addHit(t, 'Location tag', t.place);
    if (CONFIG.checks.locationTag && t.hasCoordinates) addHit(t, 'Exact geotag', 'geotag');
    if (CONFIG.flagMedia && t.mediaTypes.length) addHit(t, 'Media (check by eye)', t.mediaTypes.join(' '));
    ui.counts();
  }

  function domSweep() {
    for (const art of document.querySelectorAll('article[data-testid="tweet"]')) {
      const timeEl = art.querySelector('a[href*="/status/"] time');
      const link = timeEl && timeEl.closest('a');
      const m = link && (link.getAttribute('href') || '').match(/^\/([A-Za-z0-9_]{1,15})\/status\/(\d+)/);
      if (!m || state.scanned.has(m[2])) continue;
      if (art.querySelector('[data-testid="socialContext"] a')) continue;
      const textEl = art.querySelector('[data-testid="tweetText"]');
      const media = [];
      if (art.querySelector('[data-testid="tweetPhoto"]')) media.push('photo');
      if (art.querySelector('[data-testid="videoPlayer"], video')) media.push('video');
      consider({
        id: m[2],
        handle: m[1],
        text: textEl ? textEl.innerText : '',
        createdAt: toIso(timeEl.getAttribute('datetime')),
        isRetweet: false,
        isReply: false,
        mediaTypes: media,
        urls: [],
        place: '',
        hasCoordinates: false,
        source: 'dom',
      });
    }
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

  /** Open a page in-app and scroll it to the end. Returns the number of new posts, or -1 on rate limit. */
  async function scanPage(path, ops) {
    const startNew = state.newCount;
    const t0 = Date.now();
    if (location.pathname + location.search !== path) goTo(path);
    await waitForOp(ops, t0, CONFIG.responseTimeout);
    await sleep(1200);
    domSweep();
    let empty = 0;
    while (!state.stop && empty < CONFIG.maxEmptyScrolls && state.scanned.size < CONFIG.maxPosts) {
      if (rateLimited()) return -1;
      const before = state.newCount;
      const since = Date.now();
      window.scrollTo(0, document.body.scrollHeight);
      await waitForOp(ops, since, CONFIG.responseTimeout);
      await sleep(jitter(CONFIG.scrollDelayMin, CONFIG.scrollDelayMax));
      domSweep();
      empty = state.newCount === before ? empty + 1 : 0;
      ui.status(`Scanning ${path.length > 60 ? path.slice(0, 60) + '...' : path} · ${state.scanned.size} posts`);
    }
    return rateLimited() ? -1 : state.newCount - startNew;
  }

  // ---------------------------------------------------------------- run
  async function start() {
    if (state.running) return;
    state.me = myHandle();
    if (!HANDLE_RE.test(state.me)) {
      ui.status('Could not find your handle. Set CONFIG.username and paste again.');
      return;
    }
    state.running = true;
    state.stop = false;
    state.saw429 = false;
    api.running = true;
    installTap();
    console.log(TAG, `Scanning @${state.me} (source: ${CONFIG.source})`);
    let limited = false;

    if (CONFIG.source === 'search') {
      const floor = Date.parse(CONFIG.searchSince) || Date.parse('2006-03-21');
      let until = new Date(Date.now() + 86400000);
      let emptySlices = 0;
      while (!state.stop && until.getTime() > floor && emptySlices < CONFIG.stopAfterEmptySlices && state.scanned.size < CONFIG.maxPosts) {
        const since = new Date(Math.max(floor, until.getTime() - CONFIG.sliceDays * 86400000));
        const q = `from:${state.me} since:${ymd(since)} until:${ymd(until)}`;
        state.sliceCount++;
        const n = await scanPage(`/search?q=${encodeURIComponent(q)}&src=typed_query&f=live`, ['SearchTimeline']);
        if (n < 0) { limited = true; break; }
        emptySlices = n === 0 ? emptySlices + 1 : 0;
        until = since;
        await sleep(jitter(2000, 4000));
      }
    } else {
      const path = CONFIG.source === 'profile' ? `/${state.me}` : `/${state.me}/with_replies`;
      const ops = CONFIG.source === 'profile' ? ['UserTweets'] : ['UserTweetsAndReplies'];
      limited = (await scanPage(path, ops)) < 0;
    }
    if (limited) console.warn(TAG, 'Rate limit seen, stopped with partial results.');
    finish(limited);
  }

  function finish(limited) {
    state.running = false;
    api.running = false;
    removeTap();
    const msg = `${limited ? 'Rate limited, partial result. ' : 'Done. '}${state.scanned.size} posts scanned, ${state.hits.length} hits.`;
    ui.status(msg);
    console.log(TAG, msg);
    if (state.hits.length) console.table(state.hits.map((r) => ({ date: r.date.slice(0, 10), type: r.type, match: r.masked, url: r.url })));
  }

  function stop() { state.stop = true; ui.status('Stopping...'); }

  function exportRows() {
    return state.hits.map((r) => {
      const out = { date: r.date, url: r.url, kind: r.kind, type: r.type, match: CONFIG.maskInExport ? r.masked : r.match, source: r.source, id: r.id };
      return out;
    });
  }
  function data() {
    return { me: state.me, scanned: state.scanned.size, masked: CONFIG.maskInExport, hits: exportRows(), generatedAt: new Date().toISOString() };
  }
  function exportData(fmt = 'json') {
    if (fmt === 'csv') download(toCsv(['date', 'url', 'kind', 'type', 'match', 'source', 'id'], exportRows()), 'csv', 'text/csv');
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
      .row{padding:8px 12px;border-bottom:1px solid #16181c}
      .row a{color:#1d9bf0;text-decoration:none}
      .mt{color:#71767b;font-size:12px}
      .ty{color:#f4212e;font-weight:600}
      .tx{font-family:ui-monospace,monospace;word-break:break-all}`;
    const box = document.createElement('div');
    box.className = 'box';
    const hd = document.createElement('div');
    hd.className = 'hd';
    const title = document.createElement('b');
    title.textContent = '🕵️ Privacy Leak Scan';
    const close = document.createElement('button');
    close.className = 'x';
    close.textContent = '✕';
    hd.append(title, close);
    const st = document.createElement('div');
    st.className = 'st';
    st.textContent = 'Ready. Click Start. Nothing leaves this tab.';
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

    return {
      status(s) { st.textContent = s; },
      counts() { ct.textContent = `Scanned: ${state.scanned.size} · Hits: ${state.hits.length}`; },
      addRow(r) {
        if (ls.childElementCount >= 400) return;
        const d = document.createElement('div');
        d.className = 'row';
        const meta = document.createElement('div');
        meta.className = 'mt';
        meta.textContent = `${r.date ? r.date.slice(0, 10) : 'no date'} · ${r.kind}`;
        const ty = document.createElement('div');
        ty.className = 'ty';
        ty.textContent = r.type;
        const tx = document.createElement('div');
        tx.className = 'tx';
        tx.textContent = r.masked;
        const a = document.createElement('a');
        a.href = r.url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = 'Open post (delete it there)';
        d.append(meta, ty, tx, a);
        ls.prepend(d);
      },
    };
  })();

  const api = { running: false, start, stop, data, export: exportData, _scanText: scanText, _mask: mask };
  window.XActions = window.XActions || {};
  window.XActions[ID] = api;
  console.log(TAG, 'Loaded. Click Start in the panel, or run window.XActions.privacyLeakScan.start().');
})();
