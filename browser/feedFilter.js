// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🧹 Feed Filter
 * ============================================================
 *
 * @name        feedFilter.js
 * @description Hide posts on any X timeline by keyword, regex, account, language, post type,
 *              link-only posts, engagement bait or crypto shilling, leaving a thin "hidden: reason (show)" stub.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com (any page with a timeline: home, search, a profile, a post)
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. A small panel appears bottom left. Tick the filters you want and type
 *    keywords, accounts and languages, one per line. Settings are saved.
 * 5. Each hidden post leaves a one-line stub. Click "show" to see it.
 *
 * Console:
 *   XActions.feedFilter.off()               show everything again
 *   XActions.feedFilter.on()                filter again
 *   XActions.feedFilter.settings()          current settings
 *   XActions.feedFilter.settings({ keywords: ['giveaway'] })   change and save
 *   XActions.feedFilter.stats()             what was hidden, by reason
 *   XActions.feedFilter.destroy()           remove the panel and restore the page
 *
 * Nothing is clicked and nothing changes on your account: posts are only
 * hidden in this tab. Reload the page to undo everything at once.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * keywords        words or phrases; a post containing any is hidden (case-insensitive)
 * regexes         patterns, either "pattern" (case-insensitive) or "/pattern/flags"
 * accounts        handles without @; their posts and reposts are hidden
 * replyFilter     on a post page: "all", "verifiedOnly" (hide unverified replies)
 *                 or "unverifiedOnly" (hide verified replies)
 * linkOnly        hide posts whose text is nothing but links
 * engagementBait  hide "like if", "tag a friend", "follow for follow" style posts
 * cryptoShill     hide posts with contract addresses, presale, 100x, "join my telegram" and similar
 * cryptoThreshold how many crypto signals a post needs before it is hidden
 * hideReposts / hideQuotes / hideReplies   hide those post types in timelines
 * hideLanguages   language codes to hide (X's own detection, e.g. "ja", "es")
 * onlyLanguages   when not empty, hide every post not in these languages
 * showStub        leave a "hidden: reason (show)" line; false collapses the post entirely
 */
(() => {
  'use strict';

  const CONFIG = {
    keywords: [],                // e.g. ['giveaway', 'sponsored']
    regexes: [],                 // e.g. ['\\bairdrop\\b', '/^gm$/i']
    accounts: [],                // handles without @
    replyFilter: 'all',          // 'all' | 'verifiedOnly' | 'unverifiedOnly' (post pages)
    linkOnly: false,             // hide posts that are only links
    engagementBait: true,        // hide engagement bait phrasing
    cryptoShill: false,          // hide crypto shill posts
    cryptoThreshold: 2,          // signals needed to count as a shill post
    hideReposts: false,          // hide reposts in timelines
    hideQuotes: false,           // hide quote posts in timelines
    hideReplies: false,          // hide replies shown in timelines (not on post pages)
    hideLanguages: [],           // e.g. ['ja', 'tr']
    onlyLanguages: [],           // e.g. ['en'] hides everything else
    showStub: true,              // leave a one-line stub with a show button
    enabled: true,               // master switch, also toggled from the panel
  };

  // In the userscript build `window` is the page window; keep using it for
  // fetch/XHR so the tap sees what the X app downloads.
  const W = window;
  const ID = 'feedFilter';
  const NS = 'xactions.' + ID + '.';
  const TAG = '🧹 [feedFilter]';
  const ATTR = 'data-xa-feedfilter';
  const STUB_ATTR = 'data-xa-feedfilter-stub';

  W.XActions = W.XActions || {};
  if (W.XActions[ID] && typeof W.XActions[ID].destroy === 'function') {
    try { W.XActions[ID].destroy(); } catch (e) { /* old copy already gone */ }
  }

  // ---------------------------------------------------------------- storage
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
  // Saved values win unless the CONFIG default for that option was changed
  // since they were saved (for example in the userscript settings form).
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

  const counts = lsGet('counts', {});
  let countsDirty = false;
  const counted = new Set(); // post ids already counted, so re-checks do not count twice
  function bump(reason, id) {
    if (counted.has(id)) return;
    counted.add(id);
    if (counted.size > 20000) counted.clear();
    const key = reason.split(':')[0];
    counts[key] = (counts[key] || 0) + 1;
    countsDirty = true;
  }

  // ---------------------------------------------------------------- GraphQL tap
  // Reads the timeline JSON the page already downloads. Never alters it.
  const GQL = /\/i\/api\/graphql\//;
  const info = new Map(); // displayed tweet id -> facts from the response
  const tap = { active: true, fetch: null, origFetch: null, xhrOpen: null, xhrSend: null, origOpen: null, origSend: null };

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
      following: !!(legacy.following || rel.following),
    };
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
  function textOf(t) {
    const note = t.note_tweet && t.note_tweet.note_tweet_results && t.note_tweet.note_tweet_results.result;
    return (note && note.text) || t.legacy.full_text || '';
  }
  function ingest(payload) {
    if (!tap.active) return;
    const items = [];
    try { walk(payload, '', items, 0); } catch (e) { return; }
    for (const { item } of items) {
      try {
        const t = unwrap(item.tweet_results.result);
        if (!t) continue;
        const leg = t.legacy;
        const rt = unwrap(leg.retweeted_status_result && leg.retweeted_status_result.result);
        const shown = rt || t;
        const sl = shown.legacy;
        const author = userOf(shown.core && shown.core.user_results);
        const reposter = rt ? userOf(t.core && t.core.user_results) : null;
        const urls = ((sl.entities && sl.entities.urls) || []).map((u) => u.expanded_url || u.url).filter(Boolean);
        info.set(shown.rest_id, {
          text: textOf(shown),
          lang: sl.lang || '',
          author,
          reposter,
          isRepost: !!rt,
          isQuote: !!sl.is_quote_status,
          isReply: !!sl.in_reply_to_status_id_str,
          urls,
          hasCard: !!shown.card,
          hasMedia: !!(sl.extended_entities && sl.extended_entities.media && sl.extended_entities.media.length),
        });
        if (info.size > 5000) info.delete(info.keys().next().value);
      } catch (e) { /* one odd item never stops the batch */ }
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
        if (tap.active && GQL.test(url)) {
          p.then((res) => res.clone().json()).then(ingest).catch(() => { /* not JSON */ });
        }
      } catch (e) { /* never break the page's own fetch */ }
      return p;
    };
    W.fetch = tap.fetch;
    const XP = W.XMLHttpRequest && W.XMLHttpRequest.prototype;
    if (!XP) return;
    tap.origOpen = XP.open;
    tap.origSend = XP.send;
    tap.xhrOpen = function (method, url, ...rest) {
      this.__xaFeedFilterUrl = String(url || '');
      return tap.origOpen.call(this, method, url, ...rest);
    };
    tap.xhrSend = function (...args) {
      if (tap.active && GQL.test(this.__xaFeedFilterUrl || '')) {
        this.addEventListener('load', () => {
          try { ingest(JSON.parse(this.responseText)); } catch (e) { /* not JSON */ }
        });
      }
      return tap.origSend.apply(this, args);
    };
    XP.open = tap.xhrOpen;
    XP.send = tap.xhrSend;
  }
  function removeTap() {
    tap.active = false;
    // Only unhook when nobody wrapped on top of us; otherwise stay as a passthrough.
    if (W.fetch === tap.fetch) W.fetch = tap.origFetch;
    const XP = W.XMLHttpRequest && W.XMLHttpRequest.prototype;
    if (XP && XP.open === tap.xhrOpen) XP.open = tap.origOpen;
    if (XP && XP.send === tap.xhrSend) XP.send = tap.origSend;
  }

  // ---------------------------------------------------------------- detectors
  const BAIT = [
    /\b(?:like|rt|retweet|repost|share|bookmark)\s+(?:this\s+)?if\b/i,
    /\b(?:like|rt|retweet|repost|follow)\s*(?:\+|&|and)\s*(?:like|rt|retweet|repost|follow|comment|reply)\b/i,
    /\btag\s+(?:a|your|someone|\d+|two|three)\s+(?:\w+\s+)?(?:friends?|frens?|people|mates?)\b/i,
    /\bfollow\s+(?:me|us)\s+(?:for|to)\s+(?:more|daily)\b/i,
    /\bfollow\s+(?:for\s+follow|back)\b|\bf4f\b|\bfollow\s*train\b/i,
    /\bfollow\s+everyone\s+who\s+(?:likes|retweets|reposts|comments|replies)\b/i,
    /\b(?:comment|reply|type|drop|say)\s+["'“]?(?:yes|gm|hi|me|done|a|an|your)\b[^.!?\n]{0,30}\b(?:below|and\s+i|for\s+a|if)\b/i,
    /\bwho\s+else\b[^?\n]{0,60}\?/i,
    /\b(?:do\s*n[o']?t|do\s+not)\s+scroll\b/i,
    /\bif\s+you\s+(?:see|read|are\s+reading)\s+this\b/i,
    /\b(?:agree|thoughts)\s*\?\s*$/i,
    /\bgiveaway\b/i,
    /\bwrong\s+answers\s+only\b/i,
    /\bbookmark\s+(?:this|for\s+later)\b/i,
  ];
  const CRYPTO_WORDS = /\b(?:presale|pre-sale|airdrop|stealth\s+launch|fair\s+launch|ape(?:d)?\s+in|low\s*cap|gem\s+alert|hidden\s+gem|moonshot|to\s+the\s+moon|dyor|nfa|wagmi|whitelist|wl\s+spots?|mint\s+(?:is\s+)?live|send\s+it|next\s+\d+x|ca\s*:|contract\s*:|join\s+(?:our|my)\s+(?:telegram|tg|discord)|t\.me\/|pump\.fun|dexscreener|memecoin|degen|rug\s*proof|lp\s+(?:locked|burned))\b/gi;
  const MULTIPLIER = /\b\d{2,5}x\b/gi;
  const CASHTAG = /(?:^|\s)\$[A-Za-z][A-Za-z0-9]{1,9}\b/g;
  const EVM = /\b0x[a-fA-F0-9]{40}\b/;
  const SOL = /\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/g;
  const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

  function base58Len(str) {
    const bytes = [0];
    for (const ch of str) {
      const v = B58.indexOf(ch);
      if (v < 0) return -1;
      let carry = v;
      for (let i = 0; i < bytes.length; i++) {
        carry += bytes[i] * 58;
        bytes[i] = carry & 0xff;
        carry >>= 8;
      }
      while (carry) { bytes.push(carry & 0xff); carry >>= 8; }
    }
    let lead = 0;
    while (lead < str.length && str[lead] === '1') lead++;
    let len = bytes.length;
    while (len > 1 && bytes[len - 1] === 0) len--;
    if (len === 1 && bytes[0] === 0) len = 0;
    return lead + len;
  }
  function hasSolanaAddress(text) {
    for (const m of String(text).match(SOL) || []) {
      if ((/^[A-Za-z]+$/.test(m) && !m.endsWith('pump')) || /^\d+$/.test(m)) continue; // pump.fun mints may be all letters
      if (base58Len(m) === 32) return true;
    }
    return false;
  }
  function cryptoScore(text, urls) {
    let score = 0;
    const all = text + ' ' + urls.join(' ');
    if (EVM.test(all) || hasSolanaAddress(text)) score += 2;
    if (/pump\.fun\/|dexscreener\.com\/|birdeye\.so\/|gmgn\.ai\/|photon-sol\./i.test(all)) score += 2;
    score += (all.match(CRYPTO_WORDS) || []).length;
    score += Math.min(2, (text.match(MULTIPLIER) || []).length);
    const tags = (text.match(CASHTAG) || []).length;
    if (tags >= 2) score += 1;
    return score;
  }
  function isLinkOnly(text, linkCount) {
    if (linkCount < 1) return false;
    const rest = String(text)
      .replace(/https?:\/\/\S+/gi, ' ')
      .replace(/\b[\w-]+(?:\.[\w-]+)+\/\S*/g, ' ')
      .replace(/(?:^|\s)@\w+/g, ' ');
    return !/[\p{L}\p{N}]/u.test(rest);
  }
  function compileRegexes(list) {
    const out = [];
    for (const raw of list || []) {
      const s = String(raw || '').trim();
      if (!s) continue;
      try {
        const m = s.match(/^\/(.+)\/([a-z]*)$/);
        out.push({ src: s, re: m ? new RegExp(m[1], m[2]) : new RegExp(s, 'i') });
      } catch (e) {
        console.warn(TAG, 'Skipping invalid regex:', s);
      }
    }
    return out;
  }
  let compiled = compileRegexes(S.regexes);
  const IGNORE_LANG = new Set(['', 'und', 'zxx', 'qme', 'qht', 'qam', 'qct', 'qst', 'art']);

  // ---------------------------------------------------------------- DOM reading
  function tweetIdOf(article) {
    for (const a of article.querySelectorAll('a[href*="/status/"]')) {
      if (!a.querySelector('time')) continue;
      const m = (a.getAttribute('href') || '').match(/\/status\/(\d+)/);
      if (m) return m[1];
    }
    return '';
  }
  function handleOf(article) {
    const un = article.querySelector('[data-testid="User-Name"]');
    if (!un) return '';
    for (const a of un.querySelectorAll('a[href^="/"]')) {
      const href = a.getAttribute('href') || '';
      if (/^\/[A-Za-z0-9_]{1,15}$/.test(href)) return href.slice(1);
    }
    return '';
  }
  function readArticle(article) {
    const id = tweetIdOf(article);
    const data = (id && info.get(id)) || null;
    const textEl = article.querySelector('[data-testid="tweetText"]');
    const domText = textEl ? textEl.textContent || '' : '';
    const ctx = article.querySelector('[data-testid="socialContext"]');
    const ctxText = ctx ? ctx.textContent || '' : '';
    const userName = article.querySelector('[data-testid="User-Name"]');
    const externalLinks = textEl ? [...textEl.querySelectorAll('a[href]')].filter((a) => !/^\/|^#/.test(a.getAttribute('href') || '')).length : 0;
    const out = {
      id,
      text: data ? data.text : domText,
      lang: data ? data.lang : (textEl && textEl.getAttribute('lang')) || '',
      handle: data ? data.author.handle : handleOf(article),
      reposter: data && data.reposter ? data.reposter.handle : '',
      verified: data ? data.author.verified : !!(userName && userName.querySelector('[data-testid="icon-verified"]')),
      isRepost: data ? data.isRepost : /repost|retweet/i.test(ctxText),
      isQuote: data ? data.isQuote : article.querySelectorAll('[data-testid="User-Name"]').length > 1,
      isReply: data ? data.isReply : /replying to/i.test(article.textContent || ''),
      urls: data ? data.urls : [],
      linkCount: data ? data.urls.length + (data.hasCard ? 1 : 0) : externalLinks + (article.querySelector('[data-testid="card.wrapper"]') ? 1 : 0),
      hasMedia: data ? data.hasMedia : !!article.querySelector('[data-testid="tweetPhoto"], [data-testid="videoPlayer"]'),
    };
    if (!out.reposter && out.isRepost && ctx) {
      const a = ctx.closest('a[href^="/"]') || ctx.querySelector('a[href^="/"]');
      if (a) out.reposter = (a.getAttribute('href') || '').slice(1);
    }
    return out;
  }
  function statusPageId() {
    const m = location.pathname.match(/^\/[^/]+\/status\/(\d+)/);
    return m ? m[1] : '';
  }

  /** Why a post should be hidden, or '' to keep it. */
  function reasonFor(p, ctx) {
    const lowerText = p.text.toLowerCase();
    const accounts = (S.accounts || []).map((a) => String(a).replace(/^@/, '').toLowerCase()).filter(Boolean);
    if (accounts.length) {
      if (accounts.includes(p.handle.toLowerCase())) return 'account: @' + p.handle;
      if (p.reposter && accounts.includes(p.reposter.toLowerCase())) return 'account: reposted by @' + p.reposter;
    }
    for (const kw of S.keywords || []) {
      const k = String(kw || '').trim().toLowerCase();
      if (k && lowerText.includes(k)) return 'keyword: ' + k;
    }
    for (const { src, re } of compiled) {
      re.lastIndex = 0;
      if (re.test(p.text)) return 'regex: ' + src;
    }
    if (ctx.isConversationReply) {
      if (S.replyFilter === 'verifiedOnly' && !p.verified) return 'unverified reply';
      if (S.replyFilter === 'unverifiedOnly' && p.verified) return 'verified reply';
    } else {
      if (S.hideReposts && p.isRepost) return 'repost';
      if (S.hideQuotes && p.isQuote) return 'quote post';
      if (S.hideReplies && p.isReply) return 'reply';
    }
    const lang = (p.lang || '').toLowerCase();
    if (!IGNORE_LANG.has(lang)) {
      const hide = (S.hideLanguages || []).map((l) => String(l).toLowerCase());
      const only = (S.onlyLanguages || []).map((l) => String(l).toLowerCase()).filter(Boolean);
      if (hide.includes(lang)) return 'language: ' + lang;
      if (only.length && !only.includes(lang)) return 'language: ' + lang;
    }
    if (S.linkOnly && !p.hasMedia && isLinkOnly(p.text, p.linkCount)) return 'link only';
    if (S.engagementBait) {
      for (const re of BAIT) if (re.test(p.text)) return 'engagement bait';
    }
    if (S.cryptoShill && cryptoScore(p.text, p.urls) >= Math.max(1, Number(S.cryptoThreshold) || 2)) return 'crypto shill';
    return '';
  }

  // ---------------------------------------------------------------- hiding
  function makeStub(reason, onShow) {
    const stub = document.createElement('div');
    stub.setAttribute(STUB_ATTR, '1');
    stub.style.cssText = 'font:12px/1.4 system-ui,sans-serif;color:#8b98a5;padding:4px 16px;border-bottom:1px solid rgba(139,152,165,.2);';
    stub.append(document.createTextNode('hidden: ' + reason + ' ('));
    const btn = document.createElement('a');
    btn.href = '#';
    btn.textContent = 'show';
    btn.style.cssText = 'color:#1d9bf0;cursor:pointer;text-decoration:none;';
    btn.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); onShow(); });
    stub.append(btn, document.createTextNode(')'));
    return stub;
  }
  function hideCell(cell, reason) {
    const inner = cell.firstElementChild;
    if (!inner || inner.hasAttribute(STUB_ATTR)) return;
    inner.style.display = 'none';
    cell.setAttribute(ATTR + '-hidden', reason);
    if (S.showStub) {
      cell.appendChild(makeStub(reason, () => {
        restoreCell(cell);
        cell.setAttribute(ATTR + '-shown', '1');
      }));
    }
  }
  function restoreCell(cell) {
    for (const stub of cell.querySelectorAll('[' + STUB_ATTR + ']')) stub.remove();
    const inner = cell.firstElementChild;
    if (inner && cell.hasAttribute(ATTR + '-hidden')) inner.style.display = '';
    cell.removeAttribute(ATTR + '-hidden');
  }

  function processCell(cell, focalArticle) {
    const article = cell.querySelector('article[data-testid="tweet"]');
    if (!article) return;
    const id = tweetIdOf(article) || 'x';
    if (cell.getAttribute(ATTR) === id) return; // already checked this post
    if (cell.getAttribute(ATTR)) restoreCell(cell); // cell reused for another post
    cell.setAttribute(ATTR, id);
    cell.removeAttribute(ATTR + '-shown');
    if (focalArticle && article === focalArticle) return; // never hide the post you opened
    const p = readArticle(article);
    const isConversationReply = !!(focalArticle &&
      (focalArticle.compareDocumentPosition(article) & Node.DOCUMENT_POSITION_FOLLOWING));
    const reason = reasonFor(p, { isConversationReply });
    if (reason) {
      hideCell(cell, reason);
      bump(reason, id);
    }
  }
  function findFocal() {
    const sid = statusPageId();
    if (!sid) return null;
    for (const a of document.querySelectorAll('article[data-testid="tweet"]')) {
      if (tweetIdOf(a) === sid) return a;
    }
    return null;
  }
  function scan() {
    if (!S.enabled) return;
    const focal = findFocal();
    for (const cell of document.querySelectorAll('[data-testid="cellInnerDiv"]')) {
      try { processCell(cell, focal); } catch (e) { /* skip odd cells */ }
    }
    if (countsDirty) { countsDirty = false; lsSet('counts', counts); renderCounts(); }
  }
  let timer = 0;
  function schedule() {
    if (timer) return;
    timer = setTimeout(() => { timer = 0; scan(); }, 120);
  }
  function resetAll() {
    for (const cell of document.querySelectorAll('[' + ATTR + ']')) {
      restoreCell(cell);
      cell.removeAttribute(ATTR);
      cell.removeAttribute(ATTR + '-shown');
    }
  }
  function reapply() {
    compiled = compileRegexes(S.regexes);
    resetAll();
    scan();
  }

  let observer = null;
  function observe() {
    if (observer) return;
    observer = new MutationObserver(schedule);
    observer.observe(document.body, { childList: true, subtree: true });
  }

  // ---------------------------------------------------------------- panel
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
    .box { position: fixed; z-index: 2147483000; width: 290px; max-height: 70vh; display: flex; flex-direction: column;
      background: #15202b; color: #e7e9ea; border: 1px solid #38444d; border-radius: 12px; font: 12px/1.4 system-ui, sans-serif;
      box-shadow: 0 6px 24px rgba(0,0,0,.4); }
    .head { display: flex; align-items: center; gap: 6px; padding: 8px 10px; cursor: move; border-bottom: 1px solid #38444d; user-select: none; }
    .head b { flex: 1; font-size: 13px; }
    .head button { background: none; border: 0; color: #8b98a5; cursor: pointer; font-size: 14px; padding: 0 4px; }
    .body { padding: 8px 10px; overflow: auto; }
    .collapsed .body { display: none; }
    label { display: flex; align-items: center; gap: 6px; margin: 3px 0; }
    textarea, select { width: 100%; box-sizing: border-box; background: #192734; color: #e7e9ea; border: 1px solid #38444d;
      border-radius: 6px; font: 12px system-ui, sans-serif; padding: 4px; }
    textarea { height: 44px; resize: vertical; }
    .lbl { color: #8b98a5; margin-top: 6px; }
    .row { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 8px; }
    .row button { flex: 1; background: #1d9bf0; color: #fff; border: 0; border-radius: 999px; padding: 5px 8px; cursor: pointer; font-size: 12px; }
    .row button.alt { background: #38444d; }
    .stats { margin-top: 6px; color: #8b98a5; white-space: pre-line; }
    .on { color: #00ba7c; } .off { color: #f4212e; }
  `;
  const ui = {};
  function buildPanel() {
    const host = h('div', { id: 'xactions-' + ID });
    const root = host.attachShadow({ mode: 'open' });
    root.append(h('style', { text: CSS }));
    const pos = lsGet('panelPos', { left: 12, bottom: 12 });
    const box = h('div', { class: 'box', style: `left:${Number(pos.left) || 12}px;bottom:${Number(pos.bottom) || 12}px;` });
    const state = h('span', { class: S.enabled ? 'on' : 'off', text: S.enabled ? 'on' : 'off' });
    const head = h('div', { class: 'head' }, [
      h('b', { text: '🧹 Feed Filter ' }, state),
      h('button', { title: 'Collapse', text: '▾', onclick: () => box.classList.toggle('collapsed') }),
      h('button', { title: 'Close (restores the page)', text: '✕', onclick: () => api.destroy() }),
    ]);
    const body = h('div', { class: 'body' });
    const check = (key, text) => {
      const input = h('input', { type: 'checkbox' });
      input.checked = !!S[key];
      input.addEventListener('change', () => { S[key] = input.checked; saveSettings(); reapply(); });
      return h('label', {}, [input, text]);
    };
    const list = (key, text, placeholder) => {
      const ta = h('textarea', { placeholder });
      ta.value = (S[key] || []).join('\n');
      ta.addEventListener('change', () => {
        S[key] = ta.value.split('\n').map((s) => s.trim()).filter(Boolean);
        saveSettings(); reapply();
      });
      return [h('div', { class: 'lbl', text }), ta];
    };
    const enabled = h('input', { type: 'checkbox' });
    enabled.checked = !!S.enabled;
    enabled.addEventListener('change', () => (enabled.checked ? api.on() : api.off()));
    ui.enabled = enabled;
    const replySel = h('select', {}, [
      h('option', { value: 'all', text: 'Replies: show all' }),
      h('option', { value: 'verifiedOnly', text: 'Replies: verified accounts only' }),
      h('option', { value: 'unverifiedOnly', text: 'Replies: hide verified accounts' }),
    ]);
    replySel.value = S.replyFilter;
    replySel.addEventListener('change', () => { S.replyFilter = replySel.value; saveSettings(); reapply(); });
    ui.stats = h('div', { class: 'stats' });
    body.append(
      h('label', {}, [enabled, 'Filter on']),
      check('showStub', 'Leave a "hidden" stub'),
      check('engagementBait', 'Engagement bait'),
      check('cryptoShill', 'Crypto shilling'),
      check('linkOnly', 'Posts that are only links'),
      check('hideReposts', 'Reposts'),
      check('hideQuotes', 'Quote posts'),
      check('hideReplies', 'Replies in timelines'),
      h('div', { class: 'lbl', text: 'On a post page' }), replySel,
      ...list('keywords', 'Keywords (one per line)', 'giveaway'),
      ...list('regexes', 'Regex (one per line)', '/\\bairdrop\\b/i'),
      ...list('accounts', 'Accounts (handles)', 'someaccount'),
      ...list('hideLanguages', 'Hide languages (codes)', 'ja'),
      ...list('onlyLanguages', 'Only these languages (codes)', 'en'),
      ui.stats,
      h('div', { class: 'row' }, [
        h('button', { text: 'Re-check page', onclick: () => reapply() }),
        h('button', { class: 'alt', text: 'Reset counts', onclick: () => { for (const k of Object.keys(counts)) delete counts[k]; counted.clear(); lsSet('counts', counts); renderCounts(); } }),
      ]),
    );
    box.append(head, body);
    root.append(box);
    // drag
    head.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      const startX = e.clientX; const startY = e.clientY;
      const r = box.getBoundingClientRect();
      const move = (ev) => {
        box.style.left = Math.max(0, r.left + ev.clientX - startX) + 'px';
        box.style.bottom = Math.max(0, innerHeight - r.bottom - (ev.clientY - startY)) + 'px';
      };
      const up = () => {
        removeEventListener('pointermove', move);
        removeEventListener('pointerup', up);
        lsSet('panelPos', { left: parseInt(box.style.left, 10), bottom: parseInt(box.style.bottom, 10) });
      };
      addEventListener('pointermove', move);
      addEventListener('pointerup', up);
    });
    ui.host = host;
    ui.state = state;
    document.body.appendChild(host);
    renderCounts();
  }
  function renderCounts() {
    if (!ui.stats) return;
    const entries = Object.entries(counts).sort((a, b) => b[1] - a[1]);
    const total = entries.reduce((s, [, n]) => s + n, 0);
    ui.stats.textContent = total
      ? 'Hidden so far: ' + total + '\n' + entries.map(([k, n]) => '  ' + k + ': ' + n).join('\n')
      : 'Nothing hidden yet.';
  }
  function renderState() {
    if (!ui.state) return;
    ui.state.textContent = S.enabled ? 'on' : 'off';
    ui.state.className = S.enabled ? 'on' : 'off';
    if (ui.enabled) ui.enabled.checked = !!S.enabled;
  }

  // ---------------------------------------------------------------- API
  const api = {
    on() { S.enabled = true; saveSettings(); renderState(); reapply(); console.log(TAG, 'On.'); },
    off() { S.enabled = false; saveSettings(); renderState(); resetAll(); console.log(TAG, 'Off. Everything is visible again.'); },
    start() { api.on(); },
    stop() { api.off(); },
    settings(patch) {
      if (patch && typeof patch === 'object') {
        for (const k of Object.keys(patch)) if (Object.prototype.hasOwnProperty.call(CONFIG, k)) S[k] = patch[k];
        saveSettings(); renderState(); reapply();
      }
      return JSON.parse(JSON.stringify(S));
    },
    stats() { return { ...counts }; },
    data() { return { settings: api.settings(), counts: api.stats(), known: info.size }; },
    test(text) { return reasonFor({ text: String(text), lang: '', handle: '', reposter: '', verified: false, isRepost: false, isQuote: false, isReply: false, urls: [], linkCount: 0, hasMedia: false }, {}); },
    destroy() {
      if (observer) observer.disconnect();
      observer = null;
      clearTimeout(timer);
      removeTap();
      resetAll();
      if (ui.host) ui.host.remove();
      if (W.XActions[ID] === api) delete W.XActions[ID];
      console.log(TAG, 'Removed. Page restored.');
    },
  };
  W.XActions[ID] = api;

  installTap();
  buildPanel();
  observe();
  scan();
  console.log(TAG, S.enabled ? 'Filtering this tab. Use the panel bottom left or XActions.feedFilter.' : 'Loaded but off. XActions.feedFilter.on() to start.');
})();
