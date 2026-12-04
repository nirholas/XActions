// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * mediaPath on the posting tools: x_post_tweet, x_post_thread, x_reply,
 * x_quote_tweet and x_schedule_post.
 *
 * The Puppeteer composer cannot attach a file, so a call with mediaPath goes
 * through the HTTP lane instead. These tests run the real tools, the real
 * HTTP client and the real upload code against real files on disk; only
 * `fetch` is replaced, and every request it receives is checked, so what is
 * asserted is what would have gone to upload.x.com and x.com. No browser is
 * started: a test that reached the browser lane would fail on it.
 *
 * @author nich (@nichxbt)
 * @license Apache-2.0
 */

import { describe, it, expect, beforeAll, beforeEach, afterEach, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { remoteMediaRefusal, targetTweetId, mediaPaths } from '../../src/mcp/mediaLane.js';

// A real 1x1 PNG, so the uploader's own type detection has something to read.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

let dir;
let home;
let tools;
let wire;

const file = (name) => path.join(dir, name);

/**
 * A stand-in for X on the wire. Answers the upload commands, the alt-text
 * call, CreateTweet and CreateScheduledTweet the way X does, and keeps every
 * request. `failCreateTweetAt` makes the nth CreateTweet (1-based) answer 500.
 */
function xWire({ failCreateTweetAt = null, omitIdAt = null } = {}) {
  const requests = [];
  let uploads = 0;
  let posts = 0;
  const reply = (status, body) => ({
    status,
    ok: status < 300,
    headers: { get: () => null },
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
  });

  const fetch = vi.fn(async (url, init = {}) => {
    const request = { url, method: init.method, headers: init.headers, body: init.body };
    requests.push(request);

    if (url.startsWith('https://upload.x.com/i/media/upload.json')) {
      const fields = init.body instanceof FormData
        ? Object.fromEntries([...init.body.entries()].filter(([, v]) => typeof v === 'string'))
        : Object.fromEntries(new URLSearchParams(init.body || new URL(url).search));
      request.command = fields.command;
      if (fields.command === 'INIT') {
        uploads += 1;
        return reply(202, { media_id_string: `media-${uploads}` });
      }
      if (fields.command === 'APPEND') return reply(204);
      if (fields.command === 'FINALIZE') return reply(201, { media_id_string: fields.media_id, media_key: `3_${fields.media_id}` });
    }
    if (url.includes('/media/metadata/create.json')) {
      request.command = 'ALT';
      return reply(200);
    }
    if (url.endsWith('/CreateTweet')) {
      posts += 1;
      request.command = 'CreateTweet';
      request.variables = JSON.parse(init.body).variables;
      if (posts === failCreateTweetAt) return reply(500, { errors: [{ message: 'Over capacity' }] });
      const result = posts === omitIdAt
        ? {}
        : { rest_id: `90${posts}`, core: { user_results: { result: { core: { screen_name: 'me' } } } } };
      return reply(200, { data: { create_tweet: { tweet_results: { result } } } });
    }
    if (url.endsWith('/CreateScheduledTweet')) {
      request.command = 'CreateScheduledTweet';
      request.variables = JSON.parse(init.body).variables;
      return reply(200, { data: { tweet: { rest_id: 'scheduled-1' } } });
    }
    throw new Error(`unplanned request: ${init.method} ${url}`);
  });

  return {
    fetch,
    requests,
    commands: () => requests.map((r) => r.command),
    of: (command) => requests.filter((r) => r.command === command),
  };
}

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xactions-media-lane-'));
  for (const name of ['one.png', 'two.png', 'three.png', 'four.png', 'five.png']) {
    fs.writeFileSync(file(name), PNG);
  }
  ({ toolMap: tools } = await import('../../src/mcp/local-tools.js'));
});

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'xactions-media-home-'));
  fs.writeFileSync(
    path.join(home, 'cookies.json'),
    JSON.stringify([{ name: 'auth_token', value: 'saved-token' }, { name: 'ct0', value: 'saved-ct0' }]),
  );
  vi.stubEnv('XACTIONS_HOME', home);
  vi.stubEnv('XACTIONS_SESSION_COOKIE', '');
  vi.stubEnv('XACTIONS_CSRF_TOKEN', '');
  wire = xWire();
  vi.stubGlobal('fetch', wire.fetch);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fs.rmSync(home, { recursive: true, force: true });
});

