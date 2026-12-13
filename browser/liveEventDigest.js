// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🗞️ Live Event Digest
 * ============================================================
 *
 * @name        liveEventDigest.js
 * @description For an event hashtag, group posts by hour, pick the top posts of each hour by engagement
 *              and the most active accounts, and export the digest as Markdown, HTML or JSON.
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
 * 4. In the panel, type the hashtag and how many hours back to cover, then
 *    press Start. The script opens the Latest tab of the search inside X and
 *    scrolls back until it reaches that time, then (optionally) reads the Top
 *    tab too, which carries the most engaged posts with fresher counts.
 * 5. Export Markdown or HTML for a ready-to-share recap, or JSON for the data.
 *    You can run it again later: new posts are merged in.
 *
 * Engagement = likes + 2 x reposts + 2 x quotes + 1.5 x replies + bookmarks.
 * Counts come from X's own responses, so they are exact at the time read.
 *
 * This script only reads. It never likes, reposts or replies.
 *
 * Console API: window.XActions.liveEventDigest
 *   .start() .stop() .digest() .export('md'|'html'|'json') .clear()
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * hashtag         event hashtag or any search query
 * hoursBack       how far back to read
 * topPerHour      top posts listed for each hour
 * topAccounts     most active accounts listed
 * includeTopTab   also read the Top tab after Latest
 * includeReplies  count replies as posts
 * timezone        'local' or 'utc' for the hour buckets
 * maxScrolls      safety cap on scrolls through Latest
 * topTabScrolls   scrolls through the Top tab
 * scrollDelay     ms to wait after each scroll
 * bouncePath      quiet in-app page visited between searches
 */
