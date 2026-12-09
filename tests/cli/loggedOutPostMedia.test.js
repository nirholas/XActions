// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * `download` of a single post without a session goes through the edge guest
 * reader. These run that real reader on x.com bodies captured 2026-12-09 (see
 * tests/http-scraper/tweetEntities.test.js), so the fallback has to hand the
 * downloader the same original-size photos, GIF type, link card and Article
 * cover the logged-in path does.
 *
 * @author nich (@nichxbt)
 * @license Apache-2.0
 */

import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { itemsFromTweet } from '../../src/media/sources.js';

const home = mkdtempSync(join(tmpdir(), 'xactions-loggedout-post-'));
process.env.XACTIONS_HOME = home;
process.env.HOME = home;

vi.mock('../../src/scrapers/twitter/http/index.js', async () => {
  const { AuthError } = await import('../../src/scrapers/twitter/http/errors.js');
  const refused = async () => { throw new AuthError('Authentication failed (403)', { status: 403 }); };
  return {
    createHttpScraper: async () => ({
      client: { setCookies() {} },
      scrapeMedia: refused,
      scrapeTweetById: refused,
      scrapeProfile: async () => ({}),
      scrapeCommunityMedia: async () => [],
    }),
  };
});

const body = (name) =>
  JSON.parse(readFileSync(fileURLToPath(new URL(`../http-scraper/fixtures/${name}.json`, import.meta.url)), 'utf8'));

function serve(name) {
  vi.stubGlobal('fetch', async (input) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.includes('guest/activate')) return new Response(JSON.stringify({ guest_token: '1' }), { status: 200 });
    if (url.includes('TweetResultByRestId')) return new Response(JSON.stringify({ data: body(name) }), { status: 200 });
    return new Response('', { status: 503 });
  });
}

let createMediaScrapers;
beforeAll(async () => {
  ({ createMediaScrapers } = await import('../../src/cli/index.js'));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('download of one post without a session', () => {
  it('asks for the photo at its original size and format', async () => {
    serve('x-tweet-note-with-link');
    const tweet = await (await createMediaScrapers()).scrapeTweetById('2130707938721300873');
    expect(tweet.media).toEqual([
      expect.objectContaining({
        mediaType: 'photo',
        url: 'https://pbs.twimg.com/media/HZHLk55WcAAH4Dn?format=png&name=orig',
        width: 1920,
        height: 2400,
      }),
    ]);
  });

  it('labels a GIF the way the rest of the downloader does', async () => {
    serve('x-tweet-gif');
    const tweet = await (await createMediaScrapers()).scrapeTweetById('1031286690692952070');
    expect(tweet.media[0]).toMatchObject({
      mediaType: 'animated_gif',
      url: 'https://video.twimg.com/tweet_video/Dk_dchMWwAA4pFF.mp4',
    });
  });

  it('carries the link card and the Article cover through to the download items', async () => {
    serve('x-tweet-summary-card');
    const carded = await (await createMediaScrapers()).scrapeTweetById('2128605714746581293');
    expect(itemsFromTweet(carded).filter((item) => item.kind === 'card')).toEqual([
      expect.objectContaining({
        url: 'https://pbs.twimg.com/card_img/2128586084892205056/mjH0Vmc2?format=jpg&name=orig',
        username: 'IBM',
      }),
    ]);

    serve('x-tweet-article');
    const article = await (await createMediaScrapers()).scrapeTweetById('2116151777384898969');
    expect(itemsFromTweet(article).filter((item) => item.kind === 'article')).toEqual([
      expect.objectContaining({ url: 'https://pbs.twimg.com/media/HWH0tz0XkAIBCbd?format=jpg&name=orig', width: 4096 }),
    ]);
  });
});
