// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🧯 Complaint Triage
 * ============================================================
 *
 * @name        complaintTriage.js
 * @description Sort brand mentions into bug, billing, account access, feature request, praise or other
 *              with keyword rules you can edit, score urgency, and export a CSV for your support queue.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com/home
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. In the panel, set the search (for example: @YourBrand OR "Your Brand")
 *    and your own handles (so your replies are skipped), then press Start.
 * 5. Edit the keyword rules in the panel if you like (JSON), press
 *    "Apply rules" to re-sort what was already collected, then export.
 *
 * Rules: each category has a list of keywords or phrases. A keyword ending in
 * * matches as a prefix ("crash*" matches crash, crashes, crashing). The
 * category with the most hits wins; ties go to the first in `priority`.
 * Posts with no hits are "other".
 *
 * Urgency (0 to 100) adds up: category weight, urgent words, all caps or
 * "!!", the author's reach, engagement on the post, and how recent it is.
 * P1 is 60 and up, P2 is 35 and up, the rest P3.
 *
 * This script only reads. It never replies or likes.
 *
 * Console API: window.XActions.complaintTriage
 *   .start() .stop() .items() .setRules(obj) .export('csv'|'json') .clear()
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * query              X search for your brand mentions
 * ownHandles         your brand and team accounts (skipped)
 * sinceDays          only posts from the last N days (0 = no limit)
 * includeReplies     keep replies (most support requests are replies)
 * rules              keywords per category
 * priority           tie-break order between categories
 * categoryWeight     base urgency per category
 * urgentWords        words that raise urgency
 * maxScrolls         scrolls through the search before stopping
 * scrollDelay        ms to wait after each scroll
 * bouncePath         quiet in-app page visited before the search
 */
