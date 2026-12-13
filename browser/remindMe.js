// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * ⏰ Remind Me
 * ============================================================
 *
 * @name        remindMe.js
 * @description Find posts that say "remind me in 2 years", "remind me next month" or "remind me
 *              on March 5", work out the due date, keep them, and show the ones that are due.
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
 * 4. Reminders that are already due show at the top of the panel right away
 * 5. Press "Scan my posts" to search your own posts for remind-me phrases
 *    (the query is in CONFIG.query; {me} becomes your handle), or
 *    "Scan this page" to read the timeline you are on
 * 6. Mark a reminder done or snooze it; export JSON, CSV or a calendar
 *    file (.ics) to put the dates in your calendar app
 *
 * Understood phrases (English): "remind me in 3 days / 2 weeks / a month /
 * 5 years", "remind me tomorrow", "remind me next week / month / year /
 * friday", "remind me on 2027-03-05", "on 3/5/2027", "on March 5",
 * "on 5 March 2027", "remind me in March", "this time next year", and
 * "@RemindMe_OfThis in 2 years". Relative dates count from the post's time.
 * Reminders live in this browser only; nothing is posted or sent.
 *
 * Console: XActions.remindMe.scan() / .scanPage() / .due() / .all()
 *          / .parse('remind me in 2 weeks') / .export('json'|'csv'|'ics')
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * query          search for "Scan my posts"; {me} is your handle
 * maxPosts       stop a scan after reading this many posts
 * scrollDelay    ms to wait after each scroll
 * stallLimit     stop after this many scrolls with nothing new
 * dueHourLocal   hour of day (your time) for reminders given as a date
 * snoozeDays     days added by "Snooze"
 * notify         show a desktop notification for due reminders (asks once)
 */
