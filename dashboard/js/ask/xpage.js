// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * Read an x.com link: which kind of page it is, so Ask can answer a pasted
 * URL with the scripts that run on that page.
 *
 * People rarely know what a script is called. They know what page they are
 * looking at, and the fastest thing to hand Ask is that page's address. A
 * search link pasted as-is used to tokenize into "3atarasshyn" and
 * "typed_query" and match nothing useful; this turns it into "a search
 * results page", which every script that runs there can be matched against.
 *
 * The same classifier labels each script's "run on" destination at build time
 * (scripts/build-ask-actions.mjs), so a pasted link and a script header are
 * compared in one vocabulary.
 *
 * Runs unchanged in Node, the Cloudflare Worker and the browser.
 *
 * @module ask/xpage
 * by nichxbt
 */

/** First path segments that are X routes, not a profile handle. */
const ROUTES = new Set([
  'home', 'explore', 'search', 'notifications', 'messages', 'settings', 'compose', 'i', 'hashtag',
  'tos', 'privacy', 'login', 'logout', 'signup', 'jobs', 'premium', 'communities', 'lists', 'bookmarks', 'topics',
]);

/**
 * What each page kind is called in plain words, used to look scripts and docs
 * up by meaning. The first word is the label shown to people.
 */
export const PAGE_WORDS = {
  search: ['search results', 'search', 'results', 'keyword', 'query'],
  hashtag: ['hashtag', 'hashtag', 'tag', 'search'],
  cashtag: ['cashtag', 'cashtag', 'ticker', 'search'],
  profile: ['profile', 'profile', 'posts', 'tweets', 'user', 'account'],
  replies: ['replies tab', 'replies', 'profile', 'tweets'],
  media: ['media tab', 'media', 'photos', 'videos', 'profile'],
  likes: ['likes', 'likes', 'liked', 'tweets'],
  followers: ['followers', 'followers', 'follower'],
  following: ['following', 'following', 'follows'],
  status: ['post', 'post', 'tweet', 'thread', 'replies', 'conversation'],
  quotes: ['quote posts', 'quotes', 'quote', 'tweets'],
  reposts: ['reposts', 'reposts', 'retweets', 'retweeters'],
  likers: ['post likers', 'likers', 'liked', 'likes'],
  list: ['list', 'list', 'lists', 'members', 'timeline'],
  bookmarks: ['bookmarks', 'bookmarks', 'bookmark', 'saved'],
  home: ['home timeline', 'home', 'timeline', 'feed'],
  notifications: ['notifications', 'notifications', 'mentions'],
  messages: ['messages', 'messages', 'dm', 'dms', 'direct'],
  explore: ['explore', 'explore', 'trends', 'trending'],
  communities: ['communities', 'communities', 'community'],
  spaces: ['spaces', 'spaces', 'space', 'audio'],
  settings: ['settings', 'settings', 'account'],
};

/** Pages that list posts one after another: anything a timeline scraper reads. */
export const TIMELINE_PAGES = new Set(['search', 'hashtag', 'cashtag', 'profile', 'replies', 'media', 'likes', 'quotes', 'list', 'bookmarks', 'home']);

