// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * Answer-to-action matching for Ask XActions.
 *
 * An explanation is only half of what someone asking "how do I unfollow
 * everyone" wants. The other half is the thing they run. This ranks the
 * catalog in dashboard/data/ask-actions.json (built by
 * scripts/build-ask-actions.mjs from the real scripts, CLI and MCP surfaces)
 * against a question and the passages retrieval already found, and returns
 * the browser script to paste, the terminal command to type, and the MCP tool
 * an agent should call.
 *
 * The retrieved sources matter as much as the question text: a passage from
 * docs/examples/unfollow-everyone.md is direct evidence that
 * browser/unfollowEveryone.js is the answer, and it survives phrasing
 * ("clean out my following", "start fresh") that no keyword match would.
 *
 * Two more signals come from what the asker wants rather than the words used:
 *
 * - A pasted x.com link names the page they are on (src/ask/xpage.js). The
 *   scripts that run on that kind of page are offered, the recommended one
 *   for it first, and anything that changes the account after the rest.
 * - Asking to save, scrape, export or download is asking for a copy. Nothing
 *   that likes, deletes, follows or posts is offered for that, however many
 *   words it shares with the question: "save all posts that mention a
 *   keyword" once answered with Bulk Delete Tweets.
 *
 * Runs unchanged in Node, the Cloudflare Worker and the browser.
 *
 * @module ask/actions
 * by nichxbt
 */

import { tokenize } from './engine.js';
import { readXUrl } from './xpage.js';

/** Weighting: an action named by a retrieved source is far stronger evidence than a word overlap. */
const SOURCE_HIT = 12;
const TITLE_HIT = 3;
const TEXT_HIT = 1;
const KIND_INTENT = 4;
/** The script runs on the kind of page the pasted link points at. */
const PAGE_HIT = 10;
/** The script to lead with for that page (bestFor in the catalog). */
const BEST_FOR = 16;

/** Wanting a copy of something. */
const READ_INTENT = /\b(save|saving|scrape|scraping|scraper|export|exporting|download|downloading|archive|archiving|back ?up|collect|extract|grab|csv|json|spreadsheet|keep a copy)\b/i;
/** Wanting to change the account. Either of these in a question keeps writes in play. */
const WRITE_INTENT = /\b(like|unlike|follow|unfollow|block|unblock|mute|unmute|delete|remove|reply|repost|retweet|send|dm|bookmark|clean|clear|engage|boost|pin|unpin|join|leave|publish|schedule)\b/i;
/**
 * Wanting to be told when something happens, which a watcher answers (the
 * scripts whose id ends in -watch). The recommended scraper does not lead then:
 * "watch <link> for rug signals" wants Project Risk Watch, not a one-off export.
 */
const WATCH_INTENT = /\b(watch|watching|monitor|monitoring|alert|alerts|notify|notified|ping|tell me when|let me know when|as soon as|the moment)\b/i;
/** A watcher that matched at all gets this when the asker wants to be alerted. */
const WATCH_HIT = 12;
/** Each word a watcher shares with the question beyond the ones every watcher uses. */
const WATCH_SPECIFIC = 4;
/**
 * Words every watcher's description carries ("watch X accounts and alert when
 * one posts"): they say a watcher fits, not which one. Tokenized on first use.
 */
const WATCH_GENERIC_WORDS = 'watch watches watching alert alerts notify monitor tell know moment soon post posts account accounts tweet tweets user someone one new get when';

/** A request about a timeline of posts, where the recommended timeline scraper applies. */
const TIMELINE_ASK = /\b(search|searches|profile|timeline|list|bookmarks|likes|hashtag|posts?|tweets?|thread|account|user|someone)\b/i;
/**
 * Words a scraper's own description uses, added when someone asks for a copy.
 * Tokenized on first use: engine.js imports this module, so its tokenizer is
 * not ready while this one is still loading.
 */
const READ_WORDS = 'scrape scraper scraping export';

/** Phrases that say which surface the asker is on, so the right one leads. */
const INTENT = {
  cli: /\b(cli|terminal|command line|shell|npx|npm|bash|headless|server|cron|script it|automate)\b/i,
  mcp: /\b(mcp|claude|cursor|copilot|agent|ai tool|desktop|tool call)\b/i,
  script: /\b(console|devtools|browser|paste|f12|inspect|no install|without install)\b/i,
};

/**
 * One entry of dashboard/data/ask-actions.json, as scripts/build-ask-actions.mjs
 * writes it. Fields beyond `kind` and `id` depend on the kind.
 *
 * @typedef {object} CatalogAction
 * @property {'script'|'cli'|'mcp'} kind
 * @property {string} id
 * @property {string} [title]
 * @property {string} [description]
 * @property {string} [category]
 * @property {string} [path]
 * @property {boolean} [writes]       likes, follows, deletes, posts or otherwise changes the account
 * @property {string[]} [pages]       x.com page kinds a script runs on (src/ask/xpage.js)
 * @property {string[]} [bestFor]     page kinds this script is the recommended one for
 * @property {string} [runOn]
 * @property {string} [runHint]
 * @property {string} [raw]
 * @property {string} [source]
 * @property {string} [page]
 * @property {boolean} [needsCore]
 * @property {string[]} [alsoIn]
 * @property {string} [command]
 * @property {string[]} [required]
 */