(() => {
  'use strict';

  const CONFIG = {
    hashtag: '#YourEvent',                // event hashtag or query
    hoursBack: 24,                        // hours to cover
    topPerHour: 3,                        // top posts per hour
    topAccounts: 10,                      // most active accounts
    includeTopTab: true,                  // also read the Top tab
    includeReplies: false,                // count replies
    timezone: 'local',                    // 'local' | 'utc'
    maxScrolls: 120,                      // cap on Latest scrolls
    topTabScrolls: 15,                    // scrolls through Top
    scrollDelay: 2000,                    // ms after each scroll
    bouncePath: '/settings',              // neutral page between searches
  };

  const ID = 'liveEventDigest';
  const LS_ITEMS = 'xactions.liveEventDigest.items';
  const LS_SETTINGS = 'xactions.liveEventDigest.settings';

  window.XActions = window.XActions || {};
  if (window.XActions[ID] && typeof window.XActions[ID].destroy === 'function') {
    try { window.XActions[ID].destroy(); } catch (e) { /* old instance already gone */ }
  }

  // ---------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const today = () => new Date().toISOString().slice(0, 10);
  const pad = (n) => String(n).padStart(2, '0');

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

  /** Text safe to drop into Markdown: no raw HTML, no accidental headings or lists. */
  function mdText(s) {
    return String(s || '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/([\\`*_[\]|])/g, '\\$1')
      .replace(/\n+/g, ' ');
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
      isRepost: !!legacy.retweeted_status_result,
      hasMedia: !!((legacy.extended_entities && legacy.extended_entities.media) || []).length,
      metrics: {
        likes: legacy.favorite_count || 0,
        reposts: legacy.retweet_count || 0,
        replies: legacy.reply_count || 0,
        quotes: legacy.quote_count || 0,
        bookmarks: legacy.bookmark_count || 0,
        views: raw.views && raw.views.count ? parseInt(raw.views.count, 10) || 0 : 0,
      },
      readAt: new Date().toISOString(),
    };
  }

  // ---------------------------------------------------------------
  // Digest (pure)
  // ---------------------------------------------------------------
  function engagement(m) {
    return (m.likes || 0) + 2 * (m.reposts || 0) + 2 * (m.quotes || 0) + 1.5 * (m.replies || 0) + (m.bookmarks || 0);
  }

  /** "2026-12-13 14:00" for the hour the post falls in. */
  function hourKey(iso, tz) {
    const d = new Date(iso);
    if (tz === 'utc') return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:00`;
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:00`;
  }

  function buildDigest(posts, c, now) {
    const since = (now || Date.now()) - c.hoursBack * 3600000;
    const kept = posts.filter((p) => p.createdAt && Date.parse(p.createdAt) >= since && !p.isRepost && (c.includeReplies || !p.isReply));
    const hours = new Map();
    const accounts = new Map();
    for (const p of kept) {
      const key = hourKey(p.createdAt, c.timezone);
      if (!hours.has(key)) hours.set(key, []);
      hours.get(key).push(p);
      const who = p.author.handle || p.author.id;
      const a = accounts.get(who) || { handle: p.author.handle, name: p.author.name, followers: p.author.followers, posts: 0, engagement: 0 };
      a.posts++;
      a.engagement += engagement(p.metrics);
      accounts.set(who, a);
    }
    const hourList = Array.from(hours.entries()).sort((a, b) => a[0].localeCompare(b[0])).map(([hour, list]) => ({
      hour,
      posts: list.length,
      authors: new Set(list.map((p) => p.author.handle)).size,
      top: list.slice().sort((a, b) => engagement(b.metrics) - engagement(a.metrics)).slice(0, c.topPerHour)
        .map((p) => Object.assign({}, p, { engagement: Math.round(engagement(p.metrics)) })),
    }));
    const peak = hourList.reduce((best, h) => (!best || h.posts > best.posts ? h : best), null);
    const topAccounts = Array.from(accounts.values())
      .sort((a, b) => b.posts - a.posts || b.engagement - a.engagement)
      .slice(0, c.topAccounts)
      .map((a) => Object.assign({}, a, { engagement: Math.round(a.engagement) }));
    const overall = kept.slice().sort((a, b) => engagement(b.metrics) - engagement(a.metrics))[0] || null;
    return {
      query: c.hashtag,
      generatedAt: new Date(now || Date.now()).toISOString(),
      timezone: c.timezone === 'utc' ? 'UTC' : (Intl.DateTimeFormat().resolvedOptions().timeZone || 'local'),
      hoursBack: c.hoursBack,
      totalPosts: kept.length,
      uniqueAuthors: accounts.size,
      peakHour: peak ? { hour: peak.hour, posts: peak.posts } : null,
      topPost: overall ? Object.assign({}, overall, { engagement: Math.round(engagement(overall.metrics)) }) : null,
      hours: hourList,
      topAccounts,
    };
  }

  function metricLine(m) {
    return `${m.likes} likes · ${m.reposts} reposts · ${m.replies} replies${m.views ? ` · ${m.views} views` : ''}`;
  }

  function toMarkdown(d) {
    const lines = [];
    lines.push(`# ${mdText(d.query)}: event digest`);
    lines.push('');
    lines.push(`Last ${d.hoursBack} hours, generated ${d.generatedAt} (hours in ${d.timezone}).`);
    lines.push('');
    lines.push(`- Posts: ${d.totalPosts}`);
    lines.push(`- Accounts posting: ${d.uniqueAuthors}`);
    if (d.peakHour) lines.push(`- Busiest hour: ${d.peakHour.hour} (${d.peakHour.posts} posts)`);
    if (d.topPost) lines.push(`- Top post: [@${mdText(d.topPost.author.handle)}](${d.topPost.url}) (${metricLine(d.topPost.metrics)})`);
    lines.push('');
    lines.push('## Most active accounts');
    lines.push('');
    lines.push('| Account | Posts | Engagement | Followers |');
    lines.push('|---|---|---|---|');
    for (const a of d.topAccounts) {
      lines.push(`| [@${mdText(a.handle)}](https://x.com/${a.handle}) | ${a.posts} | ${a.engagement} | ${a.followers === null || a.followers === undefined ? '' : a.followers} |`);
    }
    lines.push('');
    lines.push('## Hour by hour');
    for (const h of d.hours) {
      lines.push('');
      lines.push(`### ${h.hour} · ${h.posts} posts from ${h.authors} accounts`);
      lines.push('');
      for (const p of h.top) {
        lines.push(`- **[@${mdText(p.author.handle)}](${p.url})** ${mdText(p.text.slice(0, 280))}${p.text.length > 280 ? '...' : ''}`);
        lines.push(`  ${metricLine(p.metrics)}`);
      }
    }
    lines.push('');
    return lines.join('\n');
  }

  function toHtml(d) {
    const post = (p) => `<li><a href="${escapeHtml(p.url)}" target="_blank" rel="noopener noreferrer"><b>@${escapeHtml(p.author.handle)}</b></a> ${escapeHtml(p.author.name)}<p>${escapeHtml(p.text).replace(/\n/g, '<br>')}</p><small>${escapeHtml(metricLine(p.metrics))}</small></li>`;
    const hours = d.hours.map((h) => `<section><h3>${escapeHtml(h.hour)} <span>${h.posts} posts from ${h.authors} accounts</span></h3><ol>${h.top.map(post).join('')}</ol></section>`).join('\n');
    const accounts = d.topAccounts.map((a) => `<tr><td><a href="https://x.com/${escapeHtml(a.handle)}" target="_blank" rel="noopener noreferrer">@${escapeHtml(a.handle)}</a></td><td>${a.posts}</td><td>${a.engagement}</td><td>${a.followers === null || a.followers === undefined ? '' : a.followers}</td></tr>`).join('');
    return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(d.query)} digest</title>
<style>
body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;max-width:860px;margin:2rem auto;padding:0 1rem;color:#0f1419;background:#f7f9f9}
section{background:#fff;border:1px solid #cfd9de;border-radius:12px;padding:.6rem 1.2rem;margin:1rem 0}
h3 span{font-weight:400;color:#536471;font-size:.9rem}li{margin:.6rem 0}li p{margin:.2rem 0;line-height:1.4}small{color:#536471}
table{border-collapse:collapse;width:100%;background:#fff}td,th{border:1px solid #cfd9de;padding:.35rem .6rem;text-align:left}a{color:#1d9bf0}
</style></head><body>
<h1>${escapeHtml(d.query)}: event digest</h1>
<p>Last ${d.hoursBack} hours, generated ${escapeHtml(d.generatedAt)} (hours in ${escapeHtml(d.timezone)}).</p>
<ul><li>Posts: ${d.totalPosts}</li><li>Accounts posting: ${d.uniqueAuthors}</li>${d.peakHour ? `<li>Busiest hour: ${escapeHtml(d.peakHour.hour)} (${d.peakHour.posts} posts)</li>` : ''}</ul>
<h2>Most active accounts</h2>
<table><tr><th>Account</th><th>Posts</th><th>Engagement</th><th>Followers</th></tr>${accounts}</table>
<h2>Hour by hour</h2>
${hours}
</body></html>`;
  }

  // ---------------------------------------------------------------
  // State
  // ---------------------------------------------------------------
  const settings = Object.assign({
    hashtag: CONFIG.hashtag,
    hoursBack: CONFIG.hoursBack,
    timezone: CONFIG.timezone,
  }, readJson(LS_SETTINGS, {}));
  const saved = readJson(LS_ITEMS, null);
  const store = new Map(saved && saved.query === settings.hashtag ? saved.posts.map((p) => [p.id, p]) : []);
  const run = { active: false, rateLimited: false };

  function currentConfig() {
    return Object.assign({}, CONFIG, settings);
  }

  function persist() {
    const posts = Array.from(store.values()).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, 4000);
    writeJson(LS_ITEMS, { query: settings.hashtag, posts });
  }

  /** Keeps the newest reading of each post, so counts move forward on re-runs. */
  function ingest(nodes) {
    let added = 0;
    let oldest = Infinity;
    for (const node of nodes) {
      let p;
      try { p = parseTweet(node); } catch (e) { continue; }
      if (!p.id || !p.createdAt) continue;
      oldest = Math.min(oldest, Date.parse(p.createdAt));
      const prev = store.get(p.id);
      if (!prev) added++;
      if (!prev || engagement(p.metrics) >= engagement(prev.metrics)) store.set(p.id, p);
    }
    return { added, oldest };
  }

  // ---------------------------------------------------------------
  // Search engine
  // ---------------------------------------------------------------
  async function scrapeTab(tab, maxScrolls, sinceMs) {
    const c = currentConfig();
    let added = 0;
    let responses = 0;
    let limited = false;
    let oldest = Infinity;
    const listener = (payload, meta) => {
      if (meta.op !== 'SearchTimeline') return;
      responses++;
      if (meta.status === 429 || hasRateLimitError(payload)) { limited = true; return; }
      const nodes = [];
      collectTweetNodes(payload, nodes);
      const r = ingest(nodes);
      added += r.added;
      oldest = Math.min(oldest, r.oldest);
    };
    tap.listeners.add(listener);
    try {
      const q = c.hashtag.trim() + (c.includeReplies ? '' : ' -filter:replies');
      if (location.pathname === '/search') { spaNavigate(c.bouncePath); await sleep(900); }
      spaNavigate(`/search?q=${encodeURIComponent(q)}&src=typed_query${tab === 'top' ? '' : '&f=live'}`);
      await waitUntil(() => responses > 0 || limited || !run.active, 15000);
      let stalls = 0;
      for (let i = 0; i < maxScrolls && run.active && !limited; i++) {
        if (tab === 'live' && oldest < sinceMs) break; // reached the start of the window
        const before = added;
        const beforeResponses = responses;
        window.scrollTo(0, document.documentElement.scrollHeight);
        await waitUntil(() => responses > beforeResponses || limited || !run.active, c.scrollDelay + 4000);
        await sleep(Math.round(c.scrollDelay * (0.8 + Math.random() * 0.4)));
        if (rateLimitOnPage()) limited = true;
        if (added === before) { if (++stalls >= 3) break; } else stalls = 0;
        if (i % 5 === 4) { persist(); renderSummary(); }
        setStatus(`${tab === 'top' ? 'Top' : 'Latest'}: ${store.size} posts${Number.isFinite(oldest) ? `, back to ${new Date(oldest).toLocaleString()}` : ''}`);
      }
    } finally {
      tap.listeners.delete(listener);
    }
    return { added, limited };
  }

  async function start() {
    if (run.active) return;
    readPanel();
    const c = currentConfig();
    if (!c.hashtag.trim()) { log('Set a hashtag first.'); return; }
    run.active = true;
    run.rateLimited = false;
    installTap();
    const startPath = location.pathname + location.search;
    const sinceMs = Date.now() - c.hoursBack * 3600000;
    try {
      log(`Reading Latest for ${c.hashtag}, back ${c.hoursBack}h.`);
      const live = await scrapeTab('live', c.maxScrolls, sinceMs);
      log(`  Latest: ${live.added} new posts.`);
      run.rateLimited = live.limited;
      if (!run.rateLimited && run.active && c.includeTopTab) {
        await sleep(2500 + Math.random() * 2000);
        log('Reading Top.');
        const top = await scrapeTab('top', c.topTabScrolls, sinceMs);
        log(`  Top: ${top.added} new posts.`);
        run.rateLimited = top.limited;
      }
    } finally {
      run.active = false;
      removeTap();
      persist();
      renderSummary();
      if (startPath !== location.pathname + location.search) spaNavigate(startPath);
    }
    if (run.rateLimited) log('X is rate limiting the search. Stopped early; the digest covers what was read.');
    setStatus(run.rateLimited ? 'Stopped (rate limited)' : 'Done');
    console.log(`🗞️ Live Event Digest: ${store.size} posts read. window.XActions.liveEventDigest.export('md')`);
  }

  function stop() {
    run.active = false;
    log('Stopping after the current scroll.');
  }

  function digest() {
    return buildDigest(Array.from(store.values()), currentConfig());
  }

  function exportData(format) {
    const d = digest();
    if (format === 'json') download(JSON.stringify(d, null, 2), 'json', 'application/json');
    else if (format === 'html') download(toHtml(d), 'html', 'text/html');
    else download(toMarkdown(d), 'md', 'text/markdown');
  }

  function clear() {
    store.clear();
    persist();
    renderSummary();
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
    .panel { position: fixed; top: 70px; right: 20px; width: 400px; max-height: 84vh; display: flex; flex-direction: column; background: #15202b; color: #e7e9ea; border: 1px solid #38444d; border-radius: 14px; font: 13px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; box-shadow: 0 8px 28px rgba(0,0,0,.45); }
    .head { display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-bottom: 1px solid #38444d; cursor: move; }
    .head b { flex: 1; }
    .body { padding: 10px 12px; overflow-y: auto; }
    label { display: block; margin-bottom: 6px; color: #8b98a5; }
    input, select { width: 100%; padding: 5px 7px; border-radius: 6px; border: 1px solid #38444d; background: #0b0f14; color: #e7e9ea; font: inherit; margin-top: 2px; }
    .row { display: flex; gap: 6px; flex-wrap: wrap; margin: 8px 0; }
    button { font: inherit; padding: 5px 10px; border-radius: 999px; border: 1px solid #38444d; background: transparent; color: inherit; cursor: pointer; }
    button.primary { background: #1d9bf0; border-color: #1d9bf0; color: #fff; }
    .status { color: #8b98a5; }
    .log { background: #0b0f14; border-radius: 8px; padding: 6px; height: 80px; overflow-y: auto; font: 11px ui-monospace, Menlo, monospace; white-space: pre-wrap; color: #8b98a5; }
    .hour { border-top: 1px solid #38444d; padding: 5px 0; }
    .bar { height: 6px; background: #1d9bf0; border-radius: 3px; margin-top: 3px; }
    .min .body { display: none; }
  `;

  function buildPanel() {
    host = document.createElement('div');
    host.id = 'xactions-live-event-digest';
    host.style.cssText = 'position:fixed;z-index:2147483000;top:0;left:0;';
    const root = host.attachShadow({ mode: 'open' });
    root.appendChild(el('style', { text: CSS }));
    ui.tag = el('input', { type: 'text' });
    ui.tag.value = settings.hashtag;
    ui.hours = el('input', { type: 'number', min: '1' });
    ui.hours.value = String(settings.hoursBack);
    ui.tz = el('select', null, [el('option', { value: 'local', text: 'Local time' }), el('option', { value: 'utc', text: 'UTC' })]);
    ui.tz.value = settings.timezone === 'utc' ? 'utc' : 'local';
    ui.status = el('span', { class: 'status', text: 'Idle' });
    ui.log = el('div', { class: 'log' });
    ui.summary = el('div');
    const head = el('div', { class: 'head' }, [
      el('b', { text: '🗞️ Live Event Digest' }), ui.status,
      el('button', { text: '_', title: 'Minimize', onclick: () => ui.panel.classList.toggle('min') }),
      el('button', { text: 'x', title: 'Close', onclick: destroy }),
    ]);
    ui.panel = el('div', { class: 'panel' }, [head, el('div', { class: 'body' }, [
      el('label', null, ['Hashtag or search', ui.tag]),
      el('label', null, ['Hours back', ui.hours]),
      el('label', null, ['Hour buckets in', ui.tz]),
      el('div', { class: 'row' }, [
        el('button', { class: 'primary', text: 'Start', onclick: start }),
        el('button', { text: 'Stop', onclick: stop }),
        el('button', { text: 'Export MD', onclick: () => exportData('md') }),
        el('button', { text: 'Export HTML', onclick: () => exportData('html') }),
        el('button', { text: 'Export JSON', onclick: () => exportData('json') }),
        el('button', { text: 'Clear', onclick: clear }),
      ]),
      ui.log,
      ui.summary,
    ])]);
    root.appendChild(ui.panel);
    makeDraggable(head, ui.panel);
    document.documentElement.appendChild(host);
    ui.tz.addEventListener('change', () => { readPanel(); renderSummary(); });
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
    if (!ui.tag) return;
    const tag = ui.tag.value.trim();
    if (tag && tag !== settings.hashtag) store.clear(); // a new event starts fresh
    settings.hashtag = tag || settings.hashtag;
    settings.hoursBack = Math.max(1, parseInt(ui.hours.value, 10) || 24);
    settings.timezone = ui.tz.value === 'utc' ? 'utc' : 'local';
    writeJson(LS_SETTINGS, settings);
  }

  function setStatus(s) { if (ui.status) ui.status.textContent = s; }

  function log(msg) {
    if (ui.log) {
      ui.log.appendChild(document.createTextNode(`${new Date().toLocaleTimeString()} ${msg}\n`));
      ui.log.scrollTop = ui.log.scrollHeight;
    }
  }

  function renderSummary() {
    if (!ui.summary) return;
    const d = digest();
    ui.summary.textContent = '';
    ui.summary.appendChild(el('div', { text: `${d.totalPosts} posts from ${d.uniqueAuthors} accounts${d.peakHour ? `, busiest ${d.peakHour.hour}` : ''}` }));
    const max = Math.max(1, ...d.hours.map((h) => h.posts));
    for (const h of d.hours.slice().reverse().slice(0, 24)) {
      const bar = el('div', { class: 'bar' });
      bar.style.width = `${Math.round((h.posts / max) * 100)}%`;
      const lead = h.top[0];
      ui.summary.appendChild(el('div', { class: 'hour' }, [
        el('div', { text: `${h.hour}: ${h.posts} posts${lead ? `, top @${lead.author.handle}` : ''}` }),
        bar,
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
    digest,
    data: () => Array.from(store.values()),
    export: exportData,
    _test: { buildDigest, hourKey, engagement, toMarkdown, toHtml, mdText, parseTweet },
  };

  buildPanel();
  renderSummary();
  console.log('🗞️ Live Event Digest ready. Set the hashtag in the panel and press Start.');
})();
