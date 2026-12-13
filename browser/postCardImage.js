// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🖼️ Post Card Image
 * ============================================================
 *
 * @name        postCardImage.js
 * @description Turn a real post on the page into a clean PNG card with author, text, date and
 *              optional counts, in a light or dark theme, drawn from X's own data.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com (any page) where the post you want is visible
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. Press "Pick a post" in the panel, then click the post. On a post's
 *    own page the main post is picked for you.
 * 5. Choose theme, counts and images, then press "Download PNG"
 *
 * The card only shows a real post as X sent it: the text cannot be edited
 * in the panel and there is no way to type your own. Each card prints the
 * post's x.com link at the bottom so anyone can check the original.
 * The avatar and the first photo are drawn only when X's image server
 * allows it (crossOrigin="anonymous"); otherwise you get initials and a
 * gray box with a note. Nothing is uploaded; the PNG is made in your browser.
 *
 * Console: XActions.postCardImage.pick() / .renderId('1234567890') / .download()
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * theme          "light" or "dark"
 * showCounts     draw reply, repost, like and view counts
 * showMedia      try to draw the avatar and the first photo
 * width          card width in CSS pixels (the PNG is twice this for sharpness)
 * maxLines       longest text before it is cut with "continues on X"
 * showFooterLink print the post link at the bottom of the card
 */