describe('x_post_tweet with mediaPath', () => {
  it('uploads the file, sets its alt text and posts with the media id', async () => {
    const result = await tools.x_post_tweet({ text: 'look at this', mediaPath: file('one.png'), altText: 'a dot' });

    expect(wire.commands()).toEqual(['INIT', 'APPEND', 'FINALIZE', 'ALT', 'CreateTweet']);
    const [init] = wire.of('INIT');
    expect(new URLSearchParams(init.body).get('media_type')).toBe('image/png');
    expect(new URLSearchParams(init.body).get('total_bytes')).toBe(String(PNG.length));
    expect(JSON.parse(wire.of('ALT')[0].body)).toEqual({ media_id: 'media-1', alt_text: { text: 'a dot' } });

    const [post] = wire.of('CreateTweet');
    expect(post.variables.tweet_text).toBe('look at this');
    expect(post.variables.media.media_entities).toEqual([{ media_id: 'media-1', tagged_users: [] }]);
    expect(result).toMatchObject({
      success: true,
      tweetId: '901',
      url: 'https://x.com/me/status/901',
      mediaIds: ['media-1'],
    });
  });

  it('sends the saved session, with its CSRF token, on every request', async () => {
    await tools.x_post_tweet({ text: 'hi', mediaPath: file('one.png') });

    for (const request of wire.requests) {
      expect(request.headers.cookie).toContain('auth_token=saved-token');
      expect(request.headers['x-csrf-token']).toBe('saved-ct0');
    }
  });

  it('sends the Origin and Referer x.com sends, which upload.x.com answers 403 without', async () => {
    await tools.x_post_tweet({ text: 'hi', mediaPath: file('one.png'), altText: 'a dot' });

    const uploadSide = wire.requests.filter((r) => r.command !== 'CreateTweet');
    expect(uploadSide).toHaveLength(4);
    for (const request of uploadSide) {
      expect(request.headers.origin).toBe('https://x.com');
      expect(request.headers.referer).toBe('https://x.com/');
    }
  });

  it('attaches up to four files in the order given', async () => {
    const files = ['one.png', 'two.png', 'three.png', 'four.png'].map(file);
    const result = await tools.x_post_tweet({ text: 'four', mediaPath: files });

    expect(wire.of('INIT')).toHaveLength(4);
    expect(wire.of('CreateTweet')[0].variables.media.media_entities.map((m) => m.media_id))
      .toEqual(['media-1', 'media-2', 'media-3', 'media-4']);
    expect(result.mediaIds).toEqual(['media-1', 'media-2', 'media-3', 'media-4']);
  });

  it.each([
    ['five files', () => ['one.png', 'two.png', 'three.png', 'four.png', 'five.png'].map(file), /at most 4 files/],
    ['an empty list', () => [], /file path/],
    ['an empty string', () => '', /file path/],
    ['a file that is not there', () => [file('one.png'), file('missing.png')], /not found: .*missing\.png/],
    ['a directory', () => dir, /not a file/],
  ])('refuses %s before anything is uploaded', async (_label, mediaPath, message) => {
    const result = await tools.x_post_tweet({ text: 'x', mediaPath: mediaPath() });

    expect(result.success).toBe(false);
    expect(result.message).toMatch(message);
    expect(wire.fetch).not.toHaveBeenCalled();
  });

  it('refuses a post with media and no text before anything is uploaded', async () => {
    const result = await tools.x_post_tweet({ text: '   ', mediaPath: file('one.png') });

    expect(result).toMatchObject({ success: false, message: 'text is required' });
    expect(wire.fetch).not.toHaveBeenCalled();
  });

  it('names the login steps when no session is saved', async () => {
    fs.rmSync(path.join(home, 'cookies.json'));
    const result = await tools.x_post_tweet({ text: 'x', mediaPath: file('one.png') });

    expect(result.success).toBe(false);
    expect(result.message).toMatch(/xactions login/);
    expect(wire.fetch).not.toHaveBeenCalled();
  });

  it('refuses a session with no ct0, which X would answer with a bare 403', async () => {
    fs.writeFileSync(path.join(home, 'cookies.json'), JSON.stringify([{ name: 'auth_token', value: 'saved-token' }]));
    const result = await tools.x_post_tweet({ text: 'x', mediaPath: file('one.png') });

    expect(result.success).toBe(false);
    expect(result.message).toMatch(/no ct0 cookie/);
    expect(wire.fetch).not.toHaveBeenCalled();
  });

  it('reports a post X refused as a failure, with what X said', async () => {
    wire = xWire({ failCreateTweetAt: 1 });
    vi.stubGlobal('fetch', wire.fetch);
    const result = await tools.x_post_tweet({ text: 'x', mediaPath: file('one.png') });

    expect(result.success).toBe(false);
    expect(result.message).toMatch(/HTTP 500/);
  });
});

