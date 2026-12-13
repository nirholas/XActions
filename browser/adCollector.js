// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🗂️ Ad Collector
 * ============================================================
 *
 * @name        adCollector.js
 * @description Log every promoted post X shows you (advertiser, text, link domain, time, timeline)
 *              with stats by advertiser and CSV or JSON export, without clicking any ad.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com (any page with a timeline: home, search, profiles, post replies)
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. Browse as usual. Each ad that appears on screen is logged once, with a
 *    count of how many times it came back. The panel shows the top advertisers.
 * 5. Click "CSV" or "JSON" to download the log.
 *
 * Console:
 *   XActions.adCollector.data()        every logged ad
 *   XActions.adCollector.advertisers() totals per advertiser
 *   XActions.adCollector.export('csv') or export('json')
 *   XActions.adCollector.off() / on()  pause or resume logging
 *   XActions.adCollector.clear()       forget the log
 *   XActions.adCollector.destroy()
 *
 * How ads are found: the timeline JSON X downloads marks ads with
 * promotedMetadata (advertiser, impression id); the script reads that copy and
 * never sends anything. Ads already on screen before you pasted the script are
 * found by their "Ad" label instead (less detail: no advertiser id, domain from
 * the card text). The log stays in this browser's localStorage.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * maxRecords   oldest ads are dropped past this many
 * adLabels     the small label X puts on ads (for the fallback)
 * textLimit    characters of ad text kept per record
 * repeatAfterSec  a returning ad counts as a new impression after this many seconds
 */
