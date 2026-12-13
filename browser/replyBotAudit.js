// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * ============================================================
 * 🧪 Reply Bot Audit
 * ============================================================
 *
 * @name        replyBotAudit.js
 * @description Score every account replying under a post for bot-likeness from what X's own
 *              responses show, and report the share of likely bots with the reasons for each account.
 * @author      nichxbt (https://x.com/nichxbt)
 * @version     1.0.0
 * @date        2026-12-13
 * @repository  https://github.com/nirholas/XActions
 *
 * ============================================================
 * 📋 USAGE
 * ============================================================
 *
 * 1. Go to x.com/USERNAME/status/POST_ID (the post whose replies you want to audit)
 * 2. Open DevTools (F12 or Cmd+Option+I) and click "Console"
 * 3. Paste this entire script and press Enter
 * 4. Press Start. The page scrolls through the replies; each replier gets a
 *    score and a list of the signals behind it.
 * 5. X hides some replies behind "Show probable spam" or "Show additional
 *    replies". Click those yourself if you want them included: the script
 *    picks them up as they load (it does not click anything itself).
 * 6. Export JSON or CSV, or use the console:
 *    XActions.replyBotAudit.report(), .export('csv')
 *
 * SIGNALS (points add up; edit the weights in CONFIG)
 *  - account younger than newAccountDays                       +2
 *  - default profile photo                                     +2
 *  - handle with a long run of digits (e.g. jane84736251)      +1.5
 *  - very few followers                                        +1
 *  - follows many, followed by few (followers/following low)   +1.5
 *  - more posts per day than maxPostsPerDay, over its lifetime +1.5
 *  - generic reply text ("great project", "nice", only emoji)  +1
 *  - same reply text as other accounts in this thread          +2
 *  - same text posted several times by this account here       +1
 *  - no bio                                                    +0.5
 * Score >= likelyBotAt is "likely bot", >= suspiciousAt is "suspicious".
 *
 * This is a heuristic, not a verdict: real people have default photos and
 * new accounts too. Read the reasons before acting on any account.
 * Read-only: it never follows, mutes, blocks or reports anyone.
 *
 * ============================================================
 * ⚙️ CONFIG
 * ============================================================
 * directOnly        only audit direct replies to the post (false = the whole thread under it)
 * newAccountDays    accounts younger than this many days score the "new account" points
 * handleDigitRun    a run of this many digits in the handle scores points
 * lowFollowers      fewer followers than this scores points
 * followRatio       followers/following below this (with 200+ following) scores points
 * maxPostsPerDay    lifetime posts per day above this scores points
 * likelyBotAt       score at which an account is a likely bot
 * suspiciousAt      score at which an account is suspicious
 * weights           points per signal
 * autoScroll        scroll the replies after Start
 * maxScrolls        hard cap on scrolls per run
 * scrollDelay       ms between scrolls (a random 0 to 40% is added)
 * stallLimit        stop after this many scrolls bring nothing new
 * showTop           how many accounts the panel lists
 */
(() => {
  'use strict';

  const ID = 'replyBotAudit';
  const TITLE = 'Reply Bot Audit';

  const CONFIG = {
    directOnly: true,       // only direct replies to the post
    newAccountDays: 60,     // younger than this = new account
    handleDigitRun: 5,      // this many digits in a row in the handle
    lowFollowers: 10,       // fewer followers than this
    followRatio: 0.1,       // followers/following below this, with 200+ following
    maxPostsPerDay: 50,     // lifetime posts per day above this
    likelyBotAt: 4,         // score for "likely bot"
    suspiciousAt: 2.5,      // score for "suspicious"
    weights: {
      newAccount: 2,
      defaultAvatar: 2,
      digitHandle: 1.5,
      lowFollowers: 1,
      followRatio: 1.5,
      postsPerDay: 1.5,
      genericText: 1,
      repeatedAcross: 2,
      repeatedSelf: 1,
      noBio: 0.5,
    },
    autoScroll: true,       // scroll the replies after Start
    maxScrolls: 60,         // hard cap on scrolls per run
    scrollDelay: 2000,      // ms between scrolls, plus random jitter
    stallLimit: 4,          // stop after N scrolls with nothing new
    showTop: 60,            // accounts listed in the panel
  };

  window.XActions = window.XActions || {};
  const previous = window.XActions[ID];
  if (previous && typeof previous.destroy === 'function') {
    try { previous.destroy(); } catch (e) { /* the old instance is already gone */ }
  }

  const LS_REPORT = `xactions.${ID}.lastReport`;
  const state = { running: false, destroyed: false, added: 0, rateLimited: '', status: 'Ready. Press Start.' };
  const focalId = (location.pathname.match(/\/status\/(\d+)/) || [])[1] || '';
  const posts = new Map(); // id -> post record (focal post, ancestors, replies)

  // Replies that say nothing specific. Compared after lowercasing and stripping
  // punctuation, mentions, links and digits.
  const GENERIC = new Set([
    'nice', 'nice one', 'great', 'great post', 'great project', 'great job', 'good job', 'good project',
    'amazing', 'amazing project', 'awesome', 'wow', 'cool', 'so true', 'true', 'agreed', 'interesting',
    'well said', 'thanks for sharing', 'thank you for sharing', 'love it', 'love this', 'nice post',
    'good', 'perfect', 'excellent', 'bullish', 'lfg', 'to the moon', 'gm', 'gn', 'hi', 'hello', 'yes',
    'great work', 'keep it up', 'keep going', 'big', 'huge', 'facts', 'exactly', 'this', 'based',
    'good luck', 'congrats', 'congratulations', 'nice project', 'very good', 'very nice', 'wonderful',
    'beautiful', 'impressive', 'incredible', 'informative', 'very informative', 'great content',
    'great update', 'good news', 'great news', 'nice update', 'lets go', 'let s go', 'wagmi', 'ser',
  ]);

  // ==========================================
  // SMALL HELPERS
  // ==========================================

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const jitter = (ms) => ms + Math.floor(Math.random() * ms * 0.4);
  const today = () => new Date().toISOString().slice(0, 10);
  const log = (...args) => console.log(`🧪 [XActions ${TITLE}]`, ...args);
  const fmt = (n) => Number(n || 0).toLocaleString('en-US');
  const clip = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

  function csvCell(v) {
    let s = v == null ? '' : String(v);
    // Formula guard for text; numbers we computed (like -2.5) stay numeric.
    if (typeof v !== 'number' && /^[=+\-@]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }

  function toCsv(rows, columns) {
    const lines = [columns.map(csvCell).join(',')];
    for (const r of rows) lines.push(columns.map((c) => csvCell(r[c])).join(','));
    return lines.join('\r\n');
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

  function safeUrl(u) {
    const s = String(u || '');
    return /^https:\/\/(x\.com|pbs\.twimg\.com)\//.test(s) ? s : 'https://x.com/';
  }

  // ==========================================
  // GRAPHQL TAP (reads what X already downloads, never alters it)
  // ==========================================

  const GQL_URL = /\/i\/api\/graphql\//;
  const origFetch = window.fetch;
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  let patchedFetch = null;

  function installTap() {
    if (patchedFetch) return;
    patchedFetch = async function xactionsFetch(...args) {
      const res = await origFetch.apply(this, args);
      try {
        const url = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) || '';
        if (GQL_URL.test(url)) {
          if (res.status === 429) markRateLimit('X answered HTTP 429 (rate limited)');
          res.clone().json().then((body) => onGraphql(body)).catch(() => { /* not JSON */ });
        }
      } catch (e) { /* never break X's own fetch */ }
      return res;
    };
    window.fetch = patchedFetch;
    XMLHttpRequest.prototype.open = function xactionsOpen(method, url, ...rest) {
      this.__xactionsUrl = String(url || '');
      return origOpen.call(this, method, url, ...rest);
    };
    XMLHttpRequest.prototype.send = function xactionsSend(...args) {
      if (this.__xactionsUrl && GQL_URL.test(this.__xactionsUrl)) {
        this.addEventListener('load', () => {
          if (this.status === 429) markRateLimit('X answered HTTP 429 (rate limited)');
          try { onGraphql(JSON.parse(this.responseText)); } catch (e) { /* not JSON */ }
        });
      }
      return origSend.apply(this, args);
    };
  }

  function removeTap() {
    if (!patchedFetch) return;
    if (window.fetch === patchedFetch) window.fetch = origFetch;
    XMLHttpRequest.prototype.open = origOpen;
    XMLHttpRequest.prototype.send = origSend;
    patchedFetch = null;
  }

  function markRateLimit(reason) {
    if (!state.rateLimited) state.rateLimited = reason;
  }

  function collectTweetNodes(node, out) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const item of node) collectTweetNodes(item, out); return; }
    if (typeof node.entryId === 'string' && node.entryId.includes('promoted')) return;
    const candidate = node.__typename === 'TweetWithVisibilityResults' ? node.tweet : node;
    if (candidate && candidate.rest_id && candidate.legacy && typeof candidate.legacy.full_text === 'string') {
      out.push(candidate);
      return;
    }
    for (const key of Object.keys(node)) collectTweetNodes(node[key], out);
  }

  const num = (...vals) => { for (const v of vals) if (typeof v === 'number' && Number.isFinite(v)) return v; return null; };

  /** Profile fields from a user result. X sends either the legacy or the newer core/avatar shape. */
  function userFromResult(userResult) {
    const u = (userResult && (userResult.result || userResult)) || {};
    const legacy = u.legacy || {};
    const core = u.core || {};
    const counts = u.relationship_counts || {};
    const avatarUrl = (u.avatar && u.avatar.image_url) || legacy.profile_image_url_https || '';
    const created = core.created_at || legacy.created_at || '';
    const bio = u.profile_bio && typeof u.profile_bio.description === 'string' ? u.profile_bio.description
      : (typeof legacy.description === 'string' ? legacy.description : null);
    const defaultAvatar = legacy.default_profile_image === true || /default_profile_images/.test(avatarUrl)
      ? true : (avatarUrl || typeof legacy.default_profile_image === 'boolean' ? false : null);
    return {
      id: u.rest_id || '',
      handle: core.screen_name || legacy.screen_name || '',
      name: core.name || legacy.name || '',
      createdAt: created ? new Date(created).toISOString() : null,
      followers: num(legacy.followers_count, counts.followers),
      following: num(legacy.friends_count, counts.following),
      posts: num(legacy.statuses_count),
      defaultAvatar,
      bio,
      verified: !!(u.is_blue_verified || (u.verification && u.verification.verified) || legacy.verified),
      hasProfileData: !!created,
    };
  }

  function normalizeTweet(raw) {
    const legacy = raw.legacy || {};
    const author = userFromResult(raw.core && raw.core.user_results);
    const note = raw.note_tweet && raw.note_tweet.note_tweet_results &&
      raw.note_tweet.note_tweet_results.result && raw.note_tweet.note_tweet_results.result.text;
    return {
      id: raw.rest_id,
      url: `https://x.com/${author.handle || 'i'}/status/${raw.rest_id}`,
      author,
      text: (note || legacy.full_text || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'),
      createdAt: legacy.created_at ? new Date(legacy.created_at).toISOString() : null,
      conversationId: legacy.conversation_id_str || '',
      inReplyToId: legacy.in_reply_to_status_id_str || '',
      hasMedia: !!(legacy.extended_entities && legacy.extended_entities.media && legacy.extended_entities.media.length),
      approx: false,
    };
  }

  function onGraphql(body) {
    if (state.destroyed || !body) return;
    const nodes = [];
    try { collectTweetNodes(body, nodes); } catch (e) { return; }
    let added = 0;
    for (const node of nodes) {
      try {
        if (addPost(normalizeTweet(node))) added++;
      } catch (e) { /* one odd node never stops the batch */ }
    }
    if (added) render();
  }

  function addPost(rec) {
    if (!rec || !rec.id) return false;
    const existing = posts.get(rec.id);
    if (existing && !existing.approx) return false;
    posts.set(rec.id, rec);
    if (!existing) state.added++;
    return true;
  }

  // ==========================================
  // DOM FALLBACK (replies rendered before the script was pasted: text only, no profile data)
  // ==========================================

  function domSweep() {
    const arts = Array.from(document.querySelectorAll('article[data-testid="tweet"]'));
    const focalIndex = arts.findIndex((art) => !!art.querySelector(`a[href*="/status/${focalId}"] time`));
    arts.forEach((art, index) => {
      try {
        const timeEl = art.querySelector('time');
        const anchor = timeEl && timeEl.closest('a[href*="/status/"]');
        const m = anchor && anchor.getAttribute('href').match(/\/([^/]+)\/status\/(\d+)/);
        if (!m || posts.has(m[2])) return;
        const textEl = art.querySelector('[data-testid="tweetText"]');
        const avatar = art.querySelector('[data-testid="Tweet-User-Avatar"] img');
        const isFocal = m[2] === focalId;
        addPost({
          id: m[2],
          url: `https://x.com/${m[1]}/status/${m[2]}`,
          author: {
            id: '', handle: m[1], name: m[1], createdAt: null, followers: null, following: null, posts: null,
            defaultAvatar: avatar ? /default_profile_images/.test(avatar.getAttribute('src') || '') : null,
            bio: null, verified: !!art.querySelector('[data-testid="icon-verified"]'), hasProfileData: false,
          },
          text: textEl ? textEl.innerText : '',
          createdAt: timeEl.getAttribute('datetime'),
          conversationId: '',
          // Rendered below the focal post on its page: treat as a reply to it.
          inReplyToId: !isFocal && focalIndex >= 0 && index > focalIndex ? focalId : '',
          hasMedia: !!art.querySelector('[data-testid="tweetPhoto"]'),
          approx: true,
        });
      } catch (e) { /* skip an article that is still rendering */ }
    });
  }

  // ==========================================
  // SCROLL ENGINE
  // ==========================================

  function rateLimitSeen() {
    if (state.rateLimited) return state.rateLimited;
    const col = document.querySelector('[data-testid="primaryColumn"]') || document.body;
    const retry = Array.from(col.querySelectorAll('button, [role="button"]'))
      .find((b) => /^\s*retry\s*$/i.test(b.textContent || ''));
    if (retry) return 'X shows a "Retry" button: replies stopped loading';
    const toast = document.querySelector('[data-testid="toast"]');
    if (toast && /rate limit|try again later/i.test(toast.textContent || '')) return 'X shows: ' + clip(toast.textContent, 80);
    return '';
  }

  async function scrollCollect() {
    let stalls = 0;
    for (let i = 0; i < CONFIG.maxScrolls; i++) {
      if (!state.running) return 'stopped';
      const before = state.added;
      window.scrollBy(0, Math.round(window.innerHeight * 0.9));
      await sleep(jitter(CONFIG.scrollDelay));
      domSweep();
      const limited = rateLimitSeen();
      if (limited) return 'rate limit: ' + limited + '. Wait a few minutes before running again.';
      stalls = state.added === before ? stalls + 1 : 0;
      if (stalls >= CONFIG.stallLimit) return 'no new replies after ' + stalls + ' scrolls';
      setStatus(`Scrolling ${i + 1}/${CONFIG.maxScrolls}, ${replies().length} replies read`);
    }
    return `reached maxScrolls (${CONFIG.maxScrolls})`;
  }

  // ==========================================
  // SCORING
  // ==========================================

  function normText(text) {
    return String(text || '')
      .toLowerCase()
      .replace(/https?:\/\/\S+/g, ' ')
      .replace(/(^|\s)@\w+/g, ' ')
      .replace(/[0-9]+/g, ' ')
      .replace(/[^\p{L}\p{Extended_Pictographic}\s]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /** The reply text with emoji removed too, for the generic list. */
  const plainText = (text) => normText(text).replace(/\p{Extended_Pictographic}/gu, ' ').replace(/\s+/g, ' ').trim();

  const isEmojiOnly = (text) => {
    const t = String(text || '').replace(/https?:\/\/\S+/g, '').replace(/(^|\s)@\w+/g, '').replace(/[\s\uFE0F\u200D]/g, '');
    return t.length > 0 && /^[\p{Extended_Pictographic}\p{Emoji_Modifier}]+$/u.test(t);
  };

  function replies() {
    const focal = posts.get(focalId);
    return Array.from(posts.values()).filter((p) => {
      if (p.id === focalId) return false;
      if (CONFIG.directOnly || !focal || !focal.conversationId) return p.inReplyToId === focalId;
      return p.conversationId === focal.conversationId && p.inReplyToId && p.createdAt >= (focal.createdAt || '');
    });
  }

  function scoreAccounts() {
    const focal = posts.get(focalId);
    const focalHandle = focal ? focal.author.handle.toLowerCase() : (location.pathname.split('/')[1] || '').toLowerCase();
    const list = replies().filter((p) => p.author.handle.toLowerCase() !== focalHandle);
    const W = CONFIG.weights;

    // Which accounts used each reply text.
    const textUsers = new Map();
    for (const p of list) {
      const t = normText(p.text);
      if (t.length < 2) continue;
      if (!textUsers.has(t)) textUsers.set(t, new Set());
      textUsers.get(t).add(p.author.handle.toLowerCase());
    }

    const byAccount = new Map();
    for (const p of list) {
      const key = p.author.handle.toLowerCase();
      if (!byAccount.has(key)) byAccount.set(key, { user: p.author, replies: [] });
      const acc = byAccount.get(key);
      if (!acc.user.hasProfileData && p.author.hasProfileData) acc.user = p.author;
      acc.replies.push(p);
    }

    const now = Date.now();
    const out = [];
    for (const { user, replies: rs } of byAccount.values()) {
      const reasons = [];
      let score = 0;
      const add = (pts, why) => { score += pts; reasons.push(`+${pts} ${why}`); };
      const handle = user.handle;

      let ageDays = null;
      if (user.createdAt) {
        ageDays = Math.max(1, (now - Date.parse(user.createdAt)) / 86400000);
        if (ageDays < CONFIG.newAccountDays) add(W.newAccount, `account is ${Math.floor(ageDays)} days old`);
      }
      if (user.defaultAvatar === true) add(W.defaultAvatar, 'default profile photo');
      const digits = (handle.match(/\d+/g) || []).reduce((a, d) => Math.max(a, d.length), 0);
      if (digits >= CONFIG.handleDigitRun) add(W.digitHandle, `handle has a run of ${digits} digits`);
      if (user.followers != null && user.followers < CONFIG.lowFollowers) add(W.lowFollowers, `${fmt(user.followers)} followers`);
      if (user.followers != null && user.following != null && user.following >= 200 &&
        user.followers / user.following < CONFIG.followRatio) {
        add(W.followRatio, `follows ${fmt(user.following)}, followed by ${fmt(user.followers)}`);
      }
      let perDay = null;
      if (ageDays && user.posts != null) {
        perDay = Math.round((user.posts / ageDays) * 10) / 10;
        if (perDay > CONFIG.maxPostsPerDay) add(W.postsPerDay, `${perDay} posts a day over the account's life`);
      }
      if (user.hasProfileData && (user.bio == null || !user.bio.trim())) add(W.noBio, 'no bio');

      const texts = rs.map((r) => normText(r.text)).filter(Boolean);
      const generic = rs.find((r) => GENERIC.has(plainText(r.text)) || isEmojiOnly(r.text));
      if (generic) add(W.genericText, `generic reply "${clip(generic.text, 40)}"`);
      let sharedWith = 0;
      let sharedText = '';
      for (const t of new Set(texts)) {
        const users = textUsers.get(t);
        if (users && users.size - 1 > sharedWith) { sharedWith = users.size - 1; sharedText = t; }
      }
      if (sharedWith > 0) {
        // Short generic replies repeat naturally, so they earn less here.
        const pts = GENERIC.has(plainText(sharedText)) || isEmojiOnly(sharedText) ? Math.round(W.repeatedAcross * 25) / 100 : W.repeatedAcross;
        add(pts, `same text as ${sharedWith} other account${sharedWith > 1 ? 's' : ''}: "${clip(sharedText, 40)}"`);
      }
      const dupSelf = texts.length - new Set(texts).size;
      if (dupSelf > 0) add(W.repeatedSelf, `posted the same reply ${dupSelf + 1} times here`);

      score = Math.round(score * 100) / 100;
      const verdict = score >= CONFIG.likelyBotAt ? 'likely bot' : score >= CONFIG.suspiciousAt ? 'suspicious' : 'looks human';
      const notes = [];
      if (!user.hasProfileData) notes.push('no profile data in the response (read from the page): scored on text and handle only');
      if (user.verified) notes.push('has a checkmark (paid checks are not evidence either way)');
      out.push({
        handle,
        name: user.name,
        profileUrl: `https://x.com/${handle}`,
        score,
        verdict,
        reasons,
        notes,
        replies: rs.length,
        followers: user.followers,
        following: user.following,
        accountAgeDays: ageDays == null ? null : Math.floor(ageDays),
        postsPerDay: perDay,
        defaultAvatar: user.defaultAvatar,
        sampleReply: rs[0] ? rs[0].text : '',
        sampleUrl: rs[0] ? rs[0].url : '',
      });
    }
    return out.sort((a, b) => b.score - a.score || b.replies - a.replies);
  }

  function report() {
    const accounts = scoreAccounts();
    const n = accounts.length;
    const likely = accounts.filter((a) => a.verdict === 'likely bot').length;
    const suspicious = accounts.filter((a) => a.verdict === 'suspicious').length;
    const pct = (x) => (n ? Math.round((x / n) * 1000) / 10 : 0);
    const replyCount = accounts.reduce((s, a) => s + a.replies, 0);
    const botReplies = accounts.filter((a) => a.verdict === 'likely bot').reduce((s, a) => s + a.replies, 0);
    return {
      script: ID,
      page: location.href,
      postId: focalId,
      generatedAt: new Date().toISOString(),
      config: JSON.parse(JSON.stringify(CONFIG)),
      repliers: n,
      replies: replyCount,
      likelyBots: likely,
      suspicious,
      likelyBotShare: pct(likely),
      suspiciousShare: pct(suspicious),
      likelyBotReplyShare: replyCount ? Math.round((botReplies / replyCount) * 1000) / 10 : 0,
      withoutProfileData: accounts.filter((a) => a.notes.some((x) => x.startsWith('no profile data'))).length,
      accounts,
    };
  }

  function saveReport(r) {
    try {
      localStorage.setItem(LS_REPORT, JSON.stringify({ ...r, accounts: r.accounts.slice(0, 300) }));
    } catch (e) { /* storage full or blocked: the export still works */ }
  }

  function exportAs(kind) {
    const r = report();
    saveReport(r);
    if (kind === 'csv') {
      const rows = r.accounts.map((a) => ({ ...a, reasons: a.reasons.join('; '), notes: a.notes.join('; ') }));
      const cols = ['handle', 'verdict', 'score', 'reasons', 'notes', 'replies', 'followers', 'following', 'accountAgeDays',
        'postsPerDay', 'defaultAvatar', 'profileUrl', 'sampleUrl', 'sampleReply'];
      download(toCsv(rows, cols), 'csv', 'text/csv;charset=utf-8');
    } else {
      download(JSON.stringify(r, null, 2), 'json', 'application/json');
    }
    log(`Exported ${r.repliers} scored accounts as ${kind === 'csv' ? 'CSV' : 'JSON'}.`);
  }

  // ==========================================
  // PANEL (Shadow DOM, all data rendered as text)
  // ==========================================

  const CSS = `
    :host{all:initial}
    .panel{font:13px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:#e7e9ea;background:#15202b;border:1px solid #38444d;border-radius:12px;width:420px;max-height:80vh;display:flex;flex-direction:column;box-shadow:0 8px 28px rgba(0,0,0,.45)}
    .hd{display:flex;align-items:center;gap:8px;padding:10px 12px;cursor:move;border-bottom:1px solid #38444d;user-select:none}
    .hd .t{font-weight:700;flex:1}
    .hd button{background:none;border:0;color:#8b98a5;cursor:pointer;font-size:15px}
    .bd{padding:10px 12px;overflow:auto}
    .collapsed .bd{display:none}
    .row{display:flex;flex-wrap:wrap;gap:6px;margin:6px 0;align-items:center}
    button.b{background:#1d9bf0;color:#fff;border:0;border-radius:999px;padding:6px 12px;font-weight:600;cursor:pointer}
    button.b.sec{background:#273340}
    button.b:disabled{opacity:.5;cursor:default}
    .st{color:#8b98a5;font-size:12px;margin:4px 0}
    .note{background:#1e2a36;border-radius:8px;padding:6px 8px;color:#c4cfd6;font-size:12px;margin:6px 0}
    .kpi{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin:6px 0}
    .kpi div{background:#1e2a36;border-radius:8px;padding:6px;text-align:center;color:#8b98a5;font-size:11px}
    .kpi b{display:block;font-size:16px;color:#e7e9ea}
    .item{border-top:1px solid #2f3b47;padding:8px 0}
    .item a{color:#1d9bf0;text-decoration:none}
    .tag{display:inline-block;border-radius:999px;padding:0 8px;margin-right:6px;font-size:11px;font-weight:700}
    .bot{background:#f4212e;color:#fff}
    .sus{background:#ffd400;color:#000}
    .ok{background:#00ba7c;color:#fff}
    .why{color:#ffd400;font-size:12px}
    .dim{color:#8b98a5;font-size:12px}
    .txt{color:#c4cfd6;font-size:12px;white-space:pre-wrap;word-break:break-word}
  `;

  const ui = {};

  function h(tag, props, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v);
    }
    for (const kid of kids.flat()) {
      if (kid == null || kid === false) continue;
      n.appendChild(typeof kid === 'object' ? kid : document.createTextNode(String(kid)));
    }
    return n;
  }

  function buildPanel() {
    const host = h('div', { id: `xactions-${ID}-host` });
    host.style.cssText = 'position:fixed;top:72px;right:16px;z-index:2147483646';
    const root = host.attachShadow({ mode: 'open' });
    root.appendChild(h('style', { text: CSS }));

    ui.start = h('button', { class: 'b', text: 'Start', onclick: () => start() });
    ui.stopBtn = h('button', { class: 'b sec', text: 'Stop', onclick: () => stop() });
    ui.status = h('div', { class: 'st' });
    ui.kpi = h('div', { class: 'kpi' });
    ui.extra = h('div', { class: 'st' });
    ui.list = h('div', {});
    const collapse = h('button', { text: '−', title: 'Collapse' });
    const close = h('button', { text: '✕', title: 'Close and stop' });
    const header = h('div', { class: 'hd' }, h('span', { class: 't', text: '🧪 ' + TITLE }), collapse, close);
    const panel = h('div', { class: 'panel' }, header, h('div', { class: 'bd' },
      h('div', { class: 'row' }, ui.start, ui.stopBtn,
        h('button', { class: 'b sec', text: 'JSON', onclick: () => exportAs('json') }),
        h('button', { class: 'b sec', text: 'CSV', onclick: () => exportAs('csv') })),
      ui.status,
      focalId ? null : h('div', { class: 'note', text: 'Open a single post (x.com/USER/status/ID) and paste again.' }),
      ui.kpi, ui.extra,
      h('div', { class: 'note', text: 'Heuristic, not proof. Click "Show probable spam" or "Show additional replies" yourself to include hidden replies. Nothing is blocked or reported.' }),
      ui.list));
    root.appendChild(panel);

    collapse.addEventListener('click', () => panel.classList.toggle('collapsed'));
    close.addEventListener('click', () => destroy());
    let drag = null;
    header.addEventListener('pointerdown', (e) => {
      if (e.target.tagName === 'BUTTON') return;
      const r = host.getBoundingClientRect();
      drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
      header.setPointerCapture(e.pointerId);
    });
    header.addEventListener('pointermove', (e) => {
      if (!drag) return;
      host.style.left = Math.max(0, e.clientX - drag.dx) + 'px';
      host.style.top = Math.max(0, e.clientY - drag.dy) + 'px';
      host.style.right = 'auto';
    });
    header.addEventListener('pointerup', () => { drag = null; });
    document.body.appendChild(host);
    ui.host = host;
  }

  function setStatus(text) {
    state.status = text;
    if (ui.status) ui.status.textContent = text;
  }

  let renderQueued = false;
  function render() {
    if (renderQueued || !ui.list) return;
    renderQueued = true;
    requestAnimationFrame(() => {
      renderQueued = false;
      const r = report();
      ui.start.disabled = state.running;
      ui.stopBtn.disabled = !state.running;
      ui.status.textContent = state.status;
      ui.kpi.replaceChildren(
        h('div', {}, h('b', { text: fmt(r.repliers) }), 'repliers'),
        h('div', {}, h('b', { text: r.likelyBotShare + '%' }), `likely bots (${r.likelyBots})`),
        h('div', {}, h('b', { text: r.suspiciousShare + '%' }), `suspicious (${r.suspicious})`));
      ui.extra.textContent = `${fmt(r.replies)} replies read; ${r.likelyBotReplyShare}% of them from likely bots.` +
        (r.withoutProfileData ? ` ${r.withoutProfileData} accounts had no profile data (read from the page before Start).` : '');
      ui.list.replaceChildren(...r.accounts.slice(0, CONFIG.showTop).map((a) => h('div', { class: 'item' },
        h('div', {},
          h('span', { class: 'tag ' + (a.verdict === 'likely bot' ? 'bot' : a.verdict === 'suspicious' ? 'sus' : 'ok'), text: `${a.score} ${a.verdict}` }),
          h('a', { href: safeUrl(a.profileUrl), target: '_blank', rel: 'noopener', text: '@' + a.handle }),
          h('span', { class: 'dim', text: a.replies > 1 ? ` · ${a.replies} replies` : '' })),
        h('div', { class: 'why', text: a.reasons.join(' · ') || 'no signals' }),
        a.notes.length ? h('div', { class: 'dim', text: a.notes.join(' · ') }) : null,
        h('div', { class: 'txt', text: clip(a.sampleReply, 160) }))));
      if (!r.accounts.length) ui.list.appendChild(h('div', { class: 'st', text: 'No replies read yet.' }));
    });
  }

  // ==========================================
  // CONTROL
  // ==========================================

  async function start() {
    if (state.running || state.destroyed) return;
    state.running = true;
    state.rateLimited = '';
    installTap();
    domSweep();
    setStatus('Reading replies...');
    render();
    let why = 'done';
    if (CONFIG.autoScroll) why = await scrollCollect();
    state.running = false;
    const r = report();
    saveReport(r);
    setStatus(`Finished (${why}). ${r.repliers} repliers scored, ${r.likelyBotShare}% likely bots.`);
    log(`${r.likelyBots} of ${r.repliers} repliers look like bots (${r.likelyBotShare}%).`, r.accounts.slice(0, 10));
    render();
  }

  function stop() {
    state.running = false;
    setStatus('Stopped. The tap keeps reading replies while you scroll by hand.');
    render();
  }

  function destroy() {
    state.running = false;
    state.destroyed = true;
    removeTap();
    if (ui.host) ui.host.remove();
    if (window.XActions[ID] === api) delete window.XActions[ID];
  }

  const api = {
    config: CONFIG,
    start,
    stop,
    destroy,
    report,
    accounts: scoreAccounts,
    data: () => Array.from(posts.values()),
    export: (kind) => exportAs(kind === 'csv' ? 'csv' : 'json'),
    lastReport: () => { try { return JSON.parse(localStorage.getItem(LS_REPORT) || 'null'); } catch (e) { return null; } },
  };
  window.XActions[ID] = api;

  buildPanel();
  installTap();
  domSweep();
  render();
  log(focalId ? `Ready to audit replies to post ${focalId}. Press Start.` : 'Open a single post first, then paste again.');
})();