describe('x_post_thread with mediaPath', () => {
  it('posts each item as a reply to the one before, with that item\'s media', async () => {
    const result = await tools.x_post_thread({
      altText: 'for every file without its own',
      tweets: [
        { text: 'first', mediaPath: file('one.png'), altText: 'its own' },
        'second, text only',
        { text: 'third', mediaPath: [file('two.png'), file('three.png')] },
      ],
    });

    const posts = wire.of('CreateTweet').map((r) => r.variables);
    expect(posts.map((v) => v.tweet_text)).toEqual(['first', 'second, text only', 'third']);
    expect(posts.map((v) => v.media.media_entities.map((m) => m.media_id)))
      .toEqual([['media-1'], [], ['media-2', 'media-3']]);
    expect(posts[0].reply).toBeUndefined();
    expect(posts[1].reply.in_reply_to_tweet_id).toBe('901');
    expect(posts[2].reply.in_reply_to_tweet_id).toBe('902');
    expect(wire.of('ALT').map((r) => JSON.parse(r.body).alt_text.text))
      .toEqual(['its own', 'for every file without its own', 'for every file without its own']);
    expect(result).toMatchObject({
      success: true,
      tweetIds: ['901', '902', '903'],
      url: 'https://x.com/me/status/901',
    });
  }, 30_000);

  it('checks every item before posting any of them', async () => {
    const result = await tools.x_post_thread({
      tweets: [{ text: 'first', mediaPath: file('one.png') }, { text: 'second', mediaPath: file('missing.png') }],
    });

    expect(result.success).toBe(false);
    expect(result.message).toMatch(/Post 2 of the thread: mediaPath file not found/);
    expect(wire.fetch).not.toHaveBeenCalled();
  });

  it('refuses an item with no text before posting anything', async () => {
    const result = await tools.x_post_thread({ tweets: [{ text: 'first', mediaPath: file('one.png') }, { text: ' ' }] });

    expect(result).toMatchObject({ success: false, message: 'Post 2 of the thread has no text' });
    expect(wire.fetch).not.toHaveBeenCalled();
  });

  it('says which posts are live when one in the middle fails', async () => {
    wire = xWire({ failCreateTweetAt: 2 });
    vi.stubGlobal('fetch', wire.fetch);
    const result = await tools.x_post_thread({
      tweets: [{ text: 'first', mediaPath: file('one.png') }, 'second', 'third'],
    });

    expect(result).toMatchObject({
      success: false,
      tweetIds: ['901'],
      url: 'https://x.com/me/status/901',
      postedCount: 1,
      totalCount: 3,
      stoppedAt: 1,
    });
    expect(result.message).toMatch(/Post 2 of 3 failed/);
    // The third post is never sent, so it cannot land as a root post.
    expect(wire.of('CreateTweet')).toHaveLength(2);
  }, 30_000);
});