(() => {
  'use strict';

  const CONFIG = {
    maxRecords: 3000,            // cap on stored ads
    adLabels: ['Ad', 'Promoted'], // ad label text for the DOM fallback
    textLimit: 400,              // characters of text kept per ad
    repeatAfterSec: 60,          // seconds before the same ad counts again
    enabled: true,               // logging on or off
  };

  const W = window;
  const ID = 'adCollector';
  const NS = 'xactions.' + ID + '.';
  const TAG = '🗂️ [adCollector]';
  const ATTR = 'data-xa-adcollector';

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

  /** @type {Array<object>} */
  let log = lsGet('log', []);
  if (!Array.isArray(log)) log = [];
  const byId = new Map(log.map((r) => [r.id, r]));
  let saveTimer = 0;
  function persist() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      while (log.length > Math.max(10, Number(S.maxRecords) || 3000)) byId.delete(log.shift().id);
      if (!lsSet('log', log) && log.length > 100) {
        // Storage full: drop the oldest quarter and try once more.
        for (const r of log.splice(0, Math.floor(log.length / 4))) byId.delete(r.id);
        lsSet('log', log);
      }
    }, 500);
  }

  // ---------------------------------------------------------------- GraphQL tap
  const GQL = /\/i\/api\/graphql\//;
  const tapped = new Map(); // tweet id -> ad facts from the response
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
    return { id: u.rest_id || '', handle: core.screen_name || legacy.screen_name || '', name: core.name || legacy.name || '' };
  }
  function hostOf(url) {
    try {
      const h = new URL(url).hostname.replace(/^www\./, '');
      return h === 't.co' ? '' : h;
    } catch (e) { return ''; }
  }
  function collectUrls(obj, out, depth) {
    if (!obj || depth > 12) return;
    if (typeof obj === 'string') { if (/^https?:\/\//.test(obj)) out.push(obj); return; }
    if (typeof obj !== 'object') return;
    for (const k in obj) collectUrls(obj[k], out, depth + 1);
  }
  /** Destination link and domain from the post's card and entities. */
  function linkOf(t) {
    const urls = [];
    const card = t.card && (t.card.legacy || t.card);
    const values = {};
    for (const b of (card && card.binding_values) || []) {
      if (b && b.key && b.value) values[b.key] = b.value.string_value || '';
    }
    if (values.unified_card) {
      try {
        const uc = JSON.parse(values.unified_card);
        collectUrls(uc.destination_objects, urls, 0);
      } catch (e) { /* not JSON */ }
    }
    for (const key of ['website_dest_url', 'website_url', 'card_url']) if (values[key]) urls.push(values[key]);
    for (const u of (t.legacy.entities && t.legacy.entities.urls) || []) if (u.expanded_url) urls.push(u.expanded_url);
    const url = urls.find((u) => hostOf(u)) || '';
    return { url, domain: hostOf(url) || String(values.vanity_url || values.domain || '').replace(/^www\./, '') };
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
  function operationName(url) {
    const m = String(url || '').match(/\/graphql\/[^/]+\/([A-Za-z0-9_]+)/);
    return m ? m[1] : '';
  }
  function ingest(payload, url) {
    if (!tap.active) return;
    const items = [];
    try { walk(payload, '', items, 0); } catch (e) { return; }
    const operation = operationName(url);
    for (const { entryId, item } of items) {
      try {
        const pm = item.promotedMetadata;
        if (!pm && !/promoted/i.test(entryId || '')) continue;
        const t = unwrap(item.tweet_results.result);
        if (!t) continue;
        const author = userOf(t.core && t.core.user_results);
        const adv = pm && pm.advertiser_results ? userOf(pm.advertiser_results) : author;
        const note = t.note_tweet && t.note_tweet.note_tweet_results && t.note_tweet.note_tweet_results.result;
        const link = linkOf(t);
        tapped.set(t.rest_id, {
          advertiserId: adv.id || author.id,
          advertiserHandle: adv.handle || author.handle,
          advertiserName: adv.name || author.name,
          authorHandle: author.handle,
          text: (note && note.text) || t.legacy.full_text || '',
          linkUrl: link.url,
          linkDomain: link.domain,
          disclosure: (pm && pm.disclosureType) || '',
          impressionId: (pm && pm.impressionId) || '',
          operation,
        });
        if (tapped.size > 2000) tapped.delete(tapped.keys().next().value);
        const known = byId.get(t.rest_id);
        if (known && known.source === 'dom') { upgrade(known, tapped.get(t.rest_id)); persist(); renderStats(); }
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
      this.__xaAdCollectorUrl = String(url || '');
      return tap.origOpen.call(this, method, url, ...rest);
    };
    tap.xhrSend = function (...args) {
      const url = this.__xaAdCollectorUrl || '';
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
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
  function tweetIdOf(article) {
    for (const a of article.querySelectorAll('a[href*="/status/"]')) {
      if (!a.querySelector('time')) continue;
      const m = (a.getAttribute('href') || '').match(/\/status\/(\d+)/);
      if (m) return m[1];
    }
    return '';
  }
  function hasAdLabel(article) {
    const labels = (S.adLabels || []).map(norm).filter(Boolean);
    for (const el of article.querySelectorAll('span')) {
      if (el.childElementCount || el.closest('[data-testid="tweetText"], div[role="link"], a')) continue;
      if (labels.includes(norm(el.textContent))) return true;
    }
    return false;
  }
  function domFacts(article) {
    const un = article.querySelector('[data-testid="User-Name"]');
    let handle = '';
    let name = '';
    if (un) {
      for (const a of un.querySelectorAll('a[href^="/"]')) {
        const href = a.getAttribute('href') || '';
        if (/^\/[A-Za-z0-9_]{1,15}$/.test(href)) { handle = href.slice(1); break; }
      }
      const first = un.querySelector('a span');
      name = first ? (first.textContent || '').trim() : '';
    }
    const textEl = article.querySelector('[data-testid="tweetText"]');
    let domain = '';
    const card = article.querySelector('[data-testid="card.wrapper"]');
    if (card) {
      for (const el of card.querySelectorAll('span, div')) {
        if (el.childElementCount) continue;
        const m = (el.textContent || '').trim().match(/^(?:From\s+)?((?:[a-z0-9-]+\.)+[a-z]{2,})$/i);
        if (m) { domain = m[1].toLowerCase().replace(/^www\./, ''); break; }
      }
    }
    return { advertiserId: '', advertiserHandle: handle, advertiserName: name, authorHandle: handle, text: textEl ? textEl.textContent || '' : '', linkUrl: '', linkDomain: domain, disclosure: '', impressionId: '', operation: '' };
  }
  function pageTimeline() {
    const p = location.pathname;
    if (p === '/home') {
      const tab = document.querySelector('[data-testid="primaryColumn"] [role="tab"][aria-selected="true"]');
      return 'home: ' + (tab ? (tab.textContent || '').trim() : 'unknown tab');
    }
    if (p.startsWith('/search')) return 'search';
    if (/\/status\/\d+/.test(p)) return 'post replies';
    if (p.startsWith('/i/') || p.startsWith('/explore')) return p.split('/').slice(0, 3).join('/');
    return 'profile';
  }
  const OP_LABEL = {
    HomeTimeline: 'home: For you', HomeLatestTimeline: 'home: Following', SearchTimeline: 'search',
    TweetDetail: 'post replies', UserTweets: 'profile', UserTweetsAndReplies: 'profile replies', UserMedia: 'profile media',
    ListLatestTweetsTimeline: 'list', ExplorePage: 'explore', GenericTimelineById: 'explore',
  };

  // Replace a label-only record's guesses with the response's details.
  function upgrade(r, facts) {
    Object.assign(r, {
      advertiserId: facts.advertiserId, advertiserHandle: facts.advertiserHandle, advertiserName: facts.advertiserName,
      linkUrl: facts.linkUrl, linkDomain: facts.linkDomain || r.linkDomain, disclosure: facts.disclosure, source: 'graphql',
      text: String(facts.text || r.text).slice(0, Number(S.textLimit) || 400),
    });
  }

  const lastImpression = new Map();
  function record(id, facts, source) {
    const now = new Date();
    const iso = now.toISOString();
    const last = lastImpression.get(id) || 0;
    if (now.getTime() - last < (Number(S.repeatAfterSec) || 60) * 1000) return;
    lastImpression.set(id, now.getTime());
    const timeline = (facts.operation && OP_LABEL[facts.operation]) || pageTimeline();
    let r = byId.get(id);
    if (!r) {
      r = {
        id,
        url: `https://x.com/${facts.authorHandle || 'i'}/status/${id}`,
        firstSeen: iso,
        lastSeen: iso,
        impressions: 0,
        advertiserId: facts.advertiserId,
        advertiserHandle: facts.advertiserHandle,
        advertiserName: facts.advertiserName,
        text: String(facts.text || '').slice(0, Number(S.textLimit) || 400),
        linkUrl: facts.linkUrl,
        linkDomain: facts.linkDomain,
        disclosure: facts.disclosure,
        timelines: [],
        source,
      };
      log.push(r);
      byId.set(id, r);
    } else if (source === 'graphql' && r.source === 'dom') {
      upgrade(r, facts);
    }
    r.impressions++;
    r.lastSeen = iso;
    if (!r.timelines.includes(timeline)) r.timelines.push(timeline);
    persist();
    renderStats();
  }

  function scan() {
    if (!S.enabled) return;
    for (const article of document.querySelectorAll('article[data-testid="tweet"]')) {
      try {
        const id = tweetIdOf(article);
        if (!id || article.getAttribute(ATTR) === id) continue;
        const t = tapped.get(id);
        if (t) { article.setAttribute(ATTR, id); record(id, t, 'graphql'); continue; }
        if (hasAdLabel(article)) { article.setAttribute(ATTR, id); record(id, domFacts(article), 'dom'); }
      } catch (e) { /* skip odd posts */ }
    }
  }
  let timer = 0;
  function schedule() {
    if (timer) return;
    timer = setTimeout(() => { timer = 0; scan(); }, 150);
  }
  let observer = null;
  function observe() {
    if (observer) return;
    observer = new MutationObserver(schedule);
    observer.observe(document.body, { childList: true, subtree: true });
  }

  // ---------------------------------------------------------------- stats + export
  function advertisers() {
    const map = new Map();
    for (const r of log) {
      const key = (r.advertiserHandle || r.advertiserName || 'unknown').toLowerCase();
      const a = map.get(key) || { handle: r.advertiserHandle, name: r.advertiserName, ads: 0, impressions: 0, domains: [] };
      a.ads++;
      a.impressions += r.impressions || 0;
      if (r.linkDomain && !a.domains.includes(r.linkDomain)) a.domains.push(r.linkDomain);
      map.set(key, a);
    }
    return [...map.values()].sort((x, y) => y.impressions - x.impressions || y.ads - x.ads);
  }
  function today() { return new Date().toISOString().slice(0, 10); }
  function csvCell(v) {
    let s = v == null ? '' : Array.isArray(v) ? v.join('; ') : String(v);
    if (/^[=+\-@]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }
  function toCSV(rows, cols) {
    return [cols.map(csvCell).join(','), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))].join('\r\n');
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
  const COLS = ['firstSeen', 'lastSeen', 'impressions', 'advertiserHandle', 'advertiserName', 'advertiserId', 'text', 'linkDomain', 'linkUrl', 'timelines', 'disclosure', 'url', 'id', 'source'];
  function exportAs(format) {
    if (format === 'csv') download(toCSV(log, COLS), 'csv', 'text/csv;charset=utf-8');
    else download(JSON.stringify({ exportedAt: new Date().toISOString(), ads: log, advertisers: advertisers() }, null, 2), 'json', 'application/json');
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
    .box { position: fixed; z-index: 2147483000; width: 300px; background: #15202b; color: #e7e9ea; border: 1px solid #38444d;
      border-radius: 12px; font: 12px/1.4 system-ui, sans-serif; box-shadow: 0 6px 24px rgba(0,0,0,.4); }
    .head { display: flex; align-items: center; gap: 6px; padding: 8px 10px; cursor: move; border-bottom: 1px solid #38444d; user-select: none; }
    .head b { flex: 1; font-size: 13px; }
    .head button { background: none; border: 0; color: #8b98a5; cursor: pointer; font-size: 14px; padding: 0 4px; }
    .body { padding: 8px 10px; }
    .collapsed .body { display: none; }
    .sum { color: #8b98a5; margin-bottom: 6px; }
    table { width: 100%; border-collapse: collapse; }
    td { padding: 2px 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 150px; }
    td.n { text-align: right; color: #8b98a5; width: 46px; }
    .row { display: flex; gap: 6px; margin-top: 8px; }
    .row button { flex: 1; background: #1d9bf0; color: #fff; border: 0; border-radius: 999px; padding: 5px 8px; cursor: pointer; font-size: 12px; }
    .row button.alt { background: #38444d; }
    a { color: #1d9bf0; text-decoration: none; }
  `;
  const ui = {};
  function buildPanel() {
    const host = h('div', { id: 'xactions-' + ID });
    const root = host.attachShadow({ mode: 'open' });
    root.append(h('style', { text: CSS }));
    const pos = lsGet('panelPos', { left: 12, bottom: 12 });
    const box = h('div', { class: 'box', style: `left:${Number(pos.left) || 12}px;bottom:${Number(pos.bottom) || 12}px;` });
    if (lsGet('collapsed', false)) box.classList.add('collapsed');
    const master = h('input', { type: 'checkbox', title: 'Logging' });
    master.addEventListener('change', () => (master.checked ? api.on() : api.off()));
    ui.master = master;
    const head = h('div', { class: 'head' }, [
      master, h('b', { text: '🗂️ Ad Collector' }),
      h('button', { title: 'Collapse', text: '▾', onclick: () => { box.classList.toggle('collapsed'); lsSet('collapsed', box.classList.contains('collapsed')); } }),
      h('button', { title: 'Close (the log is kept)', text: '✕', onclick: () => api.destroy() }),
    ]);
    ui.sum = h('div', { class: 'sum' });
    ui.table = h('table');
    const body = h('div', { class: 'body' }, [
      ui.sum, ui.table,
      h('div', { class: 'row' }, [
        h('button', { text: 'CSV', onclick: () => exportAs('csv') }),
        h('button', { text: 'JSON', onclick: () => exportAs('json') }),
        h('button', { class: 'alt', text: 'Clear', onclick: () => { if (confirm('Forget all logged ads?')) api.clear(); } }),
      ]),
    ]);
    box.append(head, body);
    root.append(box);
    head.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button, input')) return;
      const sx = e.clientX; const sy = e.clientY;
      const r = box.getBoundingClientRect();
      const move = (ev) => {
        box.style.left = Math.max(0, r.left + ev.clientX - sx) + 'px';
        box.style.bottom = Math.max(0, innerHeight - r.bottom - (ev.clientY - sy)) + 'px';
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
    document.body.appendChild(host);
    renderStats();
  }
  function renderStats() {
    if (!ui.table) return;
    ui.master.checked = !!S.enabled;
    const advs = advertisers();
    const imps = log.reduce((s, r) => s + (r.impressions || 0), 0);
    ui.sum.textContent = `${log.length} ads, ${imps} impressions, ${advs.length} advertisers.${S.enabled ? '' : ' Paused.'}`;
    ui.table.replaceChildren(h('tr', {}, [h('td', { text: 'Top advertisers' }), h('td', { class: 'n', text: 'ads' }), h('td', { class: 'n', text: 'seen' })]));
    for (const a of advs.slice(0, 8)) {
      const who = a.handle
        ? h('a', { href: 'https://x.com/' + encodeURIComponent(a.handle), target: '_blank', rel: 'noopener', text: '@' + a.handle })
        : document.createTextNode(a.name || 'unknown');
      ui.table.append(h('tr', { title: (a.name || '') + (a.domains.length ? ' | ' + a.domains.join(', ') : '') }, [
        h('td', {}, who), h('td', { class: 'n', text: String(a.ads) }), h('td', { class: 'n', text: String(a.impressions) }),
      ]));
    }
  }

  const api = {
    on() { S.enabled = true; saveSettings(); renderStats(); scan(); console.log(TAG, 'Logging ads.'); },
    off() { S.enabled = false; saveSettings(); renderStats(); console.log(TAG, 'Paused.'); },
    start() { api.on(); },
    stop() { api.off(); },
    settings(patch) {
      if (patch && typeof patch === 'object') {
        for (const k of Object.keys(patch)) if (Object.prototype.hasOwnProperty.call(CONFIG, k)) S[k] = patch[k];
        saveSettings(); renderStats();
      }
      return JSON.parse(JSON.stringify(S));
    },
    data() { return JSON.parse(JSON.stringify(log)); },
    advertisers,
    export(format) { exportAs(format === 'csv' ? 'csv' : 'json'); },
    clear() { log = []; byId.clear(); lastImpression.clear(); lsSet('log', log); renderStats(); console.log(TAG, 'Log cleared.'); },
    destroy() {
      if (observer) observer.disconnect();
      observer = null;
      clearTimeout(timer);
      removeTap();
      lsSet('log', log);
      for (const el of document.querySelectorAll('[' + ATTR + ']')) el.removeAttribute(ATTR);
      if (ui.host) ui.host.remove();
      if (W.XActions[ID] === api) delete W.XActions[ID];
      console.log(TAG, 'Removed. The log is kept in localStorage.');
    },
  };
  W.XActions[ID] = api;

  console.log(TAG, `Logging ads (${log.length} already saved). Panel bottom left, or XActions.adCollector.data().`);
  installTap();
  buildPanel();
  observe();
  scan();
})();