/**
 * Index a catalog once so repeated questions are cheap.
 *
 * @param {{ actions: Array<CatalogAction> }} catalog  parsed ask-actions.json
 */
export function createActionMatcher(catalog) {
  const actions = catalog.actions.map((action) => ({
    action,
    terms: new Set([
      ...tokenize(action.title || ''),
      ...tokenize(action.description || ''),
      ...tokenize(action.id.replace(/[-_]/g, ' ')),
      ...tokenize(action.category || ''),
    ]),
    // The file an action came from, so a retrieved passage can name it directly.
    paths: new Set([action.path, action.id].filter(Boolean)),
  }));

  // A term carried by a large share of the catalog identifies nothing. Every
  // CLI title begins "xactions", so without this the product's own name makes
  // "is XActions safe?" look like a request to run something.
  const df = new Map();
  for (const entry of actions) for (const term of entry.terms) df.set(term, (df.get(term) || 0) + 1);
  const common = new Set([...df.entries()].filter(([, n]) => n / actions.length > 0.25).map(([t]) => t));

  /**
   * @param {string} question
   * @param {Array<{ p: string, t: string }>} [sources]  retrieved chunks
   * @param {{ limit?: number, perKind?: number }} [opts]
   * @returns {Array<object>} ranked actions, each with a `why` explaining the match
   */
  function match(question, sources = [], opts = {}) {
    // A pasted x.com link is read for the page it names; the words around it
    // ("save all of these") are what the asker wants done there.
    const link = readXUrl(question);
    const text = link ? link.rest : String(question);
    const wantsWrite = WRITE_INTENT.test(text);
    const wantsCopy = READ_INTENT.test(text) && !wantsWrite;
    const queryTerms = new Set(tokenize(text));
    if (link) for (const term of tokenize(`${link.page} ${link.words.join(' ')}`)) queryTerms.add(term);
    // A bare link most often means "get me what is on this page": weigh the
    // scrapers up for it too, without filtering anything out.
    const bareLink = Boolean(link) && !tokenize(text).length;
    if (wantsCopy || bareLink) for (const term of tokenize(READ_WORDS)) queryTerms.add(term);
    if (!queryTerms.size) return [];
    // A link is mostly answered with what to paste on that page, so it gets
    // one more script slot than a question does.
    const limit = opts.limit ?? (link ? 5 : 4);
    const perKind = opts.perKind ?? 2;
    const slotsFor = (kind) => (link && kind === 'script' && opts.perKind === undefined ? perKind + 1 : perKind);
    const timelineAsk = wantsCopy && TIMELINE_ASK.test(text);
    // "Like every post on <link>" wants the page acted on, not scraped, and
    // "watch <link>" wants a watcher.
    const wantsWatch = WATCH_INTENT.test(text);
    const recommend = !wantsWrite && !wantsWatch;

    // Every path and title the retrieved passages point at.
    const sourcePaths = new Set();
    const sourceTerms = new Set();
    for (const s of sources) {
      if (s.p) {
        sourcePaths.add(s.p);
        // docs/examples/unfollow-everyone.md -> "unfollow-everyone"
        const stem = s.p.split('/').pop().replace(/\.(md|js|html)$/, '');
        sourcePaths.add(stem);
        for (const t of tokenize(stem.replace(/[-_]/g, ' '))) sourceTerms.add(t);
      }
      for (const t of tokenize(s.t || '')) sourceTerms.add(t);
    }

    // Read from the words around a link: "x.com/search?q=mcp" is not asking for MCP.
    const intents = Object.entries(INTENT).filter(([, re]) => re.test(text)).map(([kind]) => kind);

    const scored = [];
    for (const entry of actions) {
      const why = [];
      // A copy was asked for: never offer something that changes the account.
      if (wantsCopy && entry.action.writes) continue;
      const onPage = Boolean(link && entry.action.pages?.includes(link.page));
      const best = recommend && Boolean(entry.action.bestFor?.length && (link ? entry.action.bestFor.includes(link.page) : timelineAsk));

      // Direct evidence: a cited passage names this action's file, or the
      // question's own words match its title and description.
      let namedBySource = false;
      for (const path of entry.paths) {
        if (sourcePaths.has(path)) { namedBySource = true; break; }
      }
      let titleHits = 0;
      for (const term of tokenize(entry.action.title || '')) if (queryTerms.has(term) && !common.has(term)) titleHits++;
      let textHits = 0;
      for (const term of entry.terms) if (queryTerms.has(term) && !common.has(term)) textHits++;

      // One incidental word in common is not a match. Without this floor,
      // "unfollow all users" surfaces Edit Profile for sharing the word "user".
      const watcher = wantsWatch && entry.action.kind === 'script' && /-watch$/.test(entry.action.id);
      let specificHits = 0;
      if (watcher) {
        const generic = new Set(tokenize(WATCH_GENERIC_WORDS));
        for (const term of entry.terms) if (queryTerms.has(term) && !generic.has(term) && !common.has(term)) specificHits++;
      }
      const eligible = namedBySource || titleHits > 0 || textHits >= 2 || onPage || best || (watcher && specificHits >= 1);
      if (!eligible) continue;

      let score = (namedBySource ? SOURCE_HIT : 0) + titleHits * TITLE_HIT + textHits * TEXT_HIT
        + (onPage ? PAGE_HIT : 0) + (best ? BEST_FOR : 0)
        + (watcher && specificHits ? WATCH_HIT + specificHits * WATCH_SPECIFIC : 0);
      if (best) why.push(link ? `recommended for ${link.label}` : 'recommended for saving posts');
      else if (watcher && specificHits) why.push('alerts you when it happens');
      else if (onPage) why.push(`runs on ${link.label}`);
      else if (namedBySource) why.push('named by a cited source');
      else if (titleHits) why.push('matches what you asked for');

      // Overlap with the retrieved passages amplifies an action that already
      // matched; it can never make an unrelated one eligible.
      let sourceOverlap = 0;
      for (const term of entry.terms) if (sourceTerms.has(term) && !common.has(term)) sourceOverlap++;
      score += Math.min(sourceOverlap, 6) * 1.5;

      // Intent breaks ties between things that already matched.
      if (intents.includes(entry.action.kind)) {
        score += KIND_INTENT;
        why.push(`you asked about the ${entry.action.kind === 'cli' ? 'terminal' : entry.action.kind}`);
      }

      if (score < 8) continue;
      scored.push({ ...entry.action, score, best, why: why[0] || 'related to your question' });
    }

    // An explicit surface intent decides which kind leads, rather than nudging
    // it by KIND_INTENT and hoping the margin holds. "scrape followers from the
    // terminal" must answer with the terminal even when a browser script scores
    // higher on word overlap, and a bonus cannot guarantee that: any edit to any
    // description can flip a half-point gap. Ordering by kind first can't.
    const soleIntent = intents.length === 1 ? intents[0] : null;
    // A link with no stated wish to change anything is someone looking at a
    // page: what reads it comes before what acts on it.
    const readsFirst = Boolean(link) && !wantsWrite;
    scored.sort((a, b) => {
      if (soleIntent) {
        const rank = (x) => (x.kind === soleIntent ? 0 : 1);
        if (rank(a) !== rank(b)) return rank(a) - rank(b);
      }
      if (readsFirst && Boolean(a.writes) !== Boolean(b.writes)) return a.writes ? 1 : -1;
      // The recommended script for the page leads its kind outright: a cited
      // doc that happens to name an older scraper must not outrank it.
      if (a.kind === b.kind && a.best !== b.best) return a.best ? -1 : 1;
      return b.score - a.score || a.id.localeCompare(b.id);
    });

    // Spread across surfaces so an answer offers the console script AND the
    // terminal command, rather than four near-identical MCP tools.
    const perKindCount = new Map();
    const picked = [];
    for (const action of scored) {
      const n = perKindCount.get(action.kind) || 0;
      if (n >= slotsFor(action.kind)) continue;
      perKindCount.set(action.kind, n + 1);
      picked.push(action);
      if (picked.length >= limit) break;
    }
    return picked;
  }

  return { match, size: actions.length, isCommon: (term) => common.has(term) };
}

