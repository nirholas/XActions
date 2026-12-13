// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 💼 Hiring Board
 * ============================================================
 *
 * @name        hiringBoard.js
 * @description Collect job posts from searches like #hiring or "we're hiring" plus a role, pull out the role,
 *              company, location or remote, salary and links, and export a CSV or HTML job board.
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
 * 4. In the panel, list the roles you want (comma separated), for example
 *    "frontend engineer, product designer", tick Remote only if you like,
 *    and press Start. One search runs per role.
 * 5. Export CSV (spreadsheet), HTML (a job board page you can open or share)
 *    or JSON.
 *
 * Extraction is pattern based, so check each row: the company is the account
 * named in "@acme is hiring" / "join @acme", or the poster when they write
 * "we're hiring"; location comes from "📍", "Location:", "based in" and
 * remote / hybrid / on-site words; the job link prefers known job boards
 * (Greenhouse, Lever, Ashby, Workable, careers pages).
 *
 * This script only reads. It never replies, likes or follows.
 *
 * Console API: window.XActions.hiringBoard
 *   .start() .stop() .jobs() .export('csv'|'html'|'json') .clear()
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * roles              roles to search for (empty = any hiring post)
 * hiringTerms        terms that mark a hiring post, joined with OR
 * remoteOnly         keep only posts that say remote
 * sinceDays          only posts from the last N days (0 = no limit)
 * lang               language filter ('' = any)
 * excludeWords       drop posts with these (job seekers, spam)
 * maxScrollsPerQuery scrolls per search before moving on
 * scrollDelay        ms to wait after each scroll
 * bouncePath         quiet in-app page visited between searches
 */
