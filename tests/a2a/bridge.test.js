// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * Tests — src/a2a/bridge.js
 * @author nich (@nichxbt)
 */

import { createBridge } from '../../src/a2a/bridge.js';
import { createTextPart } from '../../src/a2a/types.js';

describe('createBridge', () => {
  it('returns an object with execute, parseNaturalLanguage, batchExecute', () => {
    const bridge = createBridge({ mode: 'local' });
    expect(typeof bridge.execute).toBe('function');
    expect(typeof bridge.parseNaturalLanguage).toBe('function');
    expect(typeof bridge.batchExecute).toBe('function');
  });
});

describe('parseNaturalLanguage', () => {
  let bridge;
  beforeEach(() => {
    bridge = createBridge({ mode: 'local' });
  });

  it('extracts profile lookup', () => {
    const result = bridge.parseNaturalLanguage('get profile for elonmusk');
    expect(result).toBeDefined();
    expect(result.tool).toContain('profile');
  });

  it('extracts follower scrape', () => {
    const result = bridge.parseNaturalLanguage('scrape followers of @nichxbt');
    expect(result).toBeDefined();
    expect(result.tool).toContain('follower');
  });

  it('extracts tweet posting', () => {
    const result = bridge.parseNaturalLanguage('post a tweet saying "hello world"');
    expect(result).toBeDefined();
    expect(result.tool).toContain('tweet');
  });

  it('returns null for unrecognized text', () => {
    const result = bridge.parseNaturalLanguage('asdfgh jklzxcv');
    expect(result).toBeNull();
  });

  it('extracts unfollow command', () => {
    const result = bridge.parseNaturalLanguage('unfollow @someuser');
    expect(result).toBeDefined();
  });

  it('extracts tweet scraping', () => {
    const result = bridge.parseNaturalLanguage('get tweets from @nichxbt');
    expect(result).toBeDefined();
    expect(result.tool).toContain('tweet');
  });

  it('extracts trending request', () => {
    // Pattern requires "show trending" or "show the trending" or "what's trending"
    const result = bridge.parseNaturalLanguage('show the trending topics');
    expect(result).toBeDefined();
    expect(result.tool).toContain('trend');
  });

  it('handles username with and without @', () => {
    const a = bridge.parseNaturalLanguage('get profile for nichxbt');
    const b = bridge.parseNaturalLanguage('get profile for @nichxbt');
    expect(a?.params?.username).toBe('nichxbt');
    expect(b?.params?.username).toBe('nichxbt');
  });
});

describe('execute (remote mode)', () => {
  it('refuses unknown skills gracefully', async () => {
    const bridge = createBridge({ mode: 'remote', apiUrl: 'http://localhost:99999' });
    const result = await bridge.execute('xactions.nonexistent', [createTextPart('test')]);
    // Should either fail gracefully or return an error artifact
    expect(result).toBeDefined();
    expect(result.success === false || result.error).toBeTruthy();
  });
});

describe('getToolResult (remote mode, local media)', () => {
  // The remote API cannot read files on the caller's machine, so a mediaPath
  // must be refused before the request leaves, as the MCP server refuses it.
  let fetchSpy;
  beforeEach(() => {
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
  });
  afterEach(() => {
    fetchSpy.mockRestore();
  });

  it('refuses mediaPath without calling the remote API', async () => {
    const bridge = createBridge({ mode: 'remote', apiUrl: 'https://api.example.test' });
    await expect(
      bridge.getToolResult('x_post_tweet', { text: 'hi', mediaPath: '/home/me/cat.png' }),
    ).rejects.toThrow(/x_post_tweet cannot attach mediaPath in remote mode/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('refuses structured thread items without calling the remote API', async () => {
    const bridge = createBridge({ mode: 'remote', apiUrl: 'https://api.example.test' });
    await expect(
      bridge.getToolResult('x_post_thread', { tweets: ['one', { text: 'two', mediaPath: 'a.png' }] }),
    ).rejects.toThrow(/x_post_thread takes \{text, mediaPath\} items only in local mode/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('still forwards a text-only post', async () => {
    const bridge = createBridge({ mode: 'remote', apiUrl: 'https://api.example.test' });
    await expect(bridge.getToolResult('x_post_tweet', { text: 'hi' })).resolves.toEqual({ ok: true });
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://api.example.test/api/tools/x_post_tweet',
      expect.objectContaining({ method: 'POST' }),
    );
  });
});

describe('batchExecute', () => {
  it('executes multiple tasks sequentially', async () => {
    const bridge = createBridge({ mode: 'local' });
    // batchExecute takes { tool, params } objects. x_list_platforms answers
    // from the local scraper registry, so the test never touches the network.
    const tasks = [
      { tool: 'x_list_platforms', params: {} },
    ];
    const result = await bridge.batchExecute(tasks);
    expect(result).toBeDefined();
    expect(Array.isArray(result)).toBe(true);
    expect(result).toHaveLength(1);
  });
});
