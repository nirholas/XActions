// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * The HTTP write lane the posting tools take when a call attaches media.
 *
 * The Puppeteer composer has no step that attaches a file, so a `mediaPath`
 * passed to it was dropped and the post went out as text. With `mediaPath`
 * set, `x_post_tweet`, `x_post_thread`, `x_reply`, `x_quote_tweet` and
 * `x_schedule_post` upload the files over HTTP and post with the media ids,
 * the flow `api/services/processors/posting.processors.js` already uses.
 * Text-only calls keep the browser lane.
 *
 * Everything here that can be checked is checked before the first upload: the
 * number of files, that each one exists, and that a session with a CSRF token
 * is saved. A call that is going to fail should not leave media uploaded or
 * half a thread posted first.
 *
 * @author nich (@nichxbt) - https://github.com/nirholas
 * @license Apache-2.0
 */

import fs from 'fs';
import { loadSavedSession } from '../utils/savedSession.js';

/** X attaches at most four images (or one video or GIF) to a post. */
export const MAX_MEDIA_PER_POST = 4;

/** The tools whose local implementation reads `mediaPath` from this machine's disk. */
export const MEDIA_TOOLS = Object.freeze([
  'x_post_tweet',
  'x_post_thread',
  'x_reply',
  'x_quote_tweet',
  'x_schedule_post',
]);

/** JSON Schema for a `mediaPath` argument, shared by every tool that takes one. */
export const MEDIA_PATH_SCHEMA = Object.freeze({
  description: 'Local media file path, or an array of up to 4 paths (image, GIF or video). With this set the post goes through the HTTP lane, which needs a saved session.',
  anyOf: [
    { type: 'string' },
    { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: MAX_MEDIA_PER_POST },
  ],
});

/** JSON Schema for an `altText` argument. */
export const ALT_TEXT_SCHEMA = Object.freeze({
  type: 'string',
  description: 'Alt text applied to each file in mediaPath',
});

/** Whether a call asked for media at all (`null` and `undefined` mean it did not). */
export function hasMedia(mediaPath) {
  return mediaPath !== undefined && mediaPath !== null;
}

/**
 * A `mediaPath` argument as a list of files that exist.
 *
 * @param {string|string[]} mediaPath
 * @returns {string[]} one to four paths
 * @throws {Error} When the list is empty, too long, or names a file that is not there.
 */
export function mediaPaths(mediaPath) {
  const paths = Array.isArray(mediaPath) ? mediaPath : [mediaPath];
  if (paths.length === 0 || paths.some((p) => typeof p !== 'string' || !p.trim())) {
    throw new Error('mediaPath must be a file path or an array of file paths');
  }
  if (paths.length > MAX_MEDIA_PER_POST) {
    throw new Error(`mediaPath takes at most ${MAX_MEDIA_PER_POST} files, got ${paths.length}`);
  }
  for (const file of paths) {
    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      throw new Error(`mediaPath file not found: ${file}`);
    }
    if (!stat.isFile()) throw new Error(`mediaPath is not a file: ${file}`);
  }
  return paths;
}

/**
 * An authenticated HTTP client built from the session `xactions login` or
 * `xactions connect` saved (or `XACTIONS_SESSION_COOKIE` and
 * `XACTIONS_CSRF_TOKEN`).
 *
 * @returns {Promise<import('../scrapers/twitter/http/client.js').TwitterHttpClient>}
 * @throws {Error} With the login steps, when no session is saved or it has no
 *   `ct0`: X answers a write without the CSRF token with a bare 403.
 */
export async function sessionClient() {
  const session = await loadSavedSession();
  if (!session) {
    throw new Error('Attaching media needs a saved X session: run `xactions login` (or `xactions connect`), or set XACTIONS_SESSION_COOKIE and XACTIONS_CSRF_TOKEN.');
  }
  if (!session.ct0) {
    throw new Error('The saved X session has no ct0 cookie, which every write needs: log in again with `xactions login --from-browser <browser>` or `xactions connect`, or set XACTIONS_CSRF_TOKEN.');
  }
  const { TwitterHttpClient } = await import('../scrapers/twitter/http/client.js');
  return new TwitterHttpClient({
    cookies: `auth_token=${session.authToken}; ct0=${session.ct0}`,
    rateLimitStrategy: 'wait',
  });
}

/**
 * Upload each file and return the media ids, in order.
 *
 * @param {import('../scrapers/twitter/http/client.js').TwitterHttpClient} client
 * @param {string[]} paths From `mediaPaths()`
 * @param {string} [altText] Applied to every file
 * @returns {Promise<string[]>}
 */
export async function uploadAll(client, paths, altText) {
  const { uploadMedia } = await import('../scrapers/twitter/http/media.js');
  const ids = [];
  for (const file of paths) {
    const { mediaId } = await uploadMedia(client, file, altText ? { altText } : {});
    ids.push(mediaId);
  }
  return ids;
}

/**
 * The id and public URL of a post CreateTweet returned.
 *
 * @param {Record<string, any>} result CreateTweet's `create_tweet.tweet_results.result`
 * @returns {{ id: string|null, url: string|null }}
 */
export function postedTweet(result) {
  const id = result?.rest_id ?? result?.legacy?.id_str ?? result?.tweet?.rest_id ?? null;
  const user = result?.core?.user_results?.result;
  const handle = user?.core?.screen_name ?? user?.legacy?.screen_name;
  return { id, url: id ? `https://x.com/${handle || 'i'}/status/${id}` : null };
}

/**
 * The id of the post a reply or quote targets, from a status URL or a bare id.
 *
 * Every candidate is tried in order, so a `url` that is not a status URL does
 * not hide a usable `tweetId` passed next to it.
 *
 * @param {...unknown} candidates
 * @returns {string|null}
 */
export function targetTweetId(...candidates) {
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' && typeof candidate !== 'number') continue;
    const text = String(candidate).trim();
    const fromUrl = text.match(/\/status(?:es)?\/(\d+)/)?.[1];
    if (fromUrl) return fromUrl;
    if (typeof candidate === 'string' && /^\d+$/.test(text)) return text;
  }
  return null;
}

/**
 * Why a call cannot run against the remote API, or null when it can.
 *
 * `mediaPath` names a file on the caller's machine, which the remote server
 * cannot read; forwarding it would post the text without the media.
 *
 * @param {string} name Tool name
 * @param {Record<string, any>} [args]
 * @returns {string|null}
 */
export function remoteMediaRefusal(name, args) {
  if (!MEDIA_TOOLS.includes(name) || !args) return null;
  const structured = name === 'x_post_thread' && Array.isArray(args.tweets)
    && args.tweets.some((tweet) => tweet !== null && typeof tweet === 'object');
  if (structured) {
    return `${name} takes {text, mediaPath} items only in local mode: send plain strings, or run with XACTIONS_MODE=local to attach media.`;
  }
  if (hasMedia(args.mediaPath)) {
    return `${name} cannot attach mediaPath in remote mode, because the remote server cannot read files on this machine. Run with XACTIONS_MODE=local.`;
  }
  return null;
}

// by nichxbt
