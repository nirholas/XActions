// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🎯 Lead Finder
 * ============================================================
 *
 * @name        leadFinder.js
 * @description Search X for buying-intent posts in your niche ("can anyone recommend", "alternatives to"),
 *              score how strong the intent is, drop duplicates and export a lead list.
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
 * 4. In the panel, fill in your niche terms and competitors (comma separated),
 *    then press Start. The script builds the searches, opens each one inside X,
 *    scrolls, and reads the posts from X's own responses.
 * 5. Press "Export CSV" or "Export JSON" for the lead list
 *    (author, text, link, time, score, why it scored).
 *
 * This script only reads. It never replies, likes, follows or sends DMs:
 * open the links yourself and decide how to respond.
 *
 * Console API: window.XActions.leadFinder
 *   .start() .stop() .leads() .queries() .export('csv'|'json') .clear()
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * niche              what you offer, as people would name it ('crm', 'email tool')
 * competitors        products people leave; each gets an "alternatives to X" search
 * intentPhrases      phrases that signal someone is shopping
 * extraPhrases       more phrases of your own, added to intentPhrases
 * lang               language filter for the search ('' = any)
 * sinceDays          only posts from the last N days (0 = no limit)
 * includeReplies     keep posts that are replies
 * minScore           drop leads scoring below this
 * minFollowers       drop authors with fewer followers than this
 * excludeHandles     never list these accounts (your team, competitors' accounts)
 * maxScrollsPerQuery scrolls per search before moving on
 * scrollDelay        ms to wait after each scroll
 * searchTab          'live' (Latest) or 'top'
 * bouncePath         quiet in-app page visited between searches
 */
(() => {
  'use strict';

  const CONFIG = {
    niche: ['crm'],                       // your category, as buyers say it
    competitors: [],                      // e.g. ['HubSpot', 'Pipedrive']
    intentPhrases: [
      'can anyone recommend',
      'any recommendations for',
      'looking for a',
      'need a tool for',
      'what do you use for',
      'anyone know a good',
      'suggestions for a',
    ],
    extraPhrases: [],                     // your own phrases
    lang: 'en',                           // '' for any language
    sinceDays: 14,                        // 0 = no limit
    includeReplies: true,                 // keep replies
    minScore: 4,                          // minimum intent score
    minFollowers: 0,                      // minimum author followers
    excludeHandles: [],                   // accounts to skip
    maxScrollsPerQuery: 12,               // scrolls per search
    scrollDelay: 2200,                    // ms after each scroll
    searchTab: 'live',                    // 'live' | 'top'
    bouncePath: '/settings',              // neutral page between searches
  };

  const ID = 'leadFinder';
  const LS_LEADS = 'xactions.leadFinder.leads';
  const LS_SETTINGS = 'xactions.leadFinder.settings';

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
    return String(s || '').split(',').map((x) => x.trim()).filter(Boolean);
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
    if (!u || !u.rest_id) return { id: '', handle: '', name: '', verified: false, followers: null, bio: '' };
    const legacy = u.legacy || {};
    const core = u.core || {};
    const counts = u.relationship_counts || {};
    return {
      id: u.rest_id,
      handle: core.screen_name || legacy.screen_name || '',
      name: core.name || legacy.name || '',
      verified: !!(u.is_blue_verified || (u.verification && u.verification.verified) || legacy.verified),
      followers: num(legacy.followers_count, counts.followers),
      bio: (u.profile_bio && u.profile_bio.description) || legacy.description || '',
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
      isRepost: !!legacy.retweeted_status_result,
      hashtags: ((legacy.entities && legacy.entities.hashtags) || []).length,
      likes: legacy.favorite_count || 0,
      replies: legacy.reply_count || 0,
    };
  }

  // ---------------------------------------------------------------
  // Queries and scoring (pure)
  // ---------------------------------------------------------------
  const noQuotes = (s) => String(s || '').replace(/["()]/g, ' ').replace(/\s+/g, ' ').trim();
  const quoted = (s) => `"${noQuotes(s)}"`;

  function dateDaysAgo(days, now) {
    return new Date((now || Date.now()) - days * 86400000).toISOString().slice(0, 10);
  }

  /** Split OR groups so no single search gets longer than X accepts. */
  function chunkOr(terms, maxLen) {
    const groups = [];
    let cur = [];
    for (const t of terms) {
      const next = cur.concat(t).join(' OR ');
      if (cur.length && next.length > maxLen) { groups.push(cur); cur = [t]; } else cur.push(t);
    }
    if (cur.length) groups.push(cur);
    return groups;
  }

  function buildQueries(c, now) {
    const tail = [
      c.lang ? `lang:${noQuotes(c.lang)}` : '',
      c.sinceDays > 0 ? `since:${dateDaysAgo(c.sinceDays, now)}` : '',
      '-filter:retweets',
      c.includeReplies ? '' : '-filter:replies',
    ].filter(Boolean).join(' ');
    const phrases = [...c.intentPhrases, ...(c.extraPhrases || [])].map(noQuotes).filter(Boolean).map(quoted);
    const out = [];
    for (const raw of c.niche) {
      const term = noQuotes(raw);
      if (!term) continue;
      const termQ = term.includes(' ') ? quoted(term) : term;
      for (const group of chunkOr(phrases, 320)) {
        out.push({ kind: 'intent', term, q: `(${group.join(' OR ')}) ${termQ} ${tail}`.trim() });
      }
    }
    for (const raw of c.competitors) {
      const comp = noQuotes(raw);
      if (!comp) continue;
      const forms = [`alternative to ${comp}`, `alternatives to ${comp}`, `switching from ${comp}`,
        `replacement for ${comp}`, `instead of ${comp}`, `${comp} alternative`].map(quoted);
      out.push({ kind: 'competitor', term: comp, q: `(${forms.join(' OR ')}) ${tail}`.trim() });
    }
    return out;
  }

  const STRONG = [
    /\bcan (anyone|someone|you( all)?|y'?all) recommend\b/,
    /\bany (good )?recommendations?\b/,
    /\b(i'?m|we'?re|i am|we are|currently|still)? ?looking for (a|an|some|recommendations)\b/,
    /\bneed (a|an|some) (good |new |better |simple |cheap )?(tool|app|service|platform|software|solution|vendor|agency|provider)\b/,
    /\balternatives? (to|for)\b/,
    /\bswitch(ing)? (away )?from\b/,
    /\breplacement for\b/,
    /\bwhat (do|does|should) (you|people|i|we|everyone) use for\b/,
    /\banyone (know|knows|use|using|tried) (a|an|of|any)\b/,
    /\bsuggestions? (for|on)\b/,
    /\bwhich (one|tool|app|platform)\b.*\bshould (i|we)\b/,
    /\bbest .{1,30} for\b.*\?/,
  ];
  const PAIN = /\b(hate|frustrat\w*|sick of|fed up|too expensive|overpriced|keeps? crashing|broken|terrible|awful|unusable|so slow|cancel(l?ing)?)\b/;
  const PROMO = /\b(we built|i built|i made|we made|check out (my|our)|just launched|launching|dm me|dm us|link in bio|sign up|use code|discount|giveaway|we'?re hiring|is hiring|#hiring|our new|try (it|us) free|free trial)\b/;
  const FIRST_PERSON = /\b(i|i'm|im|we|we're|my|our|me|us)\b/;

  /** @returns {{score: number, reasons: string[]}} */
  function scoreLead(t, ctx) {
    const text = String(t.text || '').toLowerCase();
    const reasons = [];
    let score = 0;
    let strong = 0;
    for (const re of STRONG) if (re.test(text)) strong++;
    if (strong) { score += 3 * Math.min(strong, 2); reasons.push(`intent phrase x${strong}`); }
    if (text.includes('?')) { score += 1; reasons.push('question'); }
    const niche = (ctx.niche || []).map((n) => n.toLowerCase()).filter((n) => text.includes(n));
    if (niche.length) { score += 2; reasons.push(`niche: ${niche[0]}`); }
    const comp = (ctx.competitors || []).map((n) => n.toLowerCase()).filter((n) => text.includes(n));
    if (comp.length) { score += 1; reasons.push(`competitor: ${comp[0]}`); }
    if (PAIN.test(text)) { score += 1; reasons.push('pain'); }
    if (FIRST_PERSON.test(text)) { score += 1; reasons.push('first person'); }
    if (PROMO.test(text)) { score -= 4; reasons.push('looks promotional'); }
    if ((t.hashtags || 0) > 3) { score -= 2; reasons.push('hashtag heavy'); }
    if (text.length < 25) { score -= 1; reasons.push('very short'); }
    if (t.isRepost) { score -= 5; reasons.push('repost'); }
    return { score, reasons };
  }

  function normText(s) {
    return String(s || '').toLowerCase()
      .replace(/https?:\/\/\S+/g, '')
      .replace(/[@#][\w]+/g, '')
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim()
      .slice(0, 140);
  }

  /** Keep the best post per author and drop copy-paste duplicates. */
  function dedupeLeads(list) {
    const byText = new Set();
    const byAuthor = new Map();
    const sorted = list.slice().sort((a, b) => b.score - a.score || String(b.createdAt).localeCompare(String(a.createdAt)));
    for (const lead of sorted) {
      const key = normText(lead.text);
      if (key && byText.has(key)) continue;
      if (key) byText.add(key);
      const who = (lead.author.handle || lead.author.id || '').toLowerCase();
      const prev = byAuthor.get(who);
      if (prev) { prev.otherPosts = (prev.otherPosts || 0) + 1; continue; }
      byAuthor.set(who, lead);
    }
    return Array.from(byAuthor.values());
  }

  // ---------------------------------------------------------------
  // State
  // ---------------------------------------------------------------
  const settings = Object.assign({
    niche: CONFIG.niche.slice(),
    competitors: CONFIG.competitors.slice(),
    sinceDays: CONFIG.sinceDays,
    minScore: CONFIG.minScore,
  }, readJson(LS_SETTINGS, {}));
  const raw = new Map(readJson(LS_LEADS, []).map((l) => [l.id, l]));
  const run = { active: false, query: 0, queries: [], rateLimited: false };

  function currentConfig() {
    return Object.assign({}, CONFIG, settings);
  }

  function leads() {
    const c = currentConfig();
    const exclude = new Set(c.excludeHandles.map((h) => h.replace(/^@/, '').toLowerCase()));
    const kept = Array.from(raw.values()).filter((l) =>
      l.score >= c.minScore &&
      !exclude.has((l.author.handle || '').toLowerCase()) &&
      (c.minFollowers <= 0 || (l.author.followers || 0) >= c.minFollowers) &&
      (c.includeReplies || !l.isReply));
    return dedupeLeads(kept).sort((a, b) => b.score - a.score || String(b.createdAt).localeCompare(String(a.createdAt)));
  }

  function persist() {
    const list = Array.from(raw.values()).sort((a, b) => b.score - a.score).slice(0, 3000);
    writeJson(LS_LEADS, list);
  }

  function ingest(nodes, query) {
    const c = currentConfig();
    let added = 0;
    for (const node of nodes) {
      let t;
      try { t = parseTweet(node); } catch (e) { continue; }
      if (!t.id || raw.has(t.id) || !t.text) continue;
      const s = scoreLead(t, c);
      raw.set(t.id, Object.assign(t, { score: s.score, reasons: s.reasons, queryKind: query.kind, term: query.term, foundAt: new Date().toISOString() }));
      added++;
    }
    return added;
  }

  // ---------------------------------------------------------------
  // Search engine (in-app navigation + tap)
  // ---------------------------------------------------------------
  function searchPath(q, tab) {
    return `/search?q=${encodeURIComponent(q)}&src=typed_query${tab === 'top' ? '' : '&f=' + (tab || 'live')}`;
  }

  async function scrapeSearch(query) {
    const c = currentConfig();
    let added = 0;
    let responses = 0;
    let limited = false;
    const listener = (payload, meta) => {
      if (meta.op !== 'SearchTimeline') return;
      responses++;
      if (meta.status === 429 || hasRateLimitError(payload)) { limited = true; return; }
      const nodes = [];
      collectTweetNodes(payload, nodes);
      added += ingest(nodes, query);
    };
    tap.listeners.add(listener);
    try {
      if (location.pathname === '/search') { spaNavigate(c.bouncePath); await sleep(900); }
      spaNavigate(searchPath(query.q, c.searchTab));
      await waitUntil(() => responses > 0 || limited || !run.active, 15000);
      let stalls = 0;
      for (let i = 0; i < c.maxScrollsPerQuery && run.active && !limited; i++) {
        const before = added;
        const beforeResponses = responses;
        window.scrollTo(0, document.documentElement.scrollHeight);
        await waitUntil(() => responses > beforeResponses || limited || !run.active, c.scrollDelay + 4000);
        await sleep(Math.round(c.scrollDelay * (0.8 + Math.random() * 0.4)));
        if (rateLimitOnPage()) limited = true;
        if (added === before) { if (++stalls >= 3) break; } else stalls = 0;
      }
    } finally {
      tap.listeners.delete(listener);
    }
    return { added, responses, limited };
  }

  async function start() {
    if (run.active) return;
    readPanel();
    const c = currentConfig();
    run.queries = buildQueries(c);
    if (!run.queries.length) { log('Add at least one niche term or competitor.'); return; }
    run.active = true;
    run.rateLimited = false;
    installTap();
    setStatus('Running');
    log(`Running ${run.queries.length} searches.`);
    const startPath = location.pathname + location.search;
    try {
      for (let i = 0; i < run.queries.length && run.active; i++) {
        run.query = i;
        const q = run.queries[i];
        log(`Search ${i + 1}/${run.queries.length}: ${q.q}`);
        const r = await scrapeSearch(q);
        persist();
        renderResults();
        log(`  ${r.added} new posts, ${leads().length} leads so far.`);
        if (r.limited) {
          run.rateLimited = true;
          log('X is rate limiting searches. Stopped. Wait 10 to 15 minutes, then press Start again.');
          break;
        }
        if (i < run.queries.length - 1) await sleep(2500 + Math.random() * 2500);
      }
    } finally {
      run.active = false;
      removeTap();
      setStatus(run.rateLimited ? 'Stopped (rate limited)' : 'Done');
      if (startPath !== location.pathname + location.search) spaNavigate(startPath);
    }
    log(`Done. ${leads().length} leads. Export when ready.`);
    console.log(`🎯 Lead Finder: ${leads().length} leads. window.XActions.leadFinder.export('csv')`);
  }

  function stop() {
    run.active = false;
    log('Stopping after the current scroll.');
  }

  function exportData(format) {
    const list = leads();
    if (format === 'json') {
      download(JSON.stringify({ exportedAt: new Date().toISOString(), queries: buildQueries(currentConfig()), leads: list }, null, 2), 'json', 'application/json');
      return;
    }
    const rows = list.map((l) => [
      l.score, l.author.handle, l.author.name, l.author.followers === null ? '' : l.author.followers,
      l.text, l.url, l.createdAt || '', l.queryKind, l.term, (l.reasons || []).join('; '), l.otherPosts || 0,
    ]);
    download(toCsv(['score', 'author_handle', 'author_name', 'author_followers', 'text', 'url', 'created_at',
      'query_kind', 'term', 'reasons', 'other_posts_by_author'], rows), 'csv', 'text/csv');
  }

  function clear() {
    raw.clear();
    persist();
    renderResults();
    log('Cleared stored leads.');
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
    .panel { position: fixed; top: 70px; right: 20px; width: 400px; max-height: 80vh; display: flex; flex-direction: column; background: #15202b; color: #e7e9ea; border: 1px solid #38444d; border-radius: 14px; font: 13px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; box-shadow: 0 8px 28px rgba(0,0,0,.45); }
    .head { display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-bottom: 1px solid #38444d; cursor: move; }
    .head b { flex: 1; }
    .body { padding: 10px 12px; overflow-y: auto; }
    label { display: block; margin-bottom: 6px; color: #8b98a5; }
    input { width: 100%; padding: 5px 7px; border-radius: 6px; border: 1px solid #38444d; background: #0b0f14; color: #e7e9ea; font: inherit; margin-top: 2px; }
    .row { display: flex; gap: 6px; flex-wrap: wrap; margin: 8px 0; }
    button { font: inherit; padding: 5px 10px; border-radius: 999px; border: 1px solid #38444d; background: transparent; color: inherit; cursor: pointer; }
    button.primary { background: #1d9bf0; border-color: #1d9bf0; color: #fff; }
    .status { color: #8b98a5; }
    .log { background: #0b0f14; border-radius: 8px; padding: 6px; height: 90px; overflow-y: auto; font: 11px ui-monospace, Menlo, monospace; white-space: pre-wrap; color: #8b98a5; }
    .lead { border-top: 1px solid #38444d; padding: 6px 0; }
    .lead a { color: #1d9bf0; text-decoration: none; }
    .score { display: inline-block; min-width: 26px; text-align: center; background: #1d9bf033; border-radius: 6px; margin-right: 6px; }
    .min .body { display: none; }
  `;

  function buildPanel() {
    host = document.createElement('div');
    host.id = 'xactions-lead-finder';
    host.style.cssText = 'position:fixed;z-index:2147483000;top:0;left:0;';
    const root = host.attachShadow({ mode: 'open' });
    root.appendChild(el('style', { text: CSS }));
    ui.niche = el('input', { type: 'text' });
    ui.niche.value = settings.niche.join(', ');
    ui.comp = el('input', { type: 'text' });
    ui.comp.value = settings.competitors.join(', ');
    ui.since = el('input', { type: 'number', min: '0' });
    ui.since.value = String(settings.sinceDays);
    ui.minScore = el('input', { type: 'number' });
    ui.minScore.value = String(settings.minScore);
    ui.status = el('span', { class: 'status', text: 'Idle' });
    ui.log = el('div', { class: 'log' });
    ui.results = el('div');
    const head = el('div', { class: 'head' }, [
      el('b', { text: '🎯 Lead Finder' }), ui.status,
      el('button', { text: '_', title: 'Minimize', onclick: () => ui.panel.classList.toggle('min') }),
      el('button', { text: 'x', title: 'Close', onclick: destroy }),
    ]);
    ui.panel = el('div', { class: 'panel' }, [head, el('div', { class: 'body' }, [
      el('label', null, ['Niche terms (comma separated)', ui.niche]),
      el('label', null, ['Competitors (comma separated)', ui.comp]),
      el('label', null, ['Last N days (0 = any)', ui.since]),
      el('label', null, ['Minimum score', ui.minScore]),
      el('div', { class: 'row' }, [
        el('button', { class: 'primary', text: 'Start', onclick: start }),
        el('button', { text: 'Stop', onclick: stop }),
        el('button', { text: 'Export CSV', onclick: () => exportData('csv') }),
        el('button', { text: 'Export JSON', onclick: () => exportData('json') }),
        el('button', { text: 'Clear', onclick: clear }),
      ]),
      ui.log,
      ui.results,
    ])]);
    root.appendChild(ui.panel);
    makeDraggable(head, ui.panel);
    document.documentElement.appendChild(host);
    ui.minScore.addEventListener('change', () => { readPanel(); renderResults(); });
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
    if (!ui.niche) return;
    settings.niche = splitList(ui.niche.value);
    settings.competitors = splitList(ui.comp.value);
    settings.sinceDays = Math.max(0, parseInt(ui.since.value, 10) || 0);
    settings.minScore = parseInt(ui.minScore.value, 10) || 0;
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
    ui.results.textContent = '';
    const list = leads();
    ui.results.appendChild(el('div', { class: 'status', text: `${list.length} leads (top 25 shown)` }));
    for (const l of list.slice(0, 25)) {
      const link = el('a', { href: l.url, target: '_blank', rel: 'noopener noreferrer', text: `@${l.author.handle}` });
      ui.results.appendChild(el('div', { class: 'lead' }, [
        el('span', { class: 'score', text: String(l.score) }), link,
        el('div', { text: l.text.slice(0, 220) }),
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
    start, stop, destroy, clear,
    leads,
    data: leads,
    queries: () => buildQueries(currentConfig()),
    export: exportData,
    _test: { buildQueries, scoreLead, dedupeLeads, chunkOr, csvCell, parseTweet },
  };

  buildPanel();
  renderResults();
  console.log('🎯 Lead Finder ready. Fill in the panel and press Start (or window.XActions.leadFinder.start()).');
})();
