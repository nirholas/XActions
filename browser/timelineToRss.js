// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 📰 Timeline to RSS
 * ============================================================
 *
 * @name        timelineToRss.js
 * @description Collect the posts of a profile, list or search and save them as an RSS 2.0
 *              or Atom feed file you can import into any feed reader.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com/USERNAME, a list, or a search results page
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. Press "Collect" in the panel. The page scrolls by itself and stops at
 *    CONFIG.maxPosts or when scrolling brings nothing new
 * 5. Press "RSS 2.0" or "Atom" to download the feed file, "JSON" for raw data
 *
 * The script reads the JSON the X web app already downloads (exact text of
 * long posts, real links instead of t.co, image URLs). Posts that were on
 * screen before you pasted are read from the page as a fallback.
 * It never clicks a button on X and never sends anything anywhere.
 *
 * Console: XActions.timelineToRss.start() / .stop() / .rss() / .atom()
 *          / .exportRss() / .exportAtom() / .exportJson() / .data()
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * maxPosts        stop collecting after this many posts
 * scrollDelay     ms to wait after each scroll (a little jitter is added)
 * stallLimit      stop after this many scrolls that bring nothing new
 * includeReposts  keep reposts (shown as "Reposted by ...")
 * includeReplies  keep replies
 * includeImages   put images into the item HTML
 * feedTitle       title of the feed (empty = taken from the page)
 * titleLength     max characters of each item title
 */
