// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
import { describe, it, expect } from 'vitest';
import { readXUrl, classifyXPath, describeXUrls } from '../../src/ask/xpage.js';

describe('ask xpage: reading a pasted x.com link', () => {
  it('reads a search link, query included', () => {
    const link = readXUrl('https://x.com/search?q=from%3Atarasshyn%20visibility%20hack&src=typed_query');
    expect(link).toMatchObject({ page: 'search', label: 'search results', query: 'from:tarasshyn visibility hack', rest: '' });
  });

  it('tells hashtag and cashtag searches apart from plain ones', () => {
    expect(readXUrl('x.com/search?q=%23bitcoin').page).toBe('hashtag');
    expect(readXUrl('https://x.com/hashtag/bitcoin').page).toBe('hashtag');
    expect(readXUrl('https://x.com/search?q=%24SOL&f=live').page).toBe('cashtag');
  });

  it('classifies profile tabs, posts and the i/ routes', () => {
    const cases = {
      'twitter.com/someone': 'profile',
      'x.com/someone/with_replies': 'replies',
      'x.com/someone/media': 'media',
      'x.com/someone/likes': 'likes',
      'x.com/someone/followers': 'followers',
      'x.com/someone/verified_followers': 'followers',
      'x.com/someone/following': 'following',
      'x.com/someone/status/1': 'status',
      'x.com/someone/status/1/quotes': 'quotes',
      'x.com/someone/status/1/retweets': 'reposts',
      'x.com/someone/status/1/likes': 'likers',
      'x.com/i/bookmarks': 'bookmarks',
      'x.com/i/lists/123': 'list',
      'x.com/home': 'home',
      'mobile.twitter.com/notifications': 'notifications',
      'x.com/messages': 'messages',
    };
    for (const [url, page] of Object.entries(cases)) expect(readXUrl(url)?.page, url).toBe(page);
  });

  it('reads placeholder destinations from script headers the same way', () => {
    expect(classifyXPath('x.com/USERNAME/following').page).toBe('following');
    expect(classifyXPath('x.com/<handle>/status/<id>/quotes').page).toBe('quotes');
    expect(classifyXPath('x.com/YOUR_USERNAME').page).toBe('profile');
  });

  it('keeps the words typed around the link', () => {
    expect(readXUrl('save these https://x.com/someone/likes please').rest).toBe('save these please');
  });

  it('does not mistake the site\'s name or another domain for a pasted link', () => {
    expect(readXUrl('how does x.com rank posts')).toBeNull();
    expect(readXUrl('see max.com/foo')).toBeNull();
    expect(readXUrl('x.com/i/flow/login')).toBeNull();
    expect(readXUrl('no link here')).toBeNull();
  });

  it('describes the page in words retrieval can match', () => {
    expect(describeXUrls('save all of these https://x.com/search?q=a')).toBe('save all of these search results search results keyword query page');
    expect(describeXUrls('plain question')).toBe('plain question');
  });
});
