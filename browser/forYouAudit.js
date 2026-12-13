// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🔎 For You Audit
 * ============================================================
 *
 * @name        forYouAudit.js
 * @description See what the For You tab actually shows you: accounts you follow versus not, replies, reposts,
 *              ads, topics and keywords, media types, verified share and top accounts, on a running dashboard you can export.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com/home and pick the "For you" tab
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. Scroll as usual. Every post that appears on For You is classified once.
 *    The dashboard (top right) updates as you go. Other tabs are ignored.
 * 5. Click "JSON" or "CSV" to download the posts and the summary.
 *
 * Console:
 *   XActions.forYouAudit.summary()      the numbers on the dashboard
 *   XActions.forYouAudit.data()         every classified post
 *   XActions.forYouAudit.export('csv')  or export('json')
 *   XActions.forYouAudit.off() / on()   pause or resume
 *   XActions.forYouAudit.clear()        start a new audit
 *   XActions.forYouAudit.destroy()
 *
 * Where the facts come from: the HomeTimeline JSON X downloads for For You
 * (author, whether you follow them, why it was recommended, media, ads). The
 * script only reads that copy. Posts already on screen before you pasted it
 * are classified from the page instead, and "do I follow them" is then
 * "unknown". Nothing is clicked and nothing on your account changes.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * maxItems      oldest classified posts are dropped past this many (kept in localStorage)
 * topN          rows shown in each "top" list
 * stopwords     extra words to leave out of the keyword list
 */