(() => {
  'use strict';

  const CONFIG = {
    theme: 'light',        // 'light' or 'dark'
    showCounts: true,      // draw counts under the date
    showMedia: true,       // try avatar and first photo
    width: 600,            // card width in CSS px
    maxLines: 30,          // cut longer text
    showFooterLink: true,  // print the post link at the bottom
  };

  const ID = 'postCardImage';
  const SCALE = 2;
  window.XActions = window.XActions || {};
  if (window.XActions[ID] && typeof window.XActions[ID].destroy === 'function') {
    try { window.XActions[ID].destroy(); } catch (e) { /* ignore */ }
  }

  const today = () => new Date().toISOString().slice(0, 10);
  /** id -> post record from X's responses */
  const store = new Map();
  const state = { picking: false, current: null, note: '' };

  // ---------------------------------------------------------------
  // GraphQL tap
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
        const url = String(typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) || '');
        if (GQL.test(url)) res.clone().json().then((json) => onPayload(json)).catch(() => { /* not JSON */ });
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
          try { onPayload(JSON.parse(this.responseText)); } catch (e) { /* not JSON */ }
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

  function unwrap(result) {
    if (!result) return null;
    const n = result.__typename === 'TweetWithVisibilityResults' ? result.tweet : result;
    return n && n.rest_id && n.legacy ? n : null;
  }

  function parseTweet(raw) {
    const legacy = raw.legacy || {};
    const u = (raw.core && raw.core.user_results && raw.core.user_results.result) || {};
    const ul = u.legacy || {};
    const uc = u.core || {};
    const note = raw.note_tweet && raw.note_tweet.note_tweet_results && raw.note_tweet.note_tweet_results.result;
    let text = (note && note.text) || legacy.full_text || '';
    const media = ((legacy.extended_entities && legacy.extended_entities.media) || (legacy.entities && legacy.entities.media) || []);
    // Drop the trailing t.co link X adds for media, swap other t.co links for their display form
    for (const m of media) if (m.url) text = text.split(m.url).join('');
    const urls = ((note && note.entity_set && note.entity_set.urls) || []).concat((legacy.entities && legacy.entities.urls) || []);
    for (const l of urls) if (l.url && l.display_url) text = text.split(l.url).join(l.display_url);
    const handle = uc.screen_name || ul.screen_name || '';
    return {
      id: raw.rest_id,
      url: `https://x.com/${handle || 'i'}/status/${raw.rest_id}`,
      name: uc.name || ul.name || handle,
      handle,
      verified: !!(u.is_blue_verified || (u.verification && u.verification.verified) || ul.verified),
      avatar: (u.avatar && u.avatar.image_url) || ul.profile_image_url_https || '',
      text: text.trim(),
      createdAt: legacy.created_at ? new Date(legacy.created_at).toISOString() : null,
      counts: {
        replies: legacy.reply_count ?? null,
        reposts: legacy.retweet_count ?? null,
        likes: legacy.favorite_count ?? null,
        views: raw.views && raw.views.count ? parseInt(raw.views.count, 10) : null,
      },
      photos: media.filter((m) => m.type === 'photo' || m.type === 'video' || m.type === 'animated_gif')
        .map((m) => m.media_url_https).filter(Boolean),
      source: 'graphql',
    };
  }

  function onPayload(json) {
    const nodes = [];
    try { collectTweetNodes(json, nodes); } catch (e) { return; }
    for (const n of nodes) {
      try {
        const rt = unwrap(n.legacy.retweeted_status_result && n.legacy.retweeted_status_result.result);
        const main = rt || n;
        store.set(main.rest_id, parseTweet(main));
        const q = unwrap(main.quoted_status_result && main.quoted_status_result.result);
        if (q) store.set(q.rest_id, parseTweet(q));
      } catch (e) { /* skip */ }
    }
    if (store.size > 2000) store.delete(store.keys().next().value);
  }

  // ---------------------------------------------------------------
  // DOM fallback for posts rendered before the script was pasted
  // ---------------------------------------------------------------
  function articleRef(article) {
    const timeEl = article.querySelector('time');
    const link = timeEl && timeEl.closest('a[href*="/status/"]');
    const m = link && (link.getAttribute('href') || '').match(/^\/([A-Za-z0-9_]+)\/status\/(\d+)/);
    return m ? { handle: m[1], id: m[2], timeEl } : null;
  }

  function countFromLabel(el) {
    const label = el ? el.getAttribute('aria-label') || '' : '';
    const m = label.match(/^([\d.,\s]+)/);
    return m ? parseInt(m[1].replace(/[^\d]/g, ''), 10) || 0 : null;
  }

  function parseArticle(article) {
    const ref = articleRef(article);
    if (!ref) return null;
    const nameEl = article.querySelector('[data-testid="User-Name"]');
    const textEl = Array.from(article.querySelectorAll('[data-testid="tweetText"]')).find((e) => !e.closest('div[role="link"]'));
    const avatarImg = article.querySelector('[data-testid="Tweet-User-Avatar"] img');
    const photos = Array.from(article.querySelectorAll('[data-testid="tweetPhoto"] img'))
      .filter((img) => !img.closest('div[role="link"]'))
      .map((img) => (img.getAttribute('src') || '').replace(/\?.*$/, ''))
      .filter((src) => /^https:\/\/pbs\.twimg\.com\//.test(src));
    return {
      id: ref.id,
      url: `https://x.com/${ref.handle}/status/${ref.id}`,
      name: nameEl ? (nameEl.innerText || '').split('\n')[0].trim() : ref.handle,
      handle: ref.handle,
      verified: !!article.querySelector('[data-testid="icon-verified"]'),
      avatar: avatarImg ? avatarImg.getAttribute('src') || '' : '',
      text: textEl ? textEl.innerText.trim() : '',
      createdAt: ref.timeEl.getAttribute('datetime'),
      counts: {
        replies: countFromLabel(article.querySelector('[data-testid="reply"]')),
        reposts: countFromLabel(article.querySelector('[data-testid="retweet"], [data-testid="unretweet"]')),
        likes: countFromLabel(article.querySelector('[data-testid="like"], [data-testid="unlike"]')),
        views: countFromLabel(article.querySelector('a[href$="/analytics"]')),
      },
      photos,
      source: 'dom',
    };
  }

  function recordFor(article) {
    const ref = articleRef(article);
    if (!ref) return null;
    return store.get(ref.id) || parseArticle(article);
  }

  // ---------------------------------------------------------------
  // Drawing
  // ---------------------------------------------------------------
  const THEMES = {
    light: { bg: '#ffffff', text: '#0f1419', muted: '#536471', border: '#cfd9de', box: '#eff3f4', accent: '#1d9bf0' },
    dark: { bg: '#000000', text: '#e7e9ea', muted: '#71767b', border: '#2f3336', box: '#16181c', accent: '#1d9bf0' },
  };
  const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

  function bigAvatar(url) {
    return String(url || '').replace(/_(normal|bigger|mini|x96|200x200)(\.\w+)$/, '_200x200$2');
  }

  function photoUrl(url) {
    const clean = String(url || '').replace(/\?.*$/, '');
    return clean + (/\.(jpe?g|png|webp)$/i.test(clean) ? '?name=small' : '?format=jpg&name=small');
  }

  function loadImage(url) {
    return new Promise((resolve) => {
      if (!/^https:\/\/pbs\.twimg\.com\//.test(url)) return resolve(null);
      const img = new Image();
      let done = false;
      const finish = (v) => { if (!done) { done = true; resolve(v); } };
      img.crossOrigin = 'anonymous';
      img.onload = () => finish(img);
      img.onerror = () => finish(null);
      setTimeout(() => finish(null), 8000);
      img.src = url;
    });
  }

  function isTainted(canvas) {
    try {
      canvas.getContext('2d').getImageData(0, 0, 1, 1);
      return false;
    } catch (e) {
      return true;
    }
  }

  function initials(name, handle) {
    const words = String(name || handle || '?').replace(/[^\p{L}\p{N}\s]/gu, ' ').trim().split(/\s+/).filter(Boolean);
    const letters = words.slice(0, 2).map((w) => Array.from(w)[0].toUpperCase()).join('');
    return letters || '?';
  }

  function colorFor(handle) {
    let h = 0;
    for (const ch of String(handle || '')) h = (h * 31 + ch.charCodeAt(0)) % 360;
    return `hsl(${h}, 55%, 45%)`;
  }

  /** Wrap text to lines that fit maxWidth; keeps blank lines, breaks long words. */
  function wrapText(ctx, text, maxWidth) {
    const lines = [];
    for (const para of String(text || '').split('\n')) {
      if (!para.trim()) { lines.push(''); continue; }
      let line = '';
      for (const word of para.split(/(\s+)/)) {
        if (!word) continue;
        const test = line + word;
        if (ctx.measureText(test).width <= maxWidth) { line = test; continue; }
        if (line.trim()) { lines.push(line.trimEnd()); line = ''; }
        if (/^\s+$/.test(word)) continue;
        if (ctx.measureText(word).width <= maxWidth) { line = word; continue; }
        for (const ch of Array.from(word)) {
          if (ctx.measureText(line + ch).width > maxWidth && line) { lines.push(line); line = ''; }
          line += ch;
        }
      }
      if (line.trim()) lines.push(line.trimEnd());
    }
    while (lines.length && lines[lines.length - 1] === '') lines.pop();
    return lines;
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function formatDate(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    const date = d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
    return `${time} · ${date}`;
  }

  function countsLine(c) {
    const parts = [];
    const add = (n, one, many) => { if (typeof n === 'number') parts.push(`${n.toLocaleString()} ${n === 1 ? one : many}`); };
    add(c.replies, 'Reply', 'Replies');
    add(c.reposts, 'Repost', 'Reposts');
    add(c.likes, 'Like', 'Likes');
    add(c.views, 'View', 'Views');
    return parts.join('   ');
  }

  function drawVerified(ctx, x, y, size) {
    ctx.save();
    ctx.fillStyle = '#1d9bf0';
    ctx.beginPath();
    ctx.arc(x + size / 2, y + size / 2, size / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = size / 7;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(x + size * 0.28, y + size * 0.52);
    ctx.lineTo(x + size * 0.44, y + size * 0.67);
    ctx.lineTo(x + size * 0.73, y + size * 0.36);
    ctx.stroke();
    ctx.restore();
  }

  /**
   * Lay out and draw the card. With dryLayout true only the height is computed.
   * @returns {number} card height in CSS px
   */
  function drawCard(ctx, rec, opts, avatarImg, photoImg, dryLayout) {
    const W = opts.width;
    const pad = 28;
    const t = THEMES[opts.theme] || THEMES.light;
    const inner = W - pad * 2;
    let y = pad;

    if (!dryLayout) {
      ctx.fillStyle = t.bg;
      ctx.fillRect(0, 0, W, ctx.canvas.height / SCALE);
    }

    // Header: avatar, name, handle
    const av = 48;
    if (!dryLayout) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(pad + av / 2, y + av / 2, av / 2, 0, Math.PI * 2);
      ctx.clip();
      if (avatarImg) {
        ctx.drawImage(avatarImg, pad, y, av, av);
      } else {
        ctx.fillStyle = colorFor(rec.handle);
        ctx.fillRect(pad, y, av, av);
        ctx.fillStyle = '#ffffff';
        ctx.font = `600 19px ${FONT}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(initials(rec.name, rec.handle), pad + av / 2, y + av / 2 + 1);
      }
      ctx.restore();
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.font = `700 17px ${FONT}`;
      ctx.fillStyle = t.text;
      let name = rec.name || rec.handle;
      const nameMax = inner - av - 12 - (rec.verified ? 24 : 0);
      while (ctx.measureText(name).width > nameMax && name.length > 1) name = name.slice(0, -2) + '\u2026';
      ctx.fillText(name, pad + av + 12, y + 21);
      if (rec.verified) drawVerified(ctx, pad + av + 12 + ctx.measureText(name).width + 4, y + 7, 18);
      ctx.font = `400 15px ${FONT}`;
      ctx.fillStyle = t.muted;
      ctx.fillText(`@${rec.handle}`, pad + av + 12, y + 42);
    }
    y += av + 16;

    // Text
    ctx.font = `400 20px ${FONT}`;
    let lines = wrapText(ctx, rec.text, inner);
    let cut = false;
    if (lines.length > opts.maxLines) { lines = lines.slice(0, opts.maxLines); cut = true; }
    const lh = 28;
    if (!dryLayout) {
      ctx.fillStyle = t.text;
      lines.forEach((line, i) => ctx.fillText(line, pad, y + 20 + i * lh));
    }
    y += lines.length * lh + (lines.length ? 6 : 0);
    if (cut) {
      if (!dryLayout) {
        ctx.font = `400 15px ${FONT}`;
        ctx.fillStyle = t.accent;
        ctx.fillText('... continues on X', pad, y + 16);
      }
      y += 26;
    }

    // First photo (or a placeholder when it could not be drawn)
    if (opts.showMedia && rec.photos.length) {
      const boxH = photoImg ? Math.min(360, Math.round(inner * (photoImg.naturalHeight / photoImg.naturalWidth || 0.56))) : 70;
      y += 8;
      if (!dryLayout) {
        ctx.save();
        roundRect(ctx, pad, y, inner, boxH, 14);
        ctx.clip();
        if (photoImg) {
          const scale = Math.max(inner / photoImg.naturalWidth, boxH / photoImg.naturalHeight);
          const dw = photoImg.naturalWidth * scale;
          const dh = photoImg.naturalHeight * scale;
          ctx.drawImage(photoImg, pad + (inner - dw) / 2, y + (boxH - dh) / 2, dw, dh);
        } else {
          ctx.fillStyle = t.box;
          ctx.fillRect(pad, y, inner, boxH);
          ctx.fillStyle = t.muted;
          ctx.font = `400 14px ${FONT}`;
          ctx.fillText(`${rec.photos.length} image(s) not included: X did not allow drawing them`, pad + 14, y + boxH / 2 + 5);
        }
        ctx.restore();
        ctx.strokeStyle = t.border;
        ctx.lineWidth = 1;
        roundRect(ctx, pad + 0.5, y + 0.5, inner - 1, boxH - 1, 14);
        ctx.stroke();
      }
      y += boxH + 8;
    }

    // Date
    y += 8;
    if (!dryLayout) {
      ctx.font = `400 15px ${FONT}`;
      ctx.fillStyle = t.muted;
      ctx.fillText(formatDate(rec.createdAt), pad, y + 15);
    }
    y += 24;

    // Counts
    const counts = opts.showCounts ? countsLine(rec.counts || {}) : '';
    if (counts) {
      y += 6;
      if (!dryLayout) {
        ctx.strokeStyle = t.border;
        ctx.beginPath();
        ctx.moveTo(pad, y + 0.5);
        ctx.lineTo(W - pad, y + 0.5);
        ctx.stroke();
        ctx.font = `600 15px ${FONT}`;
        ctx.fillStyle = t.text;
        ctx.fillText(counts, pad, y + 28);
      }
      y += 40;
    }

    // Footer link: lets anyone check the card against the original
    if (opts.showFooterLink) {
      y += 6;
      if (!dryLayout) {
        ctx.font = `400 12px ${FONT}`;
        ctx.fillStyle = t.muted;
        ctx.fillText(rec.url.replace(/^https:\/\//, ''), pad, y + 12);
      }
      y += 18;
    }
    return y + pad - 6;
  }

  async function renderRecord(rec) {
    if (!rec) return null;
    state.current = rec;
    const opts = readOptions();
    let avatarImg = null;
    let photoImg = null;
    if (opts.showMedia) {
      [avatarImg, photoImg] = await Promise.all([
        rec.avatar ? loadImage(bigAvatar(rec.avatar)) : Promise.resolve(null),
        rec.photos[0] ? loadImage(photoUrl(rec.photos[0])) : Promise.resolve(null),
      ]);
    }
    // A canvas stays tainted once a cross-origin image is drawn, so the fallback gets a new one
    const paint = (a, p) => {
      const canvas = document.createElement('canvas');
      const probe = canvas.getContext('2d');
      const h = drawCard(probe, rec, opts, a, p, true);
      canvas.width = opts.width * SCALE;
      canvas.height = Math.ceil(h * SCALE);
      const ctx = canvas.getContext('2d');
      ctx.setTransform(SCALE, 0, 0, SCALE, 0, 0);
      drawCard(ctx, rec, opts, a, p, false);
      return canvas;
    };
    let canvas = paint(avatarImg, photoImg);
    const notes = [];
    if (isTainted(canvas)) {
      canvas = paint(null, null);
      notes.push('X did not allow drawing its images, so initials and a placeholder are used.');
    } else if (opts.showMedia) {
      if (rec.avatar && !avatarImg) notes.push('Avatar could not be loaded for drawing; initials used.');
      if (rec.photos[0] && !photoImg) notes.push('Photo could not be loaded for drawing; placeholder used.');
    }
    if (rec.source === 'dom') notes.push('Read from the page (posts loaded before the script): long text may stop at "Show more".');
    state.note = notes.join(' ');
    state.canvas = canvas;
    showPreview(canvas, rec);
    return canvas;
  }

  function readOptions() {
    return {
      theme: ui.theme ? ui.theme.value : CONFIG.theme,
      showCounts: ui.counts ? ui.counts.checked : CONFIG.showCounts,
      showMedia: ui.media ? ui.media.checked : CONFIG.showMedia,
      width: Math.min(1200, Math.max(320, Number(CONFIG.width) || 600)),
      maxLines: Math.max(3, Number(CONFIG.maxLines) || 30),
      showFooterLink: CONFIG.showFooterLink,
    };
  }

  function download() {
    if (!state.canvas || !state.current) return log('Pick a post first.');
    state.canvas.toBlob((blob) => {
      if (!blob) return log('Could not make the PNG.');
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `xactions-${ID}-${today()}-${state.current.id}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    }, 'image/png');
  }

  // ---------------------------------------------------------------
  // Picking a post
  // ---------------------------------------------------------------
  function pick() {
    state.picking = true;
    document.documentElement.style.cursor = 'crosshair';
    setStatus('Click a post on the page (Esc to cancel).');
  }

  function cancelPick() {
    state.picking = false;
    document.documentElement.style.cursor = '';
  }

  function onPickClick(e) {
    if (!state.picking) return;
    if (ui.host && e.composedPath().includes(ui.host)) return;
    const article = e.target && e.target.closest ? e.target.closest('article[data-testid="tweet"]') : null;
    if (!article) return;
    // Stop X from opening the post: this click only selects it for the card
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    cancelPick();
    const rec = recordFor(article);
    if (!rec) return setStatus('That post has no link (an ad?). Pick another.');
    renderRecord(rec);
  }

  function onKey(e) {
    if (e.key === 'Escape' && state.picking) { cancelPick(); setStatus('Pick cancelled.'); }
  }

  function renderId(id) {
    const key = String(id || '');
    let rec = store.get(key);
    if (!rec) {
      const art = Array.from(document.querySelectorAll('article[data-testid="tweet"]')).find((a) => (articleRef(a) || {}).id === key);
      rec = art ? parseArticle(art) : null;
    }
    if (!rec) { setStatus('That post is not on this page.'); return Promise.resolve(null); }
    return renderRecord(rec);
  }

  function autoPickFocal() {
    const m = location.pathname.match(/^\/[A-Za-z0-9_]+\/status\/(\d+)/);
    if (m) renderId(m[1]);
  }

  // ---------------------------------------------------------------
  // UI
  // ---------------------------------------------------------------
  const CSS = `
    :host{all:initial}
    .box{width:340px;max-height:86vh;display:flex;flex-direction:column;background:#15202b;color:#e7e9ea;font:13px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;border:1px solid #38444d;border-radius:12px;box-shadow:0 8px 28px rgba(0,0,0,.45);overflow:hidden}
    .head{display:flex;align-items:center;gap:6px;padding:8px 10px;background:#1e2732;cursor:move;user-select:none}
    .title{flex:1;font-weight:700}
    .body{padding:10px;display:flex;flex-direction:column;gap:8px;overflow:auto}
    .collapsed .body{display:none}
    button{font:inherit;background:#1d9bf0;color:#fff;border:0;border-radius:999px;padding:5px 12px;cursor:pointer}
    button.ghost{background:transparent;border:1px solid #536471;color:#e7e9ea}
    button.icon{background:transparent;color:#8b98a5;padding:0 6px}
    select{font:inherit;background:#0f1419;color:#e7e9ea;border:1px solid #38444d;border-radius:6px;padding:3px 6px}
    .row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
    label{display:flex;gap:4px;align-items:center}
    .muted{color:#8b98a5;font-size:12px}
    .preview{border:1px solid #38444d;border-radius:8px;overflow:hidden;background:#0f1419}
    .preview canvas{display:block;width:100%;height:auto}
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

  function showPreview(canvas, rec) {
    if (!ui.preview) return;
    ui.preview.textContent = '';
    ui.preview.append(canvas);
    setStatus(`Card for @${rec.handle}, post ${rec.id}. ${state.note}`);
  }

  function rerender() {
    if (state.current) renderRecord(state.current);
  }

  function buildUi() {
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;top:70px;right:16px;z-index:2147483646';
    const root = host.attachShadow({ mode: 'open' });
    root.append(el('style', { text: CSS }));
    const box = el('div', { class: 'box' });
    const head = el('div', { class: 'head' },
      el('span', { class: 'title', text: '🖼️ Post Card Image' }),
      el('button', { class: 'icon', title: 'Collapse', text: '_', onclick: () => box.classList.toggle('collapsed') }),
      el('button', { class: 'icon', title: 'Close', text: 'x', onclick: () => destroy() }));
    ui.theme = el('select', { onchange: rerender },
      el('option', { value: 'light', text: 'Light' }),
      el('option', { value: 'dark', text: 'Dark' }));
    ui.theme.value = CONFIG.theme === 'dark' ? 'dark' : 'light';
    ui.counts = el('input', { type: 'checkbox', onchange: rerender });
    ui.counts.checked = CONFIG.showCounts;
    ui.media = el('input', { type: 'checkbox', onchange: rerender });
    ui.media.checked = CONFIG.showMedia;
    ui.status = el('div', { class: 'muted', text: 'Press "Pick a post", then click a post.' });
    ui.preview = el('div', { class: 'preview' });
    const body = el('div', { class: 'body' },
      el('div', { class: 'row' },
        el('button', { text: 'Pick a post', onclick: () => pick() }),
        el('button', { class: 'ghost', text: 'Download PNG', onclick: () => download() })),
      el('div', { class: 'row' },
        ui.theme,
        el('label', {}, ui.counts, el('span', { text: 'Counts' })),
        el('label', {}, ui.media, el('span', { text: 'Images' }))),
      ui.preview,
      ui.status);
    box.append(head, body);
    root.append(box);
    makeDraggable(host, head);
    document.body.append(host);
    ui.host = host;
  }

  function setStatus(text) {
    if (ui.status) ui.status.textContent = text;
  }
  function log(msg) {
    console.log(`🖼️ [${ID}] ${msg}`);
  }

  function destroy() {
    cancelPick();
    removeTap();
    document.removeEventListener('click', onPickClick, true);
    document.removeEventListener('keydown', onKey, true);
    if (ui.host) ui.host.remove();
  }

  installTap(onPayload);
  buildUi();
  document.addEventListener('click', onPickClick, true);
  document.addEventListener('keydown', onKey, true);
  autoPickFocal();

  window.XActions[ID] = {
    pick,
    renderId,
    download,
    export: download,
    destroy,
    data: () => (state.current ? { ...state.current } : null),
    config: CONFIG,
  };
  log('Ready. Press "Pick a post" in the panel.');
})();