(() => {
  'use strict';

  const CONFIG = {
    roles: ['frontend engineer'],         // roles to search
    hiringTerms: ['#hiring', "we're hiring", 'we are hiring', 'is hiring', 'join our team'],
    remoteOnly: false,                    // remote roles only
    sinceDays: 30,                        // 0 = no limit
    lang: '',                             // '' for any language
    excludeWords: ['open to work', '#opentowork', 'looking for work', 'looking for a job', 'hire me', 'my resume'],
    maxScrollsPerQuery: 12,               // scrolls per search
    scrollDelay: 2200,                    // ms after each scroll
    bouncePath: '/settings',              // neutral page between searches
  };

  const ID = 'hiringBoard';
  const LS_ITEMS = 'xactions.hiringBoard.items';
  const LS_SETTINGS = 'xactions.hiringBoard.settings';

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

  function escapeHtml(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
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

  function safeHttpUrl(u) {
    try {
      const url = new URL(u);
      return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : '';
    } catch (e) {
      return '';
    }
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

  function parseTweet(raw) {
    const legacy = raw.legacy || {};
    const author = userFromResult(raw.core && raw.core.user_results);
    const note = raw.note_tweet && raw.note_tweet.note_tweet_results && raw.note_tweet.note_tweet_results.result;
    let text = (note && note.text) || legacy.full_text || '';
    const urlEntities = [].concat(
      (legacy.entities && legacy.entities.urls) || [],
      (note && note.entity_set && note.entity_set.urls) || []
    );
    for (const u of urlEntities) if (u.url) text = text.split(u.url).join(u.expanded_url || u.display_url || u.url);
    const media = (legacy.extended_entities && legacy.extended_entities.media) || (legacy.entities && legacy.entities.media) || [];
    for (const m of media) if (m.url) text = text.split(m.url).join('');
    const links = [];
    for (const u of urlEntities) if (u.expanded_url && !links.includes(u.expanded_url)) links.push(u.expanded_url);
    const card = raw.card && raw.card.legacy;
    if (card && Array.isArray(card.binding_values)) {
      const v = card.binding_values.find((b) => b.key === 'card_url');
      if (v && v.value && v.value.string_value && !/^https?:\/\/t\.co\//.test(v.value.string_value)) links.push(v.value.string_value);
    }
    return {
      id: raw.rest_id,
      url: `https://x.com/${author.handle || 'i'}/status/${raw.rest_id}`,
      author,
      text: decodeEntities(text).trim(),
      createdAt: legacy.created_at ? new Date(legacy.created_at).toISOString() : null,
      isRepost: !!legacy.retweeted_status_result,
      mentions: ((legacy.entities && legacy.entities.user_mentions) || []).map((m) => m.screen_name),
      links,
      likes: legacy.favorite_count || 0,
    };
  }

  // ---------------------------------------------------------------
  // Extraction (pure)
  // ---------------------------------------------------------------
  const ROLE_NOUNS = 'engineer|developer|dev|designer|manager|scientist|analyst|marketer|writer|lead|intern|recruiter|architect|specialist|director|researcher|editor|associate|consultant|advocate|devrel|operator|strategist|producer|coordinator|administrator|accountant|copywriter|illustrator|animator|technician|head of [a-z]+';
  const ROLE_RE = new RegExp(
    `\\b(?:hiring|looking for|seeking|need|needs|open role(?: for)?|role:|position:)\\s*:?\\s*(?:an?\\s+|our\\s+(?:first|next|new)\\s+|a\\s+few\\s+|\\d+\\s+)?` +
    `((?:(?:senior|sr\\.?|junior|jr\\.?|lead|staff|principal|founding|mid-level|full[- ]time|part[- ]time|remote|contract)\\s+)*` +
    `(?:[a-z0-9+#./-]+\\s+){0,3}?(?:${ROLE_NOUNS})s?)\\b`, 'i');

  function extractRole(text, roles) {
    const lower = text.toLowerCase();
    for (const r of roles || []) if (r && lower.includes(r.toLowerCase())) return r;
    const m = text.match(ROLE_RE);
    if (m) return m[1].replace(/\s+/g, ' ').trim();
    return '';
  }

  function extractCompany(t) {
    const text = t.text;
    const patterns = [
      /@([A-Za-z0-9_]{1,15})\s+(?:is|are)\s+hiring/i,
      /\bhiring\s+(?:at|for)\s+@([A-Za-z0-9_]{1,15})/i,
      /\b(?:join|joining)\s+(?:us\s+at\s+|the\s+team\s+at\s+)?@([A-Za-z0-9_]{1,15})/i,
      /\b(?:at|@)\s*@([A-Za-z0-9_]{1,15})\b/i,
    ];
    for (const re of patterns) {
      const m = text.match(re);
      if (m) return { company: m[1], source: 'mention' };
    }
    if (/\b(we'?re|we are|our team is)\s+hiring\b|\bjoin our team\b/i.test(text)) return { company: t.author.handle, source: 'author' };
    if (t.mentions && t.mentions.length) return { company: t.mentions[0], source: 'first mention' };
    return { company: t.author.handle, source: 'author' };
  }

  function extractLocation(text) {
    let workMode = '';
    if (/\b(fully remote|remote[- ]first|remote[- ]friendly|100% remote|work from anywhere|wfh)\b/i.test(text) || /\bremote\b/i.test(text)) workMode = 'remote';
    if (/\bhybrid\b/i.test(text)) workMode = workMode ? `${workMode}, hybrid` : 'hybrid';
    if (/\b(on-?site|in[- ]office|in person|in-person)\b/i.test(text)) workMode = workMode ? `${workMode}, on-site` : 'on-site';
    let place = '';
    const pin = text.match(/📍\s*([^\n|•·]{2,50})/u);
    const labeled = text.match(/\b(?:location|based in|located in|office in)\s*[:-]?\s*([A-Z][^\n|•·.;!?]{1,50})/);
    const paren = text.match(/\((?:remote|hybrid|on-?site)?\s*[-/,]?\s*([A-Z][a-zA-Z .]+(?:,\s*[A-Z][a-zA-Z .]+)?)\)/);
    if (pin) place = pin[1];
    else if (labeled) place = labeled[1];
    else if (paren && !/^(Remote|Hybrid)$/i.test(paren[1].trim())) place = paren[1];
    place = place.replace(/\s+/g, ' ').replace(/[,\s]+$/, '').trim().slice(0, 60);
    return { workMode, place };
  }

  const JOB_HOST = /(greenhouse\.io|lever\.co|ashbyhq\.com|workable\.com|bamboohr\.com|smartrecruiters\.com|recruitee\.com|breezy\.hr|jobvite\.com|wellfound\.com|angel\.co|ycombinator\.com\/companies|workatastartup\.com|myworkdayjobs\.com|teamtailor\.com|personio\.|join\.com|notion\.site|linkedin\.com\/jobs)/i;
  const JOB_PATH = /(^|[./])(jobs?|careers?)([./]|$)/i;

  function extractLinks(links) {
    const outside = (links || []).filter((u) => safeHttpUrl(u) && !/^https?:\/\/(www\.|mobile\.)?(x|twitter)\.com\//i.test(u));
    let jobLink = outside.find((u) => JOB_HOST.test(u));
    if (!jobLink) {
      jobLink = outside.find((u) => {
        try { const p = new URL(u); return JOB_PATH.test(p.hostname) || JOB_PATH.test(p.pathname); } catch (e) { return false; }
      });
    }
    return { jobLink: jobLink || outside[0] || '', links: outside };
  }

  function extractSalary(text) {
    const m = text.match(/(?:[$€£]\s?\d{2,3}(?:[.,]\d{3})*\s?[kK]?(?:\s?(?:-|to|\u2013)\s?[$€£]?\s?\d{2,3}(?:[.,]\d{3})*\s?[kK]?)?)|(?:\d{2,3}\s?[kK]\s?(?:-|to)\s?\d{2,3}\s?[kK]\s?(?:USD|EUR|GBP)?)/);
    return m ? m[0].replace(/\s+/g, ' ').trim() : '';
  }

  const HIRING_SIGNAL = /\bhiring\b|\bjoin (our|the|my) team\b|\bopen (role|position)s?\b|\bjob opening\b|\bwe'?re looking for\b|\bapply (here|now|below)\b/i;

  /** @returns {object|null} a job row, or null when the post is not a job post */
  function toJob(t, c) {
    const lower = t.text.toLowerCase();
    if (t.isRepost) return null;
    if (!HIRING_SIGNAL.test(t.text)) return null;
    if ((c.excludeWords || []).some((w) => w && lower.includes(w.toLowerCase()))) return null;
    const loc = extractLocation(t.text);
    if (c.remoteOnly && !/remote/.test(loc.workMode)) return null;
    const company = extractCompany(t);
    const links = extractLinks(t.links);
    return {
      id: t.id,
      role: extractRole(t.text, c.roles),
      company: company.company,
      companySource: company.source,
      workMode: loc.workMode,
      location: loc.place,
      salary: extractSalary(t.text),
      jobLink: links.jobLink,
      links: links.links,
      postedBy: t.author.handle,
      postedByName: t.author.name,
      text: t.text,
      url: t.url,
      createdAt: t.createdAt,
      likes: t.likes,
    };
  }

  function normText(s) {
    return String(s || '').toLowerCase().replace(/https?:\/\/\S+/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().slice(0, 160);
  }

  // ---------------------------------------------------------------
  // State
  // ---------------------------------------------------------------
  const settings = Object.assign({
    roles: CONFIG.roles.slice(),
    remoteOnly: CONFIG.remoteOnly,
    sinceDays: CONFIG.sinceDays,
  }, readJson(LS_SETTINGS, {}));
  const store = new Map(readJson(LS_ITEMS, []).map((t) => [t.id, t]));
  const run = { active: false, rateLimited: false };

  function currentConfig() {
    return Object.assign({}, CONFIG, settings);
  }

  function jobs() {
    const c = currentConfig();
    const seenText = new Set();
    const out = [];
    const sorted = Array.from(store.values()).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    for (const t of sorted) {
      const job = toJob(t, c);
      if (!job) continue;
      const key = normText(t.text);
      if (seenText.has(key)) continue;
      seenText.add(key);
      out.push(job);
    }
    return out;
  }

  function persist() {
    const list = Array.from(store.values()).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, 3000);
    writeJson(LS_ITEMS, list);
  }

  function ingest(nodes) {
    let added = 0;
    for (const node of nodes) {
      let t;
      try { t = parseTweet(node); } catch (e) { continue; }
      if (!t.id || !t.text || store.has(t.id)) continue;
      store.set(t.id, t);
      added++;
    }
    return added;
  }

  // ---------------------------------------------------------------
  // Search engine
  // ---------------------------------------------------------------
  function buildQueries(c, now) {
    const terms = c.hiringTerms.map((s) => String(s).replace(/["()]/g, '').trim()).filter(Boolean)
      .map((s) => (s.startsWith('#') && !s.includes(' ') ? s : `"${s}"`));
    const tail = [
      c.sinceDays > 0 ? `since:${new Date((now || Date.now()) - c.sinceDays * 86400000).toISOString().slice(0, 10)}` : '',
      c.lang ? `lang:${c.lang}` : '',
      c.remoteOnly ? 'remote' : '',
      '-filter:retweets',
    ].filter(Boolean).join(' ');
    const head = `(${terms.join(' OR ')})`;
    const roles = c.roles.map((r) => String(r).replace(/["()]/g, '').trim()).filter(Boolean);
    if (!roles.length) return [{ role: '', q: `${head} ${tail}`.trim() }];
    return roles.map((r) => ({ role: r, q: `${head} ${r.includes(' ') ? `"${r}"` : r} ${tail}`.trim() }));
  }

  async function scrapeSearch(q) {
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
      added += ingest(nodes);
    };
    tap.listeners.add(listener);
    try {
      if (location.pathname === '/search') { spaNavigate(c.bouncePath); await sleep(900); }
      spaNavigate(`/search?q=${encodeURIComponent(q)}&src=typed_query&f=live`);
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
    return { added, limited };
  }

  async function start() {
    if (run.active) return;
    readPanel();
    const queries = buildQueries(currentConfig());
    run.active = true;
    run.rateLimited = false;
    installTap();
    setStatus('Running');
    const startPath = location.pathname + location.search;
    try {
      for (let i = 0; i < queries.length && run.active; i++) {
        log(`Search ${i + 1}/${queries.length}: ${queries[i].q}`);
        const r = await scrapeSearch(queries[i].q);
        persist();
        renderResults();
        log(`  ${r.added} new posts, ${jobs().length} job posts so far.`);
        if (r.limited) {
          run.rateLimited = true;
          log('X is rate limiting searches. Stopped. Wait 10 to 15 minutes, then press Start again.');
          break;
        }
        if (i < queries.length - 1) await sleep(2500 + Math.random() * 2500);
      }
    } finally {
      run.active = false;
      removeTap();
      setStatus(run.rateLimited ? 'Stopped (rate limited)' : 'Done');
      if (startPath !== location.pathname + location.search) spaNavigate(startPath);
    }
    console.log(`💼 Hiring Board: ${jobs().length} job posts. window.XActions.hiringBoard.export('html')`);
  }

  function stop() {
    run.active = false;
    log('Stopping after the current scroll.');
  }

  function buildHtml(list) {
    const rows = list.map((j) => {
      const job = safeHttpUrl(j.jobLink);
      const post = safeHttpUrl(j.url);
      return `<article class="job">
  <h2>${escapeHtml(j.role || 'Role not stated')}</h2>
  <div class="meta"><b>@${escapeHtml(j.company)}</b>${j.workMode ? ` · ${escapeHtml(j.workMode)}` : ''}${j.location ? ` · ${escapeHtml(j.location)}` : ''}${j.salary ? ` · ${escapeHtml(j.salary)}` : ''}</div>
  <p>${escapeHtml(j.text).replace(/\n/g, '<br>')}</p>
  <div class="links">${job ? `<a href="${escapeHtml(job)}" rel="noopener noreferrer nofollow" target="_blank">Apply / details</a> · ` : ''}${post ? `<a href="${escapeHtml(post)}" rel="noopener noreferrer nofollow" target="_blank">Post by @${escapeHtml(j.postedBy)}</a>` : ''} · ${escapeHtml((j.createdAt || '').slice(0, 10))}</div>
</article>`;
    }).join('\n');
    return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Job board from X, ${escapeHtml(today())}</title>
<style>
body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;max-width:860px;margin:2rem auto;padding:0 1rem;color:#0f1419;background:#f7f9f9}
h1{font-size:1.6rem}.job{background:#fff;border:1px solid #cfd9de;border-radius:12px;padding:1rem 1.2rem;margin:1rem 0}
.job h2{margin:0 0 .3rem;font-size:1.15rem}.meta{color:#536471;margin-bottom:.5rem}.links{font-size:.9rem;color:#536471}
a{color:#1d9bf0}p{white-space:normal;line-height:1.45}
</style></head><body>
<h1>Job board: ${list.length} posts</h1>
<p>Collected from X on ${escapeHtml(new Date().toISOString())}. Fields are extracted by pattern, so check each post.</p>
${rows}
</body></html>`;
  }

  function exportData(format) {
    const list = jobs();
    if (format === 'json') {
      download(JSON.stringify({ exportedAt: new Date().toISOString(), queries: buildQueries(currentConfig()), jobs: list }, null, 2), 'json', 'application/json');
    } else if (format === 'html') {
      download(buildHtml(list), 'html', 'text/html');
    } else {
      const rows = list.map((j) => [j.role, j.company, j.companySource, j.workMode, j.location, j.salary, j.jobLink,
        j.links.join(' '), j.postedBy, j.text, j.url, j.createdAt || '']);
      download(toCsv(['role', 'company_handle', 'company_source', 'work_mode', 'location', 'salary', 'job_link',
        'all_links', 'posted_by', 'text', 'post_url', 'created_at'], rows), 'csv', 'text/csv');
    }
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
    input[type=text], input[type=number] { width: 100%; padding: 5px 7px; border-radius: 6px; border: 1px solid #38444d; background: #0b0f14; color: #e7e9ea; font: inherit; margin-top: 2px; }
    .row { display: flex; gap: 6px; flex-wrap: wrap; margin: 8px 0; }
    button { font: inherit; padding: 5px 10px; border-radius: 999px; border: 1px solid #38444d; background: transparent; color: inherit; cursor: pointer; }
    button.primary { background: #1d9bf0; border-color: #1d9bf0; color: #fff; }
    .status { color: #8b98a5; }
    .log { background: #0b0f14; border-radius: 8px; padding: 6px; height: 80px; overflow-y: auto; font: 11px ui-monospace, Menlo, monospace; white-space: pre-wrap; color: #8b98a5; }
    .job { border-top: 1px solid #38444d; padding: 6px 0; }
    .job a { color: #1d9bf0; text-decoration: none; }
    .meta { color: #8b98a5; }
    .min .body { display: none; }
  `;

  function buildPanel() {
    host = document.createElement('div');
    host.id = 'xactions-hiring-board';
    host.style.cssText = 'position:fixed;z-index:2147483000;top:0;left:0;';
    const root = host.attachShadow({ mode: 'open' });
    root.appendChild(el('style', { text: CSS }));
    ui.roles = el('input', { type: 'text' });
    ui.roles.value = settings.roles.join(', ');
    ui.remote = el('input', { type: 'checkbox' });
    ui.remote.checked = settings.remoteOnly;
    ui.since = el('input', { type: 'number', min: '0' });
    ui.since.value = String(settings.sinceDays);
    ui.status = el('span', { class: 'status', text: 'Idle' });
    ui.log = el('div', { class: 'log' });
    ui.results = el('div');
    const head = el('div', { class: 'head' }, [
      el('b', { text: '💼 Hiring Board' }), ui.status,
      el('button', { text: '_', title: 'Minimize', onclick: () => ui.panel.classList.toggle('min') }),
      el('button', { text: 'x', title: 'Close', onclick: destroy }),
    ]);
    ui.panel = el('div', { class: 'panel' }, [head, el('div', { class: 'body' }, [
      el('label', null, ['Roles (comma separated, empty = any)', ui.roles]),
      el('label', null, [ui.remote, ' Remote only']),
      el('label', null, ['Last N days (0 = any)', ui.since]),
      el('div', { class: 'row' }, [
        el('button', { class: 'primary', text: 'Start', onclick: start }),
        el('button', { text: 'Stop', onclick: stop }),
        el('button', { text: 'Export CSV', onclick: () => exportData('csv') }),
        el('button', { text: 'Export HTML', onclick: () => exportData('html') }),
        el('button', { text: 'Export JSON', onclick: () => exportData('json') }),
        el('button', { text: 'Clear', onclick: clear }),
      ]),
      ui.log,
      ui.results,
    ])]);
    root.appendChild(ui.panel);
    makeDraggable(head, ui.panel);
    document.documentElement.appendChild(host);
    ui.remote.addEventListener('change', () => { readPanel(); renderResults(); });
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
    if (!ui.roles) return;
    settings.roles = splitList(ui.roles.value);
    settings.remoteOnly = ui.remote.checked;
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
    ui.results.textContent = '';
    const list = jobs();
    ui.results.appendChild(el('div', { class: 'status', text: `${list.length} job posts (newest 25 shown)` }));
    for (const j of list.slice(0, 25)) {
      const meta = [`@${j.company}`, j.workMode, j.location, j.salary].filter(Boolean).join(' · ');
      ui.results.appendChild(el('div', { class: 'job' }, [
        el('b', { text: j.role || 'Role not stated' }),
        el('div', { class: 'meta', text: meta }),
        el('a', { href: j.url, target: '_blank', rel: 'noopener noreferrer', text: 'Open post' }),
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
    jobs,
    data: jobs,
    export: exportData,
    _test: { toJob, extractRole, extractCompany, extractLocation, extractLinks, extractSalary, buildQueries, buildHtml, parseTweet, csvCell },
  };

  buildPanel();
  renderResults();
  console.log('💼 Hiring Board ready. Set roles in the panel and press Start.');
})();