// The lookbehind keeps "max.com" and "dax.com/..." from reading as x.com.
const URL_RE = /(?<![\w.-])(https?:\/\/)?(?:www\.|mobile\.)?(?:x|twitter)\.com(\/[^\s<>"')\]]*)?/gi;

function decode(text) {
  try { return decodeURIComponent(String(text).replace(/\+/g, ' ')); } catch { return String(text); }
}

/**
 * Classify an x.com path, with or without its query string.
 *
 * @param {string} pathAndQuery  "/search?q=...", "/USERNAME/followers", "x.com/i/bookmarks", ...
 * @returns {{ page: string|null, handle: string|null, query: string|null }}
 */
export function classifyXPath(pathAndQuery) {
  const text = String(pathAndQuery || '').replace(/^(?:https?:\/\/)?(?:www\.|mobile\.)?(?:x|twitter)\.com/i, '');
  const [pathPart, queryPart = ''] = text.split(/[?#]/, 2);
  const segments = pathPart.split('/').filter(Boolean);
  const params = new URLSearchParams(queryPart);
  const none = { page: null, handle: null, query: null };
  if (!segments.length) return { ...none, page: 'home' };

  const first = segments[0].toLowerCase();
  if (first === 'search') {
    const query = params.has('q') ? decode(params.get('q')).trim() : null;
    let page = 'search';
    if (query && /^#\w/.test(query)) page = 'hashtag';
    else if (query && /^\$[a-z]/i.test(query)) page = 'cashtag';
    return { page, handle: null, query };
  }
  if (first === 'hashtag') return { page: 'hashtag', handle: null, query: segments[1] ? `#${decode(segments[1])}` : null };
  if (first === 'home') return { ...none, page: 'home' };
  if (first === 'explore') return { ...none, page: 'explore' };
  if (first === 'notifications') return { ...none, page: 'notifications' };
  if (first === 'messages') return { ...none, page: 'messages' };
  if (first === 'settings') return { ...none, page: 'settings' };
  if (first === 'communities') return { ...none, page: 'communities' };
  if (first === 'i') {
    const second = (segments[1] || '').toLowerCase();
    if (second === 'bookmarks') return { ...none, page: 'bookmarks' };
    if (second === 'lists') return { ...none, page: 'list' };
    if (second === 'spaces') return { ...none, page: 'spaces' };
    if (second === 'communities') return { ...none, page: 'communities' };
    return none;
  }
  if (ROUTES.has(first)) return none;

  // Everything else starts with a handle (or a placeholder such as USERNAME).
  const handle = segments[0].replace(/^@/, '');
  const rest = segments.slice(1).map((s) => s.toLowerCase());
  if (!rest.length) return { page: 'profile', handle, query: null };
  if (rest[0] === 'status') {
    const tail = rest[2];
    if (tail === 'quotes') return { page: 'quotes', handle, query: null };
    if (tail === 'retweets' || tail === 'reposts') return { page: 'reposts', handle, query: null };
    if (tail === 'likes') return { page: 'likers', handle, query: null };
    return { page: 'status', handle, query: null };
  }
  const tab = {
    with_replies: 'replies', media: 'media', likes: 'likes', lists: 'list',
    followers: 'followers', verified_followers: 'followers', followers_you_follow: 'followers',
    following: 'following',
  }[rest[0]];
  return { page: tab || 'profile', handle, query: null };
}

/**
 * Find the first x.com link in a question and say what page it is.
 *
 * @param {string} question
 * @returns {null | { url: string, page: string, label: string, handle: string|null, query: string|null, words: string[], rest: string }}
 *   `rest` is the question with the link taken out, so the words someone typed
 *   around it ("save all of these") can still be read for what they want.
 */
export function readXUrl(question) {
  const text = String(question || '');
  // "How does x.com rank posts?" names the site, it is not a pasted link: a
  // bare domain only counts when it carries a scheme or a path.
  const m = [...text.matchAll(URL_RE)].find((hit) => hit[1] || (hit[2] && hit[2] !== '/'));
  if (!m) return null;
  const { page, handle, query } = classifyXPath(m[2] || '/');
  if (!page) return null;
  const [label, ...words] = PAGE_WORDS[page];
  const rest = (text.slice(0, m.index) + ' ' + text.slice(m.index + m[0].length)).replace(/\s+/g, ' ').trim();
  return { url: m[0], page, label, handle, query, words, rest };
}

/**
 * The question with any x.com link replaced by what that page is, for
 * retrieval. "https://x.com/search?q=..." becomes "search results search
 * results keyword query", which the docs and script headers actually contain.
 *
 * @param {string} question
 * @returns {string}
 */
export function describeXUrls(question) {
  const found = readXUrl(question);
  if (!found) return String(question || '');
  const words = PAGE_WORDS[found.page].join(' ');
  return `${found.rest} ${words} page`.trim();
}