(() => {
  'use strict';

  const CONFIG = {
    maxPosts: 200,          // stop collecting after this many posts
    scrollDelay: 1800,      // ms to wait after each scroll
    stallLimit: 3,          // scrolls with nothing new before stopping
    includeReposts: true,   // keep reposts in the feed
    includeReplies: true,   // keep replies in the feed
    includeImages: true,    // add <img> tags for photos in the item HTML
    feedTitle: '',          // empty = derived from the page title
    titleLength: 90,        // max characters of an item title
  };

  const ID = 'timelineToRss';
  window.XActions = window.XActions || {};
  if (window.XActions[ID] && typeof window.XActions[ID].destroy === 'function') {
    try { window.XActions[ID].destroy(); } catch (e) { /* ignore */ }
  }

  const state = {
    running: false,
    stop: false,
    startPath: location.pathname + location.search,
    rateLimited: false,
  };
  /** id -> post record, newest data wins over DOM data */
  const posts = new Map();

  // ---------------------------------------------------------------
  // Small helpers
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

  function safeHttpUrl(u) {
    try {
      const url = new URL(String(u || ''), location.origin);
      return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : '';
    } catch (e) {
      return '';
    }
  }

  // ---------------------------------------------------------------
  // XML helpers
  // ---------------------------------------------------------------

  /** Drop characters XML 1.0 does not allow (control chars, lone surrogates). */
  function cleanXml(s) {
    return String(s ?? '').replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '');
  }

  function xmlEscape(s) {
    return cleanXml(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  /** Wrap HTML in CDATA, splitting any "]]>" so the section cannot end early. */
  function cdata(html) {
    return '<![CDATA[' + cleanXml(html).replace(/]]>/g, ']]]]><![CDATA[>') + ']]>';
  }

  function htmlEscape(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /** RFC 822 date as RSS 2.0 wants it, e.g. "Sun, 13 Dec 2026 10:00:00 GMT". */
  function rfc822(iso) {
    const d = iso ? new Date(iso) : new Date();
    return Number.isNaN(d.getTime()) ? new Date().toUTCString() : d.toUTCString();
  }

  function isoDate(iso) {
    const d = iso ? new Date(iso) : new Date();
    return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
  }

  // ---------------------------------------------------------------
  // GraphQL tap: read what X already downloads, never alter it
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
        if (m) {
          res.clone().json()
            .then((json) => onPayload(json, m[1], res.status, String(url)))
            .catch(() => { /* not JSON */ });
        }
      } catch (e) { /* never break X's own fetch */ }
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
          try { onPayload(JSON.parse(this.responseText), m[1], this.status, this.__xactionsUrl); } catch (e) { /* not JSON */ }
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

  // ---------------------------------------------------------------
  // Parsers (same shapes as scripts/twitter/scraper-toolbox.js)
  // ---------------------------------------------------------------
  function collectTweetNodes(node, out, depth = 0) {
    if (!node || typeof node !== 'object' || depth > 80) return;
    if (Array.isArray(node)) { for (const n of node) collectTweetNodes(n, out, depth + 1); return; }
    if (typeof node.entryId === 'string' && /promoted/i.test(node.entryId)) return;
    if (node.promotedMetadata) return;
    const c = node.__typename === 'TweetWithVisibilityResults' ? node.tweet : node;
    if (c && c.rest_id && c.legacy && typeof c.legacy.full_text === 'string') { out.push(c); return; }
    for (const k of Object.keys(node)) collectTweetNodes(node[k], out, depth + 1);
  }

  function userFromResult(userResult) {
    const u = (userResult && (userResult.result || userResult)) || null;
    if (!u) return { id: '', handle: '', name: '' };
    const legacy = u.legacy || {};
    const core = u.core || {};
    return {
      id: u.rest_id || '',
      handle: core.screen_name || legacy.screen_name || '',
      name: core.name || legacy.name || '',
    };
  }

  function tweetNode(result) {
    if (!result) return null;
    const n = result.__typename === 'TweetWithVisibilityResults' ? result.tweet : result;
    return n && n.rest_id && n.legacy ? n : null;
  }

  function parseTweet(raw, nested) {
    const legacy = raw.legacy || {};
    const author = userFromResult(raw.core && raw.core.user_results);
    const noteResult = raw.note_tweet && raw.note_tweet.note_tweet_results && raw.note_tweet.note_tweet_results.result;
    const text = (noteResult && noteResult.text) || legacy.full_text || '';
    const links = [];
    const addLinks = (list) => {
      for (const u of list || []) if (u && u.url) links.push({ short: u.url, expanded: u.expanded_url || u.url, display: u.display_url || '' });
    };
    addLinks(legacy.entities && legacy.entities.urls);
    addLinks(noteResult && noteResult.entity_set && noteResult.entity_set.urls);
    const mediaEntities = (legacy.extended_entities && legacy.extended_entities.media) ||
      (legacy.entities && legacy.entities.media) || [];
    const media = mediaEntities.map((m) => ({ type: m.type || 'photo', url: m.media_url_https || '', short: m.url || '' }));

    const rt = nested ? null : tweetNode(legacy.retweeted_status_result && legacy.retweeted_status_result.result);
    if (rt) {
      const original = parseTweet(rt, true);
      original.repostedBy = author.handle;
      original.isRepost = true;
      return original;
    }
    const q = nested ? null : tweetNode(raw.quoted_status_result && raw.quoted_status_result.result);
    return {
      id: raw.rest_id,
      url: author.handle ? `https://x.com/${author.handle}/status/${raw.rest_id}` : `https://x.com/i/status/${raw.rest_id}`,
      author,
      text,
      links,
      media,
      createdAt: legacy.created_at ? new Date(legacy.created_at).toISOString() : null,
      isReply: !!legacy.in_reply_to_status_id_str,
      replyTo: legacy.in_reply_to_screen_name || '',
      isRepost: false,
      repostedBy: '',
      quoted: q ? parseTweet(q, true) : null,
      source: 'graphql',
    };
  }

  function parseArticle(article) {
    const timeEl = article.querySelector('time');
    const link = timeEl && timeEl.closest('a[href*="/status/"]');
    const m = link && (link.getAttribute('href') || '').match(/^\/([A-Za-z0-9_]+)\/status\/(\d+)/);
    if (!m) return null;
    const textEl = article.querySelector('[data-testid="tweetText"]');
    const nameEl = article.querySelector('[data-testid="User-Name"]');
    const social = article.querySelector('[data-testid="socialContext"]');
    const isRepost = !!(social && /repost/i.test(social.textContent || ''));
    const media = Array.from(article.querySelectorAll('img[src*="pbs.twimg.com/media/"]'))
      .map((img) => ({ type: 'photo', url: (img.getAttribute('src') || '').replace(/\?.*$/, '') + '?format=jpg&name=medium', short: '' }));
    return {
      id: m[2],
      url: `https://x.com/${m[1]}/status/${m[2]}`,
      author: { id: '', handle: m[1], name: nameEl ? (nameEl.innerText || '').split('\n')[0] : m[1] },
      text: textEl ? textEl.innerText : '',
      links: [],
      media,
      createdAt: timeEl.getAttribute('datetime'),
      isReply: false,
      replyTo: '',
      isRepost,
      repostedBy: '',
      quoted: null,
      source: 'dom',
    };
  }

  function addPost(rec) {
    if (!rec || !rec.id) return false;
    const existing = posts.get(rec.id);
    if (existing && existing.source === 'graphql') return false;
    posts.set(rec.id, rec);
    return !existing;
  }

  function onPayload(json, op, status) {
    if (status === 429) {
      state.rateLimited = true;
      log('X answered 429 (rate limited). Collection stops.');
      return;
    }
    // Ignore responses for other pages if the user navigated away
    if (location.pathname + location.search !== state.startPath) return;
    if (/^(TweetDetail|UserByScreenName|UserByRestId)$/.test(op)) return;
    const nodes = [];
    try { collectTweetNodes(json, nodes); } catch (e) { return; }
    let added = 0;
    for (const n of nodes) {
      try { if (addPost(parseTweet(n, false))) added++; } catch (e) { /* skip malformed */ }
    }
    if (added) updateStats();
  }

  function domSweep() {
    let added = 0;
    document.querySelectorAll('article[data-testid="tweet"]').forEach((a) => {
      try { if (addPost(parseArticle(a))) added++; } catch (e) { /* skip */ }
    });
    if (added) updateStats();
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
  // Feed building
  // ---------------------------------------------------------------
  function feedPosts() {
    return Array.from(posts.values())
      .filter((p) => (CONFIG.includeReposts || !p.isRepost) && (CONFIG.includeReplies || !p.isReply))
      .sort((a, b) => (Date.parse(b.createdAt || 0) || 0) - (Date.parse(a.createdAt || 0) || 0));
  }

  function pageTitle() {
    if (CONFIG.feedTitle) return CONFIG.feedTitle;
    const t = document.title.replace(/^\(\d+\+?\)\s*/, '').replace(/\s*\/\s*X\s*$/, '').trim();
    return t ? `${t} (X)` : 'X timeline';
  }

  function pageUrl() {
    return 'https://x.com' + state.startPath;
  }

  function itemTitle(p) {
    const firstLine = p.text.replace(/https?:\/\/\S+/g, '').split('\n').map((s) => s.replace(/\s+/g, ' ').trim()).find(Boolean) || '';
    let snippet = firstLine || (p.media.length ? `[${p.media.length} media]` : 'Post');
    if (snippet.length > CONFIG.titleLength) snippet = snippet.slice(0, CONFIG.titleLength - 3).trimEnd() + '...';
    return `@${p.author.handle}: ${snippet}`;
  }

  /** Post text as HTML: t.co swapped for real links, media links dropped, line breaks kept. */
  function textToHtml(p) {
    const linkMap = new Map(p.links.map((l) => [l.short, l]));
    const mediaShort = new Set(p.media.map((m) => m.short).filter(Boolean));
    const parts = String(p.text || '').split(/(https?:\/\/[^\s]+)/g);
    let html = '';
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (i % 2 === 1) {
        if (mediaShort.has(part)) continue;
        const l = linkMap.get(part);
        const href = safeHttpUrl(l ? l.expanded : part);
        const label = l && l.display ? l.display : (l ? l.expanded : part);
        html += href ? `<a href="${htmlEscape(href)}">${htmlEscape(label)}</a>` : htmlEscape(part);
      } else {
        html += htmlEscape(part)
          .replace(/(^|[^\w])@([A-Za-z0-9_]{1,15})\b/g, '$1<a href="https://x.com/$2">@$2</a>')
          .replace(/\n/g, '<br>');
      }
    }
    return html.trim();
  }

  function itemHtml(p) {
    const out = [];
    if (p.repostedBy) out.push(`<p><em>Reposted by @${htmlEscape(p.repostedBy)}</em></p>`);
    if (p.isReply && p.replyTo) out.push(`<p><em>Replying to @${htmlEscape(p.replyTo)}</em></p>`);
    out.push(`<p>${textToHtml(p)}</p>`);
    if (CONFIG.includeImages) {
      for (const m of p.media) {
        const src = safeHttpUrl(m.url);
        if (src) out.push(`<p><img src="${htmlEscape(src)}" alt="${htmlEscape(m.type)}"></p>`);
      }
    }
    if (p.quoted) {
      out.push(`<blockquote><p><strong>${htmlEscape(p.quoted.author.name)}</strong> @${htmlEscape(p.quoted.author.handle)}</p>` +
        `<p>${textToHtml(p.quoted)}</p><p><a href="${htmlEscape(p.quoted.url)}">Quoted post</a></p></blockquote>`);
    }
    out.push(`<p><a href="${htmlEscape(p.url)}">View on X</a></p>`);
    return out.join('\n');
  }

  function buildRss(list) {
    const items = list.map((p) => [
      '    <item>',
      `      <title>${xmlEscape(itemTitle(p))}</title>`,
      `      <link>${xmlEscape(p.url)}</link>`,
      `      <guid isPermaLink="true">${xmlEscape(p.url)}</guid>`,
      `      <pubDate>${rfc822(p.createdAt)}</pubDate>`,
      `      <dc:creator>${xmlEscape(`${p.author.name} (@${p.author.handle})`)}</dc:creator>`,
      `      <description>${cdata(itemHtml(p))}</description>`,
      '    </item>',
    ].join('\n'));
    return [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/">',
      '  <channel>',
      `    <title>${xmlEscape(pageTitle())}</title>`,
      `    <link>${xmlEscape(pageUrl())}</link>`,
      `    <description>${xmlEscape(`Posts collected from ${pageUrl()} with XActions`)}</description>`,
      `    <lastBuildDate>${rfc822()}</lastBuildDate>`,
      '    <generator>XActions timelineToRss</generator>',
      ...items,
      '  </channel>',
      '</rss>',
      '',
    ].join('\n');
  }

  function buildAtom(list) {
    const updated = list.length ? isoDate(list[0].createdAt) : isoDate();
    const entries = list.map((p) => [
      '  <entry>',
      `    <title>${xmlEscape(itemTitle(p))}</title>`,
      `    <id>${xmlEscape(p.url)}</id>`,
      `    <link rel="alternate" type="text/html" href="${xmlEscape(p.url)}"/>`,
      `    <published>${isoDate(p.createdAt)}</published>`,
      `    <updated>${isoDate(p.createdAt)}</updated>`,
      '    <author>',
      `      <name>${xmlEscape(`${p.author.name} (@${p.author.handle})`)}</name>`,
      `      <uri>${xmlEscape(`https://x.com/${p.author.handle}`)}</uri>`,
      '    </author>',
      `    <content type="html">${cdata(itemHtml(p))}</content>`,
      '  </entry>',
    ].join('\n'));
    return [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<feed xmlns="http://www.w3.org/2005/Atom">',
      `  <title>${xmlEscape(pageTitle())}</title>`,
      `  <id>${xmlEscape(pageUrl())}</id>`,
      `  <link rel="alternate" type="text/html" href="${xmlEscape(pageUrl())}"/>`,
      `  <updated>${updated}</updated>`,
      '  <generator>XActions timelineToRss</generator>',
      ...entries,
      '</feed>',
      '',
    ].join('\n');
  }

  // ---------------------------------------------------------------
  // Collection loop
  // ---------------------------------------------------------------
  async function start() {
    if (state.running) return;
    state.running = true;
    state.stop = false;
    state.rateLimited = false;
    state.startPath = location.pathname + location.search;
    setStatus('Collecting...');
    domSweep();
    let stalls = 0;
    while (!state.stop && posts.size < CONFIG.maxPosts) {
      const before = posts.size;
      window.scrollBy(0, Math.round(window.innerHeight * 0.9));
      await sleep(jitter(CONFIG.scrollDelay));
      domSweep();
      if (state.rateLimited || rateLimitVisible()) {
        log('X shows a rate limit or a Retry button. Stopped; wait a few minutes before trying again.');
        break;
      }
      if (location.pathname + location.search !== state.startPath) {
        log('You left the page, collection stopped.');
        break;
      }
      stalls = posts.size > before ? 0 : stalls + 1;
      if (stalls >= CONFIG.stallLimit) break;
    }
    state.running = false;
    setStatus(`Done: ${posts.size} posts. Download a feed below.`);
    log(`Collected ${posts.size} posts.`);
  }

  function stop() {
    state.stop = true;
  }

  // ---------------------------------------------------------------
  // UI (Shadow DOM)
  // ---------------------------------------------------------------
  const CSS = `
    :host{all:initial}
    .box{width:300px;background:#15202b;color:#e7e9ea;font:13px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;border:1px solid #38444d;border-radius:12px;box-shadow:0 8px 28px rgba(0,0,0,.45);overflow:hidden}
    .head{display:flex;align-items:center;gap:6px;padding:8px 10px;background:#1e2732;cursor:move;user-select:none}
    .title{flex:1;font-weight:700}
    .body{padding:10px;display:flex;flex-direction:column;gap:8px}
    .collapsed .body{display:none}
    button{font:inherit;background:#1d9bf0;color:#fff;border:0;border-radius:999px;padding:5px 12px;cursor:pointer}
    button.ghost{background:transparent;border:1px solid #536471;color:#e7e9ea}
    button.icon{background:transparent;color:#8b98a5;padding:0 6px}
    .row{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
    .muted{color:#8b98a5;font-size:12px}
    .big{font-size:22px;font-weight:700}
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

  function buildUi() {
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;top:70px;right:16px;z-index:2147483646';
    const root = host.attachShadow({ mode: 'open' });
    root.append(el('style', { text: CSS }));
    const box = el('div', { class: 'box' });
    const head = el('div', { class: 'head' },
      el('span', { class: 'title', text: '📰 Timeline to RSS' }),
      el('button', { class: 'icon', title: 'Collapse', text: '_', onclick: () => box.classList.toggle('collapsed') }),
      el('button', { class: 'icon', title: 'Close', text: 'x', onclick: () => destroy() }));
    ui.count = el('div', { class: 'big', text: '0' });
    ui.status = el('div', { class: 'muted', text: 'Press Collect to scroll and gather posts.' });
    ui.startBtn = el('button', { text: 'Collect', onclick: () => start() });
    const body = el('div', { class: 'body' },
      el('div', { class: 'row' }, ui.count, el('span', { class: 'muted', text: 'posts collected' })),
      ui.status,
      el('div', { class: 'row' }, ui.startBtn, el('button', { class: 'ghost', text: 'Stop', onclick: () => stop() })),
      el('div', { class: 'row' },
        el('button', { class: 'ghost', text: 'RSS 2.0', onclick: () => exportRss() }),
        el('button', { class: 'ghost', text: 'Atom', onclick: () => exportAtom() }),
        el('button', { class: 'ghost', text: 'JSON', onclick: () => exportJson() })),
      el('div', { class: 'muted', text: 'Files stay on your computer. Nothing is posted.' }));
    box.append(head, body);
    root.append(box);
    makeDraggable(host, head);
    document.body.append(host);
    ui.host = host;
  }

  function updateStats() {
    if (ui.count) ui.count.textContent = String(posts.size);
  }
  function setStatus(text) {
    if (ui.status) ui.status.textContent = text;
  }
  function log(msg) {
    console.log(`📰 [${ID}] ${msg}`);
  }

  // ---------------------------------------------------------------
  // Exports and API
  // ---------------------------------------------------------------
  function exportRss() {
    const list = feedPosts();
    if (!list.length) return log('Nothing collected yet.');
    download(buildRss(list), 'rss.xml', 'application/rss+xml;charset=utf-8');
    log(`Saved RSS feed with ${list.length} items.`);
  }
  function exportAtom() {
    const list = feedPosts();
    if (!list.length) return log('Nothing collected yet.');
    download(buildAtom(list), 'atom.xml', 'application/atom+xml;charset=utf-8');
    log(`Saved Atom feed with ${list.length} entries.`);
  }
  function exportJson() {
    download(JSON.stringify({ page: pageUrl(), exportedAt: new Date().toISOString(), posts: feedPosts() }, null, 2),
      'json', 'application/json');
  }

  function destroy() {
    state.stop = true;
    removeTap();
    if (ui.host) ui.host.remove();
  }

  installTap(onPayload);
  buildUi();
  domSweep();

  window.XActions[ID] = {
    start,
    stop,
    destroy,
    data: () => feedPosts(),
    rss: () => buildRss(feedPosts()),
    atom: () => buildAtom(feedPosts()),
    exportRss,
    exportAtom,
    exportJson,
    export: exportRss,
    config: CONFIG,
  };
  log('Ready. Press Collect in the panel, or run XActions.timelineToRss.start().');
})();