(() => {
  'use strict';

  const CONFIG = {
    query: '@YourBrand',                  // brand mention search
    ownHandles: [],                       // your accounts, skipped
    sinceDays: 7,                         // 0 = no limit
    includeReplies: true,                 // keep replies
    rules: {
      account_access: ['locked out', "can't log in", 'cant log in', 'cannot log in', "can't login", 'login', 'log in', 'password', '2fa', 'two factor', 'verification code', 'hacked', 'suspended', 'deactivated', 'account access', 'reset link'],
      billing: ['charged', 'charge', 'refund*', 'billing', 'invoice', 'subscription', 'payment', 'overcharged', 'charged twice', 'double charged', 'cancel my', 'credit card', 'renewal', 'pricing'],
      bug: ['bug', 'broken', 'crash*', 'not working', "doesn't work", 'does not work', 'error', 'glitch*', 'outage', 'is down', 'fail*', 'stuck', 'freez*', 'not loading', "won't load", 'keeps logging'],
      feature_request: ['feature request', 'please add', 'would love', 'wish', 'can you add', 'could you add', 'it would be great', 'any plans', 'roadmap', 'support for', 'dark mode', 'integration with'],
      praise: ['love', 'thank you', 'thanks', 'amazing', 'awesome', 'great job', 'best', 'shoutout', 'kudos', 'impressed', 'game changer'],
    },
    priority: ['account_access', 'billing', 'bug', 'feature_request', 'praise'],
    categoryWeight: { account_access: 40, billing: 35, bug: 25, feature_request: 5, praise: 0, other: 10 },
    urgentWords: ['urgent', 'asap', 'immediately', 'still', 'again', 'days', 'weeks', 'nobody', 'no response', 'no reply', 'scam', 'fraud', 'lawyer', 'chargeback', 'unacceptable', 'losing money', 'my business', 'help'],
    maxScrolls: 30,                       // scrolls through the search
    scrollDelay: 2200,                    // ms after each scroll
    bouncePath: '/settings',              // neutral page before the search
  };

  const ID = 'complaintTriage';
  const LS_ITEMS = 'xactions.complaintTriage.items';
  const LS_SETTINGS = 'xactions.complaintTriage.settings';

  window.XActions = window.XActions || {};
  if (window.XActions[ID] && typeof window.XActions[ID].destroy === 'function') {
    try { window.XActions[ID].destroy(); } catch (e) { /* old instance already gone */ }
  }

  // ---------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const today = () => new Date().toISOString().slice(0, 10);

  async function waitUntil(check, timeoutMs) {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      if (check()) return true;
      await sleep(200);
    }
    return check();
  }

  function decodeEntities(s) {
    return String(s || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  }

  function csvCell(v) {
    let s = v === null || v === undefined ? '' : String(v);
    if (/^[=+\-@]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }

  function toCsv(header, rows) {
    return [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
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

  function splitList(s) {
    return String(s || '').split(',').map((x) => x.trim().replace(/^@/, '')).filter(Boolean);
  }

  function readJson(key, fallback) {
    try { const v = JSON.parse(localStorage.getItem(key) || 'null'); return v === null ? fallback : v; } catch (e) { return fallback; }
  }

  function writeJson(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { console.warn(`⚠️ ${ID}: could not save to localStorage (full?)`); }
  }

  // ---------------------------------------------------------------
  // GraphQL tap
  // ---------------------------------------------------------------
  const GQL = /\/i\/api\/graphql\/[^/?]+\/([A-Za-z0-9_]+)/;
  const tap = { installed: false, fetch: null, open: null, send: null, listeners: new Set() };

  function emitGraphql(payload, url, status) {
    const m = String(url).match(GQL);
    const op = m ? m[1] : '';
    for (const fn of tap.listeners) {
      try { fn(payload, { url: String(url), op, status }); } catch (e) { console.warn(`⚠️ ${ID} listener error`, e); }
    }
  }

  function installTap() {
    if (tap.installed) return;
    tap.installed = true;
    tap.fetch = window.fetch;
    tap.open = XMLHttpRequest.prototype.open;
    tap.send = XMLHttpRequest.prototype.send;
    const origFetch = tap.fetch;
    window.fetch = function xactionsFetch(...args) {
      const promise = origFetch.apply(this, args);
      promise.then((res) => {
        try {
          const a0 = args[0];
          const url = typeof a0 === 'string' ? a0 : (a0 && a0.url) || String(a0 || '');
          if (!GQL.test(url)) return;
          const status = res.status;
          res.clone().json()
            .then((json) => emitGraphql(json, url, status))
            .catch(() => emitGraphql(null, url, status));
        } catch (e) { /* never disturb X's own request */ }
      }).catch(() => { /* network errors are X's to handle */ });
      return promise;
    };
    const origOpen = tap.open;
    const origSend = tap.send;
    XMLHttpRequest.prototype.open = function xactionsOpen(method, url, ...rest) {
      this.__xactionsUrl = url;
      return origOpen.call(this, method, url, ...rest);
    };
    XMLHttpRequest.prototype.send = function xactionsSend(...args) {
      const url = this.__xactionsUrl ? String(this.__xactionsUrl) : '';
      if (url && GQL.test(url)) {
        this.addEventListener('load', () => {
          let json;
          try { json = JSON.parse(this.responseText); } catch (e) { json = null; }
          emitGraphql(json, url, this.status);
        });
      }
      return origSend.apply(this, args);
    };
  }

  function removeTap() {
    if (!tap.installed) return;
    window.fetch = tap.fetch;
    XMLHttpRequest.prototype.open = tap.open;
    XMLHttpRequest.prototype.send = tap.send;
    tap.installed = false;
  }

  function spaNavigate(path) {
    history.pushState({}, '', path);
    window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
  }

  function hasRateLimitError(payload) {
    const errs = payload && Array.isArray(payload.errors) ? payload.errors : [];
    return errs.some((e) => e && (e.code === 88 || /rate limit/i.test(e.message || '')));
  }

  /** X shows a Retry button or a toast when it stops serving a timeline. Read only, never clicked. */
  function rateLimitOnPage() {
    const toast = document.querySelector('[data-testid="toast"], [role="alert"]');
    if (toast && /rate limit|try again later|too many requests/i.test(toast.textContent || '')) return true;
    return Array.from(document.querySelectorAll('main button, main [role="button"]'))
      .some((b) => /^(retry|try again)$/i.test((b.textContent || '').trim()));
  }

  // ---------------------------------------------------------------
  // Parsers
  // ---------------------------------------------------------------
  function collectTweetNodes(node, out) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const item of node) collectTweetNodes(item, out); return; }
    if (typeof node.entryId === 'string' && node.entryId.includes('promoted')) return;
    const c = node.__typename === 'TweetWithVisibilityResults' ? node.tweet : node;
    if (c && c.rest_id && c.legacy && typeof c.legacy.full_text === 'string') { out.push(c); return; }
    for (const key of Object.keys(node)) collectTweetNodes(node[key], out);
  }

  function num(...values) {
    for (const v of values) if (typeof v === 'number' && Number.isFinite(v)) return v;
    return null;
  }

  function userFromResult(r) {
    const u = (r && (r.result || r)) || null;
    if (!u || !u.rest_id) return { id: '', handle: '', name: '', verified: false, followers: null };
    const legacy = u.legacy || {};
    const core = u.core || {};
    const counts = u.relationship_counts || {};
    return {
      id: u.rest_id,
      handle: core.screen_name || legacy.screen_name || '',
      name: core.name || legacy.name || '',
      verified: !!(u.is_blue_verified || (u.verification && u.verification.verified) || legacy.verified),
      followers: num(legacy.followers_count, counts.followers),
    };
  }

  function cleanText(raw) {
    const legacy = raw.legacy || {};
    const note = raw.note_tweet && raw.note_tweet.note_tweet_results && raw.note_tweet.note_tweet_results.result;
    let text = (note && note.text) || legacy.full_text || '';
    const urls = [].concat(
      (legacy.entities && legacy.entities.urls) || [],
      (note && note.entity_set && note.entity_set.urls) || []
    );
    for (const u of urls) if (u.url) text = text.split(u.url).join(u.expanded_url || u.display_url || u.url);
    const media = (legacy.extended_entities && legacy.extended_entities.media) || (legacy.entities && legacy.entities.media) || [];
    for (const m of media) if (m.url) text = text.split(m.url).join('');
    return decodeEntities(text).trim();
  }

  function parseTweet(raw) {
    const legacy = raw.legacy || {};
    const author = userFromResult(raw.core && raw.core.user_results);
    return {
      id: raw.rest_id,
      url: `https://x.com/${author.handle || 'i'}/status/${raw.rest_id}`,
      author,
      text: cleanText(raw),
      createdAt: legacy.created_at ? new Date(legacy.created_at).toISOString() : null,
      isReply: !!legacy.in_reply_to_status_id_str,
      inReplyTo: legacy.in_reply_to_screen_name || '',
      isRepost: !!legacy.retweeted_status_result,
      likes: legacy.favorite_count || 0,
      reposts: legacy.retweet_count || 0,
      replies: legacy.reply_count || 0,
      quotes: legacy.quote_count || 0,
    };
  }

  // ---------------------------------------------------------------
  // Classification and urgency (pure)
  // ---------------------------------------------------------------
  function keywordMatcher(kw) {
    let k = String(kw || '').trim().toLowerCase();
    if (!k) return null;
    const prefix = k.endsWith('*');
    if (prefix) k = k.slice(0, -1);
    const escaped = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(^|[^\\p{L}\\p{N}_])${escaped}${prefix ? '' : '(?=$|[^\\p{L}\\p{N}_])'}`, 'u');
    return (s) => re.test(s);
  }

  /** Text with curly apostrophes made straight so "can’t" matches "can't". */
  function normalize(s) {
    return String(s || '').toLowerCase().replace(/[‘’]/g, "'");
  }

  /** @returns {{category: string, hits: string[], scores: object}} */
  function classify(text, rules, priority) {
    const t = normalize(text);
    const scores = {};
    const hitsBy = {};
    for (const [cat, words] of Object.entries(rules || {})) {
      const hits = [];
      for (const w of words || []) {
        const m = keywordMatcher(w);
        if (m && m(t)) hits.push(w);
      }
      scores[cat] = hits.length;
      hitsBy[cat] = hits;
    }
    const order = (priority || []).concat(Object.keys(scores).filter((c) => !(priority || []).includes(c)));
    let best = 'other';
    let bestScore = 0;
    for (const cat of order) {
      if ((scores[cat] || 0) > bestScore) { best = cat; bestScore = scores[cat]; }
    }
    return { category: best, hits: best === 'other' ? [] : hitsBy[best], scores };
  }

  function urgency(item, cat, c, now) {
    const t = normalize(item.text);
    let score = (c.categoryWeight && typeof c.categoryWeight[cat] === 'number') ? c.categoryWeight[cat] : 10;
    let urgentHits = 0;
    for (const w of c.urgentWords || []) {
      const m = keywordMatcher(w);
      if (m && m(t)) urgentHits++;
    }
    score += Math.min(urgentHits * 8, 24);
    if (/!!/.test(item.text)) score += 5;
    const letters = String(item.text || '').replace(/[^A-Za-z]/g, '');
    if (letters.length > 20 && letters.replace(/[^A-Z]/g, '').length / letters.length > 0.5) score += 8;
    if (/\b(can't|cannot|won't|unable to|still not|not able to)\b/.test(t)) score += 5;
    score += Math.min(Math.log10((item.author.followers || 0) + 1) * 4, 20);
    const eng = (item.likes || 0) + (item.reposts || 0) + (item.replies || 0) + (item.quotes || 0);
    score += Math.min(Math.log10(eng + 1) * 5, 10);
    if (item.createdAt) {
      const ageH = ((now || Date.now()) - Date.parse(item.createdAt)) / 3600000;
      if (ageH < 2) score += 8;
      else if (ageH < 24) score += 4;
    }
    if (cat === 'praise') score = Math.min(score, 30);
    return Math.max(0, Math.min(100, Math.round(score)));
  }

  function priorityLabel(u) {
    return u >= 60 ? 'P1' : u >= 35 ? 'P2' : 'P3';
  }

  // ---------------------------------------------------------------
  // State
  // ---------------------------------------------------------------
  const settings = Object.assign({
    query: CONFIG.query,
    ownHandles: CONFIG.ownHandles.slice(),
    sinceDays: CONFIG.sinceDays,
    rules: JSON.parse(JSON.stringify(CONFIG.rules)),
  }, readJson(LS_SETTINGS, {}));
  const store = new Map(readJson(LS_ITEMS, []).map((t) => [t.id, t]));
  const run = { active: false, rateLimited: false };

  function currentConfig() {
    return Object.assign({}, CONFIG, settings);
  }

  function items() {
    const c = currentConfig();
    const own = new Set(c.ownHandles.map((h) => h.toLowerCase()));
    const out = [];
    for (const t of store.values()) {
      if (own.has((t.author.handle || '').toLowerCase())) continue;
      if (!c.includeReplies && t.isReply) continue;
      if (t.isRepost) continue;
      const k = classify(t.text, c.rules, c.priority);
      const u = urgency(t, k.category, c);
      out.push(Object.assign({}, t, { category: k.category, matched: k.hits, urgency: u, priority: priorityLabel(u) }));
    }
    return out.sort((a, b) => b.urgency - a.urgency || String(b.createdAt).localeCompare(String(a.createdAt)));
  }

  function persist() {
    const list = Array.from(store.values())
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .slice(0, 3000);
    writeJson(LS_ITEMS, list);
  }

  function ingest(nodes) {
    let added = 0;
    for (const node of nodes) {
      let t;
      try { t = parseTweet(node); } catch (e) { continue; }
      if (!t.id || !t.text) continue;
      const prev = store.get(t.id);
      store.set(t.id, Object.assign(t, { foundAt: prev ? prev.foundAt : new Date().toISOString() }));
      if (!prev) added++;
    }
    return added;
  }

  // ---------------------------------------------------------------
  // Search engine
  // ---------------------------------------------------------------
  function buildQuery(c, now) {
    const parts = [c.query.trim(), '-filter:retweets'];
    if (c.sinceDays > 0) parts.push(`since:${new Date((now || Date.now()) - c.sinceDays * 86400000).toISOString().slice(0, 10)}`);
    for (const h of c.ownHandles) if (/^[A-Za-z0-9_]{1,15}$/.test(h)) parts.push(`-from:${h}`);
    return parts.filter(Boolean).join(' ');
  }

  async function start() {
    if (run.active) return;
    readPanel();
    const c = currentConfig();
    if (!c.query.trim()) { log('Set a search query first.'); return; }
    run.active = true;
    run.rateLimited = false;
    installTap();
    setStatus('Running');
    const q = buildQuery(c);
    log(`Searching: ${q}`);
    const startPath = location.pathname + location.search;
    let responses = 0;
    let added = 0;
    const listener = (payload, meta) => {
      if (meta.op !== 'SearchTimeline') return;
      responses++;
      if (meta.status === 429 || hasRateLimitError(payload)) { run.rateLimited = true; return; }
      const nodes = [];
      collectTweetNodes(payload, nodes);
      added += ingest(nodes);
    };
    tap.listeners.add(listener);
    try {
      if (location.pathname === '/search') { spaNavigate(c.bouncePath); await sleep(900); }
      spaNavigate(`/search?q=${encodeURIComponent(q)}&src=typed_query&f=live`);
      await waitUntil(() => responses > 0 || run.rateLimited || !run.active, 15000);
      let stalls = 0;
      for (let i = 0; i < c.maxScrolls && run.active && !run.rateLimited; i++) {
        const before = added;
        const beforeResponses = responses;
        window.scrollTo(0, document.documentElement.scrollHeight);
        await waitUntil(() => responses > beforeResponses || run.rateLimited || !run.active, c.scrollDelay + 4000);
        await sleep(Math.round(c.scrollDelay * (0.8 + Math.random() * 0.4)));
        if (rateLimitOnPage()) run.rateLimited = true;
        if (added !== before) { stalls = 0; persist(); renderResults(); setStatus(`Running, ${store.size} posts`); } else if (++stalls >= 3) break;
      }
    } finally {
      tap.listeners.delete(listener);
      removeTap();
      run.active = false;
      persist();
      renderResults();
      if (startPath !== location.pathname + location.search) spaNavigate(startPath);
    }
    if (run.rateLimited) log('X is rate limiting the search. Stopped. Wait 10 to 15 minutes before running again.');
    setStatus(run.rateLimited ? 'Stopped (rate limited)' : 'Done');
    log(`Done: ${added} new posts, ${store.size} stored.`);
    console.log(`🧯 Complaint Triage: ${items().length} items. window.XActions.complaintTriage.export('csv')`);
  }

  function stop() {
    run.active = false;
    log('Stopping after the current scroll.');
  }

  function exportData(format) {
    const list = items();
    if (format === 'json') {
      download(JSON.stringify({ exportedAt: new Date().toISOString(), query: buildQuery(currentConfig()), rules: settings.rules, items: list }, null, 2), 'json', 'application/json');
      return;
    }
    const rows = list.map((t) => [
      t.priority, t.urgency, t.category, t.matched.join('; '), t.author.handle, t.author.name,
      t.author.followers === null ? '' : t.author.followers, t.text, t.url, t.createdAt || '',
      t.isReply ? 'yes' : 'no', t.replies, t.likes,
    ]);
    download(toCsv(['priority', 'urgency', 'category', 'matched_keywords', 'author_handle', 'author_name',
      'author_followers', 'text', 'url', 'created_at', 'is_reply', 'replies', 'likes'], rows), 'csv', 'text/csv');
  }

  function setRules(rules) {
    if (!rules || typeof rules !== 'object' || Array.isArray(rules)) throw new Error('rules must be an object of category: [keywords]');
    for (const [k, v] of Object.entries(rules)) {
      if (!Array.isArray(v)) throw new Error(`rules.${k} must be an array of strings`);
    }
    settings.rules = rules;
    writeJson(LS_SETTINGS, settings);
    if (ui.rules) ui.rules.value = JSON.stringify(rules, null, 2);
    renderResults();
  }

  function clear() {
    store.clear();
    persist();
    renderResults();
    log('Cleared stored posts.');
  }

  // ---------------------------------------------------------------
  // Panel (Shadow DOM)
  // ---------------------------------------------------------------
  let host = null;
  const ui = {};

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
    for (const c of children || []) if (c) node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    return node;
  }

  const CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .panel { position: fixed; top: 70px; right: 20px; width: 420px; max-height: 84vh; display: flex; flex-direction: column; background: #15202b; color: #e7e9ea; border: 1px solid #38444d; border-radius: 14px; font: 13px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; box-shadow: 0 8px 28px rgba(0,0,0,.45); }
    .head { display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-bottom: 1px solid #38444d; cursor: move; }
    .head b { flex: 1; }
    .body { padding: 10px 12px; overflow-y: auto; }
    label { display: block; margin-bottom: 6px; color: #8b98a5; }
    input, textarea { width: 100%; padding: 5px 7px; border-radius: 6px; border: 1px solid #38444d; background: #0b0f14; color: #e7e9ea; font: inherit; margin-top: 2px; }
    textarea { font: 11px ui-monospace, Menlo, monospace; }
    .row { display: flex; gap: 6px; flex-wrap: wrap; margin: 8px 0; }
    button { font: inherit; padding: 5px 10px; border-radius: 999px; border: 1px solid #38444d; background: transparent; color: inherit; cursor: pointer; }
    button.primary { background: #1d9bf0; border-color: #1d9bf0; color: #fff; }
    .status { color: #8b98a5; }
    .log { background: #0b0f14; border-radius: 8px; padding: 6px; height: 80px; overflow-y: auto; font: 11px ui-monospace, Menlo, monospace; white-space: pre-wrap; color: #8b98a5; }
    .counts { display: flex; gap: 6px; flex-wrap: wrap; margin: 8px 0; }
    .chip { background: #0b0f14; border: 1px solid #38444d; border-radius: 999px; padding: 2px 8px; }
    .item { border-top: 1px solid #38444d; padding: 6px 0; }
    .item a { color: #1d9bf0; text-decoration: none; }
    .p { display: inline-block; min-width: 54px; border-radius: 6px; text-align: center; margin-right: 6px; }
    .P1 { background: #f4212e55; } .P2 { background: #ffd40055; } .P3 { background: #8b98a533; }
    details { margin: 6px 0; }
    .min .body { display: none; }
  `;

  function buildPanel() {
    host = document.createElement('div');
    host.id = 'xactions-complaint-triage';
    host.style.cssText = 'position:fixed;z-index:2147483000;top:0;left:0;';
    const root = host.attachShadow({ mode: 'open' });
    root.appendChild(el('style', { text: CSS }));
    ui.query = el('input', { type: 'text' });
    ui.query.value = settings.query;
    ui.own = el('input', { type: 'text' });
    ui.own.value = settings.ownHandles.join(', ');
    ui.since = el('input', { type: 'number', min: '0' });
    ui.since.value = String(settings.sinceDays);
    ui.rules = el('textarea', { rows: '10', spellcheck: 'false' });
    ui.rules.value = JSON.stringify(settings.rules, null, 2);
    ui.status = el('span', { class: 'status', text: 'Idle' });
    ui.log = el('div', { class: 'log' });
    ui.counts = el('div', { class: 'counts' });
    ui.results = el('div');
    const applyRules = () => {
      try { setRules(JSON.parse(ui.rules.value)); log('Rules applied.'); } catch (e) { log(`Rules not applied: ${e.message}`); }
    };
    const head = el('div', { class: 'head' }, [
      el('b', { text: '🧯 Complaint Triage' }), ui.status,
      el('button', { text: '_', title: 'Minimize', onclick: () => ui.panel.classList.toggle('min') }),
      el('button', { text: 'x', title: 'Close', onclick: destroy }),
    ]);
    ui.panel = el('div', { class: 'panel' }, [head, el('div', { class: 'body' }, [
      el('label', null, ['Search query', ui.query]),
      el('label', null, ['Your handles to skip (comma separated)', ui.own]),
      el('label', null, ['Last N days (0 = any)', ui.since]),
      el('details', null, [
        el('summary', { text: 'Keyword rules (JSON)' }),
        ui.rules,
        el('div', { class: 'row' }, [
          el('button', { text: 'Apply rules', onclick: applyRules }),
          el('button', { text: 'Reset to defaults', onclick: () => setRules(JSON.parse(JSON.stringify(CONFIG.rules))) }),
        ]),
      ]),
      el('div', { class: 'row' }, [
        el('button', { class: 'primary', text: 'Start', onclick: start }),
        el('button', { text: 'Stop', onclick: stop }),
        el('button', { text: 'Export CSV', onclick: () => exportData('csv') }),
        el('button', { text: 'Export JSON', onclick: () => exportData('json') }),
        el('button', { text: 'Clear', onclick: clear }),
      ]),
      ui.log,
      ui.counts,
      ui.results,
    ])]);
    root.appendChild(ui.panel);
    makeDraggable(head, ui.panel);
    document.documentElement.appendChild(host);
  }

  function makeDraggable(handle, box) {
    handle.addEventListener('mousedown', (e) => {
      if (e.target && e.target.tagName === 'BUTTON') return;
      const r = box.getBoundingClientRect();
      const dx = e.clientX - r.left;
      const dy = e.clientY - r.top;
      const move = (ev) => { box.style.left = `${ev.clientX - dx}px`; box.style.top = `${ev.clientY - dy}px`; box.style.right = 'auto'; };
      const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    });
  }

  function readPanel() {
    if (!ui.query) return;
    settings.query = ui.query.value.trim();
    settings.ownHandles = splitList(ui.own.value);
    settings.sinceDays = Math.max(0, parseInt(ui.since.value, 10) || 0);
    writeJson(LS_SETTINGS, settings);
  }

  function setStatus(s) { if (ui.status) ui.status.textContent = s; }

  function log(msg) {
    if (ui.log) {
      ui.log.appendChild(document.createTextNode(`${new Date().toLocaleTimeString()} ${msg}\n`));
      ui.log.scrollTop = ui.log.scrollHeight;
    }
  }

  function renderResults() {
    if (!ui.results) return;
    const list = items();
    ui.counts.textContent = '';
    const counts = {};
    for (const t of list) counts[t.category] = (counts[t.category] || 0) + 1;
    for (const [k, v] of Object.entries(counts).sort((a, b) => b[1] - a[1])) {
      ui.counts.appendChild(el('span', { class: 'chip', text: `${k.replace(/_/g, ' ')}: ${v}` }));
    }
    ui.results.textContent = '';
    for (const t of list.slice(0, 30)) {
      ui.results.appendChild(el('div', { class: 'item' }, [
        el('span', { class: `p ${t.priority}`, text: `${t.priority} ${t.urgency}` }),
        el('b', { text: t.category.replace(/_/g, ' ') + ' ' }),
        el('a', { href: t.url, target: '_blank', rel: 'noopener noreferrer', text: `@${t.author.handle}` }),
        el('div', { text: t.text.slice(0, 220) }),
      ]));
    }
  }

  function destroy() {
    run.active = false;
    removeTap();
    if (host) host.remove();
    host = null;
    for (const k of Object.keys(ui)) delete ui[k];
  }

  window.XActions[ID] = {
    start, stop, destroy, clear, setRules,
    items,
    data: items,
    export: exportData,
    _test: { classify, urgency, keywordMatcher, priorityLabel, buildQuery, csvCell, parseTweet },
  };

  buildPanel();
  renderResults();
  console.log('🧯 Complaint Triage ready. Set the search in the panel and press Start.');
})();