(() => {
  'use strict';

  const CONFIG = {
    maxItems: 3000,     // stored posts cap
    topN: 6,            // rows per top list on the dashboard
    stopwords: [],      // extra words to ignore in keywords
    enabled: true,      // audit on or off
  };

  const W = window;
  const ID = 'forYouAudit';
  const NS = 'xactions.' + ID + '.';
  const TAG = '🔎 [forYouAudit]';
  const ATTR = 'data-xa-foryouaudit';

  W.XActions = W.XActions || {};
  if (W.XActions[ID] && typeof W.XActions[ID].destroy === 'function') {
    try { W.XActions[ID].destroy(); } catch (e) { /* old copy already gone */ }
  }

  function lsGet(key, fallback) {
    try {
      const raw = localStorage.getItem(NS + key);
      return raw == null ? fallback : JSON.parse(raw);
    } catch (e) { return fallback; }
  }
  function lsSet(key, value) {
    try { localStorage.setItem(NS + key, JSON.stringify(value)); return true; } catch (e) {
      console.warn(TAG, 'Could not save to localStorage:', e && e.name);
      return false;
    }
  }
  function loadSettings() {
    const out = JSON.parse(JSON.stringify(CONFIG));
    const saved = lsGet('settings', null);
    if (saved && saved.values && saved.base) {
      for (const k of Object.keys(out)) {
        if (Object.prototype.hasOwnProperty.call(saved.values, k) &&
          JSON.stringify(saved.base[k]) === JSON.stringify(CONFIG[k])) out[k] = saved.values[k];
      }
    }
    return out;
  }
  const S = loadSettings();
  function saveSettings() { lsSet('settings', { base: CONFIG, values: S }); }

  let items = lsGet('items', []);
  if (!Array.isArray(items)) items = [];
  const seenIds = new Set(items.map((r) => r.id));
  let auditStart = lsGet('startedAt', null) || new Date().toISOString();
  lsSet('startedAt', auditStart);
  let saveTimer = 0;
  function persist() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      const cap = Math.max(50, Number(S.maxItems) || 3000);
      if (items.length > cap) items = items.slice(items.length - cap);
      if (!lsSet('items', items) && items.length > 200) { items = items.slice(Math.floor(items.length / 4)); lsSet('items', items); }
    }, 600);
  }

  // ---------------------------------------------------------------- GraphQL tap
  const GQL = /\/i\/api\/graphql\//;
  const facts = new Map(); // displayed tweet id -> facts from HomeTimeline
  const tap = { active: true };

  function unwrap(r) {
    if (!r) return null;
    const t = r.__typename === 'TweetWithVisibilityResults' ? r.tweet : r;
    return t && t.rest_id && t.legacy ? t : null;
  }
  function userOf(ur) {
    const u = (ur && (ur.result || ur)) || {};
    const legacy = u.legacy || {};
    const core = u.core || {};
    const rel = u.relationship_perspectives || {};
    return {
      id: u.rest_id || '',
      handle: core.screen_name || legacy.screen_name || '',
      name: core.name || legacy.name || '',
      verified: !!(u.is_blue_verified || (u.verification && u.verification.verified) || legacy.verified),
      // X leaves `following` out when it is false, so a missing flag means "not followed".
      following: !!(legacy.following || rel.following),
    };
  }
  function mediaKind(t) {
    const media = (t.legacy.extended_entities && t.legacy.extended_entities.media) || [];
    if (media.some((m) => m.type === 'video')) return 'video';
    if (media.some((m) => m.type === 'animated_gif')) return 'gif';
    if (media.length) return 'photo';
    if (t.card) return 'link card';
    if (((t.legacy.entities && t.legacy.entities.urls) || []).length) return 'link';
    return 'text only';
  }
  // X's own "why you see this" line, reduced to a reason without people's names.
  const CONTEXT_TYPES = {
    Like: 'liked by people you follow', Follow: 'followed by people you follow', Conversation: 'conversation you follow',
    Location: 'popular near you', Community: 'community', Sparkle: 'recommended', TextOnly: 'recommended',
  };
  function contextOf(item) {
    const sc = item.socialContext;
    if (!sc) return '';
    if (sc.topic && sc.topic.name) return 'topic: ' + sc.topic.name;
    if (sc.contextType && CONTEXT_TYPES[sc.contextType]) return CONTEXT_TYPES[sc.contextType];
    if (sc.contextType) return 'context: ' + String(sc.contextType).toLowerCase();
    return sc.text ? String(sc.text).slice(0, 60) : '';
  }
  function walk(node, entryId, out, depth) {
    if (!node || typeof node !== 'object' || depth > 40) return;
    if (Array.isArray(node)) { for (const n of node) walk(n, entryId, out, depth + 1); return; }
    if (typeof node.entryId === 'string') entryId = node.entryId;
    if (node.tweet_results && node.tweet_results.result) { out.push({ entryId, item: node }); return; }
    for (const k in node) {
      const v = node[k];
      if (v && typeof v === 'object') walk(v, entryId, out, depth + 1);
    }
  }
  function ingest(payload, url) {
    if (!tap.active || !/\/HomeTimeline\b/.test(url)) return;
    const found = [];
    try { walk(payload, '', found, 0); } catch (e) { return; }
    for (const { entryId, item } of found) {
      try {
        const t = unwrap(item.tweet_results.result);
        if (!t) continue;
        const rt = unwrap(t.legacy.retweeted_status_result && t.legacy.retweeted_status_result.result);
        const shown = rt || t;
        const note = shown.note_tweet && shown.note_tweet.note_tweet_results && shown.note_tweet.note_tweet_results.result;
        const author = userOf(shown.core && shown.core.user_results);
        const poster = rt ? userOf(t.core && t.core.user_results) : author;
        facts.set(shown.rest_id, {
          handle: author.handle,
          name: author.name,
          verified: author.verified,
          // A repost reaches you through the reposter, so "followed" is about who put it here.
          followed: poster.following,
          isReply: !!shown.legacy.in_reply_to_status_id_str,
          isRepost: !!rt,
          isQuote: !!shown.legacy.is_quote_status,
          isAd: !!item.promotedMetadata || /promoted/i.test(entryId || ''),
          media: mediaKind(shown),
          reason: contextOf(item),
          lang: shown.legacy.lang || '',
          hashtags: ((shown.legacy.entities && shown.legacy.entities.hashtags) || []).map((x) => '#' + x.text),
          text: (note && note.text) || shown.legacy.full_text || '',
        });
        if (facts.size > 4000) facts.delete(facts.keys().next().value);
      } catch (e) { /* skip odd items */ }
    }
    schedule();
  }
  function installTap() {
    tap.origFetch = W.fetch;
    tap.fetch = function (...args) {
      const p = tap.origFetch.apply(this, args);
      try {
        const req = args[0];
        const url = typeof req === 'string' ? req : (req && req.url) || '';
        if (tap.active && GQL.test(url)) p.then((res) => res.clone().json()).then((j) => ingest(j, url)).catch(() => { /* not JSON */ });
      } catch (e) { /* never break the page's own fetch */ }
      return p;
    };
    W.fetch = tap.fetch;
    const XP = W.XMLHttpRequest && W.XMLHttpRequest.prototype;
    if (!XP) return;
    tap.origOpen = XP.open;
    tap.origSend = XP.send;
    tap.xhrOpen = function (method, url, ...rest) {
      this.__xaForYouAuditUrl = String(url || '');
      return tap.origOpen.call(this, method, url, ...rest);
    };
    tap.xhrSend = function (...args) {
      const url = this.__xaForYouAuditUrl || '';
      if (tap.active && GQL.test(url)) {
        this.addEventListener('load', () => {
          try { ingest(JSON.parse(this.responseText), url); } catch (e) { /* not JSON */ }
        });
      }
      return tap.origSend.apply(this, args);
    };
    XP.open = tap.xhrOpen;
    XP.send = tap.xhrSend;
  }
  function removeTap() {
    tap.active = false;
    if (W.fetch === tap.fetch) W.fetch = tap.origFetch;
    const XP = W.XMLHttpRequest && W.XMLHttpRequest.prototype;
    if (XP && XP.open === tap.xhrOpen) XP.open = tap.origOpen;
    if (XP && XP.send === tap.xhrSend) XP.send = tap.origSend;
  }

  // ---------------------------------------------------------------- DOM
  function onForYou() {
    if (location.pathname !== '/home') return false;
    const tabs = [...document.querySelectorAll('[data-testid="primaryColumn"] [role="tablist"] [role="tab"]')];
    if (!tabs.length) return false;
    const idx = tabs.findIndex((t) => t.getAttribute('aria-selected') === 'true');
    return idx === 0; // For you is always the first Home tab
  }
  function tweetIdOf(article) {
    for (const a of article.querySelectorAll('a[href*="/status/"]')) {
      if (!a.querySelector('time')) continue;
      const m = (a.getAttribute('href') || '').match(/\/status\/(\d+)/);
      if (m) return m[1];
    }
    return '';
  }
  function domFacts(article) {
    const un = article.querySelector('[data-testid="User-Name"]');
    let handle = '';
    if (un) {
      for (const a of un.querySelectorAll('a[href^="/"]')) {
        const href = a.getAttribute('href') || '';
        if (/^\/[A-Za-z0-9_]{1,15}$/.test(href)) { handle = href.slice(1); break; }
      }
    }
    const textEl = article.querySelector('[data-testid="tweetText"]');
    const text = textEl ? textEl.textContent || '' : '';
    const ctx = article.querySelector('[data-testid="socialContext"]');
    const ctxText = ctx ? (ctx.textContent || '').trim() : '';
    let isAd = false;
    for (const el of article.querySelectorAll('span')) {
      if (!el.childElementCount && !el.closest('[data-testid="tweetText"], a, div[role="link"]') && /^(?:ad|promoted)$/i.test((el.textContent || '').trim())) { isAd = true; break; }
    }
    let media = 'text only';
    if (article.querySelector('[data-testid="videoPlayer"]')) media = 'video';
    else if (article.querySelector('[data-testid="tweetPhoto"]')) media = 'photo';
    else if (article.querySelector('[data-testid="card.wrapper"]')) media = 'link card';
    return {
      handle,
      name: un ? ((un.querySelector('a span') || {}).textContent || '').trim() : '',
      verified: !!(un && un.querySelector('[data-testid="icon-verified"]')),
      followed: null,
      isReply: /replying to/i.test(article.textContent || ''),
      isRepost: /repost/i.test(ctxText),
      isQuote: article.querySelectorAll('[data-testid="User-Name"]').length > 1,
      isAd,
      media,
      reason: ctxText && !/repost/i.test(ctxText) ? ctxText : '',
      lang: textEl ? textEl.getAttribute('lang') || '' : '',
      hashtags: (text.match(/#[\p{L}\p{N}_]+/gu) || []),
      text,
    };
  }

  function scan() {
    if (!S.enabled || !onForYou()) return;
    let added = 0;
    for (const article of document.querySelectorAll('[data-testid="primaryColumn"] article[data-testid="tweet"]')) {
      try {
        const id = tweetIdOf(article);
        if (!id || article.getAttribute(ATTR) === id) continue;
        article.setAttribute(ATTR, id);
        if (seenIds.has(id)) continue;
        const f = facts.get(id) || domFacts(article);
        seenIds.add(id);
        items.push({
          id,
          seenAt: new Date().toISOString(),
          url: `https://x.com/${f.handle || 'i'}/status/${id}`,
          handle: f.handle,
          name: f.name,
          verified: f.verified,
          followed: f.followed,
          isReply: f.isReply,
          isRepost: f.isRepost,
          isQuote: f.isQuote,
          isAd: f.isAd,
          media: f.media,
          reason: f.reason,
          lang: f.lang,
          hashtags: f.hashtags,
          words: keywords(f.text),
          source: facts.has(id) ? 'graphql' : 'dom',
        });
        added++;
      } catch (e) { /* skip odd posts */ }
    }
    if (added) { persist(); render(); }
  }

  const STOP = new Set(('a an and are as at be been but by can could did do does for from had has have he her his how i if in into is it its ' +
    'just like me more my no not now of on one or our out over so some than that the their them then there these they this to too up us ' +
    'was we were what when which who why will with would you your yours im dont its thats get got all about after any because before ' +
    'being both each even here just make many most much only other own same she should very via new rt amp https http co').split(/\s+/));
  function keywords(text) {
    const extra = new Set((S.stopwords || []).map((w) => String(w).toLowerCase()));
    const words = String(text || '').toLowerCase()
      .replace(/https?:\/\/\S+/g, ' ')
      .replace(/[@#$][\p{L}\p{N}_]+/gu, ' ')
      .match(/[\p{L}][\p{L}\p{N}']{2,}/gu) || [];
    const out = [];
    for (const w of words) {
      const clean = w.replace(/'s$/, '').replace(/'/g, '');
      if (clean.length < 4 || STOP.has(clean) || extra.has(clean) || out.includes(clean)) continue;
      out.push(clean);
      if (out.length >= 8) break;
    }
    return out;
  }

  // ---------------------------------------------------------------- summary
  function top(counter, n) {
    return [...counter.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([key, count]) => ({ key, count }));
  }
  function summary() {
    const n = items.length;
    const pct = (k) => (n ? Math.round((k / n) * 1000) / 10 : 0);
    const c = { followed: 0, notFollowed: 0, unknown: 0, replies: 0, reposts: 0, quotes: 0, ads: 0, verified: 0 };
    const media = new Map(); const accounts = new Map(); const reasons = new Map(); const tags = new Map(); const words = new Map(); const langs = new Map();
    const add = (m, k) => { if (k) m.set(k, (m.get(k) || 0) + 1); };
    for (const r of items) {
      if (r.followed === true) c.followed++; else if (r.followed === false) c.notFollowed++; else c.unknown++;
      if (r.isReply) c.replies++;
      if (r.isRepost) c.reposts++;
      if (r.isQuote) c.quotes++;
      if (r.isAd) c.ads++;
      if (r.verified) c.verified++;
      add(media, r.media);
      add(accounts, r.handle ? '@' + r.handle : '');
      add(reasons, r.reason);
      add(langs, r.lang);
      for (const t of r.hashtags || []) add(tags, t.toLowerCase());
      for (const w of r.words || []) add(words, w);
    }
    const N = Math.max(1, Number(S.topN) || 6);
    return {
      since: auditStart,
      posts: n,
      percent: {
        fromFollowed: pct(c.followed), fromNotFollowed: pct(c.notFollowed), followUnknown: pct(c.unknown),
        replies: pct(c.replies), reposts: pct(c.reposts), quotes: pct(c.quotes), ads: pct(c.ads), verified: pct(c.verified),
      },
      counts: c,
      media: top(media, 10),
      topAccounts: top(accounts, N),
      uniqueAccounts: accounts.size,
      reasons: top(reasons, N),
      hashtags: top(tags, N),
      keywords: top(words, N),
      languages: top(langs, N),
    };
  }

  function today() { return new Date().toISOString().slice(0, 10); }
  function csvCell(v) {
    let s = v == null ? '' : Array.isArray(v) ? v.join(' ') : String(v);
    if (/^[=+\-@]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }
  function download(text, ext, mime) {
    const blob = new Blob([text], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `xactions-${ID}-${today()}.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
  const COLS = ['seenAt', 'handle', 'name', 'verified', 'followed', 'isReply', 'isRepost', 'isQuote', 'isAd', 'media', 'reason', 'lang', 'hashtags', 'words', 'url', 'id', 'source'];
  function exportAs(format) {
    if (format === 'csv') {
      const lines = [COLS.map(csvCell).join(',')].concat(items.map((r) => COLS.map((k) => csvCell(r[k])).join(',')));
      download(lines.join('\r\n'), 'csv', 'text/csv;charset=utf-8');
    } else {
      download(JSON.stringify({ exportedAt: new Date().toISOString(), summary: summary(), posts: items }, null, 2), 'json', 'application/json');
    }
  }

  // ---------------------------------------------------------------- dashboard
  function h(tag, props, kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === 'style') el.style.cssText = v;
      else if (k === 'text') el.textContent = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v);
    }
    for (const kid of [].concat(kids == null ? [] : kids)) if (kid != null) el.append(kid);
    return el;
  }
  const CSS = `
    :host { all: initial; }
    .box { position: fixed; z-index: 2147483000; width: 300px; max-height: 80vh; display: flex; flex-direction: column; background: #15202b; color: #e7e9ea;
      border: 1px solid #38444d; border-radius: 12px; font: 12px/1.4 system-ui, sans-serif; box-shadow: 0 6px 24px rgba(0,0,0,.4); }
    .head { display: flex; align-items: center; gap: 6px; padding: 8px 10px; cursor: move; border-bottom: 1px solid #38444d; user-select: none; }
    .head b { flex: 1; font-size: 13px; }
    .head button { background: none; border: 0; color: #8b98a5; cursor: pointer; font-size: 14px; padding: 0 4px; }
    .body { padding: 8px 10px; overflow: auto; }
    .collapsed .body { display: none; }
    .muted { color: #8b98a5; }
    .bar { display: flex; align-items: center; gap: 6px; margin: 2px 0; }
    .bar span:first-child { width: 110px; } .bar .track { flex: 1; height: 6px; background: #38444d; border-radius: 3px; overflow: hidden; }
    .bar .fill { height: 100%; background: #1d9bf0; } .bar .v { width: 42px; text-align: right; color: #8b98a5; }
    h4 { margin: 8px 0 2px; font-size: 12px; color: #8b98a5; font-weight: 600; }
    ol { margin: 0; padding-left: 18px; } li { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .row { display: flex; gap: 6px; margin-top: 8px; }
    .row button { flex: 1; background: #1d9bf0; color: #fff; border: 0; border-radius: 999px; padding: 5px 8px; cursor: pointer; font-size: 12px; }
    .row button.alt { background: #38444d; }
  `;
  const ui = {};
  function buildPanel() {
    const host = h('div', { id: 'xactions-' + ID });
    const root = host.attachShadow({ mode: 'open' });
    root.append(h('style', { text: CSS }));
    const pos = lsGet('panelPos', { right: 12, top: 60 });
    const box = h('div', { class: 'box', style: `right:${Number(pos.right) || 12}px;top:${Number(pos.top) || 60}px;` });
    if (lsGet('collapsed', false)) box.classList.add('collapsed');
    const master = h('input', { type: 'checkbox', title: 'Audit on' });
    master.addEventListener('change', () => (master.checked ? api.on() : api.off()));
    ui.master = master;
    const head = h('div', { class: 'head' }, [
      master, h('b', { text: '🔎 For You Audit' }),
      h('button', { title: 'Collapse', text: '▾', onclick: () => { box.classList.toggle('collapsed'); lsSet('collapsed', box.classList.contains('collapsed')); } }),
      h('button', { title: 'Close (the data is kept)', text: '✕', onclick: () => api.destroy() }),
    ]);
    ui.content = h('div');
    const body = h('div', { class: 'body' }, [
      ui.content,
      h('div', { class: 'row' }, [
        h('button', { text: 'JSON', onclick: () => exportAs('json') }),
        h('button', { text: 'CSV', onclick: () => exportAs('csv') }),
        h('button', { class: 'alt', text: 'New audit', onclick: () => { if (confirm('Clear this audit and start over?')) api.clear(); } }),
      ]),
    ]);
    box.append(head, body);
    root.append(box);
    head.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button, input')) return;
      const sx = e.clientX; const sy = e.clientY;
      const r = box.getBoundingClientRect();
      const move = (ev) => {
        box.style.right = Math.max(0, innerWidth - r.right - (ev.clientX - sx)) + 'px';
        box.style.top = Math.max(0, r.top + ev.clientY - sy) + 'px';
      };
      const up = () => {
        removeEventListener('pointermove', move);
        removeEventListener('pointerup', up);
        lsSet('panelPos', { right: parseInt(box.style.right, 10), top: parseInt(box.style.top, 10) });
      };
      addEventListener('pointermove', move);
      addEventListener('pointerup', up);
    });
    ui.host = host;
    document.body.appendChild(host);
    render();
  }
  function bar(label, value) {
    return h('div', { class: 'bar' }, [
      h('span', { text: label }),
      h('div', { class: 'track' }, h('div', { class: 'fill', style: `width:${Math.min(100, Math.max(0, value))}%` })),
      h('span', { class: 'v', text: value + '%' }),
    ]);
  }
  function list(title, rows) {
    if (!rows.length) return null;
    return [h('h4', { text: title }), h('ol', {}, rows.map((r) => h('li', { text: `${r.key} (${r.count})` })))];
  }
  function render() {
    if (!ui.content) return;
    ui.master.checked = !!S.enabled;
    const s = summary();
    const status = !S.enabled ? 'Paused.' : onForYou() ? 'Watching For You.' : 'Waiting: open the For you tab on Home.';
    const p = s.percent;
    const n = s.posts || 1;
    ui.content.replaceChildren(
      h('div', { class: 'muted', text: `${s.posts} posts, ${s.uniqueAccounts} accounts since ${s.since.slice(0, 10)}. ${status}` }),
      bar('From followed', p.fromFollowed),
      bar('Not followed', p.fromNotFollowed),
      p.followUnknown ? bar('Follow unknown', p.followUnknown) : null,
      bar('Verified authors', p.verified),
      bar('Replies', p.replies),
      bar('Reposts', p.reposts),
      bar('Quotes', p.quotes),
      bar('Ads', p.ads),
      h('h4', { text: 'Media' }),
      ...s.media.map((m) => bar(m.key, Math.round((m.count / n) * 1000) / 10)),
      ...(list('Top accounts', s.topAccounts) || []),
      ...(list('Why it was shown', s.reasons) || []),
      ...(list('Hashtags', s.hashtags) || []),
      ...(list('Keywords', s.keywords) || []),
    );
  }

  let timer = 0;
  function schedule() {
    if (timer) return;
    timer = setTimeout(() => { timer = 0; scan(); }, 200);
  }
  let observer = null;
  let lastPath = location.pathname;
  function observe() {
    if (observer) return;
    observer = new MutationObserver(() => {
      if (location.pathname !== lastPath) { lastPath = location.pathname; render(); }
      schedule();
    });
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-selected'] });
  }

  const api = {
    on() { S.enabled = true; saveSettings(); render(); scan(); console.log(TAG, 'Auditing For You.'); },
    off() { S.enabled = false; saveSettings(); render(); console.log(TAG, 'Paused.'); },
    start() { api.on(); },
    stop() { api.off(); },
    settings(patch) {
      if (patch && typeof patch === 'object') {
        for (const k of Object.keys(patch)) if (Object.prototype.hasOwnProperty.call(CONFIG, k)) S[k] = patch[k];
        saveSettings(); render();
      }
      return JSON.parse(JSON.stringify(S));
    },
    summary,
    data() { return JSON.parse(JSON.stringify(items)); },
    export(format) { exportAs(format === 'csv' ? 'csv' : 'json'); },
    clear() {
      items = []; seenIds.clear();
      auditStart = new Date().toISOString();
      lsSet('startedAt', auditStart); lsSet('items', items);
      for (const el of document.querySelectorAll('[' + ATTR + ']')) el.removeAttribute(ATTR);
      render(); scan();
    },
    destroy() {
      if (observer) observer.disconnect();
      observer = null;
      clearTimeout(timer);
      removeTap();
      lsSet('items', items);
      for (const el of document.querySelectorAll('[' + ATTR + ']')) el.removeAttribute(ATTR);
      if (ui.host) ui.host.remove();
      if (W.XActions[ID] === api) delete W.XActions[ID];
      console.log(TAG, 'Removed. The audit data is kept in localStorage.');
    },
  };
  W.XActions[ID] = api;

  installTap();
  buildPanel();
  observe();
  scan();
  console.log(TAG, onForYou() ? 'Auditing For You. Scroll as usual.' : 'Loaded. Open the For you tab on Home to start counting.');
})();