describe('x_reply with mediaPath', () => {
  it('replies to the post in a status URL', async () => {
    const result = await tools.x_reply({
      url: 'https://x.com/nasa/status/1888000000000000001?s=20',
      text: 'nice',
      mediaPath: file('one.png'),
    });

    const [post] = wire.of('CreateTweet');
    expect(post.variables.reply.in_reply_to_tweet_id).toBe('1888000000000000001');
    expect(post.variables.media.media_entities).toHaveLength(1);
    expect(result).toMatchObject({ success: true, tweetId: '901', inReplyTo: '1888000000000000001' });
  });

  it('takes a bare tweetId, which is what the A2A bridge sends', async () => {
    const result = await tools.x_reply({ tweetId: '1888000000000000002', text: 'nice', mediaPath: file('one.png') });

    expect(wire.of('CreateTweet')[0].variables.reply.in_reply_to_tweet_id).toBe('1888000000000000002');
    expect(result.inReplyTo).toBe('1888000000000000002');
  });

  it('refuses a call that names no post, with or without media, before doing anything', async () => {
    for (const args of [{ text: 'nice', mediaPath: file('one.png') }, { text: 'nice' }, { url: 'https://x.com/nasa', text: 'nice' }]) {
      const result = await tools.x_reply(args);
      expect(result.success).toBe(false);
      expect(result.message).toMatch(/needs the post to reply to/);
    }
    expect(wire.fetch).not.toHaveBeenCalled();
  });
});

describe('x_quote_tweet with mediaPath', () => {
  it('quotes the post with the attachment URL X accepts, and attaches the media', async () => {
    const result = await tools.x_quote_tweet({
      tweetUrl: 'https://x.com/nasa/status/1888000000000000003',
      text: 'worth a look',
      mediaPath: file('one.png'),
    });

    const [post] = wire.of('CreateTweet');
    expect(post.variables.attachment_url).toBe('https://x.com/i/status/1888000000000000003');
    expect(post.variables.tweet_text).toBe('worth a look');
    expect(post.variables.media.media_entities).toEqual([{ media_id: 'media-1', tagged_users: [] }]);
    expect(result).toMatchObject({ success: true, tweetId: '901', quoteOf: '1888000000000000003' });
  });

  it('refuses a call that names no post before doing anything', async () => {
    const result = await tools.x_quote_tweet({ text: 'worth a look', mediaPath: file('one.png') });

    expect(result.success).toBe(false);
    expect(result.message).toMatch(/needs the post to quote/);
    expect(wire.fetch).not.toHaveBeenCalled();
  });
});

describe('x_schedule_post with mediaPath', () => {
  it('schedules the post with its media for the time asked', async () => {
    const when = new Date(Date.now() + 3 * 3600_000);
    const result = await tools.x_schedule_post({
      text: 'later',
      scheduledAt: when.toISOString(),
      mediaPath: file('one.png'),
    });

    const [scheduled] = wire.of('CreateScheduledTweet');
    expect(scheduled.variables.execute_at).toBe(Math.floor(when.getTime() / 1000));
    expect(scheduled.variables.post_tweet_request).toMatchObject({ status: 'later', media_ids: ['media-1'] });
    expect(result).toMatchObject({ success: true, scheduledTweetId: 'scheduled-1', scheduledAt: when.toISOString() });
  });

  it('refuses a time in the past before anything is uploaded', async () => {
    const result = await tools.x_schedule_post({
      text: 'later',
      scheduledAt: new Date(Date.now() - 60_000).toISOString(),
      mediaPath: file('one.png'),
    });

    expect(result.success).toBe(false);
    expect(result.message).toMatch(/in the past/);
    expect(wire.fetch).not.toHaveBeenCalled();
  });
});