(() => {
  'use strict';

  const CONFIG = {
    query: 'from:{me} ("remind me" OR remindme OR @RemindMe_OfThis)', // {me} = your handle
    maxPosts: 400,         // posts read per scan
    scrollDelay: 1800,     // ms after each scroll
    stallLimit: 3,         // scrolls with nothing new before stopping
    dueHourLocal: 9,       // hour of day for date-only reminders
    snoozeDays: 7,         // days added by Snooze
    notify: false,         // desktop notification for due reminders
  };

  const ID = 'remindMe';
  const LS = 'xactions.remindMe.';
  const MAX_STORED = 2000;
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
      log('Could not save reminders to localStorage. Export them.');
    }
  }

  function navigate(path) {
    history.pushState({}, '', path);
    window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
  }

  function myHandle() {
    const link = document.querySelector('a[data-testid="AppTabBar_Profile_Link"]');
    const m = link && (link.getAttribute('href') || '').match(/^\/([A-Za-z0-9_]{1,15})/);
    return m ? m[1] : '';
  }

  // ---------------------------------------------------------------
  // Date parsing
  // ---------------------------------------------------------------
  const NUM_WORDS = {
    a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
    eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, couple: 2, 'a couple': 2, 'a couple of': 2, few: 3, 'a few': 3,
  };
  const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  const MONTH_RE = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
  const DAY_RE = '(sun(?:day)?|mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:rs(?:day)?)?|fri(?:day)?|sat(?:urday)?)';
  const UNIT_RE = '(minutes?|mins?|hours?|hrs?|days?|d|weeks?|wks?|w|fortnights?|months?|mos?|m|years?|yrs?|y|decades?)';

  function addMonths(date, n) {
    const d = new Date(date.getTime());
    const day = d.getDate();
    d.setDate(1);
    d.setMonth(d.getMonth() + n);
    const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    d.setDate(Math.min(day, last));
    return d;
  }

  function addUnit(base, amount, unit) {
    const u = unit.toLowerCase();
    const ms = { minute: 60000, hour: 3600000, day: 86400000, week: 604800000 };
    if (/^(minutes?|mins?)$/.test(u)) return new Date(base.getTime() + amount * ms.minute);
    if (/^(hours?|hrs?)$/.test(u)) return new Date(base.getTime() + amount * ms.hour);
    if (/^(days?|d)$/.test(u)) return new Date(base.getTime() + amount * ms.day);
    if (/^(weeks?|wks?|w)$/.test(u)) return new Date(base.getTime() + amount * ms.week);
    if (/^fortnights?$/.test(u)) return new Date(base.getTime() + amount * 2 * ms.week);
    if (/^(months?|mos?|m)$/.test(u)) return addMonths(base, Math.round(amount));
    if (/^(years?|yrs?|y)$/.test(u)) return addMonths(base, Math.round(amount * 12));
    if (/^decades?$/.test(u)) return addMonths(base, Math.round(amount * 120));
    return null;
  }

  function atHour(y, m, d, hour) {
    const date = new Date(y, m, d, hour, 0, 0, 0);
    return date.getFullYear() === y && date.getMonth() === m && date.getDate() === d ? date : null;
  }

  /** The next date with this month/day on or after base (this year or next). */
  function nextMonthDay(base, m, d, hour) {
    let date = atHour(base.getFullYear(), m, d, hour);
    if (date && date <= base) date = atHour(base.getFullYear() + 1, m, d, hour);
    return date;
  }

  /** The first given weekday after base (1 to 7 days later). */
  function nextWeekday(base, dayIdx, hour) {
    const d = new Date(base.getFullYear(), base.getMonth(), base.getDate(), hour, 0, 0, 0);
    let diff = (dayIdx - d.getDay() + 7) % 7;
    if (diff === 0) diff = 7;
    d.setDate(d.getDate() + diff);
    return d;
  }

  function fullYear(y) {
    const n = Number(y);
    return n < 100 ? 2000 + n : n;
  }

  /**
   * Find a remind-me phrase in text and compute when it is due.
   * @param {string} text
   * @param {string|Date} [createdAt] post time; relative phrases count from it
   * @returns {{phrase: string, dueAt: string}|null}
   */
  function parseReminder(text, createdAt) {
    const base = createdAt ? new Date(createdAt) : new Date();
    if (Number.isNaN(base.getTime())) return null;
    const hour = Math.min(23, Math.max(0, Number(CONFIG.dueHourLocal) || 9));
    const src = String(text || '').replace(/\s+/g, ' ');
    const trig = /(?:\bremind\s*me\b!?|@remindme_?ofthis\b|\bremindme!?)[\s,:]*(?:of this |about this |about it |of it |again )?/gi;
    let m;
    while ((m = trig.exec(src))) {
      const rest = src.slice(m.index + m[0].length, m.index + m[0].length + 80).toLowerCase();
      const phraseStart = m.index;
      const done = (dueDate, len) => (dueDate && !Number.isNaN(dueDate.getTime())
        ? { phrase: src.slice(phraseStart, m.index + m[0].length + len).trim(), dueAt: dueDate.toISOString() }
        : null);
      let r;

      r = rest.match(new RegExp(`^(?:in|after)?\\s*(\\d+(?:\\.\\d+)?|a couple of|a couple|a few|an?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|couple|few)\\s*${UNIT_RE}\\b`));
      if (r && (/^(in|after)\b/.test(rest) || /^\d/.test(rest))) {
        const amount = /^\d/.test(r[1]) ? parseFloat(r[1]) : NUM_WORDS[r[1]];
        if (amount > 0) { const res = done(addUnit(base, amount, r[2]), r[0].length); if (res) return res; }
      }
      r = rest.match(/^tomorrow\b/);
      if (r) return done(new Date(base.getTime() + 86400000), r[0].length);

      r = rest.match(/^(?:this time )?next (week|month|year)\b/);
      if (r) {
        const unit = r[1];
        return done(unit === 'week' ? addUnit(base, 1, 'week') : unit === 'month' ? addMonths(base, 1) : addMonths(base, 12), r[0].length);
      }
      r = rest.match(new RegExp(`^next ${DAY_RE}\\b`));
      if (r) return done(nextWeekday(base, DAYS.indexOf(r[1].slice(0, 3)), hour), r[0].length);

      r = rest.match(/^(?:on |by )?(\d{4})-(\d{1,2})-(\d{1,2})\b/);
      if (r) return done(atHour(Number(r[1]), Number(r[2]) - 1, Number(r[3]), hour), r[0].length);

      r = rest.match(/^(?:on |by )?(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/);
      if (r) {
        const mo = Number(r[1]) - 1;
        const d = Number(r[2]);
        const date = r[3] ? atHour(fullYear(r[3]), mo, d, hour) : nextMonthDay(base, mo, d, hour);
        return done(date, r[0].length);
      }
      r = rest.match(new RegExp(`^(?:on |by )?${MONTH_RE}\\.? (\\d{1,2})(?:st|nd|rd|th)?\\b(?:,? (\\d{4}))?`));
      if (r) {
        const mo = MONTHS.indexOf(r[1].slice(0, 3));
        const d = Number(r[2]);
        return done(r[3] ? atHour(Number(r[3]), mo, d, hour) : nextMonthDay(base, mo, d, hour), r[0].length);
      }
      r = rest.match(new RegExp(`^(?:on |by )?(?:the )?(\\d{1,2})(?:st|nd|rd|th)? (?:of )?${MONTH_RE}\\b\\.?(?:,? (\\d{4}))?`));
      if (r) {
        const mo = MONTHS.indexOf(r[2].slice(0, 3));
        const d = Number(r[1]);
        return done(r[3] ? atHour(Number(r[3]), mo, d, hour) : nextMonthDay(base, mo, d, hour), r[0].length);
      }
      r = rest.match(new RegExp(`^(?:on |this )?${DAY_RE}\\b`));
      if (r) return done(nextWeekday(base, DAYS.indexOf(r[1].slice(0, 3)), hour), r[0].length);

      r = rest.match(new RegExp(`^(?:in |by )${MONTH_RE}\\b(?: (\\d{4}))?`));
      if (r) {
        const mo = MONTHS.indexOf(r[1].slice(0, 3));
        return done(r[2] ? atHour(Number(r[2]), mo, 1, hour) : nextMonthDay(base, mo, 1, hour), r[0].length);
      }
      r = rest.match(/^(?:in |by )(\d{4})\b/);
      if (r && Number(r[1]) > base.getFullYear()) return done(atHour(Number(r[1]), 0, 1, hour), r[0].length);
    }
    return null;
  }

  // ---------------------------------------------------------------
  // Store
  // ---------------------------------------------------------------
  /** reminder: {id, url, author, text, phrase, createdAt, dueAt, parentUrl, done, snoozedUntil, foundAt} */
  let reminders = lsGet('reminders', []);
  if (!Array.isArray(reminders)) reminders = [];

  function persist() {
    if (reminders.length > MAX_STORED) {
      reminders.sort((a, b) => Date.parse(b.dueAt) - Date.parse(a.dueAt));
      reminders = reminders.slice(0, MAX_STORED);
    }
    lsSet('reminders', reminders);
  }

  function effectiveDue(r) {
    return r.snoozedUntil && Date.parse(r.snoozedUntil) > Date.parse(r.dueAt) ? r.snoozedUntil : r.dueAt;
  }

  function dueList(now = Date.now()) {
    return reminders.filter((r) => !r.done && Date.parse(effectiveDue(r)) <= now)
      .sort((a, b) => Date.parse(effectiveDue(a)) - Date.parse(effectiveDue(b)));
  }

  function upcomingList(now = Date.now()) {
    return reminders.filter((r) => !r.done && Date.parse(effectiveDue(r)) > now)
      .sort((a, b) => Date.parse(effectiveDue(a)) - Date.parse(effectiveDue(b)));
  }

  function considerPost(p) {
    if (!p || !p.id || reminders.some((r) => r.id === p.id)) return false;
    const hit = parseReminder(p.text, p.createdAt);
    if (!hit) return false;
    reminders.push({
      id: p.id,
      url: p.url,
      author: p.author,
      text: String(p.text || '').slice(0, 500),
      phrase: hit.phrase,
      createdAt: p.createdAt,
      dueAt: hit.dueAt,
      parentUrl: p.parentId ? `https://x.com/i/status/${p.parentId}` : '',
      done: false,
      snoozedUntil: '',
      foundAt: new Date().toISOString(),
    });
    return true;
  }

  // ---------------------------------------------------------------
  // Tap and DOM
  // ---------------------------------------------------------------
  const GQL = /\/i\/api\/graphql\/[^/?]+\/([A-Za-z0-9_]+)/;
  const tap = { fetch: null, open: null, send: null, ourFetch: null };
  const state = { scanning: false, stop: false, rateLimited: false, seen: new Set() };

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
        if (GQL.test(url)) res.clone().json().then((json) => onPayload(json, res.status)).catch(() => { /* not JSON */ });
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
          try { onPayload(JSON.parse(this.responseText), this.status); } catch (e) { /* not JSON */ }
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
    const u = raw.core && raw.core.user_results && raw.core.user_results.result;
    const handle = (u && ((u.core && u.core.screen_name) || (u.legacy && u.legacy.screen_name))) || '';
    const note = raw.note_tweet && raw.note_tweet.note_tweet_results && raw.note_tweet.note_tweet_results.result;
    return {
      id: raw.rest_id,
      url: `https://x.com/${handle || 'i'}/status/${raw.rest_id}`,
      author: handle,
      text: (note && note.text) || legacy.full_text || '',
      createdAt: legacy.created_at ? new Date(legacy.created_at).toISOString() : null,
      parentId: legacy.in_reply_to_status_id_str || '',
      isRepost: !!legacy.retweeted_status_result,
    };
  }

  function onPayload(json, status) {
    if (status === 429) { state.rateLimited = true; return; }
    if (!state.scanning) return;
    const nodes = [];
    try { collectTweetNodes(json, nodes); } catch (e) { return; }
    let found = 0;
    for (const n of nodes) {
      try {
        const p = parseTweet(n);
        if (p.isRepost) continue;
        state.seen.add(p.id);
        if (considerPost(p)) found++;
      } catch (e) { /* skip */ }
    }
    if (found) { persist(); render(); }
  }

  function domSweep() {
    let found = 0;
    for (const a of document.querySelectorAll('article[data-testid="tweet"]')) {
      const timeEl = a.querySelector('time');
      const link = timeEl && timeEl.closest('a[href*="/status/"]');
      const m = link && (link.getAttribute('href') || '').match(/^\/([A-Za-z0-9_]+)\/status\/(\d+)/);
      if (!m || state.seen.has(m[2])) continue;
      state.seen.add(m[2]);
      const textEl = a.querySelector('[data-testid="tweetText"]');
      if (considerPost({ id: m[2], url: `https://x.com/${m[1]}/status/${m[2]}`, author: m[1], text: textEl ? textEl.innerText : '', createdAt: timeEl.getAttribute('datetime'), parentId: '' })) found++;
    }
    if (found) { persist(); render(); }
  }

  function rateLimitVisible() {
    for (const b of document.querySelectorAll('[role="button"], button')) {
      if ((b.textContent || '').trim() === 'Retry') return true;
    }
    const toast = document.querySelector('[data-testid="toast"]');
    return !!(toast && /rate limit|try again later/i.test(toast.textContent || ''));
  }

  // ---------------------------------------------------------------
  // Scans
  // ---------------------------------------------------------------
  async function scanPage() {
    if (state.scanning) return;
    state.scanning = true;
    state.stop = false;
    state.rateLimited = false;
    state.seen = new Set();
    const before = reminders.length;
    setStatus('Scanning...');
    domSweep();
    let stalls = 0;
    while (!state.stop && state.seen.size < CONFIG.maxPosts) {
      const seenBefore = state.seen.size;
      window.scrollBy(0, Math.round(window.innerHeight * 0.9));
      await sleep(jitter(CONFIG.scrollDelay));
      domSweep();
      if (state.rateLimited || rateLimitVisible()) { setStatus('X shows a rate limit. Stopped.'); break; }
      stalls = state.seen.size > seenBefore ? 0 : stalls + 1;
      if (stalls >= CONFIG.stallLimit) break;
      setStatus(`Scanning... ${state.seen.size} posts read, ${reminders.length - before} new reminders`);
    }
    state.scanning = false;
    persist();
    render();
    if (!state.rateLimited) setStatus(`Scan done: ${state.seen.size} posts read, ${reminders.length - before} new reminder(s).`);
  }

  async function scan() {
    const me = myHandle();
    if (CONFIG.query.includes('{me}') && !me) {
      setStatus('Could not find your handle in the side bar. Edit CONFIG.query.');
      return;
    }
    const q = CONFIG.query.replace(/\{me\}/g, me);
    navigate(`/search?q=${encodeURIComponent(q)}&src=typed_query&f=live`);
    await sleep(3000);
    await scanPage();
  }

  // ---------------------------------------------------------------
  // Exports
  // ---------------------------------------------------------------
  function icsEscape(s) {
    return String(s ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
  }

  function icsDate(iso) {
    return new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  }

  /** Fold an iCalendar line at 75 bytes (RFC 5545). */
  function fold(line) {
    const enc = new TextEncoder();
    const out = [];
    let cur = '';
    let bytes = 0;
    for (const ch of line) {
      const b = enc.encode(ch).length;
      if (bytes + b > 74) { out.push(cur); cur = ' '; bytes = 1; }
      cur += ch;
      bytes += b;
    }
    out.push(cur);
    return out.join('\r\n');
  }

  function buildIcs(list = reminders.filter((r) => !r.done)) {
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//XActions//remindMe//EN', 'CALSCALE:GREGORIAN'];
    const stamp = icsDate(new Date().toISOString());
    for (const r of list) {
      const start = icsDate(effectiveDue(r));
      lines.push('BEGIN:VEVENT',
        `UID:${r.id}@remindme.xactions`,
        `DTSTAMP:${stamp}`,
        `DTSTART:${start}`,
        'DURATION:PT15M',
        fold(`SUMMARY:${icsEscape(`Reminder from @${r.author}: ${r.phrase}`)}`),
        fold(`DESCRIPTION:${icsEscape(`${r.text}\n\n${r.url}${r.parentUrl ? `\nReplying to: ${r.parentUrl}` : ''}`)}`),
        fold(`URL:${r.url}`),
        'END:VEVENT');
    }
    lines.push('END:VCALENDAR');
    return lines.join('\r\n') + '\r\n';
  }

  function exportData(format = 'json') {
    if (format === 'csv') {
      const rows = [['due_at', 'done', 'author', 'phrase', 'post_created_at', 'url', 'parent_url', 'text']];
      for (const r of reminders) rows.push([effectiveDue(r), r.done ? 'yes' : 'no', r.author, r.phrase, r.createdAt || '', r.url, r.parentUrl, r.text]);
      download(rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n', 'csv', 'text/csv;charset=utf-8');
    } else if (format === 'ics') {
      download(buildIcs(), 'ics', 'text/calendar;charset=utf-8');
    } else {
      download(JSON.stringify({ exportedAt: new Date().toISOString(), reminders }, null, 2), 'json', 'application/json');
    }
  }

  // ---------------------------------------------------------------
  // UI
  // ---------------------------------------------------------------
  const CSS = `
    :host{all:initial}
    .box{width:360px;max-height:84vh;display:flex;flex-direction:column;background:#15202b;color:#e7e9ea;font:13px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;border:1px solid #38444d;border-radius:12px;box-shadow:0 8px 28px rgba(0,0,0,.45);overflow:hidden}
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
    h4{margin:4px 0 0;font-size:13px}
    .item{border:1px solid #38444d;border-radius:8px;padding:6px 8px;display:flex;flex-direction:column;gap:3px}
    .item.due{border-color:#f91880;background:rgba(249,24,128,.08)}
    .text{white-space:pre-wrap;word-break:break-word}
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

  function fmt(iso) {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  }

  function itemNode(r, isDue) {
    const node = el('div', { class: isDue ? 'item due' : 'item' },
      el('div', { class: 'row' },
        el('strong', { text: `${isDue ? 'Due' : 'Due on'} ${fmt(effectiveDue(r))}` }),
        el('span', { class: 'muted', text: `@${r.author}` })),
      el('div', { class: 'text', text: r.text.length > 220 ? r.text.slice(0, 220) + '...' : r.text }),
      el('div', { class: 'row muted' },
        el('a', { href: r.url, target: '_blank', rel: 'noopener', text: 'Post' }),
        r.parentUrl ? el('a', { href: r.parentUrl, target: '_blank', rel: 'noopener', text: 'Replying to' }) : null,
        el('span', { text: `"${r.phrase}"` })),
      el('div', { class: 'row' },
        el('button', { class: 'ghost small', text: 'Done', onclick: () => { r.done = true; persist(); render(); } }),
        el('button', {
          class: 'ghost small',
          text: `Snooze ${CONFIG.snoozeDays}d`,
          onclick: () => { r.snoozedUntil = new Date(Date.now() + CONFIG.snoozeDays * 86400000).toISOString(); persist(); render(); },
        }),
        el('button', { class: 'ghost small', text: 'Remove', onclick: () => { reminders = reminders.filter((x) => x.id !== r.id); persist(); render(); } })));
    return node;
  }

  function render() {
    if (!ui.list) return;
    const due = dueList();
    const upcoming = upcomingList();
    ui.list.textContent = '';
    ui.list.append(el('h4', { text: `Due now (${due.length})` }));
    if (!due.length) ui.list.append(el('div', { class: 'muted', text: 'Nothing due.' }));
    for (const r of due) ui.list.append(itemNode(r, true));
    ui.list.append(el('h4', { text: `Upcoming (${upcoming.length})` }));
    for (const r of upcoming.slice(0, 50)) ui.list.append(itemNode(r, false));
    if (upcoming.length > 50) ui.list.append(el('div', { class: 'muted', text: `${upcoming.length - 50} more in the export.` }));
    const doneCount = reminders.filter((r) => r.done).length;
    if (doneCount) ui.list.append(el('div', { class: 'muted', text: `${doneCount} done (kept in exports).` }));
  }

  function buildUi() {
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;top:70px;right:16px;z-index:2147483646';
    const root = host.attachShadow({ mode: 'open' });
    root.append(el('style', { text: CSS }));
    const box = el('div', { class: 'box' });
    const head = el('div', { class: 'head' },
      el('span', { class: 'title', text: '⏰ Remind Me' }),
      el('button', { class: 'icon', title: 'Collapse', text: '_', onclick: () => box.classList.toggle('collapsed') }),
      el('button', { class: 'icon', title: 'Close', text: 'x', onclick: () => destroy() }));
    ui.status = el('div', { class: 'muted' });
    ui.list = el('div', { style: 'display:flex;flex-direction:column;gap:6px' });
    const body = el('div', { class: 'body' },
      el('div', { class: 'row' },
        el('button', { text: 'Scan my posts', onclick: () => scan() }),
        el('button', { class: 'ghost', text: 'Scan this page', onclick: () => scanPage() }),
        el('button', { class: 'ghost small', text: 'Stop', onclick: () => { state.stop = true; } })),
      ui.status,
      el('div', { class: 'row' },
        el('button', { class: 'ghost small', text: 'JSON', onclick: () => exportData('json') }),
        el('button', { class: 'ghost small', text: 'CSV', onclick: () => exportData('csv') }),
        el('button', { class: 'ghost small', text: 'Calendar .ics', onclick: () => exportData('ics') })),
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
    console.log(`⏰ [${ID}] ${msg}`);
  }

  function announceDue() {
    const due = dueList();
    if (!due.length) {
      setStatus(`${reminders.length} reminder(s) saved, none due.`);
      return;
    }
    setStatus(`${due.length} reminder(s) due.`);
    log(`${due.length} reminder(s) due:`);
    for (const r of due) console.log(`   ${fmt(effectiveDue(r))}  @${r.author}  ${r.url}`);
    if (CONFIG.notify && 'Notification' in window) {
      const show = () => {
        try { new Notification('XActions: reminders due', { body: `${due.length} reminder(s) from your posts are due.` }); } catch (e) { /* blocked */ }
      };
      if (Notification.permission === 'granted') show();
      else if (Notification.permission === 'default') Notification.requestPermission().then((p) => { if (p === 'granted') show(); });
    }
  }

  function destroy() {
    state.stop = true;
    removeTap();
    if (ui.host) ui.host.remove();
  }

  installTap(onPayload);
  buildUi();
  announceDue();

  window.XActions[ID] = {
    scan,
    start: scan,
    scanPage,
    stop: () => { state.stop = true; },
    destroy,
    parse: (text, createdAt) => parseReminder(text, createdAt),
    due: () => dueList(),
    all: () => reminders.slice(),
    data: () => reminders.slice(),
    ics: () => buildIcs(),
    export: exportData,
    config: CONFIG,
  };
})();