/**
 * Public shape for the API and the UI: no scores, no internals, and a single
 * `run` field describing exactly what to do with it.
 */
export function publicActions(actions) {
  return actions.map((a) => {
    // `writes` lets every surface warn before someone pastes a script that
    // likes, follows, deletes or posts on their account.
    const base = { kind: a.kind, id: a.id, title: a.title, description: a.description, why: a.why, writes: Boolean(a.writes) };
    if (a.kind === 'script') {
      const where = a.runOn || a.runHint || 'x.com';
      return {
        ...base,
        run: `Open ${where}, press F12, paste into the Console tab`,
        page: a.page,
        // Only a concrete destination is linkable; x.com/YOUR_USERNAME is an
        // instruction, not a URL, so it stays as text in `run`.
        runOnUrl: a.runOn && !/[<>{}$]|[A-Z_]{4,}/.test(a.runOn) ? `https://${a.runOn}` : null,
        raw: a.raw,
        source: a.source,
        needsCore: a.needsCore,
        // The same tool kept as its own file in other folders.
        alsoIn: a.alsoIn || [],
      };
    }
    if (a.kind === 'cli') return { ...base, run: a.command, install: 'npm install -g xactions' };
    return { ...base, run: `Call ${a.id}${a.required?.length ? ` with ${a.required.join(', ')}` : ''}`, required: a.required || [] };
  });
}
