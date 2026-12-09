// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * Links, link cards, Articles and full media on parsed posts.
 *
 * Every fixture is a TweetResultByRestId body captured from x.com on
 * 2026-12-09 (public @IBM and @IBMResearch posts), so these tests pin the
 * shapes X actually sends rather than shapes we remember:
 *
 *   x-tweet-note-with-link  a post over 280 characters whose only link sits past
 *                           the cut, so it exists only in `note_tweet.entity_set`
 *   x-tweet-summary-card    a link with a `summary` preview card
 *   x-tweet-article         a post that publishes an X Article (cover image)
 *   x-tweet-video           a native video with five variants and an HLS playlist
 *   x-tweet-gif             an animated GIF
 *
 * @author nich (@nichxbt)
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseTweetData } from '../../src/scrapers/twitter/http/parse/tweet.js';
import { originalPhotoUrl, readCard } from '../../src/scrapers/twitter/http/parse/entities.js';
import { Tweet } from '../../src/client/models/Tweet.js';

const fixture = (name) =>
  JSON.parse(readFileSync(fileURLToPath(new URL(`./fixtures/${name}.json`, import.meta.url)), 'utf8'));
const raw = (name) => fixture(name).tweetResult.result;

describe('long posts (note tweets)', () => {
  const tweet = parseTweetData(raw('x-tweet-note-with-link'));

  it('keeps the link that only the full note body carries', () => {
    expect(tweet.urls).toEqual([
      { url: 'https://t.co/cOL9XlbOIg', expandedUrl: 'https://ibm.co/6015EXHzf', displayUrl: 'ibm.co/6015EXHzf' },
    ]);
  });

  it('gives the text with every t.co link expanded', () => {
    expect(tweet.text.endsWith('quantum-safe security: https://t.co/cOL9XlbOIg')).toBe(true);
    expect(tweet.expandedText.endsWith('quantum-safe security: https://ibm.co/6015EXHzf')).toBe(true);
    expect(tweet.expandedText).not.toContain('t.co/');
  });

  it('returns the photo at its original resolution, with its ids and page link', () => {
    expect(tweet.media).toHaveLength(1);
    expect(tweet.media[0]).toMatchObject({
      type: 'photo',
      id: '2130707933600051200',
      mediaKey: '3_2130707933600051200',
      url: 'https://pbs.twimg.com/media/HZHLk55WcAAH4Dn.png',
      originalUrl: 'https://pbs.twimg.com/media/HZHLk55WcAAH4Dn?format=png&name=orig',
      pageUrl: 'https://x.com/IBM/status/2130707938721300873/photo/1',
      width: 1920,
      height: 2400,
      altText: null,
      videoUrl: null,
    });
  });

  it('drops the trailing media link from the expanded text of a short post', () => {
    const short = parseTweetData(raw('x-tweet-video'));
    expect(short.text).toMatch(/https:\/\/t\.co\/\w+$/);
    expect(short.expandedText).not.toMatch(/t\.co\//);
  });
});

describe('link cards', () => {
  it('reads the preview title, description, domain, destination and original image', () => {
    const tweet = parseTweetData(raw('x-tweet-summary-card'));
    expect(tweet.card).toEqual({
      name: 'summary',
      url: 'https://t.co/rwEQ53sFOr',
      expandedUrl: 'https://ibm.co/6014EnfEm',
      title: 'IBM CEO Urges Immediate Action on Post-Quantum Security, Points to Technology and Expertise...',
      description: 'IBM strongly supports the NSA’s directive to accelerate the transition to post-quantum cryptography.',
      domain: 'newsroom.ibm.com',
      image: {
        url: 'https://pbs.twimg.com/card_img/2128586084892205056/mjH0Vmc2?format=jpg&name=orig',
        width: 1200,
        height: 627,
      },
      media: [],
    });
  });

  it('reads the syndication card shape, where bindings are an object, the same way', () => {
    const graph = readCard(raw('x-tweet-summary-card').card);
    const synd = readCard(fixture('x-syndication-summary-card').card);
    expect({ ...synd, expandedUrl: null }).toEqual({ ...graph, expandedUrl: null });
  });

  it('is null on a post without a card', () => {
    expect(parseTweetData(raw('x-tweet-gif')).card).toBeNull();
  });
});

describe('X Articles', () => {
  it('returns the Article title, preview, link and original cover image', () => {
    const tweet = parseTweetData(raw('x-tweet-article'));
    expect(tweet.article).toEqual({
      id: '2115863046685958144',
      title: 'IBM TechXchange 2026: The next era of agentic AI ',
      previewText: expect.stringMatching(/^What happens when thousands of devs/),
      url: 'https://x.com/i/article/2115863046685958144',
      coverImage: {
        id: '2117242367681990658',
        url: 'https://pbs.twimg.com/media/HWH0tz0XkAIBCbd?format=jpg&name=orig',
        width: 4096,
        height: 1638,
      },
    });
  });
});

describe('video and GIF', () => {
  it('lists every mp4 variant best first, with duration, aspect ratio and the HLS playlist', () => {
    const [video] = parseTweetData(raw('x-tweet-video')).media;
    expect(video.type).toBe('video');
    expect(video.durationMs).toBe(29750);
    expect(video.aspectRatio).toEqual([9, 16]);
    expect(video.hlsUrl).toMatch(/\.m3u8/);
    expect(video.variants.map((v) => `${v.width}x${v.height}`)).toEqual(['1080x1920', '720x1280', '480x852', '320x568']);
    expect(video.variants.every((v, i, all) => i === 0 || all[i - 1].bitrate >= v.bitrate)).toBe(true);
    expect(video.videoUrl).toBe(video.variants[0].url);
    expect(video.bitrate).toBe(video.variants[0].bitrate);
    expect(video.thumbnailUrl).toMatch(/^https:\/\/pbs\.twimg\.com\//);
  });

  it('gives a GIF its mp4', () => {
    const [gif] = parseTweetData(raw('x-tweet-gif')).media;
    expect(gif.type).toBe('animated_gif');
    expect(gif.videoUrl).toBe('https://video.twimg.com/tweet_video/Dk_dchMWwAA4pFF.mp4');
    expect(gif.durationMs).toBeNull();
  });
});

describe('originalPhotoUrl', () => {
  it('asks pbs.twimg.com for the original in the file format it was uploaded in', () => {
    expect(originalPhotoUrl('https://pbs.twimg.com/media/A.jpg')).toBe('https://pbs.twimg.com/media/A?format=jpg&name=orig');
    expect(originalPhotoUrl('https://pbs.twimg.com/media/A.png')).toBe('https://pbs.twimg.com/media/A?format=png&name=orig');
    expect(originalPhotoUrl('https://pbs.twimg.com/card_img/1/x?format=jpg&name=420x420_2')).toBe('https://pbs.twimg.com/card_img/1/x?format=jpg&name=orig');
    expect(originalPhotoUrl('https://pbs.twimg.com/media/A.png?format=jpg&name=orig')).toBe('https://pbs.twimg.com/media/A?format=png&name=orig');
  });

  it('asks for the largest size when the upload format is unknown, since `name=orig` exists only in that format', () => {
    // A thumbnail's `format=` is the format X served that copy in. On
    // 2026-12-09 `HZHLk55WcAAH4Dn?format=webp&name=orig` (a PNG) was a 404,
    // while `?format=webp&name=4096x4096` returned the full 1920x2400.
    expect(originalPhotoUrl('https://pbs.twimg.com/media/A?format=webp&name=small')).toBe('https://pbs.twimg.com/media/A?format=webp&name=4096x4096');
    expect(originalPhotoUrl('https://pbs.twimg.com/media/A?format=jpg&name=360x360')).toBe('https://pbs.twimg.com/media/A?format=jpg&name=4096x4096');
    expect(originalPhotoUrl('https://pbs.twimg.com/media/A')).toBe('https://pbs.twimg.com/media/A?format=jpg&name=4096x4096');
    expect(originalPhotoUrl('')).toBeNull();
  });
});

describe('client Tweet model', () => {
  it('keeps the link of a long post', () => {
    expect(Tweet.fromGraphQL(raw('x-tweet-note-with-link')).urls).toEqual(['https://ibm.co/6015EXHzf']);
  });

  it('carries the link card and the Article', () => {
    expect(Tweet.fromGraphQL(raw('x-tweet-summary-card')).card?.expandedUrl).toBe('https://ibm.co/6014EnfEm');
    expect(Tweet.fromGraphQL(raw('x-tweet-article')).article?.coverImage?.width).toBe(4096);
  });
});
