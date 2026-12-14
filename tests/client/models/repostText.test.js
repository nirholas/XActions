// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * Regression: a repost carries the whole text of the post it reposts.
 *
 * X sends a repost's own `legacy.full_text` as "RT @author: " plus the
 * original cut to fit 140 characters ("...returned to Baikonur and\u2026").
 * `xactions tweets nasa --json` printed exactly that as `fullText`. The
 * original post arrives whole in `retweeted_status_result` (here a long post,
 * so in `note_tweet`), and the repost now takes its text from there.
 *
 * REPOST below is the real UserTweets entry x.com served for @NASA on
 * 2026-12-14, trimmed to the fields the parser reads.
 *
 * @author nich (@nichxbt)
 */

import { describe, it, expect } from 'vitest';
import { Tweet } from '../../../src/client/models/Tweet.js';

/** Captured live from UserTweets on 2026-12-14. */
const REPOST = {
  "__typename": "Tweet",
  "rest_id": "2132309476007121357",
  "core": {
    "user_results": {
      "result": {
        "__typename": "User",
        "rest_id": "11348282",
        "core": {
          "name": "NASA",
          "screen_name": "NASA"
        }
      }
    }
  },
  "legacy": {
    "id_str": "2132309476007121357",
    "full_text": "RT @NASAAdmin: Kazakhstan has signed the Artemis Accords, becoming the 79th nation to join.\n\nEarlier this year, I returned to Baikonur and…",
    "created_at": "Mon Dec 14 02:59:30 +0000 2026",
    "conversation_id_str": "2132309476007121357",
    "favorite_count": 0,
    "retweet_count": 219,
    "reply_count": 0,
    "retweeted_status_result": {
      "result": {
        "__typename": "Tweet",
        "rest_id": "2132158626500428051",
        "core": {
          "user_results": {
            "result": {
              "__typename": "User",
              "rest_id": "2000593641480605696",
              "core": {
                "name": "NASA Administrator Jared Isaacman",
                "screen_name": "NASAAdmin"
              }
            }
          }
        },
        "legacy": {
          "id_str": "2132158626500428051",
          "full_text": "Kazakhstan has signed the Artemis Accords, becoming the 79th nation to join.\n\nEarlier this year, I returned to Baikonur and stood where so much of humanity’s spaceflight history began. That visit started the conversations that led to today’s signing. Last night, I spoke with https://t.co/rXSTQHTr5y",
          "created_at": "Sun Dec 13 17:00:04 +0000 2026",
          "conversation_id_str": "2132158626500428051",
          "favorite_count": 2045,
          "retweet_count": 219,
          "reply_count": 61
        },
        "note_tweet": {
          "note_tweet_results": {
            "result": {
              "text": "Kazakhstan has signed the Artemis Accords, becoming the 79th nation to join.\n\nEarlier this year, I returned to Baikonur and stood where so much of humanity’s spaceflight history began. That visit started the conversations that led to today’s signing. Last night, I spoke with President Trump about what it means to have Kazakhstan join the Accords he established in his first term and contribute to what comes next.\n\nToday, I met with President Tokayev, had the honor of witnessing the signing, and passed along President Trump’s congratulations and best wishes.\n\nWelcome, Kazakhstan. You’ve been part of this history from the very beginning, and I look forward to all the history we’ll make together in the years ahead."
            }
          }
        }
      }
    }
  }
};

describe('Tweet.fromGraphQL on a repost', () => {
  const tweet = Tweet.fromGraphQL(REPOST);
  const original = REPOST.legacy.retweeted_status_result.result;
  const whole = original.note_tweet.note_tweet_results.result.text;

  it('is marked a repost of the original', () => {
    expect(tweet.isRetweet).toBe(true);
    expect(tweet.retweetedStatus.fullText).toBe(whole);
  });

  it('carries the original whole, prefixed the way X writes a repost', () => {
    expect(REPOST.legacy.full_text.endsWith('\u2026')).toBe(true);
    expect(tweet.fullText).toBe(`RT @NASAAdmin: ${whole}`);
    expect(tweet.text).toBe(tweet.fullText);
  });

  it('keeps the repost\'s own id and author', () => {
    expect(tweet.id).toBe(REPOST.legacy.id_str);
    expect(tweet.username).toBe('NASA');
  });
});