describe('the tool schemas', () => {
  it('declare mediaPath and altText on every tool that reads them', async () => {
    const { TOOLS } = await import('../../src/mcp/server.js');
    for (const name of ['x_post_tweet', 'x_reply', 'x_quote_tweet', 'x_schedule_post']) {
      const { properties } = TOOLS.find((tool) => tool.name === name).inputSchema;
      expect(properties.mediaPath, name).toBeDefined();
      expect(properties.altText, name).toBeDefined();
    }
    const thread = TOOLS.find((tool) => tool.name === 'x_post_thread').inputSchema.properties;
    expect(thread.altText).toBeDefined();
    expect(JSON.stringify(thread.tweets.items)).toContain('mediaPath');
  });

  it('no longer require a url on x_reply and x_quote_tweet, since a tweetId is enough', async () => {
    const { TOOLS } = await import('../../src/mcp/server.js');
    expect(TOOLS.find((tool) => tool.name === 'x_reply').inputSchema.required).toEqual(['text']);
    expect(TOOLS.find((tool) => tool.name === 'x_quote_tweet').inputSchema.required).toEqual(['text']);
  });
});

describe('remote mode', () => {
  it('refuses mediaPath, because the remote server cannot read this machine\'s files', () => {
    for (const name of ['x_post_tweet', 'x_reply', 'x_quote_tweet', 'x_schedule_post', 'x_post_thread']) {
      expect(remoteMediaRefusal(name, { text: 'x', mediaPath: '/tmp/a.png' })).toMatch(/XACTIONS_MODE=local/);
    }
    expect(remoteMediaRefusal('x_post_thread', { tweets: ['a', { text: 'b', mediaPath: '/tmp/a.png' }] }))
      .toMatch(/XACTIONS_MODE=local/);
  });

  it('lets a text-only call, and any other tool, through', () => {
    expect(remoteMediaRefusal('x_post_tweet', { text: 'x' })).toBeNull();
    expect(remoteMediaRefusal('x_post_tweet', { text: 'x', mediaPath: null })).toBeNull();
    expect(remoteMediaRefusal('x_post_thread', { tweets: ['a', 'b'] })).toBeNull();
    expect(remoteMediaRefusal('x_download_media', { mediaPath: '/tmp/a.png' })).toBeNull();
  });

  it('is refused by the server before the call leaves this machine', async () => {
    vi.resetModules();
    vi.stubEnv('XACTIONS_MODE', 'remote');
    const { executeTool } = await import('../../src/mcp/server.js');

    await expect(executeTool('x_post_tweet', { text: 'x', mediaPath: file('one.png') }))
      .rejects.toThrow(/cannot attach mediaPath in remote mode/);
    expect(wire.fetch).not.toHaveBeenCalled();
    vi.resetModules();
  });
});

describe('targetTweetId', () => {
  it('reads the id from a status URL or a bare id', () => {
    expect(targetTweetId('https://x.com/nasa/status/1888000000000000001')).toBe('1888000000000000001');
    expect(targetTweetId('https://twitter.com/i/web/status/1888000000000000001?s=20')).toBe('1888000000000000001');
    expect(targetTweetId('1888000000000000001')).toBe('1888000000000000001');
  });

  it('skips a candidate that is not a post, so it cannot hide a usable one', () => {
    expect(targetTweetId('https://x.com/nasa', undefined, '1888000000000000002')).toBe('1888000000000000002');
    expect(targetTweetId(undefined, null, '')).toBeNull();
  });

  it('does not trust a numeric id, which cannot hold 19 digits exactly', () => {
    expect(targetTweetId(1888000000000000001)).toBeNull();
  });
});

describe('mediaPaths', () => {
  it('returns one path for a string and the list for an array', () => {
    expect(mediaPaths(file('one.png'))).toEqual([file('one.png')]);
    expect(mediaPaths([file('one.png'), file('two.png')])).toEqual([file('one.png'), file('two.png')]);
  });
});
